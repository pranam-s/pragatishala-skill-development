# Changelog

All notable changes to PragatiShala are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-04

### Added

- Alembic async migration scaffolding (`backend/alembic.ini`, `backend/migrations/env.py`, baseline `0001_initial_schema.py`) and `backend/tests/test_migrations.py` verifying `alembic upgrade head`, `alembic check` parity with `Base.metadata`, and `schema_upgrades` coexistence.
- Multi-stage `backend/Dockerfile`, `frontend/Dockerfile`, SSE-safe `frontend/nginx.conf`, `.env.docker.example`, and `docker-compose.yml` running MySQL 8.4, Redis 7, FastAPI/uvicorn, and nginx.
- Live MySQL 8.4 integration suite (`backend/tests_mysql/test_mysql_integration.py`) plus CI jobs for `MySQL Integration (alembic + pytest)`, `Mutation Testing (mutmut)` over `app/security.py` and `app/ratelimit.py`, and `Docker & Compose` validation.
- Optional Redis multi-worker scaling configured via `PRAGATISHALA_REDIS_URL` (`redis://` / `rediss://`) and `PRAGATISHALA_REDIS_KEY_PREFIX` (`pragatishala` default), wiring `RedisEventBus` (atomic per-user `seq` counters and dynamic pub/sub channel subscriptions with reconnect backoff) and `RedisSlidingWindowLimiter` (atomic sorted-set Lua script with targeted `ZREM` hit refunds and fail-open `RedisError` resilience) across both `RateLimitMiddleware` and per-user market refresh budgets (`RefreshLimiterDep`).
- Offline multi-worker Redis integration and unit tests in `backend/tests/test_redis_scaling.py` plus URL validation tests in `backend/tests/test_config.py`.
- `HttpOnly` cookie session transport (`pragatishala_access`, `pragatishala_refresh`) paired with constant-time double-submit CSRF protection (`pragatishala_csrf` / `X-CSRF-Token`) and `GET /api/v1/auth/csrf`, with automatic client CSRF recovery and `Cookie` + `Bearer` dual support.
- Single-use SHA-256-hashed `account_action_tokens` table, `users.email_verified` startup schema upgrade (`0003-users-email-verified`), and `EmailSender` abstraction (`console`, `noop`, `smtp` with header CR/LF validation).
- Email verification (`POST /api/v1/auth/verify-email/request`, `POST /api/v1/auth/verify-email`) and password recovery (`POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/reset-password`) endpoints plus `ForgotPasswordPage`, `ResetPasswordPage`, `VerifyEmailPage`, and profile verification controls.
- Root `.gitattributes` enforcing LF line endings for text files and binary handling for `*.png` assets.
- Component tests for `ActivityStatus` and `Footer`, plus expanded Vitest and Playwright E2E coverage for `/not-found`, `375x812` mobile keyboard navigation, `<title>` updates, `aria-invalid`, and live SSE state transitions.
- `actions/cache@v5` caching for Playwright Chromium, `npm audit --audit-level=high`, and `pip-audit` checks in `.github/workflows/ci.yml`.
- Product UI screenshots (`docs/screenshots/01-home.png` through `09-profile.png`).

### Changed

- Bumped backend (`backend/pyproject.toml`, `backend/app/__init__.py`) and frontend (`frontend/package.json`) package versions to `0.3.0`.
- Updated `RateLimitMiddleware`, `deps.get_event_bus`, `deps.get_refresh_limiter`, and FastAPI `lifespan` to resolve `EventBusProtocol` and `RateLimiter` dynamically so Redis-backed instances replace in-process defaults whenever `PRAGATISHALA_REDIS_URL` is configured.
- Migrated frontend session management (`client.ts` and `AuthContext.tsx`) from `localStorage` tokens to `credentials: "include"` `HttpOnly` cookies with `X-CSRF-Token` headers.
- Migrated `frontend/vite.config.ts` from `build.rollupOptions.output.manualChunks` to Vite 8 `build.rolldownOptions.output.codeSplitting`.
- Replaced `react-router-dom` imports across `frontend/src/` with direct `react-router` v8 imports.
- Standardized frontend styling on `theme.ts` semantic tokens (`brand.*`, `forest.*`) and shared email validation in `frontend/src/utils/validation.ts`.
- Raised the `sqlalchemy[asyncio]` floor in `backend/pyproject.toml` to `>=2.1.9` and refreshed `uv.lock` and `pyjwt>=2.15.1`.
- Rewrote repository documentation for external readers and aligned stack references with Python 3.13, Node 26 LTS, Biome 2.6.10, TypeScript 7.0.2, and React Router 8.

