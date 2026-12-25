# P16 lane A (Projects core) interface

Owner files: `projects/core/**`, `projects/stores-core.ts` (registered by the coordinator in migration v11 as `PROJECT_CORE_STORES`).
Entry point `core/index.ts`: `PROJECT_SLOTS_CORE` (as const tuple), `createProjectCoreSlots(db, ctx)`, `createProjectCoreServices(db, ctx)`
(non-slot operations bound to a db), and the functions listed below.

Slots: `projects, projectCreate, settings, workflows, workflowDrafts, fields, members`.

## Tables (index strings in `stores-core.ts`)
| table | index | row (`core/rows.ts`) |
|---|---|---|
| projects | `id, status, updatedAt, key, openedAt` | `ProjectRow` = `ProjectGateRow` (`id, rev, updatedAt, status:"active"/"archived", held?, deletedAt?`) + `{name, key, initials, tint, description, template, startDate, endDate, health, statusNote:{text,at}/null, manualStatus, capacityHours, createdAt, lifecycleAt?, openedAt?, remote?}` |
| projectWorkflows | `projectId, updatedAt` | `{projectId, rev, updatedAt, workflow: ProjectWorkflow}` (the published version; one row per Project) |
| projectWorkflowDrafts | `projectId, updatedAt` | `{projectId, rev, updatedAt, draft: WorkflowDraft}` (zero or one per Project) |
| projectFields | `id, projectId, [projectId+position]` | `{id, projectId, position, rev, updatedAt, field: CustomField minus valueCount}` |
| projectHolds | `projectId, since` | `{projectId, since, reason:"became-collaborative", opIds[]}` |

Soft delete: `projects.deletedAt` (epoch ms) + a `tombstones` row `{id: projectId, entityType:"project", deletedAt, updatedAt, rev}`; the row, its key and
every other lane's rows stay for the 7-day recovery window and are unreachable meanwhile (`readProjectGate` / `assertProjectWritable` hide it).
Other tombstones written: `projectField` (id = field id), `projectWorkflowDraft` (id = `workflow-draft:<projectId>`).

## Outbox entity types (one op per changed entity, `baseRev` on update/delete)
- `project` create | update | delete. Payload (server-shaped create body + lifecycle): `{id, key, title, description, startDate, endDate, template, tint, initials, lifecycle:"active"/"archived", manualStatus, health, statusNote:{text,at}/null, capacityHours}`; delete `{id}`.
  Project create does NOT emit a separate workflow op: the seed workflow is implied by `template` (the server builds it from the template). Restore after a delete = one `project` **update** op (rev continues from the delete).
- `projectWorkflow` update `{projectId, ...ProjectWorkflow}` (publish, WIP limits / transition roles).
- `projectWorkflowDraft` create | update | delete `{projectId, ...WorkflowDraft}` / `{projectId}`.
- `projectField` create | update | delete `{id, projectId, position, ...CustomField minus valueCount}` / `{id, projectId}`.
- Setting status / manual status / hold flip: status writes emit the `project` update op only (+ a LOCAL lane-C activity row without an op). A hold flip emits NO op.

## Functions other lanes / the coordinator call
- `readWorkflowInTx(db, projectId)` (`core/workflow-read.ts`, REAL): the published workflow, inside the caller's transaction (list `projectWorkflows`). Throws `RepositoryError("not-found")` when absent.
- `localCapabilities`, `LOCAL_PERSON` (id = shared `LOCAL_USER_ID`; see requests), `projectPayload(row)`, `ProjectRow`.
- `locallyKnownIndividual(row)` -> `{individual, reasons[], basis:"local-only"|"last-known-remote", authoritative:false, observedAt}`; `evaluateMembershipFacts(facts)` is the D-11 predicate over `ProjectMembershipFacts` (one active member = primary owner, no pending invitation, no guest grant, no Team reference, `keyOwnerTeamId` null, association INDEPENDENT, custody ACTIVE). A row without `remote` facts is individual by construction (local-only). Offline this is NEVER authoritative about membership changes the device has not seen.
- Held flip (P18): `markCollaborative(db, ctx, projectId)` and `observeRemoteMembership(db, ctx, projectId, facts)` (stores the last-seen facts on the row, no rev bump, and holds in the same transaction when the predicate is false); `holdInTx(db, ctx, projectId)` for a caller that already runs a transaction listing `holdTables(db)`.
  One transaction: `projects.held = {since, reason}` (no rev bump, no op), a `projectHolds` row, and every unapplied outbox op of that Project (`projectIdOfOp`: entityType project/projectWorkflow/projectWorkflowDraft by entityId, any other by `payload.projectId`; ops with an id-only payload, e.g. deletes, match by entityId against the ids of every row carrying this projectId in any table indexed on `projectId` plus the Personal `tasks` projections, e.g. `projectTaskTombstones`; extensible with `registerProjectOpResolver`; `holdTables(db)` lists those tables) gets the extra field `heldProjectId` (status unchanged; `OutboxStatus` is frozen).
  **P18 drain rule:** skip an outbox record when `record.heldProjectId` is set or `isOutboxOpHeld(db, record)` / `heldProjectIds(db).has(projectIdOfOp(record))`. A held Project refuses every write (`assertProjectWritable` -> `RepositoryError("forbidden")`), stays readable, and can be exported. Releasing a hold (discard / keep as local copy) is P18's call.
