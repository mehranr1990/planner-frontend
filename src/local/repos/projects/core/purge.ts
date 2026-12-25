import type { Table } from "dexie";
import { writeAtomic, type EmitOp, type LocalDb } from "../../../db";
import { purgeFileInTx, purgeProjectFilesInTx, T } from "../../../files/file-store";
import { releaseTaskAttachmentsInTx, taskSweepTables } from "../../../files/task-sweep";
import type { LocalRepoContext } from "../../shared/context";
import { putTaskDelete, type TaskRow } from "../../shared/task-rows";
import { slimProjectTaskTombstonesInTx } from "../tasks/project-cleanup";
import { projectIdOfOp } from "./hold";
import { PROJECT_RECOVERY_MS, projectsTable, type ProjectRow } from "./rows";

/*
 * Physical purge of a Project whose 7-day recovery window is over (soft delete: lifecycle.ts). Design:
 *  - REMOVED: the `projects` row and every row of the Project in every table with a `projectId` key/index (core, tasks + details, comments,
 *    deps, checklists, work logs, field values, import batches, milestones, risks, goals, activity, capacity, documents + versions, ...),
 *    its library files + bytes + versions + folders, the attachments of its tasks (see files/task-sweep.ts rules), and any leftover Personal
 *    projection `tasks` rows (putTaskDelete: tombstone + delete op).
 *  - KEPT on purpose: every `tombstones` row (the Project's own and its tasks'; a later phase decides pruning), every outbox row (pending ops are
 *    never deleted or edited: P18 must coalesce them against the tombstones), and the `projectTaskTombstones` ids/revs (slimmed: the private
 *    row copy is dropped, `row.purged` is set, so they can never be restored).
 *  - File / link / folder / leftover-projection deletes go through the existing primitives and so emit their normal `delete` ops + tombstones;
 *    all other rows leave without ops (the Project's own `delete` op, queued at soft delete, covers them).
 *  - Bounded + resumable: one transaction per batch (<= batchSize rows, or one file / one task's attachments). The `projects` row is removed LAST,
 *    in the same transaction that writes the purge record, after re-checking that no row of the Project is left. An interrupted run leaves a
 *    soft-deleted, unrecoverable Project (restore refuses after the window) and the next run continues; a Project is never half-deleted while live.
 *  - Device-local record: `meta` key `projectPurge:<projectId>` (ProjectPurgeRecord) per purged Project, written with the final removal. While a
 *    purge runs, `meta` key `projectPurgeProgress:<projectId>` accumulates the counts (same transactions as the deletions). `meta` is device-local
 *    (backup/policy.ts: never exported), so no table was added. P18 reads the records with `listProjectPurgeRecords` and may delete them.
 */

export const PROJECT_PURGE_BATCH = 200;
export const PROJECT_PURGE_RECORD_PREFIX = "projectPurge:";
const PROGRESS_PREFIX = "projectPurgeProgress:";

export interface ProjectPurgeRecord {
  schema: "planexa-project-purge/1";
  projectId: string;
  /** The Project's task prefix (never its name). */
  key: string;
  deletedAt: number;
  purgedAt: number;
  /** Rows removed per table (localFiles counts library files and purged task files). */
  rows: Record<string, number>;
  filesPurged: number;
  freedBytes: number;
  /** projectTaskTombstones slimmed (kept as sync tombstones, content dropped). */
  taskTombstonesSlimmed: number;
  /** Unsent outbox ops that belonged to the Project when the purge started. They were NOT touched. */
  outboxOpsKept: number;
  tombstonesKept: true;
}

type Progress = Omit<ProjectPurgeRecord, "schema" | "projectId" | "key" | "deletedAt" | "purgedAt" | "tombstonesKept"> & { startedAt: number };

export interface ProjectPurgeResult {
  purged: string[];
  /** Expired Projects not finished in this run (maxBatches reached); the next run resumes them. */
  pending: string[];
  failed: { projectId: string; error: unknown }[];
  batches: number;
  /** True when another purge was already running on this connection (nothing was done). */
  skipped?: true;
}

/** Tables with their own handling; every OTHER table keyed or indexed by `projectId` is purged generically. */
const SPECIAL = new Set(["outbox", "meta", "drafts", "schemaLog", "tombstones", "projects", "projectTaskTombstones", "tasks", "localFiles", "localFileBlobs", "localTaskFileLinks", "localFileFolders", "localVoiceCaptures"]);

