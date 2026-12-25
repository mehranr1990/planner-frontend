# Recurring tasks: local contract (P14/P15 round 3, Decision 1)

Same meaning as online (Backend `tasks/application/recurrence.service.ts`): a series = hidden MASTER task + definition;
every occurrence is an INDEPENDENT task with a STABLE id; completing an occurrence completes that task.

## Task fields (existing `Task` fields, nothing new on the domain type)
- Occurrence task: `recurrenceSeriesId = <seriesId>`, `recurrenceOccurrenceId = "<seriesId>@<YYYY-MM-DD>"` (the mapping row id),
  `date = localDate`, `deadline = localDate`, `time = null`, `durationMinutes = null`, `scope = "personal"`,
  `recurring = true` while the series is live and repeats after that day (else absent). Copied from the master like the Backend
  `copyMaster`: title, description, priority, energy, context, labels(+labelDetails), checklist as NEW undone items
  (ids `<taskId>:c<i>`). Not copied: notes, activity, duration, area, category, goal.
- Task id = `occurrenceTaskId(seriesId, localDate)` (recurrence-markers.ts): a name-based UUID (v5 layout) of the key, so every tab
  and device derives the same id; the `tasks` primary key is the second idempotency guard.
- Master task: `recurrenceSeriesId` set, NO `recurrenceOccurrenceId`, `recurring = true`. HIDDEN: `isHiddenRecurrenceMaster(task)`
  = has series id, no occurrence id, status open. The Tasks repository omits it from `list`, `counts`, `listUnscheduled`;
  `get(id)` still returns it. A DONE master (round-2 data) is not hidden. The master keeps its flags after a series cancel.

## Tables (migration v3, additive; the v3 file was extended, no new migration number)
- `taskRecurrenceOccurrences` (`id, seriesId, taskId, localDate, updatedAt`): PRIMARY KEY `${seriesId}@${localDate}` = the idempotency
  key. Row: `{ id, seriesId, localDate, localTime, timezone, taskId|null, scheduledAt|null, state PENDING|DONE|SKIPPED|CANCELED,
  reason DST_GAP|USER_SKIP|USER_CANCEL|SERIES_CANCELED|SERIES_EDIT|TASK_DELETED|null, exception, rev, updatedAt, createdAt }`.
  Rows are never deleted. `taskId` = the stable task id; null for a DST-gap day and for a legacy skipped/cancelled decision.
- `taskRecurrences` (series; unchanged name/indexes): row gains local-only `scannedThrough` (cache, no rev, no op) and
  `legacyConvertedAt`; `exceptions` (round 2) is KEPT, never written again, never deleted.
- Existing dev databases get the new store because Dexie 4 extends a same-version schema (tested: "Dexie SchemaDiff").

## Outbox (entityType / op / payload; one op per entity per transaction; `baseRev` on updates)
- `taskRecurrence` create|update: `{ id, taskId (master), rule (RecurrenceDefinition), createdAt, retiredAt, retiredReason }`.
  Changes only on create, entire-series edit (rev+1), cancel, master delete/restore.
- `taskRecurrenceOccurrence` create|update: row minus `rev`/`updatedAt`. create on materialisation/conversion; update on
  done/reopen/edit(exception)/skip/cancel/series edit/task delete+undo.
- `task` create (materialised occurrence), update (done, flag sync, master flags), delete (+tombstone) for skip, cancel,
  series edit/cancel of an un-actioned occurrence, user delete.
- Known pair, existing since round 2: when Repeat is switched on in the same write that creates the master, the stream holds
  `task:create` then `task:update` (master flags) for the same task id.

## Behaviour P16/P17 must honour
- Occurrence state follows the task: done -> DONE, reopen -> PENDING, user delete of an open one -> CANCELED/TASK_DELETED (undo
  revives), content/schedule edit of a pending one -> `exception = true` (entire-series edits skip exceptions).
- Local `TaskStatus` has no "canceled". A skipped / cancelled / series-removed occurrence task is DELETED locally (task delete
  op + tombstone); the mapping update op (`state`, `reason`) is the authoritative decision: map it to the Backend
  occurrence skip/cancel endpoints instead of a plain task delete. Completed or edited occurrence tasks are never removed by a series
  edit/cancel (deviation: online cancel also cancels edited pending ones).
- Materialisation (Backend `catchUp`, client-driven like api-tasks-repository.ts): through today + 7 days (`OCCURRENCE_HORIZON_DAYS`),
  first scan looks back at most 30 days; DST-gap days = mapping row only; idempotent inside the writing transaction; runs on series
  create / entire-series edit / Repeat-on / once per profile open and on planner-day change (`TaskRecurrenceMaterialiser`).
- Entire-series edit: pending un-edited occurrences that no longer match -> CANCELED/SERIES_EDIT (task removed), gap -> SKIPPED/DST_GAP,
  others re-timed; `recurring` flag of kept open occurrence tasks follows (done ones keep a stale flag, no mass rewrite).
- Repeat OFF on an occurrence ends the series on THAT occurrence's day (online stopRepeating); Repeat ON on an occurrence is refused
  (`unsupported`, online "Already part of a series"). Series cancel never un-hides or restarts the master.
- Other lanes reading the `tasks` table directly must skip `isHiddenRecurrenceMaster(task)`. Do NOT use `recurring === true` to detect
  a master (occurrence tasks carry it too).
- Legacy (round 2) conversion: each `exceptions[date]` -> mapping row with the same state/reason (+ a completed task for DONE);
  per date idempotent (existing mapping row = untouched), verified in the same transaction, then `legacyConvertedAt`.
