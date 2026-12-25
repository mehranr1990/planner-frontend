import type { EmitOp, LocalDb } from "../db";
import type { LocalRepoContext } from "../repos/shared/context";
import { TASK_RECOVERY_MS } from "../repos/shared/task-rows";
import { writeFileDomain } from "./atomic";
import { purgeFileInTx, purgeTables, T } from "./file-store";
import type { LocalFileRow } from "./types";

/*
 * Files of a deleted TASK (design: DESIGN.md "Files of a deleted task").
 * A task soft delete (7-day recovery, Undo, restore) never touches links or bytes, so a restored task finds its attachments untouched.
 * Only when the task's recovery window has ended (its tombstone is older than TASK_RECOVERY_MS) does this sweep release them:
 *   - the task's attachment links are removed (link tombstone + `task-file-link` delete op per link),
 *   - a file is purged (bytes, versions, row, tombstone, `file` delete op) only when NOTHING references it any more: no remaining
 *     link from another task, not a Project library entry, not a voice recording, and its owner task is expired too.
 * A file whose owner is still live or recoverable, or that another task still links, survives. A direct file delete is a different path
 * (Undo toast window, sweepExpiredFileRemovals) and is never touched here.
 */

export type TaskLifeState = "live" | "recoverable" | "expired" | "unknown";

const stoneAge = (row: { deletedAt?: number; updatedAt?: number } | undefined, now: number): "recoverable" | "expired" | null => {
  if (!row) return null;
  const at = row.deletedAt ?? row.updatedAt ?? 0;
  return now - at <= TASK_RECOVERY_MS ? "recoverable" : "expired";
};

/**
 * live = a Personal or Project task row exists; recoverable = deleted within the window (Personal tombstone or Project task tombstone);
 * expired = every tombstone is older than the window; unknown = no row and no tombstone (never treated as deletable).
 * `forcedExpired` marks ids whose recovery is over for another reason (their Project was purged).
 */
export async function taskLifeState(db: LocalDb, taskId: string, now: number, forcedExpired?: ReadonlySet<string>): Promise<TaskLifeState> {
  if (forcedExpired?.has(taskId)) return "expired";
  if (await db.table("tasks").get(taskId)) return "live";
  if (await db.table("projectTasks").get(taskId)) return "live";
  const personal = (await db.table("tombstones").get(taskId)) as { entityType?: string; deletedAt?: number; updatedAt?: number } | undefined;
  const project = (await db.table("projectTaskTombstones").get(taskId)) as { deletedAt?: number } | undefined;
  const ages = [stoneAge(personal?.entityType === "task" ? personal : undefined, now), stoneAge(project, now)].filter((age) => age !== null);
  if (ages.length === 0) return "unknown";
  return ages.includes("recoverable") ? "recoverable" : "expired";
}

export interface ReleasedAttachments {
  links: number;
  files: number;
  freedBytes: number;
}

/** Inside a transaction listing `taskTxTables(db)`: releases the attachments of ONE expired task. null = the task is not expired (nothing done). */
export async function releaseTaskAttachmentsInTx(db: LocalDb, taskId: string, now: number, emit: EmitOp, forcedExpired?: ReadonlySet<string>): Promise<ReleasedAttachments | null> {
  if ((await taskLifeState(db, taskId, now, forcedExpired)) !== "expired") return null;
  const links = await T.links(db).where("taskId").equals(taskId).toArray();
  const candidates = new Set(links.map((link) => link.fileId));
  for (const link of links) {
    await T.links(db).delete(link.id);
    await db.tombstones.put({ id: link.id, entityType: "task-file-link", rev: link.rev, updatedAt: now });
    emit({ entityType: "task-file-link", entityId: link.id, op: "delete", baseRev: link.rev, payload: { id: link.id, taskId: link.taskId, fileId: link.fileId } });
  }
  for (const owned of await T.files(db).where("[ownerType+ownerId]").equals(["task", taskId]).toArray()) candidates.add(owned.id);
  const out: ReleasedAttachments = { links: links.length, files: 0, freedBytes: 0 };
  for (const fileId of candidates) {
    const row = await T.files(db).get(fileId);
    if (!row || !(await unreferenced(db, row, now, forcedExpired))) continue;
    const blobs = await T.blobs(db).where("fileId").equals(row.id).toArray();
    await purgeFileInTx(db, row, now, emit);
    out.files += 1;
    out.freedBytes += blobs.reduce((sum, blob) => sum + blob.sizeBytes, 0);
  }
  return out;
}

/** True only for a task-owned file nothing references: no link left, no voice row, owner task expired. Never a library, voice or Undo-window file. */
async function unreferenced(db: LocalDb, row: LocalFileRow, now: number, forcedExpired?: ReadonlySet<string>): Promise<boolean> {
  if (row.ownerType !== "task" || row.removed) return false;
  if ((await T.links(db).where("fileId").equals(row.id).count()) > 0) return false;
  if ((await db.table("localVoiceCaptures").where("fileId").equals(row.id).count()) > 0) return false;
  return (await taskLifeState(db, row.ownerId, now, forcedExpired)) === "expired";
}

export const taskSweepTables = (db: LocalDb) => [...purgeTables(db), db.table("tasks"), db.table("projectTasks"), db.table("projectTaskTombstones"), db.table("localVoiceCaptures")];

export interface TaskFileSweepResult {
  /** Expired tasks of which something (a link or a file) was released. */
  tasks: number;
  linksRemoved: number;
  filesPurged: number;
  freedBytes: number;
  /** Tasks with attachments but neither a row nor a tombstone: left alone (never guessed to be deleted). */
  unresolved: number;
  failed: { taskId: string; error: unknown }[];
}

/**
 * Releases the attachments of tasks whose recovery window ended. One transaction per task (one failure never blocks the rest, a
 * restore racing the sweep wins because the task state is re-read inside the transaction). `limit` bounds the tasks per run.
 */
export async function sweepExpiredTaskFiles(db: LocalDb, ctx: LocalRepoContext, options: { limit?: number } = {}): Promise<TaskFileSweepResult> {
  const limit = options.limit ?? 50;
  const result: TaskFileSweepResult = { tasks: 0, linksRemoved: 0, filesPurged: 0, freedBytes: 0, unresolved: 0, failed: [] };
  const ids = new Set<string>((await T.links(db).orderBy("taskId").uniqueKeys()).map(String));
  for (const key of await T.files(db).where("[ownerType+ownerId]").between(["task", ""], ["task", "￿"]).keys()) ids.add(String((key as unknown[])[1]));
  for (const taskId of ids) {
    if (result.tasks >= limit) break;
    const state = await taskLifeState(db, taskId, ctx.clock());
    if (state === "unknown") result.unresolved += 1;
    if (state !== "expired") continue;
    try {
      const released = await writeFileDomain(db, taskSweepTables(db), { name: taskId }, (_tx, emit) => releaseTaskAttachmentsInTx(db, taskId, ctx.clock(), emit));
      if (!released || released.links + released.files === 0) continue; // restored in between, or nothing of it to release
      result.tasks += 1;
      result.linksRemoved += released.links;
      result.filesPurged += released.files;
      result.freedBytes += released.freedBytes;
    } catch (error) {
      result.failed.push({ taskId, error });
    }
  }
  return result;
}
