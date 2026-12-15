# Shared & Cross-Context — stabilization audit

Date: 2026-12-15. Direction: **stabilize, do not expand** (owner).

## Final status — published 2026-12-15; technical feature freeze

- **Published:**
  - Client `12cb6af`: SH-C1, SH-C2.
  - Backend `3c7bdbf`: SH-B1, SH-B2.
  - Both on `origin/main` with normal pushes. **Not deployed.**
- **SH-B1:**
  - Root cause reproduced locally with representative production pool settings.
  - Pool-acquisition and Prisma transaction-start timeouts now return **503 instead of 500**.
  - **Pool capacity is unchanged.**
  - Production log correlation is **pending** (owner runs the read-only block).
- **SH-B2:** both root causes reproduced locally and corrected. The **deployed calendar recheck is pending**.
- **Backend evidence:**
  - 128 focused integration tests passed (7 files).
  - The full `pnpm test` run was **not** entirely green: 1068 passed, 2 timed out (`boundaries` 5 s, `five-features` 15 s).
  - Isolated follow-up: `boundaries` passed alone. `five-features` timed out alone too (20 s against a 15 s limit) and **passed with `--testTimeout=180000`**; it builds the whole OpenAPI document and is unrelated to the change.
  - typecheck, lint and build pass.
- **Freeze:**
  - Personal, Project, Team, Company and Social are operationally closed.
  - Shared: technical implementation complete; production acceptance tracked (deployment, diagnostics, calendar recheck).
  - Super Admin is deferred.
  - From here: UI/UX stabilization and visual polish only. Only confirmed essential defects justify technical corrections.
- **Accepted limitations:**
  - PD-04, BO-5;
  - SH-B1 capacity (bursts now return 503);
  - Category C of every phase.

## Backend correction batch SH-B1 / SH-B2 (2026-12-15) — published as `3c7bdbf`

- **Client SH-C1 / SH-C2:** published (`12cb6af`, `origin/main`). Not deployed.
- **SH-B2** — two root causes reproduced locally and fixed:
  1. `meetings.list` rethrew an unavailable meeting whenever a source filter was passed (always, from the calendar aggregation). One archived or left Project meeting therefore made the whole calendar 404 (PROJECT and unfiltered).
  2. `activities.unified` let a **deleted Group's** activities reach `kernel.participate`, which answers 404 (Social section).
  - Project tasks of archived, left or deleted Projects were **not** a cause; their approved semantics are verified.
- **SH-B1** — root cause confirmed locally with the production pool settings:
  - ~300 ms `kernel.run` transactions on a 5-connection pool. The queue exceeds the 2 s pg-pool acquisition limit and Prisma's 2 s `maxWait`, and both errors were unmapped → 500.
  - Locks and statement timeouts were not involved.
  - Fixed by mapping exactly those two overload errors to the existing 503 (like the already-mapped P2024).
  - **Capacity is unchanged:** a pool or timeout change is an owner decision after the production diagnostics.
- **Backend files:**
  - `meetings.service.ts`, `activities.service.ts`, `persistence-error.ts`;
  - tests: `foundation.spec.ts`, `meetings.spec.ts`, `social-hardening.spec.ts`, `project-work.spec.ts`, new `sh-b1-concurrency.spec.ts`.
  - Owner `compose.yaml` preserved; nothing committed.
- **Evidence:**
  - Each new regression test **fails without** its fix.
  - Affected integration files: 7 files, 128 passed.
  - Gates: `pnpm typecheck` and `pnpm lint` pass; Prettier clean on changed files; `pnpm build` passes.
  - `pnpm test`: 1068 passed, 2 timed out (`boundaries` and `five-features`, both unrelated to the change). `boundaries` passed on rerun; `five-features` passes with a longer timeout (it builds the whole OpenAPI document; CPU time on this machine).
- **Details and production commands:** [SH-B1/SH-B2 handoff](shared-backend-sh-b1-diagnostic-handoff.md).

