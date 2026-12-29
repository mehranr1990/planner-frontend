/* CAPTURE, VOICE_CAPTURE, BRAIN_DUMP, GOAL extras, GOAL_REVIEW and TIME_ENTRY against the real server. */
// Keep first: it installs IndexedDB before any module loads Dexie.
import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { createVoiceStore } from "@/local/files";
import { wavBlob } from "@/local/files/voice/wav";
import { createLocalGoalManagement } from "@/local/repos/capture/goals-manage";
import { captureWithVoice } from "@/local/repos/capture/voice-link";
import { createFocusPlanPart, linkTimeEntryToTask } from "@/local/repos/focus";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createAccount, createDevice, rest, type Device } from "./device";

const today = getPlannerToday();
const inDays = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const later = () => new Date(Date.now() + 3 * 86_400_000).toISOString();

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 2; round++) for (const device of devices) await device.run();
};
/** Runs until nothing more moves (a parent can need a second cycle). */
const upload = async (device: Device) => {
  let report = await device.run();
  for (let extra = 0; extra < 3 && report.state === "pending"; extra++) report = await device.run();
  return report;
};
const pair = async () => {
  const account = await createAccount();
  return { account, a: await createDevice(account), b: await createDevice(account) };
};
/** Every field of every row, minus the named local bookkeeping or uncarried fields. */
const rows = async (device: Device, table: string, omit: string[]) =>
  ((await device.db.table(table).toArray()) as Record<string, unknown>[])
    .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !omit.includes(key)).sort(([a], [b]) => a.localeCompare(b))))
    .sort((a, b) => String(a.id ?? a.day).localeCompare(String(b.id ?? b.day)));

/** NOT synced for inbox rows: bookkeeping, order, and the capture time (the server stamps its own). */
const INBOX_LOCAL = ["rev", "updatedAt", "seq", "capturedAt", "backFromSnooze"];
/** NOT synced for pages: bookkeeping and the save instant. */
const PAGE_LOCAL = ["rev", "updatedAt", "savedAt"];
/** NOT synced for time entries: bookkeeping, the cycle number and the planner day it was recorded under. */
const TIME_LOCAL = ["rev", "updatedAt", "cycle", "day"];

const lose = async (device: Device) => {
  device.state.fault = "drop-push-response";
  expect((await device.run()).state).toBe("offline");
  device.restart();
  expect((await upload(device)).state).toBe("synced");
};

describe("CAPTURE", () => {
  it("first upload, round trip, edits, drop, two-sided conflict and a lost response", async () => {
    const { a, b } = await pair();
    const inbox = a.repos.inbox;
    const plain = await inbox.capture({ text: "buy milk" });
    const snoozed = await inbox.capture({ text: "call bank", source: "share" });
    await inbox.snooze([snoozed.id], later());
    const archived = await inbox.capture({ text: "old idea" });
    await inbox.archive([archived.id]);
    const dropped = await inbox.capture({ text: "noise" });
    await inbox.drop(dropped.id);
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    expect((await b.turnOn()).action).toBe("download");
    await b.run();
    expect(await rows(b, "captureInbox", INBOX_LOCAL)).toEqual(await rows(a, "captureInbox", INBOX_LOCAL));
    expect(await b.db.outbox.count()).toBe(0);

    // Every transition, made on the other device.
    await b.repos.inbox.archive([plain.id]);
    await b.repos.inbox.restore([archived.id, dropped.id]);
    await b.repos.inbox.restore([snoozed.id]);
    await b.repos.inbox.drop(archived.id);
    expect((await upload(b)).state).toBe("synced");
    await a.run();
    expect(await rows(a, "captureInbox", INBOX_LOCAL)).toEqual(await rows(b, "captureInbox", INBOX_LOCAL));

    // Both sides move the same item.
    await a.repos.inbox.drop(dropped.id);
    await b.repos.inbox.archive([dropped.id]);
    await a.run();
    await b.run();
    const [conflict] = await b.engine.listRecovery();
    expect(conflict).toMatchObject({ kind: "conflict", local: { state: "ARCHIVED" }, remote: { state: "DROPPED" } });
    await b.engine.resolve(conflict!.id, "mine");
    await settle(b, a);
    expect((await a.db.table("captureInbox").get(dropped.id)).state).toBe("archived");

    await a.repos.inbox.capture({ text: "sent once" });
    await lose(a);
    await b.run();
    expect((await b.repos.inbox.list()).filter((item) => item.text === "sent once")).toHaveLength(1);
    expect(await rows(b, "captureInbox", INBOX_LOCAL)).toEqual(await rows(a, "captureInbox", INBOX_LOCAL));
  });

  it("sends the sorting of a capture, so the other device shows it sorted to the same task", async () => {
    const { a, b } = await pair();
    const item = await a.repos.inbox.capture({ text: "write report" });
    await a.turnOn();
    await a.run();
    await a.repos.inbox.atomicConvert!(item.id, { to: "task", title: "write report" });
    await upload(a);
    expect((await a.engine.status()).waiting).toEqual([]);
    await b.turnOn();
    await upload(b);
    expect((await b.db.table("captureInbox").get(item.id)).state).toBe("processed");
    expect(await rows(b, "captureInbox", INBOX_LOCAL)).toEqual(await rows(a, "captureInbox", INBOX_LOCAL));
  });
});

