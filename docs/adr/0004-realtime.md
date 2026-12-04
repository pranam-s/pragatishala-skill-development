# ADR 0004: realtime updates (in-process SSE bus with optional Redis pub/sub)

Status: accepted

## Context

Users should see live notifications when assessments, learning paths, or resumes finish without polling REST endpoints. Local development and small single-worker setups should work without external infrastructure, while multi-worker deployments need events published on any worker to reach SSE clients connected to another worker.

## Decision

Realtime delivery uses Server-Sent Events at `GET /api/v1/events` against an `EventBusProtocol` contract in `backend/app/events.py`. Both implementations manage per-user bounded `asyncio.Queue` subscribers (`maxsize=100`), cap concurrent streams at `MAX_SUBSCRIBERS_PER_USER = 5` (excess connections receive HTTP 429), and stamp monotonic per-user `seq` values (also emitted as SSE `id`) so clients detect dropped frames and re-sync via REST.

When `PRAGATISHALA_REDIS_URL` is unset, `EventBus` runs in-process and retains sequence counters in an LRU map capped at `MAX_TRACKED_USERS = 10_000`.

When `PRAGATISHALA_REDIS_URL` is set (`redis://` or `rediss://`), the FastAPI lifespan creates a shared async Redis client and starts `RedisEventBus` using `PRAGATISHALA_REDIS_KEY_PREFIX` (default `pragatishala`):

- Publishing atomically allocates `seq` via `INCR` on `{prefix}:events:seq:{user_id}` (with a 7-day TTL refreshed on the first and every 100th event) and sends the JSON payload to `{prefix}:events:ch:{user_id}`. Transient `RedisError` exceptions log a warning instead of failing user requests.
- Each worker dynamically calls `pubsub.subscribe` when its local subscriber count for a user rises from `0` to `1` and `pubsub.unsubscribe` when the last local subscriber disconnects. A background listener task fans incoming messages out to local queues and reconnects with exponential backoff (`0.05s` to `2.0s`) if pub/sub drops.

The endpoint authenticates with `CurrentUserStateless` so the database session closes before streaming begins, sanitizes CR/LF characters in event fields, sends periodic keep-alive comments, and guarantees unsubscribe cleanup via `weakref.finalize` and a `BackgroundTask` hook.

## Consequences

Single-worker deployments require zero external services, while multi-worker uvicorn deployments share ordered per-user event streams across processes simply by setting `PRAGATISHALA_REDIS_URL`. Because Redis pub/sub does not persist missed messages for offline clients, clients still rely on `seq` gap detection and REST fetches after disconnects or restarts.
