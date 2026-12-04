"""In-process sliding-window rate limiting for sensitive endpoints.

Pure-ASGI middleware: matched requests are counted per client host and
bucket (auth endpoints, LLM-billed generation endpoints); everything else —
including the SSE stream — passes through untouched. Limits come from
``Settings`` so deployments can tune or disable them per environment.

Single-process by design (same scope as the SSE bus): a multi-worker
deployment needs the reverse proxy to enforce the equivalent limits (see
ADR 0007).
"""

import math
import time
from collections import defaultdict, deque
from collections.abc import Callable, Sequence
from urllib.parse import parse_qs

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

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


class SlidingWindowLimiter:
    """Sliding-window request counter keyed by arbitrary strings."""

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
        limiter: SlidingWindowLimiter,
        limits: Callable[[], dict[str, int]],
    ) -> None:
        self.app = app
        self.limiter = limiter
        self.limits = limits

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
        allowed, retry_after, hit = self.limiter.check_hit(key, limit)
        if allowed:
            await self._forward(key, hit, scope, receive, send)
            return
        if _allow_cached_market_probe(scope):
            state = scope.setdefault("state", {})
            if isinstance(state, dict):
                state["_rate_limit_blocked_retry_after"] = retry_after
            await self.app(scope, receive, send)
            return
        await _reject(retry_after)(scope, receive, send)

    async def _forward(
        self, key: str, hit: float | None, scope: Scope, receive: Receive, send: Send
    ) -> None:
        """Forward to the app, un-counting redirect responses and cache hits.

        Starlette answers 'POST /route/' with a 307 to '/route'; without the
        refund, one logical request consumed two hits of the budget.
        """
        refunded = False

        def refund_once() -> None:
            nonlocal refunded
            if not refunded:
                refunded = True
                self.limiter.refund(key, hit)

        state = scope.setdefault("state", {})
        if isinstance(state, dict):
            state["_refund_rate_limit"] = refund_once

        async def send_unless_redirect(message: Message) -> None:
            if message["type"] == "http.response.start" and 300 <= message["status"] < 400:
                refund_once()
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


def refund_current_request(request: Request) -> None:
    """Refund the current request's rate-limit hit (e.g. for warm cache reads)."""
    refund = getattr(request.state, "_refund_rate_limit", None)
    if callable(refund):
        refund()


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
