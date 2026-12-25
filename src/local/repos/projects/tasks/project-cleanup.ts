import type { LocalDb } from "../../../db";
import type { EmitOp } from "../../../db/atomic";
import type { LocalRepoContext } from "../../shared/context";
import { readWorkflowInTx } from "../core/workflow-read";
import { registeredKit, type Kit } from "./kit";
import { deleteTasks, followOtherParts, followProjection, restoreTasks, type ProjectionWrites } from "./projection";
import { patched } from "./tasks-repo";
import { taskPayload, batchRows, commentRows, depRows, detailRows, taskRows, taskTombstones } from "./rows";

// P16 lane B: the seams lane A calls from Project delete / restore (signatures fixed by the coordinator).
// Both run INSIDE the caller's writeAtomic transaction; the caller's table list includes `PROJECT_TASK_TX_TABLES(db)`.
export { PROJECT_TASK_TX_TABLES } from "./kit";

const kitFor = (db: LocalDb, ctx: LocalRepoContext): Kit => registeredKit(db) ?? { db, ctx, coupling: undefined, extras: {} };

/** Soft-deletes every ProjectTask of the Project and its Personal projections (one delete op per task and per projection, tombstones, 7-day recoverable). */
export async function deleteProjectTasksInTx(db: LocalDb, ctx: LocalRepoContext, projectId: string, emit: EmitOp): Promise<number> {
  const rows = await taskRows(db).where("projectId").equals(projectId).toArray();
  await deleteTasks(kitFor(db, ctx), rows, "project", ctx.clock(), emit);
  return rows.length;
}

/** Reverses deleteProjectTasksInTx for tasks deleted with the Project (not tasks deleted individually earlier). */
export async function restoreProjectTasksInTx(db: LocalDb, ctx: LocalRepoContext, projectId: string, emit: EmitOp): Promise<number> {
  const tombstones = (await taskTombstones(db).where("projectId").equals(projectId).toArray()).filter((item) => item.reason === "project");
  if (tombstones.length === 0) return 0;
  const project = (await db.table("projects").get(projectId)) as { name?: unknown } | undefined;
  const workflow = await readWorkflowInTx(db, projectId);
  const restored = await restoreTasks(kitFor(db, ctx), tombstones, typeof project?.name === "string" ? project.name : "", workflow, ctx.clock(), emit);
  return restored.length;
}

/** After the recovery window: drops everything this lane keeps for the Project (no ops: the deletes were already sent). */
export async function purgeProjectTasksInTx(db: LocalDb, projectId: string): Promise<void> {
  for (const table of [taskTombstones(db), detailRows(db), commentRows(db), depRows(db), batchRows(db), taskRows(db)]) {
    await table.where("projectId").equals(projectId).delete();
  }
}

/**
 * Workflow publish: tasks whose status was removed move to the mapped status (`mapping`: removed id -> kept id). Runs inside lane A's
 * publish transaction AFTER the new workflow row is written (it is read here). One `projectTask` update op per moved task (baseRev),
 * the projection follows (done state) and the other coupling parts are called. Transition rules and WIP are not applied: it is a migration.
 */
export async function remapProjectTaskStatusesInTx(db: LocalDb, ctx: LocalRepoContext, projectId: string, mapping: Readonly<Record<string, string>>, emit: EmitOp): Promise<number> {
  const kit = kitFor(db, ctx);
  const workflow = await readWorkflowInTx(db, projectId);
  const project = (await db.table("projects").get(projectId)) as { name?: unknown } | undefined;
  const scope = { gate: project as never, name: typeof project?.name === "string" ? project.name : "", workflow };
  const writes: ProjectionWrites = { changes: [] };
  let moved = 0;
  for (const before of await taskRows(db).where("projectId").equals(projectId).toArray()) {
    const target = mapping[before.statusId];
    if (target === undefined || target === before.statusId) continue;
    const after = patched(kit, scope, before, { statusId: target }, {});
    if (!after) continue;
    await taskRows(db).put(after);
    emit({ entityType: "projectTask", entityId: after.id, op: "update", baseRev: before.rev, payload: taskPayload(after) });
    await followProjection(kit, before, after, scope.name, workflow, ctx.clock(), emit, writes);
    moved += 1;
  }
  await followOtherParts(kit, writes, ctx.clock(), emit);
  return moved;
}
