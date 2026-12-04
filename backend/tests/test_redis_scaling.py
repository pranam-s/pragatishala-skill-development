"""Offline tests for multi-worker Redis SSE EventBus and sliding-window rate limiter."""

import asyncio
import json
import logging
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import redis.asyncio as aioredis
from app.ai.engine import SkillEngine
from app.config import get_settings
from app.deps import get_event_bus
from app.events import MAX_SUBSCRIBERS_PER_USER, RedisEventBus, TooManySubscribersError
from app.main import app
from app.ratelimit import (
    AUTH_BUCKET,
    RateLimitMiddleware,
    RedisSlidingWindowLimiter,
    SlidingWindowLimiter,
)
from app.routers.events import _EventStream, stream_events
from redis.exceptions import ConnectionError as RedisConnectionError
from starlette.requests import Request

from tests.conftest import login_headers


class _FakeClock:
    def __init__(self, now: float = 1000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


class _FakePubSub:
    """In-memory async PubSub double connected to a shared _FakeRedisBroker."""

    def __init__(self, broker: "_FakeRedisBroker", *, decode_bytes: bool = False) -> None:
        self._broker = broker
        self._decode_bytes = decode_bytes
        self._channels: set[str] = set()
        self._queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.closed = False

    async def subscribe(self, *channels: str, **_kwargs: Any) -> None:
        await asyncio.sleep(0)
        if self._broker.fail_subscribe_remaining > 0:
            self._broker.fail_subscribe_remaining -= 1
            raise RedisConnectionError("subscribe failed")
        for channel in channels:
            self._channels.add(channel)
            self._broker.channels.setdefault(channel, set()).add(self)
            raw_channel: str | bytes = channel.encode("utf-8") if self._decode_bytes else channel
            self._queue.put_nowait(
                {
                    "type": "subscribe",
                    "pattern": None,
                    "channel": raw_channel,
                    "data": len(self._channels),
                }
            )

    async def unsubscribe(self, *channels: str) -> None:
        await asyncio.sleep(0)
        targets = channels or tuple(self._channels)
        for channel in targets:
            self._channels.discard(channel)
            subs = self._broker.channels.get(channel)
            if subs is not None:
                subs.discard(self)
                if not subs:
                    del self._broker.channels[channel]
            raw_channel: str | bytes = channel.encode("utf-8") if self._decode_bytes else channel
            self._queue.put_nowait(
                {
                    "type": "unsubscribe",
                    "pattern": None,
                    "channel": raw_channel,
                    "data": len(self._channels),
                }
            )

    def push_message(self, channel: str, data: str) -> None:
        raw_channel: str | bytes = channel.encode("utf-8") if self._decode_bytes else channel
        raw_data: str | bytes = data.encode("utf-8") if self._decode_bytes else data
        self._queue.put_nowait(
            {"type": "message", "pattern": None, "channel": raw_channel, "data": raw_data}
        )

    async def get_message(
        self,
        ignore_subscribe_messages: bool = False,
        timeout: float | None = 0.0,  # noqa: ASYNC109 - matches PubSub.get_message
    ) -> dict[str, Any] | None:
        if not self._channels:
            raise RuntimeError("pubsub connection not set: no channels subscribed")
        if self._broker.fail_get_message_remaining > 0:
            self._broker.fail_get_message_remaining -= 1
            raise RedisConnectionError("connection reset")
        while True:
            try:
                msg = await asyncio.wait_for(self._queue.get(), timeout=timeout)
            except TimeoutError:
                return None
            if ignore_subscribe_messages and msg.get("type") in {
                "subscribe",
                "unsubscribe",
                "psubscribe",
                "punsubscribe",
            }:
                continue
            return msg

    async def aclose(self) -> None:
        await self.unsubscribe()
        self.closed = True


class _FakeRedisBroker:
    """Shared in-memory Redis state simulating one Redis server across workers."""

    def __init__(self, clock: _FakeClock | None = None) -> None:
        self.clock = clock or _FakeClock()
        self.counters: dict[str, int] = {}
        self.expiries: dict[str, int] = {}
        self.zsets: dict[str, dict[str, int]] = {}
        self.channels: dict[str, set[_FakePubSub]] = {}
        self.fail_incr = False
        self.fail_publish = False
        self.fail_script = False
        self.fail_zrem = False
        self.fail_subscribe_remaining = 0
        self.fail_get_message_remaining = 0

    def run_rate_limit_script(
        self,
        key: str,
        cutoff_ms: int,
        now_ms: int,
        limit: int,
        window_ms: int,
        token: str,
    ) -> list[int]:
        if self.fail_script:
            raise RedisConnectionError("script failed")
        bucket = self.zsets.setdefault(key, {})
        expired = [member for member, score in bucket.items() if score <= cutoff_ms]
        for member in expired:
            del bucket[member]
        if len(bucket) >= limit:
            oldest_ms = min(bucket.values())
            return [0, oldest_ms]
        bucket[token] = now_ms
        self.expiries[key] = window_ms
        return [1, 0]


class _FakeAsyncRedis:
    """Minimal async Redis client bound to a shared _FakeRedisBroker."""

    def __init__(self, broker: _FakeRedisBroker, *, bytes_pubsub: bool = False) -> None:
        self.broker = broker
        self._bytes_pubsub = bytes_pubsub
        self.closed = False

    async def incr(self, name: str, amount: int = 1) -> int:
        await asyncio.sleep(0)
        if self.broker.fail_incr:
            raise RedisConnectionError("incr failed")
        val = self.broker.counters.get(name, 0) + amount
        self.broker.counters[name] = val
        return val

    async def expire(
        self,
        name: str,
        time: int,
        nx: bool = False,
        xx: bool = False,
        gt: bool = False,
        lt: bool = False,
    ) -> bool:
        del nx, xx, gt, lt
        await asyncio.sleep(0)
        self.broker.expiries[name] = time
        return True

    async def publish(self, channel: str, message: str, **_kwargs: Any) -> int:
        await asyncio.sleep(0)
        if self.broker.fail_publish:
            raise RedisConnectionError("publish failed")
        subs = list(self.broker.channels.get(channel, ()))
        for sub in subs:
            sub.push_message(channel, message)
        return len(subs)

    def pubsub(self, **_kwargs: Any) -> _FakePubSub:
        return _FakePubSub(self.broker, decode_bytes=self._bytes_pubsub)

    async def eval(self, script: str, numkeys: int, *keys_and_args: Any) -> list[int]:
        del script
        await asyncio.sleep(0)
        keys = keys_and_args[:numkeys]
        args = keys_and_args[numkeys:]
        assert keys and args
        return self.broker.run_rate_limit_script(
            str(keys[0]),
            int(args[0]),
            int(args[1]),
            int(args[2]),
            int(args[3]),
            str(args[4]),
        )

    def register_script(self, script: str) -> Any:
        async def _execute(
            keys: list[str] | None = None,
            args: list[Any] | None = None,
            client: Any = None,
        ) -> list[int]:
            del client
            key_list = keys or []
            arg_list = args or []
            return await self.eval(script, len(key_list), *key_list, *arg_list)

        return _execute

    async def zrem(self, name: str, *values: str) -> int:
        await asyncio.sleep(0)
        if self.broker.fail_zrem:
            raise RedisConnectionError("zrem failed")
        bucket = self.broker.zsets.get(name)
        if not bucket:
            return 0
        removed = 0
        for member in values:
            if member in bucket:
                del bucket[member]
                removed += 1
        return removed

    async def aclose(self, close_connection_pool: bool | None = None) -> None:
        del close_connection_pool
        self.closed = True


async def _wait_until(predicate: Any, *, max_wait: float = 1.0) -> None:
    deadline = asyncio.get_running_loop().time() + max_wait
    while not predicate():
        if asyncio.get_running_loop().time() >= deadline:
            raise AssertionError("condition was not satisfied before timeout")
        await asyncio.sleep(0.01)


# ---------------------------------------------------------------------------
# RedisEventBus tests
# ---------------------------------------------------------------------------


async def test_redis_event_bus_delivers_across_two_workers_with_ordered_seq() -> None:
    broker = _FakeRedisBroker()
    bus_worker_a = RedisEventBus(_FakeAsyncRedis(broker), key_prefix="ps")  # type: ignore[arg-type]
    bus_worker_b = RedisEventBus(_FakeAsyncRedis(broker), key_prefix="ps")  # type: ignore[arg-type]
    await bus_worker_a.start()
    await bus_worker_b.start()
    try:
        queue_b = bus_worker_b.subscribe(42)
        await _wait_until(lambda: "ps:events:ch:42" in broker.channels)

        await bus_worker_a.publish(42, {"type": "assessment.completed", "message": "first"})
        await bus_worker_b.publish(42, {"type": "resume.completed", "message": "second"})

        first = await asyncio.wait_for(queue_b.get(), timeout=1.0)
        second = await asyncio.wait_for(queue_b.get(), timeout=1.0)
        assert first == {"type": "assessment.completed", "message": "first", "seq": 1}
        assert second == {"type": "resume.completed", "message": "second", "seq": 2}
        assert broker.expiries["ps:events:seq:42"] > 0
    finally:
        await bus_worker_a.aclose()
        await bus_worker_b.aclose()


async def test_redis_event_bus_dynamic_channel_lifecycle_and_fanout() -> None:
    broker = _FakeRedisBroker()
    bus = RedisEventBus(
        _FakeAsyncRedis(broker),  # type: ignore[arg-type]
        key_prefix="ps",
        max_subscribers_per_user=2,
    )
    await bus.start()
    try:
        q1 = bus.subscribe(7)
        q2 = bus.subscribe(7)
        await _wait_until(lambda: "ps:events:ch:7" in broker.channels)
        with pytest.raises(TooManySubscribersError):
            bus.subscribe(7)

        await bus.publish(7, {"type": "test", "n": 1})
        assert (await asyncio.wait_for(q1.get(), timeout=1.0))["seq"] == 1
        assert (await asyncio.wait_for(q2.get(), timeout=1.0))["seq"] == 1

        # Dropping the first subscriber keeps the Redis channel active.
        bus.unsubscribe(7, q1)
        await asyncio.sleep(0.02)
        assert "ps:events:ch:7" in broker.channels

        # Dropping the last subscriber unsubscribes from Redis.
        bus.unsubscribe(7, q2)
        await _wait_until(lambda: "ps:events:ch:7" not in broker.channels)
        bus.unsubscribe(7, q2)  # idempotent no-op
    finally:
        await bus.aclose()


async def test_redis_event_bus_subscribe_before_start_and_bytes_payload() -> None:
    broker = _FakeRedisBroker()
    bus = RedisEventBus(_FakeAsyncRedis(broker, bytes_pubsub=True), key_prefix="ps")  # type: ignore[arg-type]
    queue = bus.subscribe(5)
    await bus.start()
    try:
        await _wait_until(lambda: "ps:events:ch:5" in broker.channels)
        await bus.publish(5, {"type": "bytes.ok"})
        assert await asyncio.wait_for(queue.get(), timeout=1.0) == {
            "type": "bytes.ok",
            "seq": 1,
        }
    finally:
        await bus.aclose()


async def test_redis_event_bus_full_queue_drops_without_crashing(
    caplog: pytest.LogCaptureFixture,
) -> None:
    broker = _FakeRedisBroker()
    bus = RedisEventBus(_FakeAsyncRedis(broker), key_prefix="ps")  # type: ignore[arg-type]
    await bus.start()
    try:
        queue = bus.subscribe(9)
        await _wait_until(lambda: "ps:events:ch:9" in broker.channels)
        for idx in range(100):
            queue.put_nowait({"fill": idx})

        with caplog.at_level(logging.WARNING):
            await bus.publish(9, {"type": "overflow"})
            await _wait_until(lambda: "subscriber queue full" in caplog.text)
        assert queue.qsize() == 100
    finally:
        await bus.aclose()


async def test_redis_event_bus_ignores_malformed_pubsub_messages(
    caplog: pytest.LogCaptureFixture,
) -> None:
    broker = _FakeRedisBroker()
    bus = RedisEventBus(_FakeAsyncRedis(broker), key_prefix="ps")  # type: ignore[arg-type]
    with caplog.at_level(logging.WARNING):
        bus._dispatch_pubsub_message({"channel": "other:events:ch:1", "data": "{}"})
        bus._dispatch_pubsub_message({"channel": "ps:events:ch:abc", "data": "{}"})
        bus._dispatch_pubsub_message({"channel": "ps:events:ch:1", "data": 123})
        bus._dispatch_pubsub_message({"channel": "ps:events:ch:1", "data": "{not-json"})
        bus._dispatch_pubsub_message({"channel": "ps:events:ch:1", "data": "[1, 2]"})
    assert "non-string pub/sub payload" in caplog.text
    assert "malformed JSON pub/sub payload" in caplog.text
    assert "non-object pub/sub payload" in caplog.text


async def test_redis_event_bus_resilient_to_transient_redis_errors(
    caplog: pytest.LogCaptureFixture,
) -> None:
    broker = _FakeRedisBroker()
    bus = RedisEventBus(
        _FakeAsyncRedis(broker),  # type: ignore[arg-type]
        key_prefix="ps",
        poll_timeout=0.02,
        initial_backoff=0.01,
        max_backoff=0.02,
    )
    broker.fail_subscribe_remaining = 1
    broker.fail_get_message_remaining = 1
    await bus.start()
    try:
        queue = bus.subscribe(11)
        # First subscribe fails, listener backs off and retries, then first get_message
        # fails, listener reconnects, and finally subscription settles cleanly.
        await _wait_until(
            lambda: "ps:events:ch:11" in broker.channels and broker.fail_get_message_remaining == 0,
            max_wait=1.5,
        )

        broker.fail_publish = True
        with caplog.at_level(logging.WARNING):
            await bus.publish(11, {"type": "lost"})
        assert "Failed to publish Redis event" in caplog.text

        broker.fail_publish = False
        await bus.publish(11, {"type": "recovered"})
        msg = await asyncio.wait_for(queue.get(), timeout=1.0)
        assert msg["type"] == "recovered"
    finally:
        await bus.aclose()


def test_redis_event_bus_sync_subscribe_outside_loop() -> None:
    broker = _FakeRedisBroker()
    bus = RedisEventBus(_FakeAsyncRedis(broker), key_prefix="ps")  # type: ignore[arg-type]
    queue = bus.subscribe(3)
    assert len(bus._subscribers[3]) == 1
    bus.unsubscribe(3, queue)
    assert 3 not in bus._subscribers


# ---------------------------------------------------------------------------
# RedisSlidingWindowLimiter tests
# ---------------------------------------------------------------------------


async def test_redis_limiter_allows_blocks_with_retry_after_and_slides() -> None:
    clock = _FakeClock(1000.0)
    broker = _FakeRedisBroker(clock=clock)
    limiter_a = RedisSlidingWindowLimiter(
        _FakeAsyncRedis(broker),  # type: ignore[arg-type]
        key_prefix="ps",
        clock=clock,
    )
    limiter_b = RedisSlidingWindowLimiter(
        _FakeAsyncRedis(broker),  # type: ignore[arg-type]
        key_prefix="ps",
        clock=clock,
    )

    assert await limiter_a.check("auth:1.2.3.4", 2, window=60.0) == (True, 0)
    clock.now += 15.0
    assert await limiter_b.check("auth:1.2.3.4", 2, window=60.0) == (True, 0)

    clock.now += 5.0  # t = 1020.0; oldest hit at 1000.0 frees at 1060.0 -> 40s remaining
    allowed, retry_after = await limiter_a.check("auth:1.2.3.4", 2, window=60.0)
    assert not allowed
    assert retry_after == 40

    # Advancing past the oldest entry (1000.0 + 60.0) frees one slot.
    clock.now = 1060.0
    assert await limiter_b.check("auth:1.2.3.4", 2, window=60.0) == (True, 0)


async def test_redis_limiter_non_positive_limit_and_targeted_refund() -> None:
    clock = _FakeClock(2000.0)
    broker = _FakeRedisBroker(clock=clock)
    limiter = RedisSlidingWindowLimiter(
        _FakeAsyncRedis(broker),  # type: ignore[arg-type]
        key_prefix="ps",
        clock=clock,
    )

    assert await limiter.check_hit("k", 0, window=60.0) == (False, 60, None)
    assert await limiter.check_hit("k", -2, window=30.0) == (False, 30, None)

    ok_a, _, hit_a = await limiter.check_hit("k", 2, window=60.0)
    ok_b, _, hit_b = await limiter.check_hit("k", 2, window=60.0)
    assert ok_a and ok_b
    assert hit_a is not None and hit_b is not None and hit_a != hit_b

    # Refund only hit_a; hit_b must remain recorded.
    await limiter.refund("k", hit_a)
    assert set(broker.zsets["ps:rl:k"]) == {hit_b}

    # No-op refunds on None / missing keys must not fail.
    await limiter.refund("k", None)
    await limiter.refund("missing", "123:abc")
    assert set(broker.zsets["ps:rl:k"]) == {hit_b}


async def test_redis_limiter_fails_open_on_redis_errors(
    caplog: pytest.LogCaptureFixture,
) -> None:
    broker = _FakeRedisBroker()
    limiter = RedisSlidingWindowLimiter(_FakeAsyncRedis(broker), key_prefix="ps")  # type: ignore[arg-type]

    broker.fail_script = True
    with caplog.at_level(logging.WARNING):
        assert await limiter.check_hit("auth:127.0.0.1", 1) == (True, 0, None)
    assert "failing open" in caplog.text

    broker.fail_zrem = True
    with caplog.at_level(logging.WARNING):
        await limiter.refund("auth:127.0.0.1", "1000:abc")
    assert "refund failed" in caplog.text


async def test_rate_limit_middleware_supports_direct_limiter_and_non_http() -> None:
    broker = _FakeRedisBroker()
    limiter = RedisSlidingWindowLimiter(_FakeAsyncRedis(broker), key_prefix="ps")  # type: ignore[arg-type]
    seen_scopes: list[str] = []

    async def dummy_app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        del receive, send
        seen_scopes.append(str(scope["type"]))

    mw = RateLimitMiddleware(dummy_app, limiter=limiter, limits=lambda: {AUTH_BUCKET: 1})
    await mw({"type": "lifespan"}, None, None)  # type: ignore[arg-type]
    assert seen_scopes == ["lifespan"]


# ---------------------------------------------------------------------------
# FastAPI lifespan + API integration with FakeAsyncRedis
# ---------------------------------------------------------------------------


async def test_lifespan_wires_redis_bus_and_limiters_end_to_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    broker = _FakeRedisBroker(clock=_FakeClock(5000.0))
    fake_client = _FakeAsyncRedis(broker)

    monkeypatch.setenv("PRAGATISHALA_REDIS_URL", "redis://127.0.0.1:6379/0")
    monkeypatch.setenv("PRAGATISHALA_REDIS_KEY_PREFIX", "testps")
    monkeypatch.setenv("PRAGATISHALA_AUTH_RATE_LIMIT_PER_MINUTE", "2")
    monkeypatch.setenv("PRAGATISHALA_MARKET_REFRESH_PER_HOUR", "1")
    get_settings.cache_clear()
    monkeypatch.setattr(aioredis, "from_url", lambda url, **_kw: fake_client)

    async with app.router.lifespan_context(app):
        assert app.state.redis_client is fake_client
        assert isinstance(app.state.event_bus, RedisEventBus)
        assert isinstance(app.state.rate_limiter, RedisSlidingWindowLimiter)
        assert isinstance(app.state.refresh_limiter, RedisSlidingWindowLimiter)

        req = Request({"type": "http", "method": "GET", "path": "/", "headers": [], "app": app})
        assert get_event_bus(req) is app.state.event_bus

        app.state.skill_engine = SkillEngine(None)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
            # 1) Redirect does not consume the Redis auth bucket.
            redir = await http.post(
                "/api/v1/auth/login/",
                data={"username": "missing@example.com", "password": "wrong"},
                follow_redirects=False,
            )
            assert redir.status_code == 307

            # 2) login_headers runs register + login (2 auth calls); third hits Redis-backed 429.
            headers = await login_headers(http, email="redisuser@example.com")
            third = await http.post(
                "/api/v1/auth/login",
                data={"username": "redisuser@example.com", "password": "wrong"},
            )
            assert third.status_code == 429
            assert int(third.headers["Retry-After"]) >= 1

            # 3) Market insights warm-cache read refunds its generation hit;
            #    refresh=true enforces the Redis-backed hourly per-user cap.
            first_refresh = await http.get(
                "/api/v1/market/insights",
                headers=headers,
                params={"role": "Data Analyst", "refresh": "true"},
            )
            assert first_refresh.status_code == 200
            second_refresh = await http.get(
                "/api/v1/market/insights",
                headers=headers,
                params={"role": "Data Analyst", "refresh": "true"},
            )
            assert second_refresh.status_code == 429

            # 4) SSE queue receives assessment.completed published via RedisEventBus.
            me = (await http.get("/api/v1/users/me", headers=headers)).json()
            queue = app.state.event_bus.subscribe(me["id"])
            try:
                await _wait_until(lambda: f"testps:events:ch:{me['id']}" in broker.channels)
                created = await http.post(
                    "/api/v1/assessments",
                    headers=headers,
                    json={"input_text": "I have 4 years of Python, FastAPI, and SQL experience."},
                )
                assert created.status_code == 201
                event = await asyncio.wait_for(queue.get(), timeout=1.0)
                assert event["type"] == "assessment.completed"
                assert event["seq"] == 1
                assert json.loads(json.dumps(event))["seq"] == 1
            finally:
                app.state.event_bus.unsubscribe(me["id"], queue)

    assert fake_client.closed
    assert not hasattr(app.state, "redis_client")
    assert not hasattr(app.state, "event_bus")
    assert isinstance(app.state.rate_limiter, SlidingWindowLimiter)
    assert isinstance(app.state.refresh_limiter, SlidingWindowLimiter)


async def test_redis_event_bus_immediate_publish_does_not_drop_first_message() -> None:
    broker = _FakeRedisBroker()
    bus = RedisEventBus(_FakeAsyncRedis(broker), key_prefix="ps")  # type: ignore[arg-type]
    await bus.start()
    try:
        queue = bus.subscribe(77)
        # Publish immediately without awaiting a background poll: ensure_subscribed
        # completes pubsub.subscribe before Redis PUBLISH runs.
        await bus.publish(77, {"type": "instant", "message": "hello"})
        event = await asyncio.wait_for(queue.get(), timeout=1.0)
        assert event == {"type": "instant", "message": "hello", "seq": 1}
    finally:
        await bus.aclose()


async def test_redis_event_bus_stream_events_and_finalize_cleanup() -> None:
    broker = _FakeRedisBroker()
    bus = RedisEventBus(
        _FakeAsyncRedis(broker),  # type: ignore[arg-type]
        key_prefix="ps",
        max_subscribers_per_user=MAX_SUBSCRIBERS_PER_USER,
    )
    await bus.start()
    try:
        user = SimpleNamespace(id=99)
        resp = await stream_events(user, bus)  # type: ignore[arg-type]
        assert "ps:events:ch:99" in broker.channels
        stream = resp.body_iterator
        assert isinstance(stream, _EventStream)
        assert await asyncio.wait_for(anext(stream), timeout=1.0) == ": connected\n\n"

        await bus.publish(99, {"type": "assessment.completed", "message": "done"})
        frame = await asyncio.wait_for(anext(stream), timeout=1.0)
        assert frame.startswith("id: 1\nevent: assessment.completed\ndata: ")

        await stream.aclose()
        await _wait_until(lambda: "ps:events:ch:99" not in broker.channels)
    finally:
        await bus.aclose()
        # Finalizing/unsubscribing after aclose() is a safe no-op without RuntimeError.
        bus.unsubscribe(99, asyncio.Queue())


async def test_redis_event_bus_aclose_cancels_inflight_pending_tasks() -> None:
    broker = _FakeRedisBroker()
    bus = RedisEventBus(_FakeAsyncRedis(broker), key_prefix="ps")  # type: ignore[arg-type]
    await bus.start()
    q = bus.subscribe(15)
    assert len(bus._pending_tasks) >= 1
    await bus.aclose()
    assert not bus._pending_tasks
    assert 15 not in bus._subscribers
    del q


async def test_lifespan_restores_limiters_on_startup_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    broker = _FakeRedisBroker()
    fake_client = _FakeAsyncRedis(broker)
    monkeypatch.setenv("PRAGATISHALA_REDIS_URL", "redis://:secret@127.0.0.1:6379/0")
    get_settings.cache_clear()
    monkeypatch.setattr(aioredis, "from_url", lambda url, **_kw: fake_client)

    async def boom() -> None:
        raise RuntimeError("db init failed")

    monkeypatch.setattr("app.main.init_db", boom)
    with pytest.raises(RuntimeError, match="db init failed"):
        async with app.router.lifespan_context(app):
            pass

    assert fake_client.closed
    assert isinstance(app.state.rate_limiter, SlidingWindowLimiter)
    assert isinstance(app.state.refresh_limiter, SlidingWindowLimiter)
    assert not hasattr(app.state, "redis_client")
    assert not hasattr(app.state, "event_bus")
