# PragatiShala

PragatiShala is a skill-development platform for Indian learners. Describe your background in plain language and the application produces a structured skill assessment, a milestone-based learning path, an AI-drafted resume, and Indian role market insights.

Every user flow is built to be keyboard-operable and screen-reader friendly, using semantic HTML, explicit field labels, polite live regions for status updates, and automated WCAG 2.1 AA checks.

## Current status

All backend and frontend quality gates pass on this revision:

- Backend: 376 pytest tests passed with 98.73% line and branch coverage on `app`, plus clean runs from Ruff, strict mypy, deptry, and vulture.
- Frontend: 80 Vitest tests passed, plus clean runs from Biome, `tsc -b --noEmit`, knip, Vite production build, and Playwright with `@axe-core/playwright`.

Features working end-to-end across the API and React SPA:

- Account lifecycle: registration, OAuth2 password login, JWT access and refresh token pairs with server-side single-use rotation and reuse detection, `/auth/logout` revocation, and profile updates.
- Skill assessment: submit a 20 to 8,000 character narrative, match against target roles including `related_titles` aliases (such as Backend Developer to Software Engineer), and inspect detected skills, strengths, gaps, recommended roles, readiness score, and saved history.
- Learning paths: generate an ordered roadmap of up to 8 modules with milestones, estimated hours, and learning resources from any saved assessment, and switch between saved paths.
- Resume builder: draft structured resumes at `/resumes` from a target role, skills, and background notes, then browse saved drafts and edit details inline.
- Market insights: inspect demand levels, INR salary benchmarks, growth outlook, top and trending skills, typical employers, and certifications at `/market`, backed by a 24-hour role cache and a per-user hourly refresh budget.
- Realtime activity: per-user Server-Sent Events stream (`/api/v1/events`) announcing completed assessments, learning paths, and resumes in a live status banner without polling.
- Online AI or offline fallback: configured OpenAI-compatible or Anthropic API keys power strict schema-validated LLM generation, and when no keys are set a deterministic offline rule-based engine runs every feature and records `engine_used`.

Work deferred to future phases is tracked in [docs/roadmap.md](docs/roadmap.md) and [docs/limitations.md](docs/limitations.md), including OAuth social login, email verification, password reset, Alembic migrations, Redis pub/sub, and Docker packaging.

## Tech stack

| Layer | Choice |
| --- | --- |
| Backend | Python 3.13, FastAPI (async), SQLAlchemy 2.1 async, SQLite (WAL) / MySQL-ready |
| Auth | PyJWT (HS256/384/512, server-side rotation/revocation), Argon2id password hashing |
| AI | OpenAI-compatible and Anthropic clients, rule-based offline fallback |
| Backend tooling | uv (lockfile), Ruff, mypy (strict), deptry, vulture, pytest with ≥90% branch coverage |
| Frontend | React 19, TypeScript 7.0.2, Vite 8, Chakra UI v3 (warm editorial theme), React Router 8 |
| Frontend tooling | Node.js 26 LTS, Biome 2.6.10, knip, Vitest + Testing Library, Playwright + axe-core |

## Getting started

