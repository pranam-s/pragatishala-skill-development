# PragatiShala

PragatiShala is a career-readiness application for Indian learners. Describe your experience in plain language and it scores your skills against a target role, builds a milestone learning path, drafts an editable resume, and includes curated role-demand notes and illustrative INR salary ranges (curated estimates, not sourced market benchmarks).

Every workflow runs offline against curated rule-based data when no LLM keys are configured, and updates arrive over per-user Server-Sent Events (`/api/v1/events`).

![PragatiShala skill assessment page showing a 76/100 readiness score, detected skills with evidence counts, skill gaps, recommended roles, the offline rule-based engine badge, and a live activity banner](docs/screenshots/05-assessment-result.png)

## Contents

- [How it works](#how-it-works)
- [Quickstart](#quickstart)
- [Configuration](#configuration)
- [Accessibility](#accessibility)
- [Checks](#checks)
- [Repository layout](#repository-layout)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [License](#license)

## How it works

On `/assessment`, a learner submits a 20 to 8,000 character background summary and an optional target role. `SkillEngine` resolves aliases through `related_titles` (mapping titles such as *Backend Developer* to *Software Engineer*), computes readiness from 0 to 100, and lists detected skills alongside gaps. From any saved assessment, `/learning-path` builds up to 8 study modules with milestones, hour estimates, and resource links.

Two more tools sit beside the roadmap: `/resumes` generates structured resume drafts (`headline`, `professional_summary`, `skills`, `experience`, `education`, `projects`) with inline partial `PATCH` updates, while `/market` reports Indian demand levels, illustrative INR salary bands, growth outlook, trending skills, employers, and certifications behind a 24-hour cache and an hourly per-user refresh limit. Whenever an assessment, learning path, or resume finishes saving, `/api/v1/events` pushes an event to a polite live banner in the UI.

When `PRAGATISHALA_OPENAI_API_KEY` or `PRAGATISHALA_ANTHROPIC_API_KEY` is set, `SkillEngine` wraps user text in `<user_data>` tags and validates provider JSON against Pydantic schemas. When keys are unset, or if a provider times out or returns invalid JSON, it drops back to the deterministic rule engine (`backend/app/ai/skills_data.py`) and stores `engine_used` on the record.

## Quickstart

PragatiShala targets Python 3.13 via [uv](https://docs.astral.sh/uv/) and Node.js 26 LTS (enforced by `engines` in `frontend/package.json`).

### 1. Start the backend

```bash
cd backend
uv sync --all-groups
cp .env.example .env
uv run python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Paste the generated key into `PRAGATISHALA_JWT_SECRET_KEY` inside `backend/.env`. Startup validation rejects `.env.example` placeholders and low-entropy strings. Then launch FastAPI:

```bash
uv run uvicorn app.main:app --reload   # http://127.0.0.1:8000
```

By default `/healthz` returns only `{"status":"ok"}`, and `/api/docs` returns `404` unless `PRAGATISHALA_DEBUG=true` is enabled locally.

### 2. Start the frontend

```bash
cd frontend
npm ci
npm run dev                            # http://127.0.0.1:5173
```

The Vite dev server proxies `/api/*` requests to `http://127.0.0.1:8000`. For separate-origin builds, configure `VITE_API_BASE_URL` (see `frontend/.env.example`) and the reverse-proxy posture in [docs/deployment.md](docs/deployment.md).

### 3. Or run the full stack with Docker Compose

```bash
cp .env.docker.example .env
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Replace `PRAGATISHALA_JWT_SECRET_KEY` in `.env` with the generated secret, then start MySQL 8.4, Redis 7, FastAPI, and the nginx SPA proxy on `http://localhost:8080`:

```bash
docker compose --env-file .env up --build
```

The backend container runs `alembic upgrade head` before starting `uvicorn` workers against MySQL and Redis.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `PRAGATISHALA_JWT_SECRET_KEY` | Signing key for HS-family JWTs (`secrets.token_urlsafe(48)`) | Required |
| `PRAGATISHALA_DATABASE_URL` | SQLAlchemy async URL (`sqlite+aiosqlite` or `mysql+aiomysql`) | Local SQLite (WAL) |
| `PRAGATISHALA_REDIS_URL` | Optional Redis URL (`redis://` or `rediss://`) for multi-worker SSE and rate limiting | Unset (in-process) |
| `PRAGATISHALA_AI_PROVIDER` | LLM backend (`openai`, `anthropic`, or unset for offline rules) | Offline fallback |
| `PRAGATISHALA_OPENAI_API_KEY` | Key for OpenAI or an OpenAI-compatible `base_url` | Unset |
| `PRAGATISHALA_ANTHROPIC_API_KEY` | Key for the Anthropic Messages API | Unset |
| `PRAGATISHALA_CORS_ORIGINS` | Allowed frontend origins for browser builds | Dev origins |
| `PRAGATISHALA_DEBUG` | Exposes `/api/docs`, `/api/openapi.json`, and detailed `/healthz` | `false` |

Cookie, CSRF, SMTP email, rate-limit, token-lifetime, and hourly market-refresh settings live in `backend/.env.example`.

## Accessibility

Every interactive route stays keyboard-operable and screen-reader friendly. Inputs bind Chakra UI `Field` labels, status updates announce through persistent `aria-live="polite"` regions, errors use `role="alert"` banners with `aria-invalid`, `RouteFocusManager` moves focus to `#main-content` across SPA transitions without displacing the initial skip link, and Playwright `@axe-core/playwright` checks verify WCAG 2.1 AA compliance on desktop and mobile viewports.

## Checks

Run backend checks from `backend/`:

```bash
uv run ruff check app tests migrations tests_mysql && uv run ruff format --check app tests migrations tests_mysql
uv run mypy
uv run deptry . && uv run vulture app --min-confidence 80
PRAGATISHALA_JWT_SECRET_KEY=ci-secret-0123456789abcdef-ci-secret uv run pytest
uv run alembic check
```

The test suite includes Hypothesis property checks (`backend/tests/test_properties.py`) covering JWT round-trips, readiness bounds, sentence-scope isolation, fenced-JSON parsing, and role-normalization idempotence, plus Alembic baseline verification (`backend/tests/test_migrations.py`). Mutation testing runs via `mutmut` 3.x (`uv run --group mutation mutmut run`), and live MySQL 8.4 integration tests (`backend/tests_mysql/test_mysql_integration.py`) run in CI when `PRAGATISHALA_TEST_MYSQL_URL` is configured.

Run frontend checks from `frontend/`:

```bash
npm run lint
npm run typecheck
npm run knip
npm run test:coverage
npm run build
npm run test:e2e
```

## Repository layout

```text
backend/
  app/
    ai/          # OpenAI-compatible and Anthropic clients, deterministic engine, curated taxonomy
    routers/     # HTTP endpoints for auth, users, assessments, learning paths, resumes, market, events, health
    main.py      # FastAPI factory, SecurityHeadersMiddleware, CORS, RateLimitMiddleware, lifespan
    config.py    # PRAGATISHALA_* settings and startup secret validators
    database.py  # async SQLAlchemy engine, SQLite PRAGMAs, startup schema upgrades
    deps.py      # Annotated dependency aliases and cookie/CSRF auth extractors
    email.py     # EmailSender abstraction (console, noop, SMTP)
    models.py    # ORM tables (User, RefreshToken, AccountActionToken, Assessment, LearningPath, Resume, MarketReport)
    ratelimit.py # in-process and Redis-backed ASGI sliding-window rate limiters
    schemas.py   # Pydantic request and response contracts
    security.py  # Argon2id hashing (worker-thread offloaded) and JWT encoding/decoding
    services.py  # domain logic, ownership checks, token rotation/revocation, event dispatch
    events.py    # bounded per-user SSE buses (in-process and Redis pub/sub)
  migrations/  # Alembic async environment and 0001_initial_schema baseline
  tests/       # unit, migration, API integration, and Hypothesis property tests
  tests_mysql/ # live MySQL 8.4 integration suite (executed in CI)
frontend/
  src/
    api/         # typed fetch client with single-retry refresh and SSE subscriber
    auth/        # AuthContext bootstrap, login, registration, profile update, logout
    components/  # pages, Navbar, ActivityStatus, EngineBadge, Footer, RouteTitle
    utils/       # date/key helpers, shared validation patterns, safe redirect check
    theme.ts     # warm editorial Chakra UI v3 system tokens
  e2e/           # Playwright + @axe-core/playwright WCAG 2.1 AA tests
docker-compose.yml
.env.docker.example
docs/            # architecture, design, PRD, ADRs, deployment, style guide, limitations, roadmap, screenshots
```

## Documentation

- [Architecture](docs/architecture.md) and [System design](docs/design.md)
- [Product requirements](docs/PRD.md)
- [Architecture decision records](docs/adr/)
- [Deployment guide](docs/deployment.md)
- [Style guide](docs/STYLE_GUIDE.md)
- [Limitations](docs/limitations.md) and [Roadmap](docs/roadmap.md)
- [Changelog](CHANGELOG.md) and [Screenshots](docs/screenshots/)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the repository style conventions before opening a pull request. Accessibility regressions fail CI.

## License

[MIT](LICENSE)
