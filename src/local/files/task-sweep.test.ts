import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOutbox, openLocalDb, type LocalDb } from "../db";
import { createLocalRepositories } from "../repos/create";
import { makeRepoContext } from "../repos/shared/context";
import { TASK_RECOVERY_MS } from "../repos/shared/task-rows";
import { sweepExpiredFileRemovals } from "../repos/files-slots";
import { createFileStore } from "./file-store";
import { sweepExpiredTaskFiles } from "./task-sweep";

/* Files of a deleted task: kept (links + bytes) while the task is recoverable, released only after the 7-day window. */

let n = 0;
let nowMs = 1_000_000;
let db: LocalDb;
const ctx = () => makeRepoContext({ clock: () => nowMs, today: () => "2026-10-13", now: () => "2026-10-13T10:00:00+03:30" });
const repos = () => createLocalRepositories(db, { clock: () => nowMs, today: () => "2026-10-13", now: () => "2026-10-13T10:00:00+03:30" });
const file = (name: string, content = "hello") => new File([content], name, { type: "text/plain" });
const outboxKinds = async () => (await listOutbox(db)).map((o) => `${o.entityType}:${o.op}`);
const count = (name: string) => db.table(name).count();

beforeEach(async () => {
  n += 1;
  nowMs = 1_000_000;
  db = await openLocalDb(`acct-task-sweep-${n}`);
});
afterEach(() => vi.restoreAllMocks());

async function taskWithFile(title = "T") {
  const r = repos();
  const task = await r.tasks.create({ title });
  const attachment = await r.taskFiles.upload(task.id, file(`${title}.txt`));
  return { r, task, attachment };
}

describe("task soft delete keeps the attachments", () => {
  it("delete touches no file row, blob or link; restore within the window brings the attachment (and its bytes) back", async () => {
    const { r, task, attachment } = await taskWithFile();
    const before = { files: await db.table("localFiles").toArray(), links: await db.table("localTaskFileLinks").toArray(), blobs: await count("localFileBlobs") };
    const mark = (await listOutbox(db)).length;
    const { restore } = await r.tasks.remove([task.id]);
    expect((await listOutbox(db)).slice(mark).map((o) => `${o.entityType}:${o.op}`)).toEqual(["task:delete"]);
    expect(await db.table("localFiles").toArray()).toEqual(before.files);
    expect(await db.table("localTaskFileLinks").toArray()).toEqual(before.links);
    expect(await count("localFileBlobs")).toBe(before.blobs);

    // Day 6: sweeping does nothing, the task is still recoverable.
    nowMs += TASK_RECOVERY_MS - 1000;
    expect(await sweepExpiredTaskFiles(db, ctx())).toMatchObject({ tasks: 0, linksRemoved: 0, filesPurged: 0, failed: [] });
    await r.tasks.restore(restore);
    const listed = await r.taskFiles.list(task.id);
    expect(listed.map((a) => a.fileId)).toEqual([attachment.fileId]);
    expect(await (await r.taskFiles.download(attachment.fileId)).text()).toBe("hello");
    expect(await outboxKinds()).toEqual(["task:create", "file:create", "task-file-link:create", "task:delete", "task:create"]);
  });
});

