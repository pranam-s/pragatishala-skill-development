"""Shared FastAPI dependencies."""

import hmac
from typing import Annotated, cast

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.engine import SkillEngine
from app.config import get_settings
from app.database import get_session, get_session_factory
from app.email import EmailSender, build_email_sender
from app.events import EventBusProtocol
from app.events import get_event_bus as get_default_event_bus
from app.models import User
from app.ratelimit import RateLimiter
from app.security import TokenError, decode_token

oauth2_scheme_optional = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)


def get_event_bus(request: Request) -> EventBusProtocol:
    """Return the configured event bus (falling back to the in-process singleton)."""
    bus = getattr(request.app.state, "event_bus", None)
    if bus is not None:
        return cast(EventBusProtocol, bus)
    return get_default_event_bus()


SessionDep = Annotated[AsyncSession, Depends(get_session)]
BusDep = Annotated[EventBusProtocol, Depends(get_event_bus)]
OptionalOAuth2Bearer = Annotated[str | None, Depends(oauth2_scheme_optional)]

_UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def get_skill_engine(request: Request) -> SkillEngine:
    """Return the engine configured at startup (AI provider or offline)."""
    engine: SkillEngine = request.app.state.skill_engine
    return engine


def get_refresh_limiter(request: Request) -> RateLimiter:
    """Return the per-user market-refresh rate limiter."""
    limiter: RateLimiter = request.app.state.refresh_limiter
    return limiter


def get_email_sender(request: Request) -> EmailSender:
    """Return the configured email sender (or build one from current settings)."""
    sender = getattr(request.app.state, "email_sender", None)
    if sender is not None:
        return cast(EmailSender, sender)
    return build_email_sender(get_settings())


EngineDep = Annotated[SkillEngine, Depends(get_skill_engine)]
RefreshLimiterDep = Annotated[RateLimiter, Depends(get_refresh_limiter)]
EmailSenderDep = Annotated[EmailSender, Depends(get_email_sender)]


def _credentials_exception() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )


def verify_csrf_token(request: Request) -> None:
    """Validate double-submit CSRF cookie and header in constant time."""
    settings = get_settings()
    csrf_cookie = request.cookies.get(settings.csrf_cookie_name)
    csrf_header = request.headers.get(settings.csrf_header_name)
    if not csrf_cookie or not csrf_header or not hmac.compare_digest(csrf_cookie, csrf_header):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="missing or invalid CSRF token",
        )


def _extract_bearer_or_cookie_access(
    request: Request,
    bearer_token: OptionalOAuth2Bearer,
) -> str:
    """Resolve an access JWT from Authorization Bearer or HttpOnly cookie."""
    if bearer_token is not None:
        return bearer_token
    settings = get_settings()
    cookie_token = request.cookies.get(settings.access_cookie_name)
    if not cookie_token:
        raise _credentials_exception()
    if request.method in _UNSAFE_METHODS:
        verify_csrf_token(request)
    return cookie_token


def _decode_access_user_id(token: str) -> int:
    try:
        subject = decode_token(token, expected_type="access")
    except TokenError as exc:
        raise _credentials_exception() from exc
    user_id = user_id_from_subject(subject)
    if user_id is None:
        raise _credentials_exception()
    return user_id


async def get_current_user(
    request: Request,
    bearer_token: OptionalOAuth2Bearer,
    session: SessionDep,
) -> User:
    """Resolve the authenticated user from a bearer or cookie access token."""
    token = _extract_bearer_or_cookie_access(request, bearer_token)
    user_id = _decode_access_user_id(token)
    user = await session.get(User, user_id)
    if user is None:
        raise _credentials_exception()
    return user


async def get_optional_current_user(
    request: Request,
    bearer_token: OptionalOAuth2Bearer,
    session: SessionDep,
) -> User | None:
    """Resolve the authenticated user when credentials are present, else None."""
    settings = get_settings()
    has_cookie = bool(request.cookies.get(settings.access_cookie_name))
    if bearer_token is None and not has_cookie:
        return None
    return await get_current_user(request, bearer_token, session)


async def get_current_user_stateless(
    request: Request,
    bearer_token: OptionalOAuth2Bearer,
) -> User:
    """Resolve the authenticated user using a short-lived session closed before return.

    Used by long-lived streaming endpoints (SSE) so the response generator
    never pins a pooled database connection across the stream lifetime.
    """
    token = _extract_bearer_or_cookie_access(request, bearer_token)
    user_id = _decode_access_user_id(token)
    factory = get_session_factory()
    async with factory() as session:
        user = await session.get(User, user_id)
    if user is None:
        raise _credentials_exception()
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]
OptionalCurrentUser = Annotated[User | None, Depends(get_optional_current_user)]
CurrentUserStateless = Annotated[User, Depends(get_current_user_stateless)]


def user_id_from_subject(subject: str) -> int | None:
    """Parse a JWT subject into a user id, or None when malformed.

    ASCII digits only: ``str.isdigit`` also accepts characters like "²" that
    ``int()`` rejects, which would turn this defensive path into a 500.
    """
    return int(subject) if subject.isascii() and subject.isdigit() else None


async def get_user_by_email(session: AsyncSession, email: str) -> User | None:
    """Fetch a user by lowercased email, or None."""
    result = await session.execute(select(User).where(User.email == email.lower()))
    return result.scalar_one_or_none()
