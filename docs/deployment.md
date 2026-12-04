# Deployment guide

This guide describes what a production or staging deployment of PragatiShala needs beyond `uv run uvicorn app.main:app`. Without Redis configured, the SSE `EventBus` and `SlidingWindowLimiter` store state in process memory and require a single worker. Setting `PRAGATISHALA_REDIS_URL` switches both to Redis-backed multi-worker implementations ([ADR 0004](adr/0004-realtime.md), [ADR 0007](adr/0007-rate-limiting.md)).

## 1. Choose single-worker or Redis multi-worker mode

For single-process deployments without Redis:

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
```

Do not raise `--workers` above `1` when `PRAGATISHALA_REDIS_URL` is unset, because separate worker processes would keep isolated rate-limit buckets and local-only SSE subscriber maps.

To scale horizontally across multiple workers, point `PRAGATISHALA_REDIS_URL` at a shared Redis instance (`redis://` or `rediss://`) and optionally set `PRAGATISHALA_REDIS_KEY_PREFIX` (default `pragatishala`):

```bash
PRAGATISHALA_REDIS_URL=redis://127.0.0.1:6379/0 \
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 4
```

With Redis enabled, all workers share auth, generation, and market-refresh sliding windows (`RedisSlidingWindowLimiter`) and forward SSE events across worker boundaries over Redis pub/sub (`RedisEventBus`). Note that the `MAX_SUBSCRIBERS_PER_USER = 5` SSE cap remains per worker process.

## 2. Forward the real client IP

The rate limiter keys buckets on the socket peer (`scope["client"]`). Behind an unconfigured reverse proxy, every user shares the proxy IP and competes for one rate-limit bucket, allowing one busy NAT or client to lock out other learners.

Configure your reverse proxy to pass `X-Forwarded-For` and tell uvicorn to trust only the local proxy address:

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 \
    --proxy-headers --forwarded-allow-ips="127.0.0.1"
```

Keep `--forwarded-allow-ips` restricted to your actual proxy hosts so external callers cannot spoof headers to mint fresh rate-limit buckets. Terminate TLS at the reverse proxy.

## 3. Enforce equivalent limits at the proxy

Add proxy-level rate limiting and SSE-safe proxy timeouts in front of the app (nginx example):

```nginx
limit_req_zone $binary_remote_addr zone=auth:10m rate=10r/m;
limit_req_zone $binary_remote_addr zone=generation:10m rate=15r/m;

