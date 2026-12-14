# Social Workspace — stabilization audit

Date: 2026-12-15. Direction: **stabilize, do not expand** (owner).

## Final status — Social OPERATIONALLY CLOSED with accepted limitations (owner, 2026-12-15)

**Published:** SO-01…SO-05 (Client only), committed and pushed to `origin/main`. **Corrected Client source tested against the live Backend ≠ the publicly deployed web Client.** The deployed web Client does not contain these corrections until the owner deploys; no deployment was performed.

| ID | Correction | Verification level |
|---|---|---|
| SO-01 | Explicit Join for Group activities (list `joinable`; detail prompt confirmed from my own lists, because the public 403 carries no reason code) | **Live (run 2):** joinable listing, read 403, explicit join, duplicate join 409, then RSVP and poll. The **final** eligibility prompt (list confirmation after the reason-code finding) is verified by UI tests and composes only seams that passed live; the full run was **not** repeated after this revision. |
| SO-02 | Cold expense detail reads in the route scope | Live: cold detail PASS, cross-scope 404. |
| SO-03 | New challenge only with `settings.manage` | Live: Member hidden + server refusal; Admin shown. |
| SO-04 | Balance endpoint chosen from capabilities | Live: Member `everyone=null`; Admin and Owner see the whole scope. |
| SO-05 | "Allow others to find me by email" switch on the existing Privacy card (`PATCH /social/privacy {discoverable}`; reads the persisted value, off by default, explicit on/off, en/fa) | **Targeted live run: 15/15 PASS.** Off → not found; explicit opt-in → persisted after reload → exact email found, inexact not found; B blocks A → not found although discoverable; unblock → found; opt-out → not found. Both accounts' original privacy restored (both were already off, so "unchanged"). |

- **Historical full run (run 2) is not "all green":** 98 PASS / 5 EXPECTED REFUSAL / **1 FAIL** / 0 SKIPPED. The FAIL is the reason-code finding, corrected afterwards (SO-01 above). Run 1 is invalid (probe bug). The separate targeted leave run is 12/12.
- **Checks after SO-05:** affected tests 282 passed; tsc, eslint (changed files) and build pass. Earlier batch checks are recorded below.
- **Test-account state:** no active A–B connection remains. The SO-05 block check ended it, so the record is `REMOVED`, and the block was removed again. All throw-away groups were deleted recoverably, and both accounts' privacy settings are as they were before.
- **Accepted limitations:**
  - Category C (§6);
  - PD-04;
  - the unresolved intermittent network errors (BO-5);
  - the public 403 hides domain reasons by design.
- **NO ESSENTIAL BACKEND BLOCKERS FOUND.**

## Earlier status — SO-01…SO-04 live-verified; one new essential Client gap (SO-05) needed an owner decision

**Live verification.** Corrected Client **source** against `https://planexa.ir:8443` with the two owner test accounts. This is not the deployed web Client. Evidence: [social-live-evidence/correction-batch-2026-12-15.txt](social-live-evidence/correction-batch-2026-12-15.txt), with no credentials.

- **Run 1 is invalid** (kept in the log). The probe stopped at the connection, and then a probe bug made it unreliable:
  - `setRole` resolves `void`, so the `must` that made B an admin was falsy and B was never returned to Member. Every "member" step after that ran as an Admin.
  - Loan steps did not re-read the list the way the UI does.
  - Run 1 created no duplicate financial records: each run uses its own throw-away group.
