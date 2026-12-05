<!-- resume-2026-12-03 -->
## Verification resumed — 2026-12-03

**Access restored; overall acceptance remains partial.** Both designated accounts authenticated through the actual adapters (HTTP 200), with the original distinct user/Personal Space IDs. Production browser sign-in returned HTTP 200. Earlier same-day 403s are preserved separately in finish-denied-2026-12-03.json and browser-denied-2026-12-03.json. The owner reported a second repair before the successful recheck. This verification made no backend/infrastructure changes. The December 1 global-gate diagnosis below is historical; it is not asserted as a current blocker.

- Finance exports: real CSV and JSON bytes, filenames and currency: PASS
- Final retained Personal task/file fixture readback: PASS
- Close only old Node QA sessions for client-1: PASS
- Close only old Node QA sessions for client-2: PASS
- Post-repair profile update/readback and restore: PASS
- Post-repair actual goal adapter creates Life area and archives QA goal: PASS
- Post-repair account export request and status through actual adapter: PASS
- Post-repair existing export readiness and genuine download: FAILED

Finance CSV/JSON checks reused the populated December 1 QA period, not an assumed nonempty current-day ledger. Both current runner sessions signed out, and only eligible old Node QA sessions were revoked. Support ticket, moderation report, target task and file remain preserved. The eight local application fixes remain undeployed. Browser and adapter evidence stay separate; the operation denominator remains 363 and source-confirmed missing integrations/safety restrictions remain.

Resumed browser observations (each label has its actual DOM/network scope; not an operation count):

- Resumed production Client login successful
- Inbox real capture persisted and shown after access repair
- Journal actual autosave after access repair
- Journal Mood and Energy saved through real controls
- Brain Dump real autosave
- Journal text and Mood Energy persisted after navigation
- Brain Dump saved text persisted after navigation
- Insights settled production content after access repair
- Authenticated settings switched to Persian RTL
- Settings restored to original English LTR
- Notification preferences real browser toggle: HTTP 200
- Notification preferences restored: HTTP 200
- Notification preferences update and restore, privacy account settings visible
- Notifications dialog settled live empty/read state
- Reminder created through real settings form and visible in list
- Task Files actual harmless browser upload and existing preserved attachment
- Browser attachment download real bytes
- Task-linked Note saved through deployed detail
- Search palette filters actual destinations; no content search claimed
- Weekly Review ready current-week wizard with actual persisted data
- Weekly Review Save and exit persisted QA win, supplementary server readback: HTTP 200; readback persisted=true
- Focus timer-only real session running
- Focus session pause persisted
- Focus session finished through deployed UI
- Daily shutdown loaded reflect stage; no task-routing mutation
- Daily shutdown completed, two QA tasks carried to tomorrow and Journal reflection saved
- Shutdown capacity diagnostic compared with the displayed 8h
- Final Journal fresh navigation readback
- Final Journal readback and preserved moderation task after shutdown
- Final retained task status after shutdown: HTTP OPEN
- Final signed-out protected route redirects to sign-in; prior private page absent

New fixture/state readbacks:

- task 9385ed62-4566-4f84-8bca-e651e388df8d: OPEN; owner client-1; preserve=true
- file 3ff5b360-abc0-4b14-b9a0-f0d8e07ecf87: ready; owner client-1; preserve=true
- habit 00aef332-918b-4126-b50e-63cdbb0914fe: active; owner client-1; preserve=true
- support-ticket ec7e67d6-25dc-40ca-8cdc-aa6202d6518b: WAITING_FOR_SUPPORT; owner client-1; preserve=true
- moderation-report 9a47ef66-794c-447f-980c-69b14442f2cf: NEW; owner client-1; preserve=true
- goal 5000e8c0-84ef-4923-823e-b9790930a6e2: archived; owner client-1; preserve=true
- export a612f39c-f21d-4f0a-b30e-68e40afadcd2: FAILED; owner client-1; preserve=true
- reminder 26767d78-d11c-44b6-a944-99c46c5a2eaf: scheduled 2026-12-03 23:55 Asia/Tehran; in-app only; owner client-1; preserve=true
- file 563f9c80-7b0f-448e-9df7-d673a1271c84: uploaded through deployed browser; retained; owner client-1; preserve=true
- focus-session bf2b0c17-a1eb-4ad8-b8c9-c96552e01456: finished through deployed timer-only UI; about 1 minute; owner client-1; preserve=true

