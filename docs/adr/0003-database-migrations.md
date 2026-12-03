# ADR 0003: database migrations (create_all now, Alembic later)

Status: accepted

## Context

Schema tables evolved quickly across user accounts, refresh tokens, assessments, learning paths, resumes, and market reports. Full migration tooling adds overhead before production launch.

## Decision

Startup runs idempotent `Base.metadata.create_all` inside the FastAPI lifespan, paired with versioned column upgrades (`SCHEMA_UPGRADES`, [ADR 0008](0008-startup-schema-upgrades.md)). SQLite (`aiosqlite`) runs with `busy_timeout=5000`, `foreign_keys=ON`, WAL mode, and `BEGIN IMMEDIATE` initialization for local development. Production targets MySQL via `PRAGATISHALA_DATABASE_URL`.

We will introduce Alembic before the first destructive schema change or production rollout.

## Consequences

New environments start with zero manual steps. Hermetic tests spin up fresh temporary SQLite databases per test function without migration scripts.

`create_all` handles new tables like `refresh_tokens` automatically and `SCHEMA_UPGRADES` covers additive columns, while destructive changes on existing tables still require rebuilding the local SQLite file until Alembic lands.
