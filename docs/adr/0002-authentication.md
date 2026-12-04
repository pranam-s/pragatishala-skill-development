# ADR 0002: authentication (HttpOnly cookies, double-submit CSRF, Argon2id, recovery)

Status: accepted (updated for HttpOnly cookies, CSRF, email verification, and password reset)

## Context

The React SPA and FastAPI backend need strong password storage, reliable session continuity without exposing tokens to JavaScript via `localStorage`, CSRF protection on cookie-authenticated mutations, explicit screen-reader error handling, single-use refresh rotation/revocation, and self-service email verification and password recovery.

## Decision

Authentication uses the OAuth2 password flow (`POST /api/v1/auth/login`) issuing an HS256 access token (30-minute default TTL) and a refresh token (7-day default TTL). `jwt_algorithm` is restricted to `HS256`, `HS384`, or `HS512`. Every token carries and validates `sub` (ASCII digits user id), `type` (`access` or `refresh`), `exp`, `iat`, `jti`, `iss`, and `aud` claims. The signing secret policy is enforced at startup ([ADR 0006](0006-jwt-secret-policy.md)).

On login and refresh, the backend sets `HttpOnly` cookies (`pragatishala_access` scoped to `/`, `pragatishala_refresh` scoped to `/api/v1/auth`) alongside a non-`HttpOnly` double-submit CSRF cookie (`pragatishala_csrf`). The SPA sends `credentials: "include"` and mirrors `pragatishala_csrf` into `X-CSRF-Token` on mutating requests without storing tokens in `localStorage`. Explicit `Authorization: Bearer <token>` headers remain supported for headless API clients without CSRF cookies. `POST /api/v1/auth/logout` and `POST /api/v1/auth/reset-password` clear all auth cookies.

Passwords are hashed with Argon2id via `argon2-cffi` and offloaded via `asyncio.to_thread` so hashing never blocks the async event loop. Unknown-email login requests run a precomputed dummy hash verification to avoid timing-based account enumeration.

Refresh tokens are persisted in the `refresh_tokens` table by `jti` and rotated single-use via conditional SQL `UPDATE` on `POST /api/v1/auth/refresh`. Presenting an already-revoked refresh token triggers reuse detection that revokes every active refresh token for that user. `SecurityHeadersMiddleware` sets `Cache-Control: no-store` on all `/api/v1/auth/*` responses.

Email verification (`/auth/verify-email/request`, `/auth/verify-email`) and password resets (`/auth/forgot-password`, `/auth/reset-password`) issue random single-use tokens stored strictly as SHA-256 hex digests in `account_action_tokens`, return uniform `202` responses to prevent account enumeration, and deliver links via the `EmailSender` abstraction (`console`, `noop`, or `smtp`). Completing a password reset revokes all active refresh tokens for that user.

## Consequences

Browser sessions are protected against XSS token exfiltration (tokens stay in `HttpOnly` cookies) and CSRF attacks (double-submit `X-CSRF-Token` validated in constant time on cookie-authenticated mutations). Read endpoints remain horizontally scalable because access tokens validate statelessly, while programmatic Bearer callers (`scripts/e2e_smoke.sh`) continue working seamlessly.
