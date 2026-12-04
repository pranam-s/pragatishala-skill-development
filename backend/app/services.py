"""Business services bridging routers, the database, and the AI engine."""

import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, cast

from sqlalchemy import CursorResult, delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.engine import RULE_BASED, SkillEngine
from app.config import get_settings
from app.deps import get_user_by_email, user_id_from_subject
from app.email import EmailMessage, EmailSender
from app.events import EventBusProtocol
from app.models import (
    AccountActionToken,
    Assessment,
    LearningPath,
    MarketReport,
    RefreshToken,
    Resume,
    User,
)
from app.schemas import (
    AssessmentCreate,
    AssessmentResult,
    LearningPathContent,
    LearningPathCreate,
    MarketInsights,
    PlatformEvent,
    RegisterRequest,
    ResumeContent,
    ResumeGenerateRequest,
    TokenPair,
    UserUpdate,
)
from app.security import (
    _DUMMY_HASH,
    TokenError,
    create_access_token,
    create_refresh_token_with_meta,
    decode_token_claims,
    generate_action_token,
    hash_action_token,
    hash_password,
    verify_password,
)

logger = logging.getLogger(__name__)

ActionPurpose = Literal["verify_email", "reset_password"]


class AlreadyRegisteredError(Exception):
    """Raised when registering an email that already exists."""


class InvalidCredentialsError(Exception):
    """Raised when login credentials do not match."""


class EmailNotVerifiedError(Exception):
    """Raised when login is blocked until the user verifies their email."""


class InvalidActionTokenError(Exception):
    """Raised when a verification or password-reset token is invalid, used, or expired."""


class NotFoundError(Exception):
    """Raised when a requested resource does not exist or is not owned."""


# ---------------------------------------------------------------------------
# Auth & users
# ---------------------------------------------------------------------------


async def register_user(session: AsyncSession, payload: RegisterRequest) -> User:
    """Create a new user; raises :class:`AlreadyRegisteredError` on duplicates."""
    email = payload.email.lower()
    if await get_user_by_email(session, email) is not None:
        msg = f"an account with {email} already exists"
        raise AlreadyRegisteredError(msg)

    hashed = await asyncio.to_thread(hash_password, payload.password)
    user = User(
        email=email,
        hashed_password=hashed,
        full_name=payload.full_name.strip(),
        target_role=payload.target_role,
        experience_level=payload.experience_level,
    )
    session.add(user)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        msg = f"an account with {email} already exists"
        raise AlreadyRegisteredError(msg) from exc
    await session.refresh(user)
    return user


async def authenticate_user(session: AsyncSession, email: str, password: str) -> User:
    """Verify credentials; raises credential or email-verification errors."""
    if len(password) > 128:
        raise InvalidCredentialsError("incorrect email or password")
    user = await get_user_by_email(session, email)
    if user is None:
        # Burn comparable time to avoid leaking account existence via timing.
        await asyncio.to_thread(verify_password, password, _DUMMY_HASH)
        raise InvalidCredentialsError("incorrect email or password")
    if not await asyncio.to_thread(verify_password, password, user.hashed_password):
        raise InvalidCredentialsError("incorrect email or password")
    if get_settings().require_email_verification and not user.email_verified:
        raise EmailNotVerifiedError("email address is not verified")
    return user


async def _create_action_token(
    session: AsyncSession,
    user_id: int,
    purpose: ActionPurpose,
    ttl_minutes: int,
) -> str:
    """Persist a SHA-256 hashed single-use action token and return its plaintext value."""
    now = datetime.now(UTC)
    await session.execute(
        delete(AccountActionToken)
        .where(
            AccountActionToken.user_id == user_id,
            AccountActionToken.purpose == purpose,
            AccountActionToken.expires_at <= now,
        )
        .execution_options(synchronize_session=False)
    )
    raw_token = generate_action_token()
    record = AccountActionToken(
        user_id=user_id,
        purpose=purpose,
        token_hash=hash_action_token(raw_token),
        expires_at=now + timedelta(minutes=ttl_minutes),
    )
    session.add(record)
    await session.commit()
    return raw_token


