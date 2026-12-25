import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../db";
import { makeRepoContext, type LocalRepoContext } from "../shared/context";
import type { TaskRow } from "../shared/task-rows";
import { createLocalCaptureGap } from "./capture-gap";
import { createLocalGoalManagement } from "./goals-manage";
import { createCaptureSlots } from "./index";
import type { TriageBody } from "./inbox-convert";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";

let counter = 0;
let ids = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

function context(): LocalRepoContext {
  return makeRepoContext({ today: () => TODAY, now: () => NOW, clock: () => 1000, newId: () => `id-${(ids += 1)}` });
}

beforeEach(async () => {
  counter += 1;
  ids = 0;
  db = await openLocalDb(`acct-capture2-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

const tasksTable = () => db.table<TaskRow, string>("tasks");
const slots = (target: LocalDb = db) => createCaptureSlots(target, context());
const ops = async () => (await listOutbox(db)).map((op) => [op.entityType, op.op, op.entityId]);
const snapshotOf = async () => ({
  tasks: await tasksTable().toArray(),
  inbox: await db.table("captureInbox").toArray(),
  pages: await db.table("captureBrainDump").toArray(),
  goals: await db.table("captureGoals").toArray(),
  log: await db.table("captureGoalLog").toArray(),
  areas: await db.table("captureLifeAreas").toArray(),
  journal: await db.table("notesJournal").toArray(),
  blocks: await db.table("planBlocks").toArray(),
  reminders: await db.table("habitReminders").toArray(),
  outbox: await listOutbox(db),
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

/** Makes the Nth outbox write fail: the whole transaction must roll back. */
function failOutboxAt(n: number): void {
  let adds = 0;
  const add = db.outbox.add.bind(db.outbox);
  vi.spyOn(db.outbox, "add").mockImplementation(((row: Parameters<typeof add>[0]) => {
    adds += 1;
    return adds === n ? Promise.reject(new Error("outbox full")) : add(row);
  }) as typeof db.outbox.add);
}

const plainTask = (id: string, over: Partial<TaskRow> = {}): TaskRow =>
  ({ id, title: id, scope: "personal", priority: null, energy: null, durationMinutes: null, date: null, time: null, status: "open", rev: 1, updatedAt: 1, done: 0, ...over }) as TaskRow;

const eventBody = (over: Partial<Extract<TriageBody, { action: "CREATE_EVENT" }>["event"]> = {}): TriageBody => ({
  action: "CREATE_EVENT",
  event: { title: "Dentist", schedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${TODAY}T10:00`, localEnd: `${TODAY}T11:00` }, ...over },
});
const reminderBody = (over: Record<string, unknown> = {}): TriageBody =>
  ({ action: "CREATE_REMINDER", reminder: { title: "Call", rule: { version: 1, kind: "LOCAL", startDate: TODAY, time: "18:00" }, channels: ["IN_APP"], ...over } }) as TriageBody;

