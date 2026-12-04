# Limitations

Known architectural constraints, security boundaries, and heuristic limits in PragatiShala.

1. Access tokens stay valid until expiry. Refresh tokens persist in `refresh_tokens`, rotate single-use with reuse revocation, and revoke on `/auth/logout`, whereas issued access tokens (30-minute default TTL) validate statelessly until `exp`.

2. Tokens live in `localStorage`. Keeping tokens in browser storage avoids cross-origin cookie coordination for now, relying on strict TypeScript, zero third-party scripts, and escaped rendering to limit XSS surface. Moving tokens to `HttpOnly` cookies with CSRF checks sits on [roadmap.md](roadmap.md).

3. Rate limiting and SSE state stay in one worker process. `RateLimitMiddleware` ([ADR 0007](adr/0007-rate-limiting.md)) and `EventBus` ([ADR 0004](adr/0004-realtime.md)) hold counters and subscriber queues in memory, so server restarts reset limits and drop buffered SSE events (clients track monotonic `seq` IDs to catch gaps and re-fetch REST state). Multi-worker deployments require Redis backing and reverse-proxy throttling ([deployment.md](deployment.md)).

4. Rate limiting keys on socket peer by default. Without uvicorn `--proxy-headers` and a strict `--forwarded-allow-ips` allowlist matching the proxy, all clients share one proxy IP bucket.

5. Account recovery flows are absent. Email verification, password reset, OAuth login, and automated lockout are not implemented.

6. Rule-based skill scoring relies on lexical heuristics. The offline engine binds proficiency words and years within a sentence or clause, requires proximity between years figures and skill mentions, gates homograph aliases (`go`, `c`, `node`, `swift`, `cv`, `.net`, `lambda`) on nearby skill context, and differentiates lowercase `led` (leadership) from `LED`. It defaults unqualified mentions to `beginner`, treats reported speech like direct claims, and can skip edge phrasings such as `"Go-based services"` or standalone `"I use Go"`. Inspect `engine_used` to tell offline scores from LLM output.

7. Prompt-injection defences act as boundaries, not isolation. User narratives pass to LLMs inside `<user_data>` tags with system instructions treating them strictly as data. Adversarial text can still sway prose phrasing, though outputs stay Pydantic-validated, scoped to the submitting user, and kept out of the shared market cache.

8. Offline market snapshots use curated static INR data. Live compensation bands, hiring trends, and job postings depend on a configured LLM or future job-board integration.

9. Startup upgrades handle additive columns only. `SCHEMA_UPGRADES` ([ADR 0008](adr/0008-startup-schema-upgrades.md)) applies idempotent additive changes at boot; destructive changes require rebuilding local SQLite files until Alembic lands ([ADR 0003](adr/0003-database-migrations.md)).

10. MySQL is untested in CI. `app/database.py` supports `mysql+aiomysql://...` alongside SQLite WAL, while automated workflows test SQLite only.

11. Signing-secret validation blocks known mistakes, not weak random phrases. Startup checks reject `.env.example` substrings, keys under 32 bytes, under 12 distinct characters, and entropy under 3.0 bits per character; keyboard walks or repeated blocks can clear that bar. Generate secrets with `secrets.token_urlsafe(48)`.

12. Async test coverage depends on greenlet tracing. `backend/pyproject.toml` sets `concurrency = ["greenlet"]` so SQLAlchemy async greenlet switches do not drop executed lines from pytest coverage.

13. Frontend coverage excludes bootstrap and test helpers. `frontend/vite.config.ts` omits `main.tsx` and test utilities, measuring routes, components, `AuthContext`, the API client, and utility modules.