async def _consume_action_token(
    session: AsyncSession,
    raw_token: str,
    purpose: ActionPurpose,
) -> AccountActionToken:
    """Atomically claim a single-use action token or raise :class:`InvalidActionTokenError`."""
    token_hash = hash_action_token(raw_token)
    record = (
        await session.execute(
            select(AccountActionToken).where(
                AccountActionToken.token_hash == token_hash,
                AccountActionToken.purpose == purpose,
            )
        )
    ).scalar_one_or_none()
    now = datetime.now(UTC)
    if record is None or record.used_at is not None or _aware(record.expires_at) <= now:
        raise InvalidActionTokenError("invalid or expired token")

    result = cast(
        CursorResult[Any],
        await session.execute(
            update(AccountActionToken)
            .where(
                AccountActionToken.id == record.id,
                AccountActionToken.used_at.is_(None),
                AccountActionToken.expires_at > now,
            )
            .values(used_at=now)
            .execution_options(synchronize_session=False)
        ),
    )
    if result.rowcount != 1:
        raise InvalidActionTokenError("invalid or expired token")
    return record


async def _revoke_unused_action_tokens(
    session: AsyncSession,
    user_id: int,
    purpose: ActionPurpose,
    *,
    now: datetime,
) -> None:
    """Mark all remaining unused action tokens for *user_id* and *purpose* as used."""
    await session.execute(
        update(AccountActionToken)
        .where(
            AccountActionToken.user_id == user_id,
            AccountActionToken.purpose == purpose,
            AccountActionToken.used_at.is_(None),
        )
        .values(used_at=now)
        .execution_options(synchronize_session=False)
    )


async def request_email_verification(
    session: AsyncSession,
    email_sender: EmailSender,
    *,
    user: User | None = None,
    email: str | None = None,
) -> None:
    """Issue a verification token and send a link when an unverified account exists."""
    target = user
    if target is None and email is not None:
        target = await get_user_by_email(session, email)
    if target is None or target.email_verified:
        return

    settings = get_settings()
    raw_token = await _create_action_token(
        session, target.id, "verify_email", settings.verification_token_expire_minutes
    )
    verify_url = f"{settings.frontend_base_url.rstrip('/')}/verify-email?token={raw_token}"
    message = EmailMessage(
        to_email=target.email,
        subject="Verify your PragatiShala email address",
        body_text=(
            "Welcome to PragatiShala.\n\n"
            f"Verify your email address by visiting:\n{verify_url}\n\n"
            f"This link expires in {settings.verification_token_expire_minutes} minutes."
        ),
    )
    try:
        await email_sender.send(message)
    except Exception:
        logger.warning("Failed to dispatch verification email to user_id=%s", target.id)


async def verify_email_token(session: AsyncSession, raw_token: str) -> User:
    """Consume a verification token and mark the owning user's email as verified."""
    record = await _consume_action_token(session, raw_token, "verify_email")
    user = await session.get(User, record.user_id)
    if user is None:
        raise InvalidActionTokenError("invalid or expired token")
    now = datetime.now(UTC)
    user.email_verified = True
    await _revoke_unused_action_tokens(session, user.id, "verify_email", now=now)
    await session.commit()
    await session.refresh(user)
    return user


async def request_password_reset(
    session: AsyncSession,
    email_sender: EmailSender,
    email: str,
) -> None:
    """Issue a reset token and send a link when the email belongs to an account."""
    user = await get_user_by_email(session, email)
    if user is None:
        return

    settings = get_settings()
    raw_token = await _create_action_token(
        session, user.id, "reset_password", settings.reset_token_expire_minutes
    )
    reset_url = f"{settings.frontend_base_url.rstrip('/')}/reset-password?token={raw_token}"
    message = EmailMessage(
        to_email=user.email,
        subject="Reset your PragatiShala password",
        body_text=(
            "We received a request to reset your PragatiShala password.\n\n"
            f"Choose a new password by visiting:\n{reset_url}\n\n"
            f"This link expires in {settings.reset_token_expire_minutes} minutes."
        ),
    )
    try:
        await email_sender.send(message)
    except Exception:
        logger.warning("Failed to dispatch password reset email to user_id=%s", user.id)


