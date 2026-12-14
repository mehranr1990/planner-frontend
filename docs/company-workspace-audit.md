# Company Workspace — stabilization audit

Date: 2026-12-14. Direction: **stabilize, do not expand** (owner).

## Final status — Company OPERATIONALLY CLOSED with accepted limitations (owner, 2026-12-14)

- **Published:** CO-01…CO-06, Leave Company, and the attach / capacity corrections found during verification, all owner-approved. Committed and pushed to `origin/main` (Client only).
- **Corrected Client source tested against the live Backend ≠ the publicly deployed web Client.**
  - The 175-step live run exercised the corrected Client **source** from Node against `https://planexa.ir:8443`.
  - The **deployed web Client does not contain these corrections** until the owner deploys manually. No deployment was performed.
- **Accepted limitations:**
  - **Attach prerequisite (BO-4):** attaching an existing Project or Team into a department requires the Company Owner to hold a seat in that department. The Owner cannot invite themself (409); an Org Admin can invite them.
  - **Intermittent network errors (BO-5), unresolved:** root cause not established, and **not** claimed to explain the earlier Team intermittent failure.
  - **Owner-deferred:** PD-04, the Remove Member UI and all remaining Category C items (§6).
- **Leftover test data:** one extra project, "Live CO attach …", in test account B, from the run whose project read-back failed. Kept as is; no destructive cleanup.
- **NO ESSENTIAL BACKEND BLOCKERS FOUND.** No Backend change. Social has not started.

## Correction batch (2026-12-14)

The owner approved CO-01…CO-06 and a minimal Leave Company action; the Remove Member UI stays deferred. The batch is **Client only**: no Backend, migration, endpoint or type change. Nothing is committed, pushed or deployed.

| ID | Correction (files) |
|---|---|
| CO-01 | `staff()` adds every ACTIVE root-roster member that has no directory row: roster name, root role, departments from seats already read. It has `hasProfile: false` and no invented profile fields. Work-profile edit is hidden when `hasProfile === false`, and the adapter refuses it as before. (`api-company-operations.ts`, `company-domain.ts`, `people-screen.tsx`) |
| CO-02 | `allGoals` reads goals only in departments where the caller holds an explicit seat. A refused `access/me` is skipped; any other failure is thrown, not swallowed. The department options for goal creation are my departments plus managed departments (ADR 0034). (`api-company-completion.ts`, `company-goals-screen.tsx`) |
| CO-03 | With no scope chosen and no all-departments right, Overview sets the scope to the first managed department; an explicit choice is kept. Company capacity is requested only with `seeCapacity`. Previously it was ungated and returned 403 for managers, the same class as TW-01. (`company-overview-screen.tsx`) |
| CO-04 | Candidates are read in the department chosen first in the dialog. "No seat" (refusal), "none to attach" (empty), "load failed" and "choose a department first" have separate messages. **Two more root-scope defects were found live and fixed** (same family): attach requests are looked up in every readable context, not only the root, and revoke/accept send the **association id** as `{target}` (they sent `sourceId`, so cancel, decline and accept always returned 404). (`api-company-operations.ts`, `api-company-repository.ts`, `company-repositories.ts`, `company-queries.ts`, `company-work-screen.tsx`, mock) |
| CO-05 | `modules.settings` / `openSettings` are also granted by `settings.manage`. `lifecycle` stays Owner-only. Special grants are read-only for non-Owners (server rule). (`api-company-repository.ts`, `company-settings-screen.tsx`) |
| CO-06 | A department counts as mine only when `access/me` there returns a different accessId from the root seat (verified live: an inherited answer repeats the root accessId). The suspected Owner count issue was **not real**: Owner reads Ops members, `people=1`. An unreadable department count is now `null` and shown as "—", never 0. (`api-company-repository.ts`, `company-domain.ts`, `departments-screen.tsx`, `people-screen.tsx`, mock) |
| Leave | `CompanyRepository.leave(id)` calls `POST contexts/{root}/leave` with If-Match set to my root seat revision. "Leave company" appears in the People row menu on my own row only, never for the Owner. A destructive ConfirmDialog (the Team pattern) runs `useLeaveCompany`, which invalidates every Company query (directory, switcher, access), then navigates to `/companies`. New en/fa strings; the layout is RTL-safe and unchanged. (`company-repositories.ts`, `company-queries.ts`, adapter, mock, `people-screen.tsx`, `messages/{en,fa}/company.json`) |

