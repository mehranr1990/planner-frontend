# Tasks interface for other lanes (lane A, frozen)

Everything goes through `repos.tasks` (TasksRepository) or `shared/task-rows.ts`. Nothing else writes the `tasks` table.

## Create / update (public repository, own transaction)
- `create({ title, date?, time?, durationMinutes?, priority?, scope?, area?, labels?, deadline?, goalId?, source?, ... })`
  - `title` trimmed, non-empty. `date` canonical `YYYY-MM-DD`, `time` `HH:mm` (00:00-23:59), `durationMinutes` > 0 and finite.
  - A `time` without a `date` is rejected ("invalid"). Clearing `date` (null) also clears `time`.
  - `goalId`: resolved inside the task transaction by `coupling.resolveGoal` (copies `goalTitle`). Unknown goal -> RepositoryError "not-found"; no goal part -> LocalUnavailableError("goals").
  - `order` is assigned by the repository (max + 1); other lanes never set it.
- `update(id, patch)` / `bulkUpdate(ids, patch)`: same rules; all-or-nothing; one `update` op per changed task with `baseRev`.
- `setDone(id, done)`: stamps/clears `completedAt` from `ctx.now()`, writes activity `completed`/`reopened`.

## Inside YOUR transaction (block follow, goal link, inbox conversion, focus link)
- `putTaskCreate(db, task, now, emit)`: new task rev 1 + `create` op. `task` must already carry `id` (ctx.newId()), `createdAt` (ctx.now()), `status: "open"`, nullable `priority/energy/durationMinutes/date/time`. Pass `order` only if the user controls it; the repo does not renumber.
- `putTaskUpdate(db, before, next, now, emit)`: rev+1, one `update` op. Throws `StaleTaskRow` when the row moved; catch it, replan (max 4, then RepositoryError "conflict"). `before` MUST be read inside the same transaction or re-checked (the helper re-reads).
- Include `db.table("tasks")` in your `writeAtomic` tables. Do NOT write `tombstones` for tasks.
- Date/time/duration contract when a block moves its task: set `date` (YYYY-MM-DD), `time` (HH:mm) and `durationMinutes` together; unscheduling sets `time: null` and keeps `date` (mock `blocks.unschedule`).

## Coupling the Tasks repo calls (composed in create.ts, order: blocks, goals)
- Transaction tables = tasks, tombstones + `coupling.tableNames`.
- `afterTaskWrite({ db, changes, now, emit, snapshot? })`, after rows/tombstones are written, inside the transaction. `changes`: `{before,after}` per task; create/restore = `before: null` (restore passes `snapshot`: put `snapshot.blocks` back for tasks in `changes`), delete = `after: null`. A throw rolls back everything incl. outbox.
- `resolveGoal(db, goalId)`: inside the transaction before task rows are written.
- `blocksOfTasks(db, ids)`: outside the transaction at plan time of `remove`; result = `TaskSnapshot.blocks`.
- Frozen requirement: an `afterTaskWrite` that has nothing to do must be cheap (it runs on every task write incl. reorder). Do not await non-Dexie promises. Do not write `tasks` from it (use the change list only).
- Heuristic: `resolveGoal` returning null with an EMPTY `coupling.tableNames` is treated as "no goals stored" (LocalUnavailableError); a goals part must list its table(s) in `tableNames`.

## Not provided locally (online-only, API surface)
Nothing for recurrence any more: see RECURRENCE_CONTRACT.md (occurrence tasks, hidden master). Still not local: server label entities (`labelDetails`; labels are plain strings), `updateScheduleAtRevision` (Task exposes no revision locally), task `links`/files/child tasks.

## Delete / restore inside YOUR transaction (P16 follow-up)
- `putTaskDelete(db, before, now, emit)`: row deleted, `tombstones` row `{entityType:"task", rev: row.rev, deletedAt}`, one `delete` op with baseRev. Throws `StaleTaskRow` when the row moved.
- `putTaskRestore(db, task, now, emit)`: rev continues from the tombstone read in the same transaction, tombstone cleared, one `create` op; throws `StaleTaskRow` when the id exists again.
- These are the ONE implementation used by `repos/tasks` remove / restore and the Project projection (`projects/tasks/projection.ts`). `TASK_RECOVERY_MS` (7 days) is the recovery window; attachments of a deleted task are kept until it ends (files/task-sweep.ts).
