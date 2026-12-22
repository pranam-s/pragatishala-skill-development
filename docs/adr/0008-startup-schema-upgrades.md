# ADR 0008: startup schema upgrades (create_all plus versioned ALTERs)

Status: accepted

## Context

`Base.metadata.create_all` builds new tables like `refresh_tokens`, yet it never alters existing tables. When `model_used` was added to `market_reports`, pre-existing SQLite and MySQL databases failed every query against `market_reports` with HTTP 500 because the column was missing from disk. At the time, [ADR 0003](0003-database-migrations.md) deferred Alembic until production rollout; the Alembic baseline has since been adopted (v0.3.0), and additive columns on disposable local SQLite files still need an automated bridge.

## Decision

At startup, `init_db()` acquires a `BEGIN IMMEDIATE` write lock on SQLite, runs `create_all`, and then iterates through `SCHEMA_UPGRADES` (`backend/app/database.py`), which currently runs `0002-market-reports-model-used` (`ALTER TABLE market_reports ADD COLUMN model_used VARCHAR(120)`). Each step skips if already logged in `schema_upgrades`, inspects columns via SQLAlchemy, runs `ALTER` if needed, and stamps the version. Fresh databases are stamped immediately.

## Consequences

Existing dev databases upgrade cleanly with zero manual SQL. Externally managed databases can still apply the documented `ALTER` ahead of rollout ([deployment.md](../deployment.md)) the Alembic baseline has since been adopted (v0.3.0).
