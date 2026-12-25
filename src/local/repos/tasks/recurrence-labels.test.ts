import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryError } from "@/data/repositories";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../db";
import type { RecurrenceDefinition } from "../../rules/recurrence";
import { createPanelServices } from "../../routes/screens/tasks-panels-seam";
import { createLocalTasksRepository } from "../tasks-repo";
import { createLocalTaskLabels } from "./labels-repo";
import { createLocalTaskRecurrences, createRecurrenceCoupling, occurrenceId } from "./recurrence-repo";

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

const daily: RecurrenceDefinition = { version: 1, startDate: "2026-10-01", endDate: null, localTime: "09:00", timezone: "Asia/Tehran", rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] };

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

describe("v3 tables", () => {
  it("declares the recurrence and label tables", () => {
    expect(db.tables.map((t) => t.name)).toEqual(expect.arrayContaining(["taskRecurrences", "taskLabels", "taskLabelTombstones"]));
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

describe("recurrence series", () => {
  it("creates a series, flags the master task and writes exactly a series create op and a task update op", async () => {
    const tasks = tasksRepo();
    const task = await tasks.create({ title: "water plants" });
    const before = (await listOutbox(db)).length;
    const series = await seriesRepo().create({ taskId: task.id, definition: daily });
    expect(series).toMatchObject({ masterTaskId: task.id, revision: 1, retiredAt: null });
    expect(await tasks.get(task.id)).toMatchObject({ recurring: true, recurrenceSeriesId: series.id });
    const ops = (await listOutbox(db)).slice(before);
    expect(ops.map((o) => `${o.entityType}:${o.op}`)).toEqual(["taskRecurrence:create", "task:update"]);
    expect(ops[0]!.payload).toMatchObject({ id: series.id, taskId: task.id, rule: daily, exceptions: {} });
    expect(((await rejection(seriesRepo().create({ taskId: task.id, definition: daily }))) as RepositoryError).code).toBe("conflict");
  });

  it("validates the definition and the task before writing", async () => {
    const task = await tasksRepo().create({ title: "t" });
    const outbox = (await listOutbox(db)).length;
    const bad = [
      { ...daily, localTime: "24:00" },
      { ...daily, timezone: "Not/AZone" },
      { ...daily, endDate: "2026-09-01" },
      { ...daily, rule: { kind: "WEEKDAYS", interval: 1, weekdays: [] } },
      { ...daily, rule: { kind: "YEARLY", interval: 1, month: 2, day: 30 } },
      { ...daily, extra: 1 },
    ];
    for (const definition of bad) expect(((await rejection(seriesRepo().create({ taskId: task.id, definition: definition as never }))) as RepositoryError).code).toBe("invalid");
    expect(((await rejection(seriesRepo().create({ taskId: "missing", definition: daily }))) as RepositoryError).code).toBe("not-found");
    expect((await listOutbox(db)).length).toBe(outbox);
  });

  it("lists occurrences from the rule, in a window around today, with paging", async () => {
    const task = await tasksRepo().create({ title: "t" });
    const series = await seriesRepo().create({ taskId: task.id, definition: daily });
    const first = await seriesRepo().listOccurrences(series.id, { limit: 5 });
    expect(first.items.map((o) => o.localDate)).toEqual(["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05"]);
    expect(first.items[0]).toMatchObject({ id: occurrenceId(series.id, "2026-10-01"), taskId: task.id, state: "PENDING", localTime: "09:00", scheduledAt: "2026-10-01T05:30:00.000Z" });
    expect(first.nextCursor).toBe("2026-10-06");
    const next = await seriesRepo().listOccurrences(series.id, { limit: 2, cursor: first.nextCursor! });
    expect(next.items.map((o) => o.localDate)).toEqual(["2026-10-06", "2026-10-07"]);
  });

  it("a DST-gap wall time is a skipped occurrence with reason DST_GAP and cannot be acted on", async () => {
    const task = await tasksRepo().create({ title: "t" });
    const def: RecurrenceDefinition = { ...daily, startDate: "2024-03-09", endDate: "2024-03-11", localTime: "02:30", timezone: "America/New_York" };
    const series = await seriesRepo().create({ taskId: task.id, definition: def });
    const items = (await seriesRepo(db, "2024-03-10").listOccurrences(series.id)).items;
    expect(items.map((o) => [o.localDate, o.state, o.reason])).toEqual([
      ["2024-03-09", "PENDING", null],
      ["2024-03-10", "SKIPPED", "DST_GAP"],
      ["2024-03-11", "PENDING", null],
    ]);
    expect(items[1]!.scheduledAt).toBeNull();
    // As the Backend stores it: no task is made for a time that does not exist, so no task id (the panel hides "Open task").
    expect(items.map((o) => o.taskId)).toEqual([task.id, null, task.id]);
    expect(((await rejection(seriesRepo().act(items[1]!.id, "skip"))) as RepositoryError).code).toBe("conflict");
  });

  it("complete / skip / cancel store an exception, bump revisions and write one series op each", async () => {
    const task = await tasksRepo().create({ title: "t" });
    const repo = seriesRepo();
    const series = await repo.create({ taskId: task.id, definition: daily });
    const id = occurrenceId(series.id, "2026-10-12");
    const before = (await listOutbox(db)).length;
    const done = await repo.act(id, "complete", 1);
    expect(done).toMatchObject({ state: "DONE", exception: true, revision: 2 });
    expect((await repo.act(occurrenceId(series.id, "2026-10-13"), "skip")).reason).toBe("USER_SKIP");
    expect((await repo.act(occurrenceId(series.id, "2026-10-14"), "cancel")).state).toBe("CANCELED");
    const ops = (await listOutbox(db)).slice(before);
    expect(ops.map((o) => [o.entityType, o.op, o.baseRev])).toEqual([["taskRecurrence", "update", 1], ["taskRecurrence", "update", 2], ["taskRecurrence", "update", 3]]);
    expect(((await rejection(repo.act(id, "skip"))) as RepositoryError).code).toBe("conflict");
    expect(((await rejection(repo.act(occurrenceId(series.id, "2026-10-15"), "skip", 9))) as RepositoryError).code).toBe("conflict");
    expect(((await rejection(repo.act(occurrenceId(series.id, "2025-01-01"), "skip"))) as RepositoryError).code).toBe("not-found");
    expect((await repo.get(series.id)).revision).toBe(4);
  });

  it("updateDefinition replaces the rule (rev + 1); a stale revision conflicts", async () => {
    const task = await tasksRepo().create({ title: "t" });
    const repo = seriesRepo();
    const series = await repo.create({ taskId: task.id, definition: daily });
    const updated = await repo.updateDefinition(series.id, { ...daily, endDate: "2026-12-31" }, 1);
    expect(updated).toMatchObject({ revision: 2, definition: { endDate: "2026-12-31" } });
    expect(((await rejection(repo.updateDefinition(series.id, daily, 1))) as RepositoryError).code).toBe("conflict");
  });

  it("cancel retires the series and clears the task flags in one transaction; its occurrences read CANCELED", async () => {
    const tasks = tasksRepo();
    const task = await tasks.create({ title: "t" });
    const repo = seriesRepo();
    const series = await repo.create({ taskId: task.id, definition: daily });
    const before = (await listOutbox(db)).length;
    await repo.cancel(series.id, 1);
    const task2 = (await tasks.get(task.id))!;
    expect(task2.recurring).toBeUndefined();
    expect(task2.recurrenceSeriesId).toBeUndefined();
    expect((await listOutbox(db)).slice(before).map((o) => `${o.entityType}:${o.op}`)).toEqual(["taskRecurrence:update", "task:update"]);
    expect((await repo.get(series.id)).retiredAt).toBe(NOW);
    expect((await repo.listOccurrences(series.id, { limit: 1 })).items[0]).toMatchObject({ state: "CANCELED", reason: "SERIES_CANCELED" });
    expect(((await rejection(repo.cancel(series.id))) as RepositoryError).code).toBe("conflict");
    // The task can start a new series afterwards.
    expect((await repo.create({ taskId: task.id, definition: daily })).revision).toBe(1);
  });

  it("a failing outbox write rolls back series, exceptions and the task flags", async () => {
    const task = await tasksRepo().create({ title: "t" });
    expect(await failNextOutbox(() => seriesRepo().create({ taskId: task.id, definition: daily }))).toBeDefined();
    expect(await db.table("taskRecurrences").count()).toBe(0);
    const series = await seriesRepo().create({ taskId: task.id, definition: daily });
    await failNextOutbox(() => seriesRepo().act(occurrenceId(series.id, "2026-10-12"), "skip"));
    await failNextOutbox(() => seriesRepo().cancel(series.id));
    expect((await seriesRepo().get(series.id)).retiredAt).toBeNull();
  });

  it("deleting the master task retires its series in the same transaction; restore revives it", async () => {
    const tasks = tasksRepo();
    const task = await tasks.create({ title: "t" });
    const repo = seriesRepo();
    const series = await repo.create({ taskId: task.id, definition: daily });
    const before = (await listOutbox(db)).length;
    const { restore } = await tasks.remove([task.id]);
    expect((await listOutbox(db)).slice(before).map((o) => `${o.entityType}:${o.op}`).sort()).toEqual(["task:delete", "taskRecurrence:update"]);
    expect(await repo.get(series.id)).toMatchObject({ retiredAt: expect.any(String), revision: 2 });
    expect((await repo.listOccurrences(series.id, { limit: 1 })).items[0]).toMatchObject({ state: "CANCELED", reason: "TASK_DELETED" });
    await tasks.restore(restore);
    expect(await repo.get(series.id)).toMatchObject({ retiredAt: null, revision: 3 });
    expect(await tasks.get(task.id)).toMatchObject({ recurring: true, recurrenceSeriesId: series.id });
  });

  it("a delete that cannot write its outbox leaves the series live", async () => {
    const tasks = tasksRepo();
    const task = await tasks.create({ title: "t" });
    const series = await seriesRepo().create({ taskId: task.id, definition: daily });
    await failNextOutbox(() => tasks.remove([task.id]));
    expect((await seriesRepo().get(series.id)).retiredAt).toBeNull();
    expect(await tasks.get(task.id)).toBeDefined();
  });

  it("two connections cancelling with the same revision: one wins, the other conflicts, one cancel op", async () => {
    const task = await tasksRepo().create({ title: "t" });
    const series = await seriesRepo().create({ taskId: task.id, definition: daily });
    const db2 = new Dexie(dbNameFor(`acct-recur-${counter}`));
    applyMigrations(db2);
    await db2.open();
    await seriesRepo(db2 as unknown as LocalDb).cancel(series.id, 1);
    expect(((await rejection(seriesRepo().cancel(series.id, 1))) as RepositoryError).code).toBe("conflict");
    const cancels = (await listOutbox(db)).filter((o) => o.entityType === "taskRecurrence" && o.op === "update");
    expect(cancels).toHaveLength(1);
    db2.close();
  });
});

describe("panel services (what LabelsPanel / RecurrencePanel call)", () => {
  function services() {
    return createPanelServices({ labels: labelsRepo(), recurrences: seriesRepo(), taskExists: async (id) => (await db.table("tasks").get(id)) !== undefined });
  }

  it("labels: filter by archived, If-Match revision, remove", async () => {
    const api = services();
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

  it("recurrence: list, detail, occurrences, occurrence action, entire-series edit, cancel", async () => {
    const task = await tasksRepo().create({ title: "t" });
    const created = await seriesRepo().create({ taskId: task.id, definition: daily });
    const api = services();
    const list = await api.recurrence.getAll({ query: { limit: "100" } });
    expect(list.items).toHaveLength(1);
    const detail = await api.recurrence.getById({ path: { id: created.id } });
    expect(detail).toMatchObject({ masterTaskId: task.id, revision: 1, retiredAt: null, definition: { localTime: "09:00", timezone: "Asia/Tehran" } });
    const occurrences = await api.recurrence.getByIdOccurrences({ path: { id: created.id }, query: { limit: "3" } });
    expect(occurrences.items).toHaveLength(3);
    expect(await api.taskRecords.getById({ path: { id: task.id } })).toMatchObject({ revision: 1 });
    const occurrence = await api.occurrences.getById({ path: { id: occurrences.items[0]!.id } });
    const skipped = await api.occurrences.createByIdSkip({ path: { id: occurrence.id }, header: { "If-Match": `"${occurrence.revision}"` }, body: { taskRevision: 1 } });
    expect(skipped.state).toBe("SKIPPED");
    await api.recurrence.updateById({ path: { id: created.id }, header: { "If-Match": `"2"` }, body: { scope: "ENTIRE_SERIES", definition: { ...daily, endDate: "2026-11-30" } } });
    expect(await rejection(api.recurrence.updateById({ path: { id: created.id }, header: {}, body: { scope: "THIS_OCCURRENCE" } }))).toMatchObject({ code: "unsupported" });
    await api.recurrence.removeById({ path: { id: created.id }, header: { "If-Match": `"3"` } });
    expect((await api.recurrence.getById({ path: { id: created.id } })).retiredAt).not.toBeNull();
  });
});
