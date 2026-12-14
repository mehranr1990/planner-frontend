# Project Workspace — current-state audit and stabilization plan

Date: 2026-12-14. Direction applied: **stabilization first** (owner).

## Final status — Project stabilization OPERATIONALLY CLOSED (owner, 2026-12-14)

- **Done (Client, owner-approved):** FL-P01 (non-managers' task screens, Members, accept / decline) and the workflow-draft permission gate (PD-02). Live-verified against the deployed Backend at planexa.ir with two accounts, running the Client source of this commit (§7a). The deployed web Client does **not** contain the fix until the owner deploys it.
- **Owner-deferred known limitation — PD-04:** every file content upload (Project and Personal) returns 503 on the deployed server. Not investigated further (no server access). Evidence and request ids in §7a. File functionality, malware scanning and security controls are unchanged.
- **Not claimed:** working file uploads; complete deployed acceptance (Timeline/Gantt drag-reschedule, file versions/downloads and the rate-limit risk PD-03 have no deployed evidence).
- **Deferred capabilities:** Category 3 in §7 (unchanged), plus PD-03.
- No Backend, infrastructure, migration or contract change. Team phase not started; no deployment.

## 0. Baseline

| | Client `D:\New folder\planner` | Backend `D:\New folder\planner-backend` |
|---|---|---|
| Branch / HEAD | `main` `afd7e1a` = `origin/main` (0/0) | `main` `abdab4f` = `origin/main` (0/0) |
| Unpublished | Untracked Personal evidence/tooling only (`docs/personal-*`, `tooling/personal-gap/*`, `tooling/personal-live/`) — preserved | `compose.yaml`: one added line (`INVITATION_ACCEPT_URL`), owner deployment config — preserved |
| Project source changes | FL-P01 + PD-02 Client corrections (this commit) | none |

- Projects = Backend **Phase 2** (P2-01…P2-07, accepted 2026-11-05) + **P2-GAP-CLOSURE** (ADR 0053, migrations 060–070, 36 ops) + PB-18 follow-up + five approved features (ADR 0070: manual status, member capacity; migrations 088–093).
- Contract: current approved Backend reference `defa7b0` (1,576 ops). Client Projects types: `src/api/generated/openapi-p6-projects.d.ts` (subset, includes `/me/work/*`). No regeneration needed for the work proposed below.
- Shared gate: Projects run only when Shared is activated (`SHARED_SECURITY_ACCEPTANCE_REFERENCE` + `SHARED_CONTROL_*`), or locally via `SHARED_LOCAL_DEVELOPMENT_TEST_MODE` (ADR 0057). The deployed value lives in the owner's server env, not in the repo → **deployed Project state is UNVERIFIED**.
- Backend tests: integration `project-{core,execution,tools,work,collaboration,display-migration}.spec.ts`; contract `project-*-routes.spec.ts` (5). Client: 45 Project test files; live file `api-projects-completion.live.test.ts` (3 cases).

### Evidence levels used below
- **SRC** = source + contract-fake unit tests. **LOCAL-LIVE** = `api-projects-completion.live.test.ts` against local Backend in Shared test mode, 2026-11-17/18, **single OWNER account**. **DEPLOYED** = none for Projects.

## 1. Current-state summary

Projects is **not** a new build. Backend implements the full Phase 2 scope; the Client has 18 Project routes, ~25 live adapters (`src/data/api/api-project-*.ts`) wired through `api-project-repositories.ts`, with refused-not-faked handling for every unsupported method. 51 end-to-end steps were LOCAL-LIVE verified as OWNER.

The material gap is **role coverage**: every live verification ran as OWNER. Static analysis shows MEMBER and VIEWER (default policy) cannot load the task-based screens at all (FL-P01, below). That is the one essential defect.

## 2. Requirement and implementation matrix (by capability area)

Sources: `planner-backend/docs/adr/0024–0031, 0053, 0070`, `docs/p2-*-contract.md`, `docs/BACKEND_REQUIREMENTS.md`; Client `docs/PROJECTS_FRONTEND_COMPLETION.md`, `docs/integration/DECISIONS_AND_BLOCKERS.md` (D7, D9, five features).

| # | Area | Backend | Client (route / adapter) | Status | Evidence | Action |
|---|---|---|---|---|---|---|
| R1 | Create (Blank/Kanban/Scrum, key, dates, Team owner) | `POST /projects`, catalog | New project sheet / `api-project-create-repository` | COMPLETE | LOCAL-LIVE | none |
| R2 | Settings general, key collision, dates | metadata PATCH | `/settings` | COMPLETE | LOCAL-LIVE | none |
| R3 | Archive / restore / deletion request (7-day) | lifecycle, deletion-request | settings lifecycle | COMPLETE (archive live; restore, delete SRC) | LOCAL-LIVE / SRC | none |
| R4 | Custody handover | spaces ownership-handovers | settings transfer | PARTIAL — owner "confirm transfer" has no op (successor completes with password) | SRC | defer |
| R5 | Members list / role / remove / leave | members, access/me | `/members` | **DEFECTIVE for MEMBER/VIEWER** (open-task counts read the manager-only assignment list); OWNER OK | LOCAL-LIVE (list, owner) | Batch 1 |
| R6 | Invitations send / pending / resend / revoke | spaces invitations | members invite | COMPLETE | LOCAL-LIVE | none |
| R7 | Recipient accept / decline (+note), bell feed | invitations, invitation-notifications | switcher / bell / `/invite` | COMPLETE (SRC) | SRC; needs 2nd account | Batch 2 check |
| R8 | Initial templates; custom template save | catalog, `/templates` | create sheet; settings “save as template” | COMPLETE (initial); save SRC | LOCAL-LIVE / SRC | none |
| R9 | Create project from a custom template | `/change-plans` (template preview/apply) | no create-flow UI | BACKEND ONLY | — | defer |
| R10 | Template rule (edit affects only later projects) | immutable `ProjectTemplateVersion`; plans copy into the project | n/a | COMPLETE (structural) | schema | preserve |
| R11 | Tasks list / board / flow / detail / create / edit / delete | views LIST, tasks | `/tasks`, `/board`, `/flow`, drawer | **DEFECTIVE for MEMBER/VIEWER** (FL-P01); OWNER COMPLETE | LOCAL-LIVE (owner) | Batch 1 |
| R12 | Subtasks, manual order | subtasks, order, position | task list/detail | COMPLETE (owner) | LOCAL-LIVE | via Batch 1 |
| R13 | Assignments: assign, accept/decline, revert, remind, my assignments | work.controller, `/me/work/*` | task detail, assignments | **DEFECTIVE for MEMBER** (listMine + accept/decline go through the 403 list) | LOCAL-LIVE (owner self-assign) | Batch 1 |
| R14 | Workflow versions, drafts, publish (tasks keep version) | project-tools | settings workflow | COMPLETE | LOCAL-LIVE | minor gate fix in Batch 1 |
| R15 | Manual project status (D9 → ADR 0070) | `manualStatus` | overview header, badges | COMPLETE (SRC) | SRC | Batch 2 check |
| R16 | Custom fields (create / version / deprecate) | custom-fields | settings fields | PARTIAL by contract (url/required refused); field-value writes not bound | SRC | defer |
| R17 | Phases / milestones / progress | components, structure/progress | `/milestones` | COMPLETE (owner); task rows hit FL-P01 for members | LOCAL-LIVE | via Batch 1 |
| R18 | Timeline / Gantt / calendar, dependencies, cascade reschedule | views, dependencies, reschedule-previews | `/timeline`, `/gantt`, `/calendar` | COMPLETE (SRC); “only this task”, critical path refused (no op) | SRC | Batch 2 check |
| R19 | Workload / analytics / KPIs | workload, analytics, dashboard | `/workload`, `/analytics`, overview | COMPLETE (owner); workload/analytics hit FL-P01 for members; overview OK | LOCAL-LIVE | via Batch 1 |
| R20 | Member capacity (ADR 0070) | capacity-templates | members/workload dialog | COMPLETE (SRC) | SRC | Batch 2 check |
| R21 | Estimates / work logs | estimate, work-logs | task detail | COMPLETE (SRC) | SRC | none |
| R22 | Risks / issues register (code, checklist, close, convert, comments) | register-items | `/risks` | COMPLETE; **create** has no approved form; probability hidden (PB-13) | LOCAL-LIVE | defer create / PB-13 |
| R23 | Files: library, config, metadata | file-library, files/config | `/files` | COMPLETE (metadata) | LOCAL-LIVE | none |
| R24 | Files: upload / versions / restore / download | private StoragePort + ClamAV (ADR 0068) | `/files` | UNVERIFIED (was POLICY-BLOCKED 2026-11-17; storage fixed later in Personal) | SRC | Batch 2 check |
| R25 | Task comments, activity | comments, activity | task detail, overview | COMPLETE | LOCAL-LIVE | none |
| R26 | CSV import | change-plans csv | settings import | COMPLETE (new open tasks only; undo refused) | SRC | none |
| R27 | Personal aggregation (My Day / Work / Calendar) | `/me/work/*`, aggregate | Personal screens | COMPLETE (Personal acceptance) | Personal evidence | preserve |
| R28 | Team-owned projects / Team references | team-projects | `/teams/[id]/projects` | COMPLETE (SRC + team live file) | SRC | none |
| R29 | Rate limits (ADR 0058) vs per-task read fan-out | 600 reads/actor/min | all task screens (~2 reads/task) | RISK — no 429 observed; ~280 tasks/screen-minute exhausts budget | LOCAL-LIVE measurement | monitor; defer |
| R30 | Documents, exports, scope history, report snapshots, work allocations, approvals UI, metadata history, health reasons, folder create/move, sprints | exist in Backend | no UI | BACKEND ONLY | — | defer |
| R31 | Guest grants (PB-16), probability bands (PB-13) | not implemented / numeric only | refused | OWNER DEFERRED | — | defer |

## 3. Backend API inventory (Projects)

Controllers in `apps/api/src/modules/projects/http/`: `projects`, `project-overview`, `project-lifecycle`, `project-execution`, `project-tools`, `project-collaboration`, `project-transfer`, `work` (+ `/me/work/*` projection). ≈200 ops in the Client subset (156 paths / 204 ops at 2026-11-17).

Reads that need more than base `task.read` (the only ones relevant to role defects):

| Operation | Required capability | MEMBER / VIEWER default | Client use |
|---|---|---|---|
| `GET /projects/{id}/tasks/{taskId}/assignments` | `assignment.assign` | **no / no** | `loadProjectTasks` (every task screen), `openTaskCounts` (Members) |
| `GET /projects/{id}/workflow-drafts` | `workflow.publish` | no / no | Settings (loaded on mount, not gated) |
| `GET /projects/{id}/member-assignments` | `work.manage` | no / no | not used |

Member-readable alternatives already in the contract and in the Projects types: `GET /me/work/assignments` (own PENDING, all projects), `GET /me/work/tasks?projectId=` (own ACCEPTED, with `assignment`), `GET …/assignments/{assignmentId}` (own only). Everything else on the task path (`views`, `association`, `components`, `members`, `workflows/*/versions`, register, workload, reports) needs base access only.

## 4. Client screen and interaction inventory

Routes under `src/app/(app)/projects/`: directory, `[id]` overview, `tasks`, `tasks/[taskId]` (+ drawer), `board`, `flow`, `timeline`, `gantt`, `calendar`, `milestones`, `risks`, `risks/[riskId]` (+ drawer), `workload`, `members`, `files`, `analytics`, `settings`, `channels`, `announcements` (Messaging, out of scope), `[module]` (placeholder for unknown segments only — every module has a real route). Features in `src/features/projects/*`; mock repositories kept for Mock Mode.

All screens have live adapters; refusals are explicit (`liveOnly` / `unsupported`), never mock fallbacks. Capability → UI mapping: `capabilitiesOf()` in `api-project-directory-repository.ts`.

## 5. Backend–Client integration gap matrix

| Gap | Kind | Where |
|---|---|---|
| G1 FL-P01: task screens, Members, accept/decline call a manager-only read | **Incorrect endpoint usage → DEFECTIVE** | `api-project-tasks-repository.ts:158-180`, `api-project-task-work-repository.ts:118-123,166-175`, `api-project-members-repository.ts:52-70` |
| G2 Settings loads workflow drafts without `workflow.publish` | Missing permission gate (minor) | `settings-screen.tsx:55`, `settings-workflow.tsx:41` |
| G3 Recipient-side flows, files content, timeline/gantt/calendar, manual status, capacity | Implemented, not live-verified | see R7, R15, R18, R20, R24 |
| G4 Read fan-out vs rate limit | Risk (no defect observed) | R29 |
| G5 Backend capabilities without UI | BACKEND ONLY, defer | R9, R30 |

No mock-only Project screens in live mode, no duplicate implementations found, no Backend change required for G1/G2.

## 6. Defect and dependency register

| ID | Defect | Severity | Status | Fix owner |
|---|---|---|---|---|
| FL-P01 | MEMBER/VIEWER: `loadProjectTasks` reads `GET …/tasks/{taskId}/assignments` (`assignment.assign`) for every task → 403 → Tasks, Board, Flow, task detail, Milestones rows, Workload, Analytics, my-assignments, accept/decline fail. Members page fails via `openTaskCounts`. Original handoff (`docs/personal-final-live-defects.md`) named listMine only; the scope is wider. | **High** | **FIXED** (Client), live-verified on deployment | Client only; Backend permissions unchanged |
| PD-02 | Settings requests workflow drafts for users without `workflow.publish` | Low | **FIXED** (adapter gate) | Client |
| PD-04 | Every file content upload returns 503 on the deployed server (scanner/storage runtime) | High (files unusable) | **OWNER DEFERRED** — evidence in §7a | Server runtime (owner) |
| PD-03 | Per-task read fan-out (≈2 reads/task) can hit the 600 reads/min limit on large projects | Medium (latent) | DEFERRED risk | Client batching or Backend batch read — not now |

Dependencies: Shared activation on the deployed server (owner/ops); a second (MEMBER) account for live checks; Personal aggregation unchanged (`/me/work/*`); Teams only for Team-owned create (existing).

## 7. Stabilization roadmap

### Category 1 — essential fixes (Batch 1, Client only, recommended first)
Scope: FL-P01 + PD-02. No Backend, contract, migration, type-generation or UI-design change.
1. `loadProjectTasks`: read per-task assignment lists only when `access/me` grants `assignment.assign`. Otherwise fill the caller's own assignments from `/me/work/assignments` (PENDING, filtered by `projectId`) and `/me/work/tasks?projectId=` (ACCEPTED). Other people's assignees are not shown to non-managers (that is the Backend's visibility rule; nothing invented). Side benefit: removes ~1 read per task for members (PD-03).
2. `mine()` / `listMine` / accept / decline use the same path → work for MEMBER.
3. Members `openTaskCounts`: only for `assignment.assign`; otherwise the existing unknown/empty rendering (no fabricated counts).
4. Settings: load workflow drafts only when `capabilities.editWorkflow`.
5. Tests: extend `api-project-repositories.test.ts` with a MEMBER fake (403 on the list): list, board, detail, listMine, accept, members. Run Projects-scope vitest, `tsc`, eslint on touched files. No E2E, no full suite.
Acceptance: as MEMBER and VIEWER, Tasks/Board/Flow/detail/Milestones/Workload/Analytics/Members load; MEMBER sees and answers own pending assignments; OWNER behaviour unchanged (existing tests green).
Regression: existing Project adapter suites; Personal untouched.

### Category 2 — minor completion / verification (Batch 2, after Batch 1)
One targeted live pass with two accounts (OWNER + MEMBER), reusing `api-projects-completion.live.test.ts` plus a MEMBER case: FL-P01 recheck, invitation accept/decline, assignment remind, file upload/download/version (R24), timeline/gantt/calendar + cascade reschedule (R18), manual status (R15), capacity dialog (R20). Fix only genuine defects found. No new features.

### Category 3 — deferred (document only)
R4 owner confirm-transfer, R9 create-from-custom-template, R16 field-value writes / url & required fields, R22 risk create form and probability (PB-13), R30 (documents, exports, scope history, snapshots, allocations, approvals UI, metadata history, health reasons, folder create/move, sprints), R31 guest grants, PD-03 batching, CSV undo, “only this task” reschedule, critical path, project tasks in Personal calendar toggle, realtime.

## 7a. Deployed live verification — https://planexa.ir:8443, 2026-12-14

Two owner-provided test accounts (A = owner, B = recipient), frontend adapters run from Node (`src/data/api/*.live.test.ts`). Every created project was archived. Shared is **active** on the deployed server.

- `api-projects-completion.live.test.ts` case 1 (owner, 51 steps): **all PASS**, 387 requests, 0 × 429.
- New `api-projects-roles.live.test.ts` (two accounts): PASS — invite member / viewer, recipient listMine, accept (opens the right project), decline with note, bell feed shows the PROJECT offer, roster shows B, assign B, remind B, manual status, schedule graph, capacity read; MEMBER/VIEWER access gate, overview KPIs, timeline, risks, files list, activity.
- **FL-P01 CONFIRMED on deployment**: MEMBER → `forbidden` on task list, board counts, milestone phase rows, members, workload, analytics, task detail, my assignments, accept, decline. Server side is fine: `/me/work/assignments` returns B's 2 pending offers. VIEWER passed only because its project had no tasks (same defect once tasks exist). VIEWER workload refusal is the Client's intended "Members and up" rule.
- **PD-04 — file content upload fails on deployment (server runtime, not Client, not Project-specific)**:
  - The first 400s (`cfee22cd…`, `bb34d65c…`) were a **test-harness artifact**: vitest runs in jsdom, whose `Blob` Node's `fetch` cannot serialize, so it posted the 13-byte string `[object Blob]` → Content-Length ≠ expectedSize → correct 400 (`shared-files.ts` length check). Browsers pair Blob with their own fetch, so the app is unaffected. `api-projects-roles.live.test.ts` now swaps in Node's native Blob for the run.
  - With real bytes, **every** upload returns **503 SERVICE_UNAVAILABLE**: Project PNG/text and the Personal `/files/{id}/complete` PNG alike (request ids `ecd29058-7a0d-4107-8417-4022d82a5458` Project, `23c58e62-d70f-4df1-9cbe-a294f71c24a3` Personal, `b2cf8b11-2600-4fe9-8eb7-ba036b86bed6` Project). 503 = `StorageFailure('UNAVAILABLE')`: malware scanner verdict UNAVAILABLE (warn "Business file content refused by malware scan") or storage IO. Same class as the earlier Personal FL-I01. The invalid 8-byte dummy PDF correctly gets 400.
  - Client request matches the contract (raw `application/octet-stream`, declared size/MIME). No Client or Backend code defect found. Next step is the owner's server log for those ids; no configuration was changed and scanning was not weakened.

### FL-P01 correction (Client, 2026-12-14) — LIVE VERIFIED on deployment

- `api-project-shared.ts`: `readsAllAssignments` (access/me `assignment.assign`) and `ownAssignments` (`/me/work/assignments` + `/me/work/tasks?projectId=`).
- `api-project-tasks-repository.ts` `loadProjectTasks`: per-task assignment lists only with `assignment.assign`; otherwise the caller's own assignments. Covers list, board, flow, detail, milestones, workload, analytics, my assignments, accept, decline.
- `api-project-members-repository.ts`: open-task counts for others are `null` (not visible) without `assignment.assign`; own count known. `ProjectMember.openTasks: number | null`; `members-screen.tsx` hides an unknown count.
- `api-project-workflow-drafts.ts`: drafts are read only with `workflow.publish` (else no draft, no 403). The approved read-only Manager UI in Mock Mode is unchanged.
- Tests: fakes now enforce the server's visibility rule (403 without `assignment.assign`, own assignments from `/me/work`); new MEMBER members test. Projects scope: 46 files / 246 passed, 4 skipped. `tsc` 0, eslint on touched files 0.
- Live (planexa.ir, two accounts): all MEMBER screens and accept / decline PASS (46 PASS; the remaining non-PASS lines are notes, the intended VIEWER workload refusal and PD-04).

## 8. Owner decision register (genuinely open only)

| # | Decision | Why it matters |
|---|---|---|
| OD-1 | ~~Approve Batch 1~~ — approved and done 2026-12-14 | — |
| OD-2 | Non-managers see only their own assignee chip (others hidden) | Follows Backend visibility; the alternative needs a Backend read-model change |
| OD-3 | ~~Second test account~~ — provided; used against the deployment | — |
| OD-4 | ~~Shared activation~~ — confirmed active on the deployment (§7a) | — |
| OD-5 | Resolve PD-04 when server access is available (log lines for the §7a request ids) | Files unusable until then |

Still uncertain: real behaviour at larger project sizes (PD-03); the cause beneath PD-04.
