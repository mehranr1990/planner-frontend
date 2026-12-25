import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryError } from "@/data/repositories";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createPanelServices } from "../../routes/screens/tasks-panels-seam";
import { createLocalTasksRepository } from "../tasks-repo";
import { createLocalTaskLabels } from "./labels-repo";
import { createLocalTaskRecurrences, createRecurrenceCoupling } from "./recurrence-repo";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";

let counter = 0;
let ids = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;
const opts = () => ({ today: () => TODAY, now: () => NOW, clock: () => 1_000 + ids, newId: () => `id-${++ids}` });

const tasksRepo = () => createLocalTasksRepository(db, { ...opts(), coupling: createRecurrenceCoupling(db) });
const labelsRepo = (d: LocalDb = db) => createLocalTaskLabels(d, opts());
const seriesRepo = (d: LocalDb = db, today = TODAY) => createLocalTaskRecurrences(d, { ...opts(), today: () => today });

beforeEach(async () => {
  counter += 1;
  ids = 0;
  db = await openLocalDb(`acct-recur-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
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

async function snapshotState() {
  return JSON.stringify({
    tasks: await db.table("tasks").toArray(),
    labels: await db.table("taskLabels").toArray(),
    series: await db.table("taskRecurrences").toArray(),
    outbox: await db.outbox.toArray(),
  });
}

async function failNextOutbox<T>(run: () => Promise<T>): Promise<unknown> {
  const spy = vi.spyOn(db.outbox, "add").mockImplementationOnce(() => Promise.reject(new Error("outbox down")) as never);
  const before = await snapshotState();
  const error = await rejection(run());
  spy.mockRestore();
  expect(await snapshotState()).toBe(before);
  return error;
}

// The recurrence series / occurrence tests live in recurrence-occurrences.test.ts.
describe("v3 tables", () => {
  it("declares the recurrence and label tables", () => {
    expect(db.tables.map((t) => t.name)).toEqual(expect.arrayContaining(["taskRecurrences", "taskRecurrenceOccurrences", "taskLabels", "taskLabelTombstones"]));
  });
});

describe("labels", () => {
  it("creates a label with one create op and links tasks that already carry the plain name", async () => {
    const tasks = tasksRepo();
    const plain = await tasks.create({ title: "a", labels: ["Home"] });
    await tasks.create({ title: "b", labels: ["Work"] });
    const before = (await listOutbox(db)).length;
    const label = await labelsRepo().create({ name: " Home ", color: "#AABBCC" });
    expect(label).toMatchObject({ name: "Home", color: "#aabbcc", archivedAt: null, revision: 1 });
    const ops = (await listOutbox(db)).slice(before);
    expect(ops.map((o) => [o.entityType, o.op])).toEqual([["taskLabel", "create"], ["task", "update"]]);
    expect(ops[1]!.entityId).toBe(plain.id);
    expect((await tasks.get(plain.id))!.labelDetails).toEqual([{ id: label.id, name: "Home", color: "#aabbcc", archivedAt: null }]);
  });

  it("rejects invalid or duplicate names and colors without writing", async () => {
    const labels = labelsRepo();
    await labels.create({ name: "Home" });
    const outbox = (await listOutbox(db)).length;
    for (const input of [{ name: "  " }, { name: "x", color: "red" }, { name: "home" }]) {
      expect(await rejection(labels.create(input))).toBeInstanceOf(RepositoryError);
    }
    expect((await listOutbox(db)).length).toBe(outbox);
    expect(((await rejection(labels.create({ name: "HOME" }))) as RepositoryError).code).toBe("conflict");
  });

  it("assign/unassign keep labels and labelDetails together, one update op each, and are idempotent", async () => {
    const tasks = tasksRepo();
    const labels = labelsRepo();
    const task = await tasks.create({ title: "t" });
    const label = await labels.create({ name: "Deep" });
    const assigned = await labels.assign(task.id, label.id);
    expect(assigned.labels).toEqual(["Deep"]);
    expect(assigned.labelDetails).toEqual([{ id: label.id, name: "Deep", color: null, archivedAt: null }]);
    const count = (await listOutbox(db)).length;
    await labels.assign(task.id, label.id);
    expect((await listOutbox(db)).length).toBe(count);
    const removed = await labels.unassign(task.id, label.id);
    expect(removed.labels).toBeUndefined();
    expect(removed.labelDetails).toBeUndefined();
    expect((await listOutbox(db)).length).toBe(count + 1);
  });

  it("rename, recolor and archive propagate to every tagged task in one transaction", async () => {
    const tasks = tasksRepo();
    const labels = labelsRepo();
    const a = await tasks.create({ title: "a" });
    const b = await tasks.create({ title: "b" });
    const c = await tasks.create({ title: "c" });
    const label = await labels.create({ name: "Old" });
    await labels.assign(a.id, label.id);
    await labels.assign(b.id, label.id);
    const before = (await listOutbox(db)).length;
    const renamed = await labels.update(label.id, { name: "New", color: "#112233" }, 1);
    expect(renamed.revision).toBe(2);
    const ops = (await listOutbox(db)).slice(before);
    expect(ops.map((o) => `${o.entityType}:${o.op}`).sort()).toEqual(["task:update", "task:update", "taskLabel:update"]);
    expect(ops.find((o) => o.entityType === "taskLabel")!.baseRev).toBe(1);
    for (const id of [a.id, b.id]) expect(await tasks.get(id)).toMatchObject({ labels: ["New"], labelDetails: [{ id: label.id, name: "New", color: "#112233" }] });
    expect((await tasks.get(c.id))!.labelDetails).toBeUndefined();

    await labels.update(label.id, { archived: true });
    expect((await tasks.get(a.id))!.labelDetails![0]!.archivedAt).toBe(NOW);
    expect((await tasks.get(a.id))!.labels).toEqual(["New"]); // archived labels stay on their tasks
    expect((await rejection(labels.assign(c.id, label.id))) as RepositoryError).toMatchObject({ code: "invalid" });
    const archivedOnly = await labels.list({ archived: true });
    expect(archivedOnly.items.map((l) => l.id)).toEqual([label.id]);
    expect((await labels.list({ archived: false })).items).toEqual([]);
    await labels.update(label.id, { archived: false });
    expect((await tasks.get(a.id))!.labelDetails![0]!.archivedAt).toBeNull();
  });

  it("remove strips the label from tasks, tombstones it and emits delete with baseRev", async () => {
    const tasks = tasksRepo();
    const labels = labelsRepo();
    const task = await tasks.create({ title: "t", labels: ["Keep"] });
    const label = await labels.create({ name: "Gone" });
    await labels.assign(task.id, label.id);
    const before = (await listOutbox(db)).length;
    await labels.remove(label.id, 1);
    expect(await tasks.get(task.id)).toMatchObject({ labels: ["Keep"] });
    expect((await tasks.get(task.id))!.labelDetails).toBeUndefined();
    expect(await db.table("taskLabels").get(label.id)).toBeUndefined();
    expect(await db.table("taskLabelTombstones").get(label.id)).toMatchObject({ rev: 1 });
    const ops = (await listOutbox(db)).slice(before);
    expect(ops.find((o) => o.entityType === "taskLabel")).toMatchObject({ op: "delete", baseRev: 1, entityId: label.id });
    expect(((await rejection(labels.get(label.id))) as RepositoryError).code).toBe("not-found");
  });

  it("a failing outbox write rolls back the label rows and the task rewrites", async () => {
    const tasks = tasksRepo();
    const labels = labelsRepo();
    const task = await tasks.create({ title: "t" });
    const label = await labels.create({ name: "L" });
    await labels.assign(task.id, label.id);
    expect(await failNextOutbox(() => labels.update(label.id, { name: "Renamed" }))).toBeDefined();
    expect(await failNextOutbox(() => labels.remove(label.id))).toBeDefined();
    expect((await labels.get(label.id)).name).toBe("L");
  });

  it("two connections: the second writer with a stale revision gets a conflict and changes nothing", async () => {
    const label = await labelsRepo().create({ name: "Race" });
    const db2 = new Dexie(dbNameFor(`acct-recur-${counter}`));
    applyMigrations(db2);
    await db2.open();
    await labelsRepo(db2 as unknown as LocalDb).update(label.id, { name: "First" }, 1);
    expect(((await rejection(labelsRepo().update(label.id, { name: "Second" }, 1))) as RepositoryError).code).toBe("conflict");
    expect((await labelsRepo().get(label.id)).name).toBe("First");
    db2.close();
  });
});

describe("panel services: labels (what LabelsPanel calls)", () => {
  it("filter by archived, If-Match revision, remove", async () => {
    const api = createPanelServices({ labels: labelsRepo(), recurrences: seriesRepo(), taskExists: async (id) => (await db.table("tasks").get(id)) !== undefined });
    const created = await api.labels.create({ body: { name: "A", color: "#000000" } });
    await api.labels.updateById({ path: { id: created.id }, header: { "If-Match": `"1"` }, body: { archived: true } });
    expect((await api.labels.getAll({ query: { archived: "false", limit: "100" } })).items).toEqual([]);
    const archived = await api.labels.getAll({ query: { archived: "true" } });
    expect(archived.items[0]).toMatchObject({ id: created.id, revision: 2 });
    expect(archived.items[0]!.archivedAt).not.toBeNull();
    expect(await rejection(api.labels.updateById({ path: { id: created.id }, header: { "If-Match": `"1"` }, body: { name: "B" } }))).toMatchObject({ code: "conflict" });
    await api.labels.removeById({ path: { id: created.id }, header: { "If-Match": `"2"` }, body: {} });
    expect((await api.labels.getAll({ query: {} })).items).toEqual([]);
  });
});
