# ADR 0004: realtime updates (in-process SSE bus, Redis pub/sub later)

Status: accepted

## Context

Users should see live notifications when assessments, learning paths, or resumes finish without polling REST endpoints. The MVP deploys as a single backend worker process.

## Decision

Realtime delivery uses Server-Sent Events at `GET /api/v1/events`, backed by an in-process `EventBus` managing per-user `asyncio.Queue` subscribers (`maxsize=100`). Concurrent streams are capped at `MAX_SUBSCRIBERS_PER_USER = 5` (excess connections receive HTTP 429), and sequence history tracks up to `MAX_TRACKED_USERS = 10_000` users.

The endpoint authenticates with `CurrentUserStateless` so the database session closes before streaming begins, sanitizes CR/LF characters in event fields, sends periodic keep-alive comments, and guarantees unsubscribe cleanup via `weakref.finalize` and a `BackgroundTask` hook. Full subscriber queues drop events with a warning while stamping a monotonic per-user `seq` (and SSE `id`) so clients can detect gaps and re-sync via REST.

## Consequences

No external message broker is needed for local development or single-worker deployments. Because SSE is unidirectional server-to-client, it passes cleanly through standard HTTP proxies when buffering is disabled.

Events do not cross process boundaries and are lost on restart. Scaling beyond one worker requires routing `EventBus.publish` through Redis pub/sub while keeping the REST and SSE contract unchanged.