### Validation

- **Focused Company tests: 21 files, 125 passed** (3 live skipped). New tests:
  - adapter: CO-01, CO-02 (no request in a seat-less department; a 500 is not swallowed), CO-04 (department scope, invalid, refusal), CO-04 cancel in a department with the association id, CO-05/CO-06 capabilities, Leave;
  - People: Leave on my row, no Leave for Owner;
  - Overview: a Dept Manager never asks for the company scope.
- `tsc` passes, eslint on the touched files passes, and `npm run build` passes.
- **Deployed two-account live run** (`api-company-roles.live.test.ts`, the corrected Client source against `https://planexa.ir:8443`; not the deployed web Client):
  - **175 steps, 0 FAIL** ([evidence](company-live-evidence/correction-batch-2026-12-14.txt)).
  - `must` = approved workflow and `refused` = expected authorization refusal; any unexpected result fails the test (`expect(failures).toEqual([])`).
  - Covered:
    - Owner, Member, Viewer, Team Lead, Org Admin and Ops Dept Manager on every UI read;
    - People with no profiles;
    - goals with a seat-less department;
    - manager Overview;
    - Org Admin Settings;
    - inherited vs explicit departments and the Ops count;
    - the attach flow: refusal without a seat, then the Owner joins Ops on an Org Admin's invitation, then candidates, request, listed for the company, cancel;
    - Owner leave refused (409);
    - B leaves, after which access is `not-available`, the company is gone from B's directory, B's goals are refused, and B is gone from People.
- **Earlier runs (not hidden):** 5 runs before the passing one. They failed on the two CO-04 defects above (fixed) and on the 409 self-invite (the test now uses the Org Admin path). **4 of the 6 runs had exactly one random request fail with `ApiNetworkError`** (different read each time, and once a project read-back after create, which left one extra "Live CO attach" project for account B). The request failed at the network level, with no HTTP response. The root cause is **not established**, and no link to Team's intermittent failure is claimed. Recorded as BO-5 (unresolved); not investigated (no server access, owner instruction).

### New Backend observations (non-blocking)

- **BO-4 (confirmed behaviour, root cause partly established):**
  - Proposing an association needs the **Company Owner's (custodian's) seat in the destination department** (`company-associations.service.ts` `snapshot` → `access.seat(ctx, scopeId, co.userId)`) in addition to the source owner's seat.
  - The Owner cannot invite themself into a department (409; exact reason not established). An Org Admin can, and this was verified.
  - Impact: a company whose only administrator is the Owner cannot attach existing work until it has an Org Admin.
  - Minimum Backend correction, if wanted: allow the Owner's own department admission, or drop the custodian-seat requirement. **Owner decision; does not block daily use.**
- **BO-5 (unresolved):** intermittent `ApiNetworkError` on about 1 in 150–175 requests; cause not established. Investigating it needs server-side logs. It does not block closure, but it is the open reliability item.

**NO ESSENTIAL BACKEND BLOCKERS FOUND.** Remaining limitations: PD-04, §6 deferred (now without Leave), BO-4, BO-5, and the Remove Member UI.

---

*Discovery report (before the batch) follows.*

## 0. Baseline and evidence levels

| | Client `D:\New folder\planner` | Backend `D:\New folder\planner-backend` |
|---|---|---|
| HEAD | `main` `c78c899` = `origin/main` (Team TW-01…TW-05 published) | `main` `abdab4f` = `origin/main` |
| Unpublished | untracked Personal evidence/tooling (preserved) | `compose.yaml` owner line (preserved) |

- **Backend:** Company = Phase 4 + gap closures. Roles are fixed (`companyRoles`: OWNER, ORG_ADMIN, DEPT_MANAGER, TEAM_LEAD, MEMBER, VIEWER). Each department or unit is its own context. Read rules come from **ADR 0034**: a child context's content is readable with root membership **plus an explicit seat in that child**. Owner and Org Admin may inspect structure everywhere, but "this grants no … content access".
- **Client:** 20 Company routes. Live adapters are `api-company-{repository,operations,completion,finance}.ts`, and capabilities come from `companyCapabilitiesOf` (`api-company-repository.ts:91`). Live mode never uses the mock.
- **Evidence levels:**
  - **SRC** = source plus contract-fake unit tests.
  - **LOCAL-LIVE** = `docs/COMPANY_FRONTEND_COMPLETION.md` §8, run against the local Backend in Nov 2026 (Owner + Member).
  - **DEPLOYED** = this audit's new env-gated probe `src/data/api/api-company-roles.live.test.ts`. It runs the Client **source** adapters from Node against `https://planexa.ir:8443` with the two owner-provided accounts. The **deployed web Client was not exercised.** Log: [company-live-evidence/roles-probe-2026-12-14.txt](company-live-evidence/roles-probe-2026-12-14.txt) (235 lines, no credentials). The probe went through 6 iterations; the final run is the one logged.

