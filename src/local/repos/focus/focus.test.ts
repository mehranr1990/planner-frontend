import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryError } from "@/data/repositories";
import { advance, startSession, type FocusConfig, type FocusSession } from "@/features/focus/domain/timer";
import { flushPending } from "@/features/focus/focus-pending";
import { FOCUS_PENDING_KEY, FOCUS_STORAGE_KEY, attachFocusStorage, flushFocusStorage, focusStore, pendingStore, refreshFocusStorage, type PendingFocusEntry } from "@/features/focus/focus-store";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { makeRepoContext } from "../shared/context";
import { createFocusPlanPart, createFocusStorage, linkTimeEntryToTask, listTimeEntries, MAX_ENTRY_MS } from "./index";
import { focusDayTable, focusPendingTable, focusSessionTable, timeEntryTable } from "./rows";

const MIN = 60_000;
const DAY = "2026-10-13";
const T0 = Date.UTC(2026, 9, 13, 8, 0, 0);
const CONFIG: FocusConfig = { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, cyclesBeforeLongBreak: 4, autoStartNext: false };

let counter = 0;
let ids = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const ctx = () => makeRepoContext({ today: () => DAY, now: () => "2026-10-13T12:00:00+03:30", clock: () => T0, newId: () => `id-${(ids += 1).toString().padStart(8, "0")}` });
const part = (target: LocalDb = db) => createFocusPlanPart(target, ctx());
const openProfile = () => openLocalDb(`acct-focus-${(counter += 1)}`);
const span = (over: Partial<{ endAt: number; ms: number; opId: string; timezone: string; taskId: string }> = {}) => ({ endAt: T0 + 25 * MIN, ms: 25 * MIN, opId: "op-cycle-0001", timezone: "Asia/Tehran", ...over });

