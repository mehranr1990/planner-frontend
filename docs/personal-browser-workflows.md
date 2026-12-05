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

| Product area | Current evidence | Scope |
| --- | --- | --- |
| Authentication / sessions | PASS | Both adapter identities; primary browser sign-in/sign-out and protected-route redirect |
| Overview / My Day / Calendar | EARLIER READY READS | December 1 ready-state evidence retained; actual adapter mutations covered separately |
| Tasks / Habits / Goals / Finance | EARLIER BROWSER MUTATIONS + RESUMED CHECKS | Earlier creation/completion/expense evidence retained; profile/Life-area/finance-export adapter rechecks passed |
| Inbox | BROWSER MUTATION PASS | Controlled capture posted and appeared in real triage list |
| Brain Dump | BROWSER MUTATION + READBACK PASS | Autosave, navigate away/back, retained QA text |
| Journal / Mood / Energy | BROWSER MUTATION + READBACK PASS | Writing/check-in and preserved text after shutdown reflection |
| Insights | ERROR STATE VERIFIED | Real summary plus failing pattern calculations; no retry button used |
| Weekly review | BROWSER DRAFT SAVE PASS | Ready wizard; custom QA win saved, fresh supplementary GET confirmed it. Browser completion not claimed |
| Shutdown / rollover | BROWSER FINISH PASS; LOCAL CAPACITY FIX | Two QA tasks moved to tomorrow; reflection persisted. UNKNOWN capacity discrepancy corrected locally |
| Focus | BROWSER LIFECYCLE PASS | Timer-only session started, paused, resumed, finished; about one minute; no task completion |
| Settings / profile / privacy / security | BROWSER LANGUAGE MUTATION + READY READS | Persian RTL/English LTR restored; account/device/privacy controls inspected; profile update/restore adapter passed |
| Notifications / preferences | BROWSER READ + MUTATION PASS | Real empty notification dialog; in-app preferences toggled and restored with 200 |
| Reminders | BROWSER CREATE PASS | Controlled in-app reminder scheduled 23:55 Tehran; no email/push enabled |
| Attachments / storage | BROWSER UPLOAD + BYTE DOWNLOAD PASS | Harmless retained task file; actual downloaded QA bytes verified |
| Notes | TASK-LINKED BROWSER MUTATION PASS | General Notes/folders remain missing integration; Quick Note is not certified as a backend Note |
| Search | DESTINATION PALETTE PASS | Journal destination filtered and selected; content-search API remains unbound |
| Support / moderation / communications / platform | NO CLIENT SURFACE | Supplementary API fixture readbacks only; no Admin audit expanded |
| Full account export | BACKEND JOB FAILED | Creation/status passed; asynchronous FAILED state prevents download certification |

Full account export: FAILED. The job was accepted but subsequently failed in the asynchronous server workflow. No READY artifact or genuine proof was available, so no complete account payload was downloaded, printed or saved. Automatic review initially rejected the payload-transfer attempt; the owner then explicitly approved in-memory inspection of this designated test account. The authorized recheck stopped at the job's FAILED state. A process exit of zero is not success: the per-workflow result is FAILED and is authoritative. The earlier spoken claim of completed export JSON validation was corrected; only finance CSV/JSON validation succeeded.

P-F07 — Frontend request construction, FIXED LOCALLY / DEPLOYED RECHECK PENDING: SignInScreen had no native form method, so a submit before hydration used browser-default GET with email/password query parameters. The initial interactive click happened before hydration and exposed this behavior. Only query-key names were recorded; no credential values or complete credential-bearing URLs were written to evidence. The isolated browser URL/history entry was replaced and fields cleared. Server/proxy access logs may retain the submitted URL; those logs were not accessed or changed. The earlier hydrated POST returned 403; a later owner-reported repair enabled successful adapter/browser authentication.