location = /api/v1/auth/login                { limit_req zone=auth burst=5;  proxy_pass http://127.0.0.1:8000; }
location = /api/v1/auth/register             { limit_req zone=auth burst=5;  proxy_pass http://127.0.0.1:8000; }
location = /api/v1/auth/refresh              { limit_req zone=auth burst=5;  proxy_pass http://127.0.0.1:8000; }
location = /api/v1/auth/logout               { limit_req zone=auth burst=5;  proxy_pass http://127.0.0.1:8000; }
location = /api/v1/auth/verify-email/request { limit_req zone=auth burst=5;  proxy_pass http://127.0.0.1:8000; }
location = /api/v1/auth/verify-email         { limit_req zone=auth burst=5;  proxy_pass http://127.0.0.1:8000; }
location = /api/v1/auth/forgot-password      { limit_req zone=auth burst=5;  proxy_pass http://127.0.0.1:8000; }
location = /api/v1/auth/reset-password       { limit_req zone=auth burst=5;  proxy_pass http://127.0.0.1:8000; }
location ~ ^/api/v1/(assessments|learning-paths/generate|resumes/generate|market/insights)$ {
    limit_req zone=generation burst=10 nodelay;
    proxy_pass http://127.0.0.1:8000;
}
location / {
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_set_header Connection "";      # keep SSE streams alive
    proxy_read_timeout 300s;             # SSE keep-alives arrive every 15 s
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

The SSE route (`GET /api/v1/events`) is excluded from request rate limiting (while capped at 5 concurrent streams per user) and emits `X-Accel-Buffering: no`. Keeping proxy buffering off lets keep-alive comments flush immediately.

## 4. Secrets and environment

Generate the JWT signing key with `python -c "import secrets; print(secrets.token_urlsafe(48))"`. Startup validation rejects placeholder substrings and degenerate keys, acting as a configuration guardrail rather than a strength meter.

Point `PRAGATISHALA_DATABASE_URL` at MySQL (`mysql+aiomysql://...`) for production. SQLite with WAL mode is intended for local development and testing, while live MySQL 8.4 persistence, advisory startup locking, and Alembic parity are verified in CI (`backend/tests_mysql/test_mysql_integration.py`).

For multi-worker deployments, set `PRAGATISHALA_REDIS_URL` (`redis://...` or `rediss://...`). Leave it unset for single-worker in-process operation. Use `PRAGATISHALA_REDIS_KEY_PREFIX` (default `pragatishala`) when sharing one Redis instance across environments.

Set `PRAGATISHALA_CORS_ORIGINS` to the exact frontend origin or origins. For HTTPS deployments, enable `PRAGATISHALA_COOKIE_SECURE=true` (required whenever `PRAGATISHALA_COOKIE_SAMESITE=none`). For outbound verification and password-reset links, configure `PRAGATISHALA_EMAIL_PROVIDER=smtp`, `PRAGATISHALA_SMTP_HOST`, credentials, and `PRAGATISHALA_FRONTEND_BASE_URL` (and set `PRAGATISHALA_REQUIRE_EMAIL_VERIFICATION=true` if unverified logins should be blocked).

`PRAGATISHALA_MARKET_REFRESH_PER_HOUR` (default `6`, `0` disables refresh) caps per-user `refresh=true` cache purges on `/api/v1/market/insights`. Combining that per-user cap with the per-IP generation rate limit bounds billable LLM calls.

Leave `PRAGATISHALA_DEBUG` off (`false`). Enabling debug mode exposes `/api/docs`, `/api/openapi.json`, and verbose `/healthz` diagnostics (app version and active AI provider) to unauthenticated callers. When disabled, `/healthz` returns only `{"status":"ok"}` and docs routes return 404.

## 5. Smoke test the deployment

```bash
scripts/e2e_smoke.sh https://your-host/api/v1
```

The smoke script tests registration, login, assessment, learning path, resume, live SSE events, market caching and refresh, refresh token rotation and reuse rejection, `/auth/logout` revocation, and rate-limit enforcement. Because the script intentionally exhausts the auth bucket for its source IP, wait at least 60 seconds before re-running it against the same host.

## 6. Schema migrations and upgrades

Production and containerized MySQL deployments run Alembic from `backend/` ([ADR 0003](adr/0003-database-migrations.md)):

```bash
uv run alembic upgrade head
uv run alembic check
```

Startup `init_db()` also runs `Base.metadata.create_all` and idempotent, versioned column upgrades (`SCHEMA_UPGRADES` in `backend/app/database.py`, recorded in `schema_upgrades`) ([ADR 0008](adr/0008-startup-schema-upgrades.md)) so disposable local SQLite databases and test environments initialize without manual steps.

## 7. Docker Compose deployment

A root `docker-compose.yml` packages MySQL 8.4, Redis 7, the Python 3.13 backend (`backend/Dockerfile`), and the nginx SPA proxy (`frontend/Dockerfile`, `frontend/nginx.conf`) with SSE buffering disabled on `/api/`:

```bash
cp .env.docker.example .env
# Generate and paste PRAGATISHALA_JWT_SECRET_KEY into .env
docker compose --env-file .env up --build
```

The Compose backend command executes `alembic upgrade head` once MySQL is healthy, then launches `uvicorn` with Redis-backed rate limiting and SSE pub/sub enabled across workers (`http://localhost:8080`).
