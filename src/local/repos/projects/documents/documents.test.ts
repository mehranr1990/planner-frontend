import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../../db";
import { makeRepoContext } from "../../shared/context";
import { LOCAL_PERSON } from "../core/rows";
import { createProjectDocumentMethods, DOCUMENT_BODY_MAX } from "./index";

let counter = 0;
let ids = 0;
let tick = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;
const ctx = makeRepoContext({
  today: () => "2026-10-13",
  now: () => `2026-10-13T10:00:${String(tick).padStart(2, "0")}+03:30`,
  clock: () => (tick += 1) + 1_000,
  newId: () => `doc-${(ids += 1)}`,
});
const methods = (target: LocalDb = db) => createProjectDocumentMethods(target, ctx) as Required<ReturnType<typeof createProjectDocumentMethods>>;

beforeEach(async () => {
  counter += 1;
  ids = 0;
  tick = 0;
  db = await openLocalDb(`acct-docs-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
  const base = { rev: 1, updatedAt: 1, name: "N", key: "K", startDate: null, endDate: null, capacityHours: null };
  await db.table("projects").bulkPut([
    { id: "p1", status: "active", ...base },
    { id: "pa", status: "archived", ...base },
    { id: "ph", status: "active", held: { since: 1, reason: "became-collaborative" }, ...base },
    { id: "pd", status: "active", deletedAt: 5, ...base },
  ]);
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  throw new Error("expected a rejection");
};
const ops = async () => (await listOutbox(db)).map((op) => `${op.entityType}:${op.op}:${op.baseRev ?? "-"}`);
const state = async () => ({ docs: await db.table("projectDocuments").toArray(), versions: await db.table("projectDocumentVersions").toArray(), outbox: await listOutbox(db) });

describe("project documents", () => {
  it("creates a page: exact rows, version 1 and outbox without text", async () => {
    const created = await methods().createDocument("p1", { title: "  Plan ", body: "# Secret body" });
    expect(created).toMatchObject({ id: "doc-1", title: "Plan", body: "# Secret body", revision: 1, retired: false });
    const row = await db.table("projectDocuments").get("doc-1");
    expect(row).toMatchObject({ projectId: "p1", title: "Plan", version: 1, rev: 1, retiredAt: null });
    expect(await db.table("projectDocumentVersions").get("doc-1:1")).toMatchObject({ documentId: "doc-1", version: 1, body: "# Secret body", actorId: LOCAL_PERSON.id });
    expect(await ops()).toEqual(["projectDocument:create:-", "projectDocumentVersion:create:-"]);
    const queued = await listOutbox(db);
    const payloads = JSON.stringify(queued.map((op) => op.payload));
    expect(payloads).not.toContain("Secret");
    expect(payloads).not.toContain("Plan");
    expect(queued[0]!.payload).toMatchObject({ id: "doc-1", projectId: "p1", bodyChars: 13, titleChars: 4 });
    expect(await methods().documents("p1")).toHaveLength(1);
  });

  it("validates title and body size and writes nothing", async () => {
    const m = methods();
    expect(await code(m.createDocument("p1", { title: " ", body: "x" }))).toBe("invalid");
    expect(await code(m.createDocument("p1", { title: "a".repeat(301), body: "x" }))).toBe("invalid");
    expect(await code(m.createDocument("p1", { title: "t", body: "x".repeat(DOCUMENT_BODY_MAX + 1) }))).toBe("invalid");
    expect((await state()).docs).toEqual([]);
    expect(await ops()).toEqual([]);
  });

  it("save bumps rev + version with baseRev; a stale revision conflicts and writes nothing", async () => {
    const m = methods();
    const d = await m.createDocument("p1", { title: "A", body: "one" });
    const saved = await m.saveDocument("p1", d.id, { title: "A2", body: "two" }, 1);
    expect(saved.revision).toBe(2);
    expect(await ops()).toEqual(["projectDocument:create:-", "projectDocumentVersion:create:-", "projectDocument:update:1", "projectDocumentVersion:create:-"]);
    const before = await state();
    expect(await code(m.saveDocument("p1", d.id, { title: "A3", body: "three" }, 1))).toBe("conflict");
    expect(await state()).toEqual(before);
    expect((await m.documentVersions("p1", d.id)).map((v) => [v.version, v.body, v.actor?.id])).toEqual([
      [2, "two", LOCAL_PERSON.id],
      [1, "one", LOCAL_PERSON.id],
    ]);
  });

  it("restoring an old version is a save of its text: a new version, history kept", async () => {
    const m = methods();
    const d = await m.createDocument("p1", { title: "A", body: "one" });
    await m.saveDocument("p1", d.id, { title: "A", body: "two" }, 1);
    const old = (await m.documentVersions("p1", d.id)).find((v) => v.version === 1)!;
    const restored = await m.saveDocument("p1", d.id, { title: old.title, body: old.body }, 2);
    expect(restored).toMatchObject({ body: "one", revision: 3 });
    expect((await m.documentVersions("p1", d.id)).map((v) => [v.version, v.body])).toEqual([
      [3, "one"],
      [2, "two"],
      [1, "one"],
    ]);
  });

  it("retire hides the page from the list, keeps it by id, refuses stale/second retire and saves", async () => {
    const m = methods();
    const d = await m.createDocument("p1", { title: "A", body: "x" });
    expect(await code(m.retireDocument("p1", d.id, 9))).toBe("conflict");
    await m.retireDocument("p1", d.id, 1);
    expect(await m.documents("p1")).toEqual([]);
    expect(await m.document("p1", d.id)).toMatchObject({ retired: true, revision: 2 });
    expect((await ops()).slice(-1)).toEqual(["projectDocument:update:1"]);
    expect(await code(m.saveDocument("p1", d.id, { title: "A", body: "y" }, 2))).toBe("invalid");
    expect(await code(m.retireDocument("p1", d.id, 2))).toBe("not-found");
  });

  it("does not leak a page through another Project", async () => {
    const m = methods();
    const d = await m.createDocument("p1", { title: "A", body: "x" });
    expect(await code(m.document("pa", d.id))).toBe("not-found");
    expect(await code(m.documentVersions("pa", d.id))).toBe("not-found");
  });

  it("rolls back rows and ops when a later write fails", async () => {
    const m = methods();
    const d = await m.createDocument("p1", { title: "A", body: "one" });
    const before = await state();
    vi.spyOn(db.table("projectDocumentVersions"), "add").mockRejectedValueOnce(new Error("disk full"));
    await expect(m.saveDocument("p1", d.id, { title: "A", body: "two" }, 1)).rejects.toThrow();
    expect(await state()).toEqual(before);
  });

  it("two connections saving the same revision: one wins, the other conflicts", async () => {
    const db2 = new Dexie(dbNameFor(`acct-docs-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const one = methods();
    const two = methods(db2 as unknown as LocalDb);
    const d = await one.createDocument("p1", { title: "A", body: "x" });
    const results = await Promise.allSettled([one.saveDocument("p1", d.id, { title: "A", body: "one" }, 1), two.saveDocument("p1", d.id, { title: "A", body: "two" }, 1)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason.code).toBe("conflict");
    expect(await db.table("projectDocumentVersions").count()).toBe(2);
    expect((await db.table("projectDocuments").get(d.id)).rev).toBe(2);
    db2.close();
  });

  it("archived, held and deleted Projects refuse writes; deleted is not readable", async () => {
    const m = methods();
    const d = await m.createDocument("p1", { title: "A", body: "x" });
    expect(await code(m.createDocument("pa", { title: "A", body: "x" }))).toBe("forbidden");
    expect(await code(m.createDocument("ph", { title: "A", body: "x" }))).toBe("forbidden");
    expect(await code(m.createDocument("pd", { title: "A", body: "x" }))).toBe("not-found");
    const before = await state();
    await db.table("projects").update("p1", { status: "archived" });
    expect(await code(m.saveDocument("p1", d.id, { title: "A", body: "y" }, 1))).toBe("forbidden");
    expect(await code(m.retireDocument("p1", d.id, 1))).toBe("forbidden");
    expect(await m.documents("p1")).toHaveLength(1);
    await db.table("projects").update("p1", { deletedAt: 9 });
    expect(await code(m.documents("p1"))).toBe("not-found");
    expect(await code(m.document("p1", d.id))).toBe("not-found");
    expect(await state()).toEqual(before);
  });
});