The local form now explicitly uses method=post, preventing native fallback from placing credentials in the URL while retaining the existing hydrated API adapter flow. The auth regression asserts the native method alongside the successful credentialed API flow. No E2E suite was run. Auth-screen regression: 33 passed, 0 failed. This correction was not deployed and does not change server authorization.

P-F08 — Frontend workflow binding, FIXED LOCALLY / DEPLOYED RECHECK PENDING: Shutdown displayed an invented 8-hour day and free slots while the actual next-day capacity API returned UNKNOWN. It now reuses the actual schedule-capacity and working-hours model, including date exceptions/multiple intervals. Unknown availability shows an explicit unknown message, hides capacity/free-slot assertions and disables Auto-arrange. Configured days use actual intervals and server occupancy plus the pending QA tasks. Regression checkpoint: 56 passed, 0 failed. No deployment took place.

<!-- end-resume-2026-12-03 -->

# Personal browser workflows

2026-12-01. Installed Chrome was controlled interactively through an stdin bridge using DOM and network inspection. No E2E suite was created or run; no screenshots were required. Requests were paced below two per second; third-party requests were blocked. Snapshots are live browser DOM, not route-shell HTTP evidence. Screens visited/read are not automatically certified as successful mutation workflows.

| Observed workflow | Actual URL | Language / direction | Evidence time |
| --- | --- | --- | --- |
| Authentication: anonymous Personal navigation redirects to sign-in | https://planexa.ir:8443/sign-in?next=%2Fpersonal | fa / rtl | 2026-12-01T08:55:26.914Z |
| Authentication and Dashboard: post-login DOM after navigation | https://planexa.ir:8443/personal | fa / rtl | 2026-12-01T08:56:55.413Z |
| Dashboard: authenticated overview rendered after paced asset loading | https://planexa.ir:8443/personal | en / ltr | 2026-12-01T08:58:28.045Z |
| My Day: persisted plan, priorities and timeline in English LTR | https://planexa.ir:8443/personal/my-day | en / ltr | 2026-12-01T08:59:12.459Z |
| My Day: timeline and priorities finished loading with retained QA event | https://planexa.ir:8443/personal/my-day | en / ltr | 2026-12-01T08:59:57.600Z |
| Tasks: live list shows controlled tasks and filters | https://planexa.ir:8443/personal/tasks | en / ltr | 2026-12-01T09:00:51.442Z |
| Tasks: live list finished loading and shows persisted QA task | https://planexa.ir:8443/personal/tasks | en / ltr | 2026-12-01T09:01:18.807Z |
| Task creation: actual deployed form | https://planexa.ir:8443/personal/tasks/create | en / ltr | 2026-12-01T09:01:55.618Z |
| Tasks: create through deployed form and read persisted task after navigation | https://planexa.ir:8443/personal/my-day | en / ltr | 2026-12-01T09:04:13.267Z |
| Task detail: open retained QA priority through visible task link | https://planexa.ir:8443/personal/tasks/4a4ab5ab-e8aa-48b5-84b9-bc6c790954b8 | en / ltr | 2026-12-01T09:08:11.287Z |
| Task detail: retained QA task route after live detail requests | https://planexa.ir:8443/personal/tasks/4a4ab5ab-e8aa-48b5-84b9-bc6c790954b8 | en / ltr | 2026-12-01T09:08:37.656Z |
| Tasks: Complete action sent through deployed task detail | https://planexa.ir:8443/personal/tasks/4a4ab5ab-e8aa-48b5-84b9-bc6c790954b8 | en / ltr | 2026-12-01T09:10:33.775Z |
| Calendar: switch to day view for current account date | https://planexa.ir:8443/personal/my-day | en / ltr | 2026-12-01T09:11:17.862Z |
| Calendar: real calendar day view and account date controls | https://planexa.ir:8443/personal/calendar?view=day | en / ltr | 2026-12-01T09:12:15.048Z |
| Habits and routines: actual Personal module rendered | https://planexa.ir:8443/personal/habits | en / ltr | 2026-12-01T09:14:16.630Z |
| Habits: open the deployed create-habit dialog | https://planexa.ir:8443/personal/habits?sheet=habit | en / ltr | 2026-12-01T09:15:02.375Z |
| Habits: create through deployed dialog and read live habit list | https://planexa.ir:8443/personal/habits | en / ltr | 2026-12-01T09:15:34.444Z |
| Habits: completion updates the real persisted today count | https://planexa.ir:8443/personal/habits | en / ltr | 2026-12-01T09:17:33.161Z |
| Goals: actual Personal goals surface | https://planexa.ir:8443/personal/goals | en / ltr | 2026-12-01T09:17:34.504Z |
| Goals: open the deployed goal form | https://planexa.ir:8443/personal/goals?sheet=goal | en / ltr | 2026-12-01T09:19:38.321Z |
| Goals: create through deployed form and read persisted goal | https://planexa.ir:8443/personal/goals | en / ltr | 2026-12-01T09:21:13.269Z |
| Finance: real Jalali budget period and transaction overview | https://planexa.ir:8443/personal/finance | en / ltr | 2026-12-01T09:22:51.429Z |
| Finance: deployed expense form with Toman/Rial context | https://planexa.ir:8443/personal/finance?sheet=expense | en / ltr | 2026-12-01T09:23:27.708Z |
| Finance: real expense saved from the deployed Toman form | https://planexa.ir:8443/personal/finance | en / ltr | 2026-12-01T09:26:36.778Z |
| Finance currency display after real 100 Toman expense | https://planexa.ir:8443/personal/finance | en / ltr | 2026-12-01T10:26:32.467Z |
| Inbox live error state; capture did not complete | https://planexa.ir:8443/personal/inbox | en / ltr | 2026-12-01T10:27:42.216Z |
| Authentication recheck: fresh Client sign-in refused with HTTP 403 | https://planexa.ir:8443/sign-in | en / ltr | 2026-12-01T10:30:22.449Z |