- **Run 2 (after the probe fixes): 98 PASS, 5 EXPECTED REFUSAL, 1 FAIL, 0 SKIPPED.**
  - **SO-01:** an activity in my group is listed as joinable; explicit join; a duplicate join is refused with 409; afterwards it is no longer joinable; RSVP and poll vote work.
  - **SO-02:** a cold expense detail opens in the route scope, and a cross-scope read is refused with 404.
  - **SO-03:** a Member gets no New challenge and the server refuses the challenge; an Admin gets it.
  - **SO-04:** a Member's balance has `everyone=null`; an Admin and the Owner see the whole scope.
  - **Money:** 1001 minor units split as 500 / −500 exactly, then settlement recorded, confirmed and back to `net=0`. A Member cannot approve.
  - **Loans:** accept → handover → receive → return → confirm-return.
  - **Challenges:** join and log; the total is 3.
  - **The 1 FAIL, explained:** the deployed API returns a 403 with the generic code `FORBIDDEN`. **By design**, `api-exception.filter.ts` forwards only reviewed 403 reasons (`SHARED_*`) and strips domain codes such as `ACTIVITY_PERMISSION_REQUIRED` and `ORGANIZER_REQUIRED`. The first SO-01 version relied on that reason, so it was **corrected in the Client**:
    - On any 403, the screen confirms eligibility from my own lists before offering anything: my invitation → RSVP; a `joinable` row in one of my groups → Join; otherwise "not available".
    - The live inputs of this logic were all PASS in run 2: the read 403, the group list and `joinable`.
    - UI tests were updated. tsc, eslint and build were rerun and pass. The full live run was **not** repeated.
- **Targeted leave run: 9 PASS, 3 EXPECTED REFUSAL.** In the full run the leave `must` also returned `void`, so the revocation steps were silently skipped. Only that segment was rerun.
  - After leaving: access is `not-available`, and the group is gone from the directory.
  - History, expenses and activities return 404.
- **Fixtures:** the three throw-away groups were deleted recoverably. B's privacy was set back to its value before the run. The A–B connection created by the run remains.
- **NO ESSENTIAL BACKEND BLOCKERS FOUND.** Observation, not a defect: the public 403 hides domain reasons on purpose. The Client must not rely on them, and now does not.

### SO-05 (new, Category A, Client) — people cannot be found by email

- **Live evidence:** A's request to B returned "sent", but nothing was created, because discovery returned nothing for B.
- **Root cause:** the Backend `discover` requires the target's `discoverable` setting (default `false`, `connections.service.ts`). `PATCH /social/privacy` accepts `discoverable`, but the Client privacy card manages only `allowFriendRequests` (`api-social-repository.ts:401-413`).
- **Impact:** two users who are not yet connected cannot connect through the UI. Group invitations draw from connections, so starting a group with a new person is blocked too.
- **The probe works around it in setup only:** it opts B in through the contract, labelled, and restores the setting.
- **Minimum correction (Client only, small):** a "Let people find me by my email" switch on the existing Privacy card that sends `discoverable` (en/fa). It is off by default, which preserves privacy. **Needs owner approval.** Social should not close without it, or without an accepted limitation.

## Correction batch (2026-12-15) — implemented, live run pending the credential handoff

The owner approved SO-01…SO-04. The batch is **Client only**: no Backend, migration, endpoint or type change. Nothing is committed, pushed or deployed.

