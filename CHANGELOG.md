# Changelog

All notable changes to PragatiShala are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Root `.gitattributes` enforcing LF line endings for text files and binary handling for `*.png` assets.
- `ActivityStatus.test.tsx` and `Footer.test.tsx` (with `Footer.tsx` included in Vitest coverage), plus expanded Vitest and Playwright E2E coverage for `/not-found`, mobile `375x812` viewport checks, `<title>` assertions, `aria-invalid`, and live SSE updates.
- `actions/cache@v5` caching for Playwright Chromium, `npm audit --audit-level=high`, and `pip-audit` steps in `.github/workflows/ci.yml`.

### Changed

- Migrated `frontend/vite.config.ts` from deprecated `build.rollupOptions.output.manualChunks` to Vite 8 `build.rolldownOptions.output.codeSplitting`.
- Replaced `react-router-dom` imports across `frontend/src/` with direct `react-router` v7 imports and updated `frontend/package.json`.
- Updated `frontend/` components to use `theme.ts` semantic tokens (`brand.*`, `forest.*`) and shared `EMAIL_PATTERN` validation in `frontend/src/utils/validation.ts`.
- Raised the `sqlalchemy[asyncio]` floor in `backend/pyproject.toml` to `>=2.1.9` to match `uv.lock` and refreshed the lockfile.
- Synchronized documentation (`README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `frontend/README.md`, `docs/`, and ADRs) with Python 3.13, Node 26 LTS, Biome 2.6.10, TypeScript 7.0.2, refresh token rotation, full frontend parity, and active CI workflows.
- Updated `LICENSE` copyright years to `2025-2026 Pranam Srivastava`.
- Replaced `docs/screenshots/` with nine full-page desktop screenshots (`01-home.png` through `09-profile.png`, `1440x900` viewport) captured against the warm editorial UI and live backend.

### Fixed

- Fixed SSE reconnection on clean stream close (`done: true`), distinguished transient token refresh failures from hard `401`/`403`/`429` responses in `subscribeEvents`, and reset retry attempts via `onOpen`.
- Synced mid-session `clearTokens()` calls to `AuthContext` via `onAuthCleared` so expired sessions immediately clear user state and redirect protected routes.
- Eliminated guest route bootstrap flicker on `/`, `/login`, and `/register`, disabled logout controls while requests are in flight with `{ replace: true }`, and fixed `ResumesPage`, `ProfilePage`, `LearningPath`, `SkillAssessment`, and `MarketInsightsPage` state and validation edge cases.
- Improved accessibility and mobile layout: SPA route-change focus management on `#main-content`, re-announced repeated `role="alert"` validation errors, `aria-invalid` on invalid fields, persistent `role="status"` regions, `role="list"` on styled `<ol>` lists, and `overflowWrap="anywhere"` on long text.

### Removed

- Removed internal review notes and build logs, and stripped internal tracking IDs from code comments.

## [0.2.0] - 2026-12-03

### Added

- Server-side refresh token persistence (`refresh_tokens` table), single-use rotation, reuse detection revoking active user tokens, and `POST /api/v1/auth/logout` revocation.
- `SecurityHeadersMiddleware` setting `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Cache-Control: no-store` on `/api/v1/auth/*` endpoints.
- SQLite connection PRAGMAs (`busy_timeout=5000`, `foreign_keys=ON`, WAL mode) and `BEGIN IMMEDIATE` startup locking.
- `CurrentUserStateless` dependency so SSE streams release database connections before streaming, plus `MAX_SUBSCRIBERS_PER_USER = 5` and CR/LF field sanitization on SSE frames.
- `RoleProfile.related_titles` matching in `role_profile()` so titles like `Backend Developer` resolve directly to `Software Engineer`.
- Full frontend UI parity: warm editorial Chakra UI v3 theme (`Fraunces`, `Plus Jakarta Sans`, `JetBrains Mono`), assessment history, saved learning paths, Resume Builder (`/resumes`), Market Insights (`/market`), and `ActivityStatus` live SSE banner.
- Playwright end-to-end and `@axe-core/playwright` WCAG 2.1 AA test suite (`frontend/e2e/app.spec.ts`) wired into GitHub Actions CI alongside Dependabot `uv` updates.
- Dead-code and dependency checks: `deptry` and `vulture` on the backend, Biome 2.6.10 and `knip` on the frontend, plus `docs/design.md`.

### Changed

- Upgraded toolchain baselines to Python 3.13, Node 26 LTS, TypeScript 7.0.2, Biome 2.6.10, Vite 8, and Chakra UI v3.38.
- Offloaded Argon2id password hashing and verification via `asyncio.to_thread` to avoid blocking the async event loop.
- Expanded test coverage to 343 backend tests (98.84% line and branch coverage) and 66 frontend Vitest tests.

### Fixed

- Hardened `/healthz` to return `{"status":"ok"}` by default and disabled `/api/docs` and `/api/openapi.json` unless `PRAGATISHALA_DEBUG=true`.
- Hardened JWT subject parsing (ASCII digits only), `iss`/`aud`/`iat`/`jti` claim checks, HS-family algorithm pinning, and substring placeholder matching on signing secrets.
- Refined rule-based skill engine precision: lowercase `led` handling, decimal years parsing, comma-list level sharing bounded by discourse markers and years figures, homograph vetoes and domain cues, and `ASP.NET` detection.
- Added per-user hourly budget (`PRAGATISHALA_MARKET_REFRESH_PER_HOUR`, default 6) on `refresh=true` market queries, `model_used` persistence, startup column upgrades (`schema_upgrades` table), and rate-limit refunds on 3xx redirects.

## [0.1.0] - 2026-09-11

### Added

- Initial async FastAPI backend with `/api/v1` routes for auth, users, skill assessments, learning paths, resumes, 24-hour cached market insights, and per-user SSE updates.
- OpenAI-compatible and Anthropic LLM providers behind strict Pydantic JSON validation with a deterministic rule-based offline engine fallback recording `engine_used`.
- Initial React 19, TypeScript, Vite, and Chakra UI v3 single-page app with login, registration, protected routes, skill assessment, learning path, and profile pages.
- GitHub Actions CI workflow, Ruff and strict mypy gates, pytest branch coverage floor (90%), Vitest suite, PRD, architecture docs, and ADRs 0001 through 0008.
