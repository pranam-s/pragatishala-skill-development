# PragatiShala project tracker

This file summarizes the standing engineering rules, design choices, and current implementation status of PragatiShala. Architecture detail lives in [README.md](README.md), [docs/architecture.md](docs/architecture.md), and [docs/design.md](docs/design.md).

## Standing requirements

Accessibility is a release blocker across the application. Every UI flow must stay keyboard-navigable, programmatically labelled, and screen-reader friendly, with zero axe-core WCAG 2.1 AA violations in automated E2E checks.

Code and toolchain changes must pass all quality gates with zero warnings: Python 3.13 with Ruff, strict mypy, deptry, vulture, and pytest enforcing at least 90% line and branch coverage on the backend `app` package; Node 26 LTS with Biome, strict TypeScript 7.0.2, knip, Vitest, production build, and Playwright E2E on the frontend. Commits follow conventional commit prefixes, and documentation stays synchronized with the codebase.

## Design choices and research notes

Early product research looked at skill-intelligence platforms that combine skill diagnostics, activity-based evaluation, and role-mapped career roadmaps. Rather than coupling the platform to one LLM vendor, PragatiShala uses a provider-agnostic JSON contract implemented by an OpenAI-compatible client and an Anthropic client, paired with a deterministic offline rule-based engine ([ADR 0005](docs/adr/0005-ai-fallback.md)).

Agentic orchestration frameworks such as LangChain were evaluated and skipped because each feature needs a single schema-validated JSON call with a reliable deterministic fallback. The backend uses async FastAPI throughout, `Annotated` dependency aliases in `app/deps.py`, strict router/service separation, and centralized `PRAGATISHALA_`-prefixed `pydantic-settings` configuration.

## Implemented features

Backend user and session management covers registration, OAuth2 password login, single-use refresh token rotation with reuse detection backed by the `refresh_tokens` table, `/auth/logout` revocation, `/auth/me`, and profile read/update. Passwords use Argon2id offloaded to a worker thread, and `SecurityHeadersMiddleware` adds `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Cache-Control: no-store` on `/api/v1/auth/*` routes.

Core AI and domain endpoints cover free-form skill assessment (matching target roles via `role_profile` `related_titles` and scoring readiness 0 to 100), milestone-based learning paths derived from an assessment, resume drafting and partial updates with ownership enforcement, cached per-role market insights with an hourly per-user refresh budget, and a per-user SSE event stream (`GET /api/v1/events`) capped at 5 concurrent connections per user and using short-lived `CurrentUserStateless` DB sessions.

The frontend provides a React 19 single-page application styled with a warm editorial Chakra UI v3 theme (`Fraunces`, `Plus Jakarta Sans`, and `JetBrains Mono`), a typed API client with single-retry token refresh, and `AuthContext` session bootstrap. Implemented routes cover `/`, `/login`, `/register`, `/assessment` (with history), `/learning-path` (with saved paths), `/resumes`, `/market`, and `/profile`, alongside the `ActivityStatus` live SSE banner.

## Current status

All backend and frontend quality gates pass, and GitHub Actions CI (`.github/workflows/ci.yml`) runs backend, frontend, and Playwright + `@axe-core/playwright` E2E jobs on `main` pushes and pull requests. Dependabot checks `github-actions`, `uv`, and `npm` weekly.

The backend runs 376 pytest tests (including Hypothesis property tests) with 98.73% line and branch coverage on `app`, and clean passes from Ruff, strict mypy, deptry, and vulture. Additive schema updates run through the versioned startup upgrade runner in `app/database.py` ([ADR 0008](docs/adr/0008-startup-schema-upgrades.md)), and SQLite connections configure `busy_timeout=5000`, `foreign_keys=ON`, and WAL mode.

The frontend passes Biome checks (`--error-on-warnings`), `tsc -b --noEmit`, knip, 80 Vitest tests, Vite production build, and Playwright WCAG 2.1 AA E2E verification. Remaining unimplemented work (OAuth social login, email verification, password reset, HttpOnly cookie migration, Alembic migrations, Redis pub/sub, Docker packaging, progress analytics, interview prep, job-board integrations, multi-language UI, and resume PDF export) is tracked in [docs/roadmap.md](docs/roadmap.md) and [docs/limitations.md](docs/limitations.md).
