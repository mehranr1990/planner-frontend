# P16 lane rules (coordinator-owned; lanes must not edit this file)

Worktree `D:\New folder\planner-p16`, branch `p16-individual-projects-files-backup`, base `3fd0d3b`. Read first: `src/local/CONTRACTS.md`, the P14/P15 baseline
`D:\New folder\PLANEXA_CLIENT_AUDIT\PARALLEL_COORDINATION\P14_P15_BASELINE.md`, `repos/tasks/INTERFACE.md`, `repos/tasks/RECURRENCE_CONTRACT.md`, `repos/shared/*`.
Style: double quotes, 2 spaces, short "why" comments, match neighbouring lane code (`repos/capture`, `repos/habits`).

## Hard rules
- Edit ONLY files you own (listed in your brief). New files inside your owned directory are fine. Anything else: ask in your final report.
- NEVER run `next build/dev/start`, `npm install/ci`, Playwright, a full `vitest` run, or start a server/browser. Run only `npx vitest run <your files>`
  and `npx tsc --noEmit -p tsconfig.json` (at most 3 times; ignore errors in files you do not own, report them).
- No git commit/stash/reset/checkout/clean. Do not touch `D:\New folder\planner` (main checkout), the Backend, `compose.yaml`, or `p11c-focused.live.test.ts`.
- Never fabricate success: a method you cannot implement truthfully refuses with `LocalUnavailableError(feature)`; never return mock data, `[]`, or a successful no-op for a gap.
- Every logical write = ONE `writeAtomic` (rows + outbox ops). No direct `db.table().put` outside writeAtomic for user data. One outbox op per changed entity;
  `update`/`delete` carry `baseRev` read in the same transaction; deletes write a `tombstones` row (see `repos/shared/task-rows.ts`, lane examples).
- Use `LocalRepoContext` (`ctx.newId/clock/now/today`), never `Date.now()`/`crypto.randomUUID()` directly in repos.
- Tasks table: ONLY via `putTaskCreate`/`putTaskUpdate` from `repos/shared/task-rows.ts` inside your transaction + `TaskCouplingPart`.
- Every Project-scoped write calls `assertProjectWritable(db, projectId)` (`repos/projects/shared.ts`) inside its transaction.
- Local mode = single person `LOCAL_USER_ID`. Collaboration features (invites, other members, grants, guest, ownership transfer, reassign) are NOT local:
  those methods refuse with `LocalUnavailableError`. Do not invent them and do not return empty lists for them.
- Private text (descriptions, comments) may sit in rows, but outbox payloads follow the lane convention: server-shaped DTO ids/revs for structure, never free text for private classes.
- Tests: vitest + fake-indexeddb, exact row and outbox assertions, rollback on injected failure, two-connection race where concurrency matters.
- Migrations: v11 core+tasks, v12 extras, v13 files, v14 backup are registered by the coordinator and compose your `stores-*.ts` / `stores.ts` constants.
  You may edit the index strings of YOUR constant freely (P16 is unshipped). v1-v10 are FROZEN. Do not use v15.
- Reuse online UI types/domain (`src/data/project-domain.ts`, `project-work-domain.ts`, `personal-services.ts`) and port the semantic rules from the mock
  adapters (`src/data/mock/mock-projects*.ts`, `mock-project-work.ts`) and the API adapters (`src/data/api/api-project-*.ts`) — they are the behaviour reference.
- Final report (your last message): files created/changed, tables + index strings, outbox entity types/payload shapes, interfaces other lanes/coordinator
  must call, tests added + results, what is refused/unimplemented and why, requests to the coordinator. Be factual; list failures.

## Slot map (Repositories keys) and owners
A (core):    projects, projectCreate, settings, workflows, workflowDrafts, fields, members(self only), + individual predicate, held/read-only flip, archive/restore/delete (+7-day recovery)
B (tasks):   projectTasks, taskDetails, comments, dependencies, imports (CSV validate/preview/commit), Personal projection coupling, schedule
C (extras):  milestones (phases+milestones), risks, projectGoals, activity, reports/statistics, workload, capacity, assignments, projectWork, calendar
D (files):   taskFiles (Personal/Task attachments), files (individual Project library), voice capture storage; `src/local/files/**`
E (backup):  `src/local/backup/**` library (no UI)
F (device):  `src/local/device/**` UI + messages (storage notice, storage/persistence, backup/restore UI hookup, remove-device-data, account suggestion, status separation)
Still refused (online only / not local): invitations, grants, memberInvites, reassign, figures, guestAccess, all Team*/Company/Social.
The coordinator composes lane factories in `repos/projects/index.ts` and `repos/create.ts` and registers routes/providers.
