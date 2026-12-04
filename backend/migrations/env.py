"""Alembic migration environment configured for async SQLAlchemy."""

import asyncio
from collections.abc import MutableMapping
from logging.config import fileConfig

import app.models  # noqa: F401  # Register all ORM models on Base.metadata.
from alembic import context
from app.config import get_settings
from app.database import Base
from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import create_async_engine

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = Base.metadata


def _include_name(
    name: str | None,
    type_: str,
    parent_names: MutableMapping[str, str | None],
) -> bool:
    """Ignore the startup schema_upgrades tracking table during check/autogenerate."""
    del parent_names
    return not (type_ == "table" and name == "schema_upgrades")


def do_run_migrations(connection: Connection) -> None:
    """Configure context with an active connection and run migrations."""
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        include_name=_include_name,
    )
    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    """Create an async engine from application settings and apply migrations."""
    connectable = create_async_engine(get_settings().database_url, poolclass=pool.NullPool)
    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)
    await connectable.dispose()


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode without a live database connection."""
    context.configure(
        url=get_settings().database_url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    """Run migrations in 'online' mode."""
    connectable = config.attributes.get("connection")
    if connectable is None:
        asyncio.run(run_async_migrations())
    else:
        do_run_migrations(connectable)


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
