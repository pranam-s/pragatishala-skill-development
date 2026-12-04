# AGENTS.md

Conventions and architecture rules for PragatiShala. Setup and product detail live in [README.md](README.md), [docs/architecture.md](docs/architecture.md), and [docs/STYLE_GUIDE.md](docs/STYLE_GUIDE.md).

## Toolchain and checks

Backend checks run from `backend/` under Python 3.13 and `uv` (`uv.lock`). Run `uv run ruff check app tests`, `uv run ruff format --check app tests`, `uv run mypy`, `uv run deptry .`, `uv run vulture app --min-confidence 80`, and `uv run pytest` (minimum 90% branch coverage on `app`, warnings as errors).

Frontend checks run from `frontend/` under Node 26 LTS (`engines.node >= 26`), React 19, Vite 8, React Router 8 (`react-router`), TypeScript 7.0.2, and Chakra UI v3. Run `npm run lint` (`biome check --error-on-warnings .`), `npm run typecheck` (`tsc -b --noEmit`), `npm run knip`, `npm run test:coverage`, `npm run build`, and `npm run test:e2e`.

Use conventional commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`, `ci:`), keep documentation in sync with code edits, and preserve LF line endings via `.gitattributes`.

## Engineering rules

Accessibility regressions block release. Keep every interactive control keyboard-navigable, label inputs through Chakra `Field.Root` and `Field.Label`, keep `role="status"` / `aria-live="polite"` regions mounted persistently, render errors in `role="alert"`, and keep `@axe-core/playwright` WCAG 2.1 AA checks passing without exemptions.

Keep HTTP and domain layers separate. Routers in `backend/app/routers/` handle request parsing, HTTP codes, and response mapping only, while `backend/app/services.py` owns domain rules, ownership enforcement, token lifecycle, and SSE publishing through `Annotated` dependency aliases in `backend/app/deps.py`.

Route AI calls through `SkillEngine` (`OpenAICompatibleProvider` / `AnthropicProvider`) with Pydantic schema validation and deterministic offline fallback to `backend/app/ai/skills_data.py` ([ADR 0005](docs/adr/0005-ai-fallback.md)). Tests stay offline via rules and mocked transports.

Preserve auth and streaming invariants: run Argon2id in `asyncio.to_thread`, rotate refresh tokens single-use with reuse revocation in `refresh_tokens`, send `Cache-Control: no-store` on `/api/v1/auth/*` via `SecurityHeadersMiddleware`, authenticate `GET /api/v1/events` with `CurrentUserStateless` so DB sessions close before streaming, and read settings via `PRAGATISHALA_`-prefixed `pydantic-settings`. Register additive schema changes in `SCHEMA_UPGRADES` (`backend/app/database.py`, [ADR 0008](docs/adr/0008-startup-schema-upgrades.md)) until Alembic ([ADR 0003](docs/adr/0003-database-migrations.md)) is adopted.
