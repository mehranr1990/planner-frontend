import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOutbox, openLocalDb, type LocalDb } from "../../../db";
import { createLocalRepositories } from "../../create";
import { makeRepoContext } from "../../shared/context";
import { createFileStore } from "../../../files/file-store";
import { listProjectPurgeRecords, purgeExpiredProjects } from "./purge";
import { PROJECT_RECOVERY_MS } from "./rows";
import { createProjectCoreServices } from "./index";

/* Physical purge after the 7-day window, over the fully composed repositories (lanes A, B, C, D) with a controllable clock. */

let n = 0;
let nowMs = 1_000_000;
let db: LocalDb;
const clock = () => nowMs;
const ctx = () => makeRepoContext({ clock, today: () => "2026-09-02", now: () => "2026-09-02T00:00:00Z" });
const repos = () => createLocalRepositories(db, { clock, today: () => "2026-09-02", now: () => "2026-09-02T00:00:00Z" });
const file = (name: string, content: string) => new File([content], name, { type: "text/plain" });

beforeEach(async () => {
  n += 1;
  nowMs = 1_000_000;
  db = await openLocalDb(`acct-purge-${n}`);
});
afterEach(() => vi.restoreAllMocks());

/** A Project with tasks (+ projections), a library file in a folder, a task attachment, details/comments/extras rows. */
async function buildProject(key: string) {
  const r = repos();
  const project = await r.projectCreate.create({ name: `P ${key}`, key, startDate: "2026-09-01", endDate: "2026-12-20", template: "kanban", attemptId: `a-${key}` });
  const phases = await r.milestones.listPhases(project.id);
  const t1 = await r.projectTasks.create(project.id, { title: "one", phaseId: phases[0]?.id ?? "", due: "2026-09-10" });
  const t2 = await r.projectTasks.create(project.id, { title: "two", phaseId: phases[0]?.id ?? "" });
  const folder = await r.files.createFolder(project.id, "Docs");
  const lib = await r.files.upload(project.id, { name: "lib.txt", sizeBytes: 3, folderId: folder.id, file: file("lib.txt", "lib") });
  const attached = await r.taskFiles.upload(t1.id, file("att.txt", "attached"));
  await db.table("projectDocuments").put({ id: `d-${key}`, projectId: project.id, updatedAt: 1, rev: 1 });
  await db.table("projectDocumentVersions").put({ id: `d-${key}:1`, projectId: project.id, documentId: `d-${key}` });
  await db.table("projectRisks").put({ id: `r-${key}`, projectId: project.id, kind: "risk", updatedAt: 1 });
  return { r, project, t1, t2, lib, attached };
}

const RESIDUE_SKIP = new Set(["outbox", "meta", "tombstones", "projectTaskTombstones"]);
async function rowsOf(projectId: string): Promise<string[]> {
  const out: string[] = [];
  for (const table of db.tables) {
    if (RESIDUE_SKIP.has(table.name)) continue;
    const keyed = table.schema.primKey.keyPath === "projectId";
    const rows = await table.filter((row) => (row as { projectId?: string }).projectId === projectId || (keyed && (row as { projectId?: string }).projectId === projectId)).toArray();
    if (table.name === "projects") out.push(...((await table.get(projectId)) ? ["projects"] : []));
    else out.push(...rows.map(() => table.name));
  }
  return out;
}