interface Scoped {
  table: Table;
  /** The primary key IS the projectId (one row per Project). */
  byKey: boolean;
}
const scopedTables = (db: LocalDb): Scoped[] =>
  db.tables.flatMap((table): Scoped[] => {
    if (SPECIAL.has(table.name)) return [];
    if (table.schema.primKey.keyPath === "projectId") return [{ table, byKey: true }];
    return table.schema.idxByName["projectId"] !== undefined ? [{ table, byKey: false }] : [];
  });

const purgeTxTables = (db: LocalDb): Table[] => [...new Set<Table>([projectsTable(db), db.table("meta"), ...scopedTables(db).map((s) => s.table), T.folders(db), ...taskSweepTables(db)])];

const metaOf = (db: LocalDb): Table<{ key: string; value: unknown }, string> => db.table("meta");

const expiredRow = async (db: LocalDb, projectId: string, now: number): Promise<ProjectRow | undefined> => {
  const row = await projectsTable(db).get(projectId);
  return row && row.deletedAt !== undefined && now - row.deletedAt > PROJECT_RECOVERY_MS ? row : undefined;
};

const freshProgress = (now: number, outboxOpsKept: number): Progress => ({ startedAt: now, rows: {}, filesPurged: 0, freedBytes: 0, taskTombstonesSlimmed: 0, outboxOpsKept });

/** Ids of the entities of one Project (any table), used to count its unsent outbox ops once, before anything is removed. */
async function countUnsentOps(db: LocalDb, projectId: string): Promise<number> {
  const ids = new Set<string>([projectId]);
  const add = (keys: unknown[]) => keys.forEach((key) => ids.add(String(key)));
  for (const { table, byKey } of scopedTables(db)) add(byKey ? [projectId] : await table.where("projectId").equals(projectId).primaryKeys());
  add(await db.table("projectTaskTombstones").where("projectId").equals(projectId).primaryKeys());
  add(await db.table("tasks").filter((row) => (row as { projectId?: unknown }).projectId === projectId).primaryKeys());
  add(await T.files(db).where("[ownerType+ownerId]").equals(["project", projectId]).primaryKeys());
  add(await T.folders(db).where("projectId").equals(projectId).primaryKeys());
  return (await db.outbox.toArray()).filter((op) => projectIdOfOp(op) === projectId || ids.has(op.entityId)).length;
}

interface Delta {
  rows: Record<string, number>;
  filesPurged: number;
  freedBytes: number;
  taskTombstonesSlimmed: number;
}
const emptyDelta = (): Delta => ({ rows: {}, filesPurged: 0, freedBytes: 0, taskTombstonesSlimmed: 0 });
const bump = (delta: Delta, table: string, n: number) => {
  if (n > 0) delta.rows[table] = (delta.rows[table] ?? 0) + n;
};

/** One transaction: re-checks the Project is still expired, runs `work`, adds its counts to the progress row. -1 = the Project is gone / no longer expired. */
async function batch(db: LocalDb, ctx: LocalRepoContext, projectId: string, work: (emit: EmitOp, delta: Delta, now: number) => Promise<number>): Promise<number> {
  return writeAtomic(db, purgeTxTables(db), async (_tx, emit) => {
    const now = ctx.clock();
    if (!(await expiredRow(db, projectId, now))) return -1;
    const delta = emptyDelta();
    const n = await work(emit, delta, now);
    if (n > 0) {
      const stored = await metaOf(db).get(PROGRESS_PREFIX + projectId);
      const progress = (stored?.value as Progress | undefined) ?? freshProgress(now, 0);
      for (const [table, count] of Object.entries(delta.rows)) progress.rows[table] = (progress.rows[table] ?? 0) + count;
      progress.filesPurged += delta.filesPurged;
      progress.freedBytes += delta.freedBytes;
      progress.taskTombstonesSlimmed += delta.taskTombstonesSlimmed;
      await metaOf(db).put({ key: PROGRESS_PREFIX + projectId, value: progress });
    }
    return n;
  });
}

type Phase = (db: LocalDb, projectId: string, size: number) => (emit: EmitOp, delta: Delta, now: number) => Promise<number>;

