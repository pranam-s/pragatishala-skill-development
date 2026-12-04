# Architecture

## System overview

```text
+--------------------+         +------------------------------------------+
| React 19 SPA       | /api/v1 | FastAPI (uvicorn, 1 or N workers)        |
| (Vite build)       |-------->|                                          |
|  - api client      | JSON +  | routers --> services --> SQLAlchemy 2.1  |
|  - AuthContext     | SSE     |                |             (async)     |
|  - Chakra UI v3    |<--------| deps (auth/session/engine/bus/limiter)   |
+--------------------+         |                                          |
                               | SkillEngine --> LLM provider (optional)  |
                               |      |      \-> rule-based fallback      |
                               |      v                                   |
                               | EventBus / RedisEventBus --> SSE streams |
                               | RateLimitMiddleware / Redis limiter      |
                               +--------------------+---------------------+
                                                    |
                                  +-----------------+-----------------+
                                  v                                   v
                        SQLite (dev) / MySQL (prod)       Redis (optional: pub/sub + limits)
```

## Backend

### Layers

Routers (`backend/app/routers/`) handle HTTP concerns only: request validation, status codes, response schemas, and translating domain errors into `HTTPException`.

Domain rules, ownership checks, database persistence, token lifecycle, and event publishing live in `backend/app/services.py`. Services raise explicit domain errors (`NotFoundError`, `AlreadyRegisteredError`, `InvalidCredentialsError`) that routers map to HTTP responses.

ORM persistence models (`backend/app/models.py`) and Pydantic transport schemas (`backend/app/schemas.py`) stay separate, converting at the boundary with `model_validate`.

Shared FastAPI dependencies live in `backend/app/deps.py` as `Annotated` aliases (`SessionDep`, `CurrentUser`, `OptionalCurrentUser`, `CurrentUserStateless`, `EngineDep`, `BusDep`, `RefreshLimiterDep`, `EmailSenderDep`).

### SkillEngine (AI and offline fallback)

`SkillEngine` wraps an optional `LLMProvider`. Each feature method (`analyze_skills`, `build_learning_path`, `generate_resume`, `market_insights`) follows one execution path:

1. Compute the deterministic fallback using curated role and skill tables in `app/ai/skills_data.py` (where `role_profile()` matches exact titles first, then `related_titles`, then token overlap).
2. If a provider is configured, request strict JSON matching the target Pydantic schema. On any timeout, HTTP error, parse failure, or schema error, log a warning and fall back to the deterministic result.
3. Return `(value, engine_used, model)` so database records store which path produced the result.

Supported providers are `OpenAICompatibleProvider` (OpenAI, Azure gateways, Gemini OpenAI-compatible endpoints, Groq, OpenRouter, Ollama, and vLLM via `base_url`) and `AnthropicProvider` (Messages API). Both strip markdown fences before parsing JSON, wrap user text in `<user_data>` tags, and are tested offline against mocked HTTP transports.

### Authentication and HTTP security

Passwords use Argon2id via `argon2-cffi`, offloaded to worker threads with `asyncio.to_thread` so hashing never blocks the async event loop. Unknown-email login attempts burn a precomputed dummy hash check to prevent timing-based user enumeration.

Tokens are HS-family JWTs (HS256 by default, `jwt_algorithm` restricted to `HS256`, `HS384`, or `HS512`) carrying `sub` (ASCII digits user id), `type` (`access` or `refresh`), `exp`, `iat`, `jti`, `iss`, and `aud`. Refresh tokens are stored in `refresh_tokens` and rotated single-use on `POST /api/v1/auth/refresh`. Reusing a revoked refresh token revokes all active refresh tokens for that user, and `POST /api/v1/auth/logout` revokes the supplied refresh token or all active tokens for the authenticated user and clears auth cookies ([ADR 0002](adr/0002-authentication.md)). Browser sessions use `HttpOnly` access/refresh cookies paired with constant-time double-submit `X-CSRF-Token` checks on mutating cookie requests, while explicit `Authorization: Bearer` headers remain supported for API clients. Email verification and password reset links use SHA-256-hashed single-use tokens in `account_action_tokens` dispatched via `EmailSender` (`console`, `noop`, or `smtp`).

The signing secret must be at least 32 bytes, pass a substring denylist of known placeholders, and meet an entropy floor enforced at startup ([ADR 0006](adr/0006-jwt-secret-policy.md)).

