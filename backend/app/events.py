"""Real-time event buses backing the SSE endpoint.

Each connected user gets one or more bounded ``asyncio.Queue`` subscribers.
Services publish :class:`~app.schemas.PlatformEvent` payloads when long-running
AI work finishes.

By default, :class:`EventBus` fans out events in-process for single-worker
deployments. When ``PRAGATISHALA_REDIS_URL`` is configured, :class:`RedisEventBus`
allocates atomic per-user sequence numbers and fans out events over Redis
pub/sub across worker processes (see ``docs/adr/0004-realtime.md``).
"""

import asyncio
import contextlib
import json
import logging
from collections import OrderedDict
from collections.abc import Mapping
from typing import Any, Protocol, runtime_checkable

import redis.asyncio as aioredis
from redis.asyncio.client import PubSub
from redis.exceptions import RedisError

logger = logging.getLogger(__name__)

MAX_SUBSCRIBERS_PER_USER = 5
MAX_TRACKED_USERS = 10_000
_QUEUE_MAXSIZE = 100
_DEFAULT_SEQ_TTL_SECONDS = 7 * 24 * 60 * 60
_DEFAULT_POLL_TIMEOUT = 0.25
_INITIAL_BACKOFF = 0.05
_MAX_BACKOFF = 2.0


class TooManySubscribersError(Exception):
    """Raised when a user exceeds the concurrent SSE subscriber limit."""


@runtime_checkable
class EventBusProtocol(Protocol):
    """Contract shared by in-process and Redis-backed SSE event buses."""

    def subscribe(self, user_id: int) -> asyncio.Queue[dict[str, Any]]:
        """Register a subscriber queue for *user_id* and return it."""
        ...

    def unsubscribe(self, user_id: int, queue: asyncio.Queue[dict[str, Any]]) -> None:
        """Remove a previously registered subscriber queue."""
        ...

    async def publish(self, user_id: int, event: dict[str, Any]) -> None:
        """Publish *event* to subscribers of *user_id*."""
        ...

    async def ensure_subscribed(self, user_id: int) -> None:
        """Ensure any active subscription for *user_id* is ready to receive events."""
        ...

    async def start(self) -> None:
        """Start background resources needed by the bus."""
        ...

    async def aclose(self) -> None:
        """Release background resources cleanly on shutdown."""
        ...


def _deliver_to_queues(
    queues: list[asyncio.Queue[dict[str, Any]]], user_id: int, payload: dict[str, Any]
) -> None:
    """Push *payload* into local subscriber queues without blocking publishers."""
    for queue in queues:
        try:
            queue.put_nowait(payload)
        except asyncio.QueueFull:
            logger.warning("Dropping event for user %s: subscriber queue full", user_id)


class EventBus:
    """In-process per-user fan-out of JSON-serializable events."""

    def __init__(
        self,
        *,
        max_subscribers_per_user: int = MAX_SUBSCRIBERS_PER_USER,
        max_tracked_users: int = MAX_TRACKED_USERS,
    ) -> None:
        self._subscribers: dict[int, set[asyncio.Queue[dict[str, Any]]]] = {}
        # Monotonic per-user counters: a client seeing a gap in ``seq`` knows
        # backpressure dropped events and it must re-sync via REST.
        self._sequences: OrderedDict[int, int] = OrderedDict()
        self._max_subscribers_per_user = max_subscribers_per_user
        self._max_tracked_users = max_tracked_users

    def subscribe(self, user_id: int) -> asyncio.Queue[dict[str, Any]]:
        """Register a queue for *user_id* and return it."""
        queues = self._subscribers.get(user_id)
        if queues is not None and len(queues) >= self._max_subscribers_per_user:
            msg = "too many concurrent event streams"
            raise TooManySubscribersError(msg)
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=_QUEUE_MAXSIZE)
        self._subscribers.setdefault(user_id, set()).add(queue)
        return queue

    def unsubscribe(self, user_id: int, queue: asyncio.Queue[dict[str, Any]]) -> None:
        """Remove a previously registered queue."""
        queues = self._subscribers.get(user_id)
        if queues is not None:
            queues.discard(queue)
            if not queues:
                del self._subscribers[user_id]

    async def publish(self, user_id: int, event: dict[str, Any]) -> None:
        """Fan *event* out to every subscriber of *user_id*.

        Slow consumers never block publishers: full queues are dropped with a
        warning. The stamped ``seq`` lets clients detect the gap and re-fetch
        authoritative state via REST.
        """
        queues = list(self._subscribers.get(user_id, ()))
        sequence = self._sequences.get(user_id, 0) + 1
        self._sequences[user_id] = sequence
        self._sequences.move_to_end(user_id)
        while len(self._sequences) > self._max_tracked_users:
            self._sequences.popitem(last=False)
        stamped = {**event, "seq": sequence}
        _deliver_to_queues(queues, user_id, stamped)

    async def ensure_subscribed(self, user_id: int) -> None:
        """No-op readiness hook matching :class:`EventBusProtocol`."""

    async def start(self) -> None:
        """No-op startup hook matching :class:`EventBusProtocol`."""

    async def aclose(self) -> None:
        """No-op shutdown hook matching :class:`EventBusProtocol`."""