### Fixed

- Fixed SSE reconnection on clean stream close (`done: true`), isolated transient token refresh errors from terminal `401`/`403`/`429` responses in `subscribeEvents`, and reset backoff via `onOpen`.
- Propagated mid-session `clearTokens()` calls to `AuthContext` via `onAuthCleared` so expired sessions clear user state immediately and redirect protected routes.
- Eliminated guest-route bootstrap flicker, prevented duplicate logout requests, and fixed validation, focus, and state edge cases across assessment, learning-path, resume, market, and profile forms.
- Added SPA route-change focus handoff (`RouteFocusManager` targeting `#main-content`), repeated `role="alert"` error re-announcement, persistent `role="status"` regions, `aria-invalid` bindings, and responsive wrapping on narrow screens.

## [0.2.0] - 2026-12-03

### Added

- Server-side refresh token persistence (`refresh_tokens` table), single-use rotation, reuse detection revoking active user tokens, and `POST /api/v1/auth/logout` revocation.
- `SecurityHeadersMiddleware` setting `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Cache-Control: no-store` on `/api/v1/auth/*` endpoints.
- SQLite connection PRAGMAs (`busy_timeout=5000`, `foreign_keys=ON`, WAL mode), `BEGIN IMMEDIATE` startup locking, and MySQL `GET_LOCK`/`RELEASE_LOCK` initialization guards.
- `CurrentUserStateless` dependency so SSE streams release database connections before streaming, `MAX_SUBSCRIBERS_PER_USER = 5`, and CR/LF field sanitization on SSE frames.
- `RoleProfile.related_titles` matching in `role_profile()` so titles like `Backend Developer` resolve directly to `Software Engineer`.
- Full frontend UI parity: warm editorial Chakra UI v3 theme (`Fraunces`, `Plus Jakarta Sans`, `JetBrains Mono`), assessment history, saved learning paths, Resume Builder (`/resumes`), Market Insights (`/market`), and `ActivityStatus` live SSE banner.
- Playwright end-to-end and `@axe-core/playwright` WCAG 2.1 AA test suite (`frontend/e2e/app.spec.ts`) wired into GitHub Actions CI alongside Dependabot `uv` updates.
- Static analysis and dead-code gates: `deptry` and `vulture` on the backend, Biome 2.6.10 and `knip` on the frontend, plus `docs/design.md`.

### Changed

- Upgraded toolchain baselines to Python 3.13, Node 26 LTS, TypeScript 7.0.2, Biome 2.6.10, Vite 8, and Chakra UI v3.38.
- Offloaded Argon2id password hashing and verification via `asyncio.to_thread` to avoid blocking the async event loop.

### Fixed

- Hardened `/healthz` to return `{"status":"ok"}` by default and disabled `/api/docs` and `/api/openapi.json` unless `PRAGATISHALA_DEBUG=true`.
- Hardened JWT subject parsing (ASCII digits only), `iss`/`aud`/`iat`/`jti` claim checks, HS-family algorithm pinning, and substring placeholder matching on signing secrets.
- Isolated `SlidingWindowLimiter` for `/auth/refresh` on `app.state`, tracked per-key window lengths accurately, clamped rule-based resume fallbacks to `ResumeContent` bounds, and added `Terraform` skill and module templates.
- Refined rule-based skill engine precision: lowercase `led` handling, decimal years parsing, comma-list level sharing bounded by discourse markers and years figures, homograph vetoes and domain cues, and `ASP.NET` detection.
- Added per-user hourly budget (`PRAGATISHALA_MARKET_REFRESH_PER_HOUR`, default 6) on `refresh=true` market queries, `model_used` persistence, startup column upgrades (`schema_upgrades` table), bounded list queries, expired refresh-token pruning, and rate-limit refunds on 3xx redirects.

## [0.1.0] - 2026-09-11

### Added

- Initial async FastAPI backend with `/api/v1` routes for auth, users, skill assessments, learning paths, resumes, 24-hour cached market insights, and per-user SSE updates.
- OpenAI-compatible and Anthropic LLM providers behind strict Pydantic JSON validation with a deterministic rule-based offline engine fallback recording `engine_used`.
- Initial React 19, TypeScript, Vite, and Chakra UI v3 single-page app with login, registration, protected routes, skill assessment, learning path, and profile pages.
- GitHub Actions CI workflow, Ruff and strict mypy gates, pytest branch coverage floor (90%), Vitest suite, PRD, architecture docs, and ADRs 0001 through 0008.
