"""Tests for database engine/session lifecycle."""

import asyncio
import sqlite3
from pathlib import Path
from typing import Any

import app.database as database_module
import httpx
import pytest
import sqlalchemy
from app.ai.engine import SkillEngine
from app.config import get_settings
from app.database import (
    Base,
    _apply_schema_upgrades,
    _build_engine,
    _get_init_lock,
    dispose_engine,
    get_engine,
    get_session,
    get_session_factory,
    init_db,
)
from app.main import app
from app.models import User
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.conftest import login_headers


def _database_path() -> str:
    url = get_settings().database_url
    prefix = "sqlite+aiosqlite:///"
    assert url.startswith(prefix)
    return url.removeprefix(prefix)


def _create_legacy_market_reports(path: str) -> None:
    """Reproduce the pre-`model_used` market_reports table schema."""
    conn = sqlite3.connect(path)
    conn.execute(
        "CREATE TABLE market_reports ("
        "id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "
        "role VARCHAR(120) NOT NULL, "
        "content JSON NOT NULL, "
        "engine_used VARCHAR(40) NOT NULL, "
        "refreshed_at DATETIME, "
        "created_at DATETIME)"
    )
    conn.commit()
    conn.close()


def _create_legacy_users(path: str) -> None:
    """Reproduce the pre-`email_verified` users table schema."""
    conn = sqlite3.connect(path)
    conn.execute(
        "CREATE TABLE users ("
        "id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "
        "email VARCHAR(320) NOT NULL UNIQUE, "
        "hashed_password VARCHAR(255) NOT NULL, "
        "full_name VARCHAR(200) NOT NULL DEFAULT '', "
        "target_role VARCHAR(120), "
        "experience_level VARCHAR(40), "
        "created_at DATETIME, "
        "updated_at DATETIME)"
    )
    conn.commit()
    conn.close()


async def _table_columns(table: str) -> set[str]:
    async with get_engine().connect() as conn:
        return await conn.run_sync(
            lambda sync_conn: {column["name"] for column in inspect(sync_conn).get_columns(table)}
        )


async def _market_reports_columns() -> set[str]:
    return await _table_columns("market_reports")


async def _applied_upgrade_versions() -> list[str]:
    async with get_engine().connect() as conn:
        return list((await conn.execute(text("SELECT version FROM schema_upgrades"))).scalars())