beforeEach(async () => {
  db = await openProfile();
  window.localStorage.clear();
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(async () => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("recordFocusSessions / focusToday", () => {
  it("stores one time entry per cycle with exactly one create outbox op keyed by its opId", async () => {
    const summary = await part().recordFocusSessions(DAY, { count: 1, cycle: 2, spans: [span()] });
    expect(summary).toEqual({ sessionsCompleted: 1, cycle: 2 });
    const [entry] = await timeEntryTable(db).toArray();
    expect(entry).toMatchObject({ opId: "op-cycle-0001", day: DAY, durationMs: 25 * MIN, startAt: new Date(T0).toISOString(), endAt: new Date(T0 + 25 * MIN).toISOString(), taskId: null, rev: 1, source: "focus" });
    const outbox = await listOutbox(db);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ entityType: "timeEntry", entityId: entry.id, op: "create", opId: "op-cycle-0001", status: "pending" });
    expect(await part().focusToday(DAY)).toEqual({ sessionsCompleted: 1, cycle: 2 });
    expect(await part().focusToday("2026-10-14")).toEqual({ sessionsCompleted: 0, cycle: 1 });
  });

  it("is idempotent by opId: a repeat (retry, reload, second tab) records nothing new", async () => {
    const input = { count: 1, cycle: 1, spans: [span()] };
    await part().recordFocusSessions(DAY, input);
    await part().recordFocusSessions(DAY, input);
    await Promise.all([part().recordFocusSessions(DAY, input), part().recordFocusSessions(DAY, input)]);
    expect(await timeEntryTable(db).count()).toBe(1);
    expect(await listOutbox(db)).toHaveLength(1);
    expect((await part().focusToday(DAY)).sessionsCompleted).toBe(1);
  });

  it("counts cycles and keeps count-only sessions (mock parity)", async () => {
    const focus = part();
    await focus.recordFocusSessions(DAY, { count: 1, cycle: 2, spans: [span({ opId: "op-cycle-0001" })] });
    await focus.recordFocusSessions(DAY, { count: 2, cycle: 4, spans: [span({ opId: "op-cycle-0002", endAt: T0 + 60 * MIN }), span({ opId: "op-cycle-0003", endAt: T0 + 90 * MIN })] });
    expect(await focus.recordFocusSessions(DAY, { count: 1, cycle: 1 })).toEqual({ sessionsCompleted: 4, cycle: 1 });
    expect(await focusDayTable(db).get(DAY)).toMatchObject({ extra: 1, cycle: 1 });
  });

  it("validates like the mock and the API", async () => {
    const focus = part();
    for (const bad of [{ count: 0, cycle: 1 }, { count: 1, cycle: 0 }, { count: 1.5, cycle: 1 }] as const) expect(await rejection(focus.recordFocusSessions(DAY, bad))).toMatchObject({ code: "invalid" });
    expect(await rejection(focus.recordFocusSessions("nope", { count: 1, cycle: 1 }))).toBeInstanceOf(RepositoryError);
    expect(await rejection(focus.recordFocusSessions(DAY, { count: 2, cycle: 1, spans: [span()] }))).toMatchObject({ code: "invalid" });
    expect(await rejection(focus.focusToday("2026-13-01"))).toMatchObject({ code: "invalid" });
  });
});

describe("time boundaries", () => {
  it("a span across midnight counts on both days (planner zone) and is listed on both", async () => {
    // 23:50 -> 00:10 Tehran (UTC+3:30, no DST in 2026) on 13 -> 14 October.
    const start = Date.UTC(2026, 9, 13, 20, 20);
    await part().recordFocusSessions(DAY, { count: 1, cycle: 1, spans: [span({ endAt: start + 20 * MIN, ms: 20 * MIN })] });
    expect((await part().focusToday("2026-10-13")).sessionsCompleted).toBe(1);
    expect((await part().focusToday("2026-10-14")).sessionsCompleted).toBe(1);
    expect((await part().focusToday("2026-10-15")).sessionsCompleted).toBe(0);
    expect(await listTimeEntries(db, { day: "2026-10-14" })).toHaveLength(1);
  });

  it("assigns days with the span's own zone across a DST change (America/New_York, 2026-03-08, 23 h day)", async () => {
    // 01:50 EST -> 03:10 EDT (the clock jumps 02:00 -> 03:00): 20 real minutes, one local day.
    const end = Date.UTC(2026, 2, 8, 7, 10);
    await part().recordFocusSessions("2026-03-08", { count: 1, cycle: 1, spans: [span({ endAt: end, ms: 20 * MIN, timezone: "America/New_York" })] });
    const [entry] = await listTimeEntries(db);
    expect(entry.days).toEqual(["2026-03-08"]);
    expect(entry.durationMs).toBe(20 * MIN);
    // Ends 00:30 EDT on the 9th, started 23:50 on the 8th: two days.
    await part().recordFocusSessions("2026-03-09", { count: 1, cycle: 1, spans: [span({ opId: "op-dst-0002", endAt: Date.UTC(2026, 2, 9, 4, 30), ms: 40 * MIN, timezone: "America/New_York" })] });
    expect((await listTimeEntries(db, { day: "2026-03-09" })).map((e) => e.opId)).toEqual(["op-dst-0002"]);
  });

  it("a zero-length cycle is not work; a span over 24 h is refused and nothing is written", async () => {
    const focus = part();
    expect(await focus.recordFocusSessions(DAY, { count: 1, cycle: 1, spans: [span({ ms: 0 })] })).toEqual({ sessionsCompleted: 0, cycle: 1 });
    expect(await focus.recordFocusSessions(DAY, { count: 1, cycle: 1, spans: [span({ ms: 999 })] })).toEqual({ sessionsCompleted: 0, cycle: 1 });
    expect(await timeEntryTable(db).count()).toBe(0);
    const batch = [span({ opId: "op-good-0001" }), span({ opId: "op-long-0001", ms: MAX_ENTRY_MS + 1 })];
    expect(await rejection(focus.recordFocusSessions(DAY, { count: 2, cycle: 1, spans: batch }))).toMatchObject({ code: "invalid" });
    expect(await timeEntryTable(db).count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(0);
    // Exactly 24 h is the longest accepted span.
    await focus.recordFocusSessions(DAY, { count: 1, cycle: 1, spans: [span({ opId: "op-edge-0001", ms: MAX_ENTRY_MS })] });
    expect(await timeEntryTable(db).count()).toBe(1);
  });

  it("an unknown zone or op id refuses the whole batch", async () => {
    const focus = part();
    expect(await rejection(focus.recordFocusSessions(DAY, { count: 2, cycle: 1, spans: [span(), span({ opId: "op-cycle-0002", timezone: "Mars/Olympus" })] }))).toMatchObject({ code: "invalid" });
    expect(await rejection(focus.recordFocusSessions(DAY, { count: 1, cycle: 1, spans: [span({ opId: "x" })] }))).toMatchObject({ code: "invalid" });
    expect(await timeEntryTable(db).count()).toBe(0);
  });

  it("a long suspension: elapsed time comes from stored timestamps, not from ticks", async () => {
    const session = startSession(CONFIG, null, T0);
    // The tab slept for 3 hours: one catch-up call closes the cycle at the instant it really ended.
    const woke = advance(session, T0 + 3 * 60 * MIN);
    expect(woke.spans).toEqual([expect.objectContaining({ endAt: T0 + 25 * MIN, ms: 25 * MIN })]);
    // A pause is excluded: 10 min run, 20 min pause, then 15 min more -> ends 45 min after the start with 25 min focused.
    let paused: FocusSession = { ...startSession(CONFIG, null, T0), status: "paused", accumulatedMs: 10 * MIN, runningSince: null, pausedSince: T0 + 10 * MIN };
    paused = { ...paused, status: "running", runningSince: T0 + 30 * MIN, pausedSince: null };
    const done = advance(paused, T0 + 24 * 60 * MIN * 60);
    expect(done.spans).toEqual([expect.objectContaining({ endAt: T0 + 45 * MIN, ms: 25 * MIN })]);
  });
});

describe("rollback atomicity", () => {
  it("an outbox failure leaves rows, day summary and outbox unchanged", async () => {
    await part().recordFocusSessions(DAY, { count: 1, cycle: 1, spans: [span({ opId: "op-first-0001" })] });
    const before = { entries: await timeEntryTable(db).toArray(), day: await focusDayTable(db).get(DAY), outbox: await listOutbox(db) };
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("disk full"));
    await rejection(part().recordFocusSessions(DAY, { count: 1, cycle: 5, spans: [span({ opId: "op-second-001", endAt: T0 + 80 * MIN })] }));
    expect(await timeEntryTable(db).toArray()).toEqual(before.entries);
    expect(await focusDayTable(db).get(DAY)).toEqual(before.day);
    expect(await listOutbox(db)).toEqual(before.outbox);
  });

  it("a failing seam save writes neither session nor queue", async () => {
    const seam = createFocusStorage(db);
    const session = startSession(CONFIG, null, T0);
    const entry: PendingFocusEntry = { opId: "op-pending-01", day: DAY, endAt: T0, ms: 25 * MIN, timezone: "Asia/Tehran", cycle: 1, attempts: 0 };
    vi.spyOn(db.table("focusPending"), "bulkPut").mockRejectedValueOnce(new Error("quota"));
    await rejection(seam.save({ session, pending: [entry], removedOpIds: [] }));
    expect(await focusSessionTable(db).count()).toBe(0);
    expect(await focusPendingTable(db).count()).toBe(0);
  });
});

describe("tasks link", () => {
  const task = (id: string) => db.table("tasks").put({ id, title: "T", status: "open", scope: "personal", rev: 1, updatedAt: 1, done: 0 });

  it("keeps the link for an existing task, drops an unknown one, and survives the task being deleted", async () => {
    await task("task-1");
    await part().recordFocusSessions(DAY, { count: 2, cycle: 1, spans: [span({ opId: "op-linked-001", taskId: "task-1" }), span({ opId: "op-orphan-001", taskId: "gone", endAt: T0 + 60 * MIN })] });
    expect((await listTimeEntries(db, { taskId: "task-1" })).map((e) => e.opId)).toEqual(["op-linked-001"]);
    expect((await listTimeEntries(db)).find((e) => e.opId === "op-orphan-001")?.taskId).toBeNull();
    await db.table("tasks").delete("task-1");
    expect(await listTimeEntries(db, { taskId: "task-1" })).toHaveLength(1);
  });

  it("links an entry explicitly (not-found for a missing task), with one update op", async () => {
    await part().recordFocusSessions(DAY, { count: 1, cycle: 1, spans: [span()] });
    const [entry] = await listTimeEntries(db);
    expect(await rejection(linkTimeEntryToTask(db, ctx(), entry.id, "missing"))).toMatchObject({ code: "not-found" });
    await task("task-2");
    expect(await linkTimeEntryToTask(db, ctx(), entry.id, "task-2")).toMatchObject({ taskId: "task-2" });
    expect(await linkTimeEntryToTask(db, ctx(), entry.id, "task-2")).toMatchObject({ taskId: "task-2" });
    const ops = await listOutbox(db);
    expect(ops.map((op) => op.op)).toEqual(["create", "update"]);
    expect(ops[1]).toMatchObject({ baseRev: 1 });
    // The tasks table itself is only read.
    expect(await db.table("tasks").get("task-2")).toMatchObject({ rev: 1 });
  });
});

describe("profile isolation", () => {
  it("account B never sees or submits account A's session, queue or time entries", async () => {
    const a = db;
    const b = await openProfile();
    await part(a).recordFocusSessions(DAY, { count: 1, cycle: 3, spans: [span()] });
    const detachA = await attachFocusStorage(createFocusStorage(a));
    focusStore.update(() => startSession(CONFIG, "task-a", T0));
    pendingStore.add([{ opId: "op-a-pending-1", day: DAY, endAt: T0, ms: 25 * MIN, timezone: "Asia/Tehran", cycle: 1, attempts: 0 }]);
    await flushFocusStorage();
    await detachA();

    const detachB = await attachFocusStorage(createFocusStorage(b));
    expect(focusStore.get()).toBeNull();
    expect(pendingStore.get()).toEqual([]);
    const sent: string[] = [];
    await flushPending(async (entry) => void sent.push(entry.opId), { force: true });
    expect(sent).toEqual([]);
    expect(await part(b).focusToday(DAY)).toEqual({ sessionsCompleted: 0, cycle: 1 });
    expect(await listTimeEntries(b)).toEqual([]);
    await detachB();

    const again = await attachFocusStorage(createFocusStorage(a));
    expect(focusStore.get()?.taskId).toBe("task-a");
    expect(pendingStore.get().map((e) => e.opId)).toEqual(["op-a-pending-1"]);
    await again();
  });
});

describe("storage seam (session and queue in the profile DB)", () => {
  let detach: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await detach?.();
    detach = undefined;
  });

  it("a reload restores the running session from timestamps and keeps retry state and the stable opId", async () => {
    detach = await attachFocusStorage(createFocusStorage(db));
    const started = startSession(CONFIG, "t", T0);
    focusStore.update(() => started);
    const entry: PendingFocusEntry = { opId: "op-stable-0001", day: DAY, endAt: T0, ms: 25 * MIN, timezone: "Asia/Tehran", cycle: 1, attempts: 0, durable: true };
    pendingStore.add([entry]);
    pendingStore.markAttempt(entry.opId, T0 + 1);
    pendingStore.markFailed(entry.opId);
    await flushFocusStorage();
    await detach();

    detach = await attachFocusStorage(createFocusStorage(db));
    expect(focusStore.get()).toEqual(started);
    expect(pendingStore.get()).toEqual([{ ...entry, attempts: 1, firstAttemptAt: T0 + 1 }]);
    // Nothing was written to localStorage.
    expect(window.localStorage.getItem(FOCUS_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(FOCUS_PENDING_KEY)).toBeNull();
  });

  it("flush records pending cycles locally (no network), Retry/Discard are explicit, and the queue empties durably", async () => {
    detach = await attachFocusStorage(createFocusStorage(db));
    const focus = part();
    const mk = (n: number): PendingFocusEntry => ({ opId: `op-queue-000${n}`, day: DAY, endAt: T0 + n * 30 * MIN, ms: 25 * MIN, timezone: "Asia/Tehran", cycle: n, attempts: 0, durable: true });
    pendingStore.add([mk(1), mk(2)]);
    let calls = 0;
    // First flush fails for the second entry only: it stays queued with attempts 1.
    const first = await flushPending(async (entry) => {
      calls += 1;
      if (entry.opId.endsWith("2")) throw new Error("boom");
      await focus.recordFocusSessions(entry.day, { count: 1, cycle: entry.cycle, spans: [{ endAt: entry.endAt, ms: entry.ms, opId: entry.opId, timezone: entry.timezone }] });
    });
    expect(first).toEqual({ sent: 1, failed: 1 });
    expect(pendingStore.get().map((e) => [e.opId, e.attempts])).toEqual([["op-queue-0002", 1]]);
    // Automatic flush skips failed entries; explicit Retry sends it once more with the SAME opId.
    expect(await flushPending(async () => void (calls += 1))).toEqual({ sent: 0, failed: 0 });
    const retried: string[] = [];
    await flushPending(
      async (entry) => {
        retried.push(entry.opId);
        await focus.recordFocusSessions(entry.day, { count: 1, cycle: entry.cycle, spans: [{ endAt: entry.endAt, ms: entry.ms, opId: entry.opId, timezone: entry.timezone }] });
      },
      { force: true },
    );
    expect(retried).toEqual(["op-queue-0002"]);
    await flushFocusStorage();
    expect(await focusPendingTable(db).count()).toBe(0);
    expect((await focus.focusToday(DAY)).sessionsCompleted).toBe(2);
    expect(calls).toBe(2);
  });

  it("an unsent cycle survives a failed attempt and a discard is durable only when asked", async () => {
    detach = await attachFocusStorage(createFocusStorage(db));
    pendingStore.add([{ opId: "op-keep-00001", day: DAY, endAt: T0, ms: 25 * MIN, timezone: "Asia/Tehran", cycle: 1, attempts: 0 }]);
    await flushPending(async () => Promise.reject(new Error("nope")));
    await flushFocusStorage();
    expect((await focusPendingTable(db).toArray()).map((e) => e.attempts)).toEqual([1]);
    pendingStore.remove("op-keep-00001");
    await flushFocusStorage();
    expect(await focusPendingTable(db).count()).toBe(0);
  });

  it("another tab's queued cycle is merged on refresh and never dropped by this tab's save", async () => {
    detach = await attachFocusStorage(createFocusStorage(db));
    pendingStore.add([{ opId: "op-mine-00001", day: DAY, endAt: T0, ms: 25 * MIN, timezone: "Asia/Tehran", cycle: 1, attempts: 0 }]);
    await flushFocusStorage();
    // Another tab writes straight to the table.
    await focusPendingTable(db).put({ opId: "op-other-0001", day: DAY, endAt: T0 + MIN, ms: 25 * MIN, timezone: "Asia/Tehran", cycle: 2, attempts: 0 });
    pendingStore.remove("op-mine-00001");
    await flushFocusStorage();
    expect((await focusPendingTable(db).toArray()).map((e) => e.opId)).toEqual(["op-other-0001"]);
    await refreshFocusStorage();
    expect(pendingStore.get().map((e) => e.opId)).toEqual(["op-other-0001"]);
  });
});