async def reset_password_with_token(
    session: AsyncSession,
    raw_token: str,
    new_password: str,
) -> None:
    """Consume a reset token, update Argon2id password, and revoke all active sessions."""
    record = await _consume_action_token(session, raw_token, "reset_password")
    user = await session.get(User, record.user_id)
    if user is None:
        raise InvalidActionTokenError("invalid or expired token")
    hashed = await asyncio.to_thread(hash_password, new_password)
    now = datetime.now(UTC)
    user.hashed_password = hashed
    await _revoke_unused_action_tokens(session, user.id, "reset_password", now=now)
    await revoke_all_user_refresh_tokens(session, user.id, now=now)
    await session.commit()


def _build_token_pair(user_id: int) -> tuple[TokenPair, RefreshToken]:
    settings = get_settings()
    refresh_jwt, jti, expires_at = create_refresh_token_with_meta(str(user_id))
    pair = TokenPair(
        access_token=create_access_token(str(user_id)),
        refresh_token=refresh_jwt,
        expires_in=settings.access_token_expire_minutes * 60,
    )
    record = RefreshToken(jti=jti, user_id=user_id, expires_at=expires_at)
    return pair, record


async def _prune_expired_refresh_tokens(
    session: AsyncSession, user_id: int, *, now: datetime | None = None
) -> None:
    """Delete refresh tokens for *user_id* whose expiry has passed."""
    cutoff = now or datetime.now(UTC)
    await session.execute(
        delete(RefreshToken)
        .where(
            RefreshToken.user_id == user_id,
            RefreshToken.expires_at <= cutoff,
        )
        .execution_options(synchronize_session=False)
    )


async def issue_token_pair(session: AsyncSession, user_id: int) -> TokenPair:
    """Mint a new access + refresh token pair and persist the refresh ``jti``."""
    await _prune_expired_refresh_tokens(session, user_id)
    pair, record = _build_token_pair(user_id)
    session.add(record)
    await session.commit()
    return pair


async def revoke_all_user_refresh_tokens(
    session: AsyncSession, user_id: int, *, now: datetime | None = None
) -> None:
    """Mark every active refresh token for *user_id* as revoked."""
    revoked_at = now or datetime.now(UTC)
    await session.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=revoked_at)
    )