## Correction batch SH-C1 / SH-C2 + Backend diagnosis (2026-12-15) — superseded: Client published

The batch is Client only. No Backend, migration, endpoint or type change. Nothing is committed, pushed or deployed.

| ID | Correction (files) |
|---|---|
| SH-C1 | `createWorkSources.list()` reads `access/me` with **at most 4 in flight** (local `mapBounded`, input order kept). Not admitted (403/404) → left out, as before. **Any other failure** (5xx, 429, network) → returned as `unavailable`: never silently dropped and never fatal. `meetings.sources()` now returns `{ sources, unavailable }`. The New meeting sheet distinguishes **loading**, **complete failure** (danger alert + Retry) and **partial loading** (warning naming the unloaded workspaces, locale list format + Retry); the other sources stay selectable. The source query has **no automatic retry** (`retry: false`): each attempt reads every workspace, so retry is explicit. No new endpoint. (`api-meeting-sources.ts`, `api-meetings-repository.ts`, `messaging-repositories.ts`, `messaging-queries.ts`, `mock-messaging.ts`, `meeting-new-sheet.tsx`, `messages/{en,fa}/messaging.json`) |
| SH-C2 | The 403 mapping no longer reads the stripped `AUTHOR_WINDOW_CLOSED` text. On a 403, `edit` re-reads the message from the server and reports "edit window closed" **only** when the server's `createdAt` is past the 48 h author window (the Backend rule `messaging-policy.ts` `authorWindowOpen`). Otherwise the generic refusal stands. Existing en/fa copy. (`api-messaging-repository.ts`) |

### Validation

- **Contract fakes:**
  - SH-C1: ≤ 4 in flight across 12 sources; a 500 becomes `unavailable`; a 404 stays omitted; order is kept.
  - SH-C2: a 50 h-old message gives `window-expired`, a 2 h-old one gives `forbidden`.
- **UI:** a partial-loading notice with a working Retry; complete failure with Retry.
- **Affected tests:** 8 files, 92 passed. tsc, eslint (changed files) and `npm run build` pass.
- **Paced live meeting verification** (corrected source against `planexa.ir:8443`; [meeting-verification-2026-12-15.txt](shared-live-evidence/meeting-verification-2026-12-15.txt)):
  - **Sources (bounded) PASS** with **0 HTTP 5xx** in both runs. This does **not** show that SH-B1 is fixed.
  - Invitable = exactly B.
  - Create + invite, B RSVP going, B cold read.
  - Minutes: draft, **edit (v2)**, submit to B; A cannot review its own submission (EXPECTED REFUSAL); B approves cold; **B (reviewer) cannot finalize** (EXPECTED REFUSAL); A finalizes; B sees the final version.
  - Revocation: after B leaves the project, the meeting is not shown to B.
  - **Calendar projection FAIL:** see SH-B2. Run 1 failed with 400 because of a probe query-format error (ISO instants instead of dates + timezone); the narrow rerun with the Client's exact query returned 404.
- **Own errors, not hidden:**
  - In run 1 the minutes-edit and reviewer-finalize steps were inserted into the wrong test and did not run. The narrow rerun covered them.
  - Run 1 also **repeated the announcement workflow** on a synthetic project (withdrawn) against instructions.
- **Old fixture:** B left the exact synthetic "Live SH CGB6" through the normal leave → `access/me` 404. Membership was confirmed first; the earlier failed leave had **not** completed.

### Backend

[SH-B1 / SH-B2 diagnostic handoff](shared-backend-sh-b1-diagnostic-handoff.md).

- **SH-B1 — ROOT CAUSE UNCONFIRMED; PRODUCTION LOGS REQUIRED.**
  - Source findings: pool `max: 5`; pool and statement timeouts tied to `DB_HEALTH_TIMEOUT_MS` (2 s); Prisma's default `maxWait` (2 s); P2028, pool-wait and lock or statement timeouts unmapped (→ 500); **logs redact the exception**.
  - Ranked hypotheses and read-only owner commands are in the handoff.
