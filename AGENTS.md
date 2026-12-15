<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Repository rules (owner-approved, 2026-12-15)

- Purpose: the Planexa Client (Personal, Project, Team, Company, Social and Shared workspaces).
  Project state, coverage and open issues: `../planner-backend/PLANEXA_MASTER_STATE.md` (single
  authoritative document; update its Client sections after each batch; do not create standalone
  handoff, progress or status files). Design and locale rules: `CLAUDE.md` and `design/`.
- Contract: `frontend-handoff/openapi.json` → `npm run api:types` (drift: `npm run api:types:check`).
  Never handwrite guessed DTOs or routes; never invent endpoints or change Backend contracts.
- Live mode never falls back to mock data. Unsupported behaviour is shown as unavailable, never
  fabricated.
- Gates: affected tests while iterating; `npm run typecheck`, `npm run lint`, `npm test`,
  `npm run build` once at the end of a batch. Never weaken assertions or delete reusable tests.
- Live tests (`src/data/api/*.live.test.ts`, `tooling/personal-live/`) run only when explicitly
  authorized and configured through environment variables; they must never run automatically.
  Credentials never enter tracked files, logs or chat.
- No commit, push, deployment or production mutation without explicit owner approval. No subagents
  or automated E2E unless the owner authorizes them.