Full unique-operation classifications are refreshed in personal-live-api-matrix.md and coverage.json. Earlier unexpected 5xx are retained; success after repair is not used to erase failing history. A queued account export is not a READY artifact/download certification. The current cause of any remaining failure is not inferred from a historical outage.

Detailed evidence: finish-2026-12-03.json, workflows-finish.json, post-repair.json, workflows-post-repair.json and browser-resume-2026-12-03.json. Exact deployed Git SHA remains unattested; the current public build fingerprint is in deployment-resume-2026-12-03.json.

Full account export: FAILED. The job was accepted but subsequently failed in the asynchronous server workflow. No READY artifact or genuine proof was available, so no complete account payload was downloaded, printed or saved. Automatic review initially rejected the payload-transfer attempt; the owner then explicitly approved in-memory inspection of this designated test account. The authorized recheck stopped at the job's FAILED state. A process exit of zero is not success: the per-workflow result is FAILED and is authoritative. The earlier spoken claim of completed export JSON validation was corrected; only finance CSV/JSON validation succeeded.

P-F07 — Frontend request construction, FIXED LOCALLY / DEPLOYED RECHECK PENDING: SignInScreen had no native form method, so a submit before hydration used browser-default GET with email/password query parameters. The initial interactive click happened before hydration and exposed this behavior. Only query-key names were recorded; no credential values or complete credential-bearing URLs were written to evidence. The isolated browser URL/history entry was replaced and fields cleared. Server/proxy access logs may retain the submitted URL; those logs were not accessed or changed. The earlier hydrated POST returned 403; a later owner-reported repair enabled successful adapter/browser authentication.

The local form now explicitly uses method=post, preventing native fallback from placing credentials in the URL while retaining the existing hydrated API adapter flow. The auth regression asserts the native method alongside the successful credentialed API flow. No E2E suite was run. Auth-screen regression: 33 passed, 0 failed. This correction was not deployed and does not change server authorization.

P-F08 — Frontend workflow binding, FIXED LOCALLY / DEPLOYED RECHECK PENDING: Shutdown displayed an invented 8-hour day and free slots while the actual next-day capacity API returned UNKNOWN. It now reuses the actual schedule-capacity and working-hours model, including date exceptions/multiple intervals. Unknown availability shows an explicit unknown message, hides capacity/free-slot assertions and disables Auto-arrange. Configured days use actual intervals and server occupancy plus the pending QA tasks. Regression checkpoint: 56 passed, 0 failed. No deployment took place.

The same native-GET omission was corrected in the public registration and recovery/verification/cancellation forms. They now explicitly use POST; existing hydrated handlers and security checks remain in place. Regression assertions cover login, registration and password reset; no credential-bearing GET was reproduced on another account.

<!-- end-resume-2026-12-03 -->

# Personal live defects

2026-12-01. Backend checkout is read-only. Local corrections are not deployed.

