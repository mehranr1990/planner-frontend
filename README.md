# Planexa Client (Mehran Planner frontend)

Web client (installable PWA-ready) for the Planexa planner: Personal, Project, Team, Company and
Social workspaces plus Shared messaging, meetings and announcements. Persian (RTL, default) and
English, Jalali/Gregorian calendars, Toman/Rial, light and dark themes.

**Project state, coverage, open issues and cross-repository instructions:**
[`../planner-backend/PLANEXA_MASTER_STATE.md`](../planner-backend/PLANEXA_MASTER_STATE.md) (single
authoritative document for all three repositories). Agent rules: [AGENTS.md](./AGENTS.md); design,
locale and integration rules: [CLAUDE.md](./CLAUDE.md).

## Architecture summary

- Next.js 16 App Router, React 19, TypeScript, Tailwind CSS 4, Radix primitives, TanStack Query,
  next-intl (`src/messages`, `src/i18n/request.ts`), date-fns-jalali.
- Data seam: `src/data/repositories.ts` (interfaces) → adapters (`src/data/mock/*` for Mock mode,
  `src/data/api/*` for Live mode) → `src/data/provider.tsx` (single swap point) → React Query hooks.
  UI never fetches directly; Live mode never falls back to mock data.
- Transport `src/api/client.ts`: cookie session (`credentials: "include"`), no-store, ETag/If-Match,
  Idempotency-Key; types generated from the vendored contract `frontend-handoff/openapi.json` into
  `src/api/generated/openapi.d.ts`.
- Routes in `src/app/(app)/` (`/personal`, `/projects`, `/teams`, `/companies`, `/social`,
  `/messages`) and auth routes; feature UI in `src/features/`; design system in
  `src/design-system/` and `src/components/`; visual source of truth in `design/`.

## Setup

Node 24 and npm.

```bash
npm ci
npm run dev        # http://localhost:3000 (Mock mode by default)
```

Live mode against a local Backend: copy `.env.example` to `.env.local`, set
`NEXT_PUBLIC_API_MODE=live` and `NEXT_PUBLIC_API_ORIGIN=http://localhost:3000` (empty = same origin
behind the proxy), run the Client on another port (`npm run dev -- -p 3001`) and add that exact
origin to the Backend's `CORS_ORIGINS`.

## Environment variables (names only)

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_API_MODE` | `live` or `mock` (default mock) |
| `NEXT_PUBLIC_API_ORIGIN` | API origin; empty = same origin |
| `NEXT_PUBLIC_ERASURE_POLICY_VERSION` | Owner-approved erasure policy version shown in account deletion |
| `API_LIVE_ORIGIN`, `API_LIVE_TRUSTED_ORIGIN`, `API_LIVE_EMAIL`, `API_LIVE_PASSWORD`, `API_LIVE_EMAIL_2`, `API_LIVE_PASSWORD_2`, `API_LIVE_MAIL_DIR`, `API_LIVE_COMPANY_ACCOUNTS`, `LIVE_REPORT`, `LIVE_ONLY`, `LIVE_PER_MINUTE`, `LIVE_DEBUG` | Opt-in live tests only (process environment or git-ignored `.env.live.local`); never committed |

## Commands

| Purpose | Command |
|---|---|
| Development server | `npm run dev` |
| Production build / start | `npm run build` / `npm run start` |
| Typecheck (route types + `tsc`) | `npm run typecheck` |
| Lint | `npm run lint` |
| Unit and component tests (Vitest, `src/**/*.test.ts(x)`) | `npm test` |
| Contract types / drift check | `npm run api:types` / `npm run api:types:check` |
| Playwright (not part of acceptance) | `npm run test:e2e` (`PLAYWRIGHT_CHANNEL=chrome` if the browser download is blocked) |
| Production dependency audit | `npm run audit:prod` |
| Opt-in live tests (authorized runs only) | `npx vitest run <file>.live.test.ts` with the `API_LIVE_*` variables set; skipped otherwise |

## Deployment

Built as the `web` service of the Backend's Docker Compose stack (`Dockerfile` in this repository,
build context `FRONTEND_CONTEXT`, default `../planner`, with `NEXT_PUBLIC_API_MODE=live` and an empty
API origin). Procedure: `../planner-backend/docs/deployment/docker-deployment.md`; status and
post-deployment checks: master state §35.

## Reference index

| Topic | Location |
|---|---|
| Design rules and locked UI decisions | `CLAUDE.md`, `design/`, master state appendix |
| Cross-workspace coverage and decisions | `docs/integration/API_COVERAGE_MATRIX.md`, `docs/integration/DECISIONS_AND_BLOCKERS.md` |
| Workspace audits and UX audits | `docs/*-workspace-audit.md`, `docs/*-ux-audit.md`, `docs/global-ux-final-audit.md` |
| Personal operation matrices and evidence | `docs/personal-c01-c12-operation-matrix.md`, `docs/personal-final-live-operation-matrix.md`, `docs/personal-*-evidence/` |
| QA fixtures (retained production fixtures) | `docs/personal-qa-fixtures.md` |
