"""Sliding-window rate limiting for sensitive endpoints.

Pure-ASGI middleware: matched requests are counted per client host and
bucket (auth endpoints, LLM-billed generation endpoints); everything else —
including the SSE stream — passes through untouched. Limits come from
``Settings`` so deployments can tune or disable them per environment.

By default, :class:`SlidingWindowLimiter` stores hits in process memory for
single-worker deployments. When ``PRAGATISHALA_REDIS_URL`` is configured,
:class:`RedisSlidingWindowLimiter` uses an atomic Redis Lua script over sorted
sets so multiple workers share rate limits and per-user market refresh budgets
(see ``docs/adr/0007-rate-limiting.md``).
"""

import inspect
import logging
import math
import time
import uuid
from collections import defaultdict, deque
from collections.abc import Callable, Sequence
from typing import Protocol, runtime_checkable
from urllib.parse import parse_qs

import redis.asyncio as aioredis
from redis.exceptions import RedisError
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

logger = logging.getLogger(__name__)

WINDOW_SECONDS = 60.0

RouteRule = tuple[str, str, str]  # (method, path, bucket)

AUTH_BUCKET = "auth"
GENERATION_BUCKET = "generation"

# The LLM-billed endpoints: with a provider key configured, unthrottled
# access converts into an open tap on the owner's provider budget.
RULES: tuple[RouteRule, ...] = (
    ("POST", "/api/v1/auth/login", AUTH_BUCKET),
    ("POST", "/api/v1/auth/register", AUTH_BUCKET),
    ("POST", "/api/v1/auth/refresh", AUTH_BUCKET),
    ("POST", "/api/v1/auth/logout", AUTH_BUCKET),
    ("POST", "/api/v1/auth/verify-email/request", AUTH_BUCKET),
    ("POST", "/api/v1/auth/verify-email", AUTH_BUCKET),
    ("POST", "/api/v1/auth/forgot-password", AUTH_BUCKET),
    ("POST", "/api/v1/auth/reset-password", AUTH_BUCKET),
    ("POST", "/api/v1/assessments", GENERATION_BUCKET),
    ("POST", "/api/v1/learning-paths/generate", GENERATION_BUCKET),
    ("POST", "/api/v1/resumes/generate", GENERATION_BUCKET),
    ("GET", "/api/v1/market/insights", GENERATION_BUCKET),
)

_CHECK_HIT_SCRIPT = """
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]))
local count = redis.call('ZCARD', KEYS[1])
local limit = tonumber(ARGV[3])
if count >= limit then
    local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
    local oldest_ms = #oldest >= 2 and tonumber(oldest[2]) or tonumber(ARGV[2])
    return {0, oldest_ms}
end
redis.call('ZADD', KEYS[1], tonumber(ARGV[2]), ARGV[5])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]))
return {1, 0}
"""


@runtime_checkable
class RateLimiter(Protocol):
    """Async sliding-window limiter interface for middleware and endpoints."""

    async def acheck(
        self, key: str, limit: int, window: float = WINDOW_SECONDS
    ) -> tuple[bool, int]:
        """Record a hit for *key* and return ``(allowed, retry_after_seconds)``."""
        ...

    async def acheck_hit(
        self, key: str, limit: int, window: float = WINDOW_SECONDS
    ) -> tuple[bool, int, object | None]:
        """Record a hit for *key* and return ``(allowed, retry_after_seconds, hit_token)``."""
        ...

    async def arefund(self, key: str, hit: object | None = None) -> None:
        """Remove a previously recorded hit for *key*."""
        ...