| ID | Classification | Finding | Correction / evidence |
| --- | --- | --- | --- |
| P-F01 | Frontend state or cache management / request construction | A planned task becomes STALE after ordinary task edits. DayPlans.select treated any existing item as current, and move retried only the source revision. Reschedule saved the task but returned partial after two 409s. | api-day-plans.ts refreshes selectedTaskRevision/plannedMinutes and refreshes the destination revision on retry. Targeted unit tests and LOCAL FIX RECHECK passed against production. Deployed recheck pending. |
| P-F02 | Frontend response parsing | Insights converted absent energy into a medium score (5), fabricating data. | Preserve null; layered-area renders a gap, no dot, and an em dash in accessible labels/tooltips. Unit tests pass. Backend pattern 500s prevent complete live pattern verification. Not deployed. |
| P-F03 | Frontend workflow binding / date presentation | Live English/Gregorian Overview on 1 December labeled the Jalali budget period as Spent in November, while Finance uses Jalali budget months. The Gregorian preference was incorrectly applied to the period's start date. | FinanceCard now names its actual Jalali budget period in the selected language, consistently with Finance. Overview regression suite 11/11 passed. Deployed behavior remains unchanged. |
| P-F04 | Frontend workflow binding / capacity | My Day displayed Capacity unknown alongside 8h free and tasks-fit hints. The timeline rebuilt local capacity independently of the server-backed header. | Timeline data now consumes real schedule capacity and actual weekly/date-exception intervals. Unknown/error availability produces no free-hour or fit claim. Unknown/exception regression tests pass. Deployed recheck pending. |
| P-F05 | Frontend state management / date handling | usePlannerNow memoized its initial instant indefinitely. The deployed Now marker stayed at its mount minute. | One shared minute-boundary subscription refreshes live now/day values and My Day today, including midnight in Asia/Tehran. Mock/demo clocks remain fixed. Timezone and midnight regression tests pass. Not deployed. |
| P-F06 | Frontend authorization presentation | Generic sign-in 403 guidance steered already-verified users toward email verification. The backend also returns generic 403 when its privacy/restore admission gate is closed. | English and Persian guidance now distinguishes optional verification from an already-verified account needing support. Existing auth regression updated; 10 auth-screen tests pass. This does not open server access or alter authorization. Not deployed. |
| P-G01 | Missing frontend integration | Support tickets, moderation evidence, communications preferences/inbox, platform configuration/maintenance and navigation telemetry arrived after the current Client baseline and have no corresponding Client binding. | 26 applicable operations added since 0f9ff0a; all enumerated. Fixture diagnostics are API ONLY, not a new UI. |
| P-G02 | Frontend workflow binding / browser-only state | Inbox processed/drop destination markers and capture origin are remembered only in adapter maps. After a new adapter/reload they appear archived; atomic server triage is never called because the UI already creates destinations. | Confirmed source limitation, no misleading persistence claim. Existing server triage creates another destination and cannot attach the pre-created target. Requires an agreed seam/contract workflow change; not silently duplicated. |
| P-G03 | Missing frontend integration | Command palette searches destinations/commands only; /search/personal has no adapter. General notes/folders, voice-file operations, true nested subtasks, task templates/saved filters, rollover preview/commit and multiple detailed statistics operations are also unbound. | See each unique matrix row. Task checklist and task-linked Notes are integrated; they do not prove nested-subtask/general-note coverage. |
| P-L01 | Intentional product limitation / backend contract limitation | Task energy/context tags, goal free-text targets, habit type/unit changes and capture snooze are refused when the API cannot persist them. Focus +5 changes its browser timer; calendar layer visibility and draft preferences are local UI state. | No Mock success substituted. Capacity/free-slot suggestions use real calendar/task data and server working hours, with local derivation. Offline sync and rewards remain deferred. |


Unexpected backend runtime failures (root cause not inferred from HTTP; no infrastructure or backend edits):

