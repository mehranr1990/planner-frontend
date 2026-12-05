# Personal Backend handoff

2026-12-03, Asia/Tehran. Client work only; no Backend source, service, infrastructure or database was changed. Reference Backend revision: `7f8582224af97d713ae6c09183917f38ce1db48d`. These findings reuse recorded evidence; this gap-completion batch did not repeat the live mutation suite. A historical 500 does not prove a current infrastructure failure. The deployed SHA is not independently attested.

## B01 — five Insights pattern variants

Endpoint: `GET /api/v1/insights/patterns?id={variant}&from={date}&to={date}&timezone=Asia%2FTehran` through `createApiInsightsRepository(client).pattern(variant, '2026-12-01', '4w')`. The adapter uses `from=2026-11-04`, `to=2026-12-01` for this example. The timezone comes from the signed-in account. Use the same retained QA identity/data; no fixture creation required.

Expected: 200 with the approved `ready`, `collecting` or `unavailable` discriminated response for each variant, including sparse data. Actual: each of the five variants independently returned 500. The initial workflow stopped at focus; the remaining four were checked independently without retrying focus. A successful neighboring summary/branch is not acceptance of these failures.

| Variant | HTTP | Request ID | Recorded UTC / evidence |
| --- | --- | --- | --- |
| focus | 500 | a4565f5f-5583-463c-ad97-5c9a5e0e4491 | 2026-12-01 08:29:32; `personal-live-evidence/session.json`, Insights step; `tooling/personal-live/authenticated-workflows.ts` |
| time | 500 | 28e486a0-dd5b-4180-b2bd-4413adf61cb4 | 2026-12-01 08:36:01; `personal-live-evidence/recheck.json` |
| signals | 500 | 734f3e52-0e64-4ed8-91c9-a08fb823eff2 | 2026-12-01 08:36:03; same |
| estimates | 500 | 67838b52-f6bc-483e-9c8f-5cd3e08be53b | 2026-12-01 08:36:05; same |
| habits | 500 | 857f229e-c4b7-4ba3-9b5c-5e1a86f46065 | 2026-12-01 08:36:08; same |

Action: correlate these IDs in Backend application diagnostics, identify the actual failing code path and return the documented sparse-data shape. No root cause is inferred from HTTP alone. After repair, recheck only these five read variants, with a second identity confirming Personal isolation. Keep null energy as null; the local Client correction already avoids invented medium-energy values and chart zeroes.

## B02 — asynchronous full account export fails

Endpoints: `POST /api/v1/me/export`, `GET /api/v1/me/exports/{id}`, then only if READY and a genuine fresh proof exists: `GET .../{id}/download` (and archive/attachment endpoints when their UI is approved).

Expected: accepted owned job advances QUEUED/RUNNING → READY and exposes the documented proof/artifact lifecycle; an authorized download returns the actual account JSON/archive without another user's data. Actual after owner-reported infrastructure repair: POST returned **201**, ID `413a1f6b-1ba6-4c78-982d-c5ccfa45530b`, at 2026-12-03 08:16:02 UTC. Job `a612f39c-f21d-4f0a-b30e-68e40afadcd2` became **FAILED**. Status reads returned 200, including `393c0670-f111-41f9-8cdc-16d7cb0fcdbd`, `49dac9f0-c614-4a83-9471-10adba2f5ab3`, and latest `ff61aa85-97b4-40c1-9bcd-5a8d030a44a3` at 08:24:53 UTC. A successful status read proves the status endpoint, not export completion.

Evidence: [post-repair requests](personal-live-evidence/post-repair.json), [export status](personal-live-evidence/export-status.json), [last readiness requests](personal-live-evidence/export-ready.json), [authoritative FAILED workflow](personal-live-evidence/workflows-export-ready.json). No full private artifact was downloaded, printed or saved. The earlier creation 500 (`15519b3b-17a3-4986-be0f-3440e108eecc`) is historical and separate from the current async failure.

Action: inspect this owned job's failure classification and correlated worker/application diagnostics through approved operator access. Confirm worker processing, snapshot/retention eligibility and a sanitized failure reason. Do not regenerate the job/fixtures blindly or alter retention. After repair, verify this retained job if recoverable; otherwise explicitly arrange one replacement test job. Consume a READY payload in memory only under the existing QA authorization, record validation booleans/counts only and never record the proof/content. There is no Client-only correction that can make a FAILED job READY.

## B03 — persistent Inbox contract limits

Endpoints: `POST /api/v1/capture/{id}/triage`, GET/PATCH `/api/v1/capture/{id}`, Journal/Brain Dump destination APIs. Source evidence: approved `packages/api-contracts/src/writing.ts` CaptureTriage union and Client `api-inbox-repository.ts`. No new live request IDs: **source-confirmed limitation, unsupported mutation not sent**.

