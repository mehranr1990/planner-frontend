# Focus and time records (lane G, P15)

All tables live in the profile DB (migration v9). Another profile's DB is another IndexedDB: account B never reads A's rows.
Local Focus never calls the network. Unsent work stays in `focusPending` (queue) and as `timeEntry` create ops in `outbox` for P17-P19.

| table | key / indexes | row |
|---|---|---|
| `focusSession` | `key` ("active") | `{ key, session: FocusSession, updatedAt }` (timestamps only: `startedAt`, `runningSince`, `accumulatedMs`; elapsed = wall clock - runningSince + accumulatedMs) |
| `focusPending` | `opId`, `day`, `endAt` | `PendingFocusEntry`: `{ opId, day, endAt, ms, timezone, cycle, attempts, firstAttemptAt?, durable?, taskId? }`; `attempts>0` = failed (explicit Retry/Discard), `opId` = stable client operation id |
| `focusDay` | `day` | `{ day, cycle, extra, rev, updatedAt }` (`extra` = count-only sessions) |
| `timeEntry` | `id`, `&opId`, `endAt`, `taskId`, `*days` | `{ id, opId, day, days[], startAt, endAt (ISO), startMs, endMs, durationMs, timezone, cycle, taskId\|null, source:"focus", rev, updatedAt }` |
| `focusMeta` | `key` | `{ key, value, updatedAt }`: `import:<userId>` (scoped-key import marker), `legacy-adopted:<fingerprint>` |

Outbox: `entityType "timeEntry"`, `create` op with `opId = timeEntry.opId` (the future clientOperationId), payload = entry without bookkeeping; `update` op (baseRev) for a task link change. Pending cycles and the session are not synced entities.

Recording (`plan.recordFocusSessions`): idempotent by `opId`; spans under 1 s are not work (skipped), over 24 h are refused (`invalid`, nothing written); `taskId` is kept only if the task exists at that moment (read-only), a later task delete keeps the entry. `focusToday(day).sessionsCompleted` = entries whose `days` contain the day (a cross-midnight span counts on both days, like the API) + `extra`.
Extras: `listTimeEntries(db, {day?, taskId?})`, `linkTimeEntryToTask(db, ctx, entryId, taskId|null)`.

Legacy keys (`legacy.ts`, `adoption-registry.ts`): `scanFocusSources`, `adoptFocusBatch`, `discardFocusBatch`, `importScopedFocus`, `removeScopedFocusSource`. Ownerless batches (bare keys; scoped keys of an account without a profile) are claimed in the DEVICE registry (`meta` row `focus-adoption:<batchId>`, compare-and-set: claimed -> adopted | discarded) before the copy into one profile, so a batch is never copied twice; a crash is finished by the same profile's retry. The old `mp-focus-legacy-state` marker only seeds the registry (adopted without destination = `adopted-unknown`, needs typed confirmation). UI: `routes/screens/focus-legacy-panel.tsx` on the Focus screen.
