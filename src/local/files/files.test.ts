import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../db";
import { makeRepoContext, type LocalRepoContext } from "../repos/shared/context";
import { createFileSlots, sweepExpiredFileRemovals } from "../repos/files-slots";
import { createFileStore, T as FILE_TABLES } from "./file-store";
import { listFileTablesForBackup } from "./backup-description";
import { sha256Hex } from "./bytes";
import { FILE_UNDO_MS, LocalFileError } from "./types";

let counter = 0;
let ids = 0;
let nowMs = 1_000_000;
let db: LocalDb;
let profile = "";

const ctx = (): LocalRepoContext => makeRepoContext({ today: () => "2026-10-13", now: () => "2026-10-13T10:00:00+03:30", clock: () => nowMs, newId: () => `id-${(ids += 1)}` });
const file = (name: string, content: string, type = "text/plain") => new File([content], name, { type });

async function seedProject(id = "p1", over: Record<string, unknown> = {}) {
  await db.table("projects").put({ id, rev: 1, updatedAt: 1, status: "active", ...over });
}
async function seedTask(id = "t1") {
  await db.table("tasks").put({ id, rev: 1, updatedAt: 1, done: 0 });
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  throw new Error("expected a rejection");
}

const counts = async () => ({
  files: await db.table("localFiles").count(),
  blobs: await db.table("localFileBlobs").count(),
  links: await db.table("localTaskFileLinks").count(),
  folders: await db.table("localFileFolders").count(),
  outbox: (await listOutbox(db)).length,
});

beforeEach(async () => {
  counter += 1;
  ids = 0;
  nowMs = 1_000_000;
  profile = `acct-files-${counter}`;
  db = await openLocalDb(profile);
  await seedProject();
  await seedTask();
});

afterEach(() => vi.restoreAllMocks());

