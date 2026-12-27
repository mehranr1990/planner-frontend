import type { Table } from "dexie";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { ProjectNotWritableError } from "../shared";
import { PROJECT_TASK_TX_TABLES } from "../tasks/kit";
import { deleteProjectTasksInTx, restoreProjectTasksInTx } from "../tasks/project-cleanup";
import { PROJECT_RECOVERY_MS, projectPayload, projectsTable, tombstonesTable, type ProjectRow } from "./rows";
import { changeProject, writeDomain } from "./write";

/*
 * Archive, restore and delete. Delete is a soft delete (deletedAt + a `tombstones` row) that stays recoverable for
 * 7 days; deleting calls lane B's deleteProjectTasksInTx and restoring its restoreProjectTasksInTx in the SAME
 * transaction as the Project row, so a Project and its tasks are never half-deleted. Rows of the other lanes stay in
 * place and are unreachable while the Project is deleted (the gate hides it). Physical purge after the window is a
 * maintenance job (see INTERFACE.md); until it runs, an expired Project simply cannot be restored.
 */

/** The tables lane B's delete / restore seams read and write (their own list: Project tasks + Personal projections + coupling tables). */
export const taskTxTables = (db: LocalDb): Table[] => PROJECT_TASK_TX_TABLES(db);

export async function archiveProject(db: LocalDb, ctx: LocalRepoContext, projectId: string): Promise<ProjectRow> {
  const stored = await projectsTable(db).get(projectId);
  if (stored && stored.deletedAt === undefined && stored.status === "archived") return stored;
  return changeProject(db, ctx, projectId, (row) => {
    row.status = "archived";
    row.lifecycleAt = ctx.now();
  });
}

/** Soft delete. A held Project is refused: discarding its edits is a P18 decision (see hold.ts). */
export async function deleteProject(db: LocalDb, ctx: LocalRepoContext, projectId: string, confirmName?: string): Promise<void> {
  await writeDomain(db, [projectsTable(db), tombstonesTable(db), ...taskTxTables(db)], async (_tx, emit) => {
    const stored = await projectsTable(db).get(projectId);
    if (!stored || stored.deletedAt !== undefined) throw new RepositoryError("not-found", `No project ${projectId}`);
    if (stored.held) throw new ProjectNotWritableError("held", projectId);
    if (confirmName !== undefined && confirmName.trim() !== stored.name) throw new RepositoryError("invalid", "name-mismatch");
    // Lane B's seam goes through the Project gate: inside this transaction an archived Project shows as active to it
    // (the final row below keeps its status), and the row is marked deleted only AFTER the seam ran.
    if (stored.status === "archived") await projectsTable(db).put({ ...stored, status: "active" });
    await deleteProjectTasksInTx(db, ctx, projectId, emit);
    const now = ctx.clock();
    const row: ProjectRow = { ...stored, deletedAt: now, rev: stored.rev + 1, updatedAt: now };
    delete row.openedAt;
    await projectsTable(db).put(row);
    await tombstonesTable(db).put({ id: projectId, entityType: "project", deletedAt: now, updatedAt: now, rev: row.rev });
    emit({ entityType: "project", entityId: projectId, op: "delete", baseRev: stored.rev, payload: { id: projectId } });
  });
}

/** Undo of a soft delete inside the 7-day window (tasks come back in the same transaction). */
export async function undeleteProject(db: LocalDb, ctx: LocalRepoContext, projectId: string): Promise<ProjectRow> {
  return writeDomain(db, [projectsTable(db), tombstonesTable(db), ...taskTxTables(db)], async (_tx, emit) => {
    const stored = await projectsTable(db).get(projectId);
    if (!stored || stored.deletedAt === undefined) throw new RepositoryError("not-found", `No deleted project ${projectId}`);
    if (stored.serverDeleted) throw new RepositoryError("conflict", "restore-online-only");
    if (ctx.clock() - stored.deletedAt > PROJECT_RECOVERY_MS) throw new RepositoryError("conflict", "recovery-expired");
    const row: ProjectRow = { ...stored, rev: stored.rev + 1, updatedAt: ctx.clock() };
    delete row.deletedAt;
    // The Project is live (and, for the gate, writable) BEFORE lane B's restore runs: it reads the Project through the gate.
    await projectsTable(db).put({ ...row, status: "active" });
    await tombstonesTable(db).delete(projectId);
    await restoreProjectTasksInTx(db, ctx, projectId, emit);
    await projectsTable(db).put(row);
    // Continues from the rev the delete left (the tombstone's rev); the server sees one update, not a re-create.
    emit({ entityType: "project", entityId: projectId, op: "update", baseRev: stored.rev, payload: projectPayload(row) });
    return row;
  });
}

/** archived -> active, or a deleted Project back inside its recovery window. An active Project is returned unchanged. */
export async function restoreProject(db: LocalDb, ctx: LocalRepoContext, projectId: string): Promise<ProjectRow> {
  const stored = await projectsTable(db).get(projectId);
  if (!stored) throw new RepositoryError("not-found", `No project ${projectId}`);
  if (stored.deletedAt !== undefined) return undeleteProject(db, ctx, projectId);
  if (stored.status === "active") return stored;
  return changeProject(
    db,
    ctx,
    projectId,
    (row, _emit, before) => {
      if (before.held) throw new ProjectNotWritableError("held", projectId);
      row.status = "active";
      delete row.lifecycleAt;
    },
    { gate: "readable" },
  );
}

export interface RecoverableProject {
  id: string;
  name: string;
  key: string;
  deletedAt: number;
  /** Epoch ms after which it can no longer be restored. */
  recoverUntil: number;
}

/** Deleted Projects still inside the 7-day window, newest deletion first (the "Recently deleted" list). */
export async function listRecoverableProjects(db: LocalDb, ctx: LocalRepoContext): Promise<RecoverableProject[]> {
  const now = ctx.clock();
  return (await projectsTable(db).toArray())
    .filter((row) => row.deletedAt !== undefined && !row.serverDeleted && now - row.deletedAt <= PROJECT_RECOVERY_MS)
    .sort((a, b) => b.deletedAt! - a.deletedAt!)
    .map((row) => ({ id: row.id, name: row.name, key: row.key, deletedAt: row.deletedAt!, recoverUntil: row.deletedAt! + PROJECT_RECOVERY_MS }));
}
