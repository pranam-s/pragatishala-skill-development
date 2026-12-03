# ADR 0006: JWT signing secret policy (placeholders and entropy checks)

Status: accepted

## Context

[ADR 0002](0002-authentication.md) originally checked only one constraint on `PRAGATISHALA_JWT_SECRET_KEY`: a 32-byte minimum length (RFC 7518 section 3.2 for HS256). Length alone is insufficient because `backend/.env.example` shipped a 33+ byte placeholder string. Copying `.env.example` to `.env` booted a server whose signing key was publicly readable in git, letting anyone forge valid JWTs for any user ID.

## Decision

At settings construction time, `Settings` validates `jwt_secret_key` through three checks in order:

1. Placeholder denylist: checks whether any known placeholder string appears as a casefolded substring of the trimmed secret (`any(placeholder in stripped for placeholder in _KNOWN_PLACEHOLDER_SECRETS)`). `backend/.env.example` deliberately uses a denylisted placeholder so an unedited copy fails startup with the exact `secrets.token_urlsafe(48)` generation command.
2. Minimum length: rejects secrets shorter than 32 UTF-8 bytes.
3. Entropy floor: requires at least 12 distinct characters and at least 3.0 bits of Shannon entropy per character, blocking degenerate keys like repeated character runs while accepting random base64 or hex output.

## Consequences

Booting directly from an unedited `.env.example` fails immediately at startup rather than silently signing tokens with a public placeholder. Substring matching also rejects decorated variants of known defaults.

Because Shannon entropy checks character histogram flatness rather than cryptographic randomness, long dictionary phrases or keyboard walks can still pass validation. Always generate production and development secrets with `secrets.token_urlsafe(48)`.
