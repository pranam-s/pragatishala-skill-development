# PragatiShala frontend

React 19, TypeScript 7.0.2, Vite 8, React Router 7 (`react-router`), and Chakra UI v3 single-page app for PragatiShala.

## Development

Requires Node.js 26 LTS (`engines.node >= 26` in `package.json`). Start the FastAPI backend first as described in the repository root README, then start the Vite dev server:

```bash
npm ci
npm run dev     # http://127.0.0.1:5173 (proxies /api/v1 to the FastAPI backend)
```

Override the API base URL with `VITE_API_BASE_URL` (see `.env.example`) when targeting a separate origin in production builds.

## Quality gates

```bash
npm run lint           # Biome check (lint, format, and a11y rules, warnings as errors)
npm run typecheck      # tsc -b --noEmit
npm run knip           # Unused files, exports, and dependencies
npm run build          # tsc -b && vite build
npm run test           # Vitest + Testing Library (jsdom)
npm run test:coverage  # Vitest with v8 coverage report
npm run test:e2e       # Playwright E2E + @axe-core/playwright WCAG 2.1 AA checks
```

## Accessibility contract

Every page must stay keyboard-operable and screen-reader friendly. Inputs use Chakra `Field` label associations, error banners use `role="alert"`, long-running updates use `aria-live="polite"`, navigation links expose `aria-current="page"`, actions use real buttons and links with visible focus rings, and pages must pass zero axe-core WCAG 2.1 AA violations. See [docs/STYLE_GUIDE.md](../docs/STYLE_GUIDE.md) for component rules.
