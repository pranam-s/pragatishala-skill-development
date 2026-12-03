# Roadmap

Items are ordered by risk reduction and user value. Work moves into ADRs and [PRD.md](PRD.md) once implementation starts.

## Phase 3: platform enhancement

1. Security hardening. Password reset and email verification remain open and depend on choosing an email delivery transport. Moving tokens from `localStorage` to `HttpOnly` cookies with same-site CSRF protection will eliminate XSS token exposure, and immediate access-token revocation (short-TTL denylist or session versioning) remains optional beyond refresh-token rotation.

2. Database migrations. Introduce Alembic before the first destructive schema change or first production deployment ([ADR 0003](adr/0003-database-migrations.md)), porting existing `SCHEMA_UPGRADES` entries into a stamped baseline revision.

3. Realtime and rate-limit scaling. Place Redis pub/sub behind `EventBus` ([ADR 0004](adr/0004-realtime.md)) and move rate-limit counters to shared Redis storage ([ADR 0007](adr/0007-rate-limiting.md)) before running multiple backend workers.

4. Mutation testing in CI and manual assistive-tech checks. Wire `mutmut` 3.x into the Ubuntu CI workflow (it requires process forking unavailable on native Windows) to evaluate test-suite strength alongside Hypothesis property tests. Pair automated `@axe-core/playwright` E2E gates with periodic manual NVDA or VoiceOver keyboard passes per release.

## Phase 4: product depth

- Progress tracking: compare assessment history over time and add readiness trend summaries with accessible tabular equivalents.
- Interview prep: generate targeted practice questions from assessment skill gaps.
- Job-board integration: match postings against detected skills after a legal and terms-of-service review per source.
- Multi-language UI: add an i18n framework and Hindi or regional translations for interface strings (AI inputs already accept any language).
- Resume export: render saved structured resumes to downloadable PDF or DOCX documents.
- Admin and analytics console: aggregate, privacy-preserving platform usage metrics.

## Operations

- Container packaging: add a Dockerfile and Compose setup for single-command local bring-up.
- MySQL CI verification: add a MySQL service container job to `.github/workflows/ci.yml` so startup upgrades and queries are tested outside SQLite.
- Production TLS runbook: expand [deployment.md](deployment.md) with concrete TLS certificate and reverse-proxy rollout templates.