class SlidingWindowLimiter:
    """In-process sliding-window request counter keyed by arbitrary strings."""

    # Sweep cadence: fully-expired buckets are dropped once every N checks so
    # a flood of unique keys cannot grow memory without bound.
    _SWEEP_EVERY = 512

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._windows: dict[str, float] = {}
        self._checks = 0

    def check(self, key: str, limit: int, window: float = WINDOW_SECONDS) -> tuple[bool, int]:
        """Record a hit for *key*; return ``(allowed, retry_after_seconds)``.

        ``retry_after_seconds`` is 0 for allowed requests and otherwise the
        whole seconds until the window frees up (minimum 1).
        """
        allowed, retry_after, _hit = self.check_hit(key, limit, window)
        return allowed, retry_after

    def check_hit(
        self, key: str, limit: int, window: float = WINDOW_SECONDS
    ) -> tuple[bool, int, float | None]:
        """Record a hit for *key* and return ``(allowed, retry_after_seconds, hit_token)``."""
        if limit <= 0:
            return False, max(1, math.ceil(window)), None
        now = self._clock()
        hits = self._hits[key]
        cutoff = now - window
        while hits and hits[0] <= cutoff:
            hits.popleft()
        if len(hits) >= limit:
            return False, max(1, math.ceil(hits[0] + window - now)), None
        hits.append(now)
        self._windows[key] = window
        self._checks += 1
        if self._checks % self._SWEEP_EVERY == 0:
            self._drop_expired(now)
        return True, 0, now

    def refund(self, key: str, hit: float | None = None) -> None:
        """Remove a recorded hit for *key* (used to un-count redirects and cache hits).

        When *hit* is supplied, removes that specific recorded timestamp from the
        right instead of blindly popping another interleaved caller's hit.
        """
        hits = self._hits.get(key)
        if not hits:
            return
        if hit is None:
            hits.pop()
            return
        for idx in range(len(hits) - 1, -1, -1):
            if hits[idx] == hit:
                del hits[idx]
                return

    async def acheck(
        self, key: str, limit: int, window: float = WINDOW_SECONDS
    ) -> tuple[bool, int]:
        """Async adapter for :meth:`check`."""
        return self.check(key, limit, window)

    async def acheck_hit(
        self, key: str, limit: int, window: float = WINDOW_SECONDS
    ) -> tuple[bool, int, float | None]:
        """Async adapter for :meth:`check_hit`."""
        return self.check_hit(key, limit, window)

    async def arefund(self, key: str, hit: object | None = None) -> None:
        """Async adapter for :meth:`refund`."""
        token = float(hit) if isinstance(hit, int | float) and not isinstance(hit, bool) else None
        self.refund(key, token)

    def _drop_expired(self, now: float) -> None:
        """Forget buckets whose every recorded hit is older than their window."""
        stale = [
            key
            for key, hits in self._hits.items()
            if not hits or hits[-1] <= now - self._windows.get(key, WINDOW_SECONDS)
        ]
        for key in stale:
            del self._hits[key]
            self._windows.pop(key, None)

    def reset(self) -> None:
        """Forget all recorded hits (used by the test suite for isolation)."""
        self._hits.clear()
        self._windows.clear()
        self._checks = 0