class RedisEventBus:
    """Multi-worker event bus backed by Redis pub/sub and atomic counters."""

    def __init__(
        self,
        redis_client: aioredis.Redis,
        *,
        key_prefix: str = "pragatishala",
        max_subscribers_per_user: int = MAX_SUBSCRIBERS_PER_USER,
        seq_ttl_seconds: int = _DEFAULT_SEQ_TTL_SECONDS,
        poll_timeout: float = _DEFAULT_POLL_TIMEOUT,
        initial_backoff: float = _INITIAL_BACKOFF,
        max_backoff: float = _MAX_BACKOFF,
    ) -> None:
        self._redis = redis_client
        self._key_prefix = key_prefix
        self._max_subscribers_per_user = max_subscribers_per_user
        self._seq_ttl_seconds = seq_ttl_seconds
        self._poll_timeout = poll_timeout
        self._initial_backoff = initial_backoff
        self._max_backoff = max_backoff

        self._subscribers: dict[int, set[asyncio.Queue[dict[str, Any]]]] = {}
        self._subscribed_channels: set[str] = set()
        self._pubsub: PubSub | None = None
        self._listener_task: asyncio.Task[None] | None = None
        self._pending_tasks: set[asyncio.Task[None]] = set()
        self._wake_event: asyncio.Event | None = None
        self._sub_lock: asyncio.Lock | None = None
        self._closed = False

    def _channel_name(self, user_id: int) -> str:
        return f"{self._key_prefix}:events:ch:{user_id}"

    def _seq_key(self, user_id: int) -> str:
        return f"{self._key_prefix}:events:seq:{user_id}"

    def _parse_user_id(self, raw_channel: object) -> int | None:
        channel = (
            raw_channel.decode("utf-8", errors="replace")
            if isinstance(raw_channel, bytes)
            else str(raw_channel)
        )
        prefix = f"{self._key_prefix}:events:ch:"
        if not channel.startswith(prefix):
            return None
        suffix = channel.removeprefix(prefix)
        return int(suffix) if suffix.isascii() and suffix.isdigit() else None

    def _get_wake_event(self) -> asyncio.Event:
        if self._wake_event is None:
            self._wake_event = asyncio.Event()
        return self._wake_event

    def _get_sub_lock(self) -> asyncio.Lock:
        if self._sub_lock is None:
            self._sub_lock = asyncio.Lock()
        return self._sub_lock

    def _trigger_channel_sync(self) -> None:
        if self._closed:
            return
        if self._listener_task is None or self._listener_task.done():
            return
        if not self._subscribers and self._pubsub is None and not self._subscribed_channels:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if loop.is_closed():
            return
        if self._wake_event is not None:
            self._wake_event.set()
        try:
            task = loop.create_task(self._sync_channels())
        except RuntimeError:
            return
        self._pending_tasks.add(task)
        task.add_done_callback(self._pending_tasks.discard)

    def subscribe(self, user_id: int) -> asyncio.Queue[dict[str, Any]]:
        """Register a local queue for *user_id* and subscribe to its Redis channel."""
        queues = self._subscribers.get(user_id)
        if queues is not None and len(queues) >= self._max_subscribers_per_user:
            msg = "too many concurrent event streams"
            raise TooManySubscribersError(msg)
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=_QUEUE_MAXSIZE)
        is_first = not queues
        self._subscribers.setdefault(user_id, set()).add(queue)
        if is_first:
            self._trigger_channel_sync()
        return queue

    def unsubscribe(self, user_id: int, queue: asyncio.Queue[dict[str, Any]]) -> None:
        """Remove *queue* and unsubscribe from Redis when no local subscribers remain."""
        queues = self._subscribers.get(user_id)
        if queues is None:
            return
        queues.discard(queue)
        if not queues:
            del self._subscribers[user_id]
            self._trigger_channel_sync()

    async def ensure_subscribed(self, user_id: int) -> None:
        """Wait for a pending Redis channel subscription for *user_id* to register."""
        if (
            self._closed
            or user_id not in self._subscribers
            or self._listener_task is None
            or self._listener_task.done()
        ):
            return
        if self._channel_name(user_id) not in self._subscribed_channels:
            await self._sync_channels()

    async def publish(self, user_id: int, event: dict[str, Any]) -> None:
        """Allocate a Redis sequence number and publish *event* to the user's channel."""
        await self.ensure_subscribed(user_id)
        seq_key = self._seq_key(user_id)
        channel = self._channel_name(user_id)
        try:
            seq = int(await self._redis.incr(seq_key))
            if seq == 1 or seq % 100 == 0:
                await self._redis.expire(seq_key, self._seq_ttl_seconds)
            stamped = {**event, "seq": seq}
            payload_json = json.dumps(stamped, default=str)
            await self._redis.publish(channel, payload_json)
        except RedisError as exc:
            logger.warning("Failed to publish Redis event for user %s: %s", user_id, exc)

    async def start(self) -> None:
        """Start the background pub/sub listener loop."""
        self._closed = False
        self._get_wake_event()
        self._get_sub_lock()
        if self._listener_task is None or self._listener_task.done():
            self._listener_task = asyncio.create_task(self._listen_loop())
        if self._subscribers:
            self._get_wake_event().set()

    async def aclose(self) -> None:
        """Stop the listener loop, cancel pending sync tasks, and close pub/sub."""
        self._closed = True
        if self._wake_event is not None:
            self._wake_event.set()
        if self._listener_task is not None:
            self._listener_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._listener_task
            self._listener_task = None
        for task in list(self._pending_tasks):
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._pending_tasks.clear()
        await self._reset_pubsub()
        self._subscribers.clear()

    async def _reset_pubsub(self) -> None:
        self._subscribed_channels.clear()
        if self._pubsub is not None:
            pubsub = self._pubsub
            self._pubsub = None
            with contextlib.suppress(RedisError, RuntimeError):
                await pubsub.aclose()

    async def _sync_channels(self) -> None:
        async with self._get_sub_lock():
            if self._closed:
                return
            desired = {self._channel_name(uid) for uid in self._subscribers}
            to_sub = sorted(desired - self._subscribed_channels)
            to_unsub = sorted(self._subscribed_channels - desired)
            if not to_sub and not to_unsub:
                return
            if self._pubsub is None:
                if not desired:
                    return
                self._pubsub = self._redis.pubsub()
            try:
                if to_sub:
                    await self._pubsub.subscribe(*to_sub)
                    self._subscribed_channels.update(to_sub)
                if to_unsub:
                    await self._pubsub.unsubscribe(*to_unsub)
                    self._subscribed_channels.difference_update(to_unsub)
            except RedisError as exc:
                logger.warning("Redis pub/sub channel sync failed: %s", exc)
                await self._reset_pubsub()
                return
            if self._subscribed_channels and self._wake_event is not None:
                self._wake_event.set()

    async def _listen_loop(self) -> None:
        backoff = self._initial_backoff
        wake = self._get_wake_event()
        while not self._closed:
            if not self._subscribers:
                if self._subscribed_channels:
                    await self._sync_channels()
                wake.clear()
                if not self._subscribers and not self._closed:
                    await wake.wait()
                continue

            await self._sync_channels()
            if not self._subscribed_channels or self._pubsub is None:
                if self._subscribers and not self._closed:
                    await asyncio.sleep(backoff)
                    backoff = min(backoff * 2, self._max_backoff)
                continue

            try:
                message = await self._pubsub.get_message(
                    ignore_subscribe_messages=True, timeout=self._poll_timeout
                )
            except RedisError as exc:
                logger.warning(
                    "Redis pub/sub listener error; reconnecting in %.2fs: %s", backoff, exc
                )
                await self._reset_pubsub()
                if not self._closed:
                    await asyncio.sleep(backoff)
                    backoff = min(backoff * 2, self._max_backoff)
                continue
            except RuntimeError:
                await self._reset_pubsub()
                continue

            backoff = self._initial_backoff
            if message is not None and message.get("type") == "message":
                self._dispatch_pubsub_message(message)

    def _dispatch_pubsub_message(self, message: Mapping[str, Any]) -> None:
        user_id = self._parse_user_id(message.get("channel"))
        if user_id is None:
            return
        raw_data = message.get("data")
        if isinstance(raw_data, bytes):
            raw_data = raw_data.decode("utf-8", errors="replace")
        if not isinstance(raw_data, str):
            logger.warning("Ignoring non-string pub/sub payload for user %s", user_id)
            return
        try:
            payload = json.loads(raw_data)
        except json.JSONDecodeError:
            logger.warning("Ignoring malformed JSON pub/sub payload for user %s", user_id)
            return
        if not isinstance(payload, dict):
            logger.warning("Ignoring non-object pub/sub payload for user %s", user_id)
            return
        queues = list(self._subscribers.get(user_id, ()))
        _deliver_to_queues(queues, user_id, payload)


_bus = EventBus()


def get_event_bus() -> EventBus:
    """Module-level singleton used as fallback when app state has no event bus."""
    return _bus
