# Team Workspace — stabilization audit

Date: 2026-12-14. Direction: **stabilize, do not expand** (owner).

## Final status — Team OPERATIONALLY CLOSED with accepted limitations (owner, 2026-12-14)

- **Owner-approved and published:** TW-01…TW-05 (Client only), committed and pushed to `origin/main`.
- **Client tested against the live Backend vs deployed Client:** the corrected Client **source** was exercised from Node against the deployed Backend at `https://planexa.ir:8443`. The **publicly deployed web Client does not yet contain these corrections**; the owner deploys manually when server access is available. No deployment was performed.
- **Unresolved intermittent observation:** in one of the five deployed live runs, one step (out of 94) failed and was not identified (the step report was not yet written to a file in that run). The other four runs passed every step. This is recorded as unresolved; the five runs are **not** claimed as fully successful.
- **PD-04 — unresolved, owner-deferred:** file content uploads return 503 on the deployed server (Personal, Project; Team files presumably the same StoragePort, not investigated).
- **Accepted deferred capabilities:** everything in §6 (TB-3 member move; time-off edit; point-capacity editor, sprint history/velocity reads; availability, forecast, cross-team workload, occupancy, RSVP summary, CANCEL_FUTURE; all-day project events and project-event create (no API); Team task comments; link-request requester name; 409 reason codes; directory request volume; messaging/channels/announcements (Phase 5); quota UX) plus PD-04.
- **NO ESSENTIAL BACKEND BLOCKERS FOUND** — none remain. No Backend change. Company not started.

## Correction batch (2026-12-14)

The owner approved "fix whatever is needed" and provided two test accounts (A = owner, B = second; credentials only in env, never in files).

- **Fixed (Client only):** TW-01, TW-02, TW-03, TW-04 (§3), plus **TW-05** found live: opening a Team task cold (shared link, refresh, phone full page) answered "not found" for **every role**. The adapter resolved task → team only from a cache filled by the Work list. Fix: `TeamTaskRepository.get(taskId, options, teamId?)`; `useTeamTaskDetail` passes the route's team id.
- **Files:** `api-team-repositories.ts` (capabilities: `invite` ← `membership.member`, new `inviteLead` ← `membership.manager`, Settings also with `work.manage`; row `can.leave`; `teamMembers.leave` → `POST /teams/{id}/leave` If-Match = own membership revision, Owner refused), `api-team-work-repositories.ts` (TW-05), `team-domain.ts`, `team-repositories.ts`, `team-queries.ts` (`useTeamLinkRequests(teamId, enabled)`, `leave` mutation, detail passes teamId), `mock-teams.ts` (parity), `team-projects-screen.tsx`, `team-invite-sheet.tsx`, `people-screen.tsx` + `member-dialogs.tsx` (`LeaveTeamDialog` → `/teams`), `messages/{en,fa}/people.json`.
- **Tests:** new adapter cases (Lead/Member caps, leave, cold open), People Leave UI test, two updated expectations (a Lead is not offered Lead; a Member has one row action, Leave). Team scope 55 files / 374 passed, 3 skipped (live). `tsc` 0, eslint on touched files 0, `npm run build` pass.
- **Deployed live (`https://planexa.ir:8443`, new `src/data/api/api-teams-roles.live.test.ts`, run with the Client source):** owner creates a test team → invites B → B accepts → B as **MEMBER, LEAD, VIEWER** reads every Team screen (directory, People, Work, To plan, week plan, capacity, calendar + overlays, events, time off, goals, projects, analytics, activity, recognition, presence, files), assignment accept → undo → remind, decline with note, role refusals, Lead Settings/Planning switch, Lead refused for General and for inviting a Lead, Viewer refused for task create, Owner leave refused, **B leaves** → team no longer available; test team archived. **94 steps. Of 5 full runs, 4 had every step PASS**; one run (the first one after the TW-05 fix, before the step report was written to a file) had one step fail that I could not identify, and it did not reappear in the next 3 runs.
- Server rule noted, not a defect: a Member may cancel a task they created (the contract has no delete; "remove" = cancel with `task.update`); the UI keeps Delete for Lead+.
- No Backend, migration, contract or type change. **NO ESSENTIAL BACKEND BLOCKERS FOUND.** PD-04 stays owner-deferred. Committed and pushed; not deployed.

## Discovery (before the batch)

## 0. Baseline and evidence levels

| | Client `D:\New folder\planner` | Backend `D:\New folder\planner-backend` |
|---|---|---|
| HEAD | `main` `2bb19f1` = `origin/main` | `main` `abdab4f` = `origin/main` |
| Unpublished | untracked Personal evidence/tooling (preserved) | `compose.yaml` owner line (preserved) |

