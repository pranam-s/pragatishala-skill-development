# PragatiShala product requirements document

Phase 1 and Phase 2 are implemented, and Phase 3 is partially implemented (see [roadmap.md](roadmap.md)).

## Problem

Many Indian learners struggle to answer two practical career questions with confidence:

1. "Where do my current skills actually stand for the job I want?"
2. "What should I learn next, in what order, and how do I show proof of work?"

Generic course catalogs do not diagnose gaps, human career counselling does not scale, and job boards do not structure a learning plan.

## Product principles

1. Accessibility comes first. Every flow must be keyboard-operable, labelled, and announced cleanly by screen readers, passing automated WCAG 2.1 AA checks.
2. Core workflows work offline and improve online. Every AI feature has a deterministic rule-based fallback so the platform never blocks users when external API keys are absent or down.
3. Responses stay explicit about their origin. Stored outputs record `engine_used` so users see whether results came from a configured LLM or the offline rule engine.
4. Plain language goes in and structured plans come out. Users describe their background in their own words and receive actionable skill scores, modules, and resume drafts.

## Personas

- Asha, 21, final-year student (fresher). Knows Python and SQL from college and wants to know if she is ready for a Data Analyst or Backend Developer internship and what to build next.
- Rahul, 27, support engineer (career switcher). Uses Linux and scripting at work and wants a clear roadmap into a DevOps Engineer role.

## Features

### Phase 1: core platform (implemented)

| Feature | Requirement | Status |
| --- | --- | --- |
| Registration | Email and password (8+ chars), optional name, target role, and experience level | Done |
| Login and session | OAuth2 password login, JWT access (30 min) and rotating refresh (7 days), `/auth/logout` | Done |
| Profile | View and update full name, target role, and experience level | Done |
| Skill assessment | 20 to 8,000 char narrative producing skills, levels, strengths, gaps, and readiness 0 to 100 | Done |
| Learning path | Ordered roadmap (up to 8 modules) from latest or explicit assessment with milestones and hours | Done |
| Resume builder | Structured draft from role, skills, experience, education, and project notes, plus inline edits | Done |
| Ownership | Users can read and modify only their own assessments, learning paths, and resumes | Done |

### Phase 2: AI integration (implemented)

| Feature | Requirement | Status |
| --- | --- | --- |
| AI provider | OpenAI-compatible and Anthropic clients, env-only keys, strict JSON schema validation | Done |
| Offline fallback | Deterministic engine per feature with automatic fallback on provider error | Done |
| Market analysis | Per-role-family insights with 24-hour cache (`engine_used` and `model_used` recorded) | Done |
| Realtime updates | Per-user SSE stream announcing completed assessments, paths, and resumes | Done |

### Phase 3: platform enhancement (partial)

- Security hardening (partial): Argon2id hashing, single-use refresh token rotation and reuse detection, `/auth/logout` revocation, issuer/audience/algorithm JWT checks, security response headers, CORS allow-listing, env-only secrets, and rate limiting are done. Password reset, email verification, and HttpOnly cookie storage remain on the roadmap.
- Browser E2E and accessibility gating: Playwright end-to-end journey and `@axe-core/playwright` level AA checks run in CI.
- Progress analytics, interview prep, and external job-board or LinkedIn integrations remain unstarted.

## Non-functional requirements

| Area | Requirement | Status |
| --- | --- | --- |
| Accessibility | Keyboard-operable flows, semantic landmarks, live regions, zero axe-core WCAG 2.1 AA errors | Done |
| Test coverage | At least 90% line and branch coverage on backend `app` (enforced, currently 98.84%) | Done |
| Type safety | `mypy --strict` on backend and TypeScript 7.0.2 `tsc -b` on frontend | Done |
| Code hygiene | Ruff, deptry, and vulture on backend, Biome 2.6.10 and knip on frontend | Done |
| Secrets | Environment only, `.env` git-ignored, all variables documented in `backend/.env.example` | Done |
| Privacy | No third-party analytics, and narratives stay scoped to the signed-in user | Done |

## Out of scope

Payments, subscriptions, an admin console, email verification, and native mobile applications remain out of scope for the current release.