| ID | Correction (files) |
|---|---|
| SO-01 | **List:** the live activity summary gets an optional `joinable` flag: a planned, not-ended Group activity where I have no participation, or one I left. REMOVED, INVITED and DECLINED are never joinable; invitees answer by RSVP. `RsvpButtons` then shows an explicit **Join activity** button (`activityAdmin.join`, its own Idempotency-Key) instead of RSVP. There is no implicit join and no RSVP before joining. **Detail:** only a 403 with reason `ACTIVITY_PERMISSION_REQUIRED` shows the join prompt. The server sends it only to a Group member or an invitee who does not participate (others get 404). An invitee listed in my activities sees RSVP instead of Join. Every other 403 keeps the error state. Capacity, waitlist and cancellation stay with the RSVP that follows (join gives `rsvp PENDING`, `seat NONE`). A second join returns 409 `ALREADY_PARTICIPATING`. New en/fa strings. (`social-domain.ts`, `api-social-activities.ts`, `activity-parts.tsx`, `activity-screen.tsx`, `messages/{en,fa}/social.json`) |
| SO-02 | `expenses.get(expenseId, scope?)`: the detail screen passes its **route scope**, and the session map is only the fallback for in-app callers. The Backend reads the expense by id **and** scope (`where: { id, groupId \| activityId }`) after the ledger access check, so a wrong scope returns 404 and nothing leaks. Approve, reject and revise then reuse the remembered scope. (`social-repositories.ts`, `social-queries.ts`, `api-social-ledger.ts`, `expense-detail-screen.tsx`) |
| SO-03 | "New challenge" is shown only with `capabilities.editSettings`, the server `settings.manage` that a group goal organiser needs. Member join and logging are unchanged. (`challenges-screen.tsx`) |
| SO-04 | The ledger asks the new `seesAllBalances(scope)` dependency first: Group = ACTIVE `access/me` with `settings.manage`, Activity = server `manage`, the same as the Backend `approver` rule. When it answers false, only `balances/me` is requested. When unknown or stale, it falls back to the earlier 403 → `balances/me` path. No balance is invented. (`api-social-ledger.ts`, `api-social-activities.ts`, `api-social-repository.ts`) |

**Unchanged and preserved:** money arithmetic, approval states, currency separation, settlement confirmation, explicit idempotent Personal Finance preview → post, and the purge on leave.

### Validation

- **New contract fakes** (`api-social-modules.test.ts`, +3):
  - SO-01 `joinable` matrix, and join is explicit;
  - SO-02 cold read in the route scope, no scope gives not-found, a wrong scope gives not-found, approval then works;
  - SO-04 a Member never requests `/balances`, an Admin never requests `/balances/me`.
- **New UI tests** (`social-ui.test.tsx`, +3):
  - the join prompt calls join only, with no RSVP;
  - an invitee sees RSVP, not Join;
  - another 403 keeps the error;
  - New challenge is hidden without `settings.manage` and shown with it.
- **Focused Social + related tests:** 45 files, 365 passed, 1 skipped (the live probe). tsc passes, eslint on the changed files passes, `npm run build` passes.
- **Live probe** [`api-social-roles.live.test.ts`](../src/data/api/api-social-roles.live.test.ts):
  - The observational steps are now **mandatory assertions** for SO-01…SO-04: joinable, the reason-checked refusal, explicit join, duplicate join 409, cold scoped detail, cross-scope refusal, Member `everyone=null`, Admin whole scope.
  - Results are PASS, FAIL, EXPECTED REFUSAL or SKIPPED. A SKIPPED participation or financial step fails the run.
  - **Not run yet:** the `API_LIVE_*` credentials are not in this session's environment.

---

*Discovery report (before the batch) follows.*

## 0. Baseline and evidence levels

| | Client `D:\New folder\planner` | Backend `D:\New folder\planner-backend` |
|---|---|---|
| HEAD | `main` `a66f5fc` = `origin/main` (Company CO-01…CO-06 published, so the precondition holds) | `main` `abdab4f` = `origin/main` |
| Unpublished | untracked Personal evidence/tooling (preserved) | `compose.yaml` owner line (preserved) |

- **SRC** = source review of the Client adapters and screens against the Backend services, plus the existing contract-fake tests.
- **LOCAL-LIVE (reused, 2026-11-18)** = [SOCIAL_PHASE_6_INTEGRATION_AUDIT.md §7](SOCIAL_PHASE_6_INTEGRATION_AUDIT.md):
  - Backend Social API smoke 103/103 against `mehran_dev`.
  - Client adapters checked live: group create via the catalog, invitation proof + revision, Group chat open/join, actor-id expense + approval, exact 1001 minor units.
- **DEPLOYED = not run.** The two account credentials are passed per command by the owner and were not available this session.
  - The new env-gated probe [`src/data/api/api-social-roles.live.test.ts`](../src/data/api/api-social-roles.live.test.ts) is ready. It typechecks, passes eslint, and is skipped without credentials.
  - It covers the ten workflows of the brief with Owner, Member and Admin, plus the leaver.
  - It runs the Client **source** from Node, not the deployed web Client.

