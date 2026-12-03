# ADR 0002: authentication (rotating JWT pairs, Argon2id, logout revocation)

Status: accepted (updated for refresh-token rotation and revocation)

## Context

The React SPA and FastAPI backend are separate applications. We need strong password storage, reliable session continuity without server-side session state on every read, explicit screen-reader error handling, and the ability to revoke compromised or logged-out refresh sessions.

## Decision

Authentication uses the OAuth2 password flow (`POST /api/v1/auth/login`) issuing an HS256 access token (30-minute default TTL) and a refresh token (7-day default TTL). `jwt_algorithm` is restricted to `HS256`, `HS384`, or `HS512`. Every token carries and validates `sub` (ASCII digits user id), `type` (`access` or `refresh`), `exp`, `iat`, `jti`, `iss`, and `aud` claims. The signing secret policy is enforced at startup ([ADR 0006](0006-jwt-secret-policy.md)).

Passwords are hashed with Argon2id via `argon2-cffi` and offloaded via `asyncio.to_thread` so hashing never blocks the async event loop. Unknown-email login requests run a precomputed dummy hash verification to avoid timing-based account enumeration.

Refresh tokens are persisted in the `refresh_tokens` table by `jti` and rotated single-use via conditional SQL `UPDATE` on `POST /api/v1/auth/refresh`. Presenting an already-revoked refresh token triggers reuse detection that revokes every active refresh token for that user. `POST /api/v1/auth/logout` revokes the supplied refresh token or all active tokens for the authenticated caller. `SecurityHeadersMiddleware` sets `Cache-Control: no-store` on all `/api/v1/auth/*` responses.

The SPA stores both tokens in `localStorage`, attaches the bearer access token to requests, and retries once through `/auth/refresh` on 401 without clearing tokens on transient network errors.

## Consequences

Read endpoints remain horizontally scalable because access tokens validate statelessly. Refresh sessions can be revoked on logout or token theft reuse, while already-issued access tokens stay valid until their 30-minute expiry.

Storing tokens in `localStorage` accepts XSS exposure for the MVP, mitigated by strict TypeScript, zero third-party scripts, and no `dangerouslySetInnerHTML`. Moving tokens to `HttpOnly` cookies with same-site CSRF protection remains tracked for Phase 3 hardening.
