# Design: PragatiShala

This document covers the high-level and low-level design of PragatiShala. Deep protocol details live in [architecture.md](architecture.md), decision records in [adr/](adr/), product scope in [PRD.md](PRD.md), and release history in [CHANGELOG.md](../CHANGELOG.md).

## 1. Product summary

A user writes a plain-language summary of their experience and target role. PragatiShala detects skills, compares them against the matched role profile, scores readiness from 0 to 100, and builds a milestone-based learning path. Users can also draft and edit resumes, query cached Indian market insights by role, and receive Server-Sent Events when background generations finish.

An optional LLM provider refines output behind strict Pydantic validation, while a deterministic rule-based engine keeps every feature working with zero external API keys.

## 2. High-level system design

```mermaid
flowchart LR
    SPA["React 19 SPA<br/>(Vite 8 + Chakra UI v3)"] -->|"JSON /api/v1/*"| API["FastAPI<br/>(routers -> services)"]
    SPA -->|"SSE /api/v1/events"| BUS["EventBus (in-process)"]
    API --> SVC["services.py<br/>domain logic"]
    SVC --> ORM["SQLAlchemy 2.1 async models"]
    ORM --> DB["SQLite WAL (dev) / MySQL (prod)"]
    SVC --> ENG["SkillEngine"]
    ENG -->|"optional strict-JSON call"| LLM["LLM provider<br/>(OpenAI-compatible / Anthropic)"]
    ENG -->|"always available"| RULES["rule-based fallback<br/>(skills_data.py)"]
    SVC --> SEC["security.py + ratelimit.py<br/>Argon2id + rotating JWT + rate limit"]
```

Three architectural rules keep the codebase small and predictable:

1. Routers handle HTTP only. They parse parameters, translate domain exceptions into HTTP statuses, and delegate all business logic and ownership checks to `services.py`.
2. AI is a strategy behind `SkillEngine`. Every AI call starts with the deterministic fallback, runs the optional schema-validated LLM call, and persists `engine_used` (plus `model_used` on market reports).
3. Realtime updates use an in-process `EventBus` feeding authenticated SSE streams, with REST endpoints serving as the source of truth.

## 3. Primary data flows

On `/assessment`, a signed-in user submits a 20 to 8,000 character narrative and optional target role. `run_assessment` invokes `SkillEngine`, matches the role through `role_profile()` (which resolves `related_titles` such as `Backend Developer` to `Software Engineer`), saves the `Assessment` row, and publishes `assessment.completed` to `EventBus`.

From `/learning-path`, `generate_learning_path` reads the selected or latest assessment, produces up to 8 ordered modules with hours, milestones, and resource links, saves the `LearningPath` row, and publishes `learning_path.completed`.

On `/resumes`, `generate_resume` drafts a structured resume JSON document (`headline`, `professional_summary`, `skills`, `experience`, `education`, `projects`) and allows partial `PATCH` updates. On `/market`, `get_market_insights` serves cached role snapshots for 24 hours and enforces a per-user hourly limit on `refresh=true` regenerations.

Full-page screenshots from a live local run (`1440x900` viewport) are stored in [screenshots/](screenshots/) as `01-home.png` through `09-profile.png`.

## 4. Module breakdown (LLD)

### Backend (`backend/app/`)

| Module | Responsibility |
| --- | --- |
| `main.py` | App factory, `SecurityHeadersMiddleware`, CORS, `RateLimitMiddleware`, lifespan |
| `routers/` | HTTP routes for auth, users, assessments, learning paths, resumes, market, events, health |
| `services.py` | Domain logic, ownership checks, token rotation/revocation, event publishing |
| `models.py` and `schemas.py` | SQLAlchemy ORM tables (`User`, `RefreshToken`, `Assessment`, `LearningPath`, `Resume`, `MarketReport`) and Pydantic schemas |
| `deps.py` | `Annotated` dependencies (`SessionDep`, `CurrentUser`, `CurrentUserStateless`, `EngineDep`, `BusDep`) |
| `security.py` | Argon2id password hashing and HS-family JWT encoding/decoding |
| `ratelimit.py` | Pure-ASGI sliding-window rate limiter on auth and generation routes |
| `database.py` | Async engine setup, SQLite WAL/FK PRAGMAs, and `SCHEMA_UPGRADES` runner |
| `ai/` | `SkillEngine`, `OpenAICompatibleProvider`, `AnthropicProvider`, and `skills_data.py` |
| `config.py` | Centralized `PRAGATISHALA_*` settings and startup validators |

### Frontend (`frontend/src/`)

| Module | Responsibility |
| --- | --- |
| `api/client.ts` and `api/types.ts` | Typed fetch wrapper, single-retry refresh on 401, SSE client, and API contracts |
| `auth/AuthContext.tsx` | Session bootstrap (`/auth/me`), login, registration, profile update, and logout |
| `components/` | Route pages (`LoginPage`, `RegistrationPage`, `SkillAssessment`, `LearningPath`, `ResumesPage`, `MarketInsightsPage`, `ProfilePage`), `Navbar`, `ActivityStatus`, `EngineBadge`, `ProtectedRoute`, `RouteTitle`, `Footer` |
| `theme.ts` | Warm editorial Chakra UI v3 system (`Fraunces`, `Plus Jakarta Sans`, `JetBrains Mono`) |
| `utils/` | Date formatting, stable list keys, and safe post-login redirect validation |

Every page enforces accessible semantics: programmatic Chakra `Field` labels, `role="alert"` error banners, `aria-live="polite"` status regions, `aria-current="page"` navigation links, real button elements, and a skip link to `#main-content`.

## 5. Key decisions

| ADR | Summary |
| --- | --- |
| [0001](adr/0001-backend-stack.md) | Python 3.13, FastAPI, SQLAlchemy 2.1 async, managed with uv |
| [0002](adr/0002-authentication.md) | Argon2id, rotating JWT pairs with reuse detection, `/auth/logout` |
| [0003](adr/0003-database-migrations.md) | `create_all` for MVP, Alembic before destructive changes or production |
| [0004](adr/0004-realtime.md) | In-process `EventBus` and SSE streams, Redis pub/sub later |
| [0005](adr/0005-ai-fallback.md) | Provider-agnostic LLM JSON contract with deterministic offline fallback |
| [0006](adr/0006-jwt-secret-policy.md) | Signing secret substring placeholder denylist, length check, and entropy floor |
| [0007](adr/0007-rate-limiting.md) | In-process sliding-window rate limiting on auth and generation routes |
| [0008](adr/0008-startup-schema-upgrades.md) | Versioned startup `SCHEMA_UPGRADES` runner ahead of Alembic |

## 6. Quality gates

Backend checks run Ruff lint and format, strict mypy (`files = ["app"]`), deptry, vulture, and pytest (343 tests including Hypothesis property tests, 98.84% line and branch coverage on `app` with warnings as errors).

Frontend checks run Biome 2.6.10 (`--error-on-warnings`), TypeScript 7.0.2 (`tsc -b --noEmit`), knip, Vitest (66 unit/component tests), Vite 8 production build, and Playwright with `@axe-core/playwright` WCAG 2.1 AA verification. All three suites run automatically in `.github/workflows/ci.yml`.
