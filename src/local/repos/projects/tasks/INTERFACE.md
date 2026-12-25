# P16 lane B (ProjectTask + Personal projection) interface

Owner files: `projects/tasks/**`, `projects/stores-tasks.ts` (registered by the coordinator in migration v11 as `PROJECT_TASK_STORES`).
Entry point `tasks/index.ts`: `PROJECT_SLOTS_TASKS` (as const tuple), `createProjectTaskSlots(db, ctx, coupling?, extras?)`,
`createProjectTaskCoupling(db, ctx): TaskCouplingPart`, `PROJECT_TASK_TX_TABLES(db)`, and the seams in `tasks/project-cleanup.ts`.

Slots: `projectTasks, taskDetails, comments, dependencies, schedule, imports` (ProjectRepositories).

## Composition (coordinator, `repos/create.ts`)
```ts
const projectTasksPart = createProjectTaskCoupling(db, ctx, extras);                    // Personal -> Project direction
const coupling = composeTaskCoupling(blocksPart, goalsPart, recurrencePart, projectTasksPart); // for repos/tasks
const slots = createProjectTaskSlots(db, ctx, composeTaskCoupling(blocksPart, goalsPart, recurrencePart), extras);
```
The coupling given to `createProjectTaskSlots` MUST NOT contain `projectTasksPart`: project-side writes call the OTHER parts themselves, so block
follow / goals work for projection tasks; the project part would only re-read what was just written. Without a coupling, block follow is skipped.
`extras` (all optional hooks, wired to lane A/C/D readers; absent = the feature is refused or reported empty with the stated reason):
`tableNames`, `phaseExists`, `milestoneExists`, `defaultPhaseId`, `logActivity` (lane C `logProjectActivityInTx`), `loggedHours`,
`customFields`, `files`, `downloadFile`, `moveMilestone` (schedule apply; without it a move that includes a milestone is refused).

## Tables (index strings in `stores-tasks.ts`)
| table | index | row |
|---|---|---|
| projectTasks | `id, projectId, [projectId+statusId], phaseId, milestoneId, updatedAt` | `ProjectTaskRow` below |
| projectTaskTombstones | `id, projectId, deletedAt` | `{id, projectId, deletedAt, updatedAt, rev, reason: "task"/"project"/"personal"/"import-undo", row: ProjectTaskRow, personal: Task/null, personalRev, blocks: TimeBlock[]}` |
| projectTaskDetails | `id (= task id), projectId` | `{id, projectId, subtasks:[{id,title,done}], showInCalendar, rev, updatedAt}` (created lazily; absent = no subtasks, showInCalendar true) |
| projectTaskComments | `id, projectId, taskId` | `{id, projectId, taskId, authorId:"me", at(ISO), body, versions:[{revision,body,at}], rev, updatedAt}` |
| projectTaskDeps | `id, projectId, successorId, predecessorId` | `{id, projectId, predecessorId, successorId, type:"FS"/"SS"/"FF"/"SF", lagDays, rev, updatedAt}`; ids may be tasks or milestones (Gantt). One table backs `dependencies` AND `schedule` links. Readers ignore links whose endpoint no longer exists (deleted tasks keep their links for Undo) |
| projectImportBatches | `id, projectId` | `{id, projectId, taskIds, createdAt(ms), undoUntil(ms)}` device-local (undo handle), NO outbox op |

### ProjectTaskRow (`tasks/rows.ts`) = what lanes A/C may read
`{ id, projectId, title, statusId, phaseId|null, milestoneId|null, assignees:[{person:{id:"me",...},state:"accepted"}], priority|null,
due|null (YYYY-MM-DD), start|null, estimateHours|null, order, createdAt(ISO), completedAt?(ISO), startedAt?(ISO), statusBeforeDone?,
rev, updatedAt(epoch ms), modifiedAt(ISO) }`. `rev` is the `ProjectTask.revision`. The local person is lane A's `LOCAL_PERSON` (id `LOCAL_USER_ID`, now `"me"`); assigneeIds/authorId use that id. "Done" = the status category
in the workflow (`readWorkflowInTx`), never a flag on the row. Derived on read (not stored): `blockedBy` (predecessors in `projectTaskDeps`),
`subtasks` ({done,total} from details), `commentCount`.

## Personal projection (one `tasks` row per ProjectTask, SAME id)
Row = Personal `Task` with `scope: "project"`, `project: <Project name>`, plus two link fields (extra properties of the stored row; they appear in
`task` outbox payloads and in `Task` objects returned by `repos/tasks`, the UI ignores them): `projectId`, `projectTaskId` (= its own id).
`date = due`, `deadline = due`, `durationMinutes = round(estimateHours*60)`, `priority`, `status`/`completedAt` follow the status category.
Never a recurrence master (no recurrence fields; the recurrence repo refuses non-personal scopes). ProjectTask has no recurrence online.
- Project -> Personal (in the project transaction via `putTaskCreate/putTaskUpdate`): title, project name, priority, deadline, done state always follow;
  `date` follows `due` only while it still equals the old due (the user did not reschedule it in Personal); `durationMinutes` follows the estimate only
  while it still equals the old estimate. The other coupling parts (block follow, goals) are called with the change.
