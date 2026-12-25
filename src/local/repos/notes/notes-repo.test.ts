import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, writeAtomic, type LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import { makeRepoContext } from "../shared/context";
import { createLocalPersonalGap } from "../../routes/screens/notes-personal-gap";
import { createLocalNotesRepository, createNoteInTx, notesWriteTables, unwrapRepositoryError, type FolderDto, type LocalNotesRepository } from "./index";

const SECRET = "SECRET-SENTINEL-4410";
let counter = 0;
let profile: string;
let db: LocalDb;
let tick: number;
let ids: number;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const ctx = () =>
  makeRepoContext({
    today: () => "2026-10-13",
    now: () => `2026-10-13T10:00:${String(tick++).padStart(2, "0")}+03:30`,
    clock: () => 1_700_000_000_000 + tick,
    newId: () => `00000000-0000-4000-8000-${String(ids++).padStart(12, "0")}`,
  });
const body = (title: string, content = "") => ({ title, content: { format: "MARKDOWN" as const, version: 1 as const, content } });
const match = (rev: number) => ({ "If-Match": `"${rev}"` });

let repo: LocalNotesRepository;

beforeEach(async () => {
  counter += 1;
  profile = `acct-notes-${counter}`;
  db = await openLocalDb(profile);
  tick = 0;
  ids = 1;
  repo = createLocalNotesRepository(db, ctx());
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

const status = (error: unknown) => (error instanceof ApiHttpError ? error.status : undefined);

describe("notes", () => {
  // Minimal rows: the note rules only check that the task / goal exists (Backend tx.task / goals.require).
  const seedTask = (id: string) => db.table("tasks").put({ id });
  const seedGoal = (id: string) => db.table("captureGoals").put({ id });
  const noteCount = () => db.table("notesNotes").count();

  it("creates a note (rev 1, one create op), reads it, lists ACTIVE notes oldest first (Backend notes.repository.ts:188) with pages", async () => {
    const a = await repo.notes.create({ body: body("First", "alpha") });
    const b = await repo.notes.create({ body: body("Second", "beta") });
    expect(a).toMatchObject({ revision: 1, state: "ACTIVE", folderId: null, taskId: null, goalId: null, title: "First", content: { content: "alpha" } });
    expect((await repo.notes.getById({ path: { id: a.id } })).title).toBe("First");
    const listed = await repo.notes.getAll();
    expect(listed.items.map((n) => n.title)).toEqual(["First", "Second"]);
    expect(listed.nextCursor).toBeNull();
    const first = await repo.notes.getAll({ query: { limit: "1" } });
    expect(first.items.map((n) => n.id)).toEqual([a.id]);
    expect((await repo.notes.getAll({ query: { limit: "1", cursor: first.nextCursor! } })).items.map((n) => n.id)).toEqual([b.id]);
    expect((await listOutbox(db)).map((op) => [op.entityType, op.op, op.payload])).toEqual([
      ["note", "create", { id: a.id, rev: 1 }],
      ["note", "create", { id: b.id, rev: 1 }],
    ]);
  });

  it("rejects invalid creates with the Backend statuses and writes nothing", async () => {
    const folder = await repo.folders.create({ body: { title: "F" } });
    await repo.folders.removeById({ path: { id: folder.id }, header: match(1) });
    await seedTask("t-live");
    const before = (await listOutbox(db)).length;
    const cases: Array<[unknown, number]> = [
      [body("  "), 400],
      [body("x".repeat(301)), 400],
      [body("ok", "c".repeat(50001)), 400],
      [body("ok", "has <script>alert(1)</script> html"), 400], // writing.ts:23-27 restricted Markdown
      [body("ok", "[x](javascript:alert(1))"), 400],
      [body("ok", "bad \u0007 control"), 400],
      [{ ...body("ok"), extra: 1 }, 400], // strict object
      [{ ...body("ok"), folderId: "missing" }, 404], // tx.folder -> NotFound (notes.repository.ts:105-109)
      [{ ...body("ok"), folderId: folder.id }, 400], // archived folder (notes.service.ts:30-34)
      [{ ...body("ok"), taskId: "no-task" }, 404], // tx.task (notes.repository.ts:267-270)
      [{ ...body("ok"), goalId: "no-goal" }, 404], // goals.require (personal-goals.repository.ts:13-25)
    ];
    for (const [input, expected] of cases) expect(status(await rejection(repo.notes.create({ body: input as never })))).toBe(expected);
    expect(await noteCount()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(before);
  });

  it("links a note to a task and a goal (existence checked inside the transaction) and filters by them", async () => {
    await seedTask("t1");
    await seedGoal("g1");
    const linked = await repo.notes.create({ body: { ...body("Linked", "x"), taskId: "t1", goalId: "g1" } });
    const plain = await repo.notes.create({ body: body("Plain") });
    expect(linked).toMatchObject({ taskId: "t1", goalId: "g1" });
    expect((await repo.notes.getAll({ query: { taskId: "t1" } })).items.map((n) => n.id)).toEqual([linked.id]);
    expect((await repo.notes.getAll({ query: { goalId: "g1" } })).items.map((n) => n.id)).toEqual([linked.id]);
    expect(status(await rejection(repo.notes.getAll({ query: { taskId: "ghost" } })))).toBe(404); // notes.repository.ts:171
    expect(status(await rejection(repo.notes.getAll({ query: { goalId: "ghost" } })))).toBe(404);
    expect(status(await rejection(repo.notes.getAll({ query: { folderId: "ghost" } })))).toBe(404);
    // A removed task keeps its tombstone: the Backend lists with allowDeleted (notes.repository.ts:171).
    await db.table("tasks").delete("t1");
    await db.table("tombstones").put({ id: "t1", entityType: "task", deletedAt: 1, updatedAt: 1, rev: 2 });
    expect((await repo.notes.getAll({ query: { taskId: "t1" } })).items.map((n) => n.id)).toEqual([linked.id]);
    // Re-pointing at a task that is gone is a 404, an unchanged link is not re-checked (service.ts:35-36).
    expect(status(await rejection(repo.notes.updateById({ path: { id: plain.id }, header: match(1), body: { taskId: "t1" } })))).toBe(404);
    const kept = await repo.notes.updateById({ path: { id: linked.id }, header: match(1), body: { title: "Linked 2", taskId: "t1" } });
    expect(kept).toMatchObject({ revision: 2, taskId: "t1", goalId: "g1" });
    await seedTask("t2");
    const moved = await repo.notes.updateById({ path: { id: linked.id }, header: match(2), body: { taskId: "t2", goalId: null } });
    expect(moved).toMatchObject({ taskId: "t2", goalId: null });
    expect((await listOutbox(db)).map((op) => [op.entityType, op.op, op.baseRev])).toEqual([
      ["note", "create", undefined],
      ["note", "create", undefined],
      ["note", "update", 1],
      ["note", "update", 2],
    ]);
  });

  it("content search is client-side: the list declares no text parameter, extra query keys never filter", async () => {
    await repo.notes.create({ body: body("Alpha", "needle") });
    await repo.notes.create({ body: body("Beta", "hay") });
    // openapi GET /api/v1/notes: cursor, limit, state, folderId, taskId, goalId only; the screen filters loaded pages (notes-screen.tsx:41).
    const all = await repo.notes.getAll({ query: { q: "needle" } as never });
    expect(all.items.map((n) => n.title)).toEqual(["Alpha", "Beta"]);
  });

  it("updates with If-Match, answers 409 for a stale revision, 404 for a missing note and 400 for an empty / unknown patch", async () => {
    const note = await repo.notes.create({ body: body("Draft", "v1") });
    const v2 = await repo.notes.updateById({ path: { id: note.id }, header: match(1), body: { title: " Draft 2 ", content: { format: "MARKDOWN", version: 1, content: "v2" } } });
    expect(v2).toMatchObject({ revision: 2, title: "Draft 2", previousRevisionId: note.revisionId, current: true });
    expect(status(await rejection(repo.notes.updateById({ path: { id: note.id }, header: match(1), body: { title: "stale" } })))).toBe(409);
    expect(status(await rejection(repo.notes.updateById({ path: { id: "nope" }, header: match(1), body: { title: "x" } })))).toBe(404);
    expect(status(await rejection(repo.notes.updateById({ path: { id: note.id }, body: { title: "no header" } })))).toBe(400);
    expect(status(await rejection(repo.notes.updateById({ path: { id: note.id }, header: match(2), body: {} })))).toBe(400);
    expect(status(await rejection(repo.notes.updateById({ path: { id: note.id }, header: match(2), body: { nope: 1 } as never })))).toBe(400);
    const ops = await listOutbox(db);
    expect(ops.map((op) => [op.op, op.baseRev, op.payload])).toEqual([
      ["create", undefined, { id: note.id, rev: 1 }],
      ["update", 1, { id: note.id, rev: 2 }],
    ]);
  });

  it("history lists EVERY revision ascending including the current one, like the Backend (notes.repository.ts:193-217)", async () => {
    const note = await repo.notes.create({ body: body("H", "v1") });
    await repo.notes.updateById({ path: { id: note.id }, header: match(1), body: { content: { format: "MARKDOWN", version: 1, content: "v2" } } });
    await repo.notes.updateById({ path: { id: note.id }, header: match(2), body: { content: { format: "MARKDOWN", version: 1, content: "v3" } } });
    const history = await repo.notes.getByIdHistory({ path: { id: note.id } });
    expect(history.items.map((n) => [n.revision, n.current, n.content.content])).toEqual([
      [1, false, "v1"],
      [2, false, "v2"],
      [3, true, "v3"],
    ]);
    expect(history.items.map((n) => n.revisionId)).toEqual([`${note.id}:1`, `${note.id}:2`, `${note.id}:3`]);
    const paged = await repo.notes.getByIdHistory({ path: { id: note.id }, query: { limit: "2" } });
    expect(paged.items).toHaveLength(2);
    expect((await repo.notes.getByIdHistory({ path: { id: note.id }, query: { limit: "2", cursor: paged.nextCursor! } })).items.map((n) => n.revision)).toEqual([3]);
    expect(status(await rejection(repo.notes.getByIdHistory({ path: { id: "ghost" } })))).toBe(404);
  });

  it("DELETE appends a DELETED revision (notes.controller.ts:494-511): off every default list, 404 unless includeDeleted, restorable only with state ACTIVE", async () => {
    const note = await repo.notes.create({ body: body("Old", "keep me") });
    const removed = await repo.notes.removeById({ path: { id: note.id }, header: match(1), body: {} });
    expect(removed).toMatchObject({ state: "DELETED", revision: 2 });
    expect((await repo.notes.getAll()).items).toEqual([]);
    expect((await repo.notes.getAll({ query: { state: "ARCHIVED" } })).items).toEqual([]);
    expect((await repo.notes.getAll({ query: { state: "DELETED" } })).items.map((n) => n.id)).toEqual([note.id]);
    expect(status(await rejection(repo.notes.getById({ path: { id: note.id } })))).toBe(404); // notes.service.ts:53-54
    expect((await repo.notes.getById({ path: { id: note.id }, query: { includeDeleted: "true" } })).content.content).toBe("keep me");
    expect(status(await rejection(repo.notes.updateById({ path: { id: note.id }, header: match(2), body: { title: "x" } })))).toBe(409); // service.ts:71
    expect(status(await rejection(repo.notes.removeById({ path: { id: note.id }, header: match(2), body: {} })))).toBe(409);
    const restored = await repo.notes.updateById({ path: { id: note.id }, header: match(2), body: { state: "ACTIVE" } });
    expect(restored).toMatchObject({ state: "ACTIVE", revision: 3, content: { content: "keep me" } });
    expect((await repo.notes.getAll()).items).toHaveLength(1);
    expect((await repo.notes.getByIdHistory({ path: { id: note.id } })).items.map((n) => [n.revision, n.state])).toEqual([[1, "ACTIVE"], [2, "DELETED"], [3, "ACTIVE"]]);
    expect((await listOutbox(db)).map((op) => [op.op, op.baseRev])).toEqual([["create", undefined], ["delete", 1], ["update", 2]]);
  });

  it("ARCHIVED is a state a PATCH can set; an archived note stays editable and lists under state=ARCHIVED", async () => {
    const note = await repo.notes.create({ body: body("A") });
    const archived = await repo.notes.updateById({ path: { id: note.id }, header: match(1), body: { state: "ARCHIVED" } });
    expect(archived.state).toBe("ARCHIVED");
    expect((await repo.notes.getAll({ query: { state: "ARCHIVED" } })).items).toHaveLength(1);
    expect((await repo.notes.updateById({ path: { id: note.id }, header: match(2), body: { title: "A2" } })).title).toBe("A2"); // allowed, service.ts:71 only blocks DELETED
  });

  it("moves a note into a folder and filters by it; only a CHANGED folder is validated (service.ts:30-34)", async () => {
    const folder = await repo.folders.create({ body: { title: "Work" } });
    const note = await repo.notes.create({ body: { ...body("In folder"), folderId: folder.id } });
    await repo.notes.create({ body: body("Loose") });
    expect((await repo.notes.getAll({ query: { folderId: folder.id } })).items.map((n) => n.id)).toEqual([note.id]);
    // The screen resends folderId on every autosave: archiving the folder must not break saving its notes.
    await repo.folders.removeById({ path: { id: folder.id }, header: match(1), body: {} });
    const saved = await repo.notes.updateById({ path: { id: note.id }, header: match(1), body: { title: "Still saves", folderId: folder.id } });
    expect(saved).toMatchObject({ revision: 2, folderId: folder.id });
    expect(status(await rejection(repo.notes.updateById({ path: { id: note.id }, header: match(2), body: { folderId: "ghost" } })))).toBe(404);
    const second = await repo.folders.create({ body: { title: "Second" } });
    await repo.folders.removeById({ path: { id: second.id }, header: match(1), body: {} });
    expect(status(await rejection(repo.notes.updateById({ path: { id: note.id }, header: match(2), body: { folderId: second.id } })))).toBe(400);
    const moved = await repo.notes.updateById({ path: { id: note.id }, header: match(2), body: { folderId: null } });
    expect(moved.folderId).toBeNull();
  });

  it("two connections: an update racing a stale If-Match loses with 409 and writes once", async () => {
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const other = createLocalNotesRepository(db2 as unknown as LocalDb, ctx());
    const note = await repo.notes.create({ body: body("Race", "base") });
    const results = await Promise.allSettled([
      repo.notes.updateById({ path: { id: note.id }, header: match(1), body: { title: "tab one" } }),
      other.notes.updateById({ path: { id: note.id }, header: match(1), body: { title: "tab two" } }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(status(lost.reason)).toBe(409);
    expect((await repo.notes.getById({ path: { id: note.id } })).revision).toBe(2);
    expect((await listOutbox(db)).filter((op) => op.op === "update")).toHaveLength(1);
    db2.close();
  });

  it("rollback: an outbox failure or a throw after the first write leaves rows and outbox unchanged", async () => {
    const note = await repo.notes.create({ body: body("Stay", "intact") });
    const before = { rows: await db.table("notesNotes").toArray(), ops: await listOutbox(db), revisions: await db.table("notesRevisions").count() };
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("outbox broken"));
    await rejection(repo.notes.updateById({ path: { id: note.id }, header: match(1), body: { title: "lost" } }));
    vi.spyOn(db.table("notesNotes"), "put").mockRejectedValueOnce(new Error("write failed")); // after the revision row was written
    await rejection(repo.notes.updateById({ path: { id: note.id }, header: match(1), body: { title: "lost too" } }));
    expect(await db.table("notesNotes").toArray()).toEqual(before.rows);
    expect(await listOutbox(db)).toEqual(before.ops);
    expect(await db.table("notesRevisions").count()).toBe(before.revisions);
  });

  it("private text never reaches errors, console or the outbox", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    const errors: unknown[] = [];
    errors.push(await rejection(repo.notes.create({ body: { ...body(SECRET, SECRET), folderId: "missing" } })));
    errors.push(await rejection(repo.notes.create({ body: body("  ", SECRET) })));
    errors.push(await rejection(repo.notes.updateById({ path: { id: "missing" }, header: match(1), body: { title: SECRET, content: { format: "MARKDOWN", version: 1, content: SECRET } } })));
    const note = await repo.notes.create({ body: body("t", SECRET) });
    errors.push(await rejection(repo.notes.updateById({ path: { id: note.id }, header: match(7), body: { title: SECRET } })));
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("quota"));
    errors.push(await rejection(repo.notes.updateById({ path: { id: note.id }, header: match(1), body: { title: SECRET } })));
    for (const error of errors) expect(`${String(error)}|${(error as Error).message}|${String((error as Error).cause ?? "")}`).not.toContain(SECRET);
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(await listOutbox(db))).not.toContain(SECRET);
  });
});

describe("folders", () => {
  it("creates nested folders, renames, moves and archives with If-Match and one op each", async () => {
    const root = await repo.folders.create({ body: { title: " Root " } });
    const child = await repo.folders.create({ body: { title: "Child", parentId: root.id } });
    expect(root).toMatchObject({ title: "Root", parentId: null, state: "ACTIVE", revision: 1 });
    expect(child.parentId).toBe(root.id);
    const renamed = await repo.folders.updateById({ path: { id: child.id }, header: match(1), body: { title: "Kid", parentId: null } });
    expect(renamed).toMatchObject({ title: "Kid", parentId: null, revision: 2 });
    expect(status(await rejection(repo.folders.updateById({ path: { id: child.id }, header: match(1), body: { title: "stale" } })))).toBe(409);
    const archived = await repo.folders.removeById({ path: { id: root.id }, header: match(1), body: {} });
    expect(archived.state).toBe("ARCHIVED");
    expect((await repo.folders.getAll()).items.map((f) => f.state).sort()).toEqual(["ACTIVE", "ARCHIVED"]);
    expect((await listOutbox(db)).map((op) => [op.entityType, op.op, op.baseRev])).toEqual([
      ["noteFolder", "create", undefined],
      ["noteFolder", "create", undefined],
      ["noteFolder", "update", 1],
      ["noteFolder", "delete", 1],
    ]);
  });

  it("refuses a move that would create a cycle, an unknown parent and a blank title", async () => {
    const a = await repo.folders.create({ body: { title: "A" } });
    const b = await repo.folders.create({ body: { title: "B", parentId: a.id } });
    const c = await repo.folders.create({ body: { title: "C", parentId: b.id } });
    expect(status(await rejection(repo.folders.updateById({ path: { id: a.id }, header: match(1), body: { parentId: c.id } })))).toBe(400);
    expect(status(await rejection(repo.folders.updateById({ path: { id: a.id }, header: match(1), body: { parentId: a.id } })))).toBe(400);
    expect(status(await rejection(repo.folders.create({ body: { title: "X", parentId: "ghost" } })))).toBe(404); // tx.folder -> NotFound (notes.service.ts:114)
    expect(status(await rejection(repo.folders.create({ body: { title: " " } })))).toBe(400);
    expect(status(await rejection(repo.folders.getById({ path: { id: "ghost" } })))).toBe(404);
    expect((await repo.folders.getById({ path: { id: a.id } })).revision).toBe(1);
  });

  it("archive semantics (notes.controller.ts:584-601, notes.service.ts:127-152): nothing cascades, the folder stays listed, can be renamed / restored, archiving twice is allowed", async () => {
    const parent = await repo.folders.create({ body: { title: "Parent" } });
    const child = await repo.folders.create({ body: { title: "Child", parentId: parent.id } });
    const note = await repo.notes.create({ body: { ...body("Inside", "text"), folderId: parent.id } });
    const archived = await repo.folders.removeById({ path: { id: parent.id }, header: match(1), body: {} });
    expect(archived).toMatchObject({ state: "ARCHIVED", revision: 2 });
    // No cascade: the note keeps its folder and stays ACTIVE, the child folder stays ACTIVE and attached.
    expect(await repo.notes.getById({ path: { id: note.id } })).toMatchObject({ folderId: parent.id, state: "ACTIVE" });
    expect((await repo.notes.getAll({ query: { folderId: parent.id } })).items.map((n) => n.id)).toEqual([note.id]); // filtering by an archived folder still works (repository.ts:170)
    expect(await repo.folders.getById({ path: { id: child.id } })).toMatchObject({ state: "ACTIVE", parentId: parent.id });
    // Listing returns archived folders too (repository.ts:110-122); the screen filters ACTIVE ones itself.
    expect((await repo.folders.getAll()).items.map((f) => [f.title, f.state])).toEqual([["Parent", "ARCHIVED"], ["Child", "ACTIVE"]]);
    // Edits on an archived folder are allowed; a new child cannot be attached to it (service.ts:114-116).
    expect((await repo.folders.updateById({ path: { id: parent.id }, header: match(2), body: { title: "Renamed" } })).title).toBe("Renamed");
    expect(status(await rejection(repo.folders.create({ body: { title: "Late", parentId: parent.id } })))).toBe(400);
    const again = await repo.folders.removeById({ path: { id: parent.id }, header: match(3), body: {} });
    expect(again).toMatchObject({ state: "ARCHIVED", revision: 4 });
    // Restore = PATCH state ACTIVE (NoteFolderPatchSchema, writing.ts:53-57).
    const restored = await repo.folders.updateById({ path: { id: parent.id }, header: match(4), body: { state: "ACTIVE" } });
    expect(restored).toMatchObject({ state: "ACTIVE", revision: 5, title: "Renamed" });
    expect((await repo.folders.create({ body: { title: "Now fine", parentId: parent.id } })).parentId).toBe(parent.id);
    expect((await listOutbox(db)).filter((op) => op.entityId === parent.id).map((op) => [op.op, op.baseRev, op.payload])).toEqual([
      ["create", undefined, { id: parent.id, rev: 1 }],
      ["delete", 1, { id: parent.id, rev: 2, state: "ARCHIVED" }],
      ["update", 2, { id: parent.id, rev: 3 }],
      ["delete", 3, { id: parent.id, rev: 4, state: "ARCHIVED" }],
      ["update", 4, { id: parent.id, rev: 5 }],
    ]);
  });

  it("enforces the Backend folder tree rules: depth 5 (domain/folders.ts), 1000 folders, position 0-9999, strict bodies", async () => {
    let parentId: string | null = null;
    const ids: string[] = [];
    for (let level = 0; level < 5; level++) {
      const made: FolderDto = await repo.folders.create({ body: { title: `L${level}`, parentId } });
      ids.push(made.id);
      parentId = made.id;
    }
    expect(status(await rejection(repo.folders.create({ body: { title: "L5", parentId } })))).toBe(400); // sixth level
    const loose = await repo.folders.create({ body: { title: "Loose" } });
    expect(loose.position).toBe(0); // default position is 0 (writing.ts:50)
    // Moving the root (with its subtree) under another folder would exceed the depth.
    expect(status(await rejection(repo.folders.updateById({ path: { id: ids[0]! }, header: match(1), body: { parentId: loose.id } })))).toBe(400);
    expect((await repo.folders.updateById({ path: { id: loose.id }, header: match(1), body: { parentId: ids[1]!, position: 9999 } })).position).toBe(9999);
    expect(status(await rejection(repo.folders.create({ body: { title: "P", position: 10000 } })))).toBe(400);
    expect(status(await rejection(repo.folders.create({ body: { title: "P", extra: 1 } as never })))).toBe(400);
    expect(status(await rejection(repo.folders.updateById({ path: { id: loose.id }, header: match(2), body: {} })))).toBe(400);
    const existing = await db.table("notesFolders").count();
    const rows = Array.from({ length: 1000 - existing }, (_, i) => ({
      id: `bulk-${i}`,
      rev: 1,
      updatedAt: 1,
      folder: { id: `bulk-${i}`, spaceId: "local", createdByUserId: "local", revision: 1, createdAt: "2026-01-01T00:00:00+03:30", updatedAt: "2026-01-01T00:00:00+03:30", title: "b", parentId: null, position: 0, state: "ACTIVE" },
    }));
    await db.table("notesFolders").bulkAdd(rows);
    expect(await db.table("notesFolders").count()).toBe(1000);
    expect(status(await rejection(repo.folders.create({ body: { title: "one too many" } })))).toBe(400); // notes.service.ts:111
  });
});

describe("createNoteInTx (lane C)", () => {
  it("creates inside the caller's transaction and rolls back with it", async () => {
    const c = ctx();
    const made = await writeAtomic(db, notesWriteTables(db), (_tx, emit) => createNoteInTx(db, c, body("From capture", "text"), emit));
    expect(made).toMatchObject({ title: "From capture", revision: 1 });
    await rejection(
      writeAtomic(db, notesWriteTables(db), async (_tx, emit) => {
        await createNoteInTx(db, c, body("Doomed"), emit);
        throw new Error("caller failed");
      }),
    );
    expect((await repo.notes.getAll()).items.map((n) => n.title)).toEqual(["From capture"]);
    expect(await listOutbox(db)).toHaveLength(1);
  });

  it("checks taskId / goalId inside the transaction (a caller that already lists the tasks table is fine) and writes nothing on a miss", async () => {
    await db.table("tasks").put({ id: "t1" });
    await db.table("captureGoals").put({ id: "g1" });
    const c = ctx();
    const tables = [db.table("tasks"), ...notesWriteTables(db)]; // lane C's list already contains tasks
    const made = await writeAtomic(db, tables, (_tx, emit) => createNoteInTx(db, c, { ...body("Linked"), taskId: "t1", goalId: "g1" }, emit));
    expect(made).toMatchObject({ taskId: "t1", goalId: "g1" });
    const miss = await rejection(writeAtomic(db, tables, (_tx, emit) => createNoteInTx(db, c, { ...body("Nope"), taskId: "ghost" }, emit)));
    expect(unwrapRepositoryError(miss)).toMatchObject({ code: "not-found" });
    const archivedFolder = await repo.folders.create({ body: { title: "F" } });
    await repo.folders.removeById({ path: { id: archivedFolder.id }, header: match(1), body: {} });
    const refused = await rejection(writeAtomic(db, tables, (_tx, emit) => createNoteInTx(db, c, { ...body("Nope 2"), folderId: archivedFolder.id }, emit)));
    expect(unwrapRepositoryError(refused)).toMatchObject({ code: "invalid" });
    expect((await repo.notes.getAll()).items.map((n) => n.title)).toEqual(["Linked"]);
    expect((await listOutbox(db)).filter((op) => op.entityType === "note")).toHaveLength(1);
  });
});

describe("local personalGap seam", () => {
  it("serves notes and folders for real and refuses every other resource", async () => {
    const gap = createLocalPersonalGap(db, ctx());
    const note = await gap.notes.create({ header: { Origin: "local", "Idempotency-Key": "k" }, body: body("Via seam") } as never);
    expect((await gap.notes.getById({ path: { id: note.id } } as never)).title).toBe("Via seam");
    await expect((gap as unknown as { search: { personal(): Promise<unknown> } }).search.personal()).rejects.toBeInstanceOf(LocalUnavailableError);
    await expect((gap as unknown as { journal: { getAll(): Promise<unknown> } }).journal.getAll()).rejects.toBeInstanceOf(LocalUnavailableError);
  });
});
