# Session handoff

Start of every session: read `CLAUDE.md`, this file, `INTEGRATION_STATE.md`, then only the matrix rows for the next task. Treat this as a navigation aid; if the repo disagrees, investigate and correct the docs.

## CLIENT UX PHASE CLOSED — 2026-12-15 (Global UI/UX polish published, not deployed)

Read [global-ux-final-audit.md](../global-ux-final-audit.md).

- **Branch:** `fix/global-ux-polish` from `db279ff` (Shared UX published), committed and pushed to `origin/main`; the branch is local only and the evidence stays in the UX worktree.
- **Fixed:**
  - **G1 (A):** the Finance transaction title was 8px wide at 390.
  - **G2 (B):** 11 squeezed rows across workspaces.
  - **G3 (B):** 15 multi-field dialogs and the New channel sheet now keep their action visible.
  - **G4 (B):** 10 sheet and dialog grids are now 2-column.
  - **G5:** rail placeholder slots while access loads (no reveal of gated items).
  - **G6:** the Project KPI skeleton matches the real grid.
- **Checks:** 265 + 10 affected tests pass. The first typecheck failed (MetricGroup aria-label); after the fix, typecheck, lint and build pass.
- **Pending:**
  - the real-device checklist (§10);
  - live-only visual register (§9), blocked because no Backend is running.
- **Still open (not claimed as done):**
  - live-browser acceptance (§9), including the 9 Personal-services dialogs;
  - real-device checks (§10);
  - the Category C list, including the Team settings loading delay for a role without access;
  - SH-B1 capacity, pending SH-B2 production verification, PD-04 and BO-5.
- **Next authorized phase:**
  1. Super Admin synchronization.
  2. Coordinated three-repository cleanup and master documentation consolidation.
- Neither has started.

## SHARED UX PUBLISHED — 2026-12-15 (owner-accepted, not deployed)

Read [shared-ux-audit.md](../shared-ux-audit.md). The cross-workspace backlog is in [global-ux-handoff.md](../global-ux-handoff.md).

- **Branch:** `fix/shared-ux` from `2579073` (Social UX published), committed and pushed to `origin/main`; the branch is local only and the evidence stays in the UX worktree.
- **Fixed:**
  - **SH-MS1 (A):** long conversations on phones opened at the oldest message. They now open at the latest.
  - **SH-MS2 (B):** `/messages` desktop had 249px of empty scroll.
  - **SH-MS3 (B):** the workspace channel composer was off-screen for long conversations and under the nav at 320.
  - **SH-MT1 (B):** a squeezed meeting invitation row, and a hidden action in the meeting edit dialog.
- **Preserved:** SH-C1/SH-C2. `/messages` desktop geometry is unchanged (measured).
- **Checks:** 25 tests pass; typecheck, lint and build pass.
- Global UI/UX polish is not started; it waits for owner authorization.

## SOCIAL UX PUBLISHED — 2026-12-15 (owner-accepted, not deployed)

Read [social-ux-audit.md](../social-ux-audit.md).

- **Branch:** `fix/social-ux` from `92c1e52` (Company UX published), committed and pushed to `origin/main`; the branch is local only and the evidence stays in the UX worktree.
- **Fixed (B):**
  - SX1: squeezed rows in expenses, settle, connections, requests and lending.
  - SX2: the sheet primary action was below the fold (New group/New activity at every size, including desktop). Short fields are now 2-column.
  - SX3: 13 dialogs and the expense form had hidden actions; they are pinned.
- **Shared components:** unchanged.
- **Live:** blocked; every Social surface renders in mock.
- **Checks:** 13 tests pass; typecheck, lint and build pass.
- Shared and Global UI/UX polish have not started.

## COMPANY UX PUBLISHED — 2026-12-15 (owner-accepted, not deployed)

Read [company-ux-audit.md](../company-ux-audit.md).

- **Branch:** `fix/company-ux` from `14af2c1` (Team UX published), committed and pushed to `origin/main`; the branch is local only and the evidence stays in the UX worktree.
- **Fixed (B):**
  - CX1: a squeezed row in the reimbursements list;
  - CX2: Company sheet actions below the fold, plus the expense form fields paired up;
  - CX3: resource and budget dialog actions hidden in the dialog scroll;
  - CX4: department-tree hover shift.
- **Shared components:** unchanged. A sticky `DialogFooter` (35 consumers) is carried to the Global UI/UX review.
- **Live:** blocked; no local Backend was running. Every Company surface renders in mock.
- **Checks:** 28 affected tests pass; typecheck, lint and build pass.
- Social and Shared UX have not started.

## TEAM UX PUBLISHED — 2026-12-15 (owner-accepted, not deployed)

Read [team-ux-audit.md](../team-ux-audit.md).

- **Branch:** `fix/team-ux` from `b20cba7` (Project UX published), committed and pushed to `origin/main`; the branch is local only and the evidence stays in the UX worktree.
- **Fixed (B):** TX1. The New team, Team status and Invite sheets had their action below the fold at 375 px and below, and in landscape. They now use `sheet-actions`.
- **Reused and verified:** touch font, rail fit, channel composer, meeting sheet, Case Flow badges.
- **Deferred (C):**
  - Settings for a role without access shows about 7 s of skeleton, then an error (query retry);
  - Team pages shift as the rail and sections load;
  - the mock analytics data repeats a week key (mock only).
- **Checks:** 11 affected tests pass; typecheck, lint and build pass.
- Company, Social and Shared UX have not started.

## PROJECT UX PUBLISHED — 2026-12-15 (owner-accepted, not deployed)

Read [project-ux-audit.md](../project-ux-audit.md).

- **Branch:** `fix/project-ux` (local), committed and pushed to `origin/main`. The evidence stays local in the UX worktree.
- **Fixed (A/B):**
  - PX4: the workspace channel composer was under the bottom nav (mobile) or below the fold (desktop). Project, Team and Company are fixed; `/messages` is unchanged.
  - PX1/PX2: the actions of the New project and Reassign sheets were below the fold; they now use `sheet-actions`.
  - PX3: the Case Flow badge hit area was too small.
- **Deferred (C):** the rail grows after capabilities load (permission gating by design); the Overview shifts as its sections load.
- **Checks:** 56 affected tests pass; typecheck, lint and build pass.
- **Open:** live-only states were source reviewed only; WebKit and real devices were not available.
- Team, Company, Social and Shared UX have not started.

## PERSONAL UX BASELINE PUBLISHED — 2026-12-15

Read [personal-mobile-ux-audit.md](../personal-mobile-ux-audit.md).

- **Published:** the Personal mobile/desktop UX corrections (M1–M6, M3b, D1–D3) were merged with Client `13f46ae` and pushed to `origin/main`. **Not deployed.** This `main` is the baseline for the remaining UI/UX stabilization.
- **Shared code touched:** `meeting-new-sheet.tsx` merged cleanly; all SH-C1/SH-C2 behavior is kept, and only the time-row layout and pinned submit were added. App-wide changes: the touch input font rule, `interactive-widget`, the `sheet-actions` utility, short-screen bottom-sheet height and the desktop rail fit.
- **Still open (not verifiable here):**
  - real iPhone (Safari + installed PWA): no focus zoom, keyboard with pinned actions;
  - Android: keyboard resize;
  - live-only surfaces were reviewed from source only;
  - WebKit is unavailable on this machine.
- **Evidence:** screenshots stay local in the UX worktree `D:\New folder\planner-mobile-ux\docs\personal-mobile-ux-evidence\` (not committed). The worktree and the `fix/personal-mobile-ux` branch are kept.

## TECHNICAL FEATURE FREEZE — 2026-12-15

- **Published:** Client `12cb6af` (+ this documentation commit) and Backend `3c7bdbf`, both on `origin/main`. **Not deployed.**
- **Phases:** Personal, Project, Team, Company and Social are operationally closed. Shared is technically complete, with production acceptance tracked. Super Admin is deferred.
- **Next phase:** UI/UX stabilization and visual polish only. No functional development; only confirmed essential defects justify technical corrections.
- **Owner production actions** (manual):
  1. Run the read-only diagnostic block in [shared-backend-sh-b1-diagnostic-handoff.md](../shared-backend-sh-b1-diagnostic-handoff.md).
  2. Deploy with the existing `docker-deployment.md` update procedure.
  3. Do the single targeted recheck: `/me/calendar/aggregate` with no filter, with `sourceKind=PROJECT` and with `sourceKind=SOCIAL` → 200 for both accounts, and an authorized meeting projected once.
  - No repeat of the concurrency test. Capacity changes only after reviewing the diagnostics, with separate approval.
- **Accepted limitations:** PD-04, BO-5, SH-B1 capacity (bursts → 503), and Category C of every phase.

## Shared & Cross-Context — Backend SH-B1/SH-B2 published as 3c7bdbf (2026-12-15)

Read the top of [shared-stabilization-audit.md](../shared-stabilization-audit.md) and [shared-backend-sh-b1-diagnostic-handoff.md](../shared-backend-sh-b1-diagnostic-handoff.md).

- **Client:** SH-C1 and SH-C2 are published as `12cb6af`. Not deployed.
- **Backend (uncommitted):**
  - SH-B2: `meetings.list` filtered-path rethrow, and `activities.unified` deleted-Group admission.
  - SH-B1: pg-pool acquisition timeout and P2028 → 503.
  - All reproduced locally and covered by regression tests that fail without the fix. Gates pass (two unrelated suite timeouts).
- **Owner next:**
  1. Run the single read-only PowerShell block in the handoff on the production host.
  2. Approve the Backend commit, push and deployment.
  3. Decide on capacity (pool size) from the diagnostics.
  - Platform Admin is deferred.

### Earlier checkpoint — SH-C1/SH-C2 + Backend diagnosis (superseded)

Read the top of [shared-stabilization-audit.md](../shared-stabilization-audit.md) and [shared-backend-sh-b1-diagnostic-handoff.md](../shared-backend-sh-b1-diagnostic-handoff.md).

- **Client (not committed):**
  - SH-C1: bounded sources with partial / failed / loading states and no automatic retry.
  - SH-C2: the window is derived from the message's server `createdAt`.
  - Checks: 92 affected tests pass; tsc, eslint and build pass.
- **Live meeting run** (paced, corrected source): sources 0 × 5xx; create, invite, RSVP, cold read, minutes edit, submit, review, finalize, the access refusals and revocation all PASS.
  - Calendar projection FAIL: **SH-B2**, `/me/calendar/aggregate` 404 for both accounts (PROJECT and SOCIAL sections).
- **Backend blockers:**
  - **SH-B1 — ROOT CAUSE UNCONFIRMED; PRODUCTION LOGS REQUIRED.** The owner runs §6 of the handoff (read-only).
  - **SH-B2:** a local reproduction or the logs are needed.
- **Fixture:** B left "Live SH CGB6" (verified).
- **Next:** the owner runs the diagnostics, then approves the Backend corrections and the Client batch publication. Platform Admin is not started.

### Discovery checkpoint (superseded)

Read [shared-stabilization-audit.md](../shared-stabilization-audit.md).

- **Baseline:** Client `e30f3cc`, Backend `abdab4f`.
- **Scope:** discovery only. No product, Backend or type change; nothing committed.
- **Deployed probe:** `api-shared-roles.live.test.ts` (untracked), with env-only credentials. Evidence: `docs/shared-live-evidence/discovery-2026-12-15.txt`.
- **PASS on deployed:**
  - invitation feed;
  - DM (retry, invite, send, read, thread, edit, refusal);
  - group conversation;
  - channels read and revocation;
  - Project announcements (publish, cold ack, totals, member refusal);
  - bell;
  - Social group chat re-entry (the suspected defect is withdrawn).
- **SH-B1 (A, Backend, essential):** about 50 parallel reads per user return 500 on up to 52% of them, followed by a brief degradation (a project leave also returned 500).
  - Reproduced read-only; requestIds are in the audit.
  - It blocks the "New meeting" source list for multi-workspace users, and it blocked the live check of meetings, minutes and the calendar projection.
- **Client:**
  - SH-C1 (B): unbounded `sources()` fan-out; one failure fails the whole sheet.
  - SH-C2 (B): `AUTHOR_WINDOW_CLOSED` is matched on a stripped reason.
- **Leftover:** B is still a member of the archived "Live SH CGB6" (leave 500, not replayed). No meeting was created.
- **Next:**
  1. The owner decides SH-B1 (Backend fix, or accept it with SH-C1) and the Client batch.
  2. Then one targeted meeting-segment live run.
  3. Platform Admin is not started.

## Social Workspace phase — OPERATIONALLY CLOSED 2026-12-15 (owner-accepted limitations)

Read [social-workspace-audit.md](../social-workspace-audit.md); the top section is the final status.

- **Status:** SO-01…SO-05 are committed and pushed to `origin/main`, Client only.
- **Deployment:** the corrected Client **source** was live-tested against the deployed Backend. The **deployed web Client does not contain it until the owner deploys**; this session did not deploy.
- **Live evidence:** `docs/social-live-evidence/correction-batch-2026-12-15.txt`.
  - Run 2: 98 PASS / 5 EXPECTED REFUSAL / 1 FAIL (reason-code finding, fixed in SO-01).
  - Targeted leave run: 12/12.
  - Targeted SO-05 run: 15/15.
  - The final SO-01 prompt is verified by UI tests, on seams that passed live; there was no full rerun.
- **Test accounts:** no active connection between them remains (`REMOVED` after the block check). Privacy is as it was before.
- **Open:**
  - Category C;
  - PD-04;
  - BO-5 network errors.
- **NO ESSENTIAL BACKEND BLOCKERS FOUND.** Shared has not started.

### Earlier checkpoint — SO-01…SO-04 LIVE-VERIFIED 2026-12-15; SO-05 awaiting owner decision (superseded)

Read [social-workspace-audit.md](../social-workspace-audit.md); the top section is the final status.

- **Done:** SO-01…SO-04 are Client only, not committed and not deployed.
  - SO-01 was revised after the live finding: the public 403 strips the reason code, so eligibility is confirmed from my own lists.
- **Checks:** focused tests pass; tsc, eslint and build pass after the revision.
- **Live** (corrected source against `planexa.ir:8443`, two accounts):
  - run 2: 98 PASS / 5 EXPECTED REFUSAL / 1 FAIL (the reason-code finding, fixed);
  - targeted leave run: 12/12.
  - Run 1 is invalid because of a probe bug: a `void` return made `must` falsy.
  - Evidence: `docs/social-live-evidence/correction-batch-2026-12-15.txt`.
- **NO ESSENTIAL BACKEND BLOCKERS FOUND.**
- **New SO-05 (A, Client):** the Client cannot set `discoverable`, which defaults to false, so nobody can be found by email to connect.
  - The probe opts in through the contract during setup.
  - Minimal fix: a switch on the Privacy card. Needs owner approval.
- **Next:**
  1. The owner decides SO-05: fix it, or accept it as a limitation.
  2. Then commit and push approval.
  - Live runs use env-only credentials, as in the earlier phases.

### Discovery (superseded by the batch)

- **Precondition:** Company is published (`a66f5fc` = `origin/main`).
- **Scope:** discovery only. No product code, Backend, type or migration change; nothing committed.
- **A defects:**
  - SO-01: group members cannot join or RSVP a group activity. No UI calls `POST /social-activities/{id}/join`, and a not-joined activity shows a generic error.
  - SO-02: a cold expense detail (reload or an `EXPENSE_*` notice) always shows "not available", because the scope comes from an in-session map.
- **B defects:**
  - SO-03: the group "New challenge" button is not gated on Owner/Admin.
  - SO-04: the Member balance view sends a request that is certain to get 403 first.
- **NO ESSENTIAL BACKEND BLOCKERS FOUND** (source + LOCAL-LIVE 2026-11-18). **Not deployed-verified:** the credentials were not available this session.
- **New probe (untracked):** `src/data/api/api-social-roles.live.test.ts`, two accounts, skipped without env.
- **Next:**
  1. The owner approves the batch (audit §7) and supplies the credentials.
  2. Run the probe once.
  3. Make the Client fixes.
  4. Run the focused tests, then rerun the probe once.

## Company Workspace phase — OPERATIONALLY CLOSED 2026-12-14 (owner-accepted limitations)

Read [company-workspace-audit.md](../company-workspace-audit.md); the top section is the batch.

- **Status:** CO-01…CO-06, Leave Company and the attach / capacity corrections are committed and pushed to `origin/main`, Client only.
- **Deployment:** the corrected Client **source** was live-tested against the deployed Backend. The **deployed web Client does not contain it until the owner deploys**; this session did not deploy.
- **Checks:** focused Company tests 125 passed; tsc, eslint (touched files) and build pass.
- **Deployed live run:** `api-company-roles.live.test.ts`, 175 steps, 0 FAIL (corrected source against the deployed Backend).
- **Fixed during live verification, same CO-04 family:** attach requests are looked up in department contexts, and revoke/accept send the association id as `{target}`.
- **Open:**
  - BO-4: attach needs the Company Owner's seat in the target department, and the Owner cannot self-invite (an Org Admin can invite them).
  - BO-5: intermittent `ApiNetworkError` in 4 of 6 runs. Unresolved; cause not established.
  - PD-04, the Remove Member UI and Category C: owner-deferred.
  - One extra test project ("Live CO attach …") remains in account B; it was not deleted.
- **NO ESSENTIAL BACKEND BLOCKERS FOUND.** Social has not started.

### Discovery (superseded by the batch)

Nothing implemented or committed at discovery time.

- **Confirmed live** with the two owner accounts against the deployed Backend; the env-only `API_LIVE_*` variables are the same as for Team.
- **Probe:** new untracked `src/data/api/api-company-roles.live.test.ts`. Log: `docs/company-live-evidence/`.
- **A defects:**
  - CO-01: People omits the Owner and anyone invited without a position (the directory lists only staff profiles).
  - CO-02: Goals fail for Owner / Org Admin in departments where they have no seat.
  - CO-03: Overview fails for a Dept Manager (root KPIs requested).
  - CO-04: Attach candidates are requested on the root scope, so they always return 404.
- **B defects:**
  - CO-05: Org Admin cannot open Settings.
  - CO-06: inherited `access/me` is read as department admission.
- **Backend:** all Client-side. ADR 0034: no implicit content access in a department without a seat. **NO ESSENTIAL BACKEND BLOCKERS FOUND.**
- **Deferred:** PD-04 and audit §6.
- **Next:** the owner approves the batch (§7/§8), then fix, run the focused tests, and rerun the probe once.

## Team Workspace phase — OPERATIONALLY CLOSED 2026-12-14 (owner-accepted limitations)

TW-01…TW-05 committed and pushed to `origin/main` (Client only). The corrected Client source was live-tested against the deployed Backend; the **deployed web Client does not contain it until the owner deploys**. Accepted limitations: PD-04 (unresolved, owner-deferred), audit §6 deferred capabilities, and one unidentified intermittent step failure in 1 of 5 live runs (unresolved). No essential Backend blockers. Company not started — wait for owner authorization.

### Correction batch detail

Read [team-workspace-audit.md](../team-workspace-audit.md) (top = final status). Owner approved fixes and provided two test accounts (env only: `API_LIVE_EMAIL[_2]`, `API_LIVE_PASSWORD[_2]`, `API_LIVE_ORIGIN=API_LIVE_TRUSTED_ORIGIN=https://planexa.ir:8443`, optional `LIVE_REPORT=<file>`). TW-01…TW-04 fixed, plus TW-05 (a cold-opened Team task showed "not found" for every role). `api-teams-roles.live.test.ts`: 94 steps (Member / Lead / Viewer + leave); 4 of 5 deployed runs had every step PASS, and one run had one step fail that I could not identify. Team tests 374 passed, tsc, eslint and build pass. Nothing committed or deployed. Published; owner deploys manually.

