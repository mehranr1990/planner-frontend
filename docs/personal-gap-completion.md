# Personal integration gap completion

Final delivery: 2026-12-04, Asia/Tehran. Implementation/evidence checkpoint: 2026-12-03. **Local implementation delivered; full Personal acceptance remains partial. Nothing was deployed.**

59 previously unmapped operations now have typed production bindings: 201 → 260 of 363. Five newly mapped operations reach approved existing UI, and already-bound Notes POST now powers Quick Note: six UI operation connections/extensions in total. The remaining 54 newly mapped operations have adapters but need approved UI. These numbers distinguish callable adapters, UI wiring and real live verification. **Newly live verified: zero.**

## Completed locally

- General Quick Note saves a real Note with MARKDOWN v1 content and one stable command key across uncertain retries. It does not create/archive a capture as a substitute. Full Notes/folder management still needs U01.
- Existing command palette searches actual Personal content, with pagination, error handling, cancellation on close, no persisted search cache and safe text rendering. Hidden Goals are excluded; Journal/Mood are explicitly excluded. Task/Goal/Capture results use existing routes. Notes return snippets; opening/editing requires the approved reader decision.
- Inbox Task/Note use server atomic triage, preserve full source text, reject stale source edits, retain server target identity across a new adapter, and avoid duplicate target creation or impossible Undo. Task duration is a separate write; partial metadata failure explicitly acknowledges the created Task. Journal/Brain Dump/drop/origin and other destinations remain limited by B03/U10.
- Invitation bell uses the authoritative unread total rather than estimating from loaded pages; mark-read invalidation refreshes the total.
- Personal layout consumes public maintenance messages with locale fallback and Personal-module filtering. It never interprets status as authorization or claims health after a failed read. Configuration keys still need U09.
- Approved product navigation sends only enum page and random eventId, best effort, no private text/URL/query/entity ID/timestamp, no Journal/Mood visits and no demo-mode events. Source approval: Backend frontend-handoff/PLATFORM_ADMIN_P7.md ordinary navigation contract. Server collection policy remains authoritative.

## Contract reconciliation

The verification baseline (Backend 0f9ff0a, 1412 operations) and the old base generated Client snapshot (293 operations) were different artifacts. Against the verification baseline, all 337 retained applicable operations are unchanged and **26 are added**. Against the old generated base, Personal has **72 additions, 32 changed operations and 259 unchanged**. The full approved snapshot has 1575 operations. Non-Personal types in that complete mirror do not activate or implement Shared scopes.

Latest approved Backend handoff copied to frontend-handoff/openapi.json; SHA256 `108033d622c6a9ca46383661b85d202f3441de3420b5816daa352a2eac28edc0`. Backend revision `7f8582224af97d713ae6c09183917f38ce1db48d`. Regenerated src/api/generated/openapi.d.ts using supported `npm run api:types`; no dependency upgrade or Backend edit. Existing generated domain subsets remain in use where already bound; current base types cover all new bindings. API/handoff mirrors differ in formatting only in the retained reference evidence.

[All 32 changed operations and the 26 added operations](personal-gap-evidence/personal-contract-changes.json), [initial complete contract comparison](personal-gap-evidence/contract-delta.json). Changes include Habit metadata, recoverable Focus fields, notification module channels, calendar-series variants and auth admission/suspension descriptions/headers. Existing recovery/accounting flow is preserved; no unapproved recoverable Focus activation.

| Typed service family | Functions | Previously unmapped operations |
| --- | --- | --- |
| subtasks | 2 | 2 |
| templates | 6 | 6 |
| filters | 6 | 6 |
| rollover | 2 | 2 |
| statistics | 10 | 6 |
| notes | 6 | 4 |
| folders | 5 | 5 |
| search | 1 | 1 |
| communications | 4 | 4 |
| support | 12 | 12 |
| moderation | 6 | 6 |
| platform | 2 | 2 |
| telemetry | 1 | 1 |

The generated service has 63 functions; six duplicate already-mapped operations are excluded from the new count. Atomic Capture triage and invitation unread-count add two further previously unmapped operations, yielding 59 unique new bindings. Caller-owned exact revisions, body revisions and idempotency keys are preserved; errors propagate without Mock fallback, hidden retries or cleanup.

Exact previous/approved schema values for all 85 changed locations are in [contract schema details](personal-gap-evidence/contract-schema-details.json).

## Verification classifications

| Retained deployed/live classification | Operations |
| --- | --- |
| FRONTEND LIVE VERIFIED | 180 |
| BLOCKED | 145 |
| FIXED LOCALLY — LIVE RECHECK PENDING | 3 |
| API ONLY VERIFIED | 17 |
| PARTIALLY VERIFIED | 6 |
| INTENTIONALLY UNSUPPORTED | 8 |
| NOT TESTED — SAFETY RESTRICTION | 4 |

