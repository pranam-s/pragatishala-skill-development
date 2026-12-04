"""Tests for Alembic migration baseline and ORM schema parity."""

import asyncio
import contextlib
import sqlite3
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from app.config import get_settings
from app.database import Base, dispose_engine, init_db

BACKEND_ROOT = Path(__file__).resolve().parent.parent


def _alembic_config() -> Config:
    cfg = Config(str(BACKEND_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_ROOT / "migrations"))
    return cfg


def _sqlite_tables() -> set[str]:
    url = get_settings().database_url
    prefix = "sqlite+aiosqlite:///"
    assert url.startswith(prefix)
    path = url.removeprefix(prefix)
    with contextlib.closing(sqlite3.connect(path)) as conn:
        rows = conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
    return {row[0] for row in rows}


def test_alembic_upgrade_and_check_have_no_schema_drift() -> None:
    cfg = _alembic_config()
    command.upgrade(cfg, "head")
    command.check(cfg)

    tables = _sqlite_tables()
    expected_tables = set(Base.metadata.tables) | {"alembic_version"}
    assert expected_tables <= tables


def test_alembic_downgrade_and_reupgrade_roundtrip() -> None:
    cfg = _alembic_config()
    command.upgrade(cfg, "head")
    command.downgrade(cfg, "base")

    assert set(Base.metadata.tables).isdisjoint(_sqlite_tables())

    command.upgrade(cfg, "head")
    command.check(cfg)


def test_alembic_offline_sql_generation(capsys: pytest.CaptureFixture[str]) -> None:
    cfg = _alembic_config()
    command.upgrade(cfg, "head", sql=True)
    sql = capsys.readouterr().out
    assert "CREATE TABLE users" in sql
    assert "CREATE TABLE learning_paths" in sql


def test_alembic_check_ignores_startup_schema_upgrades_table() -> None:
    cfg = _alembic_config()
    command.upgrade(cfg, "head")

    async def _run_init() -> None:
        try:
            await init_db()
        finally:
            await dispose_engine()

    asyncio.run(_run_init())
    command.check(cfg)