- Team = Backend Phase 3 + gap closures (TB-1…TB-8), shared role policy `spaces/domain/shared-policy.ts` (`teamDefaultPolicy`: OWNER, ADMIN, LEAD, MEMBER, VIEWER; no custom team roles).
- Client: 18 Team route files under `src/app/(app)/teams/[id]/`, live adapters `src/data/api/api-team-{repositories,work-repositories,schedule-repositories}.ts` (≈124 ops, 0 outside the contract per `docs/TEAMS_FRONTEND_COMPLETION.md`), capability mapping `teamCapabilitiesOf` (`api-team-repositories.ts:101`).
- **SRC** = source + contract-fake unit tests (22 Team test files). **LOCAL-LIVE** = `api-teams-completion.live.test.ts` against local Backend in Shared test mode, 2026-11-17/18, **one OWNER account only**. **DEPLOYED** = none for Team (no server access; Shared is active on planexa.ir per the Project §7a run, so Team routes are reachable there but unverified).

## 1. Current implementation summary

Team is **not** a new build. Backend implements the full Team scope; the Client wires every approved screen to real APIs with refused-not-faked handling. All LOCAL-LIVE checks ran as OWNER.

**Role audit result (the FL-P01 class of defect):** unlike Projects, Team reads are almost all `task.read`-scoped, and the server itself redacts/filters for non-managers (assignment list + per-row `can`, time-off visibility, meeting invitations, decline reasons). The Team assignment list is readable by every member, so the Project defect **does not recur**. Only five Team reads are management-only; four are correctly gated in the Client, one is not (TW-01).

| Management-only read (Backend) | Needs | Client gate | Result |
|---|---|---|---|
| `GET /teams/{id}/invitations`, `/sent-invitations` | `membership.member` (Owner/Admin/Lead) | `capabilities.invite` | OK |
| `GET /teams/{id}/ownership-handovers` | `custody.handover` (Owner) | `capabilities.ownTeam` | OK |
| `GET /teams/{id}/memberships/{a}/removal-preview` | manager | only from Remove dialog (`can.remove`) | OK |
| `GET /teams/{id}/capacity` | `work.manage` | not called | OK |
| `GET /teams/{id}/project-association-requests` | `settings.manage` (Owner/Admin) | **ungated** (`useTeamLinkRequests`) | **TW-01** |

## 2. Capability inventory

| Area | Backend | Client | Status | Evidence |
|---|---|---|---|---|
| Create team (Weekly/Sprints) | `POST /teams`, settings | new-team sheet | COMPLETE | LOCAL-LIVE |
| Directory, dashboard, navigation | `/teams`, access/me, tasks, projects, my-work | `/teams`, overview, rail | COMPLETE | LOCAL-LIVE |
| Members list / role / remove | memberships, member-profiles | `/people` | COMPLETE (role rules match spec) | LOCAL-LIVE (owner) |
| Invitations send / resend / revoke | invitations, sent-invitations | invite sheet, InvitationsList | COMPLETE for Owner/Admin; **Lead hidden** (TW-02) | LOCAL-LIVE |
| Recipient accept / decline / proof | `/team-invitations/*` | switcher / `/invite` | COMPLETE | SRC (needs 2nd account) |
| **Leave team (self)** | `POST /teams/{id}/leave` | **no repository method, no UI** (`can.leave` always false) | MISSING IN CLIENT (TW-03) | — |
| Ownership transfer | ownership-handovers | Settings › Lifecycle | COMPLETE | SRC |
| Archive / restore / delete (grace) | archive, restore, delete | Settings › Lifecycle | COMPLETE (archive live) | LOCAL-LIVE / SRC |
| Settings General / Planning / Access | `/teams/{id}`, `/settings` | `/settings` tabs | COMPLETE; **Lead cannot open Settings** (TW-04) | SRC |
| Team-owned projects, link request / approve / unlink | projects, association-requests | `/projects` | COMPLETE | LOCAL-LIVE |
| Tasks, assignments, accept / decline / revert / remind | tasks, assignments, my-work | `/work`, drawer | COMPLETE; revert/Undo unverified | LOCAL-LIVE (owner) |
| Weekly plans / sprints / backlog / points / burndown | plans, task-planning, points | `/planning` | COMPLETE | LOCAL-LIVE (burndown) / SRC |
| Goals & key results | goals, key-results | `/goals` | COMPLETE | SRC |
| Workload / capacity (weekly) | capacity/summary, weekly-capacity | `/people`, overview | COMPLETE | LOCAL-LIVE |
| Calendar, meetings, RSVP, time off | calendar, meetings, time-off | `/calendar` | COMPLETE; project-event placement has no create API | LOCAL-LIVE (partial) |
| Check-ins, recognition, feedback, presence | checkins, thanks, feedback, presence | `/check-ins`, `/recognition` | COMPLETE | SRC |
| Analytics | dashboard, cycle-time, estimate-accuracy | `/analytics` | COMPLETE | SRC |
| Files | team files + StoragePort | `/files` | metadata COMPLETE; upload under **PD-04** (deferred) | LOCAL-LIVE (config) |
| Messaging / channels / announcements | Phase 5 modules | routes exist, not in `LIVE_MODULES` | OUT OF TEAM SCOPE | — |
| Personal aggregation (My Day / Work / Calendar) | `/me/work` | Personal (closed) | PRESERVED | Personal evidence |
| Company-owned teams, conversion | team-company-associations | Company scope | PRESERVED, not touched | — |
| Entitlements / quotas | `offerEffect` features | generic error states | UNVERIFIED (no plan limits hit in tests) | — |