### What the probe did (deployed)

1. A creates a throw-away company with one department, Ops, and invites B at root as Member. B accepts.
2. B is checked as **Member, Viewer, Team Lead, Dept Manager (root seat), Org Admin**. For each role, every read a Company screen can make is called and labelled with the capability that makes the UI ask for it.
3. B (now a Member) is invited into Ops as **Dept Manager**, the way the UI makes one, and checked again.
4. A runs every screen read as **Owner**.
5. B **leaves** through the API. Then A archives the company.

## 1. Current implementation summary

Company is fully built and wired. Most of it works for every role. Role gating in `companyCapabilitiesOf` matches the server for **Member, Viewer and Team Lead**: every read the UI makes for those roles passed. Each refused read (Overview KPIs, capacity, association candidates) belongs to a section the UI does not request for that role.

There are four real defects:

- People omits most people.
- Goals fail for Owner and Org Admin.
- Overview fails for a Department Manager.
- Attach existing work fails for everyone.

The common root of the second and third-to-fourth class is that the Client treats the **inherited** `access/me` answer in a department (it says OWNER / ORG_ADMIN) as an admission. Under ADR 0034, content reads in that department need an explicit seat, so the Backend answers 404. The Backend behaves as approved; the Client misreads it.

## 2. Capability inventory

| Area | Backend | Client | Status | Evidence |
|---|---|---|---|---|
| Create company (retention catalog) | `POST /companies` + settings | new-company sheet | COMPLETE | DEPLOYED |
| Directory, switcher, rail, access states | `/companies`, access/me | `/companies`, gate | COMPLETE | DEPLOYED |
| Departments / units, rename, move | departments, units, moves | `/departments` | COMPLETE (Owner member counts in departments without a seat: see CO-06) | DEPLOYED (read) |
| People directory, work profile | `directory` = **staff profiles** | `/people` | **BROKEN for most people (CO-01)** | DEPLOYED |
| Invite / accept / decline / resend | invitations, sent-invitations | invite sheet, strip | COMPLETE (root and department) | DEPLOYED |
| Role change | `PATCH members/{accessId}` | People row menu | API works (DEPLOYED via adapter); UI unreachable for people missing from People (CO-01) | DEPLOYED |
| Leave company / remove member | `POST contexts/{s}/leave`; member state | **no UI** (not in design spec) | Server revokes access on leave (verified) | DEPLOYED (API) |
| Ownership transfer, archive / restore / delete | ownership-handovers, lifecycle | Settings › Lifecycle | COMPLETE (archive verified) | DEPLOYED / SRC |
| Settings | settings, legal, currency | `/settings` | Owner OK; **Org Admin cannot open (CO-05)** | DEPLOYED |
| Company-owned teams / projects list | association-summaries | `/work` | COMPLETE | DEPLOYED (empty) |
| Attach existing project / team | association-candidates, associations | Attach dialog | **BROKEN for every role (CO-04)** | DEPLOYED |
| Independent → company-owned Team conversion | team-company-associations | Team scope | PRESERVED, not touched | — |
| Goals and key results | goals per context | `/goals`, Overview tab | Member / Lead / Viewer / Dept Mgr OK; **Owner / Org Admin fail (CO-02)** | DEPLOYED |
| Overview / KPIs | reports/kpis per context | landing page | Owner / Org Admin OK; others redirected (by design); **Dept Manager fails (CO-03)** | DEPLOYED |
| Capacity / workload | capacity | Overview tab | Owner / Org Admin only (gated correctly) | DEPLOYED |
| Resources, types, rooms, booking, requests | resources, rooms, resource-requests | `/resources` | COMPLETE (reads); writes LOCAL-LIVE | DEPLOYED / LOCAL-LIVE |
| Expenses, approvals, budgets, reimbursements, payment runs | finance | money screens | Reads COMPLETE for all roles; an approval **decision** was never verified (no workflow configured) | DEPLOYED (empty) |
| Knowledge base | kb folders / pages / search | `/knowledge` | COMPLETE (reads) | DEPLOYED |
| Employee file (own) | employee-files | `/people/[id]/file` | COMPLETE | DEPLOYED |
| Reports, exports, audit | reports | `/reports` | COMPLETE for figures roles (`companyReports` / `auditLog` false in live mode) | DEPLOYED |
| Notifications | notifications | shell | COMPLETE | DEPLOYED |
| Calendar / meetings / messaging / channels / announcements | Phase 5 modules | routes exist | OUT OF COMPANY SCOPE | — |
| Personal aggregation (My Day / Work / Calendar) | `company-personal-aggregation.ts` | Personal (closed) | PRESERVED | Personal evidence |
| Subscription entitlements / quotas | `growth` checks only; no billing API | generic errors | UNVERIFIED (no limits hit) | — |
| Files content (receipts, KB bytes, documents) | StoragePort | upload controls | **PD-04** (owner-deferred) | — |