Approved triage supports CREATE_TASK, CREATE_NOTE, CREATE_JOURNAL, RECORD_HABIT and ARCHIVE. It creates the destination atomically, requires source revision/idempotency and leaves TRIAGED immutable. The Client now uses CREATE_TASK/CREATE_NOTE directly; it does not first create another target. Regression tests prove persisted target identity across a new adapter, stale-source refusal, no blind conflict replay and no false Undo. Task duration metadata is a subsequent write; its failure explicitly says the task exists and needs review.

Remaining expected product behavior versus actual contract:

| Product behavior | Actual limitation | Required decision |
| --- | --- | --- |
| Append capture to today's existing Journal | CREATE_JOURNAL creates a journal record; it cannot atomically append to an existing owned day entry | Define an atomic append/link-existing target action with source/target revisions and stable receipt, or explicitly approve a limited non-atomic flow with partial-state recovery |
| Existing destination/Brain Dump linkage survives reload | No attach-existing Task/Journal/Brain Dump target action | Define durable target identity and permitted target kinds; do not create a duplicate destination |
| Event/Reminder triage | No Event or Reminder action in the union | Either additive supported actions with ordinary authorization/idempotency or product-approved disabled controls; Client refuses these destinations before archiving |
| Undo conversion | TRIAGED cannot be untriaged/restored | Define safe reversal/compensation semantics or approve immutable conversion messaging; never delete a target and then fail restoring the source |
| Capture Snooze, drop distinction and origin survive reload | No Snooze state/time, persistent dropped marker or original source field | Decide explicit persisted state/origin fields versus intentional local-only behavior; do not equate archived with processed/dropped |

Acceptance for any additive contract: source/target changes atomic where promised, one target per logical command, stale revisions conflict, cross-account targets do not disclose existence, and replay cannot duplicate content. The existing contract is not changed by this handoff.

## B04 — Task energy/context persistence

Endpoints: POST `/api/v1/tasks`, GET/PATCH `/api/v1/tasks/{id}`. Expected from existing controls: a selected Personal energy/context value survives a fresh adapter/session. Actual approved Task create/patch/DTO has no energy/context field. `assertSupported` in `api-tasks-repository.ts` refuses non-null unsupported energy/area values before writing and returns null for energy on read. Labels/categories are separately defined and are not an approved surrogate.

Request IDs: **none — schema/source-confirmed, unsupported request not sent**. Reproduce locally by attempting a Task patch with energy; the adapter rejects `unsupported`, without HTTP. Action: decide an additive Personal energy/context schema (allowed values, clearing, revision, filtering and history) or approve hiding those controls in live mode. Do not invent a field, cache it as persisted, or add Shared scope. Acceptance requires fresh readback and cross-account denial using existing QA Tasks.

## B05 — Goal free-text targets

Endpoint POST/PATCH `/api/v1/goals[/{id}]`. Existing UX can supply free-text target, but the approved contract persists metrics/goal fields without that free-text meaning. The adapter rejects nonblank unsupported target before writing. No live request ID; source evidence `api-goals-repository.ts` target checks. Decide explicit free-text target persistence or a product-approved metrics-only control. Do not silently drop input or reinterpret it as a numeric metric.

## B06 — Habit immutable type/unit and rest-day semantics

Endpoints PATCH `/api/v1/habits/{id}`, schedule and entry actions. Approved updates cannot change the established habit type/unit; one-off rest days have no persistent action. Existing adapter refuses these requests (`api-habits-repository.ts`), not a runtime 500. New metadata fields (icon/reminder/category/unitLabel/timeOfDay/preferredTime) are distinct from changing type/unit. No live request ID. Product may intentionally retain immutability; otherwise define migration/history semantics before adding a compatible contract. Do not claim a Backend bug for an intentional constraint.

## B07 — privacy-safe search routing

Endpoint GET `/api/v1/search/personal`. Results identify kind/id/title/snippet/createdAt, but Journal hits do not provide the entry's authoritative local date. Existing Journal route is by local date, which need not equal createdAt in the account timezone. No failing runtime request ID; schema-confirmed routing limitation. The local search explicitly excludes Journal and Mood, and respects hidden Goals. Decide an additive `localDate`/approved destination identifier before enabling Journal search links, plus the product's privacy-lock behavior. Notes reader is a Client UX dependency (U01), not a Backend runtime defect.

## Historical infrastructure findings

The earlier restore/PrivacyGate admission denial, profile PATCH 500, notification preference read 500 and life-area 500 are retained in the original evidence. Subsequent owner repair allowed both designated accounts to authenticate and later representative browser workflows/readback to succeed. They are **not current frontend defects**. Mixed historical classification is retained conservatively; no new live run was performed here. B01 and B02 remain unresolved dependencies based on their last recorded evidence, not a claim that today's deployment was just probed.

Retain support tickets, moderation reports, evidence IDs and QA attachments from [the fixture registry](personal-qa-fixtures.md). The separate Admin verification still needs them. Do not collect credential-bearing proxy/access logs, send credentials in this handoff, bypass admission gates, modify server state or repair infrastructure on the authority of this document.
