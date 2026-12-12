# FL-C08 — preserve explicit Focus FINISH

2026-12-12, Asia/Tehran. This commit publishes only the completed Focus correction, its regressions and sanitized validation documentation. It descends from **adef35435f07efc801635e2cebd4a09207a527bd** and retains all previously published Personal changes. No deployment, Backend/Admin change, new feature or verification-tool publication is included.

## Problem and correction

The live browser's **Finish session** action stopped the displayed timer but sent `DISCARD` to the recovery API. The server correctly persisted `ABANDONED`. Browser pause, reload and resume succeeded; the terminal response and fresh history read established a Client command-selection defect rather than an unfinished request during navigation.

The recovery controller now recognizes an explicitly completed focus timer belonging to the same mirrored cycle and sends `FINISH`. The same decision works when the completed browser timer is restored before its terminal command persists. Existing command serialization, stable retry keys and server-recovery behavior remain intact.

Clearing a timer still discards it. Switching away from an unfinished phase retains its behavior. A server session that never started retains the `IDLE` safeguard. Finishing a partial timer does not invent a completed Pomodoro cycle, increment the cycle count or create a manual-entry claim; the server records its tracked work through the existing FINISH operation. Previously abandoned fixtures are not rewritten.

Only these application files change:

- `src/features/focus/focus-recovery.ts`
- `src/features/focus/focus-recovery.test.tsx`

The previously published native POST authentication correction, mobile Calendar correction, Notes/Planning/Support/Work routes and FL-C02/C04/C05/C07 corrections are preserved. No deployment script or build configuration changes.

## Existing validation reused

Three new regressions failed against the original source: explicit Finish while running, explicit Finish while paused, and restoration of a completed timer before terminal persistence. The original three recovery tests passed in that reproduction.

After correction, **17 tests passed, zero failed, across three Focus files**. Existing recovery, clear/discard, screen and timer checks remained. Compiler, targeted Focus lint and production build all passed. Their timestamps and hashes of the retained results are in [the sanitized evidence manifest](personal-focus-finish-publication-evidence.json).

The prior full checkpoint and latest whole-file follow-ups reconcile to **2,796 passed, zero failed, 33 skipped, 369 files**. This replaces overlapping file results and adds the three genuine Focus regressions to the previously reconciled 2,793 count. It is not a new complete suite run. The same two owner-deferred B02 test-name exclusions are retained; no additional exclusion or weakened assertion was introduced.

No completed test, audit, browser workflow or storage lifecycle was rerun for publication. Raw before/after results, live evidence, verification tooling and all historical records remain local and preserved. Only sanitized summaries and result hashes accompany the correction; no credentials, cookie/token values, signed download URLs, private payloads or raw browser snapshots are included.

## Deployment boundary

Publication does not establish deployed behavior. The most recent live verification still served historical build `n_7lnQtDq4NtTvKaM_ZuS`; the owner's reported Client `5dce458` predates the required Personal changes. The new publication commit, including its `adef354` ancestry, is the source revision required for a subsequent separately authorized Client release.

The validated local build ID was `aoN4G-VWOFxoP0Q3j3SSq`, produced from `adef354` plus this Focus patch. A new build may generate another ID; the ID is not a Git SHA. After an independently authorized release, verify actual image/source provenance and public artifact identity, then exercise browser pause/reload/resume/Finish and require fresh server `FINISHED` plus history/read-back. Native POST, the existing routes, mobile Month readability and the four prior corrections still need verification on the corrected served release.

Storage acceptance and owner-confirmed physical cleanup remain valid reused evidence; no new cleanup was initiated. Personal daily-use release acceptance remains blocked by the served-release mismatch and required deployed rechecks. Project and Admin were not started.