## 1. Current implementation summary

Social is fully built (S0–S17) and integrated against 149 Backend Social operations (Batches 1–8 plus the 2026-11-18 closure). Live mode never falls back to the mock: unsupported seams return `SocialError("unsupported")` and the screen shows "Not available yet".

The Client capability mapping (`capabilities()`, `api-social-repository.ts:230`) matches the Backend rules:

- Roles are OWNER / ADMIN / MEMBER, from `shared-policy.ts` `permits`.
- Invite, join decisions and member removal need `membership.member` (Owner/Admin).
- Role changes and handover are Owner only.
- Settings need `settings.manage` (Owner/Admin).
- Approving expenses and seeing all balances is for Owner/Admin (`expenses.service.ts` `approver`).

Most workflows are sound. **Two real defects block ordinary daily use** (SO-01, SO-02). Two smaller ones are wrong-role controls or noise (SO-03, SO-04).

## 2. Capability inventory (SRC; LOCAL-LIVE where noted)

| Area | State |
|---|---|
| Connections, requests, privacy, circles, blocks | Works. Email-exact discovery; accept, ignore, cancel, remove and block; circles CRUD and labels; unblock. |
| Groups: create, invite, accept, join request, roles, settings, handover | Works (LOCAL-LIVE create + invite). Controls are driven by `access/me` capabilities. The pending-invitations list uses a fresh proof. |
| Leave, delete, recover | Works. Exit check, then a double confirmation; password is never stored. `useSocialPurgeMutation` drops every Social and Messages query. |
| Activities: create, RSVP, waitlist, items, checklist, polls, free/busy, conversation | Works for organisers and invited participants. **SO-01:** group members cannot join. A checklist item becomes a Personal task through the server (`items/{id}/task`, idempotent). |
| Expenses, approvals, balances, settlements (Group + Activity) | Works (LOCAL-LIVE actor-id expense + approval, exact minor units). **SO-02:** cold expense detail. **SO-04:** 403-first balance read. |
| Personal Finance | Safe. Live posting is an explicit preview → post with the server `revisionId`. The local claim path is refused in live mode, so no duplicate entry can be created. |
| Lending, Lost & Found | Works. Actions come only from `allowedActions`. The moderator view falls back to "my loans" on 403/404. |
| Goals, challenges | Works. Activity goal creation is gated (`canCreate`). **SO-03:** the group "New challenge" button is not gated. |
| Notices, needs-you, bell | Works. Notice links re-read the resource (the `EXPENSE_*` link hits SO-02). |
| Calendar / Personal aggregation | Live Personal Calendar uses the Backend aggregate (Personal phase, closed); the Social overlay is mock-only by design. |
| Direct route / reload | Groups, activities, polls, settlements, loans and goals all load by id. **Only expense detail fails (SO-02).** |

## 3. Essential defects and permission issues

| ID | Cat. | Defect | Root cause (established in source) |
|---|---|---|---|
| **SO-01** | **A** | A group member can see a group activity in the list but cannot take part. Opening it shows a generic error whose Retry cannot help. RSVP from the list card fails. | Activity create adds only the organiser (`activities.service.ts`). Members must self-join through `POST /social-activities/{id}/join`, which the Backend allows for group members. The adapter has `activityAdmin.join`, but **no screen calls it**. `GET` returns 403 `ACTIVITY_PERMISSION_REQUIRED`, and `ActivityScreen` treats only `not-found` specially. |
| **SO-02** | **A** | Expense detail opened cold (reload, direct link, any `EXPENSE_*` notice such as the approval request) always shows "not available". This breaks the approval workflow from notices. | `expenses.get(expenseId)` resolves the ledger scope from an in-memory map (`api-social-ledger.ts:228`) that is filled only after the list has been read in the same session. The route already knows the scope. TW-05 class. |
| SO-03 | B | The group Challenges "New challenge" button is shown to every member. A Member gets `ORGANIZER_REQUIRED` in the dialog. | Server: a group goal organiser needs `settings.manage` (`goals.service.ts:237`). The button at `challenges-screen.tsx:52` is ungated. |
| SO-04 | B | For a Member, Group Overview, Expenses and Balances always send a request that is certain to get 403 first. The screen still works. | `scopeBalance` tries the all-balances endpoint and falls back on `forbidden` (`api-social-ledger.ts:279`). Same class as TW-01. |