describe("BRAIN_DUMP", () => {
  it("round trips lines and their sorting, merges by decision, survives a lost response", async () => {
    const { a, b } = await pair();
    const dump = a.repos.brainDump;
    const lines = [];
    for (const text of ["alpha", "beta", "gamma", "delta"]) lines.push(await dump.add(today, text));
    const [alpha, beta, gamma, delta] = lines.map((l) => l.id);
    const task = await a.repos.tasks.create({ title: "from dump" });
    await dump.sort(today, [alpha!], { to: "task", day: today, taskId: task.id });
    await dump.strike(today, [beta!], true);
    await dump.sendToInbox(today, [gamma!]);
    await dump.sort(today, [delta!], { to: "note" });
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    await b.turnOn();
    await b.run();
    expect(await rows(b, "captureBrainDump", PAGE_LOCAL)).toEqual(await rows(a, "captureBrainDump", PAGE_LOCAL));
    expect(await rows(b, "captureInbox", INBOX_LOCAL)).toEqual(await rows(a, "captureInbox", INBOX_LOCAL));
    expect(await b.db.outbox.count()).toBe(0);

    // Edit, un-sort, un-strike, remove.
    const current = (await b.repos.brainDump.page(today)).lines;
    await b.repos.brainDump.save(today, current.map((l) => ({ id: l.id, text: l.id === delta ? "delta edited" : l.text })));
    await b.repos.brainDump.unsort(today, [alpha!, gamma!]);
    await b.repos.brainDump.strike(today, [beta!], false);
    await b.repos.brainDump.remove(today, [delta!]);
    expect((await upload(b)).state).toBe("synced");
    await a.run();
    expect(await rows(a, "captureBrainDump", PAGE_LOCAL)).toEqual(await rows(b, "captureBrainDump", PAGE_LOCAL));

    // Both add a line: nothing is chosen silently.
    await a.repos.brainDump.add(today, "from A");
    await b.repos.brainDump.add(today, "from B");
    await a.run();
    await b.run();
    const [conflict] = await b.engine.listRecovery();
    expect(conflict).toMatchObject({ kind: "conflict", type: "BRAIN_DUMP" });
    expect((await b.repos.brainDump.page(today)).lines.map((l) => l.text)).toContain("from B");
    await b.engine.resolve(conflict!.id, "theirs");
    await settle(b, a);
    expect(await rows(a, "captureBrainDump", PAGE_LOCAL)).toEqual(await rows(b, "captureBrainDump", PAGE_LOCAL));

    await a.repos.brainDump.add(today, "sent once");
    await lose(a);
    await b.run();
    expect((await b.repos.brainDump.page(today)).lines.filter((l) => l.text === "sent once")).toHaveLength(1);
  });
});

