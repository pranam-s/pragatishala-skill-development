# Limitations

Known architectural constraints, security boundaries, and heuristic limits in PragatiShala.

1. Access tokens stay valid until expiry. Refresh tokens persist in `refresh_tokens`, rotate single-use with reuse revocation, and revoke on `/auth/logout`, whereas issued access tokens (30-minute default TTL) validate statelessly until `exp`.

2. Browser sessions rely on cookies and explicit CORS origins. The SPA stores access and refresh JWTs in `HttpOnly` cookies paired with a readable double-submit CSRF cookie (`pragatishala_csrf`), so JavaScript cannot read session tokens directly. Cross-origin deployments require HTTPS (`PRAGATISHALA_COOKIE_SECURE=true`), matching `SameSite` policy (`PRAGATISHALA_COOKIE_SAMESITE=none` requires `cookie_secure=True`), and an explicit `PRAGATISHALA_CORS_ORIGINS` allowlist.

3. Default rate limiting and SSE state stay in memory unless Redis is configured. Without `PRAGATISHALA_REDIS_URL`, `RateLimitMiddleware` ([ADR 0007](adr/0007-rate-limiting.md)) and `EventBus` ([ADR 0004](adr/0004-realtime.md)) require a single worker process. Setting `PRAGATISHALA_REDIS_URL` enables `RedisSlidingWindowLimiter` and `RedisEventBus` across multiple workers ([deployment.md](deployment.md)), though Redis pub/sub does not replay events missed while disconnected (clients catch `seq` gaps and re-fetch REST state), the `MAX_SUBSCRIBERS_PER_USER = 5` stream cap remains per worker, and the Redis rate limiter fails open with a warning if Redis becomes unreachable.

4. Rate limiting keys on socket peer by default. Without uvicorn `--proxy-headers` and a strict `--forwarded-allow-ips` allowlist matching the proxy, all clients share one proxy IP bucket.

5. OAuth login and automated account lockout remain absent. Email verification and password reset are implemented via single-use SHA-256-hashed tokens and `EmailSender` (`console`, `noop`, or `smtp`), though `PRAGATISHALA_EMAIL_PROVIDER` defaults to `"console"` (which logs sanitized notices without delivering external mail until SMTP is configured) and `PRAGATISHALA_REQUIRE_EMAIL_VERIFICATION` defaults to `false`. Brute-force protection relies on per-IP rate limiting rather than per-account lockout.

6. Rule-based skill scoring relies on lexical heuristics. The offline engine binds proficiency words and years within a sentence or clause, requires proximity between years figures and skill mentions, gates homograph aliases (`go`, `c`, `node`, `swift`, `cv`, `.net`, `lambda`) on nearby skill context, and differentiates lowercase `led` (leadership) from `LED`. It defaults unqualified mentions to `beginner`, treats reported speech like direct claims, and can skip edge phrasings such as `"Go-based services"` or standalone `"I use Go"`. Inspect `engine_used` to tell offline scores from LLM output.

7. Prompt-injection defences act as boundaries, not isolation. User narratives pass to LLMs inside `<user_data>` tags with system instructions treating them strictly as data. Adversarial text can still sway prose phrasing, though outputs stay Pydantic-validated, scoped to the submitting user, and kept out of the shared market cache.

8. Offline market snapshots use curated static INR figures. These are illustrative estimates written for the offline demo: they have no source, survey date, or city adjustment, and must not be read as market benchmarks. Live compensation bands, hiring trends, and job postings depend on a configured LLM or future job-board integration.

9. Local SQLite startup upgrades handle additive columns only. `SCHEMA_UPGRADES` ([ADR 0008](adr/0008-startup-schema-upgrades.md)) applies idempotent additive columns at boot for disposable SQLite files; destructive schema evolution belongs in Alembic migrations under `backend/migrations/` ([ADR 0003](adr/0003-database-migrations.md)).

10. Live Redis is not yet exercised in CI. `backend/tests/test_redis_scaling.py` tests `RedisEventBus` and `RedisSlidingWindowLimiter` with an in-memory Redis protocol double rather than a live Redis server container, whereas MySQL 8.4 is tested live in CI (`backend/tests_mysql/test_mysql_integration.py`).

11. Signing-secret validation blocks known mistakes, not weak random phrases. Startup checks reject `.env.example` substrings, keys under 32 bytes, under 12 distinct characters, and entropy under 3.0 bits per character; keyboard walks or repeated blocks can clear that bar. Generate secrets with `secrets.token_urlsafe(48)`.

12. Async test coverage depends on greenlet tracing. `backend/pyproject.toml` sets `concurrency = ["greenlet"]` so SQLAlchemy async greenlet switches do not drop executed lines from pytest coverage.

13. Frontend coverage excludes bootstrap and test helpers. `frontend/vite.config.ts` omits `main.tsx` and test utilities, measuring routes, components, `AuthContext`, the API client, and utility modules.