`SecurityHeadersMiddleware` attaches `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: strict-origin-when-cross-origin` on every HTTP response, plus `Cache-Control: no-store` on `/api/v1/auth/*` routes. `RateLimitMiddleware` sits inside `CORSMiddleware` so 429 responses retain CORS headers, using `SlidingWindowLimiter` in single-worker mode or `RedisSlidingWindowLimiter` (atomic sorted-set Lua script) when `PRAGATISHALA_REDIS_URL` is set ([ADR 0007](adr/0007-rate-limiting.md)).

### Realtime SSE

Both `EventBus` (in-process default) and `RedisEventBus` (enabled when `PRAGATISHALA_REDIS_URL` is configured) implement `EventBusProtocol`. Each maintains bounded per-user `asyncio.Queue` subscribers (`maxsize=100`) capped at `MAX_SUBSCRIBERS_PER_USER = 5` concurrent connections per user. Full queues drop events with a warning while stamping a monotonic per-user `seq` so clients can detect gaps and re-sync via REST. In multi-worker mode, `RedisEventBus` allocates sequence numbers with Redis `INCR` and fans events across workers over dynamic per-user Redis pub/sub channels.

`GET /api/v1/events` resolves the caller with `CurrentUserStateless` so the pooled database session closes before streaming starts, sanitizes CR/LF in event fields, sends periodic keep-alive comments, and unsubscribes reliably via `weakref.finalize` and a `BackgroundTask` cleanup hook ([ADR 0004](adr/0004-realtime.md)).

### Database

Async SQLAlchemy 2.1 runs over `aiosqlite` in development and supports MySQL 8.4 via `aiomysql` in production. Tables are `users`, `refresh_tokens`, `account_action_tokens`, `assessments`, `learning_paths`, `resumes`, `market_reports`, and `schema_upgrades`.

Async Alembic (`backend/alembic.ini`, `backend/migrations/env.py`, baseline `0001_initial_schema.py`) manages versioned schema migrations for MySQL and containerized deployments, excluding `schema_upgrades` during `alembic check` ([ADR 0003](adr/0003-database-migrations.md)). For local SQLite development and hermetic tests, SQLite connections execute `PRAGMA busy_timeout=5000`, `PRAGMA foreign_keys=ON`, and `PRAGMA journal_mode=WAL`, and `init_db()` acquires `BEGIN IMMEDIATE` on SQLite (or `GET_LOCK('pragatishala_init_db', 30)` on MySQL) before running idempotent `create_all` and `SCHEMA_UPGRADES` ([ADR 0008](adr/0008-startup-schema-upgrades.md)).

## Frontend

`frontend/src/api/client.ts` is the single typed HTTP client. It sends `credentials: "include"` for `HttpOnly` session cookies, attaches `X-CSRF-Token` on mutating requests, retries once through `/api/v1/auth/refresh` on 401 responses without clearing the session on transient network errors, streams SSE events with fetch, and parses FastAPI errors into `ApiError`.

`AuthContext` bootstraps the session with `/auth/me` and handles login, registration, profile updates, verification refreshes, and logout (`/auth/logout`) without `localStorage` token storage ([ADR 0002](adr/0002-authentication.md)).

Routes cover public paths (`/`, `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email`) and protected paths (`/assessment`, `/learning-path`, `/resumes`, `/market`, `/profile`). `ProtectedRoute` preserves the requested path across sign-in redirects using `resolveSafeRedirect`. The UI uses a warm editorial Chakra UI v3 theme (`Fraunces`, `Plus Jakarta Sans`, and `JetBrains Mono`) and renders `ActivityStatus` as a polite live region for SSE events.

## ADR index

1. [Backend stack: Python 3.13 and FastAPI, managed with uv](adr/0001-backend-stack.md)
2. [Authentication: HttpOnly cookies, CSRF, Argon2id, account recovery](adr/0002-authentication.md)
3. [Database: Alembic for production, create_all for local SQLite](adr/0003-database-migrations.md)
4. [Realtime: SSE bus with optional Redis pub/sub](adr/0004-realtime.md)
5. [AI: provider-agnostic clients with deterministic offline fallback](adr/0005-ai-fallback.md)
6. [JWT signing secret policy: placeholders and entropy rejected](adr/0006-jwt-secret-policy.md)
7. [Sliding-window rate limiting and SSE stream cap](adr/0007-rate-limiting.md)
8. [Startup schema upgrades: create_all plus versioned ALTERs](adr/0008-startup-schema-upgrades.md)