describe("inbox.convert (the conversion dialog's triage)", () => {
  it("Journal: the entry line and the processed marker are ONE transaction with exactly two ops", async () => {
    const { inbox } = slots();
    const item = await inbox.capture({ text: "remember the milk" });
    const done = await inbox.convert!(item.id, { action: "CREATE_JOURNAL", journal: { content: { format: "MARKDOWN", version: 1, content: item.text }, localDate: TODAY } }, item.text);
    expect(done).toMatchObject({ state: "processed", processedTo: "journal", destinationDay: TODAY });
    expect((await db.table("notesJournal").get(TODAY)).entry.text).toContain("remember the milk");
    expect((await ops()).slice(1)).toEqual([["journal", "create", TODAY], ["inboxItem", "update", item.id]]);
    // Same destination again is a no-op, another one is refused.
    const count = (await listOutbox(db)).length;
    expect(await inbox.convert!(item.id, { action: "CREATE_JOURNAL", journal: { content: { format: "MARKDOWN", version: 1, content: item.text }, localDate: TODAY } }, item.text)).toMatchObject({ state: "processed" });
    expect(await listOutbox(db)).toHaveLength(count);
    expect(await rejection(inbox.convert!(item.id, eventBody(), item.text))).toMatchObject({ code: "invalid" });
  });

  it("rolls everything back when the second op cannot be written", async () => {
    const { inbox } = slots();
    const item = await inbox.capture({ text: "rollback me" });
    const before = await snapshotOf();
    failOutboxAt(2);
    await expect(inbox.convert!(item.id, { action: "CREATE_JOURNAL", journal: { content: { format: "MARKDOWN", version: 1, content: item.text }, localDate: TODAY } }, item.text)).rejects.toThrow();
    vi.restoreAllMocks();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
    expect(await snapshotOf()).toEqual(before);
  });

  it("a changed capture text, a dropped capture and an unknown id write nothing", async () => {
    const { inbox } = slots();
    const item = await inbox.capture({ text: "one" });
    const before = await snapshotOf();
    expect(await rejection(inbox.convert!(item.id, eventBody(), "edited elsewhere"))).toMatchObject({ code: "conflict" });
    expect(await rejection(inbox.convert!("ghost", eventBody(), undefined))).toMatchObject({ code: "not-found" });
    expect(await snapshotOf()).toEqual(before);
    await inbox.drop(item.id);
    expect(await rejection(inbox.convert!(item.id, eventBody(), undefined))).toMatchObject({ code: "invalid" });
  });

  it("append to a journal entry checks its revision", async () => {
    const { inbox } = slots();
    const first = await inbox.capture({ text: "first" });
    await inbox.convert!(first.id, { action: "CREATE_JOURNAL", journal: { content: { format: "MARKDOWN", version: 1, content: "first" }, localDate: TODAY } }, "first");
    const second = await inbox.capture({ text: "second" });
    const append = (rev: number): TriageBody => ({ action: "APPEND_JOURNAL", journalId: TODAY, targetRevision: rev, content: { format: "MARKDOWN", version: 1, content: "second" } });
    const before = await snapshotOf();
    expect(await rejection(inbox.convert!(second.id, append(9), "second"))).toMatchObject({ code: "conflict" });
    expect(await snapshotOf()).toEqual(before);
    const rev = (await db.table("notesJournal").get(TODAY)).rev as number;
    expect(await inbox.convert!(second.id, append(rev), "second")).toMatchObject({ state: "processed", processedTo: "journal", destinationDay: TODAY });
    expect((await db.table("notesJournal").get(TODAY)).entry.text).toContain("second");
  });

  it("Brain Dump: the page line and the marker commit together; a stale page revision is a conflict", async () => {
    const { inbox, brainDump } = slots();
    const item = await inbox.capture({ text: "a thought" });
    const before = await snapshotOf();
    expect(await rejection(inbox.convert!(item.id, { action: "CREATE_BRAIN_DUMP", day: TODAY, targetRevision: 3 }, item.text))).toMatchObject({ code: "conflict" });
    expect(await snapshotOf()).toEqual(before);
    const done = await inbox.convert!(item.id, { action: "CREATE_BRAIN_DUMP", day: TODAY, targetRevision: 0 }, item.text);
    expect(done).toMatchObject({ state: "processed", processedTo: "brain-dump", destinationDay: TODAY });
    expect((await brainDump.page(TODAY)).lines.map((line) => line.text)).toEqual(["a thought"]);
    expect((await ops()).slice(1)).toEqual([["brainDumpPage", "create", TODAY], ["inboxItem", "update", item.id]]);
    // LINK needs the page.
    const other = await inbox.capture({ text: "other" });
    expect(await rejection(inbox.convert!(other.id, { action: "LINK_BRAIN_DUMP", day: "2026-01-01", targetRevision: 0 }, "other"))).toMatchObject({ code: "not-found" });
  });

  it("Event: one block row (create op) and the marker; a bad schedule writes nothing", async () => {
    const { inbox } = slots();
    const item = await inbox.capture({ text: "dentist" });
    const before = await snapshotOf();
    const bad = eventBody({ schedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${TODAY}T11:00`, localEnd: `${TODAY}T10:00` } });
    expect(await rejection(inbox.convert!(item.id, bad, item.text))).toMatchObject({ code: "invalid" });
    expect(await snapshotOf()).toEqual(before);
    const done = await inbox.convert!(item.id, eventBody({ description: "bring the card" }), item.text);
    expect(done).toMatchObject({ state: "processed", processedTo: "event" });
    const block = await db.table("planBlocks").get(done.destinationId!);
    expect(block).toMatchObject({ title: "Dentist", kind: "event", calendarKind: "EVENT", calendar: { description: "bring the card", status: "ACTIVE" } });
    expect((await ops()).slice(1)).toEqual([["block", "create", done.destinationId], ["inboxItem", "update", item.id]]);
  });

  it("Reminder: one reminder row (create op) and the marker; email is refused offline", async () => {
    const { inbox } = slots();
    const item = await inbox.capture({ text: "call mom" });
    const before = await snapshotOf();
    expect(await rejection(inbox.convert!(item.id, reminderBody({ channels: ["EMAIL"] }), item.text))).toMatchObject({ code: "invalid" });
    expect(await snapshotOf()).toEqual(before);
    const done = await inbox.convert!(item.id, reminderBody(), item.text);
    expect(done).toMatchObject({ state: "processed", processedTo: "reminder" });
    expect(await db.table("habitReminders").get(done.destinationId!)).toMatchObject({ title: "Call", channels: ["inApp"], schedule: { kind: "local", day: TODAY, time: "18:00" } });
    expect((await ops()).slice(1)).toEqual([["reminder", "create", done.destinationId], ["inboxItem", "update", item.id]]);
  });

  it("links check the target's revision and refuse Project tasks", async () => {
    const { inbox } = slots();
    await tasksTable().bulkAdd([plainTask("t1", { rev: 2 }), plainTask("proj", { scope: "project" })]);
    const item = await inbox.capture({ text: "link me" });
    const before = await snapshotOf();
    expect(await rejection(inbox.convert!(item.id, { action: "LINK_TASK", targetId: "t1", targetRevision: 1 }, item.text))).toMatchObject({ code: "conflict" });
    expect(await rejection(inbox.convert!(item.id, { action: "LINK_TASK", targetId: "proj", targetRevision: 1 }, item.text))).toMatchObject({ feature: "projects" });
    expect(await snapshotOf()).toEqual(before);
    expect(await inbox.convert!(item.id, { action: "LINK_TASK", targetId: "t1", targetRevision: 2 }, item.text)).toMatchObject({ state: "processed", processedTo: "task", taskId: "t1" });
    expect((await ops()).slice(1)).toEqual([["inboxItem", "update", item.id]]);
  });

  it("Task / Note reuse the atomic paths (task create + marker; note create + marker)", async () => {
    const { inbox } = slots();
    const a = await inbox.capture({ text: "buy bread" });
    const task = await inbox.convert!(a.id, { action: "CREATE_TASK", task: { title: "Buy bread", scheduledDate: TODAY, priority: "HIGH" } }, a.text);
    expect(task).toMatchObject({ processedTo: "task" });
    expect(await tasksTable().get(task.taskId!)).toMatchObject({ title: "Buy bread", date: TODAY, priority: "high" });
    const b = await inbox.capture({ text: "idea" });
    const note = await inbox.convert!(b.id, { action: "CREATE_NOTE", note: { title: "Idea", content: { format: "MARKDOWN", version: 1, content: "idea" } } }, b.text);
    expect(note).toMatchObject({ processedTo: "note" });
    expect(note.destinationId).toBeTruthy();
  });

  it("two connections converting the same capture to different destinations: exactly one wins", async () => {
    const db2 = new Dexie(dbNameFor(`acct-capture2-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const one = slots();
    const two = slots(db2 as unknown as LocalDb);
    const item = await one.inbox.capture({ text: "race" });
    const results = await Promise.allSettled([
      one.inbox.convert!(item.id, { action: "CREATE_JOURNAL", journal: { content: { format: "MARKDOWN", version: 1, content: "race" }, localDate: TODAY } }, "race"),
      two.inbox.convert!(item.id, reminderBody(), "race"),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: "invalid" });
    const journal = await db.table("notesJournal").count();
    const reminders = await db.table("habitReminders").count();
    expect(journal + reminders).toBe(1);
    db2.close();
  });
});

describe("capture gap (processed captures, targets, voice cleanup)", () => {
  it("lists TRIAGED captures with their targets; a capture has no voice cleanup; Brain Dump pages carry a revision", async () => {
    const { inbox } = slots();
    const gap = createLocalCaptureGap(db, context());
    const a = await inbox.capture({ text: "to journal" });
    await inbox.convert!(a.id, { action: "CREATE_JOURNAL", journal: { content: { format: "MARKDOWN", version: 1, content: a.text }, localDate: TODAY } }, a.text);
    const b = await inbox.capture({ text: "to event" });
    const event = await inbox.convert!(b.id, eventBody(), b.text);
    await inbox.capture({ text: "still open" });
    const triaged = await gap.captures.getAll({ query: { state: "TRIAGED" } });
    expect(triaged.items.map((item) => item.text).sort()).toEqual(["to event", "to journal"]);
    expect(triaged.items.find((item) => item.text === "to journal")).toMatchObject({ targetJournalId: TODAY, voiceFileId: null });
    expect(triaged.items.find((item) => item.text === "to event")).toMatchObject({ targetEventId: event.destinationId });
    expect((await gap.captures.getAll({ query: { state: "INBOX" } })).items).toHaveLength(1);
    expect(await gap.captures.getByIdVoiceCleanup({ path: { id: a.id } })).toEqual({ items: [], truncated: false });
    expect(await rejection(gap.captures.getByIdVoiceCleanup({ path: { id: "ghost" } }))).toMatchObject({ status: 404 });
    expect(await rejection(gap.brainDump.getPagesByPeriod({ path: { period: TODAY } }))).toBeInstanceOf(ApiHttpError);
    expect((await gap.journal.getAll({})).items).toEqual([{ id: TODAY, localDate: TODAY, title: null, deleted: false, revision: 1 }]);
  });
});

describe("goal management (HTTP-shaped, local)", () => {
  const manager = () => createLocalGoalManagement(db, context());
  const header = (rev: number) => ({ "If-Match": `"${rev}"` });

  it("a milestone write checks If-Match, bumps the goal revision and is one goal op; stale is 409", async () => {
    const { goals } = slots();
    const goal = await goals.create({ title: "Launch" });
    const api = manager().goals;
    const before = (await ops()).length;
    const made = await api.createByIdMilestones({ path: { id: goal.id }, header: header(1), body: { title: "Beta", targetDate: "2026-12-01", weight: "2", contributes: true } } as never);
    expect(made).toMatchObject({ revision: 2, item: { title: "Beta", weight: "2", contributes: true, status: "OPEN", position: 0 } });
    expect((await ops()).slice(before)).toEqual([["goal", "update", goal.id]]);
    const stale = await rejection(api.createByIdMilestones({ path: { id: goal.id }, header: header(1), body: { title: "x" } } as never));
    expect(stale).toMatchObject({ status: 409 });
    expect(await rejection(api.createByIdMilestones({ path: { id: goal.id }, header: undefined, body: { title: "x" } } as never))).toMatchObject({ status: 400 });
    // Stored weight / contributes never leak into the goal the screens read.
    expect((await goals.get(goal.id))!.milestones![0]).toEqual({ id: made.item.id, title: "Beta", dueDay: "2026-12-01", doneDay: null });
    const done = await api.updateByIdMilestonesByChildId({ path: { id: goal.id, childId: made.item.id }, header: header(2), body: { status: "COMPLETED" } } as never);
    expect(done.item).toMatchObject({ status: "COMPLETED", completedAt: expect.any(String) });
    expect((await goals.get(goal.id))!.progress).toBe(1);
    await api.removeByIdMilestonesByChildId({ path: { id: goal.id, childId: made.item.id }, header: header(3), body: {} } as never);
    expect((await goals.get(goal.id))!.milestones).toBeUndefined();
  });

  it("metrics drive the card's measure and the weighted progress; contributes=false drops a source", async () => {
    const { goals } = slots();
    const goal = await goals.create({ title: "Run", milestones: [{ title: "5k", dueDay: null }, { title: "10k", dueDay: null }] });
    const api = manager().goals;
    const made = await api.createByIdMetrics({ path: { id: goal.id }, header: header(1), body: { title: "Distance", unit: "km", baseline: "0", target: "100", current: "50", weight: "2", contributes: true } } as never);
    expect((await goals.get(goal.id))!.measure).toEqual({ current: 50, target: 100, unit: "km" });
    // metric 50% (w2) + 2 open milestones 0% (w1 each) => 50*2/4 = 25%.
    expect((await goals.get(goal.id))!.progress).toBeCloseTo(0.25, 5);
    await api.updateByIdMetricsByChildId({ path: { id: goal.id, childId: made.item.id }, header: header(2), body: { current: "80" } } as never);
    expect((await goals.get(goal.id))!.measure!.current).toBe(80);
    expect(await rejection(api.createByIdMetrics({ path: { id: goal.id }, header: header(3), body: { title: "x", unit: "km", baseline: "5", target: "5", current: "1" } } as never))).toMatchObject({ status: 400 });
    const milestones = await api.getByIdMilestones({ path: { id: goal.id } } as never);
    for (const item of milestones.items) await api.updateByIdMilestonesByChildId({ path: { id: goal.id, childId: item.id }, header: header((await api.getByIdMilestones({ path: { id: goal.id } } as never)).goalRevision), body: { contributes: false } } as never);
    expect((await goals.get(goal.id))!.progress).toBeCloseTo(0.8, 5);
    await api.removeByIdMetricsByChildId({ path: { id: goal.id, childId: made.item.id }, header: header((await api.getByIdMetrics({ path: { id: goal.id } } as never)).goalRevision), body: {} } as never);
    expect((await goals.get(goal.id))!.measure).toBeUndefined();
  });

  it("the goal sheet's measure is the same primary metric the panel lists", async () => {
    const { goals } = slots();
    const goal = await goals.create({ title: "Read", measure: { current: 3, target: 12, unit: "books" } });
    const metrics = await manager().goals.getByIdMetrics({ path: { id: goal.id } } as never);
    expect(metrics.items).toMatchObject([{ unit: "books", baseline: "0", target: "12", current: "3", contributes: true }]);
    await goals.update(goal.id, { measure: { current: 6, target: 12, unit: "books" } });
    expect((await manager().goals.getByIdMetrics({ path: { id: goal.id } } as never)).items).toHaveLength(1);
    expect((await goals.get(goal.id))!.progress).toBe(0.5);
    await goals.update(goal.id, { measure: null });
    expect((await manager().goals.getByIdMetrics({ path: { id: goal.id } } as never)).items).toEqual([]);
  });

  it("a task link is the task's goalId: link, weight, move to another goal and unlink are single transactions", async () => {
    const { goals } = slots();
    const a = await goals.create({ title: "A" });
    const b = await goals.create({ title: "B" });
    await tasksTable().add(plainTask("t1"));
    const api = manager().goals;
    let mark = (await ops()).length;
    const linked = await api.createByIdLinksTasks({ path: { id: a.id }, header: header(1), body: { taskId: "t1", sourceRevision: 1, weight: "3", contributes: true } } as never);
    expect(linked).toMatchObject({ revision: 2, item: { taskId: "t1", weight: "3", contributes: true } });
    expect(await tasksTable().get("t1")).toMatchObject({ goalId: a.id, goalTitle: "A", rev: 2 });
    expect((await ops()).slice(mark).map((op) => [op[0], op[1]]).sort()).toEqual([["goal", "update"], ["task", "update"]]);
    // 1 contributing task, not done => 0%; done => 100%.
    expect((await goals.get(a.id))!.progress).toBe(0);
    await tasksTable().put({ ...(await tasksTable().get("t1"))!, status: "done", done: 1 });
    expect((await goals.get(a.id))!.progress).toBe(1);
    expect(await rejection(api.createByIdLinksTasks({ path: { id: a.id }, header: header(2), body: { taskId: "t1", sourceRevision: 2 } } as never))).toMatchObject({ status: 409 });
    // Moves to B in one transaction: B's goal op, A's goal op, the task op.
    mark = (await ops()).length;
    const task = (await tasksTable().get("t1"))!;
    await api.createByIdLinksTasks({ path: { id: b.id }, header: header(1), body: { taskId: "t1", sourceRevision: task.rev, weight: "1" } } as never);
    expect((await ops()).slice(mark).map((op) => op[0]).sort()).toEqual(["goal", "goal", "task"]);
    expect((await tasksTable().get("t1"))!.goalId).toBe(b.id);
    expect((await api.getByIdLinksTasks({ path: { id: a.id } } as never)).items).toEqual([]);
    const current = (await api.getByIdLinksTasks({ path: { id: b.id } } as never)).goalRevision;
    await api.removeByIdLinksTasksByChildId({ path: { id: b.id, childId: "t1" }, header: header(current), body: {} } as never);
    expect((await tasksTable().get("t1"))!.goalId).toBeUndefined();
  });

  it("rolls the link back (goal and task untouched) when the outbox fails after the task write", async () => {
    const { goals } = slots();
    const goal = await goals.create({ title: "G" });
    await tasksTable().add(plainTask("t1"));
    const before = await snapshotOf();
    failOutboxAt(2);
    await expect(manager().goals.createByIdLinksTasks({ path: { id: goal.id }, header: header(1), body: { taskId: "t1", sourceRevision: 1 } } as never)).rejects.toThrow();
    vi.restoreAllMocks();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
    expect(await snapshotOf()).toEqual(before);
  });

  it("habit links need an existing habit at its revision; the range is validated", async () => {
    const { goals } = slots();
    const goal = await goals.create({ title: "G" });
    const api = manager().goals;
    const body = { habitId: "h1", sourceRevision: 1, from: "2026-10-01", to: "2026-10-31", weight: "1", contributes: true };
    expect(await rejection(api.createByIdLinksHabits({ path: { id: goal.id }, header: header(1), body } as never))).toMatchObject({ status: 404 });
    await db.table("habits").add({ id: "h1", title: "Stretch", pinned: false, doneDays: ["2026-10-02", "2026-10-03"], restWeekdays: [], rank: 1, rev: 1, updatedAt: 1, reminderArmedAt: 0, startDay: "2026-10-01" });
    expect(await rejection(api.createByIdLinksHabits({ path: { id: goal.id }, header: header(1), body: { ...body, to: "2026-09-01" } } as never))).toMatchObject({ status: 400 });
    const made = await api.createByIdLinksHabits({ path: { id: goal.id }, header: header(1), body } as never);
    expect(made.item).toMatchObject({ habitId: "h1", from: "2026-10-01", to: "2026-10-31" });
    expect((await goals.get(goal.id))!.habitIds).toEqual(["h1"]);
    // 2 of 13 days (Oct 1..13) done.
    expect((await goals.get(goal.id))!.progress).toBeCloseTo(2 / 13, 5);
  });

  it("reviews and snapshots only append history (no goal write) and record what the card shows; target changes are logged", async () => {
    const { goals } = slots();
    const goal = await goals.create({ title: "G", target: "launch", measure: { current: 1, target: 4, unit: "x" } });
    const api = manager().goals;
    const mark = (await ops()).length;
    const review = await api.createByIdReviews({ path: { id: goal.id }, header: header(1), body: { reflection: "  went well " } } as never);
    expect(review).toMatchObject({ kind: "REVIEW", reflection: "went well", snapshot: { percentage: "25.00" } });
    const snapshot = await api.createByIdProgress({ path: { id: goal.id }, header: header(1), body: {} } as never);
    expect(snapshot).toMatchObject({ kind: "SNAPSHOT", reflection: null });
    expect((await ops()).slice(mark)).toEqual([["goalLog", "create", review.id], ["goalLog", "create", snapshot.id]]);
    expect((await goals.get(goal.id))!.progress).toBe(0.25);
    expect(await rejection(api.createByIdReviews({ path: { id: goal.id }, header: header(7), body: { reflection: "x" } } as never))).toMatchObject({ status: 409 });
    expect(await rejection(api.createByIdReviews({ path: { id: goal.id }, header: header(1), body: { reflection: "  " } } as never))).toMatchObject({ status: 400 });
    expect((await api.getByIdReviews({ path: { id: goal.id }, query: {} } as never)).items.map((item) => item.kind)).toEqual(["SNAPSHOT", "REVIEW"]);
    await goals.update(goal.id, { target: "launch v2" });
    await goals.update(goal.id, { target: null });
    const history = await api.getByIdTargetHistory({ path: { id: goal.id }, query: {} } as never);
    expect(history.items.map((item) => item.targetText)).toEqual([null, "launch v2", "launch"]);
  });

  it("Life areas: a goal's area becomes an area once; rename follows onto goals; archive keeps the name; duplicates are 409", async () => {
    const { goals } = slots();
    const api = manager().lifeAreas;
    const g1 = await goals.create({ title: "G1", area: "Health" });
    await goals.create({ title: "G2", area: " health " });
    const listed = await api.getAll({ query: {} } as never);
    expect(listed.items).toHaveLength(1);
    const area = listed.items[0]!;
    expect(area).toMatchObject({ title: "Health", status: "ACTIVE", revision: 1 });
    expect(await rejection(api.create({ header: {}, body: { title: "HEALTH" } } as never))).toMatchObject({ status: 409 });
    const mark = (await ops()).length;
    const renamed = await api.updateById({ path: { id: area.id }, header: header(1), body: { title: "Wellbeing" } } as never);
    expect(renamed).toMatchObject({ title: "Wellbeing", revision: 2 });
    expect((await goals.get(g1.id))!.area).toBe("Wellbeing");
    expect((await ops()).slice(mark).map((op) => op[0]).sort()).toEqual(["goal", "goal", "lifeArea"]);
    expect(await rejection(api.updateById({ path: { id: area.id }, header: header(1), body: { title: "x" } } as never))).toMatchObject({ status: 409 });
    const archived = await api.removeById({ path: { id: area.id }, header: header(2), body: {} } as never);
    expect(archived.status).toBe("ARCHIVED");
    expect((await goals.get(g1.id))!.area).toBe("Wellbeing");
    expect((await api.create({ header: {}, body: { title: "Wellbeing", position: 2 } } as never)).position).toBe(2);
  });

  it("two connections writing at the same If-Match: one commits, the other is a 409 and writes nothing", async () => {
    const db2 = new Dexie(dbNameFor(`acct-capture2-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const { goals } = slots();
    const goal = await goals.create({ title: "Race" });
    const one = createLocalGoalManagement(db, context()).goals;
    const two = createLocalGoalManagement(db2 as unknown as LocalDb, context()).goals;
    const results = await Promise.allSettled([
      one.createByIdMilestones({ path: { id: goal.id }, header: header(1), body: { title: "A" } } as never),
      two.createByIdMilestones({ path: { id: goal.id }, header: header(1), body: { title: "B" } } as never),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    expect(((await db.table("captureGoals").get(goal.id)) as { milestones: unknown[]; rev: number }).milestones).toHaveLength(1);
    expect(((await db.table("captureGoals").get(goal.id)) as { rev: number }).rev).toBe(2);
    db2.close();
  });
});