### Discovery checkpoint (superseded by the batch above)

Discovery only (source inspection; no code, Backend, type or test change). Team reads are `task.read`-scoped and server-filtered, so the FL-P01 defect does not recur. Found: **TW-01** (A) ungated Owner/Admin-only `project-association-requests` read on Team › Projects for Lead/Member/Viewer (403 + retries, screen still renders); **TW-02** Lead cannot invite, **TW-03** no Leave team in the Client (Backend `POST /teams/{id}/leave` exists), **TW-04** Lead cannot open Settings › Planning (all B). **NO ESSENTIAL BACKEND BLOCKERS FOUND.** All Team live evidence is single-OWNER LOCAL-LIVE (2026-11-17/18); nothing deployed-verified. NEXT_ACTION: owner decides batch scope (audit §9), then one Client correction batch + one two-account Team role check; PD-04 stays deferred.

## Project Workspace phase — OPERATIONALLY CLOSED 2026-12-14 (owner-accepted deferred limitations)

Read [project-workspace-audit.md](../project-workspace-audit.md) (top = final status, §7a = deployed evidence). FL-P01 + workflow-draft gate fixed in the Client, live-verified against the planexa.ir Backend with two accounts, committed and pushed; the deployed web Client needs a separate owner deployment. Owner-deferred: **PD-04** — every file upload (Project and Personal) returns 503 on the server; request ids in §7a; do not investigate until server access. Deferred capabilities: audit §7 Category 3 + PD-03. Live check: `api-projects-roles.live.test.ts` with `API_LIVE_EMAIL_2` / `API_LIVE_PASSWORD_2` (credentials only in env, never committed). Team phase not started.

## Latest Personal checkpoint — accepted for Git publication 2026-12-05

The owner accepted the combined Personal work and explicitly authorized commit plus normal non-force push to origin/main. Publication does not authorize deployment, production migration, Backend edits, production mutations, automated E2E or subagents. See [final implementation](../personal-final-implementation.md), [final matrix](../personal-final-operation-matrix.md), [local acceptance](../personal-final-local-acceptance.md) and [publication review](../personal-publication-review.md).

Current approved Backend reference: `defa7b056c07c369b9182c2e72bb2c9769a2f51f`, 1,576 operations, checksum `6741c06eb594de2c8bae693130de5e5115d8dddcc2ffe5de78c467036759197c`. Personal denominator 364; 350 unique adapter bindings; 333 meaningful application/composite connections. U03 remains OWNER-DEFERRED; B02 OWNER-DEFERRED / UNRESOLVED; Personal retention is contract-blocked and four public-config mappings require documentation. Existing QA fixtures and historical evidence are preserved.

Quality evidence reused: **2702 passed, 0 failed, 33 skipped**, reconciled from the initial full checkpoint and affected whole-file follow-ups. This is not a new uninterrupted full-suite run. API type check, typecheck, lint, build and production audit passed; publication performs targeted staged-content/form/security checks only. New deployed live acceptance: zero. Follow [the targeted live recheck plan](../personal-final-live-recheck-plan.md) after separately authorized deployment.

## Historical Personal checkpoint — delivered 2026-12-04

Read [Personal gap completion](../personal-gap-completion.md), [363-operation matrix](../personal-gap-matrix.md), [Backend handoff](../personal-backend-handoff.md) and [UX decisions](../personal-ux-decisions.md) before the historical module log below. Current approved Backend reference is `7f8582224af97d713ae6c09183917f38ce1db48d`; the base Client contract/types now cover 1575 operations. The 26 Personal additions since `0f9ff0a` are enumerated in the new evidence.

59 previously unmapped Personal operations have local typed bindings (201 → 260); five newly bound operations reach existing UI, plus the already-bound Notes POST now serves Quick Note. Six UI operations are connected/extended locally. Another 54 new bindings await approved UI. None of these new local paths has deployed live acceptance. Keep the retained live baseline separate: 180 FRONTEND LIVE VERIFIED, 17 API ONLY, 145 BLOCKED, 6 PARTIAL, 3 local fixes pending live recheck, 8 deferred, 4 safety-restricted.

All eight earlier frontend corrections, existing evidence and reusable support/moderation/attachment fixtures are preserved and unpublished. Task/Note Inbox conversion now uses atomic triage; older journal/Brain Dump/drop/origin limitations remain documented. Do not recreate fixtures, rerun the complete live mutation suite, run automated E2E, activate rewards/sync or expand Shared workflows. No subagents, Backend/infrastructure edits, dependency upgrades, commit, push or deployment are authorized by this checkpoint.

Final unit checkpoint: **2623 passed, 0 failed, 31 skipped**. Types generation check, typecheck, lint, production build and production dependency audit passed after recorded failure-specific follow-ups. Audit found zero production vulnerabilities. Exact logs, statuses, source file list and local/live distinctions are linked from the completion report. Historical infrastructure failures below are not current frontend defects; the five Insights pattern failures and asynchronous export FAILED remain last-recorded Backend dependencies.

## Working mode (owner, 2026-11-11/12)

Strict low-token, **main session only — no subagents / parallel agents** (10 earlier parallel agents failed on a session limit and wrote nothing; never restart them). One Personal module at a time: adapter + contract-fake unit test + wire in `provider.tsx` + docs, then the next module without asking. No commit / push / deploy / dependency installs / backend changes. Stop after Personal (no Projects/Teams/Companies).

## Backend / live verification

- 2026-11-12: `http://127.0.0.1:3000` `/health/live` 200, `/health/ready` **200**, `/api/v1/auth/get-session` 200 (owner: 69 migrations applied).
- **No test credentials available**: `API_LIVE_ORIGIN`, `API_LIVE_TRUSTED_ORIGIN`, `API_LIVE_EMAIL`, `API_LIVE_PASSWORD` unset, no `.env.local`. So every module below is **IMPLEMENTED, NOT LIVE VERIFIED** (contract-fake unit tests only). To verify: export those four variables and run `npx vitest run src/data/api/*.live.test.ts`.

## Module log (this run)

Pattern per module: `src/data/api/api-<module>-repository.ts` (+ `.test.ts` using `test-support.ts` `fakeApi`), shared helpers `api-shared.ts` (`mapErrors`, `retryOnConflict`, `pageAll`, `revisionTag`), wired in `src/data/provider.tsx`. Unsupported fields → `RepositoryError("unsupported")`; never mock fallback.

| # | Module | Result | Tests |
|---|---|---|---|
| housekeeping | D2 `CLAUDE.md` scope, D3 `.gitignore` ZIPs | done | — |
| 04b | Task ⇄ block follow (D5) | IMPL, not live | `api-blocks-repository.test.ts` 15 |
| 04c | Calendar remaining: the Calendar UI has no event create/edit/delete, series or conflicts surface → nothing to map; env-gated `api-blocks.live.test.ts` written (skipped) | closed | live file skipped |
| 05 | Habits (`/habits`, entries) | IMPL, not live | `api-habits-repository.test.ts` 11 |
| 06 | Goals (`/goals`, milestones, metrics, links/tasks, progress, `/life-areas`) + `withGoalLinks` on Tasks | IMPL, not live | `api-goals-repository.test.ts` 9 |
| 07 | Focus stats (`POST /time-entries`, `GET /productivity/summary`); seam gained optional `spans` (actual cycle times from the browser timer) | IMPL, not live | `api-focus.test.ts` 4 |
| 08 | Journal + mood/energy (`/journal/daily-checkins`, `/journal/entries/{id}`, `/moods`) | IMPL, not live | `api-journal-repository.test.ts` 8 |
| 09 | Inbox (`/capture` list/create/get/patch archive). Brain Dump: **no API model → stays mock**, its Inbox cross-over refused in live | IMPL, not live | `api-inbox-repository.test.ts` 5 |
| 10–11 | Finance (`/finance` accounts, categories, transactions + correct/reverse, budgets + periods, bills preview, savings goals; Toman ⇄ IRR exact strings) | IMPL, not live | `api-finance-repository.test.ts` 8 |
| 13 | Insights: summary active days from `/insights/time`; highlight none; all five pattern tabs **unsupported** (no contract source, blocker B4) | IMPL (partial by contract), not live | `api-insights-repository.test.ts` 3 |
| 03b | Weekly review (`/planning/reviews` kind WEEKLY: list, create, patch) — D4 closed; Shutdown already persists through Tasks + Journal; rollover/capacity/MORNING-EVENING reviews have no UI need | IMPL, not live | `api-review-repository.test.ts` 5 |
| 12 | Notifications / reminders / push: audited — the bell popover has only its empty state (no list, read or dismiss UI), Settings → Notifications rows are placeholders, no reminder-create surface, no service worker → nothing to map (D6) | closed, no surface | — |
| 16 | Export / account deletion: audited — Export is a placeholder row; the Delete dialog collects only the typed `DELETE`, while the contract needs password, `retentionAcknowledged`, `policyVersion`, account revision and proof headers → not connectable without new UI (D6); both keep their honest "not available" toasts | closed, UI ONLY | — |
| 14–15 | Files / voice / sync: audited — Personal has no upload, recorder or offline-sync surface | closed, no surface | — |

## Final quality gate (2026-11-12, run once)

- `npm run typecheck`: pass.
- `npm run lint`: 0 errors, 1 warning (`api-blocks-repository.test.ts:363` unused `_task`).
- `npm test`: 264 files passed, 6 skipped (env-gated live tests), 1 failed — `src/features/reschedule/reschedule-tasks.test.tsx` (Undo step) failed in the full run and passed alone (2/2) on re-run; it uses mock repositories only. Tests: 2069 passed, 1 failed, 6 skipped.
- `npm run build`: pass.
- Backend: `/health/live` 200, `/health/ready` 200; `API_LIVE_*` unset → no live test ran; Phases 04–13 and 03b stay NOT LIVE VERIFIED.

## Verification phase (2026-11-12, session 4)

- Backend `/health/ready` 200. `API_LIVE_ORIGIN`, `API_LIVE_TRUSTED_ORIGIN`, `API_LIVE_EMAIL`, `API_LIVE_PASSWORD` (and optional `API_LIVE_MAIL_DIR`) all **unset**, no `.env.local` → **no live test ran, no test data created**. Verified live: Phases 00a–03 only (2026-11-03). Unverified: 04, 04b, 05–11, 13, 03b.
- Reschedule Undo failure (`reschedule-tasks.test.tsx`, one failure in the single full run): **not reproduced** in 8 isolated runs and 3 runs together with `my-day` + `tasks` suites (11/11 pass). No defect confirmed, no code changed; cause undetermined (seen only under full-suite load).
- ESLint warning fixed (`api-blocks-repository.test.ts`, typed `vi.fn` instead of an unused parameter); file lints clean, `tsc` clean.

## Live verification (2026-11-12, session 5)