Prerequisites are Python 3.13 via [uv](https://docs.astral.sh/uv/) and Node.js 26 LTS (enforced by `engines` in `frontend/package.json`).

### 1. Backend

```bash
cd backend
uv sync --all-groups                   # creates .venv from uv.lock
cp .env.example .env                   # then set PRAGATISHALA_JWT_SECRET_KEY
uv run uvicorn app.main:app --reload   # http://127.0.0.1:8000
```

The `/healthz` endpoint returns only `{"status":"ok"}` by default, while `/api/docs` and `/api/openapi.json` return 404 unless `PRAGATISHALA_DEBUG=true` is set for local inspection.

Generate a development signing secret:

```bash
uv run python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Startup validation rejects known placeholder substrings and degenerate low-entropy keys. That check catches accidental `.env.example` copies rather than measuring cryptographic strength, so always generate keys with `secrets.token_urlsafe`. Production deployments also need the reverse-proxy configuration described in [docs/deployment.md](docs/deployment.md).

### 2. Frontend

```bash
cd frontend
npm ci
npm run dev                            # http://127.0.0.1:5173
```

The Vite dev server proxies `/api/*` requests to `http://127.0.0.1:8000`, so no CORS adjustments are required locally. For production builds hosted on a separate origin, set `VITE_API_BASE_URL` (see `frontend/.env.example`).

### 3. AI providers (optional)

Without API keys, every feature runs offline through the rule-based engine. To enable LLM output, set one provider key in `backend/.env`:

```env
PRAGATISHALA_OPENAI_API_KEY=...      # any OpenAI-compatible endpoint
# or
PRAGATISHALA_ANTHROPIC_API_KEY=...
```

Keys are read strictly from environment variables and are never hardcoded or committed.

## Quality gates

Backend gates from `backend/`:

```bash
uv run ruff check app tests && uv run ruff format --check app tests
uv run mypy
uv run deptry . && uv run vulture app --min-confidence 80
uv run pytest
```

Frontend gates from `frontend/`:

```bash
npm run lint
npm run typecheck
npm run knip
npm run test:coverage
npm run build
npm run test:e2e
```

GitHub Actions (`.github/workflows/ci.yml`) runs these backend, frontend, and Playwright E2E jobs on pushes to `main` and on pull requests. Dependabot checks `github-actions`, `uv`, and `npm` dependencies weekly.

### Property and mutation testing

Alongside unit and API integration tests, `backend/tests/test_properties.py` runs Hypothesis property checks covering JWT round-trips, readiness-score bounds, rule-engine determinism, sentence-scope isolation, tolerant fenced-JSON parsing, and role-normalization idempotence.

Mutation testing with `mutmut` 3.x requires process forking (Linux or WSL) and is tracked as follow-up CI work in [docs/roadmap.md](docs/roadmap.md). On Linux or WSL it can be run locally:

```bash
cd backend
uv add --group mutation "mutmut>=3.7.0"
uv run --group mutation mutmut run
uv run --group mutation mutmut browse
```

## Project layout

```text
backend/
  app/
    ai/          # LLM provider clients, rule-based engine, curated skills_data
    routers/     # auth, users, assessments, learning_paths, resumes, market, events, health
    main.py      # FastAPI app factory, security headers, CORS, rate limiter, lifespan
    config.py    # PRAGATISHALA_* environment settings and validators
    database.py  # async SQLAlchemy engine, SQLite PRAGMAs, startup schema upgrades
    deps.py      # Annotated dependency aliases (CurrentUser, CurrentUserStateless, SessionDep)
    models.py    # ORM models (User, RefreshToken, Assessment, LearningPath, Resume, MarketReport)
    ratelimit.py # in-process ASGI sliding-window rate limiter
    schemas.py   # Pydantic request/response contracts
    security.py  # Argon2id hashing and JWT encoding/validation
    services.py  # domain logic, ownership checks, token rotation/revocation, events
    events.py    # bounded per-user SSE event bus
  tests/         # pytest unit, API integration, and Hypothesis property tests
frontend/
  src/
    api/         # typed fetch client with refresh retry and schema types
    auth/        # AuthContext session bootstrap, login, register, logout
    components/  # pages, Navbar, ActivityStatus, EngineBadge, Footer, RouteTitle
    utils/       # date/key formatting, validation patterns, and safe redirect helpers
    theme.ts     # warm editorial Chakra UI v3 system tokens
  e2e/           # Playwright E2E and @axe-core/playwright WCAG 2.1 AA tests
docs/            # PRD, design, architecture, ADRs, style guide, limitations, roadmap, screenshots
```

## Documentation

- [Design overview (HLD and LLD)](docs/design.md)
- [Product requirements](docs/PRD.md)
- [Architecture reference](docs/architecture.md)
- [Architecture decision records](docs/adr/)
- [Deployment guide](docs/deployment.md)
- [Style guide](docs/STYLE_GUIDE.md)
- [Limitations](docs/limitations.md) and [roadmap](docs/roadmap.md)
- [Changelog](CHANGELOG.md)
- [Screenshots](docs/screenshots/) (`01-home.png` through `09-profile.png`, captured from a live local run)

## Contributing

Issues and pull requests are welcome. Run the backend and frontend quality gates locally before pushing. Accessibility regressions are release blockers.

## License

[MIT](LICENSE)
