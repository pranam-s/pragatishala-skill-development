# Security policy

## Reporting a vulnerability

Report security issues privately at <https://github.com/pranam-s/pragatishala-skill-development/security/advisories/new>. Never open a public issue or pull request for an unpatched flaw.

Include the affected file or endpoint, exact reproduction steps, and relevant environment variables or proxy settings. Omit live API keys, user credentials, and signing secrets.

## Supported versions

Security fixes land on `main` only.

## Scope notes

PragatiShala reads `PRAGATISHALA_JWT_SECRET_KEY` and optional LLM keys (`PRAGATISHALA_OPENAI_API_KEY`, `PRAGATISHALA_ANTHROPIC_API_KEY`) from environment variables at runtime. Reports relying on prior knowledge of a server secret or enabling `PRAGATISHALA_DEBUG=true` in production fall outside our threat model unless the application leaks those values itself.
