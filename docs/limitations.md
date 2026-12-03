# Limitations and evaluation

An assessment of what PragatiShala handles reliably today and where constraints remain.

## What works reliably

Backend behavior is backed by 343 pytest tests reaching 98.84% line and branch coverage on `app` (at least 90% enforced in CI), strict mypy, Ruff, deptry, and vulture. API tests exercise real authentication, token rotation, ownership checks, validation, and error paths over ASGI.

End-to-end coverage spans both HTTP and browser flows. `scripts/e2e_smoke.sh` verifies registration, login, assessment, learning path, resume, market caching, refresh rotation and reuse detection, logout, and SSE over HTTP, while Playwright with `@axe-core/playwright` tests the React SPA against a live backend through the Vite dev proxy.

Every AI feature falls back deterministically to the rule-based engine and records `engine_used`. Provider clients handle markdown-fenced JSON, HTTP failures, timeouts, and schema mismatches under mocked transports.

Interactive pages are keyboard-operable, labelled, and pass zero axe-core WCAG 2.1 AA violations.

## Known limitations

1. Coverage measurement requires `concurrency = ["greenlet"]`. Without it, SQLAlchemy greenlet switches disarm the coverage tracer and omit executed async lines. Any future async driver machinery should be checked to verify endpoint coverage remains visible.

2. Short-lived access tokens remain stateless until expiry. Refresh tokens are persisted in `refresh_tokens`, rotated single-use with reuse detection, and revoked on `/auth/logout`, while already-issued access tokens (30-minute default TTL) stay valid until their `exp` timestamp.

3. Tokens are stored in `localStorage`. Accepting this keeps the SPA stateless across separate origins for the MVP, with zero third-party scripts and strict TypeScript. Moving tokens to `HttpOnly` cookies with CSRF protection is tracked on the roadmap.

4. Rate limiting is single-process, and account recovery is absent. Auth and LLM-billed endpoints use an in-process sliding-window limiter ([ADR 0007](adr/0007-rate-limiting.md)), so multi-worker deployments require proxy-level throttling and limits clear on restart. Email verification, password reset, and account lockout are unimplemented.

5. Rule-based skill scoring relies on heuristics. The offline engine binds level words and years figures within the same sentence or clause, requires proximity between a years figure and a skill mention, gates homograph aliases (`go`, `c`, `node`, `swift`, `cv`, `.net`, `lambda`) unless skill context sits nearby, and treats lowercase `led` as leadership while gating all-caps `LED`. It misses unusual phrasings (such as `"I use Go"` without nearby skill words), defaults unqualified mentions to `beginner`, and treats reported speech like direct claims. Hard vetoes on phrases such as `"ready to go"`, `"the swift development of ..."`, `"a node in ..."`, or hyphen compounds (`"go-to"`), plus domain-cue checks on `cv` and `lambda`, can drop valid phrasings like `"Go-based services"` or unqualified `"lambdas"`. Check `engine_used` to distinguish rule-based scores from LLM output.

6. LLM prompt-injection defences are bounded rather than airtight. User text is wrapped in `<user_data>` tags and system prompts tell the model to treat it strictly as data, though adversarial prompts can still influence phrasing. Output stays strictly schema-validated, is shown only to the authoring user, and never enters the shared market cache.

7. SSE delivery is in-process. `EventBus` does not share events across worker processes and drops buffered events on restart ([ADR 0004](adr/0004-realtime.md)). Client sequence numbers (`seq`) let subscribers spot drops and re-fetch authoritative REST state.

8. Alembic migrations are not wired yet. Additive columns run through versioned startup steps in `SCHEMA_UPGRADES` ([ADR 0008](adr/0008-startup-schema-upgrades.md)), whereas destructive schema changes require rebuilding the dev database until Alembic is adopted ([ADR 0003](adr/0003-database-migrations.md)).

9. Offline market data uses curated INR snapshots. Live salary figures and job-board listings require an external LLM or future job-board integrations.

10. Frontend coverage focuses on application logic. The API client, auth context, utilities, and page components are covered by 66 Vitest tests (94.81% line coverage), while `main.tsx`, test helpers, and `Footer.tsx` are excluded from coverage reporting in `vite.config.ts`.

11. MySQL is untested in CI. The async MySQL connection URL (`mysql+aiomysql://...`) is supported by `app/database.py`, whereas CI tests SQLite only.

12. The signing-secret validator catches configuration mistakes rather than weak passphrases. Substring placeholder matching blocks copied `.env.example` strings and the entropy floor stops repeated-character keys, yet keyboard walks or repeated blocks can clear Shannon entropy. Generate secrets with `secrets.token_urlsafe(48)` as documented.

13. Rate limiting reads the socket peer by default. Behind a reverse proxy without `--proxy-headers` and a restricted `--forwarded-allow-ips`, clients share the proxy IP bucket. Apply the proxy posture in [deployment.md](deployment.md) before exposing a deployment.

## Evaluation against the PRD

Phase 1 and Phase 2 acceptance criteria in [PRD.md](PRD.md) are met. In Phase 3, Playwright WCAG 2.1 AA E2E verification, refresh token rotation/revocation, security response headers, and `role_profile` `related_titles` matching are complete, while the remaining items stay tracked in [roadmap.md](roadmap.md).