| Method | Endpoint | Status | Request ID | Workflow | Evidence |
| --- | --- | --- | --- | --- | --- |
| GET | /api/v1/insights/patterns | 500 | a4565f5f-5583-463c-ad97-5c9a5e0e4491 | Insights: real summary and all five pattern responses | session.json |
| GET | /api/v1/notifications/preferences | 500 | 45bf1403-192f-41d1-a62d-5b48db4d8e89 | Reminders/preferences/notifications: persisted settings, delivery and unread mutation | session.json |
| PATCH | /api/v1/me | 500 | 66e1f05c-2943-4f61-907d-2e13183255cd | Profile/timezone/language/security: readback then restore | session.json |
| PATCH | /api/v1/me | 500 | 808dcc50-faef-4261-be69-53387e0d3849 | Profile/timezone/language/security: readback then restore | session.json |
| POST | /api/v1/me/export | 500 | 15519b3b-17a3-4986-be0f-3440e108eecc | Account export: accepted request, persisted state and download only when ready | session.json |
| GET | /api/v1/insights/patterns | 500 | 28e486a0-dd5b-4180-b2bd-4413adf61cb4 | Independent Insights pattern time; failing focus pattern is not retried | recheck.json |
| GET | /api/v1/insights/patterns | 500 | 734f3e52-0e64-4ed8-91c9-a08fb823eff2 | Independent Insights pattern signals; failing focus pattern is not retried | recheck.json |
| GET | /api/v1/insights/patterns | 500 | 67838b52-f6bc-483e-9c8f-5cd3e08be53b | Independent Insights pattern estimates; failing focus pattern is not retried | recheck.json |
| GET | /api/v1/insights/patterns | 500 | 857f229e-c4b7-4ba3-9b5c-5e1a86f46065 | Independent Insights pattern habits; failing focus pattern is not retried | recheck.json |
| GET | /api/v1/life-areas | 500 | 77bd3d86-341b-4da1-9a67-a0fd61ee7d82 | Goal metric removal and life area binding | recheck.json |


Different Insights pattern variants were checked independently; the same failed variant was not blindly retried. One profile restore attempt also returned 500 after the original write failed; this was cleanup, not a retry loop. Browser automatic repeats after an unexpected 5xx are suppressed to respect the brief. The exact deployed backend SHA is not attested by these responses.

Harness-only findings: bill edits must use an effective date not before the bill's initial version, and decimal strings can have trailing zeros. Tests were corrected; these were not frontend integration defects. Support diagnostics require Idempotency-Key and evidenceId. Automatic approval review rejected a password-reset email; it was removed from the runner. Registration was initially rejected by review, then authorized on re-review using the original brief's explicit registration permission.

## Additional source-confirmed limitations

Quick Note's Save as note path creates a NOTE-type capture and then archives it through Inbox.process. It does not create a general backend Note. The text remains in the archived capture; the destination marker is transient. This is part of missing Notes integration (P-G02/P-G03), not certified Note persistence. Task-linked Notes use their own actual integration. No browser Quick Note success is claimed.

Mock repositories remain available for the explicit demo/mock mode. Their existence is not live coverage. Sync/rewards have no approved live Personal surface; local focus-timer extensions, calendar layer visibility and draft preferences remain local state. No mocked response was substituted during this verification.

## Final authorization blocker

At the latest Client checkpoint (16:29 Asia/Tehran), fresh sign-in for both designated accounts returned HTTP 403. Request IDs: 9823fe59-fdc9-45bd-92ed-a1d5deb543ea, 42e7acc9-f11f-46c1-bb65-0f5e57289492. The deployed browser also returned 403 and offered email-verification guidance. Later owner-authorized Admin reads confirmed both exact user IDs ACTIVE and VERIFIED, with no suspension. Admin health returned restore DOWN / RESTORE_UNAVAILABLE and worker DOWN. The reference SystemHealth maps its restore check directly to PrivacyGate.assert; SpacesService.admit asserts that same gate before user-specific checks. This identifies a service admission blocker rather than lost email verification. The underlying failing control/replay check is not exposed and remains unresolved. No server repair, restore, gate override or business mutation was performed. Earlier successful auth, ownership-denial and persisted workflow evidence remains valid at its recorded time. Later browser workflows and final authenticated fixture/session/export checks are BLOCKED; the finish phase exited 1 before those steps ran. One later recheck followed the owner's report of Admin ACTIVE/verified status; no repeated login loop was attempted.

