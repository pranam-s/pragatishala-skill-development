# ADR 0007: sliding-window rate limiting and SSE stream cap

Status: accepted

## Context

Unthrottled authentication endpoints allow automated password guessing and account enumeration, while unthrottled AI generation routes allow scripted callers to drain configured LLM provider quotas. Local setups need zero external dependencies, whereas multi-worker deployments must enforce shared limits across processes rather than multiplying per-IP and per-user quotas by the worker count.

## Decision

`RateLimitMiddleware` in `backend/app/ratelimit.py` enforces per-client-IP sliding-window limits across two buckets:

- `auth` bucket (default 10 requests per minute): `POST /api/v1/auth/login`, `/auth/register`, `/auth/refresh`, `/auth/logout`, `/auth/verify-email/request`, `/auth/verify-email`, `/auth/forgot-password`, and `/auth/reset-password`.
- `generation` bucket (default 15 requests per minute): `POST /api/v1/assessments`, `POST /api/v1/learning-paths/generate`, `POST /api/v1/resumes/generate`, and `GET /api/v1/market/insights`.

The hourly per-user market refresh cap (`PRAGATISHALA_MARKET_REFRESH_PER_HOUR`, default `6`, `0` disables refresh) shares the same `RateLimiter` protocol via `RefreshLimiterDep`.

Limits come from `Settings` (`PRAGATISHALA_AUTH_RATE_LIMIT_PER_MINUTE` and `PRAGATISHALA_GENERATION_RATE_LIMIT_PER_MINUTE`), resolved per request (`0` disables a bucket). Route matching strips trailing slashes, and `refund_current_request` refunds hits on 3xx redirects and cached market responses so neither consumes quota. Exceeded requests receive HTTP 429 with a whole-second `Retry-After` header.

Two backends implement `RateLimiter`:

- `SlidingWindowLimiter` (default when `PRAGATISHALA_REDIS_URL` is unset) stores hits in process memory and sweeps fully expired keys every 512 checks.
- `RedisSlidingWindowLimiter` (active when `PRAGATISHALA_REDIS_URL` is set) runs an atomic Lua script (`ZREMRANGEBYSCORE`, `ZCARD`, `ZRANGE 0 0 WITHSCORES`, `ZADD`, `PEXPIRE`) on sorted sets keyed at `{prefix}:rl:{key}`. Unique `<now_ms>:<uuid>` members let `refund()` remove only the caller's own hit via `ZREM`, and `Retry-After` is computed from the oldest active entry in the window. If Redis raises `RedisError`, the limiter logs a warning and fails open so a broker outage does not lock out users.

The middleware sits inside `CORSMiddleware` so 429 responses carry CORS headers, resolving `app.state.rate_limiter` dynamically so lifespan-initialized Redis limiters apply to all requests. Clients are keyed by ASGI `scope["client"]` rather than `X-Forwarded-For` unless uvicorn is explicitly configured behind a trusted proxy. Separately, `GET /api/v1/events` stays outside the request rate limiter while `subscribe()` caps concurrent open SSE streams per worker at `MAX_SUBSCRIBERS_PER_USER = 5`, returning HTTP 429 on excess connections.

## Consequences

Single-worker deployments enforce brute-force and LLM spend bounds in memory with no extra services, and limits reset on restart. Setting `PRAGATISHALA_REDIS_URL` shares auth, generation, and market-refresh sliding windows atomically across all uvicorn workers. Reverse-proxy throttling remains recommended as defense in depth in [deployment.md](../deployment.md).