describe("TIME_ENTRY", () => {
  const record = (device: Device, endAgo: number, taskId?: string) =>
    createFocusPlanPart(device.db, makeRepoContext()).recordFocusSessions(today, {
      count: 1,
      cycle: 1,
      spans: [{ endAt: Date.now() - endAgo, ms: 25 * 60_000, ...(taskId ? { taskId } : {}) }],
    } as never);

  it("first upload, round trip, link edits, server void, two-sided conflict and a lost response", async () => {
    const { account, a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "deep work" });
    const other = await a.repos.tasks.create({ title: "other" });
    await record(a, 3_600_000, task.id);
    await record(a, 7_200_000);
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    await b.turnOn();
    await b.run();
    expect(await rows(b, "timeEntry", TIME_LOCAL)).toEqual(await rows(a, "timeEntry", TIME_LOCAL));
    const [linked, free] = (await rows(a, "timeEntry", [])).sort((x, y) => Number(y.startMs) - Number(x.startMs));
    expect(linked!.taskId).toBe(task.id);

    await linkTimeEntryToTask(b.db, makeRepoContext(), String(free!.id), other.id);
    expect((await upload(b)).state).toBe("synced");
    await a.run();
    expect((await a.db.table("timeEntry").get(String(free!.id))).taskId).toBe(other.id);

    await linkTimeEntryToTask(a.db, makeRepoContext(), String(free!.id), null);
    await linkTimeEntryToTask(b.db, makeRepoContext(), String(free!.id), task.id);
    await a.run();
    await b.run();
    const [conflict] = await b.engine.listRecovery();
    expect(conflict).toMatchObject({ kind: "conflict", type: "TIME_ENTRY" });
    await b.engine.resolve(conflict!.id, "theirs");
    await settle(b, a);
    expect((await b.db.table("timeEntry").get(String(free!.id))).taskId).toBeNull();

    // There is no local delete: an entry deleted online disappears from both devices.
    const listed = (await rest(account, "GET", "time-entries?limit=100")) as unknown as { items: { id: string; revision: number }[] };
    const gone = listed.items.find((e) => e.id === String(free!.id))!;
    await rest(account, "DELETE", `time-entries/${gone.id}`, undefined, { "If-Match": `"${gone.revision}"` });
    await settle(a, b);
    expect(await a.db.table("timeEntry").count()).toBe(1);
    expect(await b.db.table("timeEntry").count()).toBe(1);

    await record(a, 100_000);
    await lose(a);
    await b.run();
    expect(await rows(b, "timeEntry", TIME_LOCAL)).toEqual(await rows(a, "timeEntry", TIME_LOCAL));
    expect(await b.db.table("timeEntry").count()).toBe(2);
  });

  it("keeps a finished task's link on the device and says so", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "done already" });
    await a.repos.tasks.setDone(task.id, true);
    await a.turnOn();
    await a.run();
    await record(a, 100_000, task.id);
    await upload(a);
    expect((await a.engine.status()).waiting.map((w) => w.record.split("|")[0])).toEqual(["TIME_ENTRY"]);
    expect((await a.db.table("timeEntry").toArray())[0].taskId).toBe(task.id);
    await b.turnOn();
    await b.run();
    expect((await b.db.table("timeEntry").toArray())[0].taskId).toBeNull();
  });
});

/*
 * Stand-in for the HABIT adapter (another lane, not in this worktree): the habit is put on the real server over REST
 * and the sync bookkeeping is told its server id, as that adapter would.
 */