## 3. Essential defects and permission issues

| ID | Cat. | Defect (DEPLOYED-confirmed unless marked) | Root cause | Impact |
|---|---|---|---|---|
| **CO-01** | A | **People shows no row for the Owner, or for anyone invited without a position or supervisor.** In the probe the company card said 2 people and the People screen showed 0. Their role change, department transfer and work-profile edit are unreachable from the UI. | The Backend creates a staff profile only when the invitation carries staff fields (`company-access.service.ts:1801`, `row.staffFieldsProvided`); the Owner never gets one. `staff()` (`api-company-operations.ts:187`) builds People only from `/directory`, which lists only staff profiles. | Daily use: managers cannot see or manage most of their people. |
| **CO-02** | A | **Goals screen and the Overview Goals tab fail ("not found") for Owner and Org Admin** as soon as the company has a department where they hold no seat. | `allGoals` (`api-company-completion.ts:160`) treats a successful `access/me` (inherited answer) as admission, then `GET …/goals` in that department returns 404 (ADR 0034, `company-staff.context.ts:55` → `seat()`). There is no per-context fallback. | Owner / Org Admin lose all goals, including company goals. |
| **CO-03** | A | **The company landing (Overview) fails for a Department Manager.** | `modules.overview` is true for managers (figures), but the scope defaults to "all", so the screen asks for root KPIs, and the Backend answers 403. The probe confirms that Overview scoped to the managed department **PASSES**. | The first screen a manager opens shows an error. |
| **CO-04** | A | **Attach existing project / team never loads candidates, for any role.** | The adapter requests `association-candidates` on the **root** scope (`api-company-operations.ts:445`). The Backend refuses the root by rule (`company-associations.service.ts:516`, `scopeId === id → 404`), and a department needs an explicit seat. | The approved attach flow cannot start. |
| **CO-05** | B | **Org Admin cannot open Settings.** | `modules.settings` = `custody.archive \|\| OWNER` (`api-company-repository.ts:95`). The ORG_ADMIN `access/me` has `settings.manage` but not `custody.archive`. Spec C18: Org Admin sees Settings, and Lifecycle shows an owner-only note. The Settings read passes for Org Admin. | Org Admin cannot edit General. |
| **CO-06** | B (partly suspected) | Owner / Org Admin "my departments" include **every** department, so the card and directory label the Owner with the first department. *Suspected:* Departments shows 0 people and no manager for departments where the Owner has no seat (same 404 mechanism, swallowed in `departmentOf`). | Same root as CO-02 (`myDepartments`, `api-company-repository.ts:186`). | Wrong label and counts; no failure. |

**Checked and correct (no action):**
- Member, Viewer and Team Lead: every UI-requested read passes. Refused reads are not requested.
- Overview redirects non-figures roles to `MEMBER_LANDING`.
- Capacity is gated by `seeCapacity`.
- Viewer gets no Expenses module.
- After leaving, access is `not-available`, the company leaves the directory, and content reads are refused.
- Cold opens by company id work, because every adapter method resolves scopes from the id.
- Cross-company isolation: an unknown company returns `not-available` (LOCAL-LIVE §8).

## 4. Backend blocker register

**NO ESSENTIAL BACKEND BLOCKERS FOUND.**

