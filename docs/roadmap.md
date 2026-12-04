# Roadmap

Upcoming work ordered by operational risk and learner value. Architectural shifts move into [PRD.md](PRD.md) and [adr/](adr/) as they are built.

## Platform hardening

Token storage sits near the top of the backlog: moving JWTs out of `localStorage` into `HttpOnly` cookies with same-site CSRF protection, followed by email verification and password reset once an email transport is wired. Alongside auth, external production rollouts need Alembic ([ADR 0003](adr/0003-database-migrations.md)) replacing the additive startup runner in `SCHEMA_UPGRADES` ([ADR 0008](adr/0008-startup-schema-upgrades.md)), plus Redis backing for `EventBus` ([ADR 0004](adr/0004-realtime.md)) and `RateLimitMiddleware` ([ADR 0007](adr/0007-rate-limiting.md)) so multi-worker deployments share streams and rate buckets. On verification, wiring `mutmut` 3.x into Linux CI alongside Hypothesis tests and running manual NVDA and VoiceOver passes per release remain open.

## Product capabilities

On the learner side, open features include comparing assessment history over time with accessible trend tables, generating practice interview prompts from detected skill gaps, and exporting saved resumes to PDF or DOCX. Longer-term items cover job-board matching after source terms-of-service review and localized interface strings for Hindi and regional languages (backend LLM prompts already accept non-English prose).

## Operations and packaging

Packaging and operations still lack a `Dockerfile` and Compose setup, a MySQL CI job exercising startup schema upgrades outside SQLite, and TLS certificate rollout examples in [deployment.md](deployment.md).