- `exportHeldProject(db, ctx, projectId)` -> `{schema:"planexa-project-export/1", exportedAt, project, hold, tables:{<table>: rows[]}, unsentOps[]}`: plain JSON, every local table whose rows carry this `projectId` (tables not registered are absent, Blobs become `{$blob,size,type}` descriptors).
- Lifecycle: `archiveProject`, `restoreProject` (archived -> active, or a deleted Project inside 7 days), `deleteProject(db, ctx, id, confirmName?)`, `listRecoverableProjects(db, ctx)`. Delete runs lane B's `deleteProjectTasksInTx` and restore `restoreProjectTasksInTx` INSIDE the same transaction as the Project row, with the table list `PROJECT_TASK_TX_TABLES(db)` (imported from `tasks/kit.ts`). Ordering contract for lane B (their seams go through `assertProjectWritable`): delete calls the seam BEFORE the row gets `deletedAt`, restore puts the row live (no `deletedAt`, no tombstone) BEFORE calling the seam; an ARCHIVED Project is shown as `active` to the seam inside that transaction only (the stored result keeps `archived`), so the seams never need to special-case archived or deleted rows. After 7 days `restore` rejects `RepositoryError("conflict","recovery-expired")`.
- `createProjectCoreServices(db, ctx)` binds all of the above plus `setWorkflowLimits(projectId, {wipLimits?, transitionRoles?})` (the only way to set WIP limits: the draft input has no field for them).

Create: `limits = {templates:[blank,kanban,scrum], teamOwner:false, discard:true}`; a Team owner or another template refuses (`LocalUnavailableError`): a Team-owned Project is never individual and other templates could not sync. A deleted Project's key stays reserved for the 7-day window, then is free again.

## Reads of other lanes (read-only, tolerant of absent tables)
`projectTasks` (`projectId, statusId, due, assignees`), `projectMilestones` (`projectId, title, due, done`), `projectRisks` (`projectId, kind, status, severity`) for directory counts; `projects.summary` calls lane C `computeProjectKpis`.
Calls into other lanes: `seedPhasesInTx` (create), `logProjectActivityInTx` (status, manual status), `deleteProjectTasksInTx` / `restoreProjectTasksInTx`, optional `renameProjectProjectionsInTx` (tasks/projection.ts; looked up by name, called on rename when exported) and optional `remapProjectTaskStatusesInTx(db, ctx, projectId, mapping, emit): Promise<number>` (tasks/project-cleanup.ts; see requests).

## Refused (LocalUnavailableError)
`settings.access / setAccess / saveTemplate / transfer / requestTransfer / cancelTransfer / confirmTransfer` (no second person, no saved templates), `settings.rolePolicy / setRolePolicy` are absent (optional, live only),
`members.setRole / removalPreview / remove / leave`, `members.setCapacity` for anyone but the local person, workflow `approvals` (need a second approver), publishing a workflow that removes a status that still has tasks (needs the lane B remap seam).

## Purge after the recovery window (core/purge.ts)
`purgeExpiredProjects(db, ctx, {batchSize?, maxBatches?})` (also on `createProjectCoreServices`): for Projects deleted more than `PROJECT_RECOVERY_MS` ago removes, in bounded resumable batches (one transaction each), every row keyed/indexed by `projectId` in any table, library files + bytes + folders, task attachments (files/task-sweep rules) and leftover projection rows; the `projects` row goes LAST with the record. KEPT: all `tombstones`, all outbox rows (never edited/deleted; P18 must coalesce pending ops of purged entities against the tombstones), `projectTaskTombstones` (slimmed, `row.purged`). File/link/folder deletes emit their normal delete ops. Record per Project in `meta` key `projectPurge:<projectId>` (`ProjectPurgeRecord`, read with `listProjectPurgeRecords`; device-local, never in a backup). Wired in `routes/screens/device-section.tsx` on open + hourly.