describe("project library", () => {
  it("upload writes exact rows, bytes and one outbox op in one transaction", async () => {
    const { files } = createFileSlots(db, ctx());
    const created = await files.upload("p1", { name: " plan.txt ", sizeBytes: 5, folderId: null, file: file("plan.txt", "hello") });
    expect(created).toMatchObject({ id: "id-2", name: "plan.txt", sizeBytes: 5, version: 1, state: "ready", folderId: null, taskIds: [] });
    const row = await db.table("localFiles").get("id-2");
    const sha = await sha256Hex(new TextEncoder().encode("hello").buffer as ArrayBuffer);
    expect(row).toMatchObject({ ownerType: "project", ownerId: "p1", mime: "text/plain", sha256: sha, scan: "not-scanned-local", rev: 1 });
    expect(await db.table("localFileBlobs").get("id-1")).toMatchObject({ fileId: "id-2", sizeBytes: 5, sha256: sha });
    const outbox = await listOutbox(db);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ entityType: "file", entityId: "id-2", op: "create", status: "pending" });
    expect(JSON.stringify(outbox[0]!.payload)).not.toContain("plan.txt");
    const bytes = await (await files.download("p1", "id-2")).text();
    expect(bytes).toBe("hello");
  });

  it("reuses the existing limits: type, empty, too large, name length, missing bytes", async () => {
    const { files } = createFileSlots(db, ctx());
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.pdf", { type: "application/pdf" });
    for (const [input, code] of [
      [{ name: "a.exe", sizeBytes: 1, folderId: null, file: file("a.exe", "x", "application/x-msdownload") }, "invalid"],
      [{ name: "a.txt", sizeBytes: 0, folderId: null, file: file("a.txt", "") }, "invalid"],
      [{ name: "big.pdf", sizeBytes: big.size, folderId: null, file: big }, "invalid"],
      [{ name: "x".repeat(181), sizeBytes: 1, folderId: null, file: file("x.txt", "x") }, "invalid"],
      [{ name: "  ", sizeBytes: 1, folderId: null, file: file("x.txt", "x") }, "invalid"],
      [{ name: "a.txt", sizeBytes: 1, folderId: null }, "invalid"],
    ] as const) {
      expect(await rejection(files.upload("p1", input))).toMatchObject({ code });
    }
    expect(await counts()).toEqual({ files: 0, blobs: 0, links: 0, folders: 0, outbox: 0 });
    expect(await files.config("p1")).toEqual({ maxBytes: 10 * 1024 * 1024, blockedExtensions: [] });
  });

  it("refuses writes into held, archived and unknown Projects", async () => {
    await seedProject("held", { held: { since: 1, reason: "became-collaborative" } });
    await seedProject("arch", { status: "archived" });
    const { files } = createFileSlots(db, ctx());
    for (const id of ["held", "arch", "nope"]) {
      expect(await rejection(files.upload(id, { name: "a.txt", sizeBytes: 1, folderId: null, file: file("a.txt", "x") }))).toBeTruthy();
    }
    expect(await counts()).toEqual({ files: 0, blobs: 0, links: 0, folders: 0, outbox: 0 });
  });

  it("quota error rolls back everything and names the file", async () => {
    const { files } = createFileSlots(db, ctx());
    const original = db.table("localFileBlobs").add.bind(db.table("localFileBlobs"));
    vi.spyOn(db.table("localFileBlobs") as unknown as { add: () => Promise<unknown> }, "add").mockImplementation(async () => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const error = (await rejection(files.upload("p1", { name: "photo.png", sizeBytes: 4, folderId: null, file: file("photo.png", "data", "image/png") }))) as LocalFileError;
    expect(error).toBeInstanceOf(LocalFileError);
    expect(error).toMatchObject({ kind: "quota", fileName: "photo.png", sizeBytes: 4 });
    expect(error.message).toContain('"photo.png"');
    expect(error.message).toContain("device storage is full");
    expect(await counts()).toEqual({ files: 0, blobs: 0, links: 0, folders: 0, outbox: 0 });
    void original;
  });

  it("an interrupted write (aborted transaction) leaves no rows and no bytes", async () => {
    const { files } = createFileSlots(db, ctx());
    vi.spyOn(db.table("localFiles") as unknown as { add: () => Promise<unknown> }, "add").mockImplementation(async () => {
      Dexie.currentTransaction?.abort();
      throw new DOMException("aborted", "AbortError");
    });
    const error = await rejection(files.upload("p1", { name: "doc.pdf", sizeBytes: 3, folderId: null, file: file("doc.pdf", "pdf", "application/pdf") }));
    expect(error).toMatchObject({ name: "LocalFileError", kind: "aborted", fileName: "doc.pdf" });
    expect(await counts()).toEqual({ files: 0, blobs: 0, links: 0, folders: 0, outbox: 0 });
  });

  it("detects corrupted bytes and missing bytes on read", async () => {
    const { files } = createFileSlots(db, ctx());
    await files.upload("p1", { name: "a.txt", sizeBytes: 5, folderId: null, file: file("a.txt", "hello") });
    await db.table("localFileBlobs").update("id-1", { bytes: new TextEncoder().encode("hellX").buffer });
    expect(await rejection(files.download("p1", "id-2"))).toMatchObject({ name: "LocalFileError", kind: "integrity", fileName: "a.txt" });
    await db.table("localFileBlobs").delete("id-1");
    expect(await rejection(files.download("p1", "id-2"))).toMatchObject({ kind: "missing-bytes" });
  });

  it("versions: new version, restore creates a NEW version, same bytes, concurrent connections do not lose a version", async () => {
    const { files } = createFileSlots(db, ctx());
    const v1 = await files.upload("p1", { name: "a.txt", sizeBytes: 2, folderId: null, file: file("a.txt", "v1") });
    const store = createFileStore(db, ctx());
    void store;
    const v2 = await files.upload("p1", { name: "a.txt", sizeBytes: 2, folderId: null, asNewVersionOf: v1.id, file: file("a.txt", "v2") });
    expect(v2.version).toBe(2);
    const restored = await files.restoreVersion("p1", v1.id, 1);
    expect(restored).toMatchObject({ version: 3 });
    expect(restored.versions.map((v) => [v.version, v.restoredFrom])).toEqual([
      [3, 1],
      [2, undefined],
      [1, undefined],
    ]);
    expect(await (await files.download("p1", v1.id)).text()).toBe("v1");
    expect(await rejection(files.restoreVersion("p1", v1.id, 3))).toMatchObject({ code: "invalid" });
    expect(await rejection(files.restoreVersion("p1", v1.id, 99))).toMatchObject({ code: "invalid" });
    const ops = (await listOutbox(db)).map((o) => [o.op, o.baseRev]);
    expect(ops).toEqual([
      ["create", undefined],
      ["update", 1],
      ["update", 2],
    ]);

    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const other = createFileSlots(db2 as LocalDb, ctx());
    const results = await Promise.all([
      files.upload("p1", { name: "a.txt", sizeBytes: 2, folderId: null, asNewVersionOf: v1.id, file: file("a.txt", "AA") }),
      other.files.upload("p1", { name: "a.txt", sizeBytes: 2, folderId: null, asNewVersionOf: v1.id, file: file("a.txt", "BB") }),
    ]);
    expect(results.map((r) => r.version).sort()).toEqual([4, 5]);
    const row = await db.table("localFiles").get(v1.id);
    expect(row.versions.map((v: { version: number }) => v.version)).toEqual([row.versions[0].version, row.versions[0].version - 1, 3, 2, 1]);
    expect(row.rev).toBe(5);
    db2.close();
  });

  it("folders: create/rename/remove-only-if-empty/move, unique names, race on the same name", async () => {
    const { files } = createFileSlots(db, ctx());
    const design = await files.createFolder("p1", " Design ");
    expect(design).toEqual({ id: "id-1", name: "Design" });
    expect(await rejection(files.createFolder("p1", "design"))).toMatchObject({ code: "conflict" });
    await files.renameFolder("p1", design.id, "Specs");
    const f = await files.upload("p1", { name: "a.txt", sizeBytes: 1, folderId: design.id, file: file("a.txt", "x") });
    expect(await rejection(files.removeFolder("p1", design.id))).toMatchObject({ code: "conflict" });
    const other = await files.createFolder("p1", "Other");
    await files.moveFile("p1", f.id, other.id);
    await files.removeFolder("p1", design.id);
    const library = await files.list("p1");
    expect(library.folders).toEqual([{ id: other.id, name: "Other", count: 1 }]);
    expect(await rejection(files.moveFile("p1", f.id, "missing"))).toMatchObject({ code: "not-found" });
    await files.renameFile!("p1", f.id, "b.txt");
    expect((await files.list("p1")).files[0]).toMatchObject({ name: "b.txt", folderId: other.id });
    expect(await db.tombstones.get(design.id)).toMatchObject({ entityType: "file-folder" });

    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const b = createFileSlots(db2 as LocalDb, ctx());
    const settled = await Promise.allSettled([files.createFolder("p1", "Race"), b.files.createFolder("p1", "race")]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    expect(settled.filter((s) => s.status === "rejected")).toHaveLength(1);
    db2.close();
  });

  it("remove returns an Undo deadline; undo restores; expired undo conflicts; sweep deletes bytes for good", async () => {
    const { files } = createFileSlots(db, ctx());
    const created = await files.upload("p1", { name: "a.txt", sizeBytes: 1, folderId: null, file: file("a.txt", "x") });
    const removal = await files.remove("p1", created.id);
    expect(removal).toMatchObject({ fileId: created.id, name: "a.txt", clockOffsetMs: 0, undoUntil: new Date(nowMs + FILE_UNDO_MS).toISOString() });
    const during = await files.list("p1");
    expect(during.files).toEqual([]);
    expect(during.removed).toHaveLength(1);
    await files.undoRemove("p1", removal);
    expect((await files.list("p1")).files).toHaveLength(1);

    const second = await files.remove("p1", created.id);
    // nothing to sweep inside the window
    expect(await sweepExpiredFileRemovals(db, ctx())).toEqual({ finalized: 0, freedBytes: 0, failed: [] });
    expect(await db.table("localFileBlobs").count()).toBe(1);
    nowMs += FILE_UNDO_MS + 1;
    expect(await rejection(files.undoRemove("p1", second))).toMatchObject({ code: "conflict" });
    const swept = await sweepExpiredFileRemovals(db, ctx());
    expect(swept).toEqual({ finalized: 1, freedBytes: 1, failed: [] });
    expect(await counts()).toMatchObject({ files: 0, blobs: 0, links: 0 });
    expect(await db.tombstones.get(created.id)).toMatchObject({ entityType: "file" });
    expect((await listOutbox(db)).map((o) => o.op)).toEqual(["create", "update", "update", "update", "delete"]);
    expect(await sweepExpiredFileRemovals(db, ctx())).toMatchObject({ finalized: 0 });
  });

  it("never deletes files that the user did not delete, however old", async () => {
    const { files } = createFileSlots(db, ctx());
    await files.upload("p1", { name: "a.txt", sizeBytes: 1, folderId: null, file: file("a.txt", "x") });
    nowMs += 365 * 24 * 3600 * 1000;
    expect(await sweepExpiredFileRemovals(db, ctx())).toMatchObject({ finalized: 0 });
    expect(await db.table("localFiles").count()).toBe(1);
  });

  it("cancel and retry are refused (an upload is never half-done)", async () => {
    const { files } = createFileSlots(db, ctx());
    expect(await rejection(files.cancel("p1", "x"))).toMatchObject({ code: "invalid" });
    expect(await rejection(files.retry("p1", "x"))).toMatchObject({ code: "invalid" });
  });
});