const known = async (device: Device, type: string, localId: string, serverId: string, rev: number) => {
  await device.db.table("syncIds").put({ key: `${type}|${localId}`, server: `${type}|${serverId}` });
  await device.db.table("syncRecords").put({ key: `${type}|${serverId}`, localKey: `${type}|${localId}`, type, id: serverId, localId, scope: "", rev, base: null, baseData: null, deleted: false, gen: 0, planned: 0 });
};

describe("GOAL metrics, links and reviews", () => {
  /** NOT synced: bookkeeping, list order, and the server-timed stamps of the child records. */
  const goals = async (device: Device, ids: (type: string, id: string) => string = (_t, id) => id) =>
    (await rows(device, "captureGoals", ["rev", "updatedAt", "order", "completedDay"])).map((g) => {
      const goal = g as { milestones?: { weight?: string; contributes?: boolean }[]; metrics?: Record<string, unknown>[]; taskLinks?: Record<string, { weight: string; contributes: boolean }>; habitLinks?: { habitId: string; weight: string; contributes: boolean; from: string; to: string }[]; habitIds?: string[] };
      return {
        ...g,
        milestones: (goal.milestones ?? []).map((m) => ({ ...m, weight: m.weight ?? "1", contributes: m.contributes ?? true })),
        metrics: (goal.metrics ?? []).map(({ createdAt: _c, updatedAt: _u, ...m }) => m).sort((x, y) => String(x.id).localeCompare(String(y.id))),
        taskLinks: Object.fromEntries(Object.entries(goal.taskLinks ?? {}).map(([id, l]) => [id, { weight: l.weight, contributes: l.contributes }])),
        habitLinks: (goal.habitLinks ?? []).map((l) => ({ habitId: ids("HABIT", l.habitId), weight: l.weight, contributes: l.contributes, from: l.from, to: l.to })),
      };
    });
  const tasks = async (device: Device) => (await rows(device, "tasks", [])).map((t) => ({ id: t.id, goalId: t.goalId ?? null, goalTitle: t.goalTitle ?? null }));
  const manage = (device: Device) => createLocalGoalManagement(device.db, makeRepoContext()).goals;
  const at = async (device: Device, id: string) => ({ path: { id }, header: { "If-Match": `"${(await device.db.table("captureGoals").get(id)).rev}"` } });
  const child = async (device: Device, id: string, childId: string) => ({ path: { id, childId }, header: (await at(device, id)).header });

  it("removes the first milestones, inserts at the top and reorders without reverting", async () => {
    const { a, b } = await pair();
    const names = async (device: Device, id: string) => ((await device.db.table("captureGoals").get(id)).milestones as { title: string }[]).map((m) => m.title);
    const goal = await a.repos.goals.create({ title: "Order", milestones: ["one", "two", "three", "four"].map((title) => ({ title, dueDay: null })) });
    const done = await a.repos.goals.create({ title: "Finished", milestones: [{ title: "step", dueDay: null }] });
    await a.repos.goals.setMilestoneDone(done.id, done.milestones![0]!.id, true);
    await a.repos.goals.setLifecycle(done.id, "completed");
    const shelved = await a.repos.goals.create({ title: "Shelved" });
    await a.repos.goals.setLifecycle(shelved.id, "archived");
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    await b.turnOn();
    await upload(b);
    expect((await b.db.table("captureGoals").get(done.id))).toMatchObject({ lifecycle: "completed", progress: 1 });
    expect((await b.db.table("captureGoals").get(done.id)).milestones[0].doneDay).not.toBeNull();
    expect((await b.db.table("captureGoals").get(shelved.id)).lifecycle).toBe("archived");

    const both = async (expected: string[]) => {
      expect((await upload(a)).state).toBe("synced");
      await upload(b);
      expect(await names(a, goal.id)).toEqual(expected);
      expect(await names(b, goal.id)).toEqual(expected);
    };
    const ids = async () => ((await a.db.table("captureGoals").get(goal.id)).milestones as { id: string }[]).map((m) => m.id);
    for (const id of (await ids()).slice(0, 2)) await manage(a).removeByIdMilestonesByChildId((await child(a, goal.id, id)) as never);
    await both(["three", "four"]);
    await a.repos.goals.addMilestone(goal.id, { title: "zero", dueDay: null }, 0);
    await both(["zero", "three", "four"]);
    await manage(a).updateByIdMilestonesByChildId({ ...(await child(a, goal.id, (await ids())[2]!)), body: { position: 0 } } as never);
    await both(["four", "zero", "three"]);
    expect(await a.engine.listRecovery()).toEqual([]);
  });

  it("downloads a goal whose linked task was deleted, and keeps a task linked to two goals", async () => {
    const { account, a, b } = await pair();
    const one = await a.repos.goals.create({ title: "One" });
    const two = await a.repos.goals.create({ title: "Two" });
    const task = await a.repos.tasks.create({ title: "shared", goalId: one.id });
    const doomed = await a.repos.tasks.create({ title: "doomed", goalId: two.id });
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    const goalsOnline = async (id: string) => (await rest(account, "GET", `goals/${id}`)) as unknown as { revision: number };
    const links = async (id: string) => ((await rest(account, "GET", `goals/${id}/links/tasks`)) as unknown as { items: { taskId: string }[] }).items.map((l) => l.taskId).sort();
    const source = (await rest(account, "GET", `tasks/${task.id}`)) as unknown as { revision: number };
    await rest(account, "POST", `goals/${two.id}/links/tasks`, { taskId: task.id, sourceRevision: source.revision }, { "Idempotency-Key": randomUUID(), "If-Match": `"${(await goalsOnline(two.id)).revision}"` });
    const dying = (await rest(account, "GET", `tasks/${doomed.id}`)) as unknown as { revision: number };
    await rest(account, "DELETE", `tasks/${doomed.id}`, undefined, { "If-Match": `"${dying.revision}"` });

    await b.turnOn();
    await upload(b);
    expect((await b.db.table("captureGoals").toArray()).map((g) => g.title).sort()).toEqual(["One", "Two"]);
    // Editing either goal or the task keeps both cloud links.
    await b.repos.goals.update(one.id, { title: "One!" });
    await b.repos.goals.update(two.id, { title: "Two!" });
    await b.repos.tasks.update(task.id, { title: "shared!" });
    expect((await upload(b)).state).toBe("synced");
    expect(await links(one.id)).toEqual([task.id]);
    expect(await links(two.id)).toContain(task.id);
  });

  it("refuses visibly a habit range the server does not take, after syncing the rest of the goal", async () => {
    const { account, a } = await pair();
    const goal = await a.repos.goals.create({ title: "One day" });
    const habit = await a.repos.habits.create({ title: "Stretch" });
    const made = (await rest(account, "POST", "habits", { title: "Stretch", type: "CHECKBOX", unit: "COUNT", target: "1", schedule: { version: 1, startDate: today, rule: { kind: "DAILY" } } }, { "Idempotency-Key": randomUUID() })) as unknown as { id: string; revision: number };
    await manage(a).createByIdLinksHabits({ ...(await at(a, goal.id)), body: { habitId: habit.id, sourceRevision: (await a.db.table("habits").get(habit.id)).rev, from: today, to: today, contributes: true, weight: "1" } } as never);
    await a.turnOn();
    await known(a, "HABIT", habit.id, made.id, made.revision);
    expect((await upload(a)).state).not.toBe("synced");
    expect((await a.engine.listRecovery()).map((entry) => [entry.kind, entry.type])).toEqual([["refused", "GOAL"]]);
    expect(((await rest(account, "GET", `goals/${goal.id}`)) as unknown as { title: string }).title).toBe("One day");
    expect((await a.db.table("captureGoals").get(goal.id)).habitLinks).toHaveLength(1);
  });

  it("round trips the whole goal, removes two children at once, conflicts and survives a lost response", async () => {
    const { account, a, b } = await pair();
    const run = await a.repos.goals.create({ title: "Read", measure: { current: 3, target: 12, unit: "books" }, milestones: [{ title: "first", dueDay: null }] });
    const managed = await a.repos.goals.create({ title: "Ship", milestones: [{ title: "alpha", dueDay: null }, { title: "beta", dueDay: null }, { title: "gamma", dueDay: null }] });
    const g = manage(a);
    for (const title of ["users", "revenue"]) await g.createByIdMetrics({ ...(await at(a, managed.id)), body: { title, unit: "n", baseline: "0", target: "100", current: "25.50", contributes: true, weight: "2.0" } } as never);
    const first = await a.repos.tasks.create({ title: "first task" });
    const second = await a.repos.tasks.create({ title: "second task" });
    const viaForm = await a.repos.tasks.create({ title: "via form", goalId: managed.id });
    for (const task of [first, second])
      await g.createByIdLinksTasks({ ...(await at(a, managed.id)), body: { taskId: task.id, sourceRevision: (await a.db.table("tasks").get(task.id)).rev, contributes: true, weight: "3" } } as never);
    const habit = await a.repos.habits.create({ title: "Practise" });
    const made = (await rest(account, "POST", "habits", { title: "Practise", type: "CHECKBOX", unit: "COUNT", target: "1", schedule: { version: 1, startDate: today, rule: { kind: "DAILY" } } }, { "Idempotency-Key": randomUUID() })) as unknown as { id: string; revision: number };
    await g.createByIdLinksHabits({ ...(await at(a, managed.id)), body: { habitId: habit.id, sourceRevision: (await a.db.table("habits").get(habit.id)).rev, from: today, to: inDays(30), contributes: true, weight: "1" } } as never);
    await g.createByIdReviews({ ...(await at(a, run.id)), body: { reflection: "slow but steady" } } as never);
    for (let n = 1; n <= 5; n++) await g.createByIdReviews({ ...(await at(a, managed.id)), body: { reflection: `review ${n}` } } as never);

    await a.turnOn();
    await known(a, "HABIT", habit.id, made.id, made.revision);
    expect((await upload(a)).state).toBe("synced");
    expect(await a.engine.listRecovery()).toEqual([]);
    await b.turnOn();
    await upload(b);
    const habitOf = (_type: string, id: string) => (id === habit.id || id === made.id ? "the habit" : id);
    // Weighted progress counts the habit's days, and the habit row itself needs the HABIT adapter: derived, not compared here.
    const stored = async (device: Device) => (await goals(device, habitOf)).map(({ progress: _progress, ...goal }: Record<string, unknown>) => goal);
    expect(await stored(b)).toEqual(await stored(a));
    expect(await tasks(b)).toEqual(await tasks(a));
    // Written reviews arrive; snapshots and target history are not synced.
    const reviews = async (device: Device) => (await rows(device, "captureGoalLog", ["rev", "updatedAt", "createdAt", "percentage", "goalRevision", "sources"])).filter((r) => r.kind === "REVIEW");
    expect(await reviews(b)).toEqual(await reviews(a));
    expect(await reviews(b)).toHaveLength(6);
    expect(await b.db.outbox.count()).toBe(0);
    expect((await b.db.table("captureGoals").get(run.id)).measure).toEqual({ current: 3, target: 12, unit: "books" });

    // Two removals of each kind, a link edit, a form unlink and a metric edit.
    const m = manage(b);
    const goal = await b.db.table("captureGoals").get(managed.id);
    for (const milestone of goal.milestones.slice(0, 2)) await m.removeByIdMilestonesByChildId((await child(b, managed.id, milestone.id)) as never);
    for (const metric of goal.metrics) await m.removeByIdMetricsByChildId((await child(b, managed.id, metric.id)) as never);
    await m.removeByIdLinksTasksByChildId((await child(b, managed.id, first.id)) as never);
    await m.removeByIdLinksTasksByChildId((await child(b, managed.id, second.id)) as never);
    await b.repos.tasks.update(viaForm.id, { goalId: null });
    await m.removeByIdLinksHabitsByChildId((await child(b, managed.id, goal.habitLinks[0].id)) as never);
    expect((await upload(b)).state).toBe("synced");
    await upload(a);
    expect(await goals(a)).toEqual(await goals(b));
    expect(await tasks(a)).toEqual(await tasks(b));
    const left = await a.db.table("captureGoals").get(managed.id);
    expect(left.milestones).toHaveLength(1);
    expect(left.metrics).toBeUndefined();
    expect(left.habitLinks).toBeUndefined();
    expect((await tasks(a)).filter((t) => t.goalId)).toEqual([]);

    // Linking through the task form alone reaches the other device.
    await a.repos.tasks.update(first.id, { goalId: managed.id });
    expect((await upload(a)).state).toBe("synced");
    await upload(b);
    expect((await b.db.table("tasks").get(first.id)).goalId).toBe(managed.id);

    await manage(a).updateByIdLinksTasksByChildId({ ...(await child(a, managed.id, first.id)), body: { weight: "5", contributes: true } } as never);
    await manage(b).updateByIdLinksTasksByChildId({ ...(await child(b, managed.id, first.id)), body: { weight: "7", contributes: true } } as never);
    await a.run();
    await b.run();
    const [conflict] = await b.engine.listRecovery();
    expect(conflict).toMatchObject({ kind: "conflict", type: "GOAL" });
    await b.engine.resolve(conflict!.id, "mine");
    await settle(b, a);
    expect((await a.db.table("captureGoals").get(managed.id)).taskLinks[first.id].weight).toBe("7");

    await manage(a).createByIdMetrics({ ...(await at(a, managed.id)), body: { title: "once", unit: "n", baseline: "0", target: "1", current: "0" } } as never);
    await manage(a).createByIdReviews({ ...(await at(a, managed.id)), body: { reflection: "once" } } as never);
    await lose(a);
    await upload(b);
    expect((await b.db.table("captureGoals").get(managed.id)).metrics).toHaveLength(1);
    expect((await reviews(b)).filter((r) => r.reflection === "once")).toHaveLength(1);
    expect(await goals(b)).toEqual(await goals(a));
  });
});