Checked and **not** defective (SRC):

- Role gating of join requests, members, settings, delete and handover.
- Finance idempotency.
- Checklist tasks.
- Leave purge.
- Poll and settlement cold loads.
- The loan moderator fallback.
- Activity goal gating.
- Members may create group activities, which the server allows (`task.read`).

## 4. Backend blocker register

**NO ESSENTIAL BACKEND BLOCKERS FOUND.**

This rests on the source review plus the reused LOCAL-LIVE evidence. It is **not** deployed-verified until the probe runs once. SO-01…SO-04 are Client defects: in each case the Backend behaves as approved, and the Client either misses a call or sends one it cannot use.

Contract limitations, not blockers:

- no list of sent group invitations, and no resend;
- no list of my own join requests, so a pending request is not shown after a reload;
- no "balance between two people".

## 5. Existing verification evidence (reused, not rerun)

- **LOCAL-LIVE:** [SOCIAL_PHASE_6_INTEGRATION_AUDIT.md §7](SOCIAL_PHASE_6_INTEGRATION_AUDIT.md) (2026-11-18): Backend smoke 103/103, plus the Client adapter checks.
- **Contract fakes:** `api-social-repository.test.ts`, `api-social-modules.test.ts`, `api-social-shared.test.ts`, `api-social-group-chat.test.ts`, `social-money.test.ts`, `social-ui.test.tsx`. Their last full-suite pass was recorded in the Personal checkpoint.
- **Deployed:** none yet. The probe is ready (§0).

## 6. Deferred capabilities (Category C)

- Sent-invitation list and resend; own join-request list.
- Balance between people.
- Group topic, member status, weekly recurrence, private calendar block, challenge individual-totals switch.
- Albums (contract deferred).
- Activity files (ADR 0063 / PD-04).
- Push / realtime.
- Social notices in the global bell.
- The organiser can invite only their connections to an activity. Group members self-join once SO-01 is fixed.
- PD-04 and the BO-5 intermittent network errors stay owner-deferred.

## 7. Recommended minimal correction batch (Client only)

1. **SO-01**:
   - `ActivityScreen`: when a group activity returns `forbidden`, show a "Join activity" action that calls `activityAdmin.join` and then refetches.
   - The adapter's `activities.rsvp` joins first when the caller has no participant row in a group activity.
   - New en/fa string.
2. **SO-02**: `expenses.get(expenseId, scope?)`. The detail screen passes its route scope, and the adapter uses `scopeOf.get(id) ?? scope`. The mock ignores the scope.
3. **SO-03**: gate "New challenge" on `group.capabilities.editSettings`.
4. **SO-04** (optional): choose the balance endpoint from known capabilities: `seeAllBalances` for a group, `manage` for an activity.

Then run the focused Social tests, tsc, eslint on the touched files and the build, plus **one** probe run with the two accounts. No Backend change, migration, endpoint or type regeneration.

## 8. Owner decisions (only these)

1. Approve the batch: SO-01 + SO-02 (essential); SO-03, SO-04 recommended.
2. Supply the two-account credentials for one probe run. Recommended: run once **now**, to confirm deployed Backend behaviour before the batch, then reuse it once after the batch.

**Closure:** Social can be operationally closed after this single Client batch if the probe shows no new Backend defect.
