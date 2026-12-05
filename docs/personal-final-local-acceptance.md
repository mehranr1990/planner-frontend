# Personal final local acceptance

2026-12-05, Asia/Tehran. Local implementation and regression evidence only. Actual isolated Backend integration: **not performed** (no authorized running isolated Backend established). New deployed/live verification: **0**. Final owner visual review remains separate.

| Gate | Final exit |
| --- | --- |
| api-types | 0 |
| typecheck | 0 |
| lint | 0 |
| unit | 0 |
| build | 0 |
| audit | 0 |

Final reconciled unit evidence: **2702 passed, 0 failed, 33 skipped across 364 test files**. This combines the initial full checkpoint (2691 passed / 7 failed / 33 skipped) with failure-specific whole-file follow-ups and one added completion-guard file; it is not a second full-suite execution. Tests are deduplicated by their latest file result. [Exact run/file reconciliation](personal-final-evidence/unit-reconciled.json). The 33 skips comprise the 31 preserved baseline skips and 2 explicitly excluded B02 tests.

Initial typecheck identified only three unknown-body accesses in newly added tests; assertions were narrowed to the actual typed Calendar body and object matches. Follow-up gate evidence records the result. Initial lint had zero errors/five unused-import warnings; removed those imports. Full checks run once at the final checkpoint; follow-ups are limited to failures and later concrete fixes. Initial and follow-up logs are separate in [gates](personal-final-evidence/gates.json) and gates-recheck.json when present. No dependencies were upgraded to fix audit findings.

The full-suite name filter excludes only the two existing B02 Full Account Export tests (password/artifact and JSON artifact). Finance export and account deletion tests remain; no live lifecycle mutation was run. Existing skips are not weakened. Targeted test runs overlap the full suite and are not added to its total. The post-checkpoint completion-guard file is reported separately if collected after the full run started.

Targeted operation acceptance: **60 unique operations**, conservative subset with [test/level mapping](personal-final-evidence/verification-manifest.json). Coverage includes Note autosave/conflict/archive/fresh read and unsafe navigation; B03 durable atomic triage/snooze/drop; B04 metadata fresh reads; B05 target null-clear separate from metric; B06 neutral REST; support creation/evidence consent, report no attachment copy, independent communication preferences/read state; selected-subset rollover/stable keys/partial-finalization receipt; Focus compatible lifecycle and uncertain exact-command retry; Journal selected identity; exact Finance/Toman beyond float precision and stale atomic expense. Other wired operations are source/typed/build checked, not promoted to per-operation verified counts.

Calendar regression file has 45 cases: timed/all-day visibility at 320, 375, 390, 430, 768 in day/week/month/agenda; desktop comparison, date/range/counter scope, filters, selected-date remount, creation/edit/move invalidation, Persian RTL. Adapter tests distinguish all-day Calendar from timed My Day and use account-zone boundaries. Tests use actual production adapter code with isolated local transports where stated; screen-only fixtures are labeled as such. Initial seven original mobile regressions failed before the layout fix.

Static browser inspection: **62 frames**, including **42 Calendar** (40 mobile combinations plus desktop Month en/fa), Notes and Support at five widths/two locales. Both timed/all-day Personal rows have visible geometry in every Calendar case; document scrollWidth does not exceed the actual frame width. Notes editing hides folder management below lg and uses primary screen height. A synthetic invalid Support state in the first fixture was corrected to WAITING_FOR_SUPPORT; wrapping also handles arbitrary long subjects. [Measurements](personal-final-evidence/viewports.json). This is rendered-component static DOM + compiled project Tailwind CSS in real Chrome, no automated E2E application interactions, production API calls or claim of hydration/mobile input acceptance.

Security review: 56 source-audited Personal/auth POST forms, 0 implicit GET forms. Existing global sensitive-form tests preserved. Private create/voice/Quick Add drafts now use memory handoffs rather than title/text query parameters; auth sign-out clears them. Journal/Mood search remains opt-in, hidden/locked excludes it, gcTime zero; safe Markdown never executes HTML or javascript URLs. Support token is component memory only. Evidence requires explicit file selection and disclosure consent, public upload cap and type/size safeguards. No raw private payloads, proofs, endpoint keys or credentials are logged to new evidence.

Preservation: 51/51 historical evidence hashes match the retained manifest. [Preservation proof](personal-final-evidence/preserved-evidence.json), [combined changed files](personal-final-evidence/changed-files.json), [Git status](personal-final-evidence/git-status.txt). No reset/revert, source deletion, fixture recreation/permanent removal, Backend edit, E2E, commit/push/deployment.

Final follow-ups also caught and corrected the Time Block timed-write restriction, missing child-date translations and a DatePicker prop unsupported by the existing design system. The final implementation uses typed timed schedule writes and localized read-only dates for all-day-shaped blocks. No schema casts bypass these restrictions. Build/typecheck and the focused block regression passed afterward. The initial seven full-suite failures were outdated exact navigation expectations (six) and the old Habit title-in-URL expectation (one); the new expectations retain exact navigation order and assert private memory handoff. No assertion was removed to hide a behavioral failure. The completion-guard file is included in the final reconciled total.

The 60 targeted operation subset comprises 39 rendered-workflow/transport operations and 21 adapter-level operations. This is separate from the 333 statically evidenced UI/composite connections. Production audit reports zero vulnerabilities; final affected-source lint reports zero errors/warnings; git diff --check passes.
