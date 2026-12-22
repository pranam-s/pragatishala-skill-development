# PragatiShala product requirements

Product scope, target learners, functional requirements, and engineering constraints for PragatiShala. Planned additions are tracked in [roadmap.md](roadmap.md).

## Problem

Indian students and early-career switchers often struggle to answer two practical career questions:

1. How do my current skills line up against the requirements of a target role?
2. What concrete topics should I learn next, in what order, and how should I present what I have built?

Course catalogs list content without diagnosing individual gaps, human career advising scales poorly, and job boards leave learners without a structured plan.

## Product principles

PragatiShala follows four baseline commitments. Every flow stays keyboard-operable, properly labelled, and readable through assistive technology with zero WCAG 2.1 AA violations. Every AI path pairs an optional LLM integration with a deterministic offline fallback so missing API keys or upstream outages never stall a learner. Saved outputs persist `engine_used` (and `model_used` on market insights) so provenance stays explicit. And learners describe their background in plain language instead of tagging skills one by one.

## Personas

Asha is a 21-year-old final-year undergraduate who knows Python and SQL from coursework and wants to gauge readiness for Data Analyst or Backend Developer internships while choosing worthwhile next projects. Rahul is a 27-year-old support engineer using Linux and shell scripting on the job who wants an ordered path into DevOps engineering.

## Functional requirements

### Core workflows

| Area | Requirement |
| --- | --- |
| Registration | Create account with email, 8+ char password, optional name, target role, and experience level |
| Authentication | OAuth2 password login issuing JWT access (30m TTL) and rotating single-use refresh tokens (7d TTL) via `HttpOnly` cookies with double-submit CSRF (plus Bearer support), `/auth/logout` revocation, email verification, and password reset |
| Profile | Read and update user profile name, target role, and experience level |
| Skill assessment | Analyse a 20–8,000 char narrative against a role profile, emitting skill levels, evidence counts, strengths, gaps, recommended roles, and a 0–100 readiness score |
| Learning paths | Derive an ordered sequence of up to 8 study modules with hours, milestones, and resources from a saved assessment |
| Resume builder | Generate structured resume drafts from role and background notes, and persist inline partial updates |
| Market insights | Serve role demand, illustrative INR salary bands, growth outlook, trending skills, employers, and certifications behind a 24h cache and hourly per-user refresh cap |
| Realtime events | Stream per-user `assessment.completed`, `learning_path.completed`, and `resume.completed` notifications over SSE |
| Access isolation | Enforce user ownership on assessments, learning paths, resumes, and event streams |

### AI integration

PragatiShala supports OpenAI-compatible endpoints and the Anthropic Messages API behind a strict Pydantic JSON schema contract. User narratives stay wrapped in `<user_data>` tags, and any timeout, HTTP error, or invalid schema drops cleanly to the deterministic rule engine.

## Non-functional bar

| Area | Requirement |
| --- | --- |
| Accessibility | Zero `@axe-core/playwright` WCAG 2.1 AA violations, semantic landmarks, live status updates, keyboard focus management |
| Backend reliability | `>= 90%` line and branch coverage on `backend/app`, strict `mypy`, `ruff`, `deptry`, and `vulture` |
| Frontend hygiene | Strict TypeScript, Biome (`--error-on-warnings`), `knip`, Vitest component coverage, and production build checks |
| Security & privacy | Argon2id password hashing, HS-family JWT issuer/audience/entropy validation, CORS allowlists, security headers, sliding-window rate limiting, and no third-party analytics |

## Out of scope

Payments, subscriptions, an administrative console, OAuth social login, and native mobile applications remain out of scope.
