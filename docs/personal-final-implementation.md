# Personal final implementation

2026-12-05, Asia/Tehran. Approved supported Personal Client workflows are implemented locally, with explicit contract limits below. **This is not deployed acceptance or a declaration that all Backend capabilities are available for Personal.** U03 and B02 remain owner-deferred; U23 Personal retention is a confirmed contract gap, and U09 unmapped catalog keys require documented mappings. No further UX approval is requested.

Published Backend reference: defa7b056c07c369b9182c2e72bb2c9769a2f51f, read-only; existing compose modification untouched. Canonical contract: **1,576 operations**, SHA256 **6741c06eb594de2c8bae693130de5e5115d8dddcc2ffe5de78c467036759197c**. Frontend handoff and generated base types refreshed, with no dependency change. Personal denominator is **364**, exactly prior 363 plus GET /api/v1/goals/{id}/target-history.

| Measure | Count / meaning |
| --- | --- |
| Typed JSON adapter bindings | 350 |
| Meaningful UI/composite workflow connections | 333, including 2 browser-owned callbacks |
| Targeted locally verified distinct-operation subset | 60 |
| Historical FRONTEND LIVE VERIFIED | 180 |
| Historical operations with unchanged published schema | 150 |
| Unchanged historical operations still in active supported workflows | 148 |
| New deployed/live verification | 0 |
| Owner-deferred | 17: U03 12, B02 5 |
| Personal retention contract blocked | 3 |
| Prior intentional rewards/offline exclusion | 8 |
| Legacy minute-capacity intentionally unused | 3 |

These counts distinguish adapter wiring, actual application callers, local tests and historical live evidence. The 284 generated service functions are not counted as 284 new operations; duplicates are deduplicated by method/path. Historical 260 adapters, 54 waiting UI and 90 waiting implementation are superseded by the current source inventory. The remaining non-connected rows are exactly the deferred/contract-blocked/intentional/legacy categories; no supported approved operation is left as an unexplained adapter-only row.

