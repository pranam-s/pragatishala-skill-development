"""FastAPI application factory and ASGI entrypoint.

Run locally with::

    uv run uvicorn app.main:app --reload
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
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
from app.ratelimit import (
    AUTH_BUCKET,
    GENERATION_BUCKET,
    RateLimitMiddleware,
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
    """Start up: configure the AI engine and create tables; dispose on shutdown."""
    settings = get_settings()
    http_client = httpx.AsyncClient(timeout=settings.ai_timeout_seconds)
    try:
        app.state.http_client = http_client
        app.state.skill_engine = SkillEngine(build_provider(settings, client=http_client))
        app.state.email_sender = build_email_sender(settings)
        await init_db()
        yield
    finally:
        await http_client.aclose()
        await dispose_engine()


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
        limiter=app.state.rate_limiter,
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