- Personal -> Project (`createProjectTaskCoupling.afterTaskWrite`, inside the Tasks repository transaction): done/reopen (project status = the workflow's
  done status / the status before done), title, priority. Delete of the Personal row deletes the ProjectTask (tombstone, `projectTask` delete op);
  `tasks.restore(snapshot)` revives it with the same id (rev continues from the tombstone, `projectTask` create op). Nothing is written when both sides
  already agree (no duplicate ops, no ping-pong: the project side never goes through the Tasks repository coupling).
- Other lanes that complete/delete a `tasks` row WITHOUT going through `repos/tasks` do not sync the projection; use the repository.
- `renameProjectProjectionsInTx(db, ctx, projectId, name, emit)` (tasks/projection.ts): lane A calls it inside Project rename to update `Task.project`
  (one `task` update op per projection; table list needs `PROJECT_TASK_TX_TABLES(db)`).

## Outbox entity types (one op per entity per transaction, `baseRev` on update/delete)
- `projectTask` create|update|delete. payload = `{id, projectId, title, statusId, phaseId, milestoneId, assigneeIds:["me"], priority, due, start, estimateHours, order, createdAt, completedAt?, startedAt?, revision}`; delete payload `{id}`.
- `task` create|update|delete for the projection (same shape as every Personal task; delete also writes `tombstones`).
- `projectTaskDetail` create|update `{id, projectId, subtasks:[{id,title,done}], showInCalendar}`.
- `projectTaskComment` create `{id, projectId, taskId, authorId, at, rev}` (NO body: private text stays in the row).
- `projectTaskDependency` create|update|delete `{id, projectId, predecessorId, successorId, type, lagDays}`.
- Import commit = one transaction with, per task, `projectTask` create + `task` create (no batch op).

## Functions other lanes call
- `deleteProjectTasksInTx(db, ctx, projectId, emit)` / `restoreProjectTasksInTx(...)` (`tasks/project-cleanup.ts`): the caller's table list must include
  `PROJECT_TASK_TX_TABLES(db)` (my tables + tasks + tombstones + projects + projectWorkflows + the coupling tables registered by `createProjectTaskSlots`).
  Delete soft-deletes every task of the Project (project row + Personal row, tombstones, one `projectTask` and one `task` delete op each, blocks follow).
  Restore reverses ONLY tasks deleted with the Project (`reason: "project"`). `purgeProjectTasksInTx(db, projectId)` drops tombstones, details, comments,
  deps and batches after the recovery window (lane A / coordinator calls it on purge; no ops).
- `restoreRemovedProjectTasks(db, ctx, projectId, ids)` (`tasks/index.ts`): Undo for `projectTasks.remove` (tasks deleted individually, same ids).
- Task writes assert `assertProjectWritable` inside the transaction; held/archived/deleted Projects reject with `RepositoryError("forbidden"|"not-found")`.

## Refused / not provided (LocalUnavailableError)
Assigning anyone but yourself or clearing the assignee (`assigneeIds` other than `["me"]`), `taskDetails.downloadFile` unless `extras.downloadFile` is wired,
milestone moves in `schedule.apply` unless `extras.moveMilestone` is wired. Task-level `projectWork` methods (checklist, work logs, custom field values,
workflow binding, approvals) are lane C's slot, not this lane's.

## Added after review
- `createProjectTaskCoupling(db, ctx, extras?)`: pass the same `extras` as the slots (lane C `createProjectTaskExtras()`); its `tableNames` join the Tasks transaction (activity logging on Personal done).
- Seams: `remapProjectTaskStatusesInTx(db, ctx, projectId, mapping, emit)` (call after the new workflow row is written; bypasses transitions/WIP), `renameProjectProjectionsInTx`, `readProjectTasksDerived(db, projectId)` (tasks WITH blockedBy/subtasks/commentCount; lane C's task-source should use it since rows do not store these).
- `PROJECT_TASK_TX_TABLES` also includes `projectMilestones` (read for the schedule graph when no hook is wired).
- Coupling rules: Personal done/reopen bypasses workflow transitions and WIP; archived/held/deleted Projects reject Personal completion and deletion of projections; Personal `deadline` maps to project `due`; Personal `date`/`durationMinutes` are the user's planning and are not written back; scope/project/link/recurrence edits in Personal are refused.
- DEVIATION: `projection.ts` deletes/puts `tasks` rows and writes global `tombstones` directly (mirrors repos/tasks remove/restore); promote to `putTaskDelete`/`putTaskRestore` in shared/task-rows.ts.
- SYNC WARNING (P17/P18): projection `task` ops carry `projectTaskId`; do not replay them as Personal task creates/deletes. Key off `projectTaskId`.
- GAP: `createLocalTaskRecurrences.create` does not refuse non-personal tasks, so a projection can be made a recurrence master via the series API (test `it.fails`). Coordinator: refuse `scope !== "personal"` there.

- `deleteProjection` / `restoreProjection` are now the shared `putTaskDelete` / `putTaskRestore` (shared/task-rows.ts). `purgeProjectTasksInTx` keeps (slims) `projectTaskTombstones` instead of dropping them; `isPurgedTombstone` marks them and `restoreProjectTasksInTx` skips them.