/** The Project's task ids: live rows and tombstones (their attachments belong to the Project). */
async function projectTaskIds(db: LocalDb, projectId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const name of ["projectTasks", "projectTaskTombstones"]) for (const key of await db.table(name).where("projectId").equals(projectId).primaryKeys()) ids.add(String(key));
  return ids;
}

const PHASES: Phase[] = [
  // 1. Library files, one per transaction (bytes are big): bytes, versions, links, row, tombstone, `file` delete op.
  (db, projectId) => async (emit, delta, now) => {
    const file = await T.files(db).where("[ownerType+ownerId]").equals(["project", projectId]).first();
    if (!file) return 0;
    const blobs = await T.blobs(db).where("fileId").equals(file.id).toArray();
    await purgeFileInTx(db, file, now, emit);
    delta.filesPurged += 1;
    delta.freedBytes += blobs.reduce((sum, blob) => sum + blob.sizeBytes, 0);
    bump(delta, "localFiles", 1);
    return 1;
  },
  // 2. Attachments of the Project's tasks, one task per transaction (same rules as the task-file sweep: a file another task still links survives).
  (db, projectId) => async (emit, delta, now) => {
    const ids = await projectTaskIds(db, projectId);
    for (const taskId of ids) {
      const has = (await T.links(db).where("taskId").equals(taskId).count()) + (await T.files(db).where("[ownerType+ownerId]").equals(["task", taskId]).count());
      if (has === 0) continue;
      const released = await releaseTaskAttachmentsInTx(db, taskId, now, emit, ids);
      if (!released || released.links + released.files === 0) continue; // nothing left to release for this task (a surviving file stays)
      delta.filesPurged += released.files;
      delta.freedBytes += released.freedBytes;
      bump(delta, "localTaskFileLinks", released.links);
      bump(delta, "localFiles", released.files);
      return released.links + released.files;
    }
    return 0;
  },
  // 3. Folders (and any library file that slipped in): the existing lane D primitive, tombstones + delete ops.
  (db, projectId) => async (emit, delta, now) => {
    const folders = await T.folders(db).where("projectId").equals(projectId).count();
    if (folders === 0) return 0;
    const files = await purgeProjectFilesInTx(db, projectId, now, emit);
    bump(delta, "localFiles", files);
    bump(delta, "localFileFolders", folders);
    return folders + files;
  },
  // 4. Every table keyed by projectId, `size` rows per transaction in total.
  (db, projectId, size) => async (_emit, delta) => {
    let budget = size;
    let done = 0;
    for (const { table, byKey } of scopedTables(db)) {
      if (budget <= 0) break;
      const keys = byKey ? ((await table.get(projectId)) ? [projectId] : []) : await table.where("projectId").equals(projectId).limit(budget).primaryKeys();
      if (keys.length === 0) continue;
      await table.bulkDelete(keys);
      bump(delta, table.name, keys.length);
      budget -= keys.length;
      done += keys.length;
    }
    return done;
  },
  // 5. Personal projection rows still carrying this projectId (normally none: soft delete removed them): normal task delete, tombstone + op.
  (db, projectId, size) => async (emit, delta, now) => {
    const rows = await db.tasks.filter((row) => (row as { projectId?: unknown }).projectId === projectId).limit(size).toArray();
    for (const row of rows) await putTaskDelete(db, row as unknown as TaskRow, now, emit);
    bump(delta, "tasks", rows.length);
    return rows.length;
  },
  // 6. The sync tombstones of the project tasks stay, their private content goes.
  (db, projectId, size) => async (_emit, delta) => {
    const slimmed = await slimProjectTaskTombstonesInTx(db, projectId, size);
    delta.taskTombstonesSlimmed += slimmed;
    return slimmed;
  },
];

async function leftovers(db: LocalDb, projectId: string): Promise<number> {
  let left = (await T.files(db).where("[ownerType+ownerId]").equals(["project", projectId]).count()) + (await T.folders(db).where("projectId").equals(projectId).count());
  for (const { table, byKey } of scopedTables(db)) left += byKey ? ((await table.get(projectId)) ? 1 : 0) : await table.where("projectId").equals(projectId).count();
  return left;
}

