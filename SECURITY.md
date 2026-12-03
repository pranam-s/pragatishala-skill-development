# Security policy

## Reporting a vulnerability

Report security issues through GitHub's private advisory form at
<https://github.com/pranam-s/pragatishala-skill-development/security/advisories/new>.
Never open a public issue or pull request for an unpatched flaw.

Include the affected file or endpoint, exact reproduction steps, and any
relevant environment variables or proxy settings. Keep live API keys, real user
credentials, and production JWT signing secrets out of your report.

## Supported versions

Security fixes land on `main`. Older commits do not receive backports.

## Scope notes

PragatiShala reads `PRAGATISHALA_JWT_SECRET_KEY` and optional LLM keys
(`PRAGATISHALA_OPENAI_API_KEY`, `PRAGATISHALA_ANTHROPIC_API_KEY`) from
environment variables at runtime. Reports that depend on knowing a server secret
or enabling `PRAGATISHALA_DEBUG=true` in production fall outside our threat model
unless the application leaks those values on its own.