class RedisSlidingWindowLimiter:
    """Shared multi-worker sliding-window limiter backed by Redis sorted sets.

    Uses an atomic Lua script over ZSET scores (Unix epoch milliseconds) and
    unique ``<now_ms>:<uuid>`` member tokens so targeted refunds remove only
    the caller's own hit. Fails open with a warning on ``RedisError`` so a
    transient Redis outage never locks out learners.
    """

    def __init__(
        self,
        redis_client: aioredis.Redis,
        *,
        key_prefix: str = "pragatishala",
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._redis = redis_client
        self._key_prefix = key_prefix
        self._clock = clock
        self._check_script = redis_client.register_script(_CHECK_HIT_SCRIPT)

    def _redis_key(self, key: str) -> str:
        return f"{self._key_prefix}:rl:{key}"

    async def check(self, key: str, limit: int, window: float = WINDOW_SECONDS) -> tuple[bool, int]:
        """Record a hit for *key* and return ``(allowed, retry_after_seconds)``."""
        allowed, retry_after, _hit = await self.check_hit(key, limit, window)
        return allowed, retry_after

    async def check_hit(
        self, key: str, limit: int, window: float = WINDOW_SECONDS
    ) -> tuple[bool, int, str | None]:
        """Record a hit for *key* in Redis and return ``(allowed, retry_after, token)``."""
        if limit <= 0:
            return False, max(1, math.ceil(window)), None
        window_ms = max(1, math.ceil(window * 1000))
        now_ms = int(self._clock() * 1000)
        cutoff_ms = now_ms - window_ms
        token = f"{now_ms}:{uuid.uuid4().hex}"
        redis_key = self._redis_key(key)
        try:
            raw_result = await self._check_script(
                keys=[redis_key],
                args=[cutoff_ms, now_ms, limit, window_ms, token],
            )
        except RedisError as exc:
            logger.warning("Redis rate limiter check failed for %s; failing open: %s", key, exc)
            return True, 0, None

        allowed = bool(int(raw_result[0]))
        if allowed:
            return True, 0, token
        oldest_ms = int(float(raw_result[1]))
        remaining_ms = (oldest_ms + window_ms) - now_ms
        retry_after = max(1, math.ceil(remaining_ms / 1000.0))
        return False, retry_after, None

    async def refund(self, key: str, hit: object | None = None) -> None:
        """Remove a specific *hit* token for *key* from Redis (no-op if None/missing)."""
        if not isinstance(hit, str) or not hit:
            return
        try:
            await self._redis.zrem(self._redis_key(key), hit)
        except RedisError as exc:
            logger.warning("Redis rate limiter refund failed for %s: %s", key, exc)

    acheck = check
    acheck_hit = check_hit
    arefund = refund


def _canonical(path: str) -> str:
    """Slash-insensitive form so '/route/' matches the '/route' rule."""
    return path.rstrip("/") or "/"


def bucket_for(method: str, path: str, rules: Sequence[RouteRule] = RULES) -> str | None:
    """Return the rate-limit bucket for a route, or None when unthrottled."""
    canonical = _canonical(path)
    for rule_method, rule_path, bucket in rules:
        if method == rule_method and canonical == _canonical(rule_path):
            return bucket
    return None


class RateLimitMiddleware:
    """Reject requests that exceed their bucket's per-client limit with 429."""

    def __init__(
        self,
        app: ASGIApp,
        limiter: RateLimiter | Callable[[], RateLimiter],
        limits: Callable[[], dict[str, int]],
    ) -> None:
        self.app = app
        self.limiter = limiter
        self.limits = limits

    def _current_limiter(self) -> RateLimiter:
        return self.limiter() if callable(self.limiter) else self.limiter

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        bucket = bucket_for(scope.get("method", ""), scope.get("path", ""))
        if bucket is None or (limit := self.limits().get(bucket, 0)) <= 0:
            await self.app(scope, receive, send)
            return
        client = scope.get("client")
        key = f"{bucket}:{client[0] if client else 'unknown'}"
        limiter = self._current_limiter()
        allowed, retry_after, hit = await limiter.acheck_hit(key, limit)
        if allowed:
            await self._forward(limiter, key, hit, scope, receive, send)
            return
        if _allow_cached_market_probe(scope):
            state = scope.setdefault("state", {})
            if isinstance(state, dict):
                state["_rate_limit_blocked_retry_after"] = retry_after
            await self.app(scope, receive, send)
            return
        await _reject(retry_after)(scope, receive, send)

    async def _forward(
        self,
        limiter: RateLimiter,
        key: str,
        hit: object | None,
        scope: Scope,
        receive: Receive,
        send: Send,
    ) -> None:
        """Forward to the app, un-counting redirect responses and cache hits.

        Starlette answers 'POST /route/' with a 307 to '/route'; without the
        refund, one logical request consumed two hits of the budget.
        """
        refunded = False

        async def refund_once() -> None:
            nonlocal refunded
            if not refunded:
                refunded = True
                await limiter.arefund(key, hit)

        state = scope.setdefault("state", {})
        if isinstance(state, dict):
            state["_refund_rate_limit"] = refund_once

        async def send_unless_redirect(message: Message) -> None:
            if message["type"] == "http.response.start" and 300 <= message["status"] < 400:
                await refund_once()
            await send(message)

        await self.app(scope, receive, send_unless_redirect)


def _allow_cached_market_probe(scope: Scope) -> bool:
    """Let non-refresh market reads check the DB cache before enforcing 429."""
    if (
        scope.get("method") != "GET"
        or _canonical(scope.get("path", "")) != "/api/v1/market/insights"
    ):
        return False
    query = parse_qs(scope.get("query_string", b"").decode("latin-1"))
    return not any(
        val.lower() in {"1", "true", "t", "yes", "y", "on"} for val in query.get("refresh", ())
    )


async def refund_current_request(request: Request) -> None:
    """Refund the current request's rate-limit hit (e.g. for warm cache reads)."""
    refund = getattr(request.state, "_refund_rate_limit", None)
    if callable(refund):
        result = refund()
        if inspect.isawaitable(result):
            await result


def blocked_retry_after(request: Request) -> int | None:
    """Return deferred Retry-After seconds when middleware let a cache probe pass."""
    retry_after = getattr(request.state, "_rate_limit_blocked_retry_after", None)
    if isinstance(retry_after, int) and not isinstance(retry_after, bool):
        return retry_after
    return None


def _reject(retry_after: int) -> ASGIApp:
    return JSONResponse(
        {"detail": "Too many requests"},
        status_code=429,
        headers={"Retry-After": str(retry_after)},
    )