The deployed classifications remain unchanged. The updated matrix adds a separate local classification to every operation and reviews every prior BLOCKED, PARTIALLY VERIFIED and API ONLY VERIFIED row. A previously verified operation may also have an unverified new UI caller; historical success is not transferred to that new caller.

| Current local implementation / remaining dependency | Operations |
| --- | --- |
| FRONTEND LIVE VERIFIED | 179 |
| LOCAL ADAPTER READY — UX DECISION PENDING | 54 |
| MISSING FRONTEND IMPLEMENTATION / BINDING — UX DECISION PENDING | 90 |
| FIXED LOCALLY — LIVE RECHECK PENDING | 3 |
| EXISTING UI — HISTORICAL MIXED EVIDENCE RETAINED | 4 |
| LOCAL UI CONNECTED — LIVE RECHECK PENDING | 6 |
| BLOCKED | 11 |
| INTENTIONALLY UNSUPPORTED | 8 |
| PARTIALLY VERIFIED | 2 |
| NOT TESTED — SAFETY RESTRICTION | 4 |
| EXISTING BROWSER-OWNED OPERATION — LINK FIXTURE PENDING | 2 |

[Operation-by-operation matrix](personal-gap-matrix.md) · [machine-readable matrix including request IDs/evidence](personal-gap-evidence/matrix.json). Categories separate missing implementation, missing binding, browser-owned operations, runtime defects, contract limits, fixture prerequisites, intentional deferral and safety restriction. Generic authentication blockers were not reused after the recorded repair.

## Security and preserved corrections

All eight earlier corrections and their regression files are retained: Day Plan revision refresh, null energy/chart gaps, Jalali Finance period naming, server-based My Day capacity, live planner clock, truthful generic-403 guidance, public auth POST fallback and real Shutdown capacity. They remain unpublished.

Native form security now covers all 39 audited Personal/auth and credential-bearing forms; unsafe implicit GET count: **0**. Profile/password/email-change/export/deletion forms and Personal content/finance forms explicitly use POST. Six additional credential confirmation forms in four existing Project/Company/Social files receive only method=post as part of the requested global sensitive-form security correction; no scope workflows, adapters or permissions were expanded. Hydrated handlers remain in place. Offline source audit and targeted UI tests were used; no credential-bearing GET was reproduced on production, raw credential logs inspected or credential values printed.

New meaningful regression coverage uses the actual production adapters with isolated in-memory unit transports: Note persistence/retry key and no capture substitute; triage fresh-adapter persistence, duplication/conflict/stale-source handling and honest partial duration result; search pagination, unavailable state, route opening, abort/private exclusions and module visibility; authoritative invitation total/read invalidation; maintenance scope/locale/text/error handling; coarse telemetry privacy/demo exclusion; native form audit. Unit transport fixtures are not a production Mock fallback and are never called live evidence. Existing unchanged live evidence and retained fixtures are reused.

## Final quality checkpoint

| Gate | Exit |
| --- | --- |
| npm run api:types:check | 0 |
| npm run typecheck | 0 |
| npm run lint | 0 |
| npm test -- --maxWorkers=2 --reporter=json --outputFile=test-results/personal-gap/gates/unit.json | 0 |
| npm run build | 0 |
| npm run audit:prod -- --json | 0 |

Unit results: **2623 passed, 0 failed, 31 skipped**. Full-suite output is test-results/personal-gap/gates/unit.json. Targeted results overlap the full run and are not added to it.

[Initial gate evidence](personal-gap-evidence/gates.json) and [failure-specific successful follow-ups](personal-gap-evidence/gates-recheck.json). The first pass caught a missing test-fixture currency and the reserved module variable name; both were corrected. Audit initially hit ECONNRESET and succeeded on its follow-up; no dependency changes were made. Mandatory gates ran once at the final checkpoint; any failure-specific follow-up is separately recorded. Automated E2E and the complete live mutation suite were not run. Live mutation credentials were excluded from the gate process environment. No subagents, new dependencies, permanent fixture deletion, commit, push or deployment.

## Remaining decisions and dependencies

[Exact UX proposals U01–U24](personal-ux-decisions.md) cover new Notes/folders, true child Tasks, templates/filters, rollover, detailed metrics, support/evidence, moderation/evidence, communications and the other distinct unbound actions. No invented screens or redesign are included. Adapter-only support/moderation functions do not imply user-facing acceptance. Rewards and offline sync remain intentionally deferred.