The browser displayed its account-unavailable/verification guidance on fresh sign-in and a normal Inbox load/capture error in the existing session. A generic FORBIDDEN response does not establish an email-verification, suspension or maintenance root cause. No authorization bypass or backend change was attempted.

Resume after access is restored: use the same authorized environment variables and the targeted finish phase, then continue only the browser areas marked BLOCKED. Do not repeat the complete mutation runner or recreate retained support/moderation fixtures. The remaining authenticated browser areas and final read-back are required before full acceptance.

## Owner-requested Admin diagnosis of the login blocker

| Designated identity | User ID | Admin status | Email verified | Verification recorded UTC |
| --- | --- | --- | --- | --- |
| client-1 | d344c479-cb42-423b-83aa-fe1c88b95169 | ACTIVE | true | 2026-12-01T08:18:28.568Z |
| client-2 | 70c7182a-9234-487f-9f62-de065e7317df | ACTIVE | true | 2026-12-01T08:20:01.734Z |


Admin UI: https://admin.planexa.ir:8443/users. Its requests use the Admin hostname's same-origin /api/v1/admin proxy. The exact IDs and registration/verification/login timestamps match the earlier Client evidence, so this is not merely a similarly named account. This does not independently attest reverse-proxy topology or deployed Git SHA.

| Health check | State | Code |
| --- | --- | --- |
| database | UP | — |
| delivery | UP | — |
| maintenance | UP | — |
| queue | UP | — |
| restore | DOWN | RESTORE_UNAVAILABLE |
| storage | UP | — |
| worker | DOWN | WORKER_UNAVAILABLE |

Health request ID: 236c2d62-252e-45d7-b3d1-f27b5285d6b4. The real Admin health screen also showed restore Down, worker Down, API instance Since 1 Dec 2026 13:52 Asia/Tehran, and Worker last seen at 13:00. That timing is consistent with a startup admission failure after earlier successful verification; it is not proof that a database restore occurred.

Reference source chain (read-only backend HEAD retained in inventory.json): platform/operations/system-health.ts: restore checks PrivacyGate.assert; platform/authorization/privacy-gate.ts: quarantine throws FORBIDDEN/RESTORE_REPLAY_REQUIRED; modules/spaces/application/spaces.service.ts: admit asserts this gate; platform/auth/create-auth.ts: session creation turns admission rejection into 403; platform/auth/auth.controller.ts and bootstrap/api-exception.filter.ts reduce it to generic FORBIDDEN. modules/account/infrastructure/admin-accounts.ts and platform/auth/admin-identity.ts derive ACTIVE from emailVerified and set that same Boolean on Admin verification. Admin verification revokes sessions, not verification.

The operator follow-up is to identify the failed check in account/infrastructure/lifecycle.repository.ts verifyControl (called at bootstrap) or restoreReplay and validate its control evidence, private-file inventory and shared replay floor. The current diagnostic cannot identify the first failing check from the generic response. Public maintenance status returned 200 available=true/items=[]; that endpoint does not test PrivacyGate. Both root and /api/v1-prefixed health probes returned 404 at the public Client proxy and cannot attest readiness. No recovery command, infrastructure change or direct database access was executed. Re-verifying these two emails is not the indicated correction for the observed global gate failure.

Evidence: admin-account-diagnostic.json, authorization-diagnostic.json, finish.json and unchanged successful workflow evidence. The owner authorized this targeted Admin read after the Personal batch; it is separate from the deferred general Admin verification.

The owner additionally reports that their separate account, verified through its mailbox, also cannot sign in. This is owner-reported corroboration of service-wide admission failure, not another independently exercised identity or operation. Server access/logs are currently unavailable. Root-cause repair remains blocked; no extra account or repeat verification is indicated. Follow docs/runbooks/personal-data-lifecycle.md in the read-only backend reference for the control/readiness requirements; no control initialization, replay or repair was run.