- **SH-B2 (new, A, Backend):** `GET /me/calendar/aggregate` returns 404 for both accounts. Bisection: the PROJECT and SOCIAL sections → 404, every other section → 200. One unreadable sub-resource fails the whole unified calendar. This affects the live Personal Calendar's external layer and My Day commitments after ordinary lifecycle events. Root cause unconfirmed.

**Readiness:**

- **Client:** SH-C1 and SH-C2 are ready for publication approval.
- **Shared closure:** blocked by SH-B1 (diagnosis) and SH-B2 (calendar projection).
- **Consolidated acceptance:** additionally needs the owner deployment of the published Client corrections.

---

*Discovery report (before the batch) follows.*

## 0. Baseline and evidence levels

| | Client `D:\New folder\planner` | Backend `D:\New folder\planner-backend` |
|---|---|---|
| HEAD | `main` `e30f3cc` = `origin/main` (Social SO-01…SO-05 published) | `main` `abdab4f` = `origin/main` |
| Unpublished | untracked Personal evidence and tooling (preserved) | `compose.yaml` owner line (preserved) |

- **SRC** = source review of the Client adapters against the Backend services.
- **LOCAL-LIVE (reused):** [MESSAGES_MEETINGS_FRONTEND_COMPLETION.md §8](MESSAGES_MEETINGS_FRONTEND_COMPLETION.md), 2026-11-17, local Backend with dev accounts. It covers DMs, threads, edit, delete, mute, block, private groups, announcements (scheduled, publish, ack, member refusal), Company meeting create, RSVP, agenda and proposals.
- **DEPLOYED (new):** env-gated probe [`src/data/api/api-shared-roles.live.test.ts`](../src/data/api/api-shared-roles.live.test.ts). It runs the Client **source** adapters from Node against `https://planexa.ir:8443` with the two owner test accounts. Actors are matched by user id, or by construction (a fresh two-member project), never by display name. A void success counts as PASS, so no step disappears silently.
  - **The deployed web Client was not exercised.**
  - Log: [shared-live-evidence/discovery-2026-12-15.txt](shared-live-evidence/discovery-2026-12-15.txt), with no credentials.
  - Runs: one full run, plus two targeted reruns of the meeting and announcement segment only.
  - Read-only diagnostics (§3, SH-B1) were run with plain `fetch` and are not in the log; their requestIds are quoted below.

## 1. Current implementation summary

Shared is fully integrated:

- Messaging, Meetings and Announcements: `api-messaging-repository.ts`, `api-meetings-repository.ts`, `api-announcements-repository.ts`, `api-meeting-sources.ts`.
- Invitation feed and bell: `api-invitation-feed.ts`.
- Personal notifications and aggregation, from the Personal phase.

Live mode never serves the mock. The providers mount the mock only in Mock Mode or tests, and no live mount passes a mock (`messaging-provider.tsx`). Unsupported seams are refused with a reason.

The daily-use messaging workflows pass on the deployed Backend.

**The one essential problem is a Backend defect under concurrent reads (SH-B1).** It breaks the "New meeting" sheet for users with many workspaces, and it blocked the live verification of meetings and minutes.

## 2. Capability inventory

| Area | State | Evidence |
|---|---|---|
| Unified invitation feed (PROJECT) | Item listed, unread count, mark read; the module accept opens the right project | **DEPLOYED PASS** |
| DM (by user id): same-intent retry, invitation, send, read, unread → 0, thread reply, edit own, edit others refused | Works | **DEPLOYED PASS** (EXPECTED REFUSAL for the edit) |
| Group conversation: create, accept, participants, leave → not-found | Works | **DEPLOYED PASS** |
| Mute, link previews, block → cannot send, delete for everyone, reactions | Works | LOCAL-LIVE |
| Workspace channels: list, and revocation after leaving (empty) | Works | **DEPLOYED PASS** |
| Channel **create** | Refused by the Client: "not mapped". The API takes participants and has only the author-delete policy | Category C (contract) |
| Announcements (Project): access, publish with ack, member sees and acks cold, totals 1/2, member cannot publish, revoked → not-found | Works | **DEPLOYED PASS** (2nd run) |
| Meetings: sources, invite, RSVP, minutes draft → submit → review → finalize, calendar projection | **Not verified on deployed:** blocked by SH-B1. Create, RSVP and agenda are LOCAL-LIVE; minutes review is SRC only | — |
| Bell: messaging notices, announcement reminders | Works | **DEPLOYED PASS** |
| Social group chat open and **re-entry** (Owner and Member, first and second visit) | Works. The suspected 409-reason defect does **not** occur (withdrawn) | **DEPLOYED PASS** |
| Personal Work / Calendar aggregation | Personal phase evidence reused; the meeting projection could not be checked (SH-B1) | Reused |

