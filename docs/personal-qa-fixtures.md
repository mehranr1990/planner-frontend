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

<!-- end-resume-2026-12-03 -->

# Personal QA fixtures

2026-12-01, Asia/Tehran. All listed records are owner-authorized synthetic test records. Preserve support tickets, moderation resource reports, evidence bytes and their owning task/accounts for the later Admin gap-closure batch. No pre-existing unrelated records were permanently purged. A later owner-authorized Admin session read the two exact identity records and operational health; no Admin business mutation was executed. Credentials, cookies, proofs and email links are absent.

| Kind | ID / period | Owner | State / relationship | Preserve |
| --- | --- | --- | --- | --- |
| QA account | d344c479-cb42-423b-83aa-fe1c88b95169 | client-1 | registered; later authenticated | YES |
| QA account | 70c7182a-9234-487f-9f62-de065e7317df | client-2 | registered; later authenticated | YES |
| task | 9385ed62-4566-4f84-8bca-e651e388df8d | client-1 | open; moved to next day 15:00 by passing local adapter recheck; moderation report target | YES |
| file | 3ff5b360-abc0-4b14-b9a0-f0d8e07ecf87 | client-1 | ready | YES |
| file | 23bf686c-be2c-40c3-ac16-6083809b669f | client-1 | READY, detached | YES |
| habit | aa6bf813-8cfa-49e2-a7b2-a445b484da54 | client-1 | archived after completion/undo/skip and restore coverage | YES |
| routine | 19396b33-f7da-4898-af55-8bd42a6a9007 | client-1 | archived after routine execution coverage | YES |
| goal | c7789d81-0c09-4da3-8902-470f528094af | client-1 | archived after goal lifecycle coverage | YES |
| capture | a24a82ca-bfc3-4cd5-9686-1535c70db119 | client-1 | dropped/archive write persisted; drop/source map is transient | YES |
| bill | 8a4bd1c2-f318-425f-ace0-b11afd68632e | client-1 | archived after corrected bill version/preview and conflict checks | YES |
| weekly-review | 2026-05-04 | client-1 | completed | YES |
| focus-session | b3cb316e-7c32-4acb-8437-f12cbc2fa184 | client-1 | FINISHED | YES |
| budget | 2027-12-22 | client-1 | created; detailed evidence linked in JSON | YES |
| reminder | da9e55fe-91e6-4000-83f1-83335524794d | client-1 | created; detailed evidence linked in JSON | YES |
| bill | a2f8ba85-bdff-499b-81e1-4f516567931b | client-1 | paid/archived | YES |
| notification | e160e0b2-5d22-43cc-8d46-51d69c4246c0 | client-1 | delivered reminder notification; read/unread/snooze then dismissed | YES |
| personal-meeting | 32733d2b-349a-4642-b9f8-729372dfa287 | client-1 | organizer-only Personal meeting; no external invitations | YES |
| support-ticket | ec7e67d6-25dc-40ca-8cdc-aa6202d6518b | client-1 | NEW at creation; later QA reply POST/read-list succeeded; final current state not re-read | YES |
| support-evidence | fe2a47fd-fa27-4a91-9f5b-ecc8f8500e34 | client-1 | ticket ec7e67d6-25dc-40ca-8cdc-aa6202d6518b | YES |
| moderation-report | 9a47ef66-794c-447f-980c-69b14442f2cf | client-1 | NEW at creation; TASK target 9385ed62-4566-4f84-8bca-e651e388df8d; final current state not re-read | YES |
| moderation-evidence | b81bd7a4-5036-4984-9e0a-8aafcdb0e2a9 | client-1 | report 9a47ef66-794c-447f-980c-69b14442f2cf | YES |
| goal | e3dc20a5-3272-49d8-b2b7-5cd406ed4acf | client-1 | archived | YES |
| calendar-event | ebcffa24-1084-4fcf-90c7-7b0bb5298981 | client-1 | retained Personal event; actual edit adapter moved to 18:30 for 45 minutes | YES |
| habit | 00aef332-918b-4126-b50e-63cdbb0914fe | client-1 | active | YES |
| goal | 5000e8c0-84ef-4923-823e-b9790930a6e2 | client-1 | archived | YES |
| export | a612f39c-f21d-4f0a-b30e-68e40afadcd2 | client-1 | FAILED | YES |

Explicit cleanup: temporary task/file fixtures were soft-deleted/deleted only through supported adapters; habits/routines/goals/bills were archived where reached. Finance expense corrections were reversed; a retained 10 IRR synthetic paid bill and QA future-month budget remain. Focus TRACKED/MANUAL entries and completed past-week review are retained. Working hours and account timezone/language were restored by read-modify-write flows. Inbox process/drop markers are transient even though their archive writes persist. No blanket cleanup or unrelated-record deletion was performed.

Support/moderation creations initially failed because this diagnostic harness omitted required Idempotency-Key headers; evidence reads initially omitted evidenceId. These are harness corrections, not Client defects. Created ticket/report/evidence IDs were retained and reused for read-back. Default finance account/category names are the actual adapter's normal provisioning values; explicitly titled fixtures use [QA].

## Browser-created retained fixtures

| Kind | ID | Owner | Last observed state | Preserve |
| --- | --- | --- | --- | --- |
| task | b358749a-2d90-4b2e-bcd8-359dfa8647e7 | client-1 | created in deployed browser | YES |
| task | 4a4ab5ab-e8aa-48b5-84b9-bc6c790954b8 | client-1 | completed in deployed browser | YES |
| habit | 00aef332-918b-4126-b50e-63cdbb0914fe | client-1 | created and completed today; 1 of 1 in live DOM | YES |
| goal | cb1997d7-898a-4818-a7ec-fdc35d97a8d9 | client-1 | created in deployed browser | YES |
| expense | 62514436-b86e-40b3-ac1f-6921a1e04198 | client-1 | posted 100 Toman / 1000 IRR in deployed browser | YES |

All states are last observed evidence, not a guarantee of current server state. At the latest Client checkpoint (16:29 Asia/Tehran), fresh sign-in for both designated accounts returned HTTP 403. Request IDs: 9823fe59-fdc9-45bd-92ed-a1d5deb543ea, 42e7acc9-f11f-46c1-bb65-0f5e57289492. The deployed browser also returned 403 and offered email-verification guidance. Later owner-authorized Admin reads confirmed both exact user IDs ACTIVE and VERIFIED, with no suspension. Admin health returned restore DOWN / RESTORE_UNAVAILABLE and worker DOWN. The reference SystemHealth maps its restore check directly to PrivacyGate.assert; SpacesService.admit asserts that same gate before user-specific checks. This identifies a service admission blocker rather than lost email verification. The underlying failing control/replay check is not exposed and remains unresolved. No server repair, restore, gate override or business mutation was performed. Earlier successful auth, ownership-denial and persisted workflow evidence remains valid at its recorded time. Later browser workflows and final authenticated fixture/session/export checks are BLOCKED; the finish phase exited 1 before those steps ran. One later recheck followed the owner's report of Admin ACTIVE/verified status; no repeated login loop was attempted.

Support evidence fe2a47fd-fa27-4a91-9f5b-ecc8f8500e34 and moderation evidence b81bd7a4-5036-4984-9e0a-8aafcdb0e2a9 had successful real-byte readback in final.json. Keep both accounts, ticket/report, target task and all designated evidence/file records for Admin verification. No cleanup was performed on them. The 100-Toman browser expense remains posted; the earlier expense correction/reversal applied to a different QA transaction.