/** Final transaction: nothing of the Project left -> the `projects` row goes together with the purge record. "more" = rows appeared meanwhile. */
async function finalize(db: LocalDb, ctx: LocalRepoContext, projectId: string): Promise<"done" | "more" | "gone"> {
  return writeAtomic(db, purgeTxTables(db), async () => {
    const now = ctx.clock();
    const row = await expiredRow(db, projectId, now);
    if (!row) return "gone";
    if ((await leftovers(db, projectId)) > 0) return "more";
    const stored = (await metaOf(db).get(PROGRESS_PREFIX + projectId))?.value as Progress | undefined;
    const progress = stored ?? freshProgress(now, 0);
    const record: ProjectPurgeRecord = {
      schema: "planexa-project-purge/1",
      projectId,
      key: row.key,
      deletedAt: row.deletedAt!,
      purgedAt: now,
      rows: progress.rows,
      filesPurged: progress.filesPurged,
      freedBytes: progress.freedBytes,
      taskTombstonesSlimmed: progress.taskTombstonesSlimmed,
      outboxOpsKept: progress.outboxOpsKept,
      tombstonesKept: true,
    };
    await projectsTable(db).delete(projectId);
    await metaOf(db).put({ key: PROJECT_PURGE_RECORD_PREFIX + projectId, value: record });
    await metaOf(db).delete(PROGRESS_PREFIX + projectId);
    return "done";
  }) as Promise<"done" | "more" | "gone">;
}

const running = new WeakSet<LocalDb>();

/**
 * Purges every Project deleted more than PROJECT_RECOVERY_MS ago (see the design note above). Safe to call often and from several tabs:
 * every batch re-checks the Project inside its transaction and deleting missing rows is a no-op. `maxBatches` bounds one run (the rest is
 * reported as `pending`); `batchSize` bounds the rows of one transaction.
 */
export async function purgeExpiredProjects(db: LocalDb, ctx: LocalRepoContext, options: { batchSize?: number; maxBatches?: number } = {}): Promise<ProjectPurgeResult> {
  const result: ProjectPurgeResult = { purged: [], pending: [], failed: [], batches: 0 };
  if (running.has(db)) return { ...result, skipped: true };
  running.add(db);
  const size = Math.max(1, options.batchSize ?? PROJECT_PURGE_BATCH);
  const budget = options.maxBatches ?? Number.POSITIVE_INFINITY;
  try {
    const now = ctx.clock();
    const due = await projectsTable(db).filter((row) => row.deletedAt !== undefined && now - row.deletedAt > PROJECT_RECOVERY_MS).toArray();
    for (const project of due) {
      try {
        const state = await purgeOne(db, ctx, project, size, () => result.batches < budget, () => (result.batches += 1));
        if (state === "done") result.purged.push(project.id);
        else if (state === "pending") result.pending.push(project.id);
      } catch (error) {
        result.failed.push({ projectId: project.id, error });
      }
    }
  } finally {
    running.delete(db);
  }
  return result;
}

async function purgeOne(db: LocalDb, ctx: LocalRepoContext, project: ProjectRow, size: number, hasBudget: () => boolean, spend: () => void): Promise<"done" | "pending" | "gone"> {
  const id = project.id;
  if (!(await metaOf(db).get(PROGRESS_PREFIX + id))) {
    const kept = await countUnsentOps(db, id);
    await writeAtomic(db, [db.table("meta")], async () => {
      if (!(await metaOf(db).get(PROGRESS_PREFIX + id))) await metaOf(db).put({ key: PROGRESS_PREFIX + id, value: freshProgress(ctx.clock(), kept) });
    });
  }
  for (;;) {
    let progressed = false;
    for (const phase of PHASES) {
      for (;;) {
        if (!hasBudget()) return "pending";
        spend();
        const n = await batch(db, ctx, id, (emit, delta, now) => phase(db, id, size)(emit, delta, now));
        if (n < 0) return "gone";
        if (n === 0) break;
        progressed = true;
      }
    }
    if (!hasBudget()) return "pending";
    spend();
    const end = await finalize(db, ctx, id);
    if (end !== "more") return end;
    if (!progressed) throw new Error(`Project ${id}: rows remain that no purge phase can remove`);
  }
}

/** Device-local purge records (P18 reads them; it may delete a record once it has used it). Oldest first. */
export async function listProjectPurgeRecords(db: LocalDb): Promise<ProjectPurgeRecord[]> {
  const rows = await metaOf(db).where("key").startsWith(PROJECT_PURGE_RECORD_PREFIX).toArray();
  return rows.map((row) => row.value as ProjectPurgeRecord).sort((a, b) => a.purgedAt - b.purgedAt);
}
