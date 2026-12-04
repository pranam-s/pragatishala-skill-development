# ADR 0003: database migrations (Alembic for production, create_all for local SQLite)

Status: accepted

## Context

Schema tables evolved across user accounts, refresh tokens, action tokens, assessments, learning paths, resumes, and market reports. Local disposable SQLite development and per-test databases need zero setup. Production MySQL rollouts require versioned migrations and drift checks.

## Decision

Production and MySQL deployments use async Alembic (`backend/alembic.ini`, `backend/migrations/env.py`) starting from baseline revision `0001_initial_schema.py`, which captures every ORM table, index, unique constraint, and foreign-key delete rule in `backend/app/models.py`. `migrations/env.py` excludes `schema_upgrades` via `include_name` so `alembic check` passes cleanly even when `init_db()` has stamped legacy upgrade rows.

Startup `init_db()` (`Base.metadata.create_all` plus `SCHEMA_UPGRADES`, [ADR 0008](0008-startup-schema-upgrades.md)) stays intact for local SQLite (`aiosqlite` with WAL mode, `busy_timeout=5000`, `foreign_keys=ON`, and `BEGIN IMMEDIATE`) and hermetic unit tests.

## Consequences

Containerized and MySQL rollouts run `alembic upgrade head` before starting workers, and CI checks `alembic check` on SQLite and live MySQL 8.4. Local developers boot fresh SQLite files with no manual commands.