## 3. Essential defects

| ID | Cat. | Side | Defect | Evidence |
|---|---|---|---|---|
| **SH-B1** | **A** | **Backend** | **About 50 parallel authenticated reads by one user return HTTP 500 `INTERNAL_ERROR` for a large share of them, and the server stays degraded for a short time afterwards (single reads and a mutation also returned 500).** Affected: `GET /projects/{id}/access/me`, `GET /teams/{id}/access/me`, `GET /companies/{id}/contexts/{scopeId}/access/me`, `GET /projects/{id}/members`, and `POST` project leave right after the burst. | **Read-only, same 50 URLs, account A:** sequential 27/27 projects → 200 (0 errors); parallel 27 projects alone → 0 errors; parallel 50 (projects + teams + companies) → round 1 **13/50** 500, round 2 **26/50** 500 (e.g. `78005215-6b01-4134-84cd-3e6e6991486c`, `2c04d151-509e-4d1b-a317-a79118d0409f`, `bed92f71-00a4-41d6-a6ff-aade91cd3ab3`). **Probe:** `meetings.sources()` 500 in all three runs (`30548d67-3a45-4807-b3da-509e3ae5033e`, `f184c317-2b12-4eb0-be99-7b46af131c54`). Afterwards `GET /projects/{id}/members` 500 (`9b14fcf5-f0ae-4162-b1d1-e191f6e1a387`), and B's project leave also returned 500. |
| SH-C1 | B | Client | `createWorkSources.list()` (`api-meeting-sources.ts:35`) fans out `access/me` for every project, team and company at once, and one failed source fails the whole "New meeting" sheet. Only `meeting-new-sheet.tsx` (`useMeetingSources`) uses it. | SRC + DEPLOYED |
| SH-C2 | B | Client | Messaging maps a 403 to "edit window closed" only when `error.message === "AUTHOR_WINDOW_CLOSED"` (`api-messaging-repository.ts:122`). The public API strips that reason (`api-exception.filter.ts` forwards only `SHARED_*` 403 reasons), so the user sees a generic "not allowed". | SRC |

**SH-B1 root cause:** not established; it needs the server logs for the requestIds above. The `access/me` handlers run `kernel.run` (a transaction per request, `project-overview.service.ts:32`), so pool or transaction exhaustion is plausible but **unproven**.

**Impact of SH-B1:**

- The "New meeting" sheet fails for users with many workspaces. The test account has 50, inflated by test fixtures, so ordinary accounts with few workspaces stay under the threshold.
- Any Client fan-out is exposed: the Social directory reads `access/me` + memberships + join requests per group; Company reads per-department `access/me`.
- A mutation issued during the degradation can fail.

**Recurring patterns checked (SRC):**

- Live-mode mock leakage: none.
- Reliance on stripped 403/409 reasons: only SH-C2 in Shared. Social `ALREADY_PARTICIPATING` is harmless (re-entry passed live).
- Cold navigation from in-memory maps: meetings and minutes re-read by id. B's cold reads of the announcement passed live; the meeting cold read is pending SH-B1.
- Void success misreported: removed from the probe.

## 4. Cross-context integration defects

None confirmed.

