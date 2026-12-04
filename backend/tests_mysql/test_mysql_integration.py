"""Live MySQL 8.4 integration tests (executed in CI against a MySQL service)."""

import asyncio
import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from app.ai.engine import SkillEngine
from app.config import get_settings
from app.database import Base, dispose_engine, get_engine, get_session_factory, init_db
from app.events import EventBus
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
    LearningPathCreate,
    RegisterRequest,
    ResumeGenerateRequest,
)
from app.services import (
    generate_learning_path,
    generate_resume,
    get_market_insights,
    register_user,
    run_assessment,
)
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

BACKEND_ROOT = Path(__file__).resolve().parent.parent


def _mysql_url() -> str:
    url = os.environ.get("PRAGATISHALA_TEST_MYSQL_URL", "").strip()
    if not url:
        msg = "PRAGATISHALA_TEST_MYSQL_URL must be set to run MySQL integration tests"
        raise RuntimeError(msg)
    return url


def _alembic_config() -> Config:
    cfg = Config(str(BACKEND_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_ROOT / "migrations"))
    return cfg


async def _reset_mysql_schema() -> None:
    """Drop all application and migration tables cleanly on the test MySQL database."""
    try:
        engine = get_engine()
        async with engine.begin() as conn:
            await conn.execute(text("SET FOREIGN_KEY_CHECKS = 0"))
            for table_name in (
                *reversed(Base.metadata.tables),
                "schema_upgrades",
                "alembic_version",
            ):
                await conn.execute(text(f"DROP TABLE IF EXISTS `{table_name}`"))
            await conn.execute(text("SET FOREIGN_KEY_CHECKS = 1"))
    finally:
        await dispose_engine()


@pytest.fixture(autouse=True)
def _mysql_environment(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Point settings at PRAGATISHALA_TEST_MYSQL_URL and reset the engine around each test."""
    monkeypatch.setenv("PRAGATISHALA_DATABASE_URL", _mysql_url())
    monkeypatch.setenv(
        "PRAGATISHALA_JWT_SECRET_KEY",
        os.environ.get("PRAGATISHALA_JWT_SECRET_KEY", "ci-secret-0123456789abcdef-ci-secret"),
    )
    get_settings.cache_clear()
    asyncio.run(dispose_engine())
    asyncio.run(_reset_mysql_schema())
    try:
        yield
    finally:
        asyncio.run(dispose_engine())
        get_settings.cache_clear()


def test_mysql_alembic_upgrade_check_and_init_db_coexistence() -> None:
    """Alembic baseline and init_db() MySQL lock/upgrades coexist with zero drift."""
    cfg = _alembic_config()
    command.upgrade(cfg, "head")
    command.check(cfg)

    async def _run_init() -> list[str]:
        try:
            await init_db()
            async with get_engine().connect() as conn:
                rows = await conn.execute(
                    text("SELECT version FROM schema_upgrades ORDER BY version")
                )
                return list(rows.scalars())
        finally:
            await dispose_engine()

    versions = asyncio.run(_run_init())
    assert versions == [
        "0002-market-reports-model-used",
        "0003-users-email-verified",
    ]
    command.check(cfg)


def test_mysql_concurrent_init_db_is_safe() -> None:
    """Concurrent init_db() calls serialize via MySQL GET_LOCK/RELEASE_LOCK cleanly."""

    async def _run_concurrent() -> list[str]:
        try:
            await asyncio.gather(init_db(), init_db(), init_db())
            async with get_engine().connect() as conn:
                rows = await conn.execute(
                    text("SELECT version FROM schema_upgrades ORDER BY version")
                )
                return list(rows.scalars())
        finally:
            await dispose_engine()

    versions = asyncio.run(_run_concurrent())
    assert versions == [
        "0002-market-reports-model-used",
        "0003-users-email-verified",
    ]


def test_mysql_persistence_and_foreign_key_cascades() -> None:
    """Verify full ORM persistence, market cache, and ON DELETE rules on live MySQL 8.4."""
    cfg = _alembic_config()
    command.upgrade(cfg, "head")

    async def _exercise_models() -> None:
        try:
            factory = get_session_factory()
            bus = EventBus()
            engine = SkillEngine(None)

            async with factory() as session:
                assert isinstance(session, AsyncSession)
                user = await register_user(
                    session,
                    RegisterRequest(
                        email="mysql-learner@example.com",
                        password="super-secret-pass-123",
                        full_name="MySQL Learner",
                    ),
                )
                session.add(
                    RefreshToken(
                        jti="mysql-jti-1",
                        user_id=user.id,
                        expires_at=user.created_at,
                    )
                )
                session.add(
                    AccountActionToken(
                        user_id=user.id,
                        purpose="verify_email",
                        token_hash="a" * 64,
                        expires_at=user.created_at,
                    )
                )
                await session.commit()

                assessment = await run_assessment(
                    session,
                    bus,
                    engine,
                    user,
                    AssessmentCreate(
                        input_text="3 years building Python FastAPI and SQL backends."
                    ),
                )
                path = await generate_learning_path(
                    session,
                    bus,
                    engine,
                    user,
                    LearningPathCreate(
                        assessment_id=assessment.id, target_role="Backend Developer"
                    ),
                )
                await generate_resume(
                    session,
                    bus,
                    engine,
                    user,
                    ResumeGenerateRequest(target_role="Backend Developer"),
                )
                await get_market_insights(session, engine, "Backend Developer")

                # Deleting assessment sets learning_paths.assessment_id to NULL
                # (ON DELETE SET NULL).
                await session.execute(delete(Assessment).where(Assessment.id == assessment.id))
                await session.commit()
                await session.refresh(path)
                assert path.assessment_id is None

                # Deleting user cascades to all owned tables (ON DELETE CASCADE).
                await session.execute(delete(User).where(User.id == user.id))
                await session.commit()

                assert (await session.execute(select(RefreshToken))).scalars().all() == []
                assert (await session.execute(select(AccountActionToken))).scalars().all() == []
                assert (await session.execute(select(LearningPath))).scalars().all() == []
                assert (await session.execute(select(Resume))).scalars().all() == []
                assert len((await session.execute(select(MarketReport))).scalars().all()) == 1
        finally:
            await dispose_engine()

    asyncio.run(_exercise_models())
