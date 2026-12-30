import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryError } from "@/data/repositories";
import { applyMigrations, dbNameFor, listOutbox, MIGRATIONS, openLocalDb, type LocalDb } from "../../db";
import type { RecurrenceDefinition } from "../../rules/recurrence";
import { createPanelServices } from "../../routes/screens/tasks-panels-seam";
import { composeTaskCoupling, type TaskCouplingPart } from "../shared/coupling";
import { createLocalTasksRepository } from "../tasks-repo";
import { createLocalTaskLabels } from "./labels-repo";
import { createLocalTaskRecurrences, createRecurrenceCoupling, occurrenceId, type OccurrenceRow, type RecurrenceRow } from "./recurrence-repo";
import { isHiddenRecurrenceMaster, occurrenceTaskId } from "./recurrence-markers";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";

let counter = 0;
let ids = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;
const opts = (today = TODAY) => ({ today: () => today, now: () => NOW, clock: () => 1_000 + ids, newId: () => `id-${++ids}` });

/** The repositories exactly as create.ts / the seam compose them (coupling of the recurrence repo = the OTHER parts). */
function repos(d: LocalDb = db, today = TODAY, other?: TaskCouplingPart) {
  const tasks = createLocalTasksRepository(d, { ...opts(today), coupling: composeTaskCoupling(other, createRecurrenceCoupling(d, { ...opts(today), ...(other ? { coupling: other } : {}) })) });
  const series = createLocalTaskRecurrences(d, { ...opts(today), ...(other ? { coupling: other } : {}) });
  return { tasks, series };
}

const daily: RecurrenceDefinition = { version: 1, startDate: "2026-10-10", endDate: null, localTime: "09:00", timezone: "Asia/Tehran", rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] };
const DATES = ["2026-10-10", "2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18", "2026-10-19", "2026-10-20"];