async def rotate_refresh_token(session: AsyncSession, refresh_token: str) -> TokenPair:
    """Validate, rotate, and detect reuse of a persisted refresh token."""
    try:
        claims = decode_token_claims(refresh_token, expected_type="refresh")
    except TokenError as exc:
        raise InvalidCredentialsError("invalid or expired refresh token") from exc

    user_id = user_id_from_subject(claims.subject)
    if user_id is None or await session.get(User, user_id) is None:
        raise InvalidCredentialsError("invalid or expired refresh token")

    stored = await session.get(RefreshToken, claims.jti)
    if stored is None or stored.user_id != user_id:
        raise InvalidCredentialsError("invalid or expired refresh token")

    now = datetime.now(UTC)
    if stored.revoked_at is not None:
        await revoke_all_user_refresh_tokens(session, user_id, now=now)
        await session.commit()
        raise InvalidCredentialsError("invalid or expired refresh token")

    if _aware(stored.expires_at) <= now:
        raise InvalidCredentialsError("invalid or expired refresh token")

    # Conditional update prevents concurrent requests from minting two pairs
    # from the same single-use refresh token.
    result = cast(
        CursorResult[Any],
        await session.execute(
            update(RefreshToken)
            .where(RefreshToken.jti == claims.jti, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
        ),
    )
    if result.rowcount != 1:
        await revoke_all_user_refresh_tokens(session, user_id, now=now)
        await session.commit()
        raise InvalidCredentialsError("invalid or expired refresh token")

    await _prune_expired_refresh_tokens(session, user_id, now=now)
    pair, new_record = _build_token_pair(user_id)
    session.add(new_record)
    await session.commit()
    return pair


async def logout_tokens(
    session: AsyncSession, *, refresh_token: str | None, bearer_token: str | None
) -> None:
    """Revoke the supplied refresh token, or all tokens for the authenticated user."""
    auth_user_id: int | None = None
    if bearer_token:
        try:
            access_claims = decode_token_claims(bearer_token, expected_type="access")
            auth_user_id = user_id_from_subject(access_claims.subject)
        except TokenError:
            auth_user_id = None

    if refresh_token:
        try:
            refresh_claims = decode_token_claims(refresh_token, expected_type="refresh")
        except TokenError:
            return
        refresh_user_id = user_id_from_subject(refresh_claims.subject)
        if refresh_user_id is None:
            return
        if auth_user_id is not None and auth_user_id != refresh_user_id:
            return
        await session.execute(
            update(RefreshToken)
            .where(
                RefreshToken.jti == refresh_claims.jti,
                RefreshToken.user_id == refresh_user_id,
                RefreshToken.revoked_at.is_(None),
            )
            .values(revoked_at=datetime.now(UTC))
        )
        await session.commit()
        return

    if auth_user_id is not None:
        await revoke_all_user_refresh_tokens(session, auth_user_id)
        await session.commit()


def apply_profile_update(user: User, payload: UserUpdate) -> User:
    """Apply profile updates onto *user* (caller commits)."""
    for field_name, value in payload.model_dump(exclude_unset=True).items():
        setattr(user, field_name, value)
    return user


async def update_profile(session: AsyncSession, user: User, payload: UserUpdate) -> User:
    """Apply profile updates and persist them."""
    apply_profile_update(user, payload)
    session.add(user)
    await session.commit()
    await session.refresh(user)
    return user


# ---------------------------------------------------------------------------
# Assessments
# ---------------------------------------------------------------------------


async def run_assessment(
    session: AsyncSession,
    bus: EventBusProtocol,
    engine: SkillEngine,
    user: User,
    payload: AssessmentCreate,
) -> Assessment:
    """Analyze a user's skills narrative and persist the assessment."""
    target_role = payload.target_role or user.target_role
    outcome = await engine.analyze_skills(payload.input_text, target_role)
    result = outcome.value
    if not isinstance(result, AssessmentResult):  # pragma: no cover - defensive
        result = AssessmentResult.model_validate(result.model_dump())

    assessment = Assessment(
        user_id=user.id,
        input_text=payload.input_text,
        target_role=target_role,
        result=result.model_dump(),
        engine_used=outcome.engine_used,
    )
    session.add(assessment)
    await session.commit()
    await session.refresh(assessment)

    await bus.publish(
        user.id,
        PlatformEvent(
            type="assessment.completed",
            message=f"Skill assessment #{assessment.id} completed",
            payload={"assessment_id": assessment.id, "readiness_score": result.readiness_score},
        ).model_dump(),
    )
    return assessment


_MAX_LIST_LIMIT = 100


async def list_assessments(
    session: AsyncSession, user_id: int, *, limit: int = _MAX_LIST_LIMIT
) -> list[Assessment]:
    """Assessments owned by *user_id*, newest first (capped at 100)."""
    capped_limit = max(1, min(limit, _MAX_LIST_LIMIT))
    result = await session.execute(
        select(Assessment)
        .where(Assessment.user_id == user_id)
        .order_by(Assessment.created_at.desc(), Assessment.id.desc())
        .limit(capped_limit)
    )
    return list(result.scalars().all())


async def get_assessment(session: AsyncSession, user_id: int, assessment_id: int) -> Assessment:
    """Fetch one owned assessment or raise :class:`NotFoundError`."""
    assessment = await session.get(Assessment, assessment_id)
    if assessment is None or assessment.user_id != user_id:
        raise NotFoundError("assessment not found")
    return assessment


# ---------------------------------------------------------------------------
# Learning paths
# ---------------------------------------------------------------------------


async def generate_learning_path(
    session: AsyncSession,
    bus: EventBusProtocol,
    engine: SkillEngine,
    user: User,
    payload: LearningPathCreate,
) -> LearningPath:
    """Generate a roadmap from an owned assessment (latest if omitted)."""
    if payload.assessment_id is not None:
        assessment = await get_assessment(session, user.id, payload.assessment_id)
    else:
        existing = await list_assessments(session, user.id, limit=1)
        if not existing:
            msg = "run a skill assessment first or provide an assessment_id"
            raise NotFoundError(msg)
        assessment = existing[0]

    if assessment.result is None:  # pragma: no cover - legacy rows only
        msg = "assessment has no result to build a path from"
        raise NotFoundError(msg)
    assessment_result = AssessmentResult.model_validate(assessment.result)
    target_role = payload.target_role or assessment.target_role

    outcome = await engine.build_learning_path(assessment_result, target_role)
    generated = outcome.value
    if not isinstance(generated, LearningPathContent):  # pragma: no cover - defensive
        generated = LearningPathContent.model_validate(generated.model_dump())
    path = LearningPath(
        user_id=user.id,
        assessment_id=assessment.id,
        target_role=target_role,
        content=generated.model_dump(),
        engine_used=outcome.engine_used,
    )
    session.add(path)
    await session.commit()
    await session.refresh(path)

    await bus.publish(
        user.id,
        PlatformEvent(
            type="learning_path.completed",
            message=f"Learning path #{path.id} generated",
            payload={
                "learning_path_id": path.id,
                "modules": len(generated.modules),
            },
        ).model_dump(),
    )
    return path


async def list_learning_paths(
    session: AsyncSession, user_id: int, *, limit: int = _MAX_LIST_LIMIT
) -> list[LearningPath]:
    """Learning paths owned by *user_id*, newest first (capped at 100)."""
    capped_limit = max(1, min(limit, _MAX_LIST_LIMIT))
    result = await session.execute(
        select(LearningPath)
        .where(LearningPath.user_id == user_id)
        .order_by(LearningPath.created_at.desc(), LearningPath.id.desc())
        .limit(capped_limit)
    )
    return list(result.scalars().all())


async def get_learning_path(session: AsyncSession, user_id: int, path_id: int) -> LearningPath:
    """Fetch one owned learning path or raise :class:`NotFoundError`."""
    path = await session.get(LearningPath, path_id)
    if path is None or path.user_id != user_id:
        raise NotFoundError("learning path not found")
    return path


# ---------------------------------------------------------------------------
# Resumes
# ---------------------------------------------------------------------------


async def generate_resume(
    session: AsyncSession,
    bus: EventBusProtocol,
    engine: SkillEngine,
    user: User,
    payload: ResumeGenerateRequest,
) -> Resume:
    """Draft a structured resume and persist it."""
    outcome = await engine.generate_resume(
        full_name=user.full_name,
        target_role=payload.target_role,
        skills=payload.skills,
        experience_text=payload.experience_text,
        education_text=payload.education_text,
        projects_text=payload.projects_text,
    )
    resume = Resume(
        user_id=user.id,
        title=payload.title.strip() or "My resume",
        target_role=payload.target_role,
        content=outcome.value.model_dump(),
        engine_used=outcome.engine_used,
    )
    session.add(resume)
    await session.commit()
    await session.refresh(resume)

    await bus.publish(
        user.id,
        PlatformEvent(
            type="resume.completed",
            message=f"Resume #{resume.id} drafted",
            payload={"resume_id": resume.id},
        ).model_dump(),
    )
    return resume


async def list_resumes(
    session: AsyncSession, user_id: int, *, limit: int = _MAX_LIST_LIMIT
) -> list[Resume]:
    """Resumes owned by *user_id*, newest first (capped at 100)."""
    capped_limit = max(1, min(limit, _MAX_LIST_LIMIT))
    result = await session.execute(
        select(Resume)
        .where(Resume.user_id == user_id)
        .order_by(Resume.created_at.desc(), Resume.id.desc())
        .limit(capped_limit)
    )
    return list(result.scalars().all())


async def get_resume(session: AsyncSession, user_id: int, resume_id: int) -> Resume:
    """Fetch one owned resume or raise :class:`NotFoundError`."""
    resume = await session.get(Resume, resume_id)
    if resume is None or resume.user_id != user_id:
        raise NotFoundError("resume not found")
    return resume


async def update_resume(
    session: AsyncSession,
    user: User,
    resume_id: int,
    title: str | None,
    content: ResumeContent | None,
) -> Resume:
    """Apply partial updates to an owned resume."""
    resume = await get_resume(session, user.id, resume_id)
    if title is not None:
        resume.title = title.strip() or resume.title
    if content is not None:
        resume.content = content.model_dump()
    await session.commit()
    await session.refresh(resume)
    return resume


# ---------------------------------------------------------------------------
# Market analysis
# ---------------------------------------------------------------------------


def _normalize_role(role: str) -> str:
    return " ".join(role.lower().split())


async def get_market_insights(
    session: AsyncSession,
    engine: SkillEngine,
    role: str,
    refresh: bool = False,
    on_cache_miss: Callable[[], None] | None = None,
) -> tuple[MarketInsights, str, datetime, bool, str | None]:
    """Return insights for *role*, using the cache when fresh.

    Returns ``(insights, engine_used, refreshed_at, was_cached, model_used)``.
    ``refresh`` bypasses the TTL so a bad cached report can be invalidated
    without direct database access.
    """
    role_key = _normalize_role(role)
    now = datetime.now(UTC)

    report = (
        await session.execute(select(MarketReport).where(MarketReport.role == role_key))
    ).scalar_one_or_none()

    settings = get_settings()
    if report is not None and not refresh:
        age_minutes = (now - _aware(report.refreshed_at)).total_seconds() / 60
        if age_minutes <= settings.market_cache_minutes:
            insights = MarketInsights.model_validate(report.content)
            return (
                insights,
                report.engine_used,
                _aware(report.refreshed_at),
                True,
                report.model_used,
            )

    if on_cache_miss is not None:
        on_cache_miss()

    outcome = await engine.market_insights(role_key)
    value = outcome.value
    insights = (
        value
        if isinstance(value, MarketInsights)
        else MarketInsights.model_validate(value.model_dump())
    )

    if report is None:
        report = MarketReport(role=role_key, content=insights.model_dump())
        session.add(report)
    else:
        report.content = insights.model_dump()
        report.refreshed_at = now
    report.engine_used = outcome.engine_used
    report.model_used = outcome.model
    try:
        await session.commit()
    except IntegrityError:
        # Cold-start race: a concurrent request inserted the same role first.
        # The winner's row is a valid fresh report - serve it instead of 500.
        await session.rollback()
        winner = (
            await session.execute(select(MarketReport).where(MarketReport.role == role_key))
        ).scalar_one()
        return (
            MarketInsights.model_validate(winner.content),
            winner.engine_used,
            _aware(winner.refreshed_at),
            True,
            winner.model_used,
        )
    await session.refresh(report)
    return insights, outcome.engine_used, _aware(report.refreshed_at), False, outcome.model


def _aware(value: datetime) -> datetime:
    """SQLite may return naive datetimes; normalize to UTC-aware."""
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value


__all__ = [
    "RULE_BASED",
    "AlreadyRegisteredError",
    "EmailNotVerifiedError",
    "InvalidActionTokenError",
    "InvalidCredentialsError",
    "NotFoundError",
    "apply_profile_update",
    "authenticate_user",
    "generate_learning_path",
    "generate_resume",
    "get_assessment",
    "get_learning_path",
    "get_market_insights",
    "get_resume",
    "issue_token_pair",
    "list_assessments",
    "list_learning_paths",
    "list_resumes",
    "logout_tokens",
    "register_user",
    "request_email_verification",
    "request_password_reset",
    "reset_password_with_token",
    "revoke_all_user_refresh_tokens",
    "rotate_refresh_token",
    "run_assessment",
    "update_profile",
    "update_resume",
    "verify_email_token",
]
