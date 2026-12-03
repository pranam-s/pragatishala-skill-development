# ADR 0005: AI integration (provider-agnostic clients with offline fallback)

Status: accepted

## Context

PragatiShala's core loop (skill assessment, gap analysis, and learning path generation) must run reliably on machines without internet access or paid API keys, while producing richer output when an LLM provider is configured. Model APIs and pricing also shift frequently.

## Decision

All AI features call a single internal interface, `LLMProvider.complete_json(system, user, schema)`. Two HTTP clients implement it: `OpenAICompatibleProvider` (supporting OpenAI, Azure gateways, Gemini OpenAI-compatible endpoints, Groq, OpenRouter, Ollama, and vLLM via `base_url`) and `AnthropicProvider` (Messages API). Responses tolerate markdown code fences and are strictly validated against Pydantic schemas, raising `AIError` on any invalid payload or transport failure.

`SkillEngine` computes the deterministic rule-based result first using `app/ai/skills_data.py`. If a provider is configured (`PRAGATISHALA_AI_PROVIDER`), it requests LLM refinement and falls back to the deterministic result on any `AIError` with a logged warning. Every persisted item records `engine_used` (and `model_used` on market reports).

## Consequences

Model outages, malformed responses, or missing API keys never break user flows. Tests verify both HTTP clients offline with mocked transports and exercise `SkillEngine` with stub providers, avoiding live API calls in CI. Swapping LLM vendors requires changing environment variables (`base_url` and model name) rather than application code.