beforeEach(async () => {
  counter += 1;
  ids = 0;
  db = await openLocalDb(`acct-occ-${counter}`);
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

const code = async (promise: Promise<unknown>) => ((await rejection(promise)) as RepositoryError).code;

async function state(d: LocalDb = db) {
  return JSON.stringify({
    tasks: await d.table("tasks").toArray(),
    tombstones: await d.table("tombstones").toArray(),
    series: await d.table("taskRecurrences").toArray(),
    occurrences: await d.table("taskRecurrenceOccurrences").toArray(),
    outbox: await d.outbox.toArray(),
  });
}

/** The write fails at the outbox row: everything the transaction wrote must be rolled back. */
async function failNextOutbox(run: () => Promise<unknown>): Promise<void> {
  const spy = vi.spyOn(db.outbox, "add").mockImplementationOnce(() => Promise.reject(new Error("outbox down")) as never);
  const before = await state();
  await rejection(run());
  spy.mockRestore();
  expect(await state()).toBe(before);
}

const opsSince = async (mark: number) => (await listOutbox(db)).slice(mark);
const mark = async () => (await listOutbox(db)).length;
const kinds = (ops: Awaited<ReturnType<typeof opsSince>>) => ops.map((o) => `${o.entityType}:${o.op}`);
const mappings = async (d: LocalDb = db) => (await d.table<OccurrenceRow, string>("taskRecurrenceOccurrences").toArray()).sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
const taskIdOf = (seriesId: string, date: string) => occurrenceTaskId(seriesId, date);

async function startDaily(definition: RecurrenceDefinition = daily, extra: { labels?: string[]; checklist?: { title: string; done: boolean }[]; description?: string } = {}) {
  const r = repos();
  const master = await r.tasks.create({ title: "water plants", priority: "high", ...(extra.labels ? { labels: extra.labels } : {}) });
  if (extra.checklist || extra.description) await r.tasks.update(master.id, { ...(extra.checklist ? { checklist: extra.checklist } : {}), ...(extra.description ? { description: extra.description } : {}) });
  const series = await r.series.create({ taskId: master.id, definition });
  return { tasks: r.tasks, repo: r.series, master, series };
}

describe("markers", () => {
  it("occurrence task ids are stable, v5-shaped and distinct per (series, date)", () => {
    const a = occurrenceTaskId("s1", "2026-10-10");
    expect(a).toBe(occurrenceTaskId("s1", "2026-10-10"));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Set([a, occurrenceTaskId("s1", "2026-10-11"), occurrenceTaskId("s2", "2026-10-10")]).size).toBe(3);
  });

  it("only an open master is hidden", () => {
    expect(isHiddenRecurrenceMaster({ status: "open", recurrenceSeriesId: "s" })).toBe(true);
    expect(isHiddenRecurrenceMaster({ status: "open", recurrenceSeriesId: "s", recurrenceOccurrenceId: "s@d" })).toBe(false);
    expect(isHiddenRecurrenceMaster({ status: "done", recurrenceSeriesId: "s" })).toBe(false);
    expect(isHiddenRecurrenceMaster({ status: "open" })).toBe(false);
  });
});

describe("series create materialises independent occurrence tasks", () => {
  it("one transaction: series + master flags + a task and a mapping row per day through today+7, one op per entity", async () => {
    const r = repos();
    const master = await r.tasks.create({ title: "water plants", priority: "high", labels: ["Home"] });
    await r.tasks.update(master.id, { description: "Fern first", checklist: [{ title: "fill can", done: true }, { title: "mist", done: false }] });
    const before = await mark();
    const series = await r.series.create({ taskId: master.id, definition: daily });
    const ops = await opsSince(before);
    expect(kinds(ops).slice(0, 2)).toEqual(["taskRecurrence:create", "task:update"]);
    expect(ops[1]!.entityId).toBe(master.id);
    expect(ops.filter((o) => o.entityType === "task" && o.op === "create")).toHaveLength(DATES.length);
    expect(ops.filter((o) => o.entityType === "taskRecurrenceOccurrence" && o.op === "create")).toHaveLength(DATES.length);
    // One op per entity per transaction.
    expect(new Set(ops.map((o) => `${o.entityType}:${o.entityId}`)).size).toBe(ops.length);
    expect((await mappings()).map((m) => m.localDate)).toEqual(DATES);

    const first = (await r.tasks.get(taskIdOf(series.id, "2026-10-10")))!;
    expect(first).toMatchObject({
      title: "water plants",
      priority: "high",
      scope: "personal",
      date: "2026-10-10",
      time: null,
      deadline: "2026-10-10",
      status: "open",
      description: "Fern first",
      labels: ["Home"],
      recurring: true,
      recurrenceSeriesId: series.id,
      recurrenceOccurrenceId: occurrenceId(series.id, "2026-10-10"),
    });
    // The checklist is copied as NEW, undone items; notes / duration / activity are not copied (Backend copyMaster).
    expect(first.checklist!.map((c) => [c.title, c.done])).toEqual([["fill can", false], ["mist", false]]);
    expect(first.checklist!.every((c) => !(master.checklist ?? []).some((m) => m.id === c.id))).toBe(true);
    expect(first.subtasks).toEqual({ done: 0, total: 2 });
    expect(first.durationMinutes).toBeNull();

    // The master is not listed (Backend excludes masters) but still resolves by id.
    const listed = await r.tasks.list();
    expect(listed.map((t) => t.id)).not.toContain(master.id);
    expect(listed.filter((t) => t.recurrenceSeriesId === series.id)).toHaveLength(DATES.length);
    expect((await r.tasks.counts()).all).toBe(DATES.length);
    expect(await r.tasks.get(master.id)).toMatchObject({ recurring: true, recurrenceSeriesId: series.id });
    expect(await r.series.listOccurrences(series.id, { limit: 3 })).toMatchObject({ items: [{ localDate: "2026-10-10", taskId: taskIdOf(series.id, "2026-10-10"), state: "PENDING", scheduledAt: "2026-10-10T05:30:00.000Z", revision: 1 }, {}, {}], nextCursor: "2026-10-13" });
  });

  it("validates before writing and refuses an occurrence, a master, a done task", async () => {
    const r = repos();
    const task = await r.tasks.create({ title: "t" });
    const outbox = await mark();
    for (const bad of [{ ...daily, localTime: "24:00" }, { ...daily, timezone: "Not/AZone" }, { ...daily, endDate: "2026-09-01" }, { ...daily, extra: 1 }]) {
      expect(await code(r.series.create({ taskId: task.id, definition: bad as never }))).toBe("invalid");
    }
    expect(await code(r.series.create({ taskId: "missing", definition: daily }))).toBe("not-found");
    expect(await mark()).toBe(outbox);
    const series = await r.series.create({ taskId: task.id, definition: daily });
    expect(await code(r.series.create({ taskId: task.id, definition: daily }))).toBe("conflict");
    expect(await code(r.series.create({ taskId: taskIdOf(series.id, "2026-10-10"), definition: daily }))).toBe("conflict");
    const done = await r.tasks.create({ title: "done" });
    await r.tasks.setDone(done.id, true);
    expect(await code(r.series.create({ taskId: done.id, definition: daily }))).toBe("conflict");
  });

  it("a DST-gap wall time is a SKIPPED / DST_GAP mapping row with no task and no instant", async () => {
    const r = repos(db, "2024-03-10");
    const task = await r.tasks.create({ title: "t" });
    const def: RecurrenceDefinition = { ...daily, startDate: "2024-03-09", endDate: "2024-03-11", localTime: "02:30", timezone: "America/New_York" };
    const series = await r.series.create({ taskId: task.id, definition: def });
    const items = (await r.series.listOccurrences(series.id)).items;
    expect(items.map((o) => [o.localDate, o.state, o.reason, o.taskId === null])).toEqual([
      ["2024-03-09", "PENDING", null, false],
      ["2024-03-10", "SKIPPED", "DST_GAP", true],
      ["2024-03-11", "PENDING", null, false],
    ]);
    expect(items[1]!.scheduledAt).toBeNull();
    expect(await db.table("tasks").count()).toBe(1 + 2);
    expect(await code(r.series.act(items[1]!.id, "skip"))).toBe("conflict");
  });
});

describe("idempotent materialisation", () => {
  it("re-running writes nothing; a new day adds exactly the new day", async () => {
    const { series, master } = await startDaily();
    const before = await state();
    const again = repos();
    expect(await again.series.materialiseAll()).toBe(0);
    expect(await again.series.materialise(series.id)).toBe(0);
    expect(await state()).toBe(before);
    const outbox = await mark();
    expect(await repos(db, "2026-10-14").series.materialiseAll()).toBe(1);
    expect((await mappings()).map((m) => m.localDate)).toEqual([...DATES, "2026-10-21"]);
    expect(kinds(await opsSince(outbox))).toEqual(["task:create", "taskRecurrenceOccurrence:create"]);
    expect(await repos(db, "2026-10-14").series.materialiseAll()).toBe(0);
    expect(master.id).toBeDefined();
  });

  it("two connections materialising the same day concurrently create exactly one task per date", async () => {
    const { series } = await startDaily();
    const db2 = new Dexie(dbNameFor(`acct-occ-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const a = repos(db, "2026-10-15");
    const b = repos(db2 as unknown as LocalDb, "2026-10-15");
    const outbox = await mark();
    const created = await Promise.all([a.series.materialise(series.id), b.series.materialise(series.id), a.series.materialiseAll(), b.series.materialiseAll()]);
    expect(created.reduce((sum, n) => sum + n, 0)).toBe(2); // 2026-10-21 and 2026-10-22, once
    expect((await mappings()).map((m) => m.localDate)).toEqual([...DATES, "2026-10-21", "2026-10-22"]);
    expect(await db.table("tasks").count()).toBe(1 + DATES.length + 2);
    const ops = await opsSince(outbox);
    expect(ops.filter((o) => o.entityType === "task" && o.op === "create")).toHaveLength(2);
    expect(ops.filter((o) => o.entityType === "taskRecurrenceOccurrence" && o.op === "create")).toHaveLength(2);
    db2.close();
  });

  it("a removed occurrence is never recreated, even when the scan restarts from scratch", async () => {
    const { series, repo, tasks } = await startDaily();
    await repo.act(occurrenceId(series.id, "2026-10-14"), "skip");
    await db.table<RecurrenceRow, string>("taskRecurrences").update(series.id, { scannedThrough: null });
    expect(await repos().series.materialise(series.id)).toBe(0);
    expect(await tasks.get(taskIdOf(series.id, "2026-10-14"))).toBeNull();
  });
});

describe("complete / skip / cancel act on the occurrence task", () => {
  it("complete = the task is done (completedAt, activity) and the mapping DONE, one op per entity", async () => {
    const { series, tasks, repo } = await startDaily();
    const id = occurrenceId(series.id, "2026-10-12");
    const before = await mark();
    const done = await repo.act(id, "complete", 1);
    expect(done).toMatchObject({ state: "DONE", reason: null, revision: 2, taskId: taskIdOf(series.id, "2026-10-12") });
    const task = (await tasks.get(taskIdOf(series.id, "2026-10-12")))!;
    expect(task).toMatchObject({ status: "done", completedAt: NOW });
    expect(task.activity![0]).toMatchObject({ kind: "completed" });
    const ops = await opsSince(before);
    expect(ops.map((o) => [o.entityType, o.op, o.baseRev])).toEqual([["task", "update", 1], ["taskRecurrenceOccurrence", "update", 1]]);
    expect(await code(repo.act(id, "skip"))).toBe("conflict");
  });

  it("skip / cancel remove the task (row + tombstone + delete op) and keep the decision on the mapping", async () => {
    const { series, tasks, repo } = await startDaily();
    const before = await mark();
    const skipped = await repo.act(occurrenceId(series.id, "2026-10-14"), "skip");
    expect(skipped).toMatchObject({ state: "SKIPPED", reason: "USER_SKIP", taskId: null, revision: 2 });
    const cancelled = await repo.act(occurrenceId(series.id, "2026-10-15"), "cancel");
    expect(cancelled).toMatchObject({ state: "CANCELED", reason: "USER_CANCEL" });
    const ops = await opsSince(before);
    expect(ops.map((o) => [o.entityType, o.op, o.baseRev])).toEqual([["task", "delete", 1], ["taskRecurrenceOccurrence", "update", 1], ["task", "delete", 1], ["taskRecurrenceOccurrence", "update", 1]]);
    expect(await tasks.get(taskIdOf(series.id, "2026-10-14"))).toBeNull();
    expect(await db.table("tombstones").get(taskIdOf(series.id, "2026-10-14"))).toMatchObject({ rev: 1 });
    expect((await tasks.list()).some((t) => t.date === "2026-10-14")).toBe(false);
    expect(await code(repo.act(occurrenceId(series.id, "2026-10-16"), "skip", 9))).toBe("conflict");
    expect(await code(repo.act(occurrenceId(series.id, "2025-01-01"), "skip"))).toBe("not-found");
  });

  it("two connections acting on the same occurrence revision: one wins, one DONE op", async () => {
    const { series } = await startDaily();
    const db2 = new Dexie(dbNameFor(`acct-occ-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const id = occurrenceId(series.id, "2026-10-13");
    const outbox = await mark();
    await repos(db2 as unknown as LocalDb).series.act(id, "complete", 1);
    expect(await code(repos().series.act(id, "complete", 1))).toBe("conflict");
    expect((await opsSince(outbox)).filter((o) => o.entityType === "taskRecurrenceOccurrence")).toHaveLength(1);
    db2.close();
  });

  it("an error after the first write (coupling throws) rolls the task, mapping and outbox back", async () => {
    const boom: TaskCouplingPart = { tableNames: [], afterTaskWrite: async () => { throw new Error("coupling down"); } };
    const { series } = await startDaily();
    const before = await state();
    const r = repos(db, TODAY, boom);
    await rejection(r.series.act(occurrenceId(series.id, "2026-10-13"), "complete"));
    await rejection(r.series.act(occurrenceId(series.id, "2026-10-13"), "skip"));
    expect(await state()).toBe(before);
  });

  it("a failing outbox write rolls back create, act, edit, cancel and materialise", async () => {
    const r = repos();
    const master = await r.tasks.create({ title: "t" });
    await failNextOutbox(() => r.series.create({ taskId: master.id, definition: daily }));
    expect(await db.table("taskRecurrences").count()).toBe(0);
    const series = await r.series.create({ taskId: master.id, definition: daily });
    await failNextOutbox(() => r.series.act(occurrenceId(series.id, "2026-10-13"), "complete"));
    await failNextOutbox(() => r.series.act(occurrenceId(series.id, "2026-10-13"), "skip"));
    await failNextOutbox(() => r.series.updateDefinition(series.id, { ...daily, endDate: "2026-10-12" }));
    await failNextOutbox(() => r.series.cancel(series.id));
    await failNextOutbox(() => repos(db, "2026-10-14").series.materialise(series.id));
    expect((await r.series.get(series.id)).retiredAt).toBeNull();
  });
});

describe("completion through the Tasks screen path (tasks repository)", () => {
  it("setDone / reopen / edit / delete / undo of an occurrence task move its mapping row in the same transaction", async () => {
    const { series, tasks, repo } = await startDaily();
    const id = occurrenceId(series.id, "2026-10-13");
    const taskId = taskIdOf(series.id, "2026-10-13");
    let before = await mark();
    await tasks.setDone(taskId, true);
    expect(await repo.getOccurrence(id)).toMatchObject({ state: "DONE", revision: 2 });
    expect(kinds(await opsSince(before))).toEqual(["task:update", "taskRecurrenceOccurrence:update"]);
    before = await mark();
    await tasks.setDone(taskId, false);
    expect(await repo.getOccurrence(id)).toMatchObject({ state: "PENDING", revision: 3 });
    // A schedule or content edit of a pending occurrence makes it an exception.
    await tasks.update(taskId, { date: "2026-10-14" });
    expect(await repo.getOccurrence(id)).toMatchObject({ state: "PENDING", exception: true, revision: 4 });
    // Delete = CANCELED / TASK_DELETED; undo revives it; the mapping row is never lost.
    const { restore } = await tasks.remove([taskId]);
    expect(await repo.getOccurrence(id)).toMatchObject({ state: "CANCELED", reason: "TASK_DELETED", taskId: null });
    await tasks.restore(restore);
    expect(await repo.getOccurrence(id)).toMatchObject({ state: "PENDING", reason: null, taskId });
    await tasks.remove([taskId]);
    expect(await repo.materialise(series.id)).toBe(0);
    expect(await tasks.get(taskId)).toBeNull();
  });

  it("reordering or completing does not make an exception; completed tasks stay DONE when deleted", async () => {
    const { series, tasks, repo } = await startDaily();
    const taskId = taskIdOf(series.id, "2026-10-12");
    await tasks.reorder({ ids: [taskIdOf(series.id, "2026-10-12"), taskIdOf(series.id, "2026-10-11")] });
    expect((await repo.getOccurrence(occurrenceId(series.id, "2026-10-12"))).exception).toBe(false);
    await tasks.setDone(taskId, true);
    await tasks.remove([taskId]);
    expect(await repo.getOccurrence(occurrenceId(series.id, "2026-10-12"))).toMatchObject({ state: "DONE" });
  });

  it("a failing outbox write rolls the task and its mapping back together", async () => {
    const { series, tasks } = await startDaily();
    await failNextOutbox(() => tasks.setDone(taskIdOf(series.id, "2026-10-13"), true));
  });
});

describe("entire-series edit and cancel follow online, completed / edited tasks survive", () => {
  async function prepare() {
    const s = await startDaily();
    await s.tasks.setDone(taskIdOf(s.series.id, "2026-10-16"), true);
    await s.tasks.update(taskIdOf(s.series.id, "2026-10-17"), { title: "edited" });
    return s;
  }

  it("a new end date removes un-actioned later occurrences only and keeps repeat flags in step", async () => {
    const { series, tasks, repo } = await prepare();
    const outbox = await mark();
    const updated = await repo.updateDefinition(series.id, { ...daily, endDate: "2026-10-14" }, 1);
    expect(updated).toMatchObject({ revision: 2, definition: { endDate: "2026-10-14" } });
    const gone = ["2026-10-15", "2026-10-18", "2026-10-19", "2026-10-20"];
    for (const date of gone) {
      expect(await tasks.get(taskIdOf(series.id, date))).toBeNull();
      expect(await repo.getOccurrence(occurrenceId(series.id, date))).toMatchObject({ state: "CANCELED", reason: "SERIES_EDIT", taskId: null });
    }
    // Done and edited ones stay; so do the past ones.
    expect(await tasks.get(taskIdOf(series.id, "2026-10-16"))).toMatchObject({ status: "done" });
    expect(await tasks.get(taskIdOf(series.id, "2026-10-17"))).toMatchObject({ title: "edited" });
    expect(await repo.getOccurrence(occurrenceId(series.id, "2026-10-17"))).toMatchObject({ state: "PENDING", exception: true });
    // The last day of the series no longer "repeats"; the one before still does.
    expect((await tasks.get(taskIdOf(series.id, "2026-10-14")))!.recurring).toBeUndefined();
    expect((await tasks.get(taskIdOf(series.id, "2026-10-13")))!.recurring).toBe(true);
    const ops = await opsSince(outbox);
    expect(ops.filter((o) => o.entityType === "taskRecurrence")).toHaveLength(1);
    expect(new Set(ops.map((o) => `${o.entityType}:${o.entityId}`)).size).toBe(ops.length);
    // Extending the series again does not resurrect decided occurrences.
    await repo.updateDefinition(series.id, { ...daily, endDate: null }, 2);
    expect(await tasks.get(taskIdOf(series.id, "2026-10-15"))).toBeNull();
    expect(await code(repo.updateDefinition(series.id, daily, 1))).toBe("conflict");
  });

  it("a new wall time re-times pending occurrences; a rule that no longer matches cancels them; DST gap skips", async () => {
    const { series, tasks, repo } = await startDaily();
    await repo.updateDefinition(series.id, { ...daily, localTime: "10:30" });
    expect(await repo.getOccurrence(occurrenceId(series.id, "2026-10-13"))).toMatchObject({ localTime: "10:30", scheduledAt: "2026-10-13T07:00:00.000Z", revision: 2 });
    await repo.updateDefinition(series.id, { ...daily, localTime: "10:30", rule: { kind: "DAILY", interval: 2 } });
    // Every other day from 2026-10-10 remains: 10, 12, 14, 16, 18, 20.
    const live = (await tasks.list()).filter((t) => t.recurrenceSeriesId === series.id).map((t) => t.date).sort();
    expect(live).toEqual(["2026-10-10", "2026-10-12", "2026-10-14", "2026-10-16", "2026-10-18", "2026-10-20"]);
  });

  it("cancel removes un-actioned pending tasks, keeps done and edited ones, keeps the master hidden and unrestartable", async () => {
    const { series, tasks, master, repo } = await prepare();
    const outbox = await mark();
    await repo.cancel(series.id, 1);
    const live = (await tasks.list()).filter((t) => t.recurrenceSeriesId === series.id).map((t) => [t.date, t.status, t.recurring ?? null]);
    expect(live).toEqual([["2026-10-16", "done", true], ["2026-10-17", "open", null]]);
    expect(await repo.get(series.id)).toMatchObject({ retiredAt: NOW, revision: 2 });
    expect(await repo.getOccurrence(occurrenceId(series.id, "2026-10-13"))).toMatchObject({ state: "CANCELED", reason: "SERIES_CANCELED" });
    expect((await tasks.list()).map((t) => t.id)).not.toContain(master.id);
    expect(await tasks.get(master.id)).toMatchObject({ recurrenceSeriesId: series.id });
    const ops = await opsSince(outbox);
    expect(ops.filter((o) => o.entityType === "taskRecurrence").map((o) => [o.op, o.baseRev])).toEqual([["update", 1]]);
    expect(ops.filter((o) => o.entityType === "task" && o.op === "delete")).toHaveLength(DATES.length - 2);
    expect(await code(repo.cancel(series.id))).toBe("conflict");
    expect(await code(repo.create({ taskId: master.id, definition: daily }))).toBe("conflict");
    // A retired series materialises nothing more.
    expect(await repos(db, "2026-11-01").series.materialiseAll()).toBe(0);
  });

  it("two connections cancelling with the same revision: one wins, one cancel op", async () => {
    const { series } = await startDaily();
    const db2 = new Dexie(dbNameFor(`acct-occ-${counter}`));
    applyMigrations(db2);
    await db2.open();
    await repos(db2 as unknown as LocalDb).series.cancel(series.id, 1);
    expect(await code(repos().series.cancel(series.id, 1))).toBe("conflict");
    expect((await listOutbox(db)).filter((o) => o.entityType === "taskRecurrence" && o.op === "update")).toHaveLength(1);
    db2.close();
  });

  it("deleting the master retires the series; undo revives it; occurrence tasks stay independent", async () => {
    const { series, tasks, master, repo } = await startDaily();
    const before = await mark();
    const { restore } = await tasks.remove([master.id]);
    expect(kinds(await opsSince(before)).sort()).toEqual(["task:delete", "taskRecurrence:update"]);
    expect(await repo.get(series.id)).toMatchObject({ retiredAt: expect.any(String), revision: 2 });
    expect(await tasks.get(taskIdOf(series.id, "2026-10-13"))).not.toBeNull();
    await tasks.restore(restore);
    expect(await repo.get(series.id)).toMatchObject({ retiredAt: null, revision: 3 });
  });
});

describe("Repeat flag (online startRepeating / stopRepeating parity)", () => {
  it("create with recurring: master hidden, first occurrence on the task day, one transaction", async () => {
    const { tasks } = repos();
    const before = await mark();
    const master = await tasks.create({ title: "weekly", date: "2026-10-15", time: "08:30", recurring: true });
    const ops = await opsSince(before);
    expect(kinds(ops).slice(0, 3)).toEqual(["task:create", "taskRecurrence:create", "task:update"]);
    const row = (await db.table<RecurrenceRow, string>("taskRecurrences").toArray())[0]!;
    expect(row).toMatchObject({ taskId: master.id, rule: { startDate: "2026-10-15", localTime: "08:30", rule: { kind: "WEEKLY", interval: 1 } } });
    const listed = await tasks.list();
    expect(listed.map((t) => [t.date, t.recurring, t.recurrenceSeriesId])).toEqual([["2026-10-15", true, row.id]]);
  });

  it("an edit turning Repeat on starts it; off on an occurrence ends the series on that occurrence's day", async () => {
    const { tasks, series } = repos();
    const plain = await tasks.create({ title: "later", date: TODAY });
    let m = await mark();
    await tasks.update(plain.id, { title: "later 2" });
    expect(kinds(await opsSince(m))).toEqual(["task:update"]);
    m = await mark();
    await tasks.update(plain.id, { recurring: true });
    expect(kinds(await opsSince(m)).slice(0, 3)).toEqual(["task:update", "taskRecurrence:create", "task:update"]);
    const row = (await db.table<RecurrenceRow, string>("taskRecurrences").toArray())[0]!;
    // WEEKLY from today through today + 7: today and the day a week later.
    expect((await tasks.list()).map((t) => t.date)).toEqual([TODAY, "2026-10-20"]);
    const first = taskIdOf(row.id, TODAY);
    m = await mark();
    await tasks.update(first, { recurring: false });
    expect((await db.table<RecurrenceRow, string>("taskRecurrences").get(row.id))!.rule.endDate).toBe(TODAY);
    expect((await tasks.list()).map((t) => t.date)).toEqual([TODAY]);
    expect((await tasks.get(first))!.recurring).toBe(false);
    expect(await code(tasks.update(first, { recurring: true }))).toBe("unsupported");
    expect((await series.get(row.id)).definition.endDate).toBe(TODAY);
  });

  it("rolls back the task, the series and its occurrences together when the outbox write fails", async () => {
    const { tasks } = repos();
    const task = await tasks.create({ title: "atomic" });
    await failNextOutbox(() => tasks.update(task.id, { recurring: true }));
    expect(await db.table("taskRecurrenceOccurrences").count()).toBe(0);
  });
});

describe("legacy round-2 data (exceptions on the series row)", () => {
  /** A database exactly as round 2 left it: the old v3 (no occurrence table), rows written raw. */
  async function legacyDb(name: string, rows: (add: (table: string, row: unknown) => Promise<void>) => Promise<void>): Promise<LocalDb> {
    const old = MIGRATIONS.map((m) => (m.version === 3 ? { ...m, stores: Object.fromEntries(Object.entries(m.stores).filter(([key]) => key !== "taskRecurrenceOccurrences")) } : m));
    const raw = new Dexie(dbNameFor(name));
    applyMigrations(raw, old);
    await raw.open();
    expect(raw.tables.map((t) => t.name)).not.toContain("taskRecurrenceOccurrences");
    await rows(async (table, row) => void (await raw.table(table).add(row)));
    raw.close();
    return openLocalDb(name);
  }

  const taskRow = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: `task ${id}`, scope: "personal", priority: null, energy: null, context: null, durationMinutes: null, date: "2026-10-01", time: null, status: "open", order: 0, createdAt: NOW, rev: 3, updatedAt: 1, done: 0, ...extra });
  const exception = (state: string, reason: string | null, updatedAt: number) => ({ state, reason, rev: 2, updatedAt });
  const legacySeries = (id: string, taskId: string, extra: Record<string, unknown> = {}) => ({ id, taskId, rule: { ...daily, startDate: "2026-10-01" }, exceptions: {}, rev: 5, updatedAt: 1, createdAt: 1, retiredAt: null, retiredReason: null, ...extra });

  it("keeps every decision, converts it into occurrence tasks with the same statuses, idempotently, never deleting exceptions", async () => {
    const doneAt = Date.parse("2026-10-11T08:00:00Z");
    const legacy = await legacyDb(`acct-legacy-${counter}`, async (add) => {
      await add("tasks", taskRow("m1", { recurring: true, recurrenceSeriesId: "s1", labels: ["Home"] }));
      await add("tasks", taskRow("m2"));
      await add("taskRecurrences", legacySeries("s1", "m1", { exceptions: { "2026-10-11": exception("DONE", null, doneAt), "2026-10-12": exception("SKIPPED", "USER_SKIP", 5), "2026-10-13": exception("CANCELED", "USER_CANCEL", 6) } }));
      // A canceled round-2 series (flags were cleared on its task) keeps its decisions too.
      await add("taskRecurrences", legacySeries("s2", "m2", { retiredAt: NOW, retiredReason: "canceled", exceptions: { "2026-10-05": exception("DONE", null, doneAt) } }));
    });
    db = legacy;
    const exceptionsBefore = JSON.stringify((await db.table<RecurrenceRow, string>("taskRecurrences").toArray()).map((r) => r.exceptions));
    const outbox = await mark();
    const r = repos();
    // Reading before any conversion changes nothing.
    expect(await db.table("taskRecurrenceOccurrences").count()).toBe(0);
    await r.series.materialiseAll();

    const s1 = await mappings();
    const of = (series: string, date: string) => s1.find((m) => m.id === occurrenceId(series, date))!;
    expect(of("s1", "2026-10-11")).toMatchObject({ state: "DONE", taskId: taskIdOf("s1", "2026-10-11"), exception: true });
    expect(of("s1", "2026-10-12")).toMatchObject({ state: "SKIPPED", reason: "USER_SKIP", taskId: null });
    expect(of("s1", "2026-10-13")).toMatchObject({ state: "CANCELED", reason: "USER_CANCEL", taskId: null });
    expect(of("s2", "2026-10-05")).toMatchObject({ state: "DONE", taskId: taskIdOf("s2", "2026-10-05") });
    // Completed occurrences are completed tasks (title / labels from the master, completedAt = the decision time).
    expect(await r.tasks.get(taskIdOf("s1", "2026-10-11"))).toMatchObject({ status: "done", title: "task m1", completedAt: new Date(doneAt).toISOString(), labels: ["Home"], recurrenceOccurrenceId: "s1@2026-10-11" });
    expect(await r.tasks.get(taskIdOf("s2", "2026-10-05"))).toMatchObject({ status: "done" });
    // The undecided days of the live series became pending tasks (2026-10-01 .. 2026-10-20 minus the three decisions).
    expect((await r.tasks.list()).filter((t) => t.recurrenceSeriesId === "s1" && t.status === "open")).toHaveLength(20 - 3);
    expect(s1.filter((m) => m.seriesId === "s2")).toHaveLength(1);
    // The old data is still there, untouched, and marked as converted.
    expect(JSON.stringify((await db.table<RecurrenceRow, string>("taskRecurrences").toArray()).map((row) => row.exceptions))).toBe(exceptionsBefore);
    expect((await db.table<RecurrenceRow, string>("taskRecurrences").get("s1"))!.legacyConvertedAt).toBeDefined();
    expect((await r.tasks.list()).map((t) => t.id)).not.toContain("m1"); // the master is hidden
    expect(await r.tasks.get("m2")).toMatchObject({ status: "open" }); // a retired series' plain task stays a task
    // One op per entity.
    const ops = await opsSince(outbox);
    expect(new Set(ops.map((o) => `${o.entityType}:${o.entityId}:${o.op}`)).size).toBe(ops.length);

    // Re-run: nothing changes; a converted task the user edited is not touched.
    await r.tasks.update(taskIdOf("s1", "2026-10-14"), { title: "mine" });
    const settled = await state();
    expect(await repos().series.materialiseAll()).toBe(0);
    expect(await state()).toBe(settled);
    expect((await r.tasks.get(taskIdOf("s1", "2026-10-14")))!.title).toBe("mine");
  });

  it("two connections converting at the same time produce each task once", async () => {
    const legacy = await legacyDb(`acct-legacy-${counter}`, async (add) => {
      await add("tasks", taskRow("m1", { recurring: true, recurrenceSeriesId: "s1" }));
      await add("taskRecurrences", legacySeries("s1", "m1", { rule: { ...daily, startDate: "2026-10-10" }, exceptions: { "2026-10-11": exception("DONE", null, 7) } }));
    });
    db = legacy;
    const db2 = new Dexie(dbNameFor(`acct-legacy-${counter}`));
    applyMigrations(db2);
    await db2.open();
    await Promise.all([repos().series.materialiseAll(), repos(db2 as unknown as LocalDb).series.materialiseAll()]);
    expect((await mappings()).map((m) => m.localDate)).toEqual(DATES);
    expect(await db.table("tasks").count()).toBe(1 + DATES.length); // master + one task per date (the done decision included)
    expect((await listOutbox(db)).filter((o) => o.entityType === "task" && o.op === "create")).toHaveLength(DATES.length);
    db2.close();
  });

  it("a failing outbox write during conversion leaves the legacy data as it was", async () => {
    const legacy = await legacyDb(`acct-legacy-${counter}`, async (add) => {
      await add("tasks", taskRow("m1", { recurring: true, recurrenceSeriesId: "s1" }));
      await add("taskRecurrences", legacySeries("s1", "m1", { exceptions: { "2026-10-11": exception("DONE", null, 7) } }));
    });
    db = legacy;
    await failNextOutbox(() => repos().series.materialiseAll());
    expect(await db.table("taskRecurrenceOccurrences").count()).toBe(0);
    expect(await repos().series.materialiseAll()).toBeGreaterThan(0);
  });
});

describe("panel services over occurrence tasks", () => {
  it("occurrence ids map to task ids (Open task), actions act on the task, the task revision is real", async () => {
    const { series, tasks } = await startDaily();
    const r = repos();
    const api = createPanelServices({ labels: createLocalTaskLabels(db, opts()), recurrences: r.series, taskExists: async () => true, taskRevision: async (id) => (await db.table("tasks").get(id))?.rev });
    const page = await api.recurrence.getByIdOccurrences({ path: { id: series.id }, query: { limit: "100" } });
    expect(page.items.map((o) => o.localDate)).toEqual(DATES);
    const item = await api.occurrences.getById({ path: { id: occurrenceId(series.id, "2026-10-13") } });
    expect(item.taskId).toBe(taskIdOf(series.id, "2026-10-13"));
    expect(await api.taskRecords.getById({ path: { id: item.taskId! } })).toEqual({ id: item.taskId, revision: 1 });
    const done = await api.occurrences.createByIdComplete({ path: { id: item.id }, header: { "If-Match": `"${item.revision}"` }, body: { taskRevision: 1 } });
    expect(done).toMatchObject({ state: "DONE", taskId: item.taskId });
    expect((await tasks.get(item.taskId!))!.status).toBe("done");
    expect((await api.taskRecords.getById({ path: { id: item.taskId! } })).revision).toBe(2);
    const next = await api.occurrences.getById({ path: { id: occurrenceId(series.id, "2026-10-14") } });
    const skipped = await api.occurrences.createByIdSkip({ path: { id: next.id }, header: { "If-Match": `"${next.revision}"` }, body: { taskRevision: 1 } });
    expect(skipped).toMatchObject({ state: "SKIPPED", taskId: null });
    expect(await rejection(api.taskRecords.getById({ path: { id: next.taskId! } }))).toMatchObject({ code: "not-found" });
    const edited = await api.recurrence.updateById({ path: { id: series.id }, header: { "If-Match": `"1"` }, body: { scope: "ENTIRE_SERIES", definition: { ...daily, endDate: "2026-10-16" } } });
    expect(edited.series.revision).toBe(2);
    expect(await rejection(api.recurrence.updateById({ path: { id: series.id }, header: {}, body: { scope: "THIS_OCCURRENCE" } }))).toMatchObject({ code: "unsupported" });
    await api.recurrence.removeById({ path: { id: series.id }, header: { "If-Match": `"2"` } });
    expect((await api.recurrence.getById({ path: { id: series.id } })).retiredAt).not.toBeNull();
  });
});

describe("the series task's own date", () => {
  it("changes by an ordinary local update and leaves the occurrences alone", async () => {
    const { tasks, series } = repos();
    const master = await tasks.create({ title: "Water", date: "2026-10-10" });
    await series.create({ taskId: master.id, definition: daily });
    const occurrences = async () => JSON.stringify(await db.table("taskRecurrenceOccurrences").toArray());
    const before = await occurrences();


    await tasks.update(master.id, { date: "2027-02-01", time: "10:30" });

    expect(await tasks.get(master.id)).toMatchObject({ date: "2027-02-01", time: "10:30", recurring: true });
    expect(await occurrences()).toBe(before);
    expect(tasks.seriesDates).toBe(true);
  });
});