27 labeled browser observations; this is not an API operation count. Exact actions and DOM snapshots are in browser*.json. Browser navigation/rendering and any mutation statements must be read at the scope of the named observation. Adapter persistence assertions are documented separately. Support/moderation has no Client surface; no browser support-ticket workflow is claimed. Browser push, natural session expiry/refresh, recovery links and mailbox delivery were not certified. Local corrections were never served to the production browser.

## Actual completed scope and blockers

At the latest Client checkpoint (16:29 Asia/Tehran), fresh sign-in for both designated accounts returned HTTP 403. Request IDs: 9823fe59-fdc9-45bd-92ed-a1d5deb543ea, 42e7acc9-f11f-46c1-bb65-0f5e57289492. The deployed browser also returned 403 and offered email-verification guidance. Later owner-authorized Admin reads confirmed both exact user IDs ACTIVE and VERIFIED, with no suspension. Admin health returned restore DOWN / RESTORE_UNAVAILABLE and worker DOWN. The reference SystemHealth maps its restore check directly to PrivacyGate.assert; SpacesService.admit asserts that same gate before user-specific checks. This identifies a service admission blocker rather than lost email verification. The underlying failing control/replay check is not exposed and remains unresolved. No server repair, restore, gate override or business mutation was performed. Earlier successful auth, ownership-denial and persisted workflow evidence remains valid at its recorded time. Later browser workflows and final authenticated fixture/session/export checks are BLOCKED; the finish phase exited 1 before those steps ran. One later recheck followed the owner's report of Admin ACTIVE/verified status; no repeated login loop was attempted.