describe("purgeExpiredProjects", () => {
  it("does nothing inside the 7-day window and never touches a live Project", async () => {
    const live = await buildProject("LIV");
    const gone = await buildProject("DEL");
    await gone.r.projectCreate.discard(gone.project.id);
    nowMs += PROJECT_RECOVERY_MS; // exactly at the edge: still recoverable
    const outbox = (await listOutbox(db)).length;
    expect(await purgeExpiredProjects(db, ctx())).toMatchObject({ purged: [], pending: [], failed: [] });
    expect((await listOutbox(db)).length).toBe(outbox);
    expect(await db.table("projects").get(gone.project.id)).toBeTruthy();
    await createProjectCoreServices(db, ctx()).restoreProject(gone.project.id); // still restorable
    expect((await rowsOf(live.project.id)).length).toBeGreaterThan(5);
  });

  it("after the window removes every row of the Project, keeps tombstones + all pending ops, records the purge", async () => {
    const live = await buildProject("LIV");
    const gone = await buildProject("DEL");
    const liveRowsBefore = (await rowsOf(live.project.id)).sort();
    await gone.r.projectCreate.discard(gone.project.id);
    nowMs += PROJECT_RECOVERY_MS + 1;

    const stonesBefore = await db.tombstones.toArray();
    const stoneTasksBefore = await db.table("projectTaskTombstones").toArray();
    const outboxBefore = await listOutbox(db);
    expect((await rowsOf(gone.project.id)).length).toBeGreaterThan(5);

    const result = await purgeExpiredProjects(db, ctx());
    expect(result).toMatchObject({ purged: [gone.project.id], pending: [], failed: [] });

    // Rows: nothing of the Project remains anywhere (blobs, folders, links included); the live Project is byte-for-byte as before.
    expect(await rowsOf(gone.project.id)).toEqual([]);
    expect((await rowsOf(live.project.id)).sort()).toEqual(liveRowsBefore);
    expect(await db.table("localFiles").where("[ownerType+ownerId]").equals(["project", gone.project.id]).count()).toBe(0);
    expect((await db.table("localFiles").toArray()).map((f) => f.id).sort()).toEqual([live.lib.id, live.attached.fileId].sort());
    expect(await db.table("localFileBlobs").count()).toBe(2);
    expect((await db.table("tasks").toArray()).filter((t) => t.projectId === gone.project.id)).toEqual([]);

    // Kept: every earlier tombstone unchanged (the file/link/folder purge only ADDS tombstones).
    const stonesAfter = await db.tombstones.toArray();
    for (const stone of stonesBefore) expect(stonesAfter).toContainEqual(stone);
    expect(stonesAfter.map((s) => s.id)).toEqual(expect.arrayContaining([gone.project.id, gone.t1.id, gone.t2.id]));
    // The project-task tombstones keep id / rev / reason, but their private row copy is gone and they can never be restored.
    const slim = await db.table("projectTaskTombstones").toArray();
    expect(slim.map((s) => [s.id, s.rev, s.reason, s.deletedAt]).sort()).toEqual(stoneTasksBefore.map((s) => [s.id, s.rev, s.reason, s.deletedAt]).sort());
    for (const s of slim) expect(s).toMatchObject({ row: { purged: true }, personal: null, blocks: [] });

    // Outbox: no row deleted or edited; the only new ops are the file / link / folder deletes of the purged Project.
    const outboxAfter = await listOutbox(db);
    expect(outboxAfter.slice(0, outboxBefore.length)).toEqual(outboxBefore);
    expect(outboxAfter.slice(outboxBefore.length).map((o) => `${o.entityType}:${o.op}`).sort()).toEqual(
      ["file-folder:delete", "file:delete", "file:delete", "task-file-link:delete"].sort(),
    );

    // Record: device-local, exact counts; the progress row is gone.
    const records = await listProjectPurgeRecords(db);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ projectId: gone.project.id, key: "DEL", deletedAt: nowMs - PROJECT_RECOVERY_MS - 1, purgedAt: nowMs, filesPurged: 2, freedBytes: 3 + 8, tombstonesKept: true, taskTombstonesSlimmed: 2 });
    expect(records[0]!.outboxOpsKept).toBeGreaterThan(0);
    expect(records[0]!.rows).toMatchObject({ projectRisks: 1, projectDocuments: 1, projectDocumentVersions: 1, localFiles: 2, localFileFolders: 1, localTaskFileLinks: 1 });
    expect(await db.table("meta").where("key").startsWith("projectPurgeProgress:").count()).toBe(0);

    // Idempotent.
    expect(await purgeExpiredProjects(db, ctx())).toMatchObject({ purged: [], pending: [] });
    expect((await listOutbox(db)).length).toBe(outboxAfter.length);
    expect(await listProjectPurgeRecords(db)).toHaveLength(1);
  });

  it("is bounded and resumable: an interrupted purge keeps an unrecoverable soft-deleted Project, the next run finishes it", async () => {
    const gone = await buildProject("DEL");
    await gone.r.projectCreate.discard(gone.project.id);
    nowMs += PROJECT_RECOVERY_MS + 1;
    const first = await purgeExpiredProjects(db, ctx(), { maxBatches: 3, batchSize: 1 });
    expect(first).toMatchObject({ purged: [], pending: [gone.project.id], batches: 3 });
    // Half-done but never live: the row is still soft-deleted and restore is refused.
    const row = await db.table("projects").get(gone.project.id);
    expect(row?.deletedAt).toBeDefined();
    await expect(createProjectCoreServices(db, ctx()).restoreProject(gone.project.id)).rejects.toMatchObject({ code: "conflict" });
    expect(await listProjectPurgeRecords(db)).toEqual([]);
    expect(await db.table("meta").where("key").startsWith("projectPurgeProgress:").count()).toBe(1);

    const second = await purgeExpiredProjects(db, ctx(), { batchSize: 1 });
    expect(second).toMatchObject({ purged: [gone.project.id], pending: [], failed: [] });
    expect(await rowsOf(gone.project.id)).toEqual([]);
    const [record] = await listProjectPurgeRecords(db);
    // Counts accumulate across both runs (exact, not doubled): 2 files purged, 1 folder, 1 link.
    expect(record).toMatchObject({ filesPurged: 2, taskTombstonesSlimmed: 2 });
    expect(record!.rows).toMatchObject({ localFiles: 2, localFileFolders: 1, localTaskFileLinks: 1, projectRisks: 1 });
    // Exactly one delete op per purged file / link / folder (no duplicates from the resume).
    const kinds = (await listOutbox(db)).filter((o) => o.op === "delete" && /^(file|file-folder|task-file-link)$/.test(o.entityType)).map((o) => o.entityType);
    expect(kinds.sort()).toEqual(["file", "file", "file-folder", "task-file-link"]);
  });

  it("a failing batch rolls back alone, reports the Project as failed and the next run completes it", async () => {
    const gone = await buildProject("DEL");
    await gone.r.projectCreate.discard(gone.project.id);
    nowMs += PROJECT_RECOVERY_MS + 1;
    const risks = db.table("projectRisks");
    const real = risks.bulkDelete.bind(risks);
    vi.spyOn(risks, "bulkDelete").mockImplementationOnce((() => Promise.reject(new Error("boom"))) as never);
    const failed = await purgeExpiredProjects(db, ctx());
    expect(failed.failed).toHaveLength(1);
    expect(failed.purged).toEqual([]);
    expect(await db.table("projects").get(gone.project.id)).toBeTruthy();
    expect(await risks.count()).toBe(1); // the failed batch deleted nothing
    expect(real).toBeTypeOf("function");
    expect(await purgeExpiredProjects(db, ctx())).toMatchObject({ purged: [gone.project.id], failed: [] });
    expect(await rowsOf(gone.project.id)).toEqual([]);
  });

  it("a task attachment that another live task also links survives the purge", async () => {
    const gone = await buildProject("DEL");
    const personal = await gone.r.tasks.create({ title: "personal" });
    await createFileStore(db, ctx()).attach({ ownerType: "task", ownerId: gone.t1.id }, personal.id, gone.attached.fileId);
    await gone.r.projectCreate.discard(gone.project.id);
    nowMs += PROJECT_RECOVERY_MS + 1;
    await purgeExpiredProjects(db, ctx());
    expect((await db.table("localTaskFileLinks").toArray()).map((l) => l.taskId)).toEqual([personal.id]);
    expect((await db.table("localFiles").toArray()).map((f) => f.id)).toEqual([gone.attached.fileId]);
    expect(await db.table("localFileBlobs").count()).toBe(1);
    expect(await db.table("projects").get(gone.project.id)).toBeUndefined();
  });
});