[Actionable Backend handoff B01–B07](personal-backend-handoff.md) separates five pattern 500s, asynchronous export FAILED, Inbox contract limits, energy/context persistence and other confirmed contract restrictions. Includes expected/actual behavior, precise endpoints, request IDs where sent and reproducible evidence; source-only limitations explicitly have no request ID. Earlier repaired infrastructure failures are historical rather than current frontend defects.

[QA fixture registry](personal-qa-fixtures.md) remains authoritative. All 51 retained reports/evidence files match [the preservation manifest](personal-gap-evidence/preserved-evidence-manifest.json). Existing support ticket, moderation report, both evidence records and Task attachments were not recreated or changed during this batch, preserving the later Admin verification.

## Modified source / contract files and Git status

The list below is the complete combined worktree-versus-HEAD source/contract status, including preserved earlier corrections, not a claim that every file was introduced by this batch. New helpers/reports and exact status are in [changed-files JSON](personal-gap-evidence/changed-files.json) and [git status](personal-gap-evidence/git-status.txt). No deleted source files, commits, pushes or deployment were introduced.

- [frontend-handoff/openapi.json](../frontend-handoff/openapi.json) (M)
- [src/api/generated/openapi.d.ts](../src/api/generated/openapi.d.ts) (M)
- [src/app/(app)/personal/layout.tsx](../src/app/(app)/personal/layout.tsx) (M)
- [src/components/shell/command-palette.tsx](../src/components/shell/command-palette.tsx) (M)
- [src/components/shell/notifications-popover.tsx](../src/components/shell/notifications-popover.tsx) (M)
- [src/data/api/api-day-plans.test.ts](../src/data/api/api-day-plans.test.ts) (M)
- [src/data/api/api-day-plans.ts](../src/data/api/api-day-plans.ts) (M)
- [src/data/api/api-inbox-repository.test.ts](../src/data/api/api-inbox-repository.test.ts) (M)
- [src/data/api/api-inbox-repository.ts](../src/data/api/api-inbox-repository.ts) (M)
- [src/data/api/api-insights-repository.test.ts](../src/data/api/api-insights-repository.test.ts) (M)
- [src/data/api/api-insights-repository.ts](../src/data/api/api-insights-repository.ts) (M)
- [src/data/api/api-invitation-feed.test.ts](../src/data/api/api-invitation-feed.test.ts) (M)
- [src/data/api/api-invitation-feed.ts](../src/data/api/api-invitation-feed.ts) (M)
- [src/data/domain.ts](../src/data/domain.ts) (M)
- [src/data/personal-services-queries.ts](../src/data/personal-services-queries.ts) (M)
- [src/data/personal-services.ts](../src/data/personal-services.ts) (M)
- [src/data/provider.tsx](../src/data/provider.tsx) (M)
- [src/data/queries.ts](../src/data/queries.ts) (M)
- [src/data/repositories.ts](../src/data/repositories.ts) (M)
- [src/design-system/data-display/layered-area.test.tsx](../src/design-system/data-display/layered-area.test.tsx) (M)
- [src/design-system/data-display/layered-area.tsx](../src/design-system/data-display/layered-area.tsx) (M)
- [src/features/auth/account-settings-panel.tsx](../src/features/auth/account-settings-panel.tsx) (M)
- [src/features/auth/screens/auth-screens.test.tsx](../src/features/auth/screens/auth-screens.test.tsx) (M)
- [src/features/auth/screens/recovery-screens.tsx](../src/features/auth/screens/recovery-screens.tsx) (M)
- [src/features/auth/screens/sign-in-screen.tsx](../src/features/auth/screens/sign-in-screen.tsx) (M)
- [src/features/auth/screens/sign-up-screen.tsx](../src/features/auth/screens/sign-up-screen.tsx) (M)
- [src/features/brain-dump/brain-dump-overlays.tsx](../src/features/brain-dump/brain-dump-overlays.tsx) (M)
- [src/features/companies/settings/company-settings-screen.tsx](../src/features/companies/settings/company-settings-screen.tsx) (M)
- [src/features/companies/work/company-work-screen.tsx](../src/features/companies/work/company-work-screen.tsx) (M)
- [src/features/finance/expense-sheet.tsx](../src/features/finance/expense-sheet.tsx) (M)
- [src/features/finance/finance-screen.tsx](../src/features/finance/finance-screen.tsx) (M)
- [src/features/focus/focus-pick.tsx](../src/features/focus/focus-pick.tsx) (M)
- [src/features/focus/focus-side-panels.tsx](../src/features/focus/focus-side-panels.tsx) (M)
- [src/features/goals/goal-panels.tsx](../src/features/goals/goal-panels.tsx) (M)
- [src/features/goals/goal-sheet.tsx](../src/features/goals/goal-sheet.tsx) (M)
- [src/features/habits/habit-sheet.tsx](../src/features/habits/habit-sheet.tsx) (M)
- [src/features/habits/today-tile.tsx](../src/features/habits/today-tile.tsx) (M)
- [src/features/inbox/inbox-screen.tsx](../src/features/inbox/inbox-screen.tsx) (M)
- [src/features/inbox/use-inbox-actions.ts](../src/features/inbox/use-inbox-actions.ts) (M)
- [src/features/journal/journal-composer.tsx](../src/features/journal/journal-composer.tsx) (M)
- [src/features/journal/mood-check-in.tsx](../src/features/journal/mood-check-in.tsx) (M)
- [src/features/my-day/my-day-context.tsx](../src/features/my-day/my-day-context.tsx) (M)
- [src/features/my-day/timeline/timeline-card.test.tsx](../src/features/my-day/timeline/timeline-card.test.tsx) (M)
- [src/features/my-day/timeline/timeline-card.tsx](../src/features/my-day/timeline/timeline-card.tsx) (M)
- [src/features/my-day/timeline/use-day-data.ts](../src/features/my-day/timeline/use-day-data.ts) (M)
- [src/features/overview/cards/finance-card.tsx](../src/features/overview/cards/finance-card.tsx) (M)
- [src/features/overview/overview-screen.test.tsx](../src/features/overview/overview-screen.test.tsx) (M)
- [src/features/personal-services/account-data.tsx](../src/features/personal-services/account-data.tsx) (M)
- [src/features/personal-services/bills-panel.tsx](../src/features/personal-services/bills-panel.tsx) (M)
- [src/features/personal-services/reminder-dialog.tsx](../src/features/personal-services/reminder-dialog.tsx) (M)
- [src/features/personal-services/routines-card.tsx](../src/features/personal-services/routines-card.tsx) (M)
- [src/features/projects/settings/settings-lifecycle.tsx](../src/features/projects/settings/settings-lifecycle.tsx) (M)
- [src/features/review/review-steps.tsx](../src/features/review/review-steps.tsx) (M)
- [src/features/sheets/quick-note.tsx](../src/features/sheets/quick-note.tsx) (M)
- [src/features/shutdown/shutdown-screen.test.tsx](../src/features/shutdown/shutdown-screen.test.tsx) (M)
- [src/features/shutdown/shutdown-screen.tsx](../src/features/shutdown/shutdown-screen.tsx) (M)
- [src/features/shutdown/tomorrow-card.tsx](../src/features/shutdown/tomorrow-card.tsx) (M)
- [src/features/shutdown/use-shutdown.ts](../src/features/shutdown/use-shutdown.ts) (M)
- [src/features/social/live/group-live.tsx](../src/features/social/live/group-live.tsx) (M)
- [src/features/tasks/create/task-create-screen.tsx](../src/features/tasks/create/task-create-screen.tsx) (M)
- [src/features/tasks/detail/detail-tabs.tsx](../src/features/tasks/detail/detail-tabs.tsx) (M)
- [src/features/tasks/list/inline-edit.tsx](../src/features/tasks/list/inline-edit.tsx) (M)
- [src/messages/en/auth.json](../src/messages/en/auth.json) (M)
- [src/messages/en/inbox.json](../src/messages/en/inbox.json) (M)
- [src/messages/en/shell.json](../src/messages/en/shell.json) (M)
- [src/messages/fa/auth.json](../src/messages/fa/auth.json) (M)
- [src/messages/fa/inbox.json](../src/messages/fa/inbox.json) (M)
- [src/messages/fa/shell.json](../src/messages/fa/shell.json) (M)
- [src/data/api/api-personal-gap-services.test.ts](../src/data/api/api-personal-gap-services.test.ts) (??)
- [src/data/api/api-personal-gap-services.ts](../src/data/api/api-personal-gap-services.ts) (??)
- [src/data/use-planner-clock.test.tsx](../src/data/use-planner-clock.test.tsx) (??)
- [src/data/use-planner-clock.ts](../src/data/use-planner-clock.ts) (??)
- [src/features/auth/native-form-security.test.ts](../src/features/auth/native-form-security.test.ts) (??)
- [src/features/personal/navigation-telemetry.tsx](../src/features/personal/navigation-telemetry.tsx) (??)
- [src/features/personal/personal-gap.test.tsx](../src/features/personal/personal-gap.test.tsx) (??)
- [src/features/personal/platform-bindings.test.tsx](../src/features/personal/platform-bindings.test.tsx) (??)
- [src/features/personal/platform-notice.tsx](../src/features/personal/platform-notice.tsx) (??)
