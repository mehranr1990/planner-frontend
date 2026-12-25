import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import type { TaskChange, TaskCouplingPart } from "../../shared/coupling";
import type { TaskRow } from "../../shared/task-rows";
import { type ProjectTaskExtras, doneStatusId, isDoneStatus, OWN_TABLES_FOR_COUPLING, registeredKit, reopenStatusId, writableScope, type Kit } from "./kit";
import { deleteTasks, isProjection, marksOf } from "./projection";
import { patched, type InternalPatch } from "./tasks-repo";
import { taskPayload, taskRows, taskTombstones } from "./rows";

/*
 * Personal -> Project: the part the Tasks repository calls inside ITS transaction after the `tasks` rows were written.
 * It never writes `tasks` (frozen rule); it only writes this lane's own tables. A change that needs nothing returns at
 * once (this runs on every task write). Decisions, all documented in INTERFACE.md:
 * - completing / reopening in Personal moves the ProjectTask to the workflow's done / previous status and BYPASSES the
 *   transition rules and WIP limits (the person explicitly says "done"; the project only mirrors it);
 * - title, priority and deadline (= due) follow; the link fields, scope, project name and recurrence cannot be edited in Personal;
 * - deleting the projection deletes the ProjectTask (tombstone reason "personal"); Undo (tasks.restore) revives it with the same id;
 * - the Project gate runs inside: an archived / held / deleted Project rolls the Personal write back (forbidden / not-found).
 */

function assertLinkIntact(before: TaskRow, after: TaskRow): void {
  const a = marksOf(before);
  const b = marksOf(after);
  const broken =
    a.projectId !== b.projectId ||
    a.projectTaskId !== b.projectTaskId ||
    after.scope !== "project" ||
    before.project !== after.project ||
    after.recurring === true ||
    after.recurrenceSeriesId !== undefined ||
    after.recurrenceOccurrenceId !== undefined;
  if (broken) throw new RepositoryError("invalid", "A project task keeps its project, scope and no repeat in Personal");
}

async function reconcileUpdate(kit: Kit, change: { before: TaskRow; after: TaskRow }, emit: Parameters<NonNullable<TaskCouplingPart["afterTaskWrite"]>>[0]["emit"]): Promise<void> {
  const { before, after } = change;
  assertLinkIntact(before, after);
  const projectId = marksOf(after).projectId!;
  const row = await taskRows(kit.db).get(after.id);
  if (!row) throw new RepositoryError("not-found", `Project task ${after.id} no longer exists`);
  const patch: InternalPatch = {};
  if (after.title.trim() !== row.title) patch.title = after.title;
  if (after.priority !== row.priority) patch.priority = after.priority;
  if ((after.deadline ?? null) !== row.due) patch.due = after.deadline ?? null;
  const wantDone = after.status === "done";
  // Cheap exit before the gate: nothing the project mirrors changed.
  const doneNow = row.completedAt !== undefined;
  const statusDiffers = wantDone !== doneNow;
  if (Object.keys(patch).length === 0 && !statusDiffers) return;
  const scope = await writableScope(kit.db, projectId);
  if (isDoneStatus(scope.workflow, row.statusId) !== wantDone) {
    if (wantDone) {
      const status = doneStatusId(scope.workflow);
      if (!status) throw new RepositoryError("invalid", "The project's workflow has no done status");
      patch.statusId = status;
    } else patch.statusId = reopenStatusId(scope.workflow, row.statusBeforeDone);
  }
  const next = patched(kit, scope, row, patch, {});
  if (!next) return;
  // The Personal completion instant is the one both sides show.
  if (wantDone && after.completedAt) next.completedAt = after.completedAt;
  await taskRows(kit.db).put(next);
  emit({ entityType: "projectTask", entityId: next.id, op: "update", baseRev: row.rev, payload: taskPayload(next) });
  if (kit.extras.logActivity && row.statusId !== next.statusId) {
    const status = scope.workflow.statuses.find((item) => item.id === next.statusId);
    await kit.extras.logActivity(kit.db, kit.ctx, projectId, wantDone ? { kind: "completed", task: next.title } : { kind: "moved", task: next.title, status: status?.name ?? next.statusId }, emit);
  }
}

async function reconcileDelete(kit: Kit, before: TaskRow, now: number, emit: Parameters<NonNullable<TaskCouplingPart["afterTaskWrite"]>>[0]["emit"]): Promise<void> {
  const row = await taskRows(kit.db).get(before.id);
  if (!row) return; // already gone (deleted from the project side in this same flow)
  await writableScope(kit.db, row.projectId);
  await deleteTasks(kit, [row], "personal", now, emit, { personalGone: true });
}

async function reconcileRestore(kit: Kit, after: TaskRow, now: number, emit: Parameters<NonNullable<TaskCouplingPart["afterTaskWrite"]>>[0]["emit"]): Promise<void> {
  if (await taskRows(kit.db).get(after.id)) return;
  const tombstone = await taskTombstones(kit.db).get(after.id);
  if (!tombstone) throw new RepositoryError("not-found", `Project task ${after.id} no longer exists`);
  await writableScope(kit.db, tombstone.projectId);
  const row = { ...structuredClone(tombstone.row), rev: tombstone.rev + 1, updatedAt: now };
  await taskRows(kit.db).put(row);
  await taskTombstones(kit.db).delete(tombstone.id);
  emit({ entityType: "projectTask", entityId: row.id, op: "create", payload: taskPayload(row) });
}

export function createProjectTaskCoupling(db: LocalDb, ctx: LocalRepoContext, extras?: ProjectTaskExtras): TaskCouplingPart {
  const kit = (): Kit => {
    const registered = registeredKit(db);
    return registered ? { ...registered, extras: extras ?? registered.extras } : { db, ctx, coupling: undefined, extras: extras ?? {} };
  };
  return {
    // The hooks (activity, milestones) run inside the Tasks repository transaction, so their tables join it too.
    tableNames: [...new Set([...OWN_TABLES_FOR_COUPLING(db), ...(extras?.tableNames ?? []).filter((name) => db.tables.some((table) => table.name === name))])],
    async afterTaskWrite({ changes, now, emit }) {
      const marked = changes.filter((change): change is TaskChange => isProjection(change.before) || isProjection(change.after));
      if (marked.length === 0) return;
      const k = kit();
      for (const change of marked) {
        if (change.before && change.after) await reconcileUpdate(k, { before: change.before, after: change.after }, emit);
        else if (change.before) await reconcileDelete(k, change.before, now, emit);
        else if (change.after) await reconcileRestore(k, change.after, now, emit);
      }
    },
  };
}
