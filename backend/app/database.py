"""Async database engine and session management."""

import asyncio
import contextlib
import sqlite3
import weakref
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any

import sqlalchemy
from sqlalchemy import event, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError, OperationalError, SQLAlchemyError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.config import get_settings


class Base(DeclarativeBase):
    """Declarative base for all ORM models."""


@dataclass(frozen=True)
class SchemaUpgrade:
    """One idempotent, versioned step applied to older databases at startup.

    ``create_all`` never alters existing tables, so additive column changes
    need an explicit upgrade step. Alembic stays deferred to the first
    destructive schema change or the first production deployment (ADR 0003);
    this is the bridge until then (ADR 0008).
    """

    version: str
    table: str
    column: str
    ddl: str


SCHEMA_UPGRADES: tuple[SchemaUpgrade, ...] = (
    SchemaUpgrade(
        version="0002-market-reports-model-used",
        table="market_reports",
        column="model_used",
        ddl="ALTER TABLE market_reports ADD COLUMN model_used VARCHAR(120)",
    ),
    SchemaUpgrade(
        version="0003-users-email-verified",
        table="users",
        column="email_verified",
        ddl="ALTER TABLE users ADD COLUMN email_verified BOOLEAN NOT NULL DEFAULT 0",
    ),
)

_SCHEMA_UPGRADES_TABLE = text(
    "CREATE TABLE IF NOT EXISTS schema_upgrades (version VARCHAR(64) PRIMARY KEY)"
)


_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None
_init_locks: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = (
    weakref.WeakKeyDictionary()
)


def _get_init_lock() -> asyncio.Lock:
    """Return the per-event-loop lock serializing startup schema initialization."""
    loop = asyncio.get_running_loop()
    lock = _init_locks.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _init_locks[loop] = lock
    return lock


def _configure_sqlite_connection(dbapi_connection: Any, _connection_record: Any) -> None:
    """Apply durability and integrity PRAGMAs on every SQLite connection."""
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA busy_timeout=5000")
    cursor.execute("PRAGMA foreign_keys=ON")
    with contextlib.suppress(sqlite3.OperationalError):
        cursor.execute("PRAGMA journal_mode=WAL")
    cursor.close()


def _build_engine(database_url: str) -> AsyncEngine:
    """Create a configured AsyncEngine for SQLite or pooled server DBs."""
    if database_url.startswith("sqlite"):
        engine = create_async_engine(database_url, echo=False, connect_args={"timeout": 30})
        event.listen(engine.sync_engine, "connect", _configure_sqlite_connection)
        return engine
    return create_async_engine(
        database_url,
        echo=False,
        pool_pre_ping=True,
        pool_recycle=1800,
    )


def get_engine() -> AsyncEngine:
    """Return the process-wide async engine, creating it on first use."""
    global _engine
    if _engine is None:
        settings = get_settings()
        _engine = _build_engine(settings.database_url)
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    """Return the process-wide session factory, creating it on first use."""
    global _session_factory
    if _session_factory is None:
        _session_factory = async_sessionmaker(
            get_engine(),
            expire_on_commit=False,
        )
    return _session_factory


async def get_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency yielding a database session."""
    factory = get_session_factory()
    async with factory() as session:
        yield session


def _apply_schema_upgrades(connection: Connection) -> None:
    """Bring a database created by an older version up to the current schema.

    Each upgrade runs when its column is missing and is then recorded in
    ``schema_upgrades``; a database that already conforms is stamped so the
    column check is paid once.
    """
    connection.execute(_SCHEMA_UPGRADES_TABLE)
    inspector = sqlalchemy.inspect(connection)
    for upgrade in SCHEMA_UPGRADES:
        recorded = connection.execute(
            text("SELECT 1 FROM schema_upgrades WHERE version = :version"),
            {"version": upgrade.version},
        ).first()
        if recorded is not None:
            continue
        columns = {column["name"] for column in inspector.get_columns(upgrade.table)}
        if upgrade.column not in columns:
            try:
                connection.execute(text(upgrade.ddl))
            except OperationalError:
                inspector.clear_cache()
                refreshed = {column["name"] for column in inspector.get_columns(upgrade.table)}
                if upgrade.column not in refreshed:
                    raise
            inspector.clear_cache()  # later upgrades must re-read altered tables
        try:
            with connection.begin_nested():
                connection.execute(
                    text("INSERT INTO schema_upgrades (version) VALUES (:version)"),
                    {"version": upgrade.version},
                )
        except IntegrityError:
            existing = connection.execute(
                text("SELECT 1 FROM schema_upgrades WHERE version = :version"),
                {"version": upgrade.version},
            ).first()
            if existing is None:
                raise


async def init_db() -> None:
    """Create all tables and apply pending schema upgrades.

    Dev/MVP strategy: ``create_all`` on startup (see docs/adr/0003) plus
    idempotent, versioned column upgrades for tables created by older
    versions (ADR 0008) - ``create_all`` never alters existing tables.
    Idempotent and safe for concurrent SQLite and MySQL startups alike.
    """
    async with _get_init_lock():
        engine = get_engine()
        async with engine.begin() as conn:
            if engine.dialect.name == "sqlite":
                await conn.exec_driver_sql("BEGIN IMMEDIATE")
            mysql_locked = False
            if engine.dialect.name == "mysql":
                got_lock = (
                    await conn.execute(text("SELECT GET_LOCK('pragatishala_init_db', 30)"))
                ).scalar_one()
                if got_lock != 1:
                    msg = "timed out waiting for MySQL init_db advisory lock"
                    raise RuntimeError(msg)
                mysql_locked = True
            try:
                await conn.run_sync(Base.metadata.create_all)
                await conn.run_sync(_apply_schema_upgrades)
            finally:
                if mysql_locked:
                    with contextlib.suppress(SQLAlchemyError):
                        await conn.execute(text("SELECT RELEASE_LOCK('pragatishala_init_db')"))


async def dispose_engine() -> None:
    """Dispose the engine (used on shutdown and between tests)."""
    global _engine, _session_factory
    if _engine is not None:
        await _engine.dispose()
    _engine = None
    _session_factory = None