Dedicated local test account created through normal sign-up + email verification (mail read from the backend's local sink); Personal Space confirmed. Credentials live only in git-ignored `.env.live.local` (never in docs). Run one file at a time: `set -a; . ./.env.live.local; set +a; npx vitest run <file>`. Shared helper: `src/data/api/live-support.ts`.

- Tasks + My Day planning (existing live files): pass again on the new account.
- 04/04b Calendar blocks + Task ⇄ block follow: **LIVE VERIFIED** (`api-blocks.live.test.ts`). Only a test assertion changed (list returns the server spelling of the same instant, `…Z`, vs the adapter's offset spelling on writes); no adapter change.
- 05 Habits: **LIVE VERIFIED** (`api-habits.live.test.ts`: create, done/undone, skip, amount, 409 recovery, archive/restore; test habit deleted).
- 06 Goals: **LIVE VERIFIED** (`api-goals.live.test.ts`: measure, milestones, edit + 409, linked task, lifecycle; no DELETE in the contract → test goal left archived, task deleted).
- 07 Focus stats: **LIVE VERIFIED** (`api-focus.live.test.ts`: two time entries counted on the day; entries voided afterwards).
- 08 Journal + mood/energy: **LIVE VERIFIED** (`api-journal.live.test.ts`: entry sections, check-in, append, reflection, remove + Undo; test day removed again).
- 09 Inbox: **LIVE VERIFIED** (`api-inbox.live.test.ts`: capture, list/count, archive + 409, restore, process, drop; no DELETE → test captures left archived).
- 10–11 Finance: **LIVE IN PROGRESS, NOT VERIFIED.** Confirmed bug fixed: `occurredAt` must be UTC `…Z` (offset spelling → 400 `invalid_format`). Still open: `addTransaction` with time 09:30 (later than now, same day) and a two-line note → 400 `BAD_REQUEST`; find out whether the future instant or the note is refused (a plain past-time posting returns 201). Test file `api-finance.live.test.ts` exists; probe postings were reversed. The wallet account `Personal` and category `Food` exist on the test account.
- 13 Insights, 03b Weekly review: live tests not written yet.
- **Owner decision 2026-11-12 (order change):** Stage 1 = Projects API integration (contract-fake tests only, no live tests, Shared stays off) → Stage 2 = finish Personal live (Finance 400, Insights, Weekly review) → Stage 3 = Projects live as far as authorization permits → stop. No Teams/Companies/Messaging/Social.
- **Stage 1 step 0 done (2026-11-12):** Projects types generated from the verified P6-01 `api/openapi.json` (sha256 `c9bf9ec0…200e`, re-checked) as a subset — `/projects`, `/spaces`, `/invitations`, `/resource-invitations`, 113 paths / 150 operations — into `src/api/generated/openapi-p6-projects.d.ts` (raw JSON stays in the session temp dir). `src/api/client.ts` gained types only: `ApiClientFor<T>`, `typedAs<T>(client)`; Personal typing unchanged; typecheck pass. Regenerate: scratchpad `scripts/subset.mjs <openapi.json> <out.json> /api/v1/projects /api/v1/spaces /api/v1/invitations /api/v1/resource-invitations` (Git Bash: `MSYS_NO_PATHCONV=1`), then `npx openapi-typescript <out.json> -o src/api/generated/openapi-p6-projects.d.ts`.
- **Stage 1 gap (2026-11-12) → owner decision D7 (same day): continue with every contract-supported API; never invent fields, permissions, persistence or display data; no mock substitution in live mode; mark the rest BLOCKED with exact backend requirements.** The three structural gaps: (1) the current user's role / capabilities in a project; (2) people — no member roster, no actor → name lookup; (3) project summary fields (key, tint, health, progress, dates, counts).
- **Stage 1 DONE as far as the contract allows (2026-11-12) — IMPLEMENTED, NOT LIVE VERIFIED.** Live mode no longer serves mock Projects data: `src/data/api/api-project-repositories.ts` (wired in the live branch of `provider.tsx`; Mock Mode untouched) returns all 25 Projects repositories. Connected: `schedule.graph` (tasks + per-task schedule, milestones, dependency edges), `schedule.addLink / updateLink (lag only) / removeLink`, `fields.remove` (= deprecate), `settings.remove` (= deletion request, typed name checked against the live title). Every other method rejects `RepositoryError("unsupported", "Projects API: <missing read model>")` without a request, so the Projects screens (and the context switcher / rail items that read `projects.listAccessible` and invitations) show their error state in live mode. Helpers: `api-project-shared.ts` (`projectsClient`, `liveOnly`, `conflictAware`), `api-project-schedule-repository.ts`. Tests: `api-project-repositories.test.ts` 6/6 (contract fakes, not live evidence); typecheck + eslint clean. Unverified assumptions: dependency If-Match = quoted edge revision; project If-Match = response ETag; milestone `targetDate` is a date or an instant. Teams repositories still come from the mock in live mode (out of scope, not started). Backend requirements: `API_COVERAGE_MATRIX.md` → "Projects — BLOCKED: backend requirements".
- **Stage 1b (2026-11-12, updated contract: 845 ops, `planner-backend/docs/api/openapi.json`, sha256 `1423729d…1959`; types regenerated into `openapi-p6-projects.d.ts`) — DONE, IMPLEMENTED ≠ LIVE VERIFIED.** Connected (contract fakes 12/12, tsc + eslint clean): `members.list / setRole / removalPreview / remove` (`/projects/{id}/members`, PATCH `/spaces/{spaceId}/memberships/{id}`; person id = membership id, email "", capacity null, openTasks from per-task assignments), `projectTasks.members`, `projects.summary` (dashboard + milestones + register-items + LIST view), `schedule.preview / apply` (cascade only, via `reschedule-previews`; last preview kept in adapter memory), `settings.saveTemplate` (POST templates). Decided NOT to connect: directory/access gate (`projects.listAccessible/access`: the caller's own membership cannot be identified → R1 stands), `memberInvites` (no pending list, proof delivery unspecified), `workload.week` (UI needs a non-null capacity). R5 applied (frontend only): every item-addressed seam method now takes `projectId` first (`project-repositories.ts`, mock adapters `_projectId`, hooks `useAssignmentActions(projectId)`, `useProjectTaskDetail(projectId, …)`, `useTaskDetailActions(projectId, …)`, Teams file calls pass `teamId`); mock/UI tests 43/43. Then connected `comments.add` (POST `/projects/{projectId}/comments`, author via roster `actorId`) and `dependencies.add / remove` (schedule link ops + predecessor title from the LIST view). Still refused: `projectCreate.isKeyAvailable` (no availability read), `calendar.myBusy` (no project-scoped busy read). Gap texts in the live registry rewritten against the 845-op contract; remaining gaps R1, R3, R4, R6–R12 in `API_COVERAGE_MATRIX.md`.
- **Stage 1c (2026-11-12, contract 849 ops, sha256 `ea8c49ef…463f`; `openapi-p6-projects.d.ts` regenerated with `/api/v1/me/work` added: 124 paths / 163 ops) — DONE, IMPLEMENTED ≠ LIVE VERIFIED.** Connected: `fields.list / save` (new `api-project-fields-repository.ts`; remove moved there), `members.leave` (`access/me` + `/spaces/{spaceId}/leave`), `settings.transfer / requestTransfer / cancelTransfer` (ownership-handovers; `OwnershipTransfer.requestedAt` made optional — no request time in the API), `imports.inspect / dryRun / commit` (new `api-project-imports-repository.ts`). Contract fakes 16/16, tsc + eslint clean. Not connected, with reasons in the matrix ("still refused"): directory / access gate (health + expectedPercent undefined by policy), ProjectTask rows + workflows (pinned versions vs one project workflow), reports (no weekly series), invitations (proof delivery), undo, access settings, confirmTransfer, milestones / risks / files / grants / capacity. New assumptions: leave If-Match = own membership revision; handover revoke If-Match = quoted revision.
- **Stage 1d — owner decisions 1–8 (2026-11-12). Module 1: ProjectSummary + access gate — DONE, IMPLEMENTED ≠ LIVE VERIFIED.** Domain: `ProjectSummary.health / expectedPercent / startDate / endDate` and `ProjectStatusNote.author / at` nullable, `ProjectGeneralPatch` dates nullable; UI shows "Unknown" (`ContextShell.unknown`, `health.unknown`; `format.range / percent` accept null; pace marker hidden; phases timeline falls back to the phases' own dates; settings date field shows Unknown); mock fixtures unchanged (non-null). Live: new `api-project-directory-repository.ts` — `projects.listAccessible / access` (GET `/projects`, `access/me`, `/metadata`, `/dashboard` progress, roster, milestones, risk register, `/me/work/assignments`), `projects.restore`, `settings.update / archive` (PATCH project + metadata, POST archive / restore, If-Match). Capabilities = backend hint ∧ supported in live (risks / files / capacity / grants / invite / status chip / WIP / reorder / access toggles false). Mapping decisions: null role (Project-scope grant) = guest; OWNER_EXIT_FROZEN = paused; CLOSING_GRACE / CLOSED = not available; colour not in the 4 tints → blue; recentIds [] and invitations count 0 (no API). Tests: adapter 19/19, Projects UI + mock + messages 336/336, tsc + eslint clean. Still refused: `setStatus` (health), `projectCreate` (operator `retentionPolicyVersion`, no key availability). Next: module 2 Tasks / Workflow.
- **Stage 1e — Module 2: Tasks / Workflow + task-dependent modules — DONE, IMPLEMENTED ≠ LIVE VERIFIED (2026-11-12).** Domain (frontend compatibility, owner decisions 2/5/7/8 and the later "finalize Projects" note): `WorkflowCategory` + `DefaultStatusKey` gain `canceled`; `ProjectTask.priority` nullable (API NONE → "No priority"), `phaseId` nullable, `subtasks` / `commentCount` nullable (unknown, chips hidden), `updatedAt` optional. Progress shows "No tasks yet" when no task is eligible (`format.progress`). New `api-project-tasks-repository.ts`: `workflows.published` = base statuses `base:OPEN|IN_PROGRESS|DONE|CANCELED` + every bound version's states (`<workflowId>:<version>:<stateId>`, transitions = version edges); `projectTasks.list / get / members / create / update / bulkUpdate / transition / countByStatus` (LIST view + association + assignments + roster; views from `access/me`; create in the phase's first section; due → schedule PUT 23:59 local; estimate PUT; assignees = assignment create / revoke; moves follow the version edge, unbound tasks PATCH status; cross-version moves refused); `remove` / `reorder` refused. New `api-project-task-work-repository.ts`: `taskDetails.get` (start, section, logged hours, dependencies, assignment activity; comments / files / subtasks empty — no list API), `assignments.listMine / accept / decline`, `reassign`, `calendar.range` (open tasks by due day + dated milestones). Capabilities: `deleteTasks` false. UI unavailable states: `src/features/projects/unavailable.ts` ("Not available yet", info toast) in settings / members / reschedule errors; Gantt Critical path button disabled with the note once refused; CSV import toast has no Undo when the server has no undo window. Tests: adapter 24/24; Projects UI + mock + messages + adapter 360/360; tsc + eslint clean. Assumptions to check live: transitions / schedule / estimate / assignment create If-Match = task revision; decline reason sent as "<reason key> — <note>".
- **Stage 1 closed (2026-11-12, owner "finalize Projects, then Teams").** Core Projects pages are connected (directory / access gate, overview KPIs, tasks / board / detail, timeline / gantt, calendar, members, settings general / lifecycle / fields / import / handover). Deferred (documented in the matrix, no new API requested): milestones / phases, risks, files, analytics (`reports`), workload, activity, grants, invitations, workflow drafts, project create, status chip, task delete / order / comments list, revert-accept, remind, critical path, overlaps, "only this task" moves, CSV undo, access toggles, owner confirm step.
- **Stage 2 Teams (2026-11-12) — DONE as far as the contract allows, IMPLEMENTED ≠ LIVE VERIFIED.** Types `src/api/generated/openapi-p6-teams.d.ts` (subset `/api/v1/teams`, `/api/v1/team-invitations`: 61 paths / 83 ops). New `src/data/api/api-team-repositories.ts`, wired in `provider.tsx`: live mode no longer spreads the mock Teams adapters. Connected: `teamSettings.archive`, `teamSettings.remove` (deletion request). Everything else refused with its reason: T1 no Team access/me (caller role / capabilities), T2 no member display names, plus model differences (capacity per day, cases / disclosures vs thanks / feedback, no presence / check-ins / files / backlog / activity). Tests `api-team-repositories.test.ts` 2/2, tsc + eslint clean. Matrix → "Teams".

- **Gap analysis 2026-11-13 (read-only, no code changed):** Companies (CS-01, CO-00…CO-14, CO-90; 152 ops) and Messages & Meetings (MS-01…MS-09, MS-90, MT-01…MT-04; 114 ops) compared against the same 849-op contract. Consolidated backend requirements, owner decisions OD-1…OD-14 and Codex batches: `BACKEND_REQUIREMENTS.md`. Critical: X2 (display names), X1 (caller access/me), M1 (conversation list summary). Found: `company-provider.tsx` serves mock in live mode (D7 violation) → batch C-A.

- **Teams / Companies / Messaging live adapters (2026-11-13, owner authorization; frontend only, no Shared activation, no live tests) — IMPLEMENTED ≠ LIVE VERIFIED.** Contract: `planner-backend/docs/api/openapi.json` 860 ops, sha256 `2373647c…e8238` (backend consolidated gaps X1, X2, M1, X3, X4, M2, exports). Types regenerated (scratchpad `subset.mjs`): `openapi-p6-teams.d.ts` (63 paths / 86 ops), new `openapi-p6-companies.d.ts` (121 / 157), new `openapi-p6-messaging.d.ts` (101 / 118, incl. `/social/discovery`). Shared helper: `api-project-shared.ts` gained `liveOnlyIn(area, …)` and exports `initialsOf`.
  - **Teams** `api-team-repositories.ts` (6/6): directory + access gate (access/me, membership displayName), restore, members, member list / role / remove, invite revoke, calendar range, archive / delete / handover request, project unlink. Refused: create (OD-1), invitations / resend / invitee accept-decline (OD-4 proof), portfolio, tasks / plans / sprints / goals / capacity / reports (model), settings read, presence / check-ins / files / recognition / feedback / activity. `TeamTransfer.requestedAt` optional.
  - **Companies** `api-company-repository.ts` (4/4), `company-provider.tsx` now live → HTTP (D7 violation fixed): list / access (root + per-department access/me, members displayName), archive / restore / delete, departments + units read / create / rename. Everything else refused with its reason (OD-1/2/3/4/5/6/7/8/9, money modules: no company currency, other model gaps). FA: `CompanySummary.currency` / `fiscalStartMonth`, `Department.budget` / `teams` nullable; `useCompanyFormat(null)` unitless; Expenses footnote hidden without currency.
  - **Messages** `api-messaging-repository.ts` (5/5), `messaging-provider.tsx` live → HTTP (`available` true): conversation list (M1) / detail / participants / lookup (X3) / read / mute / leave / rename (M2) / invite / remove / unread; channel list; messages page / thread / pins / send / edit / delete / hide / moderate / react / pin / report / per-conversation search. Never fabricated: presence hidden, receipts null, mentions 0, no events (`subscribe` silent). Refused: DM / group create (OD-1), media / upload / forward, settings + blocks, meetings + minutes (new genuine gap X1-M: no own meeting member identity), announcements (fields + OD-13).
  - Verification: `tsc` exit 0; eslint on all touched files clean; vitest focused 7 files / 55 tests pass (4 adapter suites, Projects adapter, companies expenses + departments UI, mock-companies). No full suite, no live tests, no Playwright.

- **Remaining mappings run (2026-11-13) — DONE, IMPLEMENTED ≠ LIVE VERIFIED.** Companies: resources (read), KB folders / pages / page / search, corrective respond / appeal / close, attach accept / decline / cancel, reports (headcount + capacity per department), exports history + CSV request (file saved by the Reports screen), audit. Messages: session-user identity (`useSession`; no session → explicit unavailable), attachments + voice upload (staged, sent via create → complete → media message), media timeline + downloads, media list, forward + targets, blocks. Meetings / minutes still refused (X1-M re-verified). Teams: no further frontend-only mappings. FA: `CompanyExport` nullable fields + `file`, `AuditRow.kind` nullable, `useSession({ enabled })`. Checks: tsc exit 0; eslint clean on changed files; vitest company adapter 5/5, messaging adapter 6/6, messages + companies/reports + auth UI 44 pass / 1 skipped.

- **Stabilization run (2026-11-13, contract 863 ops sha256 `58190a88…f0e795`, after SOCIAL-I01) — DONE, IMPLEMENTED ≠ LIVE VERIFIED.**
  - Stage 1: `openapi-p6-messaging.d.ts` regenerated (same 101 paths + `GET /meetings/{id}/access/me` → 102 / 119 ops; purely additive diff). New `src/data/api/api-meetings-repository.ts`, plugged into the existing messaging adapter (`...createApiMeetings(...)`, not rebuilt): meetings list / forCalendar / get / update / rsvp / attach and minutes get / save / submit / approve / requestChanges / finalize / linkTask (Personal). Admission = access/me (403/404 → not shown); RSVP via my own invitation; minutes = immutable versions with fresh row ids (global keys in the backend schema). Refused with reasons: create / invitable / sources (OD-1, M-X4, M-X5), agenda add / toggle and notes (OD-16).
  - Stage 2: Teams (86) and Companies (157) subsets regenerate byte-identical → no new mappings. FA: nullable agenda duration / decision author / meeting notes; approve sends the comment; attach passes the file; `errorText` "Not available yet" for refusals + `reason-required` / `one-reviewer` (en/fa).
  - Stage 3: matrix "Remaining blockers" (A backend M-X4…C-M4, B owner OD-1/4/2–13 + new OD-15…OD-18, C frontend-only). X1-M marked resolved in `BACKEND_REQUIREMENTS.md`.
  - Checks: tsc 0 errors; eslint clean on changed files; vitest meetings fakes 9/9 + messaging adapter + mock messaging + messages UI + catalogue: 5 files / 56 tests pass. Live / Playwright / full suite NOT RUN (instruction).
- **Stabilization run 2 (2026-11-13, contract 864 ops sha256 `022c3121…cdabf`) — DONE, IMPLEMENTED ≠ LIVE VERIFIED.**
  - Types: `openapi-p6-messaging.d.ts` (102 paths / 119 ops) and `openapi-p6-teams.d.ts` (63 / 87, + GET ownership-handovers) regenerated with openapi-typescript 7.8.0 from the existing path sets (purely additive diff); Projects / Companies byte-identical.
  - M-X4 / M-X5: new `src/data/api/api-meeting-sources.ts` (projects / teams / companies + root access/me + root rosters); meetings `sources` (capability `meeting.create`), `invitable` (ACTIVE actors except me), `create` (work sources, `participantActorIds`, Idempotency-Key = clientOpId). Personal create still OD-1. New meeting sheet falls back to the first eligible source; sources / invitable re-read per open.
  - M-A1: new `api-announcements-repository.ts` (list latest PUBLISHED versions, author nullable, pinned, acked, manager ack totals; ack). FA: `Announcement.author` / `audience` nullable, `pinned` flag, `list(workspaceId, kind)`; card hides unserved parts. Composer / remind refused.
  - T-M2: Team `transfer` (unexpired PENDING handover) + `cancelTransfer` (revoke, If-Match). `confirmTransfer` refused (accept is terminal).
  - OD-15…OD-18 applied: MT-01 reduced invitation rows (`meetings.invitations`); OD-16 live agenda proposals (`proposeAgenda` / `decideAgenda`, done null, Notes tab hidden when null); OD-17 one reviewer radio + required approval reason; OD-18 Minutes local draft + explicit Save (Send for review blocked while unsaved). Mock repositories gained only inert stubs (`invitations` → [], proposals → unavailable).
  - Not mapped (documented): T-M3 portfolio (health undefined, cross-space people), C-M4 attach candidates (consumer gated by unserved request model), `{id, actorId}` invite-to-existing-meeting (no UI surface).
  - Checks: tsc 0 errors; eslint clean on 17 changed files; vitest meetings / announcements / team / messaging adapters + mock messaging + messages UI + team settings + i18n catalogue: 8 files / 74 tests pass. Live / Playwright / build / full suite NOT RUN (instruction).

## Phase 1–5 final integration batch (2026-11-14) — IMPLEMENTED ≠ LIVE VERIFIED

Contract: backend `ab37a2c`, 1,045 ops, sha256 `e05f9777…c9a049` (`planner-backend/docs/api/openapi.json`). Coverage table: `API_COVERAGE_MATRIX.md` → "Consolidated coverage"; remaining requirements: `BACKEND_REQUIREMENTS.md` → "Phase 1–5 final status".

- Types: all subsets regenerated from full path prefixes (scratchpad `scripts/subset.mjs`, openapi-typescript 7.8.0) + new `src/api/generated/openapi-p6-personal.d.ts`; 1,043/1,045 typed (health probes excluded). Contract match (scratchpad `scripts/contract-match.mjs`): 523 adapter calls / 426 ops, 0 outside the contract.
- New adapters: `api-brain-dump-repository.ts` (B3, replaces the live-mode mock), `api-team-work-repositories.ts` (TM files, tasks + assignments, presence, activity, recognition, feedback, check-ins, goals, capacity, analytics, invitations, week plans, backlog), `api-company-completion.ts` (settings, unit move, rooms + titles, utilization, goals, invitations), `api-company-finance.ts` (approvals + reject reason, budgets + change requests, reimbursements, payment runs), `api-project-invitations.ts`, `api-retention.ts` (`catalogVersion`). Extended: insights (patterns), teams (settings, members, create, capabilities from real grants + settings flags), companies (KB pages, employee files, capabilities), messaging (create, settings, reports, global search), meetings (minutes fields, busy blocks), announcements (remind).
- Frontend adaptations (no redesign): insight `unavailable` state + nullable unserved stats; team task priority nullable; team settings access switches nullable (rows hidden); Team / Project / Company recipient invitations nullable with generic fallbacks (public-safe list); company currency / fiscal month / retention years nullable; `FileUploadInput.file` + employee pack `file` (screens save streamed bytes); Brain Dump line ids are UUIDs.
- Tests added/updated: brain dump 9, insights 5, team work 9, company closure 5, messaging create 1, meetings minutes, plus stale refusal assertions updated in team / company / messaging / announcements suites.
- Gates (run once at the end): `npm run typecheck` pass · `eslint src` 0 problems · formatting: no formatter configured in the repo (skipped) · `vitest run` 309 files: 296 passed, 12 skipped (env-gated live), **1 failed — pre-existing** `src/styles/logical-css.test.ts` (`src/features/social/activity/poll-screen.tsx:157 -space-x-1.5`, file unchanged vs HEAD); tests 2,293 passed / 1 failed / 12 skipped · `npm run build` pass · contract match 0 mismatches. NOT RUN (instruction): Playwright, visual regression, live tests.

## Company P4 gap closure (2026-11-17) — IMPLEMENTED, LIVE NOT VERIFIED (429)

`openapi-p6-companies.d.ts` regenerated from `planner-backend/docs/api/openapi.json` (sha256 `c5442c60a77ebe6a…`; 236 paths / 296 ops, +53 paths, additive). Connected: `sent-invitations` (CB-3), resource create + `asset-tag` read/write (CB-4), `ownership-handovers` GET list (CB-8), finance `decision-receipts`. Details, remaining gaps and results: `docs/COMPANY_FRONTEND_COMPLETION.md`. Env-gated `api-company-completion.live.test.ts` (one sign-in, 10 req/min) hit `RATE_LIMITED` twice → rerun later after the actor limit resets.

## Social Phase 6 full integration (2026-11-18) — IMPLEMENTED ≠ LIVE VERIFIED
- Batches 1–8 done in one run (foundation, connections / groups, activities, polls / free-busy / activity messaging, ledgers, lending / lost & found, goals, notices / exit / recovery). Matrix: "Social"; decisions + B-S1 in `DECISIONS_AND_BLOCKERS.md`.
- UI: live-only flows in `src/features/social/live/` (`group-live.tsx`, `activity-live.tsx`, `live-routes.tsx`) wired into existing screens; new routes `/social/invitations/[id]`, `/social/recover/[id]`, `/social/activities/[id]/goals`; copy `Social.live` (en + fa). Transport: `ApiHttpError.retryAfter`; `SocialError.reason` / `retryAfter`.
- Gates: `tsc` 0; eslint (social, data, api, routes) 0; vitest focused 9 files / 92 tests (incl. logical-css, now passing). Full suite / Playwright / live NOT RUN.
- Blocker review (2026-11-18): invitation revision now travels with the proof (fixed, tested); X-S3 backend change specified; SOCIAL_GROUP retention = NO_APPROVED_RULE (B-S2); `next build` PASS once.
- Live (Batch 9): blocked by B-S1 / B-S2. Next: apply the 6 migrations via the approved process, start the API, confirm the SOCIAL_GROUP and CONVERSATION catalog policies, then a live smoke per module.

## Next task

Live Test stage (needs authorization): deploy 046–054, load the approved retention catalog, start the backend with CORS for the frontend origin, then run the env-gated `*.live.test.ts` one file at a time with `.env.live.local`. Phase 1–5 module integration is complete (Teams S3, Companies S4, Messages & Meetings S5); next is the cross-module closure of accumulated contract gaps / missing UI controls / live blockers (not started). Design decision: task-category control.

## Git

Branch `integration/backend-864-ops` (HEAD `2f15f2a`); this batch is uncommitted in the working tree (no commit / push by instruction). `docs/Backend-Handoff/openapi.json` (older 845-op copy) is untracked — never commit it or the ZIPs.

## Company frontend C0–C20 (2026-11-12, Mock Mode only)

Owner run: implement design/company C0–C20 in one autonomous run, main session only (no subagents), no commit/push/deploy, no backend changes. Company data = typed mock (`src/data/mock/mock-companies.ts` + `src/fixtures/companies.ts`), served through its own `CompanyDataProvider` / `useCompanyRepository` (`src/data/company-provider.tsx`, lazy singleton fallback) in mock AND live mode — Phase 4 backend integration deferred by the owner. Never touches Personal/Project/Team repositories.

Architecture: `src/data/company-domain.ts` (all C-phase types) · `company-repositories.ts` (spec repo names) · `company-queries.ts` (`useCompany*` reads + generic `useCompanyMutation(id, (repo, cid, vars) => …)`) · `src/features/companies/*` (gate with access states + department scope, page header with scope chip, labels, `useCompanyFormat` exact money) · routes `src/app/(app)/companies/**`. Demo states: `?state=loading|error|offline|unauthenticated|not-available|invite-pending|left|archived|as-owner|as-manager|as-lead|as-member|as-viewer`.

| Phase | Result | Verification |
|---|---|---|
| C0 | Read-only review done (reuse: SignatureCard, FolderTabsCard, MetricTile, PeopleWorkload, CaseFlow, sheet params, DemoStateSwitch) | — |
| C1 CS-01 | Company collection rail, in-company 4-group rail (+approvals badge), switcher Companies row, mobile Overview·Work·(+)·Approvals·More, dept scope chip (popover/sheet), company access states + banners, routes with ComingSoon | nav/shell/messages/feedback tests 209 pass; `mock-companies.test.ts` 9 pass; tsc + eslint clean. Old tests that used Companies as the "planned / flat rail / assistant" example were rewritten for CS-01. |
| C2 CO-00 | `/companies`: pills, invitation strip (Accept/Decline), product cards (role, dept, counts, approvals for me, updated), card menu, empty/archived/left states | `all-companies-screen.test.tsx` 3 pass |
| C3 CO-01 | Overview: portfolio signature card (notch Open portfolio), KPI tiles with sources, Watch banner with source, FolderTabs Departments·Portfolio·Goals·Capacity, budget card (pending as text only), approvals for me (Review → detail), Export (admins), member view | `company-overview-screen.test.tsx` 3 pass; test helper `features/companies/test-utils.tsx` |
| C4 CO-02 | Departments: role=tree (expand/collapse, keyboard, drag or Move… → preview dialog → move, admins, desktop only), Chart view (read-only), department signature card (Edit department / Copy link; outside-department state), Policies here (Mandatory lock · Default override with reason, audited · Optional). Repo `updateDepartment` added | `departments-screen.test.tsx` 3 pass |
| C5 CO-03 | People: dept pills (server counts) → PeopleWorkload (bars only Owner/Org Admin/that dept manager; "All" = dept rows), directory table (filters, search, menu), work-profile signature card (Edit / Copy contact), sealed-file row (Request access, logged; own file link), invitations view. Repo `updateWorkProfile`; `Company.people` copy (count key renamed `peopleCount`) | `people-screen.test.tsx` 3 pass |
| C6 CO-90 | Sheet host `?sheet=company-new · company-invite · department-new · expense-new` (capability-gated). New company (Owner, currency lock note, fiscal start, first departments), invite (verified-only copy, role/dept/position/supervisor), department (parent, manager, inherited-policies line). Expense sheet built here too (receipt first, exact integer amount, I paid / Company card, draft vs submit with receipt policy, changes-requested resubmit) | `company-sheets.test.tsx` 4 pass |
| C7 QA A | Batch A reviewed against CS01/CO00–CO03/CO90 boards (light tokens only, dark via tokens). Full gate: lint 0 errors; full vitest 2111 pass / 5 fail → the 5 were stale expectations of the old Companies placeholder (`pages.test.tsx`, styleguide `navigation-view.test.tsx`) → updated, 27/27 pass; tsc clean | full suite run once |
| C8 CO-04 | Projects & teams: Projects/Teams segmented tables (status, progress, next milestone, risks, budget column for Owner/Org Admin/Dept Mgr, custody), filters incl. Pending attach, pending attach card (Cancel), owner-side custody & privacy preview (per-project consent, Accept → re-auth dialog), Attach existing dialog. New project / New team open `/projects?sheet=project-new` / `/teams?sheet=team-new` — **gap:** those sheets can't preselect company + department yet (Project/Team sheets have no company field in Phase 4 mock; documented, not invented) | `company-work-screen.test.tsx` 3 pass |
| C9 CO-05 | Goals cascade: company → department goals → linked team goals / projects (only openable links), period segmented (Q3 empty in mock), goal signature card (notch Update progress for owner → manual KR dialog; others Open linked work), KR source lines (auto / manual), create goal dialog (company / department level). Repo `createGoal`. Built with shared Progress/StatusChip/SignatureCard (Personal GoalList is bound to the Personal domain) | `company-goals-screen.test.tsx` 2 pass |
| C10 CO-06 | Resources `?tab=equipment·rooms·capacity`: equipment list (status pills, notes, Request per row), request signature card (notch Approve request for the reviewer / Withdraw own / Copy link; conflict + suggested date; Decline with reason), request dialog with conflict suggestion (`findConflict`), Add resource (admins), Rooms day timelines (others = "Busy", Book dialog), Capacity heat table (Jalali month numbers → localized). Repo `addResource`, `bookRoom` | `resources-screen.test.tsx` 3 pass |
| C11 CO-07 | Knowledge `/knowledge[/pageId]`: folder tree (restricted hidden without grant), page reader (product cards, no notch), plain-text editor (same pattern as Personal quick note — no rich editor exists in the repo) saving new versions, version list with paragraph diff + restore-as-new-version, acknowledgement per version with count + one reminder per version, search limited to readable items, new page dialog. Repo `kbCreate`, `kbVersionBody` | `knowledge-screen.test.tsx` 3 pass |
| C12 CO-08 | Expenses: All/Mine/Reimbursements segmented (route to CO-11), status pills, exact tabular amounts, receipt / "missing", visibility (Owner/Org Admin all, Dept Mgr dept, others own), detail signature card (notch Open approval / Edit (draft, changes) → sheet `&expense=id` / Withdraw (pending)), approval timeline, changes-requested banner, budget/personal-finance notes. Sheet from C6 | `expenses-screen.test.tsx` 3 pass |
| C13 CO-09 | Approvals `/approvals[/approvalId]`: For me · I requested · History, inbox rows, approval signature card (notch Approve; Reject / Request changes need a comment; grant-missing / not-allowed errors from the decision-time check; requester-is-approver routing shown; escalation dates), read-only shared CaseFlow per selected item (columns = chain steps of its version, outcome tiles), history table with chain version (admins all, others own), phones = full-screen detail with back | `approvals-screen.test.tsx` 3 pass |
| C14 CO-10 | Budgets: Departments / Projects levels, table (approved·committed bar, budget, approved, committed, variance, pending* separate) with B short form + exact tooltip, company total, budget signature card (notch Request budget change → "Budget change" chain; child project lines, over-line warning, versions, pending change), change dialog | `budgets-screen.test.tsx` 3 pass |
| C15 CO-11 | Reimbursements `/expenses/reimbursements`: To settle (select → Create payment run), payment run signature card (notch Confirm payment, reference required; no money movement), Settled list + confirmed runs, Mine (Not received within 14 days with note; "Record in my finance" = explicit ConfirmDialog → idempotent company mark, then ONE Personal income transaction only on first record; disabled for non-Toman/Rial currencies) | `reimbursements-screen.test.tsx` 2 pass |
| C16 CO-12 | Employee file `/people/[personId]/file`: sealed state without an explicit grant (Owner/Org Admin get none by role) + Request access (logged, employee told), grant line in the header, file signature card (notch Add document for HR grant on desktop / Download file pack, logged), per-doc grant chips, access-log dialog (employee sees it), corrective actions (open with reason + evidence, respond, appeal, close with outcome; no penalties), read-only on phones, every open audited. Repo `downloadPack` | `employee-file-screen.test.tsx` 3 pass |
| C17 CO-13 | Reports `?tab=reports·exports·audit`: six fixed report cards (Open / CSV), report view with source caption + "View as table" switch (expenses by category, approved only), exports list (server-side mock, watermark, 24 h expiry, logged), audit log table with kind filters + CSV export (Owner/Org Admin/Security reviewer); members only portfolio + goals | `reports-screen.test.tsx` 3 pass |
| C18 CO-14 | Settings FolderTabs `?tab=general·policies·chains·roles·lifecycle`: General (currency lock), Policies (segmented level; security stays mandatory), Approval chains (subject pills, published/draft, sequential steps with amount condition + escalation, step dialog, add/remove, draft → Publish vN for new requests only), Roles & access (role counts + special grants add/revoke, time-limited), Lifecycle (Owner: transfer to eligible Org Admin with re-auth, archive confirm, delete with typed name + password + retention holds; Org Admin sees owner-only note). Policies/chain editor read-only on phones. Test helper `asDesktop()` | `company-settings-screen.test.tsx` 4 pass |
| C19 Mobile + FA | Reviewed against COM01 / COM02: bottom bar Overview · Work(«کار») · (+ New expense) · Approvals · More; dept chip opens the sheet on phones; approvals full-screen detail; expense sheet receipt-first with numeric keypad; employee file, chain editor, policies, org-tree editing read-only on phones; rooms timeline mirrors in RTL. Persian money verified `۱۸۰٬۰۰۰٬۰۰۰ تومان`, tiles `۳۸٫۴ میلیارد`; all ICU counts/steps now go through the digits preference (not the locale default) | `expenses-screen.test.tsx` Persian case; company suite 49/49 |
| C20 QA B + C | Batches B/C reviewed against CO04–CO14 boards. Full gate (2026-11-13): `npm run typecheck` PASS · `npm run lint` PASS (0 problems) · `npx vitest run` PASS 284 files / 2148 tests (12 env-gated live skips) · `npm run build` PASS (all /companies routes). Per screen: CS-01 PASS · CO-00 PASS · CO-01 PASS · CO-02 PASS · CO-03 PASS · CO-90 PASS · CO-04 PASS · CO-05 PASS · CO-06 PASS · CO-07 PASS · CO-08 PASS · CO-09 PASS · CO-10 PASS · CO-11 PASS · CO-12 PASS · CO-13 PASS · CO-14 PASS (automated tests + code review against boards). Visual Playwright screenshot comparison: NOT RUN (lean mode; owner reviews UI). | full gate once |

### Company — open items / blockers (do not invent)
- **Backend Phase 4 integrated as far as the 860-op contract allows (2026-11-13)**: live mode uses `api-company-repository.ts` (never the mock); see the matrix "Companies".
- **CO-04 New project / New team**: open the existing Project/Team sheets, which cannot preselect company + department (no company field in those sheets yet).
- **OPEN decisions (DECISIONS.md)** kept as example data only: thresholds 50M / 500M and 3-day escalation, 7-year retention, quarter naming (fixtures say "Q4 1405"), headcount via the same chain engine (implemented as subject "Headcount").
- Knowledge "same editor as Personal notes": the repo has no rich-text editor; pages use the plain-text Textarea pattern of Personal quick notes.
- Q3 / Year goal periods and Q history beyond the portfolio card have no mock data (empty state).
- Removed by CS-01: Companies' old flat "planned" nav and Assistant; the flat expandable rail path in `FloatingRail` is no longer used by any context.

### Next
Owner review of the Company UI in Mock Mode (`/companies`, demo states via `?state=`), then commit. After that: Phase 4 backend integration when authorized.

## Messages & Meetings M0–M18 (2026-11-13, Mock Mode only) — CHECKPOINT

Owner run: design/messages M0–M18 in one run, main session only, no commit/push/deploy, no backend/auth/Shared changes, e2e/Playwright NOT RUN, no live tests.

Architecture: typed mock server `src/data/mock/mock-messaging.ts` (`createMessagingServer().as(userId)` — every rule evaluated per actor and per command), fixtures `src/fixtures/messaging.ts`, `src/data/messaging-{domain,repositories,queries}.ts` + `messaging-provider.tsx` (live API mode → `available=false` → "Messages aren't available yet"; no fabricated receipts / presence / events). UI `src/features/messages/**`; i18n namespace `Msg` (`src/messages/{en,fa}/messaging.json`); AccessState kinds `msg-*`; tokens `--msg-soft/deep/dot` + `[data-scope="messages"]`; routes `/messages`, `/messages/[cid]/[[...panel]]` (thread/[mid] · info), `/messages/{search,settings,meetings,meetings/[id],meetings/[id]/minutes}`, `/{projects|teams|companies}/[id]/channels/[[...rest]]`, `/…/announcements`; global `MessagingSheetHost` in `(app)/layout.tsx` (`?sheet=conversation-new · channel-new&ws= · meeting-new&source=&day=`).

| Phase | Status | Verification |
|---|---|---|
| M0 review | DONE | — |
| M1 MS-01 shell | DONE | header MessagesButton (desktop + 3 mobile headers, ⌘/Ctrl+Shift+M), rail hidden + mobile chrome hidden on /messages, last context kept, `channels` nav item (project/team group 3, company group 4, mentions badge), AccessState msg-*; nav/shell tests updated 234/234 |
| M2 MS-02 | DONE | list (pills All·Direct·Groups·Channels·Meetings), bubbles, day separators, unread line, receipts, voice/image/file, tombstones, outbox client op ids |
| M3 MS-03 | DONE | workspace Channels screen (same component), pinned bar, joined-later note, task cards (restricted), policy flags |
| M4 MS-04 | DONE | toolbar, menu (Shift+F10 / long-press), edit "n h left", delete dialogs from server decision, forward, pin, report, moderation |
| M5 MS-05 | DONE | bounded rich text, mentions (members only), attachments + progress, MediaRecorder voice (feature check, real mime, 2:00 / 10 MB hard stop), offline queue (mock only), link previews off |
| M6 MS-90 | DONE | conversation-new (privacy-preserving lookup, rate limit), channel-new (stricter-only policy) |
| M8 MS-06 | DONE | thread panel, also-send, thread unread |
| M9 MS-07 | DONE | visible-history search, filters, ?m= highlight, device-only history |
| M10 MS-08 | DONE | info panel FolderTabs, settings, policy rows "Set by", block / leave / report, admin add/remove/rename |
| M11 MS-09 | DONE | privacy + notifications + blocked list; link from Personal › Settings › Notifications |
| M13 MT-01 | DONE | meetings list + calendar strips (Personal, Project, Team) with New meeting |
| M14 MT-02 | DONE | meeting-new sheet, meeting page (signature head, RSVP, Agenda·Notes·Files, source channel) |
| M15 MT-03 | DONE | minutes workflow, versions, decisions, explicit Make task via the workspace engine |
| M16 MT-04 | DONE | announcements feed, composer signature card, ack, reminders (1/day) |
| M7 / M12 / M17 QA | DONE | code review against boards (see QA note below); Persian/RTL test added |
| M18 final gate | DONE | `npm run typecheck` PASS · `npm run lint` PASS (0 problems) · `npx vitest run` 285 files pass / 1 fail, 2181 tests pass / 1 fail (12 env-gated skips) — the failure is `habits-screen.test.tsx` (pointer-events under full-suite load; untouched by this run; passes alone 8/8) · `npm run build` PASS (all /messages, /channels, /announcements routes). e2e/axe NOT RUN (owner instruction). Per screen: MS-01…MS-09, MS-90, MT-01…MT-04 PASS (automated tests + code review); visual comparison NOT RUN |

Tests: `src/data/mock/mock-messaging.test.ts` 19/19 (7 delete-policy scenarios + visibility/receipts/meetings/announcements), `src/features/messages/messages-ui.test.tsx` 15/15 (incl. Persian RTL).

NEXT_PHASE: none (M0–M18 DONE) · NEXT_ACTION: owner review of Messages in Mock Mode, then commit; Phase 5 backend integration when authorized.

QA (M7/M12/M17, against MSM01 / MSM02 / MT01 / MT02 / MT04 screenshots): added phone back bar on Messages sub-pages, "from {context}" link back out of /messages, sticky composer, swipe toward inline-end to reply (mirrors in RTL), MT-04 card layout (author row, Pinned chip, ack-required box, big ack count), Persian/RTL test (Persian digits, دیده شد / ویرایش‌شده, my bubbles at inline-end). Visual Playwright comparison NOT RUN (lean mode; owner reviews UI).

### Messages — open items / blockers (do not invent)
- **Backend Phase 5 integrated in part (2026-11-13)**: live mode uses `api-messaging-repository.ts` (conversations + messages); meetings, minutes, announcements, media and settings are refused with reasons (matrix "Messages & Meetings"). No fabricated receipts, presence or events.
- Offline queue is Mock Mode only (tab memory; `?state=offline` demo); no real offline delivery until Phase 5 sync.
- Link previews: only the "off / Allow once" control; no preview fetch exists (server-side only per spec).
- Company meetings: "Make task" is not offered (Companies have no task engine; tasks live in projects/teams). Company has no calendar route, so company meetings are created from /messages/meetings (Belongs to = company).
- Make task assignee uses the messaging person id; the target engine decides (normal Pending/Accepted assignment) and may refuse people who aren't workspace members.
- Mock-only limits: 25 MB for images/files (real limit from server config); voice 2:00 / 10 MB enforced in recorder and mock server.
- OPEN decisions kept open: retention durations, admin export of channel history, group/channel size limits, moderator role naming (UI uses channel admin + workspace admin).
- Demo states: `?state=loading|error|offline|reconnecting` on conversation routes.


## Social frontend (Phase 6, Mock Mode) — run 2026-11-13

Scope: design/social S0–S17 + S16b in one run, main session only, typed mock repositories, no Social API, no commit. Data: `src/data/social-{domain,money,repositories,provider,queries}.ts`, mock server `src/data/mock/mock-social.ts`. UI: `src/features/social/**`, routes `src/app/(app)/social/**`. Copy: `src/messages/{en,fa}/social.json` (namespace `Social`) + Navigation/Shell/Access additions.

| Phase | Status | Notes |
|---|---|---|
| S0 audit | DONE | reuse: PeopleWorkload (statusOnly), Messages engine (`conversations.create` idempotent by clientOpId), DayField, SignatureCard/FolderTabsCard, Personal `useAddTransaction` (Toman only) |
| data layer | DONE | exact integer splits/balances `social-money.ts` (12 tests), mock rules (16 tests) |
| S1 shell | DONE | `social` scope (coral tokens light/dark), home + group rails, switcher section, mobile nav/More, 7 SO-01 access states, live-mode gate (`social-off`) |
| S5 sheets | DONE (code) | group-new, activity-new (templates), connect, expense-propose (+split editor), thing-new, item-lend |

NEXT_PHASE: routes + screens SO-15/02/03/04 → S7… (see table as it grows).
| S2 SO-02 | DONE | connections, requests (accept/ignore/cancel), circles, privacy, signature card (notch Message → DM via Messages), balance between (per currency) |
| S3 SO-03 | DONE | My groups / Discover (preview only), ask-to-join dialog, admin approve/decline, sent requests |
| S4 SO-04 | DONE | next-activity signature card, approved-only balance card, FolderTabs Upcoming·Activity·Lending, people with status dots; Chat route → group conversation (Messages engine, idempotent) |
| S7 SO-05 | DONE | itinerary (multi-day, add item), RSVP signature card (capacity, waitlist, 12 h offer), checklist (claim, → Personal task via useCreateTask + linkTask), people, files, guest/cancelled/past; Going/Maybe projections in Personal calendar (`SocialCalendarProjections` next to Meetings) |
| S8 SO-06 | DONE | date poll (yes / if needed, results-after-vote, pick final = signature notch, organiser only), consent free/busy grid (hatched not-shared, no titles), consent prompt, phone list |
| S10 SO-07 | DONE | group/activity scopes + segmented scope switch, status pills, proposed highlighted & not counted, balance signature card (notch Settle up), everyone table only with aggregate permission, guest note |
| S11 SO-08 | DONE | split editor (5 methods, live sum check, remainder payer-first), approval signature card (approve / edit & approve / reject with reason), edit pending, settled-correction note + adjustment line, history, Personal Finance opt-in (claim → add, release on failure; Toman only) |
| S12 SO-09 | DONE | suggested transfers (mine), record payment signature card, confirm received / not received (note), statuses, no money movement copy, finance opt-in (payer = expense, receiver = income) |
| S13 SO-10 | DONE | things (personal shared / group-owned with keeper), request dialog, loans with two-sided handover/return timeline, loan signature card (notch = due confirmation), issues resolved by both sides, lost & found (claim + mutual confirm), no fines/addresses |
| S14 SO-11 | DONE | albums list + new album, photo grid, multi upload with progress (client + server reject >20 MB), lightbox (prev/next, arrows mirrored in RTL, download original if allowed, remove own/admin), location-stripped note |
| S15 SO-12 | DONE | joined challenges as signature cards (notch Log progress), open challenges, join/leave, manual entries only, group total bar, owner toggle for A–Z individual totals (no ranks), new challenge |
| S16 SO-14 | DONE | FolderTabs General·Members·Leave (?tab=), settings incl. approvers/balances/originals/currency lock, owner-only visibility, leave checklist (balance, things, photos + remove option), owner must transfer first, delete only when settled |
| S16b SO-15 | DONE | home: next-activity signature card / Plan something, coming up (30 days), needs you (one action each), per-currency balances, groups with unread, first-use state |
| S16b SO-16 | DONE | /social/activities + group Activities (prefilled New activity), filters, List / Calendar (Saturday-first 5-week social layer, Friday red) |
| S16b SO-17 | DONE | per-scope rows (own currency, left-group rows not linked), per-currency totals signature card (notch Settle up → busiest scope), waiting for you, settled payments + finance opt-in |
| S16b SO-18 | DONE | my things (share with groups, lend to a connection), lent out / borrowed with SO-10 loan card, lost & found across groups |
| S16b SO-19 | DONE | PeopleWorkload statusOnly "Who's around", Members / Requests / Invited tabs, member signature card (notch Message; self = Set status), owner role changes, admin remove, opt-in status dialog (clear after) |
| S6 / S9 / S17 QA | DONE (code review) | reviewed against SO04/SO05/SO07 screenshots + SPEC rules; mobile = bottom sheets, phone free/busy list, RTL money sign after number, Jalali dates, Friday red in Social calendar. Visual/Playwright comparison NOT RUN (lean mode) |

### Social — verification (2026-11-13)
- `npm run typecheck` PASS · `npm run lint` PASS (0 problems) · `npm run build` PASS (26 /social routes).
- Focused vitest: `social-money` 12, `mock-social` 16, `social-ui` 9 (home, privacy/discover, gate states, approved-only balance, approve flow, waitlist, Persian RTL totals) + affected areas (navigation, shell, calendar, messages, messages catalogue, fixtures, styleguide, design-system): 63 + styleguide/design-system files, 681 tests, all pass. Full suite / e2e / live NOT RUN (owner instruction).
- Existing tests updated only for the approved 5th context (counts, order, End key, Social fully routed) and `fixtures.test` (task scope ≠ Social colour scope). Test setup gained a `useParams` mock (`setMockParams`).
- Touched outside Social: scope tokens (`design-extensions.css`, `tokens.css`, `globals.css`, `colors.ts`), nav (`types.ts`, `contexts.ts`, `paths.ts`), shell (rail, switcher, mobile nav, assistant guard), `access-state.tsx` (+7 social kinds), Personal calendar (+`SocialCalendarProjections`), Messages fixture (Social people + Phase-6 placeholder connections so DMs/group chat work).

### Social — open items / gaps (do not invent)
- No Social backend: live API mode shows `social-off`; all data from `mock-social.ts`. Phase 6 API types not generated/integrated.
- Activity guests get only their activity (+ its chat/expenses); group pages (incl. SO-10 lending, which the table allows for guests) stay gated — stricter by choice.
- Activity chat = a Messages group conversation created on demand (idempotent clientOpId); no dedicated activity channel type in the Phase 5 engine.
- SO-05 Files tab is a read-only list (PJ-10 Files component not wired); receipts/photos keep name+size only (mock object URLs for previews).
- Polls: date/time poll interactive; single/multiple choice shown as documented types only. Free/busy "always / per circle" stays OPEN (DECISIONS).
- SO-16 Calendar view is a Social-only 5-week grid (not the Personal calendar component); Personal calendar shows Going/Maybe as a projection list.
- Weekly recurrence: next occurrence only (RSVP per occurrence not modelled beyond that).
- Personal Finance opt-in only for Toman scopes (Personal Finance is Toman-only).
- OPEN decisions untouched: group size limits, album quota, guests proposing in group-owned activities (allowed when participating).

NEXT_PHASE: none (S0–S17 + S16b DONE in Mock Mode) · Social API integration DONE for P6-01 (see below).

### Social API integration + frontend gaps (2026-11-13, session 2)
- Contract: `planner-backend/docs/api/openapi.json` (860 ops, sha256 `2373647c…`); Social ops identical to the P6-01 handoff (0 changed). Types: `src/api/generated/openapi-p6-social.d.ts` (30 paths / 40 ops; filtered subset + pruned components, openapi-typescript 7.8.0).
- Live adapter `src/data/api/api-social-repository.ts` (connections, discovery, privacy, blocks, circles, groups, discover, join requests, invitations, memberships, handover start, settings name/description/discoverable, composed needs-you); everything else refused with the exact reason. Provider: session user → adapter; no session → unavailable. Matrix: "Social".
- Domain honesty: unserved fields became nullable (group topic / currency / myRole / memberCount, preview topic / size, member role / joinedAt, connection sharedGroups / mutualGroups, join-request time); screens show "—" / "not shown" / "Not available yet", never invented values. New `SocialError` code `unsupported`, `queryGate` + `SocialUnsupported` in `social-ui.tsx`.
- Frontend-only (Mock Mode): activity Files = PJ-10 `FilesView` via its scope seam (`FilesScope.scope` + "social"; mock `files` repo: versions, blocked size/type, attendees upload); interactive single- and multiple-choice polls (one / many "yes", anonymous counts-only, results-after-vote, organiser close; Pick final date stays date-only); Social calendar view now uses the Personal calendar's `monthGridOf` (Jalali/Gregorian, planner week + weekend) — the Personal `MonthView` itself is not reused (it is bound to Personal URL params, quick-add and task layers). Guest restrictions unchanged; Personal Finance still explicit, idempotent, Toman-only.
- Verification: `tsc` 0 errors; eslint (social, data, projects/files) 0 problems; vitest focused 60/60 (money 12, mock 18, adapter fakes 9, social UI 9, Files + teams files, messages catalogue). Live tests / Playwright / full suite NOT RUN (instruction).
- Backend gaps (need backend work, not frontend): X-S1 display names on connections / join requests / memberships; X-S2 caller membership + role per group (access/me) — blocks leave, role-gated UI; OD-1 retentionPolicyVersion for group create and DMs; P6-02 (activities, RSVP, polls, free/busy, checklists, files), P6-03 (expenses, balances, settlements), P6-04 (lending, lost & found), P6-05 (albums, challenges), P6-06 (activity log, exit checklist); group chat integration; group topic / size / currency; own join-request list; invitation list.
- Owner decisions still open: group size limits, album quota, who sees free/busy "always", guests proposing in group-owned activities, privacy option "people in my groups" (no backend support), retentionPolicyVersion value (OD-1).

NEXT_ACTION: owner review; live verification needs `API_LIVE_*` credentials and the backend P6-02…P6-06 work above.
| Social API (Stage 1) | DONE | `api-social-repository.ts` over P6-01 subset `openapi-p6-social.d.ts` (30 paths / 40 ops); provider live wiring; contract fakes 9/9; docs pending (matrix) |

## Project Update (design/project-update, PROMPTS ۲۲ / D20) — 2026-11-13 — COMPLETE (uncommitted)

Scope of the package: only PJ-06 Flow (CaseFlow) and the PJ-08 mock fix (README "Update 10 Nov"); every other Projects screen is unchanged. Mock + Live adapters untouched.

- `src/components/context/case-flow.tsx` (shared, reused — not rebuilt): + optional column `empty` placeholder, + `onPersonSelect`/`selectedPersonId` (notch avatar = pressed toggle button), Done tiles carry `data-flow-row` so dependency lines can end on them, connectors always run start→end side, measure commits only geometry changes (no render loop). Teams TM-02 / Companies unchanged in behaviour. `caseFlow.json` + `filterPerson` (en/fa).
- `src/features/projects/flow/flow-model.ts` (new, pure): filter (`?flow=all|mine|<milestoneId>`, default nearest at-risk milestone else All), columns = workflow statuses except Done/Blocked/Canceled (Blocked rows sit in the first active column), links = `blockedBy` (solid = upstream done, dashed = waiting), outcomes = Done (most recent highlighted) + milestone tile, people = project members with badges (`?person=` filters rows).
- `project-flow-screen.tsx`: pills + CaseFlow (rows → task drawer intercept; + → List `view=unassigned` only with `assignTasks`; actions Open in List · Copy link · Calendar), then a "Workflow" label over the existing graph + accessible table. `ProjectTasks.caseFlow.*` (en/fa).
- Fixture `src/fixtures/project-work.ts`: "Search UI" done task replaced by "3DS verification" (done, Mehran, milestone payment-go-live, completed on the build date 2026-10-12 because the mock clock is 2026-10-13 — the board's "2 Aban" would be a future completion); Checkout flow linked to Payment go-live; milestone `tasksLeft` 3 → shows 1 of 4.
- Live: milestones repo is unavailable in live → no milestone pills there (All / My tasks only); "My tasks" uses the server `mine` view (no client guess of the current user), so it shows no Done tiles.
- Verified: `tsc` clean; eslint clean on touched files; vitest projects + project mocks + teams work + companies approvals + case-flow + messages: 44 files / 213 tests pass. No e2e / build / visual QA (lean mode).

NEXT_ACTION: owner visual review of /projects/website-redesign/flow (light/dark, fa, 390); then commit.

## Personal closure — Session 1 of 5 (2026-11-14) — IMPLEMENTED, NOT LIVE VERIFIED

Contract `planner-backend/docs/api/openapi.json` 1,045 ops, sha256 `e05f9777…c9a049` (unchanged). Contract match: 539 calls / 440 distinct ops, 0 not in the contract (scratchpad `contract-match.mjs`). Rows: `API_COVERAGE_MATRIX.md` → "Consolidated coverage" (Personal).

- **Task category (P06)**: `TASK_CATEGORIES` / `TaskCategory` in `domain.ts` (`EstimateCategory` = alias), `Task.category` (undefined = not loaded), `TaskPatch.category`, `PartialField` "category". Live: `GET /tasks/{id}/category` with the detail (non-fatal), `PUT` If-Match = quoted Task revision (bumps it; cache refreshed), 409 → resend once. Mock: detail reports `category: null` for Personal tasks; non-Personal patch → invalid. UI: one Category property row (menu: four values + None) only for `scope === "personal"`; en/fa labels reuse the Insights wording.
- **Task Activity**: `GET /tasks/{id}/history` → created / priority / completed / reopened (`TaskActivity` + 2 kinds, en/fa).
- **Goals**: linked habits read (`GET /goals/{id}/links/habits`).
- **Finance live 400 explained**: ledger refuses `occurredAt` later than now; adapter pre-checks (invalid, no request). Live re-run of `api-finance.live.test.ts` must use a past time.
- **Live mode mock leak closed**: tasks `listAreas` no longer returns mock areas.
- **Not changed, documented**: Focus server sessions (BLOCKED — contract, see matrix), capacity / rollover / weeks (NA — decided), NA surfaces list.
- Gates: `tsc` 0; eslint (touched files) 0; vitest Personal (`src/data`, Personal features, messages, api) 139 files / 1,231 passed / 11 skipped (env-gated live); `npm run build` pass. No Playwright / live tests (instruction).

NEXT_ACTION: owner review of the P06 Category row (light/dark, fa, 390); live re-run of Personal (`set -a; . ./.env.live.local; set +a`) incl. Finance, Insights, Weekly review, category; then Session 2.

## Projects closure — Session 2 of 5 (2026-11-14) — IMPLEMENTED, NOT LIVE VERIFIED

Contract `planner-backend/docs/api/openapi.json` 1,045 ops, sha256 `e05f9777…c9a049` (unchanged; backend read only). Rows: `API_COVERAGE_MATRIX.md` → Consolidated coverage ("Projects · … S2") and the updated R1/R3, R4, R12 rows.

- **Create (PJ-90)**: `api-project-create-repository.ts` — catalog policy → `POST /projects` → `PATCH …/metadata` {key, startDate, endDate} → summary. After the POST any failure = `ProjectCreatePartialError` (seam, `project-repositories.ts`): sheet toasts the exact outcome and opens Settings (no resubmit). Refused before a request: non-Blank template, team owner. Keys: no server uniqueness → available when well-formed. Undo refused (password). Sheet now shows generic / unavailable errors (was silent).
- **Invitations**: `api-project-member-invites.ts` (send per email via the space, proof dropped; partial = unsent emails kept in the sheet; cancel = revoke + If-Match). Recipient decline with a note → refused `decline-note` (toast). Directory invitation count from `/project-invitations`.
- **Task detail**: comments + READY files from `content/TASK/{id}/…`.
- **Files (PJ-10)**: `api-project-files-repository.ts` (real bytes to `complete`, download, cancel). Shared files screen toasts refused / failed uploads (Teams too).
- **Phases / milestones lists**: `api-project-milestones-repository.ts`; domain nullable (phase dates / progress / behind, milestone due / phase / tasksLeft) + null-safe UI. **Live hang fixed** on Tasks, Board, Task detail, Overview, Timeline. Unavailable states (no endless spinner): Members pending + guests, PJ-08, Risks, Settings → Access, Overview tabs.
- Still BLOCKED (B/P/F, unchanged rationale): health status, PJ-08 rows, risks register, workload, reports, project activity, workflow drafts, access toggles, task delete / order / subtasks, revert accept / remind, grants, resend, folders / versions.
- Gates: `tsc` 0; eslint touched Project scope 0; vitest Projects (api/mock/features/case-flow) 46 files / 229 passed; data + Teams + Companies + messages 101 files / 641 passed / 10 skipped (env-gated live); contract match (scratchpad `contract-match.mjs`) 522 calls / 421 ops, 0 outside the contract; `npm run build` pass. No Playwright / live tests (instruction).

NEXT_ACTION: owner review of the new error / unavailable states (en/fa, RTL, 390) and the PJ-90 partial path; live run of Projects after the environment steps (migrations, retention catalog, CORS, credentials); then Session 3.

## Teams closure — Session 3 of 5 (2026-11-14) — IMPLEMENTED, NOT LIVE VERIFIED

Contract `planner-backend/docs/api/openapi.json` 1,045 ops, sha256 `e05f9777…c9a049` (backend `ab37a2c`, read only). Rows: `API_COVERAGE_MATRIX.md` → Consolidated coverage ("… S3"); gaps: `BACKEND_REQUIREMENTS.md` → "Teams — Session 3 confirmed contract gaps" (TB-1…TB-8).

- New `src/data/api/api-team-schedule-repositories.ts` (wired in `api-team-repositories.ts`): `teamEvents` (TM-03 meetings + invitations / RSVP, approved time off, own time-off request, edit via calendar event PATCH), `teamCalendar.overlays` (task-due layer; the old refusal put the whole Team calendar in its error state), `teamSprints` (TM-05 current / start / complete / reviews over SPRINT plans, summary, points, carry-over, capacity summary), `teams.projects` (TM-06 portfolio = active links ∩ Projects access gate, reusing `createApiProjectDirectory().access`; common members from `project-summaries`). Module `projects` enabled in live.
- Frontend adaptations (no redesign): `TeamProjectLink.health` nullable (Unknown, owner decision 1), portfolio `startDate` / `endDate` nullable (timeline bar hidden), `TeamAgendaItem.minutes` nullable (hidden), sprint `capacity` nullable ("—" via `useEstimate`); risk filter ignores Unknown health.
- Decisions: event link stored as the event description (API has no URL field); invitations go to every other ACTIVE member, expiry = event end capped at the 7-day server limit (best effort, the card shows actual invitees); time off shows on the calendar only when APPROVED; first sprint 14 days (SPEC TM-05), later = previous sprint length; health from `project-summaries` not shown (D9 manual health).
- Still refused (B): RSVP maybe, capacity template, member move, pending-invite email / resend, link request, points burndown / capacity, project event layer, revert accept, T5 read-through. D (no approved UI): time-off approve / reject / cancel / history, event cancel.
- Gates: `tsc` 0; eslint touched files 0; vitest Team (api / mock / features) 25 files / 145 passed (new suite 9); contract match of all Team adapters 148 calls / 106 ops, 0 outside the contract; `npm run build` pass. No Playwright / live tests (instruction). Contract-fake tests are not live evidence.

NEXT_ACTION: owner review of the Team calendar (events / time off), sprint and portfolio screens in live mode after the environment steps (migrations 046–054, retention catalog, CORS, credentials, Shared activation); then Session 4.

### Teams final gap closure — S3b (2026-11-14) — IMPLEMENTED, NOT LIVE VERIFIED

Owner authorized minimal UI for time-off management and event cancel (same contract, sha256 `e05f9777…`).
- Seam: `TeamEventDetail.can.cancel`; `TeamEventRepository.cancel / timeOff / decideTimeOff / cancelTimeOff / timeOffHistory`; domain `TeamTimeOffRequest`, `TeamTimeOffHistoryEntry`. Hooks `useTeamTimeOff`, `useTeamTimeOffHistory`, `useTeamTimeOffActions`, `useTeamEventActions().cancel` (all refresh time-off + events + calendar on settle).
- Live (`api-team-schedule-repositories.ts`): time-off list (all states), decision APPROVE / REJECT + optional note, cancel, history; If-Match = revision last read (unread → not-found, 409 → conflict). Event cancel = GET event (not ACTIVE / revision changed → conflict, no DELETE) → DELETE If-Match; only non-recurring meetings with `work.manage`; ref forgotten after success (no double DELETE).
- Mock (`mock-teams.ts`): time-off request store (design: my pending "Family visit"; mobile: Kian pending); own time off now creates a PENDING request (no calendar absence until approved); approve adds absences, cancel removes them; Lead+ decides others', requester cancels own; Viewers see only their own.
- UI: `features/teams/calendar/team-time-off-panel.tsx` (Utility card under the event card: state chip with icon, reason / decision note, Approve / Reject (dialog, optional note) / Cancel request (confirm) / History) ; event card "Cancel event" (confirm, conflict text). Hint text updated ("shows once a Lead approves it"). en/fa `TeamCal.cancelEvent.*`, `TeamCal.timeOffRequests.*`.
- Verified (frontend only): invitations send / revoke / accept / decline / proof, member role / remove, assignment accept / decline / remove, ownership handover, capacity / plans / backlog / points / goals are wired; remaining refusals = TB-1…TB-8 (re-verified, `BACKEND_REQUIREMENTS.md`, none blocks a core workflow).
- Gates: tsc 0; eslint changed files 0; vitest Team (api / mock / features) 25 files / 154 passed (+5 adapter, +4 UI); i18n catalogue 7/7; contract match Team adapters 154 calls / 110 ops, 0 outside; `npm run build` pass. No Playwright / live tests (instruction).

NEXT_ACTION: final Live Test of Teams after the environment steps (migrations, retention catalog, CORS, credentials, Shared activation).

## Companies closure — Session 4 of 5 (2026-11-14) — IMPLEMENTED, NOT LIVE VERIFIED

Contract `planner-backend/docs/api/openapi.json` 1,045 ops, sha256 `e05f9777…c9a049` (backend `ab37a2c`, read only). Rows: `API_COVERAGE_MATRIX.md` → "Company · S4"; gaps: `BACKEND_REQUIREMENTS.md` → "Companies — Session 4" (CB-1…CB-8).

- New `src/data/api/api-company-operations.ts` (wired in `api-company-repository.ts`): overview (`reports/kpis` company / department + per department, `association-summaries`, `reports/finance` budget card, approvals for me), staff (`directory` + `staff-profiles`) and work-profile edit (profile PATCH + `work-details`), projects / teams (summaries + `reports/portfolio`), attach candidates + request (POST `associations`), attach requests list, resource requests (create / withdraw), invitations by email (proof dropped).
- `api-company-finance.ts`: expenses list / draft / edit / submit (`workflow-submit` with the PUBLISHED EXPENSE version) / withdraw (`cancel`), receipt bytes; partial success → `saved-as-draft`. Fixed: payment runs were overridden by stale refusals; budget-change / confirm-run looked up a fresh instance's scope cache.
- `api-company-completion.ts`: settings grants from `employee-grants`, `setGrant` (Owner; always expiring; no self-grant) / revoke, `requestTransfer` = `ownership-handovers` (eligible Org Admin; no password in the contract; pending only in-session — CB-8).
- `api-company-repository.ts`: KB page create (document → page version → publish), employee document upload (bytes, READY only), `canAddDocument` from the server; capabilities from real grants (people = `directory.read`, invite = `invitation.member`, work profile = `staff.manage`, KB = `knowledge.manage`, all expenses / budget card = `finance.manage`, expenses + resource requests = non-viewer, attach = Owner / Org Admin).
- Frontend adaptations (no redesign): nullable unserved overview / staff / work figures shown as "—" or an unavailable line (en/fa); expense receipt and employee document keep the picked `File`; error alerts in attach / KB create / add document dialogs; candidate label skips an empty owner.
- Resource approvals (follow-up, same session): resource requests join the Approvals inbox (subject "resources"); steps are role-based (`ApprovalStepState.roles`, label = role names), `Approval.chainVersion` nullable (resource workflows have no version number; inbox copy without "vN", en/fa); approve / reject via `resource-requests/{id}/decision` with the request revision as If-Match; reject needs a reason; finance approvals untouched. Tests: approve + reject suites (11 in `api-company-operations.test.ts`); Company tests 21 files / 86 passed; contract match 120 calls / 107 ops, 0 outside; tsc / eslint / build pass.
- Gates: `tsc` 0; eslint (15 touched files) 0; vitest Company (features + mock + adapters) 20 files / 77 passed, new suite 9; `messages.test.ts` 7 passed; contract match of the 4 Company adapters 114 calls / 104 ops, 0 outside the contract (scratchpad `contract-company.cjs`); `npm run build` pass. No Playwright / live tests (instruction). Contract-fake tests are not live evidence.

NEXT_ACTION: owner review of the new live states (overview "—" figures, expenses draft-only toast, staff edit) in en/fa / RTL / 390; decide resource-request decisions in the inbox and CB-1…CB-8; live run after migrations, COMPANY retention policy, CORS, credentials, Shared activation; then Session 5.

## Messages & Meetings closure — Session 5 of 5 (2026-11-14) — IMPLEMENTED, NOT LIVE VERIFIED

Contract `planner-backend/docs/api/openapi.json` 1,045 ops, sha256 `e05f9777…c9a049` (backend `ab37a2c`, read only). Rows: `API_COVERAGE_MATRIX.md` → "Messages & Meetings · S5" + the "Messages & Meetings" table; gaps: `BACKEND_REQUIREMENTS.md` → "Messages & Meetings — Session 5" (MB-1…MB-4).

- Announcements (`api-announcements-repository.ts`): `access(workspaceId, kind)` from root access/me (Team / Company `announcement.publish`, Project `meeting.create` = same server rule) → composer shown with one audience (whole workspace); `publish` = create → DRAFT version → publish ALL (If-Match draft revision, Idempotency-Key per step, ids + keys kept per clientOpId so a retry replays); schedule / pin days / subsets refused before any write. Remind now reachable (`canRemind` = manager totals readable ∧ pending > 0; was hard-coded false). Seam: `AnnouncementRepository.access(workspaceId, kind?)`, `useAnnouncementAccess(id, kind)`.
- Messaging (`api-messaging-repository.ts`): unread mentions = `/conversations/{id}/mentions` after `progress.readThrough` (list rows + `workspaceMentions` rail badge; only asked when a conversation has unread messages); receipts on my latest 20 visible messages from `…/messages/{id}/receipts` (direct: seen / delivered / sent; groups / channels never "seen"; not sharing → none).
- Meetings (`api-meetings-repository.ts`): Personal meetings — `sources` lists Personal first; create = INDEPENDENT + catalog MEETING policy (`catalogVersion`, new dep `retention`); organiser only (MB-4). `WorkSources.capabilities(kind, id)` added in `api-meeting-sources.ts`.
- Still blocked (B): channel create / Add people (MB-1), global settings (MB-3), announcement schedule / pin end / subsets (MB-2), Personal invitees (MB-4), OD-16 agenda fields. C: OD-1 catalog, migrations, CORS, credentials, Shared activation. D: listed in `BACKEND_REQUIREMENTS.md`.
- Gates: `tsc` 0; eslint (11 touched files) 0; vitest meetings / messaging / announcements adapters + mock messaging + Messages UI + team schedule: 6 files / 72 passed; contract match of the 4 Messages / Meetings adapters 91 calls / 78 ops, 0 outside the contract; `npm run build` pass. No Playwright / live tests (instruction). Contract-fake tests are not live evidence.

NEXT_ACTION: owner review of the live composer (whole-workspace only; pin / schedule toasts "Not available yet"), Personal meeting sheet (no invitees), receipts / mention badges; decide MB-1…MB-4; then the cross-module closure stage and the authorized Live Test run.

## Personal gap closure — Phase 1–5 (2026-11-14) — IMPLEMENTED, NOT LIVE VERIFIED

Contract `planner-backend/docs/api/openapi.json` 1,045 ops, sha256 `e05f9777…c9a049` (backend `ab37a2c`, read only). Owner approved the UI for these features. Rows: `API_COVERAGE_MATRIX.md` → "Personal gap closure"; gaps: `BACKEND_REQUIREMENTS.md` → "Personal gap closure" (PR-1…PR-3).

- Seam: `src/data/personal-services.ts` (6 repositories on `Repositories`: notifications, reminders, routines, taskFiles, bills, financeReports), hooks `src/data/personal-services-queries.ts`, mock `src/data/mock/mock-personal-services.ts` (in-memory; the inbox stays empty — nothing fabricated), live adapters `src/data/api/api-{notifications,reminders,routines,task-files,bills}-repository.ts` wired in `provider.tsx`. Exact decimal strings: `src/lib/locale/decimal.ts`.
- UI (existing components, no new pages): bell popover = the inbox (`components/shell/notifications-popover.tsx`); `src/features/personal-services/*` — reminder dialog + list (Task detail › Reminders tab, Settings › Notifications), notification preferences + push devices (Settings › Notifications), task Files tab, Habits › Routines card, Finance › Bills and Reports tabs (`FINANCE_TABS` + `bills`, `reports`; empty month links to both), Settings › Data: account export, finance-export link, staged deletion (`features/auth/account-lifecycle-api.ts`). Strings: new `Services` namespace (en / fa).
- Classification: Notifications, Reminders, Routines (no schedule — PR-1), Bills, Reports, Files (task attachments only — the contract has no drive / folders / versions), Export (finance CSV / JSON + complete account export) = IMPLEMENTED; Account deletion = IMPLEMENTED, ENVIRONMENT BLOCKED until `NEXT_PUBLIC_ERASURE_POLICY_VERSION` (PR-2); push subscribe = needs a service worker (environment / frontend infra).
- Focus and Capacity unchanged (no file under `features/focus`, `api-focus.ts`, My Day capacity touched).
- Gates: `tsc` 0; eslint touched files 0; vitest new suites 4 files / 31 tests (`api-personal-services.test.ts` 19, `decimal.test.ts` 3, `personal-services-ui.test.tsx` 5, `account-lifecycle-api.test.ts` 4); Personal scope 209 files / 1,850 passed, 11 skipped (env-gated live); contract match of the new adapters 53 calls / 46 ops, 0 outside the canonical contract, 0 schema differences against the generated types (`frontend-handoff/openapi.json`); `npm run build` pass. No Playwright / live tests (instruction).

NEXT_ACTION: owner review of the bell inbox, reminder dialog, Finance Bills / Reports, Settings Notifications / Data (en / fa, RTL, 390, dark); set `NEXT_PUBLIC_ERASURE_POLICY_VERSION` for the target environment; decide PR-1…PR-3; then the authorized Live Test run.

## Projects final gap closure — Phase 1–5 (2026-11-14) — IMPLEMENTED, NOT LIVE VERIFIED

Contract `planner-backend/docs/api/openapi.json` 1,045 ops, sha256 `e05f9777…c9a049` (backend `ab37a2c`, read only). Owner authorized small UI corrections. Rows: `API_COVERAGE_MATRIX.md` → "… — final"; gaps: `BACKEND_REQUIREMENTS.md` → "Projects final gap closure" (PB-1…PB-17).

- New: `api-project-work-insights.ts` (workload `byPeriod / byWeek / week`, analytics `summary` — shared pure `computeWorkloadGrid` / `computeAnalytics` over `loadProjectTasks`, which now also returns `starts`), `api-project-risks-repository.ts` (register list / get / history / edit), `settings-role-policy.tsx` (Access = role × capability matrix; seam `settings.rolePolicy? / setRolePolicy?`, hooks `useRolePolicy / useSetRolePolicy`, domain `ProjectRolePolicy`, `withinPolicyCeiling`).
- Changed: milestones adapter (PJ-08 rows via shared `computePhaseRows / computeMilestoneRows`, rename, phase order); create (`limits`, `attemptId`; sheet disables templates / team owner, no Undo in live); capabilities (`uploadFile` fixed, risk edit = `work.manage`, `editAccess` = `policy.publish`); domain `WorkloadEntry.capacity` and `ProjectRisk.code` nullable (team load, reassign sheet, risk detail null-safe; refused risk comments / history show "not available"); canceled tasks carry no load / are not overdue in the shared compute functions.
- Still refused (precise reasons in code + PB table): task delete / order / subtasks, revert accept / remind, pending invitations / resend, decline note, guest grants, workflow drafts, activity, health, risk close / convert / checklist / comments / probability, folders / versions, capacity edit, critical path / overlaps, CSV undo, owner confirm-transfer.
- Gates: `tsc` 0; eslint on the 24 touched files 0; vitest Projects scope 45 files / 233 passed (incl. new `api-project-gap-closure.test.ts` 7, milestones 3, create +1); Teams + messages + styles 23 files: 140 passed, 1 failed = pre-existing `logical-css` (`social/activity/poll-screen.tsx:157`, untouched); contract match 680 calls / 537 ops, 0 outside the contract; `npm run build` pass. No Playwright / live tests (instruction). Contract-fake tests are not live evidence.

NEXT_ACTION: owner review of Settings → Access matrix, live Risks / Workload / Analytics / Milestones (en / fa, RTL, 390, dark); decide PB-13 (probability bands) and PB-14 (weekly capacity spread); backend PB-1 + PB-2; then the authorized Live Test run (migrations 046–054, retention catalog, CORS, credentials, Shared activation).

## Company final gap closure — Phase 1–5 (2026-11-14) — IMPLEMENTED, NOT LIVE VERIFIED

Contract `planner-backend/docs/api/openapi.json` 1,045 ops, sha256 `e05f9777…` (read only). Rows: `API_COVERAGE_MATRIX.md` → "Company · gap closure"; gaps: `BACKEND_REQUIREMENTS.md` → CB table (updated).

- Seam: `CompanyRepository` + `previewTransfer`, `transferEmployee`, `notifications`, `readNotification`, `caseReviewers`; `openCorrective` takes `reviewerId`; `pendingInvites` email nullable; domain `DepartmentTransferPreview`, `CompanyNotification`, `CompanyCapabilities.transferStaff`, `CompanySettings.transferReauth`. Hooks `useTransferPreview` (own key outside the company scope, no retry), `useCompanyNotifications` (60 s poll), `useReadCompanyNotification`, `useCaseReviewers`. Mock implements all (no seeded notifications).
- Live (`api-company-operations.ts`, `api-company-repository.ts`, `api-company-completion.ts`): department-transfers preview / create, notifications per context + read, invitations list, employee-case create; staff rows keyed by actor across contexts.
- UI: bell (`components/shell/notifications-popover.tsx`) "This company" section on company routes; People work-profile card → Department row + Move dialog (permission-gated, preview, blockers, conflict); employee file → reviewer select; Settings lifecycle hides the unchecked password in live. Strings `Company.people.transfer`, `Company.notifications`, `Company.file.open.*`, `people.invitations.noEmail`, `settings.lifecycle.transferFailed` (en / fa).
- Gates: `tsc` 0; eslint 16 touched files 0; vitest Company + adapters + shell + personal-services 27 files / 172 passed (new `api-company-gap-closure.test.ts` 9, People +2, employee file +1, bell +2); contract match 125 calls / 112 ops, 0 outside; `npm run build` pass. No Playwright / live tests.

NEXT_ACTION: owner review (People Move dialog, bell company section, corrective reviewer, en / fa / RTL / 390 / dark); backend CB-3 email, CB-4, CB-6, CB-8 list, CB-1 / CB-2 / CB-7 owner decisions; Live Test after migrations 046–054, COMPANY retention policy (operator), CORS, credentials, Shared activation.

## Messages & Meetings final gap closure (2026-11-14) — IMPLEMENTED, NOT LIVE VERIFIED

Contract `planner-backend/docs/api/openapi.json` 1,045 ops, sha256 `e05f9777…c9a049` (read only). Rows: `API_COVERAGE_MATRIX.md` → "final gap closure" rows; gaps: `BACKEND_REQUIREMENTS.md` → "Messages & Meetings — final gap closure reconciliation" (MB-1…MB-4, OD-16 re-verified, still open).

- Seam (`messaging-repositories.ts`): `conversations.invitations / respondInvitation / notices / readNotice`, `meetings.download`, `minutes.withdraw` + `Minutes.can.withdraw`, `announcements.reminders / readReminder`; domain `ConversationInvitation`, `MessagingNotice`, `AnnouncementReminder`. Hooks `useConversationInvitations`, `useMessagingNotices` (60 s poll). Mock: empty inboxes (nothing fabricated), download → unavailable (no stored bytes), withdraw = real transition.
- Live: `api-messaging-repository.ts` (`/conversation-invitations` list / accept / decline, If-Match revision; `/messaging-notifications` list / read), `api-meetings-repository.ts` (attachment READY check → streamed download; withdraw with If-Match + Idempotency-Key, FINAL / DRAFT refused before a request), `api-announcements-repository.ts` (`/announcement-reminders` + authorised title / source reads).
- UI (no new pages): conversation list → Invitations section (Accept opens the conversation; revoked / expired → "no longer available"); bell → Messages section (shared shell; badge includes it; Personal inbox untouched); meeting Files tab → Download per uploaded file; Minutes Review panel → "Withdraw to Draft" + confirm. `errorText` now maps forbidden / not-found / conflict. Strings `Msg.invitations`, `Msg.notices`, `Msg.minutes.withdraw*`, `Msg.meeting.download*`, `Msg.errors.{forbidden,notFound,conflict}` (en / fa).
- Gates: `tsc` 0; eslint 16 touched files 0; vitest messaging / meetings / announcements adapters + mock messaging + Messages UI + bell: 8 files / 88 passed (new `api-messaging-gap-closure.test.ts` 10, `messages-gap-closure-ui.test.tsx` 7, mock withdraw 1); contract match 4 adapters 103 calls / 90 ops, 0 outside; `npm run build` pass; `logical-css` still fails only on pre-existing `social/activity/poll-screen.tsx:157`. No Playwright / live tests.

NEXT_ACTION: owner review (Invitations section, bell Messages section, Files download, Withdraw dialog; en / fa, RTL, 390, dark); backend MB-1…MB-4 / OD-16 patch; then the authorized Live Test run (migrations 046–054, catalog OD-1, CORS, credentials, Shared activation).

## Personal frontend completion (2026-11-17) — IMPLEMENTED, NOT LIVE VERIFIED

Contract `planner-backend/docs/api/openapi.json` at `a17c2e3` (1,193 ops, sha256 `99ad4f54…8d8c4b`), handoff `PERSONAL_GAP_CLOSURE.md`. Full report: `docs/PERSONAL_FRONTEND_COMPLETION.md`; rows: `API_COVERAGE_MATRIX.md` → "Personal frontend completion"; PR-1…PR-3 closed in `BACKEND_REQUIREMENTS.md`.

- Connected: exact unread count; deletion policy + current request (+ new `/cancel-deletion` signed-out status / cancel, required by the existing Delete dialog copy); routine schedule / occurrences / execution in the Routines card; working hours (Settings write-through, exceptions kept); server day capacity (My Day, Overview; unknown shown as unknown) and week capacity (Weekly review strip); recoverable Focus mirror (`features/focus/focus-recovery.ts`, one STOPWATCH session per focus cycle) with claimed cycles never written as manual time entries.
- New files: `api-working-hours-repository.ts` (+test), `focus-recovery.ts` (+test), `working-hours-sync.ts`, `use-week-capacity.ts`, `app/(auth)/cancel-deletion/page.tsx`.

- Gates: tsc 0; eslint touched files 0; Personal scope 173 files / 1,628 passed, 11 skipped; `npm run build` compiles + generates 125 pages, then fails on the Next.js 16.4.3 security-advisory gate (needs an owner-approved Next upgrade).

NEXT_ACTION: approve a Next.js patch upgrade (build gate); owner review of the Routines dialog / row, capacity "unknown" pill, `/cancel-deletion` (en / fa, RTL, 390, dark); then the authorized Live Test run (credentials, migrations, `PERSONAL_ERASURE_POLICY_VERSION`).

## Personal live acceptance P1-FRONTEND-LIVE (2026-11-17) — API PASS, NOT ACCEPTED (build blocked)

Report: `docs/PERSONAL_LIVE_ACCEPTANCE.md`. DB `mehran_dev` 101/101 migrations (read only). All existing live suites pass one at a time (sign-in limit 3 / 10 s); new `api-personal-completion.live.test.tsx` passes (unread count, deletion readiness, 401 / 404 / sign-out, working hours + capacity, routines, recoverable Focus incl. 65 s gap, no duplicate manual entry). Fixed: goal milestone insert order (`addMilestone` renumbers positions). UI not visually verified.

NEXT_ACTION: apply the approved Next.js patch upgrade (build still fails on the 16.4.3 advisory gate); browser review in live mode (`NEXT_PUBLIC_API_MODE=live`); configure `PERSONAL_ERASURE_POLICY_VERSION` if deletion should be testable.

## Projects frontend completion (2026-11-17) — IMPLEMENTED, NOT LIVE VERIFIED (uncommitted)

Contract `a17c2e3` (1,193 ops), handoff `PROJECTS_GAP_CLOSURE.md`. Full report: `docs/PROJECTS_FRONTEND_COMPLETION.md`. Types `openapi-p6-projects.d.ts` regenerated (156 paths / 204 ops).

- Connected: atomic create (key / dates / BLANK·KANBAN·SCRUM / team owner), task delete + order + subtasks, revert / remind, workflow drafts (new `api-project-workflow-drafts.ts`), activity (new `api-project-activity-repository.ts`), pending invitations + resend + decline note, burn-up scope from `createdAt` (computed `/health` NOT shown — D9 manual status), phase dates / progress + milestone open tasks, cycle time (`firstStartedAt`), risk code / checklist / close / resolve / convert / comments, file folders / versions / restore / server limits.
- Gates: tsc 0; eslint touched 0; Projects scope 47 files / 248 passed / 1 skipped; contract match 145 calls / 102 ops, 0 outside.
- Live: blocked — Shared not activated for the test account (`/retention-policies`, `/projects`, template catalog → 403). Env-gated `api-projects-completion.live.test.ts` ready.

Second pass: Shared 403 = `SHARED_ACTIVATION_GATED` (backend `.env` lacks `SHARED_CONTROL_KEYS`, `SHARED_CONTROL_ACTIVE_KEY_ID`, `SHARED_SECURITY_ACCEPTANCE_REFERENCE`; retention catalog already seeded); build pass; details in the report §10.

NEXT_ACTION: owner — Shared activation for the test account (then run the live file once), PB-13 / PB-14 decisions, backend: deliver 409 reason codes in the error envelope; owner review of the Kanban / Scrum template options (en / fa).

## Teams frontend completion (2026-11-17) — IMPLEMENTED, LIVE PARTIAL (uncommitted)

Contract backend `bf4f20b` (1,193 ops, sha256 `c5442c60…`), handoff `TEAMS_GAP_CLOSURE.md`. Report: `docs/TEAMS_FRONTEND_COMPLETION.md`.
- Connected in the existing Team adapters: TB-1 sent invitations + resend, TB-2 weekly capacity (UNKNOWN until configured; editor offered with `work.manage`), TB-4 RSVP Maybe / change, TB-5 recorded burndown + point capacity, TB-6 link request / pending / approve, TB-7 project event layer, TB-8 revert accept + project read-through, files/config limits. TB-3 move deferred (owner).
- FA: `TeamCapacity.hours` nullable (form starts empty), `TeamLinkRequest.requestedBy` nullable, time-off history `edited`.
- Gates: tsc 0; eslint touched 0; vitest Teams 21 files / 146 passed; contract match 168 calls / 124 ops, 0 outside; `npm run build` pass.
- Live (final): PASS invitations + resend, RSVP Maybe / change, files/config, sprint burndown, capacity, visible tasks, archive of `7f2350d7`; NOT VERIFIED assignment Undo, Team↔Project links, Project calendar events (need a second account and an owned ACTIVE project). Backend limit 20 / min per actor (clock minute, reads count); live file paces itself (`LIVE_ONLY`, `LIVE_PER_MINUTE`, `LIVE_REPORT`).

NEXT_ACTION: owner review of Teams (capacity editor, Maybe RSVP, link requests, project events layer); one paced live run of the Teams file; then Companies only when authorized.

## Projects / Teams final live verification (2026-11-18) — see PROJECTS §12, TEAMS §10
- ADR 0058 limits confirmed in source + running dist (reads 600, writes 120, sensitive 20 / actor-minute; expensive routes +30). Run live tests with `API_LIVE_ORIGIN=http://127.0.0.1:3000` (`localhost` → `::1` = Next dev server on :3000).
- Projects live file: 3/3 PASS unpaced, 0 × 429. Fixed: Projects home read `/dashboard` + 4 lists for archived projects (141 requests, dashboard 27/30 cap) → archived rows read access/me + metadata only (57). Deferred risk: ≈2 reads per task on task screens.
- Teams: link / authorization / unlink / archive LIVE VERIFIED; calendar endpoint verified, event placement blocked (no project-event create API); assignment Undo blocked (needs a second verified synthetic account).

### 2026-11-19 · Browser Web Push (uncommitted)
Frontend Web Push implemented (sw.js, `src/features/push/*`, Settings control, `?push=` click resolver, manifest). Tests: `src/features/push/*.test.*` + repository cases. Real-device push smoke test pending — see DECISIONS_AND_BLOCKERS.md › Browser Web Push.

- **2026-11-19 — Teams › Create Project from Team (TM-06), IMPLEMENTED, not live verified.** Reuses PJ-90 `NewProjectSheet` (`?sheet=project-new`, `ownerTeamId`). Backend creates the project and an *active* Team↔Project reference in one transaction (`projects.service` create, requires team `settings.manage`), so there is no "created but not linked" state and no approval (the creator owns the project); Pending applies only to linking an existing project (TB-6 request flow, unchanged). Live `linkProjects` / `createProject` were hard-coded `false` → now `ACTIVE && settings.manage`. Team-owned create also invalidates team queries. Duplicate safety: attempt id = project id + Idempotency-Key; read-back failure never resubmits.

## Retention catalog v2 + Shared activation (2026-11-20)

- Source: backend `docs/retention-policy-catalog-v2.md` §1/§2/§5, ADR 0069 (commit `3e1d6ed`). Contract unchanged for this work (`GET /retention-policies?context=` items: version, applicableContexts, marketScope, classRules, createdAt).
- `api-retention.ts`: the catalog returns every stored version (immutable v1.x next to v2.0), so `catalogVersion` now uses the single policy of the newest catalog generation (`mp-rpc-vX.Y-*`) returned for the context; no identifier hardcoded; same-generation duplicates are refused. Catalog 403 → `SHARED_ACTIVATION_GATED`, empty → `SHARED_RETENTION_UNAVAILABLE` (as the RepositoryError message). Covers Project, Team, Company, Social Group, Conversation, Meeting creates (all call it).
- `src/api/errors.ts`: `apiReasonCodes`, `hasApiReason`, `isSharedNotEnabled`, `isRecoveryExpired`. Create forms + `useUnavailableTitle` + Social / Messaging error text show "Not enabled yet" (en/fa).
- Recovery: copy 30 → 7 days (Social Group delete, Activity delete), recoverable note on Project/Team/Company delete, account delete text 14 → 7 days. Server deadlines only (`recoveryDeadline`, `recoverUntil`); after them Restore/Recover is hidden with an "ended" note. No restore added to permanent deletions. Personal Task delete keeps its undo toast (no Trash surface).
- Blocker BX-1 (backend): the API exception filter forwards none of `SHARED_ACTIVATION_GATED`, `SHARED_RETENTION_UNAVAILABLE`, `RESTORE_EXPIRED`, `RECOVERY_EXPIRED`, `RECOVERY_UNAVAILABLE` (403 FORBIDDEN / 409 CONFLICT only). The frontend relies on the catalog signal and server deadlines; the code checks activate once the filter forwards them as `details[].code`.
- Verified: tsc clean; eslint clean on touched files; focused vitest (retention, messaging, social, project create, company, meetings, team work, sheets) pass; `api:types:check` pass; web image rebuilt (`next build` inside) and `web` restarted healthy. Not live-tested.

## Five approved features (2026-11-23) — IMPLEMENTED, NOT LIVE VERIFIED

Contract backend `55c1c9d` (1,314 ops). Decisions: DECISIONS_AND_BLOCKERS.md › Five approved features.
- Project manual status (overview selector, badges, directory filter, activity history); member capacity dialog (`api-project-capacity-repository.ts`, `member-capacity-dialog.tsx`); DM archive / delete for me; conversation / meeting email offers + claim, `/invite` catcher + `/invitations/accept` landing (`src/features/invitations`); notification module × channel matrix.
- Tests: `src/data/api/api-five-features.test.ts` (8) + touched suites pass; tsc 0; eslint touched 0; api:types:check pass; build pass.

NEXT_ACTION: ops — apply migrations 088–093, deploy the backend image, set `INVITATION_ACCEPT_URL=https://<web>/invite` and SMTP; then one live pass over the five features.

## Live feedback fixes on planexa.ir (2026-11-25) — pushed up to `7a46c69`; `05e2ec3` local

Owner tested the deployed build (https://planexa.ir:8443, live API). Fixed: PWA icons / iOS meta / LAN dev origins; HTTPS voice hint; autofill field surface; root `/` → `/personal` (AuthGate → sign-in); schedule island on real `useBlocks(today)`; Personal workspace named after the account; habit sheet hides fields the API cannot keep + Latin unit check; account-menu Settings link; Select focus ring; create sheets replace to the new space and keep loading (company / team / project / social group); number inputs accept Persian / Arabic digits (`Input`, `latinDigitsOnChange`); company invite hides position / supervisor in live mode + cause-specific errors; pending Project / Team / Company invitations in the bell; Social as a calendar layer (timed projections in the grid, read-only, nominal hour; untimed stay in the list). Decisions: DECISIONS_AND_BLOCKERS.md (Habits sheet, Company invite sheet).
- Local, not pushed: `05e2ec3` — invite errors for 409 / 429 / 5xx / offline + request id. Its 404 text says "company or department not found"; revisit once the 409 cause is known.
- Open: company invite returns **409 Conflict** on `POST /companies/{id}/contexts/{scopeId}/invitations` (department context); response `code` not yet seen. Background `directory` / `staff-profiles` 404s per department are tolerated (`orNull`).
- Backend request handed to the owner (2026-11-25): A ops (migrations, retention catalog, Shared activation, SMTP + INVITATION_ACCEPT_URL, BX-1), B invitations (in-app for existing accounts, honour moduleChannels, feed items, Social invitee list), C invite position / supervisor, D habit fields + free-text (Persian) unit label, E account timezone default. Voice: Firefox has no Web Speech recognition; server-side transcription would need a new backend endpoint (not requested yet).
- Known unrelated failure: `api-team-schedule-repositories.test.ts` sprint "current" test is date-dependent (fails on 2026-11-25 with or without these changes).

NEXT_ACTION: get the 409 response `code` for the company invite, then finalise / push `05e2ec3`; when the backend answers D, replace the Latin unit check with the free-text unit (or the agreed preset list).

## Client integration completion (2026-11-26) — IMPLEMENTED, NOT LIVE VERIFIED (uncommitted)

Contract: backend `0f9ff0a` (1,412 ops, sha256 `3c028a34…fe7c`), docs `client-backend-contract.md`, ADR 0075. Types regenerated with scratchpad `subset.mjs` (path lists taken from each existing subset d.ts + the new paths). Rows: `API_COVERAGE_MATRIX.md` → “Client integration completion”; decisions: `DECISIONS_AND_BLOCKERS.md` → same title.
- Habits: icon ids (domain `HabitIcon` = contract ids), category, time of day, preferred time, unit label (`HabitTarget.label`), reminder — adapter + sheet + displays; stale metadata edit → `conflict`.
- Invitation feed in the bell (six kinds, read, cursor, expiry, module-specific answers); Social pending invitations (home card + detail without link proof, proof rotation inside the adapter); fixed the `#rev` fragment check in `group-live.tsx` (`d`).
- Company: sent date / valid until / Resend on People › Invitations; invite sheet sends position + supervisor (root membership id).
- Preferences matrix: unavailable channels shown as “—”.
- Not changed (reviewed): signup timezone, timezone settings, retention / recovery copy, Team resend, conversation email invitations.
- Live: backend not running on 127.0.0.1:3000 during this session → nothing live-verified; migrations M113–M115 must be applied before a live pass.

- Gates (2026-11-26, one full run): typecheck 0; lint 0; vitest full 1 → 2 failures / 2,572 passed / 31 skipped: (a) `api-company-gap-closure.test.ts` pending-invites shape — fixed (now 18/18 with a resend case), (b) `api-team-schedule-repositories.test.ts` sprint “current” — pre-existing, date-dependent, unrelated; `api:types:check` 0; `npm run build` 0.

NEXT_ACTION: owner review (bell invitations en/fa RTL 390 dark; Social home Group invitations; Habit sheet live; Company invite + Resend); then one live pass with migrations M113–M115 applied and the worker running.

### Acceptance pass (2026-11-26)
- `api-team-schedule-repositories.test.ts` sprint “current”: the production rule (next sprint never starts before today) was correct; the test depended on the run date. Date is now faked to 2026-11-12 (inside the fixture sprint; only `Date` faked), assertions unchanged, plus a 2026-11-26 case pinning the late-start branch → 16/16.
- Bell badge no longer adds a loaded-page invitation count: unread invitations add a dot / label note only. Backend gap **CB-INV-1** (unread total for the invitation feed) documented in `DECISIONS_AND_BLOCKERS.md`.
- Locale / theme check (unit + code review, no screenshots / E2E): en ↔ fa keys equal in habits, invitations, social, services, company; new UI uses logical classes and design tokens only (no physical left/right, no raw colours), names in `<bdi dir="auto">`, dates via the shared Jalali / digit formatters; new fa / RTL bell test passes; rows wrap (`flex-wrap`) and the bell filter fits the 360 px popover at 390 px.
- Live: still not verified (backend down during the session).