| Decision | Current status | Result / boundaries |
| --- | --- | --- |
| U01 | Implemented locally | /personal/notes and /personal/notes/[id]; navigation, list/cards, folder hierarchy/create/rename/move/archive, loaded-page search/sort, active/archive, safe Markdown, autosave, conflict comparison, history and mobile editor; unsaved navigation protection. No invented restore/pin/permanent deletion. |
| U02 | Implemented locally | Independent child Tasks beside Checklist, full child navigation/editing, multi-level expandable list, parent links, derived child progress. Completion warnings in Tasks/bulk, Overview, Focus, My Day and Calendar; no automatic parent completion or cascade. |
| U03 | OWNER-DEFERRED | 12 template/saved-filter operations remain typed/preserved; no management/application UI activated. Ordinary temporary filters remain. |
| U04 | Implemented locally | Shutdown server preview, explicit missing-source-plan inclusion, selected-subset MOVE, exact source/target/settings/Task/item revisions, per-item results, stable retry key. Partial-finalization receipt skips completed writes; fresh changed Task dates require explicit reconfirmation. |
| U05 | Implemented locally; deployed recheck required | Existing five pattern cards retain ready/collecting/unavailable and null values. Six detailed statistics families add bounded range/group/cohort, account timezone, source identity, actual denominators, exact decimal/currency separation, period buckets and summaries. |
| U06 | Implemented to exposed contract | Independent Support route/shell entry, queue + free-text category, tickets/create/detail/replies, evidence consent/upload/download, notices/read, state-dependent reopen/feedback, memory-only email token. Category catalog and scan status are not exposed; inbound activation is explicitly DISABLED. |
| U07 | Implemented to exposed contract | Task/Note contextual Report, explicit reason/description/confirmation, selected evidence consent, owned reports/detail/public history and eligible appeals inside Support. No private attachment copying. |
| U08 | Implemented to exposed contract | Notification center Communications tab, full bodies/read state/pagination, separate SYSTEM/DIRECT/GROUP/GLOBAL preferences. Inbox DTO has no kind field: no invented per-kind inbox filter. |
| U09 | Implemented supported mapping; exact catalog gaps documented | Personal and signed-out maintenance with locale/module scope, honest unavailable status/retry. uploads.maxBytes constrains evidence. Four public keys lack an approved Client control/default/precedence mapping; no invented behavior. |
| U10 | Implemented to exposed contract | Persistent capture origin/snooze/drop/archive/destination IDs; all create/link conversion targets and Journal/Brain Dump append; real Event/Reminder forms, parse with explicit adoption, voice WAV recording/upload/complete/authorized playback/download/removal and partial cleanup state. |
| U11 | Implemented to exposed contract | Central Task labels panel and existing assignment: list/detail/create/rename/remove, exact revisions and impact explanation. Contract has no color or archive field. |
| U12 | Implemented locally | Task list/detail and Calendar recurring Task lifecycle: paginated series/occurrences, detail/history, complete/skip/cancel occurrence, confirmed whole-series end-date changes/cancellation; preserves catch-up. |
| U13 | Implemented locally | Planning route/nav: weekly plan read/create/allocation, Weekly Review history/detail/edit/remove, interval-based working hours, seven weekday arrays, multiple intervals, exceptions and null clear, schedule capacity. Legacy minute model left unused. |
| U14 | Implemented locally; static browser evidence available | Generic Event CRUD/catalog, recurring series/occurrence scopes, advisory conflict reads, all-day and timed normalization, Time Blocks, Personal/Shared Task linkage, authorized overlays/origins, meetings/social errors. Confirmed mobile Month disappearance fixed before broader implementation. |
| U15 | Implemented locally | Habit stats, effective schedules/rules, entries/detail/history/correction/void and water summary; one-off REST is neutral and preserves logs; no immutable type/unit mutation. |
| U16 | Implemented locally | Life Area CRUD/archive, Goal milestones/metrics, weighted Task/Habit associations with source revisions, progress snapshots/reviews/history and separate nullable targetText/history (max 2000). |
| U17 | Implemented locally; real lease/delivery recheck required | Server session list/detail/history, recoverable session create and correct recovery command dispatch, 30-second heartbeat, interrupted recovery followed by explicit resume, exact uncertain-command retry; legacy cycle timer retained. MANUAL time correction/history/void; TRACKED read-only; no duplicate manual write. |
| U18 | Implemented locally | Unlocked Journal/Mood records, explicit separate Journal creation, exact selected freeform record editing, versions/removal, Mood correction/void/history; private query gcTime zero and Gregorian localDate/entry identity routing. Existing daily check-in preserved. |
| U19 | Implemented locally | Accounts/categories/budgets/savings CRUD/archive and budget periods/history; transaction ledger/history, exact same/cross-currency internal transfer and atomic expense-from-Capture. Existing bills and Finance export preserved. |
| U20 | Implemented locally; delivery not claimed | Explicit eligible-channel notification test only; API acceptance is distinguished from actual browser/device delivery. |
| U21 | Implemented locally; genuine browser recheck required | Current-browser subscription update using real endpoint/keys plus exact revision/idempotency; permission/worker failure is unknown + Retry. Existing consent/register/revoke retained. |
| U22 | Implemented to published projection DTOs | Personal Work route/nav consumes all five /me/work feeds, workspace directory/origin and source links. Published feeds are Project-shaped; no invented Team/Company DTOs or expanded workspace mutation. |
| U23 | BACKEND CONTRACT GAP | Personal Settings explains unavailability. Retention catalog context and Space kind both exclude PERSONAL; 3 operations cannot be legitimately exercised for Personal. No surrogate Shared mutation. |
| U24 | Implemented locally | Separate revoke-all action, explicit current-session warning/confirmation, actual /auth/revoke-sessions, clear private client state only after success, then sign-in. Targeted/other-session controls retained. |

## Additional confirmed mobile Calendar defect

Actual root cause was identified before implementing the fix: MonthView deliberately hides title chips below 640px, while the selected-day Agenda was mounted only in calendar-side with hidden lg:flex (hidden below 1024px). Thus the shared source correctly counted Personal 1 but mobile had only dots and no readable/selectable item row. At 768px chips existed, but selection still lacked its full agenda/overflow list. Seven regression cases failed on the original layout.