describe("VOICE_CAPTURE", () => {
  /*
   * NOT PROVEN against the real server: the shared test backend runs with MALWARE_SCANNER=disabled, which refuses all
   * voice bytes (UNSCANNED_FILES_BLOCKED), and a voice capture needs an uploaded file (the FILE lane's adapter).
   * What is proven: without that file the capture stays pending, is never turned into a text capture and is kept.
   */
  it("stays pending, never synced, while its recording is not on the server", async () => {
    const { account, a, b } = await pair();
    const voice = await createVoiceStore(a.db, makeRepoContext()).save({ blob: wavBlob(new Int16Array(1600).fill(1000), 16000), durationMs: 100, sampleRate: 16000 });
    const item = await captureWithVoice(a.db, makeRepoContext(), { voiceCaptureId: voice.id, text: "standup note" });
    await a.turnOn();
    expect((await upload(a)).state).toBe("pending");
    expect((await a.db.outbox.toArray()).some((row) => row.entityId === item.id)).toBe(true);
    await b.turnOn();
    await b.run();
    expect(await b.db.table("captureInbox").count()).toBe(0);
    await expect(rest(account, "POST", "files/voice/uploads", { filename: "v.wav", mimeType: "audio/wav", expectedSize: 3244, sha256: "a".repeat(64) }, { "Idempotency-Key": randomUUID() })).rejects.toThrow("UNSCANNED_FILES_BLOCKED");
  });
});