- No duplicate writes: the DM same-intent retry returned the same id.
- Leaving revokes announcements and channels.
- The meeting calendar projection (exactly once for A and B) **could not be checked**: no meeting could be created through the UI path because of SH-B1.

## 5. Backend blocker register

| | SH-B1 |
|---|---|
| Capability | Meeting creation (source selection) and every Client fan-out read; mutations issued during the degradation |
| Operation | `GET …/access/me` (all three families), `GET /projects/{id}/members`, project leave |
| Expected / actual | 200 (or 503/429 with Retry-After under overload) / **500 INTERNAL_ERROR** on up to 52% of 50 parallel reads, plus brief degradation |
| Sources | `apps/api/src/modules/projects/application/project-overview.service.ts:32` (and the Team / Company equivalents); `bootstrap/api-exception.filter.ts` maps the unknown error to 500 |
| Root cause | Not established (needs logs) |
| Evidence level | DEPLOYED, reproduced read-only twice, plus 3 probe runs |
| Severity | High for users with many workspaces; the server-wide degradation is a reliability risk |
| Minimum correction | Find the cause from the requestIds. Make overload an explicit 503/429 with Retry-After (never 500), or raise capacity so about 50 concurrent reads per user succeed. No contract change. |
| Cross-context impact | Projects, Teams, Companies, Social, Meetings (any multi-workspace fan-out) |
| Blocks acceptance? | **Yes, until the owner decides.** Either fix it in the Backend, or accept it with SH-C1 (bounded concurrency) as the Client mitigation. |

Not a defect: the public API deliberately strips domain reasons (known since Social).

**There is ONE ESSENTIAL BACKEND BLOCKER: SH-B1.**

## 6. Deferred capabilities (Category C)

- Channel create and workspace channel defaults (contract).
- Global messaging privacy fields (no API).
- Meeting-level shared notes (the API has per-entry notes only).
- Attachments, voice and media (PD-04).
- Push, realtime and email.
- Full account export.
- BO-5 (network errors, unresolved; not claimed to be related to SH-B1).

## 7. Recommended minimal correction batch

- **Backend (owner approval):** SH-B1 as in §5.
- **Client (small):**
  - **SH-C1:** bounded concurrency (for example 4) in `createWorkSources.list()`. A source that still fails is shown with an error, not dropped silently; the sheet keeps the other sources.
  - **SH-C2:** drop the message-text match; show the edit window from the message's own edit deadline where the UI already has it, otherwise the generic text. Or accept it as Category C.
- **Verification after the batch:** one targeted live run of the meeting segment (sources, invite, RSVP, minutes review → finalize, calendar projection once, cold read, revocation).

## 8. Fixtures left on the deployed Backend (all synthetic)

- Three archived projects "Live SH …". **B is still a member of "Live SH CGB6"**: the leave returned 500 under SH-B1 and was not replayed.
- One A–B DM with test messages.
- The group conversation was left by both accounts.
- One announcement, withdrawn.
- No meeting was created.
- The Social group was deleted (recoverable).
- The A–B Social connection was removed again (`REMOVED`), and B's discovery is restored to off.

## 9. Client and Backend acceptance readiness

- **Ready (deployed-verified):** messaging, groups, channels (read), announcements, invitation feed, bell, Social chat.
- **Not ready:** meetings and minutes, and the meeting calendar projection, until SH-B1 is decided and the segment is verified once.
- **Shared can be operationally closed after one batch:** SH-C1 (+ SH-C2), plus the owner's decision on SH-B1, plus that one targeted meeting run.
- **Remaining before consolidated acceptance:** owner deployment of the published Client corrections (Project → Social) and the SH-B1 decision. PD-04 and BO-5 stay accepted.

## 10. Owner decisions

1. **SH-B1:** approve a Backend investigation and fix (logs needed), or accept it with the SH-C1 Client mitigation.
2. Approve the Client batch SH-C1 (+ SH-C2 or defer).
3. Optional: B's leftover membership in the archived "Live SH CGB6". Leave it, or let B leave it in the next run.
