# ADR 0007: in-process sliding-window rate limiting and SSE stream cap

Status: accepted

## Context

Unthrottled authentication endpoints allow automated password guessing and account enumeration, while unthrottled AI generation routes allow scripted callers to drain configured LLM provider quotas. Because PragatiShala runs as a single process for the MVP ([ADR 0004](0004-realtime.md)), adding external rate-limiting infrastructure is unnecessary if an in-process ASGI middleware covers the sensitive routes.

## Decision

`RateLimitMiddleware` in `backend/app/ratelimit.py` enforces per-client-IP sliding-window limits across two buckets:

- `auth` bucket (default 10 requests per minute): `POST /api/v1/auth/login`, `/auth/register`, `/auth/refresh`, and `/auth/logout`.
- `generation` bucket (default 15 requests per minute): `POST /api/v1/assessments`, `POST /api/v1/learning-paths/generate`, `POST /api/v1/resumes/generate`, and `GET /api/v1/market/insights`.

Limits come from `Settings` (`PRAGATISHALA_AUTH_RATE_LIMIT_PER_MINUTE` and `PRAGATISHALA_GENERATION_RATE_LIMIT_PER_MINUTE`), resolved per request (`0` disables a bucket). Route matching strips trailing slashes, and `refund_current_request` refunds hits on 3xx redirects and cached market responses so neither consumes quota. Fully expired keys are swept every 512 checks to bound memory growth. Exceeded requests receive HTTP 429 with a `Retry-After` header.

The middleware sits inside `CORSMiddleware` so 429 responses carry CORS headers. Clients are keyed by ASGI `scope["client"]` rather than `X-Forwarded-For` unless uvicorn is explicitly configured behind a trusted proxy.

Separately, `GET /api/v1/events` stays outside the request rate limiter while `EventBus.subscribe` caps concurrent open SSE streams at `MAX_SUBSCRIBERS_PER_USER = 5`, returning HTTP 429 on excess connections.

## Consequences

Single-worker deployments enforce brute-force and LLM spend bounds without extra dependencies, and limits reset on restart. Multi-worker deployments must enforce equivalent limits at the reverse proxy and forward trusted client IPs as documented in [deployment.md](../deployment.md).
