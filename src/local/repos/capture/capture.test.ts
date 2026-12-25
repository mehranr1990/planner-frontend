import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import { createLocalRepositories } from "../index";
import { makeRepoContext, type LocalRepoContext } from "../shared/context";
import { composeTaskCoupling } from "../shared/coupling";
import type { TaskRow } from "../shared/task-rows";
import { convertBrainDumpLineToTask, convertInboxToJournal, createCaptureSlots, createGoalsCoupling } from "./index";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";

let counter = 0;
let ids = 0;
let nowInstant = NOW;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

function context(over: Partial<LocalRepoContext> = {}): LocalRepoContext {
  return makeRepoContext({ today: () => TODAY, now: () => nowInstant, clock: () => 1000, newId: () => `id-${(ids += 1)}`, ...over });
}

function slots(over: Partial<LocalRepoContext> = {}, target: LocalDb = db) {
  return createCaptureSlots(target, context(over));
}

beforeEach(async () => {
  counter += 1;
  ids = 0;
  nowInstant = NOW;
  db = await openLocalDb(`acct-capture-${counter}`);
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

const tasksTable = () => db.table<TaskRow, string>("tasks");
const snapshotOf = async () => ({
  tasks: await tasksTable().toArray(),
  inbox: await db.table("captureInbox").toArray(),
  pages: await db.table("captureBrainDump").toArray(),
  goals: await db.table("captureGoals").toArray(),
  outbox: await listOutbox(db),
});

function linkedTask(id: string, goalId: string, over: Partial<TaskRow> = {}): TaskRow {
  return { id, title: id, scope: "personal", priority: null, energy: null, durationMinutes: null, date: null, time: null, status: "open", goalId, goalTitle: "Old", rev: 1, updatedAt: 1, done: 0, ...over };
}

describe("inbox", () => {
  it("captures with a uuid-style id, rev 1 and one create op; blank text is invalid and writes nothing", async () => {
    const { inbox } = slots();
    const item = await inbox.capture({ text: "  buy milk  " });
    expect(item).toEqual({ id: "id-1", text: "buy milk", source: "quick-add", capturedAt: NOW, state: "untriaged" });
    expect(await db.table("captureInbox").get("id-1")).toMatchObject({ rev: 1, seq: 1 });
    const outbox = await listOutbox(db);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ entityType: "inboxItem", entityId: "id-1", op: "create", status: "pending", payload: item });
    await expect(inbox.capture({ text: "   " })).rejects.toMatchObject({ code: "invalid" });
    expect(await listOutbox(db)).toHaveLength(1);
  });

  it("lists non-final items newest first, counts untriaged, and filters by state", async () => {
    const { inbox } = slots();
    nowInstant = "2026-10-13T10:00:00+03:30";
    const a = await inbox.capture({ text: "a" });
    nowInstant = "2026-10-13T11:00:00+03:30";
    const b = await inbox.capture({ text: "b" });
    const c = await inbox.capture({ text: "c" }); // same instant as b: the later capture is first
    expect((await inbox.list()).map((item) => item.id)).toEqual([c.id, b.id, a.id]);
    await inbox.archive([a.id]);
    await inbox.drop(b.id);
    expect((await inbox.list()).map((item) => item.id)).toEqual([c.id, a.id]);
    expect((await inbox.list("archived")).map((item) => item.id)).toEqual([a.id]);
    expect((await inbox.list("dropped")).map((item) => item.id)).toEqual([b.id]);
    expect(await inbox.count()).toBe(1);
  });

  it("snooze wakes at read time from the planner clock (no timer, no write) and tags the item", async () => {
    const { inbox } = slots();
    const a = await inbox.capture({ text: "dentist" });
    const b = await inbox.capture({ text: "other" });
    await inbox.snooze([a.id], "2026-10-13T18:00:00+03:30");
    expect(await inbox.count()).toBe(1);
    expect((await inbox.list("snoozed")).map((item) => item.id)).toEqual([a.id]);
    const writes = (await listOutbox(db)).length;
    nowInstant = "2026-10-13T18:00:00+03:30";
    expect(await inbox.count()).toBe(2);
    const woken = await inbox.list();
    expect(woken.map((item) => item.id)).toEqual([a.id, b.id]); // back-from-snooze first
    expect(woken[0]).toMatchObject({ state: "untriaged", backFromSnooze: true });
    expect(woken[0]).not.toHaveProperty("snoozedUntil");
    expect(await listOutbox(db)).toHaveLength(writes); // reading never writes
    // Acting on a woken item persists the wake together with the action.
    await inbox.archive([a.id]);
    expect(await db.table("captureInbox").get(a.id)).toMatchObject({ state: "archived", backFromSnooze: true });
  });

  it("snooze / archive / drop / restore follow the mock; unknown ids reject and write nothing; restore clears everything", async () => {
    const { inbox } = slots();
    const a = await inbox.capture({ text: "a" });
    const b = await inbox.capture({ text: "b" });
    const before = await snapshotOf();
    expect(await rejection(inbox.archive([a.id, "nope"]))).toMatchObject({ code: "not-found" });
    expect(await rejection(inbox.snooze([a.id], "soon"))).toMatchObject({ code: "invalid" });
    expect(await snapshotOf()).toEqual(before);
    await inbox.snooze([a.id, b.id], "2026-10-14T09:00:00+03:30");
    const outbox = await listOutbox(db);
    expect(outbox.slice(2).map((op) => [op.op, op.entityId, op.baseRev])).toEqual([["update", a.id, 1], ["update", b.id, 1]]);
    const [restored] = await inbox.restore([a.id]);
    expect(restored).toEqual({ id: a.id, text: "a", source: "quick-add", capturedAt: NOW, state: "untriaged" });
    // A no-op (archive of an archived item) writes nothing.
    await inbox.archive([b.id]);
    const count = (await listOutbox(db)).length;
    await inbox.archive([b.id]);
    expect(await listOutbox(db)).toHaveLength(count);
  });

  it("process marks task / journal / brain-dump in one op and refuses destinations with no local store", async () => {
    const { inbox } = slots();
    const a = await inbox.capture({ text: "a" });
    await tasksTable().add({ ...linkedTask("task-1", "g"), goalId: undefined, goalTitle: undefined });
    expect(await rejection(inbox.process(a.id, { to: "task" }))).toMatchObject({ code: "invalid" });
    expect(await rejection(inbox.process(a.id, { to: "task", taskId: "ghost" }))).toMatchObject({ code: "not-found" });
    for (const [to, feature] of [["event", "calendar events"], ["reminder", "reminders"]] as const) {
      const error = await rejection(inbox.process(a.id, { to }));
      expect(error).toBeInstanceOf(LocalUnavailableError);
      expect(error).toMatchObject({ feature });
    }
    expect((await inbox.list("untriaged")).map((item) => item.id)).toEqual([a.id]);
    const done = await inbox.process(a.id, { to: "task", taskId: "task-1" });
    expect(done).toMatchObject({ state: "processed", processedTo: "task", taskId: "task-1" });
    expect((await inbox.list()).map((item) => item.id)).toEqual([]);
    const b = await inbox.capture({ text: "b" });
    expect(await inbox.process(b.id, { to: "journal" })).toMatchObject({ state: "processed", processedTo: "journal" });
    const [back] = await inbox.restore([a.id]);
    expect(back).not.toHaveProperty("taskId");
    expect(back).not.toHaveProperty("processedTo");
  });

  it("refuses a Project task as a conversion target (P16)", async () => {
    const { inbox } = slots();
    const a = await inbox.capture({ text: "a" });
    await tasksTable().add({ ...linkedTask("proj-task", "g"), scope: "project" } as TaskRow);
    const error = await rejection(inbox.process(a.id, { to: "task", taskId: "proj-task" }));
    expect(error).toBeInstanceOf(LocalUnavailableError);
    expect(error).toMatchObject({ feature: "projects" });
    expect((await inbox.list("untriaged"))).toHaveLength(1);
  });

  describe("atomicConvert", () => {
    it("creates the task and marks the item processed in ONE transaction with exactly two ops", async () => {
      const { inbox } = slots();
      await tasksTable().add({ ...linkedTask("existing", "g", { order: 4 }) });
      const item = await inbox.capture({ text: "call mom tomorrow at 5", source: "voice" });
      const result = await inbox.atomicConvert!(item.id, { to: "task", title: "Call mom", sourceText: item.text, date: TODAY, time: "17:00", priority: "high" });
      expect(result).toMatchObject({ id: item.id, state: "processed", processedTo: "task" });
      const task = await tasksTable().get(result.taskId!);
      expect(task).toMatchObject({
        title: "Call mom",
        scope: "personal",
        status: "open",
        date: TODAY,
        time: "17:00",
        priority: "high",
        order: 5,
        createdAt: NOW,
        description: "call mom tomorrow at 5",
        rev: 1,
        done: 0,
        activity: [{ kind: "created", source: "inbox-voice" }],
      });
      const outbox = (await listOutbox(db)).slice(1);
      expect(outbox.map((op) => [op.entityType, op.op, op.entityId, op.baseRev])).toEqual([
        ["task", "create", task!.id, undefined],
        ["inboxItem", "update", item.id, 1],
      ]);
    });

    it("is idempotent for the same destination, refuses another, and a changed capture conflicts", async () => {
      const { inbox } = slots();
      const item = await inbox.capture({ text: "x" });
      await expect(inbox.atomicConvert!(item.id, { to: "task", title: "x", sourceText: "different" })).rejects.toMatchObject({ code: "conflict" });
      const first = await inbox.atomicConvert!(item.id, { to: "task", title: "x" });
      const again = await inbox.atomicConvert!(item.id, { to: "task", title: "x" });
      expect(again.taskId).toBe(first.taskId);
      expect(await tasksTable().count()).toBe(1);
      const journal = await inbox.capture({ text: "j" });
      await inbox.process(journal.id, { to: "journal" });
      await expect(inbox.atomicConvert!(journal.id, { to: "task", title: "j" })).rejects.toMatchObject({ code: "invalid" });
      const dropped = await inbox.capture({ text: "d" });
      await inbox.drop(dropped.id);
      await expect(inbox.atomicConvert!(dropped.id, { to: "task", title: "d" })).rejects.toMatchObject({ code: "invalid" });
    });

    it("validates before writing anything; note and Project destinations refuse honestly", async () => {
      const { inbox } = slots();
      const item = await inbox.capture({ text: "x" });
      const before = await snapshotOf();
      for (const input of [{ title: "  " }, { title: "x", date: "2026-13-40" }, { title: "x", time: "09:00" }, { title: "x", date: TODAY, time: "25:00" }]) {
        expect(await rejection(inbox.atomicConvert!(item.id, { to: "task", ...input }))).toMatchObject({ code: "invalid" });
      }
      expect(await rejection(inbox.atomicConvert!(item.id, { to: "note", title: "  " }))).toMatchObject({ code: "invalid" });
      expect(await rejection(inbox.atomicConvert!("nope", { to: "task", title: "x" }))).toMatchObject({ code: "not-found" });
      expect(await snapshotOf()).toEqual(before);
    });

    it("rolls back the task when a write after it throws (rows and outbox unchanged)", async () => {
      let clockCalls = 0;
      const { inbox } = slots({ clock: () => { clockCalls += 1; if (clockCalls === 2) throw new Error("boom after the task row"); return 1000; } });
      const item = await inbox.capture({ text: "x" }); // clock call 1
      clockCalls = 0;
      const before = await snapshotOf();
      await expect(inbox.atomicConvert!(item.id, { to: "task", title: "x" })).rejects.toThrow();
      expect(await snapshotOf()).toEqual(before);
    });

    it("rolls back everything when the outbox write fails", async () => {
      const { inbox } = slots();
      const item = await inbox.capture({ text: "x" });
      const before = await snapshotOf();
      let calls = 0;
      const add = db.outbox.add.bind(db.outbox);
      vi.spyOn(db.outbox, "add").mockImplementation(((row: Parameters<typeof add>[0]) => {
        calls += 1;
        return calls === 2 ? Promise.reject(new Error("outbox full")) : add(row);
      }) as typeof db.outbox.add);
      await expect(inbox.atomicConvert!(item.id, { to: "task", title: "x" })).rejects.toThrow();
      vi.restoreAllMocks();
      expect(await snapshotOf()).toEqual(before);
    });

    it("two connections converting the same item at once create exactly one task", async () => {
      const db2 = new Dexie(dbNameFor(`acct-capture-${counter}`));
      applyMigrations(db2);
      await db2.open();
      const one = slots();
      const two = slots({ newId: () => `other-${(ids += 1)}` }, db2 as unknown as LocalDb);
      const item = await one.inbox.capture({ text: "race" });
      const results = await Promise.allSettled([
        one.inbox.atomicConvert!(item.id, { to: "task", title: "race" }),
        two.inbox.atomicConvert!(item.id, { to: "task", title: "race" }),
      ]);
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
      expect(await tasksTable().count()).toBe(1);
      const taskOps = (await listOutbox(db)).filter((op) => op.entityType === "task");
      expect(taskOps).toHaveLength(1);
      expect((await db.table("captureInbox").get(item.id))?.rev).toBe(2);
      db2.close();
    });
  });
});