The correction mounts the same DayAgendaPanel/AgendaList and normalized CalendarData in the mobile main column, retaining desktop sidebar presentation. Personal cannot be hidden by layer state. There is no separate mobile fetch. rangeDays also excludes adjacent-month padding dates because those cells intentionally render blank. Counts now deduplicate scope:id across day segments: selected day/full week/actual selected calendar month/next 14 agenda days, before layer filters; recurring occurrence identities remain distinct. Week mobile may show only the selected day while its documented counter scope remains the whole week.

The broader U14 work adds all-day records through a separate Calendar-day read; My Day timed scheduling remains timed. Both timed/all-day Events and Time Blocks preserve actual resource/series/occurrence/exception schedule metadata. Account timezone determines boundaries; Gregorian API dates and Jalali/English presentation use existing converters. Selected Calendar anchor synchronizes the stable MyDay provider. Create/edit/reschedule invalidations update the same normalized collection without refresh; tests cover navigation/remount and URL-selected day. A bare Task date/time is not a server Time Block: explicit scheduling produces the linked Calendar block; this existing eligibility rule is preserved.

Key Calendar files: calendar-screen.tsx, month-view.tsx, domain/navigation.ts, domain/layers.ts, calendar-toolbar.tsx, use-calendar-data.ts, week-view.tsx, agenda-view.tsx, selected-event-panel.tsx, event-dialog.tsx, calendar-records.tsx; data/api/api-blocks-repository.ts, data/queries.ts, domain model and localized calendar/personal catalogs. Targeted regressions: calendar-screen.test.tsx, calendar-domain.test.ts, api-blocks-repository.test.ts. [All modified files/status](personal-final-evidence/changed-files.json). [62 static browser frames, including 42 Calendar cases](personal-final-evidence/viewports.json); [verification boundaries](personal-final-local-acceptance.md).

## Reports and quality

[UI inventory](personal-final-ui-inventory.md) describes routes/pages/cards/tabs/dialogs/actions/fields and endpoint families. [364-operation matrix](personal-final-operation-matrix.md) records each previous classification/current adapter/caller/evidence/prerequisite. [Backend limits](personal-final-backend-blockers.md) separates actual gaps from deployment dependencies. [Local acceptance](personal-final-local-acceptance.md) records exact gates, security and viewport evidence. [Targeted live recheck](personal-final-live-recheck-plan.md) avoids replaying the complete production suite.

| Gate | Final exit |
| --- | --- |
| api-types | 0 |
| typecheck | 0 |
| lint | 0 |
| unit | 0 |
| build | 0 |
| audit | 0 |

Final reconciled unit evidence: **2702 passed, 0 failed, 33 skipped across 364 test files**. This combines the initial full checkpoint (2691 passed / 7 failed / 33 skipped) with failure-specific whole-file follow-ups and one added completion-guard file; it is not a second full-suite execution. Tests are deduplicated by their latest file result. [Exact run/file reconciliation](personal-final-evidence/unit-reconciled.json). The 33 skips comprise the 31 preserved baseline skips and 2 explicitly excluded B02 tests.

All combined dirty files, including owner changes and earlier eight corrections/59 bindings, remain reviewable in [Git status](personal-final-evidence/git-status.txt) and [changed-file manifest](personal-final-evidence/changed-files.json); this list is not exclusive attribution. 51/51 historical evidence hashes retained. Prior QA fixture ownership/history remains authoritative. No subagents, automated E2E, Backend/infrastructure/production mutations, commit, push or deployment.

## Calendar contract boundary confirmed in final type review

Published Time Block create/schedule-PATCH accepts TIMED only; Event supports TIMED and ALL_DAY. Existing all-day-shaped Time Block responses remain visible and allow metadata/Task-link editing or removal without sending an unsupported all-day schedule or silently converting to TIMED. Read-only dates use the existing localized formatter. This is a contract-shaped control boundary, not a missing timed-block workflow.

An additional targeted regression verifies exact If-Match and absence of schedule in an existing all-day Time Block metadata PATCH. Parent-child metadata coverage verifies status/priority/energy/context and a due instant crossing midnight in Asia/Tehran.
