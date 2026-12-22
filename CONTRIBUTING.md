# Contributing

Contributions to PragatiShala are held to the same verification standard as the rest of the repository.

## Ground rules

Accessibility regressions are release blockers. Interactive controls must remain keyboard-navigable, properly labelled, and readable with assistive technology, passing `@axe-core/playwright` WCAG 2.1 AA checks without exemptions.

Automated tests stay offline and deterministic. AI features are tested through the rule-based fallback and mocked HTTP transports, so tests requiring live API keys or external network access do not belong in the suite. Keep `filterwarnings = ["error"]` warning-free without suppressed warnings or skipped tests.

Keep module boundaries intact: routers handle HTTP mapping only, `services.py` owns domain rules and persistence, and AI calls go through `SkillEngine` ([ADR 0005](docs/adr/0005-ai-fallback.md)). Schema changes go through Alembic migrations in `backend/migrations/` (ADR 0003, baseline adopted in v0.3.0). `SCHEMA_UPGRADES` in `backend/app/database.py` (ADR 0008) remains only for disposable local SQLite files.

## Setup

```bash
cd backend && uv sync --all-groups
cd frontend && npm ci
```

## Quality gates

Run these checks locally before committing.

From `backend/`:

```bash
uv run ruff check app tests migrations tests_mysql && uv run ruff format --check app tests migrations tests_mysql
uv run mypy
uv run deptry . && uv run vulture app --min-confidence 80
uv run pytest
```

From `frontend/`:

```bash
npm run lint
npm run typecheck
npm run knip
npm run test:coverage
npm run build
npm run test:e2e
```

## Commit style

Use conventional commits (`feat:`, `fix:`, `test:`, `docs:`, `chore(deps):`, `ci:`) with one logical change per commit.

## Security issues

Do not open a public issue for security vulnerabilities. Report them through GitHub's private security advisory form described in [SECURITY.md](SECURITY.md).
