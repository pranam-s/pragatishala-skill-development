# Roadmap

Upcoming work ordered by operational risk and learner value. Architectural shifts move into [PRD.md](PRD.md) and [adr/](adr/) as they are built.

## Platform hardening

CI now exercises live MySQL 8.4 with Alembic (`0001_initial_schema.py`) and runs `mutmut` 3.x over `app/security.py` and `app/ratelimit.py`, while a CI job exercising a live Redis container alongside `RedisEventBus` ([ADR 0004](adr/0004-realtime.md)) and `RedisSlidingWindowLimiter` ([ADR 0007](adr/0007-rate-limiting.md)) remains open. On auth hardening, OAuth social login and per-account lockout policies remain open beyond the current per-IP rate limiting. On verification, expanding mutation testing across service modules and running manual NVDA and VoiceOver passes per release remain open.

## Product capabilities

On the learner side, open features include comparing assessment history over time with accessible trend tables, generating practice interview prompts from detected skill gaps, and exporting saved resumes to PDF or DOCX. Longer-term items cover job-board matching after source terms-of-service review and localized interface strings for Hindi and regional languages (backend LLM prompts already accept non-English prose).

## Operations and packaging

Container builds and Compose orchestration (`backend/Dockerfile`, `frontend/Dockerfile`, `docker-compose.yml`) are now in place; TLS certificate rollout and reverse-proxy automation examples in [deployment.md](deployment.md) remain open.