describe("task attachments", () => {
  it("uploads, lists, downloads, detaches (file stays) and removes with Undo for a Personal task", async () => {
    const { taskFiles } = createFileSlots(db, ctx());
    const a = await taskFiles.upload("t1", file("a.txt", "abc"));
    expect(a).toMatchObject({ name: "a.txt", mimeType: "text/plain", sizeBytes: 3, status: "ready" });
    expect(await taskFiles.list("t1")).toHaveLength(1);
    expect(await (await taskFiles.download(a.fileId)).text()).toBe("abc");
    expect((await listOutbox(db)).map((o) => [o.entityType, o.op])).toEqual([
      ["file", "create"],
      ["task-file-link", "create"],
    ]);
    await taskFiles.detach("t1", a.fileId);
    expect(await taskFiles.list("t1")).toEqual([]);
    expect(await db.table("localFiles").count()).toBe(1);
    expect(await rejection(taskFiles.detach("t1", a.fileId))).toMatchObject({ code: "not-found" });

    const b = await taskFiles.upload("t1", file("b.png", "img", "image/png"));
    await taskFiles.remove("t1", b.fileId);
    expect(await taskFiles.list("t1")).toEqual([]);
    nowMs += FILE_UNDO_MS + 1;
    await sweepExpiredFileRemovals(db, ctx());
    expect(await db.table("localFileBlobs").count()).toBe(1);
    expect(await db.table("localTaskFileLinks").count()).toBe(0);
    expect(await rejection(taskFiles.upload("missing", file("a.txt", "x")))).toMatchObject({ code: "not-found" });
    expect(await rejection(taskFiles.upload("t1", file("a.exe", "x", "application/octet-stream")))).toMatchObject({ code: "invalid" });
  });

  it("individual-Project task: Project gate applies", async () => {
    await db.table("projectTasks").put({ id: "pt1", projectId: "p1", updatedAt: 1 });
    await seedProject("p2", { status: "archived" });
    await db.table("projectTasks").put({ id: "pt2", projectId: "p2", updatedAt: 1 });
    const { taskFiles, files } = createFileSlots(db, ctx());
    const a = await taskFiles.upload("pt1", file("a.txt", "x"));
    expect(a.status).toBe("ready");
    const library = await files.list("p1");
    expect(library.files).toEqual([]);
    expect(await rejection(taskFiles.upload("pt2", file("a.txt", "x")))).toMatchObject({ code: "forbidden" });
    expect(await db.table("localFiles").count()).toBe(1);
  });
});

describe("descriptions", () => {
  it("backup description names every file table and the sha256 field", () => {
    const described = listFileTablesForBackup();
    expect(described.map((t) => t.table).sort()).toEqual(["localFileBlobs", "localFileFolders", "localFiles", "localTaskFileLinks", "localVoiceCaptures"]);
    expect(described.find((t) => t.holdsBytes)).toMatchObject({ table: "localFileBlobs", bytesField: "bytes", sha256Field: "sha256" });
    expect(Object.keys(FILE_TABLES)).toHaveLength(4);
  });
});