| Product area | Browser result | Actual scope / adapter distinction |
| --- | --- | --- |
| Authentication / Personal context | EARLIER PASS; FINAL BLOCKED | Anonymous protected-route redirect; actual form sign-in and correct Client-1 context. Final fresh form sign-in refused with 403. Client-2 ownership isolation was adapter-only. |
| Dashboard | READ / DEFECT OBSERVED | Ready authenticated Overview rendered real QA totals. Budget-month label defect P-F03. |
| My Day / priorities / capacity | READ / DEFECT OBSERVED | Ready Top 3 and timeline rendered retained QA task/event. Unknown capacity contradicted free-hour hints; Now remained at mount minute (P-F04/P-F05). Reordering and rescheduling were adapter checks. |
| Tasks / detail / completion | MUTATION PASS | Created browser task, saw it after navigation; opened a retained QA priority detail and completed it (POST 200). Edit/reschedule/checklist/notes were adapter checks. |
| Calendar | READ PASS | Ready day view contained actual QA event; current date 1 Dec 2026 / 10 Azar 1405. Browser calendar mutation not claimed. |
| Habits | MUTATION PASS | Created a QA habit through the real dialog, completed today, and observed 1 of 1 today. Routine lifecycle was adapter-only. |
| Goals | MUTATION PASS | Created a title-only QA goal, then saw the active goal in the real list. Milestones/metric/lifecycle were adapter-only. |
| Finance / expenses | MUTATION PASS | Real form posted 100 Toman and Recent displayed it. Switching to Rial displayed 1,000 IRR; Azar budget period correct. Bill/report/export were adapter-only. |
| Inbox | BLOCKED AFTER ATTEMPT | Actual capture POST and list GET returned 403; form retained its text and showed an error. Capture success is not claimed. |
| Brain Dump | BLOCKED | No ready authenticated browser workflow completed before access was denied. Real adapter save/sort/readback covered separately. |
| Focus / recovery | BLOCKED | No browser timer workflow completed. Real session transition and duplicate-entry prevention were adapter checks. |
| Journal / Mood / Energy | BLOCKED | No browser writing/check-in completed. Real persistence and recoverable remove/restore were adapter checks. |
| Insights / statistics | BLOCKED | No ready browser workflow completed. Summary/time adapter evidence and pattern 500s are separate. |
| Weekly review | BLOCKED | No browser wizard completed. Past-week draft/completion persistence was adapter-only. |
| Daily shutdown / rollover | BLOCKED | No browser shutdown completed. Reflection and task movement were adapter checks; backend rollover preview/commit are unbound. |
| Settings / profile / privacy / security | BLOCKED | No browser settings mutation completed. Timezone/language restore, session revocation and isolation were adapter checks; profile PATCH returned 500. |
| Notifications / preferences / reminders | BLOCKED | Shell button presence is not a notification workflow. Delivered reminder/read/unread/snooze/dismiss were adapter-only; preferences GET returned 500. |
| Attachments / storage | BLOCKED | No browser upload completed. Actual adapter upload/list/download/detach/temp-remove passed; reusable files preserved. |
| Notes / content search / context-energy tags | MISSING OR LIMITED BINDING | No browser workflow claimed. Source shows task-linked Notes and destination commands, but no general Note/content-search adapters; unsupported task fields are disabled. |
| Support / moderation / communications / platform | MISSING CLIENT SURFACE | No browser UI exists for the new contract operations. Preserved fixtures and configuration reads are API-only diagnostics. |

Four product areas completed real browser mutations: Tasks, Habits, Goals and Finance. Dashboard, My Day and Calendar completed ready-state reads. Authentication succeeded earlier and failed at the final checkpoint. This is representative partial browser coverage, not one completed workflow for every Personal module. Preliminary/loading/form-open snapshots are observations only. All snapshots remain available, including failed interaction attempts. Persian RTL was observed on the anonymous sign-in screen; authenticated workflows ran in English LTR. An authenticated Persian settings workflow was not completed.

Browser cleanup: sign-out returned 200; local browser cookies were cleared. Old Node session cleanup could not run after access became unavailable. Earlier phases signed out their own sessions in finally; any sessions left by interrupted older phases were not certified revoked at this checkpoint.
