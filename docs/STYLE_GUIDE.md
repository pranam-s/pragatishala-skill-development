# Style guide

These rules apply across the repository. CI enforces the automated checks, and code reviews enforce module boundaries and clarity.

## Backend (Python 3.13, FastAPI)

### Formatting and linting

Ruff is the sole formatter and linter, configured for a 100-character line length in `backend/pyproject.toml`. Enabled rule groups are `E`, `W`, `F`, `I`, `B`, `UP`, `SIM`, `RUF`, `ASYNC`, `S`, `C4`, `PIE`, `RET`, and `PTH`. `S101` (`assert`) is allowed globally, while `S105`, `S106`, and `S107` are relaxed only under `tests/`.

`mypy --strict` must pass on `app/` with the Pydantic plugin. Avoid adding `# type: ignore` comments without an inline reason. `deptry .` and `vulture app --min-confidence 80` must also exit clean.

### Code organization

Routers handle HTTP concerns only (parsing, status codes, error mapping) and delegate rules to `services.py`. Inject dependencies via `Annotated` aliases in `app/deps.py` (`SessionDep`, `CurrentUser`, `CurrentUserStateless`, `EngineDep`, `BusDep`, `EmailSenderDep`, `RefreshLimiterDep`) instead of inline `Depends(...)` chains.

Read all environment settings through `app.config.Settings` using the `PRAGATISHALA_` prefix, and document every user-facing variable in `backend/.env.example`. Keep secrets out of code, defaults, and tests. Write concise docstrings for public modules, classes, and functions, and keep `async def` handlers free of blocking calls (offload CPU work like Argon2id via `asyncio.to_thread`).

### Tests (pytest)

Every test gets an isolated temporary SQLite database and cleared settings cache from `tests/conftest.py`. API tests run through `httpx.ASGITransport`, while SSE streams drive the endpoint iterator directly because ASGI transport buffers infinite streams.

Coverage requires `--cov-branch --cov-fail-under=90` on `app` with `concurrency = ["greenlet"]`. Name tests `test_<subject>_<outcome>` and keep `filterwarnings = ["error"]` warning-free.

## Frontend (React 19, TypeScript 7.0.2, Chakra UI v3)

### Tooling

Biome 2.6.10 handles formatting, linting, import sorting, and the full `a11y` rule preset via `npm run lint` (`biome check --error-on-warnings .`) using LF line endings and 2-space indentation. Type checking uses `tsc -b --noEmit` on TypeScript 7.0.2, and `npm run knip` catches unused files, exports, and dependencies.

Unit and component tests run in Vitest with Testing Library (`jsdom`). Query elements by role and label rather than test IDs so tests verify accessible semantics. End-to-end tests run in Playwright with `@axe-core/playwright` (`npm run test:e2e`).

### Components

Write typed function components, default-exporting page components from `src/components/<Name>.tsx` with co-located `<Name>.test.tsx` files.

Use Chakra UI v3 primitives exclusively: `Field.Root` (with `invalid={...}` on failed controls) and `Field.Label` for form controls, `NativeSelect.Root` for selects, `gap` instead of `spacing`, `colorPalette` instead of `colorScheme`, and `<Link asChild>` wrapping `react-router` `<Link>` elements. Centralize HTTP calls in `src/api/client.ts` and keep loading and error state inside page components.

### Accessibility

Every input requires a programmatic label, with helper text inside `Field.HelperText`. Render errors in `role="alert"` regions, keep `role="status"` and `aria-live="polite"` status regions mounted persistently, expose active links with `aria-current="page"`, use real `<button>` elements for actions, and keep all flows keyboard-operable with zero axe-core WCAG 2.1 AA violations. Set appropriate `autocomplete` tokens on credential fields (`email`, `current-password`, `new-password`, `name`).

### Error handling

Display the backend `detail` error message in the page alert box without clearing form inputs on failure. In `src/api/client.ts`, retry once through `/auth/refresh` on HTTP 401 and leave stored tokens intact when refresh fails due to a transient network error.

## Commits

Use conventional commits (`feat`, `fix`, `chore`, `docs`, `test`, `refactor`, `ci`) with imperative summaries under 72 characters.