describe("inbox to note / journal in one transaction", () => {
  const notes = () => db.table("notesNotes");

  it("atomicConvert to a note creates the note and marks the item processed: exactly two ops, idempotent repeat", async () => {
    const { inbox } = slots();
    const item = await inbox.capture({ text: "Reading list\nbook one\nbook two" });
    const result = await inbox.atomicConvert!(item.id, { to: "note", title: "Reading list", sourceText: item.text });
    expect(result).toMatchObject({ state: "processed", processedTo: "note", destinationId: expect.any(String) });
    const stored = (await notes().get(result.destinationId!)) as { note: { title: string; content: { content: string } } };
    expect(stored.note.title).toBe("Reading list");
    expect(stored.note.content.content).toBe("Reading list\nbook one\nbook two");
    const ops = (await listOutbox(db)).slice(1);
    expect(ops.map((op) => [op.entityType, op.op, op.entityId, op.baseRev])).toEqual([
      ["note", "create", result.destinationId, undefined],
      ["inboxItem", "update", item.id, 1],
    ]);
    const again = await inbox.atomicConvert!(item.id, { to: "note", title: "Reading list" });
    expect(again.destinationId).toBe(result.destinationId);
    expect(await notes().count()).toBe(1);
    expect(await listOutbox(db)).toHaveLength(3);
    await expect(inbox.atomicConvert!(item.id, { to: "task", title: "x" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("process(note) uses the first line as the title; a stale sourceText conflicts", async () => {
    const { inbox } = slots();
    const item = await inbox.capture({ text: "Title line\nbody" });
    await expect(inbox.atomicConvert!(item.id, { to: "note", title: "x", sourceText: "other" })).rejects.toMatchObject({ code: "conflict" });
    const done = await inbox.process(item.id, { to: "note" });
    expect(done.processedTo).toBe("note");
    expect(((await notes().get(done.destinationId!)) as { note: { title: string } }).note.title).toBe("Title line");
  });

  it("rolls back note and marker together when the second write throws or the outbox fails", async () => {
    const { inbox } = slots();
    const item = await inbox.capture({ text: "x" });
    const snap = async () => ({ ...(await snapshotOf()), notes: await notes().toArray() });
    const before = await snap();
    let calls = 0;
    const failing = slots({ clock: () => { calls += 1; if (calls === 2) throw new Error("boom"); return 1000; } });
    await expect(failing.inbox.atomicConvert!(item.id, { to: "note", title: "x" })).rejects.toThrow();
    expect(await snap()).toEqual(before);
    let adds = 0;
    const add = db.outbox.add.bind(db.outbox);
    vi.spyOn(db.outbox, "add").mockImplementation(((row: Parameters<typeof add>[0]) => {
      adds += 1;
      return adds === 2 ? Promise.reject(new Error("outbox full")) : add(row);
    }) as typeof db.outbox.add);
    await expect(inbox.atomicConvert!(item.id, { to: "note", title: "x" })).rejects.toThrow();
    vi.restoreAllMocks();
    expect(await snap()).toEqual(before);
  });

  it("convertInboxToJournal appends the line and marks the item in one transaction, rolls back together, refuses a second conversion", async () => {
    const { inbox } = slots();
    const item = await inbox.capture({ text: "dear diary" });
    const before = await snapshotOf();
    const journalBefore = await db.table("notesJournal").toArray();
    let calls = 0;
    const failing = context({ clock: () => { calls += 1; if (calls === 2) throw new Error("boom"); return 1000; } });
    await expect(convertInboxToJournal(db, failing, item.id, TODAY)).rejects.toThrow();
    expect(await snapshotOf()).toEqual(before);
    expect(await db.table("notesJournal").toArray()).toEqual(journalBefore);
    const done = await convertInboxToJournal(db, context(), item.id, TODAY);
    expect(done.item).toMatchObject({ state: "processed", processedTo: "journal", destinationDay: TODAY });
    expect(done.entry.text).toContain("dear diary");
    expect(done.previous).toBeNull();
    const ops = (await listOutbox(db)).slice(1);
    expect(ops.map((op) => [op.entityType, op.op, op.entityId])).toEqual([["journal", "create", TODAY], ["inboxItem", "update", item.id]]);
    expect(JSON.stringify(ops[0]!.payload)).not.toContain("dear diary"); // journal op carries ids and rev only
    await expect(convertInboxToJournal(db, context(), item.id, TODAY)).rejects.toMatchObject({ code: "invalid" });
    await expect(convertInboxToJournal(db, context(), "nope", TODAY)).rejects.toMatchObject({ code: "not-found" });
  });
});

describe("brain dump", () => {
  it("adds lines, saves keeping sort tags, trims trailing blanks, and stamps savedAt", async () => {
    const { brainDump } = slots();
    expect(await brainDump.page(TODAY)).toEqual({ day: TODAY, lines: [], savedAt: null });
    await expect(brainDump.page("2026-99-99")).rejects.toMatchObject({ code: "invalid" });
    await expect(brainDump.add(TODAY, "  ")).rejects.toMatchObject({ code: "invalid" });
    const line = await brainDump.add(TODAY, "  first  ");
    expect(line).toEqual({ id: "id-1", text: "first" });
    let page = await brainDump.save(TODAY, [{ id: "id-1", text: "first!" }, { id: "n", text: "second" }, { id: "blank", text: "" }]);
    expect(page.lines).toEqual([{ id: "id-1", text: "first!" }, { id: "n", text: "second" }]);
    expect(page.savedAt).toBe(NOW);
    await brainDump.strike(TODAY, ["n"], true);
    page = await brainDump.save(TODAY, [{ id: "id-1", text: "first!" }, { id: "n", text: "second again" }]);
    expect(page.lines[1]).toEqual({ id: "n", text: "second again", struck: true });
    await expect(brainDump.save(TODAY, [{ id: "a", text: "x" }, { id: "a", text: "y" }])).rejects.toMatchObject({ code: "invalid" });
    const outbox = await listOutbox(db);
    expect(outbox.map((op) => [op.entityType, op.op, op.entityId, op.baseRev])).toEqual([
      ["brainDumpPage", "create", TODAY, undefined],
      ["brainDumpPage", "update", TODAY, 1],
      ["brainDumpPage", "update", TODAY, 2],
      ["brainDumpPage", "update", TODAY, 3],
    ]);
  });

  it("pages lists written days newest first and always today", async () => {
    const { brainDump } = slots();
    expect(await brainDump.pages()).toEqual([{ day: TODAY, lineCount: 0, unsortedCount: 0 }]);
    await brainDump.add("2026-10-01", "old");
    const line = await brainDump.add("2026-10-12", "y");
    await brainDump.add("2026-10-12", "z");
    await brainDump.strike("2026-10-12", [line.id], true);
    expect(await brainDump.pages()).toEqual([
      { day: TODAY, lineCount: 0, unsortedCount: 0 },
      { day: "2026-10-12", lineCount: 2, unsortedCount: 1 },
      { day: "2026-10-01", lineCount: 1, unsortedCount: 1 },
    ]);
  });

  it("sort tags lines; unknown ids reject and tag nothing; task needs an existing Personal task", async () => {
    const { brainDump } = slots();
    const a = await brainDump.add(TODAY, "a");
    const b = await brainDump.add(TODAY, "b");
    await tasksTable().add(linkedTask("t1", "g"));
    const before = await snapshotOf();
    await expect(brainDump.sort(TODAY, [a.id, "nope"], { to: "journal", day: TODAY })).rejects.toMatchObject({ code: "not-found" });
    await expect(brainDump.sort(TODAY, [a.id], { to: "task" })).rejects.toMatchObject({ code: "invalid" });
    await expect(brainDump.sort(TODAY, [a.id], { to: "task", taskId: "ghost" })).rejects.toMatchObject({ code: "not-found" });
    expect(await snapshotOf()).toEqual(before);
    let page = await brainDump.sort(TODAY, [a.id], { to: "task", day: "2026-10-14", taskId: "t1" });
    expect(page.lines[0]).toEqual({ id: a.id, text: "a", sortedTo: "task", sortedDay: "2026-10-14", taskId: "t1" });
    page = await brainDump.sort(TODAY, [b.id], { to: "event", day: "2026-10-15" });
    expect(page.lines[1]).toMatchObject({ sortedTo: "event", sortedDay: "2026-10-15" });
    page = await brainDump.unsort(TODAY, [a.id, b.id]);
    expect(page.lines).toEqual([{ id: a.id, text: "a" }, { id: b.id, text: "b" }]);
    await tasksTable().add({ ...linkedTask("pt", "g"), scope: "project" } as TaskRow);
    expect(await rejection(brainDump.sort(TODAY, [a.id], { to: "task", taskId: "pt" }))).toMatchObject({ feature: "projects" });
  });

  it("send to Inbox creates the inbox items and tags the lines in one transaction; unsort drops the item", async () => {
    const { brainDump, inbox } = slots();
    const a = await brainDump.add(TODAY, "idea one");
    await brainDump.save(TODAY, [{ id: a.id, text: "idea one" }, { id: "blank", text: "" }, { id: "b", text: "idea two" }]);
    const before = (await listOutbox(db)).length;
    const page = await brainDump.sendToInbox(TODAY, [a.id, "blank", "b"]);
    expect(page.lines[0]).toMatchObject({ sortedTo: "inbox", inboxItemId: expect.any(String) });
    expect(page.lines[1]).toEqual({ id: "blank", text: "" });
    expect((await inbox.list()).map((item) => [item.text, item.source])).toEqual([["idea two", "brain-dump"], ["idea one", "brain-dump"]]);
    const ops = (await listOutbox(db)).slice(before);
    expect(ops.map((op) => [op.entityType, op.op])).toEqual([["inboxItem", "create"], ["inboxItem", "create"], ["brainDumpPage", "update"]]);
    const after = await brainDump.unsort(TODAY, [a.id]);
    expect(after.lines[0]).toEqual({ id: a.id, text: "idea one" });
    expect((await inbox.list()).map((item) => item.text)).toEqual(["idea two"]);
    expect((await inbox.list("dropped")).map((item) => item.text)).toEqual(["idea one"]);
  });

  it("remove / clear / restore round-trip (positions, inbox items created by clear are dropped on restore)", async () => {
    const { brainDump, inbox } = slots();
    await brainDump.save(TODAY, [{ id: "a", text: "a" }, { id: "b", text: "b" }, { id: "c", text: "c" }, { id: "d", text: "d" }]);
    await brainDump.strike(TODAY, ["b"], true);
    const removed = await brainDump.remove(TODAY, ["a", "c"]);
    expect(removed.page.lines.map((line) => line.id)).toEqual(["b", "d"]);
    expect(removed.restore).toMatchObject({ day: TODAY, positions: [0, 2], inboxItemIds: [] });
    const back = await brainDump.restore(removed.restore);
    expect(back.lines.map((line) => line.id)).toEqual(["a", "b", "c", "d"]);
    await expect(brainDump.remove(TODAY, ["zzz"])).rejects.toMatchObject({ code: "not-found" });

    const cleared = await brainDump.clear(TODAY, "inbox");
    expect(cleared.page.lines).toEqual([]);
    expect(cleared.restore.inboxItemIds).toHaveLength(3); // a, c, d (b is struck)
    expect(await inbox.count()).toBe(3);
    const restored = await brainDump.restore(cleared.restore);
    expect(restored.lines.map((line) => [line.id, line.sortedTo])).toEqual([["a", undefined], ["b", undefined], ["c", undefined], ["d", undefined]]);
    expect(restored.lines[1]).toMatchObject({ struck: true });
    expect(await inbox.count()).toBe(0);

    const keep = await brainDump.clear(TODAY, "keep");
    expect(keep.page.lines.map((line) => line.id)).toEqual(["a", "c", "d"]);
  });

  it("convertBrainDumpLineToTask commits the task and the line's tag together; a failure after the task rolls both back", async () => {
    const { brainDump } = slots();
    const line = await brainDump.add(TODAY, "write the report");
    const done = await convertBrainDumpLineToTask(db, context(), { day: TODAY, lineId: line.id, task: { title: "Write the report", date: "2026-10-14" } });
    expect(done.task).toMatchObject({ title: "Write the report", scope: "personal", date: "2026-10-14", order: 0, activity: [{ kind: "created", source: "manual" }] });
    expect(done.page.lines[0]).toEqual({ id: line.id, text: "write the report", sortedTo: "task", sortedDay: "2026-10-14", taskId: done.task.id });
    const ops = (await listOutbox(db)).slice(1);
    expect(ops.map((op) => [op.entityType, op.op])).toEqual([["task", "create"], ["brainDumpPage", "update"]]);

    const before = await snapshotOf();
    let calls = 0;
    const failing = context({ clock: () => { calls += 1; if (calls === 2) throw new Error("boom"); return 1000; } });
    await expect(convertBrainDumpLineToTask(db, failing, { day: TODAY, lineId: line.id, task: { title: "again" } })).rejects.toThrow();
    expect(await snapshotOf()).toEqual(before);
    await expect(convertBrainDumpLineToTask(db, context(), { day: TODAY, lineId: "ghost", task: { title: "x" } })).rejects.toMatchObject({ code: "not-found" });
    expect(await rejection(convertBrainDumpLineToTask(db, context(), { day: TODAY, lineId: line.id, task: { title: "x", scope: "project" } }))).toMatchObject({ feature: "projects" });
    expect(await rejection(convertBrainDumpLineToTask(db, context(), { day: TODAY, lineId: line.id, task: { title: "x", project: "Apollo" } }))).toMatchObject({ feature: "projects" });
    expect(await snapshotOf()).toEqual(before);
  });
});

describe("goals", () => {
  it("creates (newest first), validates, and lists by lifecycle", async () => {
    const { goals } = slots();
    await expect(goals.create({ title: "  " })).rejects.toMatchObject({ code: "invalid" });
    await expect(goals.create({ title: "x", dueDay: "2026-99-01" })).rejects.toMatchObject({ code: "invalid" });
    await expect(goals.create({ title: "x", measure: { current: 0, target: 0, unit: "km" } })).rejects.toMatchObject({ code: "invalid" });
    expect(await listOutbox(db)).toEqual([]);
    const first = await goals.create({ title: "First" });
    const goal = await goals.create({
      title: "Ship a book",
      area: "Writing",
      dueDay: "2026-12-01",
      milestones: [{ title: "Outline", dueDay: "2026-10-20" }, { title: "Draft", dueDay: null }],
    });
    expect(goal).toMatchObject({ lifecycle: "active", progress: 0, nextStep: "Draft", status: "on-track", area: "Writing" });
    expect(goal.milestones?.map((item) => item.title)).toEqual(["Outline", "Draft"]);
    expect(goal).not.toHaveProperty("rev");
    expect((await goals.list()).map((item) => item.id)).toEqual([goal.id, first.id]);
    expect(await goals.get("nope")).toBeNull();
    const outbox = await listOutbox(db);
    expect(outbox.map((op) => [op.entityType, op.op, op.entityId])).toEqual([["goal", "create", first.id], ["goal", "create", goal.id], ["lifeArea", "create", "id-5"]]);
    const measured = await goals.update(goal.id, { measure: { current: 3, target: 12, unit: "chapters" }, area: null });
    expect(measured.progress).toBe(0.25);
    expect(measured.area).toBeUndefined();
    await expect(goals.update("nope", { title: "x" })).rejects.toMatchObject({ code: "not-found" });
  });

  it("archives, restores and completes (completedDay = planner today)", async () => {
    const { goals } = slots();
    const goal = await goals.create({ title: "Run 100 km" });
    await goals.setLifecycle(goal.id, "archived");
    expect((await goals.list("archived")).map((item) => item.id)).toEqual([goal.id]);
    expect(await goals.list()).toEqual([]);
    await goals.setLifecycle(goal.id, "active");
    expect(await goals.setLifecycle(goal.id, "completed")).toMatchObject({ progress: 1, completedDay: TODAY, lifecycle: "completed" });
    expect((await goals.setLifecycle(goal.id, "active")).completedDay).toBeUndefined();
    await expect(goals.setLifecycle(goal.id, "bogus" as never)).rejects.toMatchObject({ code: "invalid" });
  });

  it("adds and reaches milestones; progress follows the reached share", async () => {
    const { goals } = slots();
    const goal = await goals.create({
      title: "Launch",
      milestones: ["Brief", "Research", "Design", "Development", "Beta"].map((title) => ({ title, dueDay: null })),
    });
    const added = await goals.addMilestone(goal.id, { title: "Polish", dueDay: null }, 4);
    expect(added.milestones?.map((item) => item.title)).toEqual(["Brief", "Research", "Design", "Development", "Polish", "Beta"]);
    const id = added.milestones![3]!.id;
    const reached = await goals.setMilestoneDone(goal.id, id, true);
    expect(reached.milestones?.[3]?.doneDay).toBe(TODAY);
    expect(reached.progress).toBeCloseTo(1 / 6, 5);
    expect(reached.nextStep).toBe("Research"); // the milestone after the one in progress (mock rule)
    const reopened = await goals.setMilestoneDone(goal.id, id, false);
    expect(reopened.progress).toBe(0);
    await expect(goals.setMilestoneDone(goal.id, "nope", true)).rejects.toMatchObject({ code: "not-found" });
    await expect(goals.addMilestone("nope", { title: "x", dueDay: null })).rejects.toMatchObject({ code: "not-found" });
    await expect(goals.addMilestone(goal.id, { title: " ", dueDay: null })).rejects.toMatchObject({ code: "invalid" });
  });

  it("a rename copies goalTitle onto linked tasks only, in one transaction (goal op + one task op each)", async () => {
    const { goals } = slots();
    const goal = await goals.create({ title: "Launch Planner v1" });
    const other = await goals.create({ title: "Other" });
    await tasksTable().bulkAdd([
      linkedTask("t1", goal.id, { goalTitle: "Launch Planner v1" }),
      linkedTask("t2", goal.id, { goalTitle: "Launch Planner v1", status: "done", done: 1 }),
      linkedTask("t3", other.id, { goalTitle: "Other" }),
    ]);
    const before = (await listOutbox(db)).length;
    const updated = await goals.update(goal.id, { title: "  Launch Planner 1.0 " });
    expect(updated.title).toBe("Launch Planner 1.0");
    expect((await tasksTable().get("t1"))).toMatchObject({ goalTitle: "Launch Planner 1.0", rev: 2 });
    expect((await tasksTable().get("t2"))).toMatchObject({ goalTitle: "Launch Planner 1.0", rev: 2, done: 1 });
    expect((await tasksTable().get("t3"))).toMatchObject({ goalTitle: "Other", rev: 1 });
    const ops = (await listOutbox(db)).slice(before);
    expect(ops.map((op) => [op.entityType, op.op, op.entityId, op.baseRev]).sort()).toEqual(
      [["goal", "update", goal.id, 1], ["task", "update", "t1", 1], ["task", "update", "t2", 1]].sort(),
    );
    // Linked tasks: open first (dated before undated), then done.
    await tasksTable().update("t1", { date: null });
    await tasksTable().add(linkedTask("t4", goal.id, { date: TODAY }));
    expect((await goals.tasks(goal.id)).map((task) => task.id)).toEqual(["t4", "t1", "t2"]);
    expect((await goals.tasks(goal.id))[0]).not.toHaveProperty("rev");
    await expect(goals.tasks("nope")).rejects.toMatchObject({ code: "not-found" });
  });

  it("rolls the whole rename back when a write after the task updates throws, or the outbox fails", async () => {
    const goalCtx = context();
    const { goals } = createCaptureSlots(db, goalCtx);
    const goal = await goals.create({ title: "Before" });
    await tasksTable().bulkAdd([linkedTask("t1", goal.id, { goalTitle: "Before" }), linkedTask("t2", goal.id, { goalTitle: "Before" })]);
    const before = await snapshotOf();

    let calls = 0;
    const failing = createCaptureSlots(db, context({ clock: () => { calls += 1; if (calls === 2) throw new Error("boom"); return 1000; } }));
    await expect(failing.goals.update(goal.id, { title: "After" })).rejects.toThrow();
    expect(await snapshotOf()).toEqual(before);

    let adds = 0;
    const add = db.outbox.add.bind(db.outbox);
    vi.spyOn(db.outbox, "add").mockImplementation(((row: Parameters<typeof add>[0]) => {
      adds += 1;
      return adds === 3 ? Promise.reject(new Error("outbox full")) : add(row);
    }) as typeof db.outbox.add);
    await expect(goals.update(goal.id, { title: "After" })).rejects.toThrow();
    vi.restoreAllMocks();
    expect(await snapshotOf()).toEqual(before);
  });

  it("two connections renaming the same goal: both commit in order and no linked task is left stale", async () => {
    const db2 = new Dexie(dbNameFor(`acct-capture-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const one = slots();
    const two = slots({}, db2 as unknown as LocalDb);
    const goal = await one.goals.create({ title: "Start" });
    await tasksTable().add(linkedTask("t1", goal.id, { goalTitle: "Start" }));
    await Promise.all([one.goals.update(goal.id, { title: "One" }), two.goals.update(goal.id, { title: "Two" })]);
    const stored = (await db.table("captureGoals").get(goal.id)) as { title: string; rev: number };
    expect(stored.rev).toBe(3);
    expect((await tasksTable().get("t1"))?.goalTitle).toBe(stored.title);
    expect((await tasksTable().get("t1"))?.rev).toBe(3);
    db2.close();
  });
});

describe("goals coupling for the Tasks repository", () => {
  it("resolveGoal returns the stored title (any lifecycle) or null; composed coupling joins the goals table", async () => {
    const { goals } = slots();
    const goal = await goals.create({ title: "Read 12 books" });
    const coupling = createGoalsCoupling(context())!;
    expect(coupling.tableNames).toEqual(["captureGoals"]);
    expect(await coupling.resolveGoal!(db, goal.id)).toEqual({ title: "Read 12 books" });
    await goals.setLifecycle(goal.id, "archived");
    expect(await coupling.resolveGoal!(db, goal.id)).toEqual({ title: "Read 12 books" });
    expect(await coupling.resolveGoal!(db, "ghost")).toBeNull();
    const composed = composeTaskCoupling(coupling);
    expect(await composed.resolveGoal!(db, goal.id)).toEqual({ title: "Read 12 books" });
  });
});

describe("tasks repository goal links (lane A + lane C wired by createLocalRepositories)", () => {
  it("create/update with goalId resolves the title from the goals table; a rename follows; unknown goal is not-found", async () => {
    const repos = createLocalRepositories(db, { today: () => TODAY, now: () => nowInstant });
    const goal = await repos.goals.create({ title: "Launch" });
    const task = await repos.tasks.create({ title: "Plan", goalId: goal.id });
    expect(task).toMatchObject({ goalId: goal.id, goalTitle: "Launch" });
    await expect(repos.tasks.create({ title: "x", goalId: "nope" })).rejects.toMatchObject({ code: "not-found" });
    await repos.goals.update(goal.id, { title: "Launch 2" });
    expect((await repos.tasks.get(task.id))?.goalTitle).toBe("Launch 2");
    expect(await repos.goals.tasks(goal.id)).toHaveLength(1);
  });
});

describe("migration v5", () => {
  it("adds only the capture tables and keeps v1-v4 data", async () => {
    for (const name of ["captureInbox", "captureBrainDump", "captureGoals"]) expect(db.tables.map((t) => t.name)).toContain(name);
    expect(db.table("captureInbox").schema.indexes.map((i) => i.name)).toEqual(["state", "seq", "updatedAt"]);
    expect(db.table("captureBrainDump").schema.primKey.name).toBe("day");
  });
});