## 3. Integration and permission defects

| ID | Cat. | Defect | Root cause | Impact |
|---|---|---|---|---|
| **TW-01** | A | Every Lead/Member/Viewer opening Team › Projects (and the Link dialog) requests the Owner/Admin-only `project-association-requests` → 403, retried 3× by the default React Query policy, each attempt also reloading the caller's whole Projects directory (`names()`). | `useTeamLinkRequests` (`src/data/team-queries.ts:427`) has no `enabled` gate. | Screen still renders (section hidden), but 8+ wasted requests per visit, console 403s, rate-limit pressure. Same defect class as FL-P01; low–medium. |
| **TW-02** | B | Lead never sees Invite / pending invitations. | `invite` = `membership.admin \|\| membership.manager` (`api-team-repositories.ts:117`); Backend lets Lead invite Member/Viewer (`membership.member`); spec TM-08 says Lead ✓. | Leads must ask an Owner/Admin. |
| **TW-03** | B | Members cannot leave a team. | Backend `POST /teams/{id}/leave` exists and is typed; Client seam `can.leave` exists but no repository method or menu item. Spec TM-08: Admin/Lead/Member/Viewer ✓. | Only removal by a manager works. |
| **TW-04** | B | Lead cannot open Settings (so cannot switch Weekly/Sprints). | `modules.settings` = `custody.archive \|\| owner` (`api-team-repositories.ts:104`); spec TM-14 Lead: open ✓, Planning ✓. Tabs are already gated per control (`editGeneral`, `editPlanning`, `archive`, `ownTeam`). | Planning-mode changes need Owner/Admin. |

No other unauthorized control, incorrect count or role-induced screen failure was found in source. Counts on the directory (`openTasks`, `forYou`) come from `task.read` lists, identical for all roles.

## 4. Existing verification evidence (reused, not rerun)

- `docs/TEAMS_FRONTEND_COMPLETION.md` §7 / §10: LOCAL-LIVE PASS for invitations + resend, RSVP Maybe/change, files config, burndown, capacity, visible tasks, link → approve → unlink, link authorization, archive + post-archive refusal, project calendar-source scoping. Gates then: tsc 0, eslint 0, Team vitest 146 passed, build pass.
- **Not verified anywhere:** any non-Owner role; assignment Undo; recipient accept/decline; Team deployed behaviour.

## 5. Essential stabilization requirements

1. TW-01 — gate the link-request read on `capabilities.linkProjects`.
2. One two-account LOCAL-LIVE or deployed role check (Owner + Member) of the Team screens, reusing the existing `api-projects-roles.live.test.ts` credentials (`API_LIVE_EMAIL_2`), extended by a small Team case. This replaces the missing non-Owner evidence; it is the only way to *claim* role correctness.

## 6. Deferred capabilities (Category C)

TB-3 member move; time-off edit; point-capacity editor, sprint history/velocity reads; availability, forecast, cross-team workload, occupancy, RSVP summary, CANCEL_FUTURE; all-day project events and project-event create (no API); Team task comments; link-request requester name; 409 reason codes; directory request volume (≈7 reads per team per access check); messaging/channels/announcements (Phase 5); quota UX; file uploads (**PD-04**).

## 7. Recommended minimal correction batch (Client only)

| Item | Change | Files (est.) |
|---|---|---|
| TW-01 (required) | `useTeamLinkRequests(teamId, enabled)` ← `capabilities.linkProjects` at both callers | `team-queries.ts`, `team-projects-screen.tsx` |
| TW-02 (recommended) | `invite` ← `membership.member`; `lead` role option only with `membership.manager` (new `inviteLead`); mock parity | `api-team-repositories.ts`, `team-invite-sheet.tsx`, team domain + mock caps |
| TW-04 (recommended) | `modules.settings` also for `work.manage`; Lead sees General/Access read-only, Planning editable (existing per-control gates) | `api-team-repositories.ts` (+ mock caps) |
| TW-03 (owner choice) | `teamMembers.leave` → `POST /teams/{id}/leave`; set `can.leave` for self non-Owner; reuse the Project leave confirm pattern in the People row menu | adapter, seam, People menu, i18n |
| Verification | focused Team unit tests + one two-account Team role live check | existing test files |

No Backend change, migration, endpoint or type regeneration is needed.

## 8. Backend handoff

**NO ESSENTIAL BACKEND BLOCKERS FOUND.**

Known, non-blocking, already documented (no action requested now): no create API for project calendar events (all-day/project events on the Team calendar, contract gap); 409 reason codes collapsed to `CONFLICT` (cross-workspace); association rows carry no project title/requester. **Suspected, unverified:** PD-04 file-upload 503 likely also affects Team files (same StoragePort) — owner-deferred, not investigated.

## 9. Owner decisions (only these)

1. Include TW-03 (Leave team) in the batch, or defer it (managers can still remove members).
2. Approve TW-02 and TW-04 with TW-01, or limit the batch to TW-01.

With TW-01 (+ approved B items) and one two-account role check, Team can be **operationally closed after a single correction batch**, with PD-04 and §6 as accepted deferred limitations.