| # | Type | Observation | Assessment |
|---|---|---|---|
| BO-1 | Confirmed behaviour, not a defect | In a department where Owner / Org Admin have no seat, `GET contexts/{dept}/access/me` answers the inherited role (OWNER / ORG_ADMIN), while content reads there answer 404. | Matches ADR 0034. The hint is easy to misread (CO-02, CO-06), so the Client must not treat it as admission. Optional later contract note; no change requested. |
| BO-2 | Confirmed behaviour | A staff profile exists only for invitations with position or supervisor, and never for the Owner. | Approved HR model; the Client must list roster members without a profile (CO-01). No change requested. |
| BO-3 | Suspected (owner-deferred) | PD-04: file content uploads return 503 on the deployed server (receipts, KB, employee documents use the same StoragePort). | Not investigated, per instruction. |

## 5. Existing verification evidence (reused, not rerun)

- `docs/COMPANY_FRONTEND_COMPLETION.md` §4b and §8 (LOCAL-LIVE, Nov 2026):
  - create with idempotent replay;
  - tenant 404;
  - resource add / type / tag / duplicate-tag compensation;
  - finance reads;
  - Member refusals (resource add, rename, recipient emails).
  - Gates then: company tests 96 passed, tsc, build.
- Company C0–C20 unit suites (SRC).
- **New (this audit, DEPLOYED):** the role probe in §0. **Not verified anywhere:**
  - an approval decision (no workflow configured);
  - ownership transfer acceptance;
  - mobile / browser UI.

## 6. Deferred capabilities (Category C)

- CB-1 approval-chain editor;
- CB-2 named policies;
- CB-6 "Not received" / "recorded in Personal";
- CB-7 overview aggregates (health split, history, joiners…);
- `companyReports` / `auditLog` / `export` off in live mode;
- BACKEND_ONLY list (org chart, asset custody, performance, custom roles, delegations, budget alerts…);
- **Leave company and remove member UI** (API exists and revocation is verified; not in the design spec);
- creating a staff profile for an existing member;
- pending-offer email display (needs a third account);
- billing / seats / quota UX (no API);
- emergency access recovery;
- messaging / channels / announcements / meetings (Phase 5);
- file uploads (**PD-04**).

## 7. Recommended minimal correction batch (Client only)

| Item | Change | Files (est.) |
|---|---|---|
| CO-01 | `staff()` also returns ACTIVE root-roster members that have no directory row (name from the roster, role from the root seat, departments from the department rosters it already reads; position empty). Work-profile edit is hidden for rows without a profile. Role change and transfer use the existing root-seat ids. | `api-company-operations.ts`, People row menu gate |
| CO-02 | `allGoals` skips a context whose goals read is refused (404/403), as `departmentOf` already does. Department-goal creation offers only departments where the caller holds a seat (`myDepartmentIds` after CO-06). | `api-company-completion.ts`, goals create dialog options |
| CO-03 | When the caller is not all-departments and no scope is chosen, Overview uses the first managed department. | `company-overview-screen.tsx` (one line) |
| CO-04 | Candidates are read for the department chosen in the Attach dialog, after it is chosen. A refusal shows the existing empty state. | `api-company-operations.ts`, repo seam `attachCandidates(id, departmentId)`, `company-work-screen.tsx` dialog order |
| CO-05 | `modules.settings` / `openSettings` also with `settings.manage`. `lifecycle` stays Owner (existing per-tab gates). | `api-company-repository.ts` (+ mock caps) |
| CO-06 | "My departments" = contexts where the caller holds an explicit seat (a member-list read that succeeds, or an `access/me` accessId that differs from the root seat). To be verified in the batch before choosing. | `api-company-repository.ts` |
| Verification | Focused company unit tests. Rerun `api-company-roles.live.test.ts` once on deployed; it already covers every role and should then show no FAIL on UI-requested reads, plus Owner People and Goals rows. | existing files |

No Backend change, migration, endpoint or type regeneration is needed.

## 8. Owner decisions (only these)

1. Approve CO-01…CO-04 (A) with CO-05 and CO-06 (B), or limit the batch to the A items.
2. Leave company / remove member stay deferred (§6), or add a minimal Leave action to the People row like Team TW-03. The API exists and revocation is verified.

With CO-01…CO-04 (+ approved B items) and one deployed probe rerun, Company can be **operationally closed after a single correction batch**, with PD-04 and §6 as accepted limitations.
