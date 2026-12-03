# ADR 0001: backend stack (Python 3.13, FastAPI, uv)

Status: accepted

## Context

The backend needs async I/O, strict type checking, and fast environment setup.

## Decision

We run FastAPI on Python 3.13 with SQLAlchemy 2.1 async ORM, using `aiosqlite` locally and supporting `aiomysql` in production via `PRAGATISHALA_DATABASE_URL`. All dependencies live in `pyproject.toml` and `uv.lock`, managed exclusively with `uv`. Quality gates enforce Ruff lint and formatting, `mypy --strict` on `app`, `deptry`, `vulture`, and pytest with `--cov-branch --cov-fail-under=90`.

## Consequences

`uv sync --frozen --all-groups` reproduces the exact Python environment in seconds across developer laptops and CI runners. Because SQLAlchemy executes async queries through `greenlet`, coverage requires `concurrency = ["greenlet"]` to measure endpoint bodies accurately.
