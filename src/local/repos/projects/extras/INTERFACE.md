# P16 lane C (extras) interface

Owner files: `projects/extras/**`, `projects/stores-extras.ts`. Registered by the coordinator in migration v12 (`PROJECT_EXTRA_STORES`).
Entry point: `extras/index.ts` exports `PROJECT_SLOTS_EXTRAS` (as const tuple) and `createProjectExtraSlots(db, ctx)`.

Slots: `milestones, risks, activity, reports, workload, capacity, assignments, calendar` (ProjectRepositories) and `projectWork, projectGoals` (PersonalServiceRepositories).

## Tables (index strings in `stores-extras.ts`)
| table | index | row (extras/rows.ts) |
|---|---|---|
| projectPhases | `id, projectId, [projectId+position], updatedAt` | `{id, projectId, name, start, end, position, rev, updatedAt}` |
| projectMilestones | `id, projectId, phaseId, updatedAt` | `{id, projectId, title, due, phaseId, done, rev, updatedAt}` |
| projectRisks | `id, projectId, [projectId+kind], updatedAt` | register item incl. `seq (code = R-/I- + seq), kind, status, ownerId, raisedById, raisedAt, checklist, closeReason ...` |
| projectRiskHistory | `id, projectId, riskId, at` | append-only audit `{id, projectId, riskId, at, actorId, field, from?, to?, rev, updatedAt}` |
| projectRiskComments | `id, projectId, riskId` | `{id, projectId, riskId, at, authorId, body, rev, updatedAt}` |
| projectGoals | `id, projectId, milestoneId, updatedAt` | `{id, projectId, title, horizon, description, status, progress, milestoneId, rev, updatedAt}` |
| projectActivity | `id, projectId, [projectId+at], at` | `{id, projectId, at(ISO), actorId, kind, ...payload, rev:1, updatedAt}` (append-only) |
| projectCapacity | `id, projectId, updatedAt` | id = `${projectId}:${personId}`; `{personId, template, rev, updatedAt}` |
| projectAllocations | `id, projectId, taskId, date` | `{id, projectId, taskId, personId, date, plannedMinutes, rev, updatedAt}` |
| projectMemberAssignments | `id, projectId, updatedAt` | `{id, projectId, personId, target:{kind,id,name}, revokedAt, rev, updatedAt}` |

Deletes write `tombstones` `{id, entityType, deletedAt, updatedAt, rev}`.

## Outbox entity types
`projectPhase, projectMilestone, projectRisk, projectRiskHistory, projectRiskComment, projectGoal, projectActivity, projectCapacity,
projectAllocation, projectMemberAssignment`.
Payload = row minus `rev/updatedAt`, MINUS free text of private classes (comment/document bodies, risk mitigation/trigger/closeNote,
goal description, activity notes): those stay in the row only. Updates/deletes carry `baseRev` read in the same transaction.
Activity rows emit a `create` op only when the caller passes `emit` (so a lane may keep them local); this lane always passes it.

## Functions other lanes call
- `seedPhasesInTx(db, ctx, projectId, phases, emit)` (`extras/phase-seed.ts`): inside create transaction; table list needs `projectPhases`.
- `logProjectActivityInTx(db, ctx, projectId, entry, emit?)` (`extras/activity-log.ts`): inside a transaction whose table list includes `projectActivity`.
  `entry` = `{kind:"status",health,note} | {kind:"moved",task,status} | {kind:"completed",task} | {kind:"manual-status",from,to} | {kind:"milestone",title,due}`.
  Actor is always LOCAL_USER_ID. Nobody records an event => no row.
- `computeProjectKpis(db, ctx, projectId)` (`extras/kpis.ts`): PJ-01 KPIs from real milestones/risks/tasks (for `projects.summary`).
- `createProjectTaskExtras()` (`extras/task-hooks.ts`): the lane B `ProjectTaskExtras` hooks (`tableNames, phaseExists, milestoneExists, defaultPhaseId, logActivity, milestones, moveMilestone`); the coordinator spreads it into the extras it passes to `createProjectTaskSlots`.
- Project delete is a soft delete (7-day recovery): extras rows stay and every reader returns not-found while the Project has `deletedAt`. No delete/restore seam is needed; a purge after the window is lane A / coordinator (extras tables are keyed by `projectId`).
- Table names needed in a transaction that calls the seeds: `PROJECT_EXTRAS_SEED_TABLES(db)` (= `[projectPhases]`), `PROJECT_ACTIVITY_TABLES(db)` (= `[projectActivity]`).

## Reads of other lanes (read-only)
- `projectTasks` through `extras/task-source.ts` (single adapter; the only file that knows lane B's row shape).
- workflow through lane A's `readWorkflowInTx` (seam `core/workflow-read.ts`).
- `projects` row via `projects/shared.ts` gate + optional `startDate`.

## Refused (LocalUnavailableError)
`assignments.accept/decline/revertAccept/remind` (every local task is self-assigned and accepted by lane B; no pending offers), task-level `projectWork` methods that belong to
Tasks (workflow binding/approvals/history, custom fields, checklist, work logs, comment edit/history, task activity, linkGoal), report snapshots, documents, scopeHistory
(not recorded), `assignMember` with a SECTION target, `calendar.myBusy` (needs plan-lane recurrence expansion).
`projectWork.health` returns counts of real tasks with `state: "UNKNOWN"`, `advisory: true`, `reasons: []` (OD-11: no invented score).
Reports: `reports.summary` returns `AnalyticsSummary & { completeness }` (see `stats.ts` `AnalyticsCompleteness`).

## Identity
All rows use `SELF_ID = LOCAL_PERSON.id` (lane A `core/rows.ts`); lane B assigns tasks to the same person. Domain errors (RepositoryError, LocalUnavailableError) pass unchanged through `projectWrite`.
