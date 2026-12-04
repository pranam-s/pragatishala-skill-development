"""FastAPI application factory and ASGI entrypoint.

Run locally with::

    uv run uvicorn app.main:app --reload
"""

from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from typing import cast

import httpx
import redis.asyncio as aioredis
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import __version__
from app.ai.engine import SkillEngine
from app.ai.provider import build_provider
from app.config import get_settings
from app.database import dispose_engine, init_db
from app.email import build_email_sender
from app.events import EventBus, EventBusProtocol, RedisEventBus
from app.ratelimit import (
    AUTH_BUCKET,
    GENERATION_BUCKET,
    RateLimiter,
    RateLimitMiddleware,
    RedisSlidingWindowLimiter,
    SlidingWindowLimiter,
)
from app.routers import assessments, auth, events, health, learning_paths, market, resumes, users

API_PREFIX = "/api/v1"


_SECURITY_HEADERS: tuple[tuple[str, str], ...] = (
    ("X-Content-Type-Options", "nosniff"),
    ("X-Frame-Options", "DENY"),
    ("Referrer-Policy", "strict-origin-when-cross-origin"),
)


class SecurityHeadersMiddleware:
    """Attach baseline defensive HTTP security headers without buffering streams."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path: str = scope.get("path", "")
        is_auth_route = path.startswith(f"{API_PREFIX}/auth/")

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in _SECURITY_HEADERS:
                    headers[name] = value
                if is_auth_route:
                    headers["Cache-Control"] = "no-store"
            await send(message)

        await self.app(scope, receive, send_with_headers)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Start up: configure engines, optional Redis scaling, and DB; dispose on shutdown."""
    settings = get_settings()
    http_client = httpx.AsyncClient(timeout=settings.ai_timeout_seconds)
    has_prev_rate_limiter = hasattr(app.state, "rate_limiter")
    prev_rate_limiter = getattr(app.state, "rate_limiter", None)
    has_prev_refresh_limiter = hasattr(app.state, "refresh_limiter")
    prev_refresh_limiter = getattr(app.state, "refresh_limiter", None)
    has_prev_event_bus = hasattr(app.state, "event_bus")
    prev_event_bus = getattr(app.state, "event_bus", None)

    def _restore_state() -> None:
        if has_prev_rate_limiter:
            app.state.rate_limiter = prev_rate_limiter
        elif hasattr(app.state, "rate_limiter"):
            delattr(app.state, "rate_limiter")
        if has_prev_refresh_limiter:
            app.state.refresh_limiter = prev_refresh_limiter
        elif hasattr(app.state, "refresh_limiter"):
            delattr(app.state, "refresh_limiter")
        if has_prev_event_bus:
            app.state.event_bus = prev_event_bus
        elif hasattr(app.state, "event_bus"):
            delattr(app.state, "event_bus")
        if hasattr(app.state, "redis_client"):
            delattr(app.state, "redis_client")

    async with AsyncExitStack() as stack:
        stack.callback(_restore_state)
        stack.push_async_callback(dispose_engine)
        stack.push_async_callback(http_client.aclose)

        app.state.http_client = http_client
        app.state.skill_engine = SkillEngine(build_provider(settings, client=http_client))
        app.state.email_sender = build_email_sender(settings)
        if settings.redis_url is not None:
            redis_client = aioredis.from_url(settings.redis_url, decode_responses=True)
            stack.push_async_callback(redis_client.aclose)
            app.state.redis_client = redis_client
            event_bus: EventBusProtocol = RedisEventBus(
                redis_client, key_prefix=settings.redis_key_prefix
            )
            app.state.rate_limiter = RedisSlidingWindowLimiter(
                redis_client, key_prefix=settings.redis_key_prefix
            )
            app.state.refresh_limiter = RedisSlidingWindowLimiter(
                redis_client, key_prefix=settings.redis_key_prefix
            )
        else:
            event_bus = EventBus()
        stack.push_async_callback(event_bus.aclose)
        app.state.event_bus = event_bus
        await event_bus.start()
        await init_db()
        yield


def _rate_limits() -> dict[str, int]:
    """Current per-bucket limits (resolved per request so env changes apply)."""
    settings = get_settings()
    return {
        AUTH_BUCKET: settings.auth_rate_limit_per_minute,
        GENERATION_BUCKET: settings.generation_rate_limit_per_minute,
    }


def create_app() -> FastAPI:
    """Build the configured application instance."""
    settings = get_settings()
    app = FastAPI(
        title=settings.app_name,
        version=__version__,
        lifespan=lifespan,
        # Interactive docs and the OpenAPI schema are disabled unless debug
        # mode is explicitly enabled: they enumerate every endpoint and are
        # served unauthenticated.
        docs_url="/api/docs" if settings.debug else None,
        openapi_url="/api/openapi.json" if settings.debug else None,
    )
    # Rate limiting sits inside CORS so 429 responses still carry CORS
    # headers and the SPA can surface the detail message.
    app.state.rate_limiter = SlidingWindowLimiter()
    app.state.refresh_limiter = SlidingWindowLimiter()
    app.add_middleware(
        RateLimitMiddleware,
        limiter=lambda: cast(RateLimiter, app.state.rate_limiter),
        limits=_rate_limits,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(SecurityHeadersMiddleware)

    app.include_router(health.router)
    for module in (auth, users, assessments, learning_paths, resumes, market, events):
        app.include_router(module.router, prefix=API_PREFIX)
    return app


app = create_app()