describe("sweepExpiredTaskFiles after the window", () => {
  it("removes the link and purges the unreferenced file: exact rows, tombstones kept, exact outbox", async () => {
    const { r, task, attachment } = await taskWithFile();
    await r.tasks.remove([task.id]);
    const mark = (await listOutbox(db)).length;
    nowMs += TASK_RECOVERY_MS + 1;
    const result = await sweepExpiredTaskFiles(db, ctx());
    expect(result).toMatchObject({ tasks: 1, linksRemoved: 1, filesPurged: 1, freedBytes: 5, unresolved: 0, failed: [] });
    expect(await count("localFiles")).toBe(0);
    expect(await count("localFileBlobs")).toBe(0);
    expect(await count("localTaskFileLinks")).toBe(0);
    const ops = (await listOutbox(db)).slice(mark);
    expect(ops.map((o) => `${o.entityType}:${o.op}`)).toEqual(["task-file-link:delete", "file:delete"]);
    expect(ops[0]).toMatchObject({ entityId: `${task.id}:${attachment.fileId}`, baseRev: 1 });
    expect(ops[1]).toMatchObject({ entityId: attachment.fileId, baseRev: 1 });
    const stones = (await db.tombstones.toArray()).map((t) => [t.entityType, t.id]).sort();
    expect(stones).toEqual([["file", attachment.fileId], ["task", task.id], ["task-file-link", `${task.id}:${attachment.fileId}`]].sort());
    // Idempotent: a second run finds nothing.
    expect(await sweepExpiredTaskFiles(db, ctx())).toMatchObject({ tasks: 0, filesPurged: 0 });
    expect((await listOutbox(db)).length).toBe(mark + 2);
  });

  it("a file referenced by a second, live task survives; it is purged when the last reference expires", async () => {
    const { r, task, attachment } = await taskWithFile("A");
    const live = await r.tasks.create({ title: "B" });
    const store = createFileStore(db, ctx());
    await store.attach({ ownerType: "task", ownerId: task.id }, live.id, attachment.fileId);
    await r.tasks.remove([task.id]);
    nowMs += TASK_RECOVERY_MS + 1;
    expect(await sweepExpiredTaskFiles(db, ctx())).toMatchObject({ tasks: 1, linksRemoved: 1, filesPurged: 0 });
    expect((await db.table("localTaskFileLinks").toArray()).map((l) => l.taskId)).toEqual([live.id]);
    expect(await count("localFiles")).toBe(1);
    expect(await count("localFileBlobs")).toBe(1);
    // The live task still lists it.
    expect((await r.taskFiles.list(live.id)).map((a) => a.fileId)).toEqual([attachment.fileId]);

    await r.tasks.remove([live.id]);
    nowMs += TASK_RECOVERY_MS + 1;
    expect(await sweepExpiredTaskFiles(db, ctx())).toMatchObject({ tasks: 1, linksRemoved: 1, filesPurged: 1 });
    expect(await count("localFiles")).toBe(0);
    expect(await count("localFileBlobs")).toBe(0);
  });

  it("a Project library file linked to an expired task loses the link but is never purged", async () => {
    const r = repos();
    await db.table("projects").put({ id: "p1", rev: 1, updatedAt: 1, status: "active" });
    const task = await r.tasks.create({ title: "T" });
    const library = await r.files.upload("p1", { name: "lib.txt", sizeBytes: 3, folderId: null, file: file("lib.txt", "lib") });
    await createFileStore(db, ctx()).attach({ ownerType: "project", ownerId: "p1" }, task.id, library.id);
    await r.tasks.remove([task.id]);
    nowMs += TASK_RECOVERY_MS + 1;
    expect(await sweepExpiredTaskFiles(db, ctx())).toMatchObject({ tasks: 1, linksRemoved: 1, filesPurged: 0 });
    expect(await count("localTaskFileLinks")).toBe(0);
    expect((await db.table("localFiles").toArray()).map((f) => f.id)).toEqual([library.id]);
    expect(await count("localFileBlobs")).toBe(1);
  });

  it("a file owned by a still-live task survives an expired task's link, and a file inside its own Undo window is not touched", async () => {
    const { r, task: owner, attachment } = await taskWithFile("owner");
    const other = await r.tasks.create({ title: "other" });
    await createFileStore(db, ctx()).attach({ ownerType: "task", ownerId: owner.id }, other.id, attachment.fileId);
    await r.tasks.remove([other.id]);
    nowMs += TASK_RECOVERY_MS + 1;
    expect(await sweepExpiredTaskFiles(db, ctx())).toMatchObject({ tasks: 1, linksRemoved: 1, filesPurged: 0 });
    expect(await count("localFiles")).toBe(1);

    // A direct delete keeps its own short Undo window and its own sweep.
    await r.taskFiles.remove(owner.id, attachment.fileId);
    expect(await sweepExpiredTaskFiles(db, ctx())).toMatchObject({ filesPurged: 0 });
    expect(await count("localFiles")).toBe(1);
    nowMs += 10_001;
    expect(await sweepExpiredFileRemovals(db, ctx())).toMatchObject({ finalized: 1 });
    expect(await count("localFiles")).toBe(0);
    expect(await count("localFileBlobs")).toBe(0);
  });

  it("a task with attachments but no row and no tombstone is left alone (unresolved)", async () => {
    const { task } = await taskWithFile();
    await db.table("tasks").delete(task.id); // no tombstone: not a recorded deletion
    nowMs += TASK_RECOVERY_MS * 3;
    expect(await sweepExpiredTaskFiles(db, ctx())).toMatchObject({ tasks: 0, unresolved: 1, filesPurged: 0 });
    expect(await count("localFiles")).toBe(1);
    expect(await count("localTaskFileLinks")).toBe(1);
  });

  it("rolls back as one: a failure while purging leaves link, file, bytes and outbox exactly as they were", async () => {
    const { r, task } = await taskWithFile();
    await r.tasks.remove([task.id]);
    nowMs += TASK_RECOVERY_MS + 1;
    const before = { outbox: (await listOutbox(db)).length, stones: await count("tombstones") };
    // The link is released first, then the file: fail on the SECOND tombstone (the file's) so link removal must roll back too.
    const put = db.tombstones.put.bind(db.tombstones);
    let calls = 0;
    const spy = vi.spyOn(db.tombstones, "put").mockImplementation(((row: never) => (++calls === 2 ? Promise.reject(new Error("boom")) : put(row))) as never);
    const result = await sweepExpiredTaskFiles(db, ctx());
    spy.mockRestore();
    expect(result.failed).toHaveLength(1);
    expect(result).toMatchObject({ tasks: 0, filesPurged: 0 });
    expect(await count("localFiles")).toBe(1);
    expect(await count("localFileBlobs")).toBe(1);
    expect(await count("localTaskFileLinks")).toBe(1);
    expect((await listOutbox(db)).length).toBe(before.outbox);
    expect(await count("tombstones")).toBe(before.stones);
    // The next run succeeds.
    expect(await sweepExpiredTaskFiles(db, ctx())).toMatchObject({ tasks: 1, filesPurged: 1, failed: [] });
  });

  it("a restore racing the sweep wins: the task is live again, nothing is released", async () => {
    const { r, task } = await taskWithFile();
    const { restore } = await r.tasks.remove([task.id]);
    nowMs += TASK_RECOVERY_MS + 1;
    // The task is restored (even after the window: Undo of a snapshot) before the sweep looks.
    await r.tasks.restore(restore);
    expect(await sweepExpiredTaskFiles(db, ctx())).toMatchObject({ tasks: 0, filesPurged: 0 });
    expect(await count("localTaskFileLinks")).toBe(1);
  });
});