def test_engine_is_cached(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv(
        "PRAGATISHALA_DATABASE_URL", f"sqlite+aiosqlite:///{(tmp_path / 'x.db').as_posix()}"
    )
    get_settings.cache_clear()
    engine = get_engine()
    assert get_engine() is engine
    get_settings.cache_clear()


async def test_session_factory_is_cached(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv(
        "PRAGATISHALA_DATABASE_URL", f"sqlite+aiosqlite:///{(tmp_path / 'y.db').as_posix()}"
    )
    get_settings.cache_clear()
    factory = get_session_factory()
    assert get_session_factory() is factory
    get_settings.cache_clear()


async def test_init_db_is_idempotent(initialized_db: None) -> None:
    del initialized_db
    await init_db()
    await init_db()  # second run must not fail
    async with get_engine().connect() as conn:
        tables = await conn.run_sync(
            lambda sync_conn: (
                set(Base.metadata.tables) & set(sync_conn.dialect.get_table_names(sync_conn))
            )
        )
    assert {"users", "assessments", "learning_paths", "resumes", "market_reports"} <= tables


async def test_get_session_yields_working_session(initialized_db: None) -> None:
    del initialized_db
    agen = get_session()
    try:
        session = await agen.__anext__()
        assert isinstance(session, AsyncSession)
        result = await session.execute(text("SELECT 1"))
        assert result.scalar_one() == 1
    finally:
        await agen.aclose()


async def test_dispose_engine_resets_singletons(initialized_db: None) -> None:
    del initialized_db
    engine = get_engine()
    await dispose_engine()
    assert get_engine() is not engine


async def test_user_defaults(initialized_db: None) -> None:
    del initialized_db
    async with get_session_factory()() as session:
        user = User(email="defaults@example.com", hashed_password="h")
        session.add(user)
        await session.commit()
        await session.refresh(user)
        assert user.full_name == ""
        assert user.email_verified is False
        assert user.target_role is None
        assert user.created_at is not None
        assert user.updated_at is not None


# --- create_all never alters existing tables; startup upgrades do --------------


async def test_init_db_upgrades_legacy_market_reports() -> None:
    _create_legacy_market_reports(_database_path())
    await init_db()
    await init_db()  # second run: the recorded upgrade must not re-run
    assert "model_used" in await _market_reports_columns()
    assert await _applied_upgrade_versions() == [
        "0002-market-reports-model-used",
        "0003-users-email-verified",
    ]


async def test_init_db_upgrades_legacy_users_email_verified() -> None:
    _create_legacy_users(_database_path())
    await init_db()
    await init_db()
    assert "email_verified" in await _table_columns("users")
    assert await _applied_upgrade_versions() == [
        "0002-market-reports-model-used",
        "0003-users-email-verified",
    ]


async def test_fresh_database_is_stamped_without_alter() -> None:
    await init_db()
    assert "model_used" in await _market_reports_columns()  # create_all made it
    assert "email_verified" in await _table_columns("users")
    assert await _applied_upgrade_versions() == [
        "0002-market-reports-model-used",
        "0003-users-email-verified",
    ]


async def test_market_endpoint_works_on_a_pre_upgrade_database() -> None:
    _create_legacy_market_reports(_database_path())
    app.state.skill_engine = SkillEngine(None)
    await init_db()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        headers = await login_headers(http)
        response = await http.get(
            "/api/v1/market/insights", headers=headers, params={"role": "Data Analyst"}
        )
    assert response.status_code == 200  # was a 500 before the startup upgrade


async def test_sqlite_pragmas_and_no_duplicate_indexes(initialized_db: None) -> None:
    del initialized_db
    async with get_engine().connect() as conn:
        fk = (await conn.execute(text("PRAGMA foreign_keys"))).scalar_one()
        bt = (await conn.execute(text("PRAGMA busy_timeout"))).scalar_one()
        jm = (await conn.execute(text("PRAGMA journal_mode"))).scalar_one()
        users_indexes = (await conn.execute(text("PRAGMA index_list('users')"))).all()
        market_indexes = (await conn.execute(text("PRAGMA index_list('market_reports')"))).all()
    assert fk == 1
    assert bt == 5000
    assert jm == "wal"
    assert len(users_indexes) == 1
    assert len(market_indexes) == 1


async def test_concurrent_init_db_is_safe() -> None:
    await asyncio.gather(init_db(), init_db())
    assert await _applied_upgrade_versions() == [
        "0002-market-reports-model-used",
        "0003-users-email-verified",
    ]


def test_non_sqlite_build_engine_sets_pool_pre_ping(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    def fake_create(url: str, **kwargs: Any) -> object:
        captured["url"] = url
        captured["kwargs"] = kwargs
        return object()

    monkeypatch.setattr("app.database.create_async_engine", fake_create)
    _build_engine("mysql+aiomysql://user:pass@db.example.com:3306/app")
    assert captured["kwargs"]["pool_pre_ping"] is True
    assert captured["kwargs"]["pool_recycle"] == 1800


async def test_init_lock_is_scoped_per_event_loop() -> None:
    first = _get_init_lock()
    assert _get_init_lock() is first


async def test_mysql_init_db_acquires_and_releases_advisory_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[tuple[int, str]] = []

    class _FakeScalarResult:
        def __init__(self, value: int | None) -> None:
            self._value = value

        def scalar_one(self) -> int | None:
            return self._value

    class _FakeConn:
        def __init__(
            self, conn_id: int, lock_result: int | None = 1, *, fail_create: bool = False
        ) -> None:
            self._conn_id = conn_id
            self._lock_result = lock_result
            self._fail_create = fail_create

        async def execute(self, stmt: Any) -> _FakeScalarResult:
            events.append((self._conn_id, str(stmt)))
            return _FakeScalarResult(self._lock_result)

        async def run_sync(self, fn: Any) -> None:
            events.append((self._conn_id, f"run_sync:{fn.__name__}"))
            if self._fail_create and fn.__name__ == "create_all":
                raise RuntimeError("ddl boom")

    class _FakeBegin:
        def __init__(self, conn: _FakeConn) -> None:
            self._conn = conn

        async def __aenter__(self) -> _FakeConn:
            return self._conn

        async def __aexit__(self, *args: object) -> None:
            return None

    class _FakeDialect:
        name = "mysql"

    class _FakeEngine:
        dialect = _FakeDialect()

        def __init__(self, lock_result: int | None = 1, *, fail_create: bool = False) -> None:
            self._lock_result = lock_result
            self._fail_create = fail_create
            self._next_conn_id = 0

        def begin(self) -> _FakeBegin:
            self._next_conn_id += 1
            return _FakeBegin(
                _FakeConn(self._next_conn_id, self._lock_result, fail_create=self._fail_create)
            )

    monkeypatch.setattr("app.database.get_engine", lambda: _FakeEngine(1))
    await init_db()
    assert events[0] == (1, "SELECT GET_LOCK('pragatishala_init_db', 30)")
    assert (1, "run_sync:create_all") in events
    assert (1, "run_sync:_apply_schema_upgrades") in events
    assert events[-1] == (1, "SELECT RELEASE_LOCK('pragatishala_init_db')")

    # Lock is still released on the SAME connection if DDL fails.
    events.clear()
    monkeypatch.setattr("app.database.get_engine", lambda: _FakeEngine(1, fail_create=True))
    with pytest.raises(RuntimeError, match="ddl boom"):
        await init_db()
    assert events == [
        (1, "SELECT GET_LOCK('pragatishala_init_db', 30)"),
        (1, "run_sync:create_all"),
        (1, "SELECT RELEASE_LOCK('pragatishala_init_db')"),
    ]

    for bad_result in (0, None):
        events.clear()
        monkeypatch.setattr("app.database.get_engine", lambda r=bad_result: _FakeEngine(r))
        with pytest.raises(RuntimeError, match="advisory lock"):
            await init_db()
        assert not any("RELEASE_LOCK" in sql for _cid, sql in events)


async def test_apply_schema_upgrades_tolerates_raced_duplicate_column_and_pk(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _create_legacy_market_reports(_database_path())
    _create_legacy_users(_database_path())
    async with get_engine().begin() as conn:
        await conn.execute(text("ALTER TABLE market_reports ADD COLUMN model_used VARCHAR(120)"))
        await conn.execute(
            text("ALTER TABLE users ADD COLUMN email_verified BOOLEAN NOT NULL DEFAULT 0")
        )
        await conn.execute(
            text("CREATE TABLE IF NOT EXISTS schema_upgrades (version VARCHAR(64) PRIMARY KEY)")
        )
        await conn.execute(
            text("INSERT INTO schema_upgrades (version) VALUES ('0002-market-reports-model-used')")
        )
        await conn.execute(
            text("INSERT INTO schema_upgrades (version) VALUES ('0003-users-email-verified')")
        )

    real_inspect = sqlalchemy.inspect
    inspected_once = False

    class _StaleThenFreshInspector:
        def __init__(self, inner: Any) -> None:
            self._inner = inner

        def get_columns(self, table: str) -> list[dict[str, Any]]:
            nonlocal inspected_once
            if not inspected_once:
                inspected_once = True
                # Pretend the column is missing on the pre-ALTER check.
                return [{"name": "role"}]
            return list(self._inner.get_columns(table))

        def clear_cache(self) -> None:
            self._inner.clear_cache()

    monkeypatch.setattr(
        database_module.sqlalchemy,
        "inspect",
        lambda conn: _StaleThenFreshInspector(real_inspect(conn)),
    )

    async with get_engine().begin() as conn:

        def run_with_raced_insert(sync_conn: Any) -> None:
            orig_execute = sync_conn.execute
            prechecked = False

            def racing_execute(stmt: Any, *args: Any, **kwargs: Any) -> Any:
                nonlocal prechecked
                sql = str(stmt)
                if "SELECT 1 FROM schema_upgrades" in sql and not prechecked:
                    prechecked = True
                    # Pretend the version row was not yet visible before ALTER/INSERT.
                    return orig_execute(text("SELECT 1 WHERE 0"))
                return orig_execute(stmt, *args, **kwargs)

            monkeypatch.setattr(sync_conn, "execute", racing_execute)
            _apply_schema_upgrades(sync_conn)

        await conn.run_sync(run_with_raced_insert)
    assert await _applied_upgrade_versions() == [
        "0002-market-reports-model-used",
        "0003-users-email-verified",
    ]
