/* P18 task extras and planning, against the real server. All local data is made by the real local repositories. */
import "fake-indexeddb/auto"; // before anything that loads Dexie
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createLocalCalendarGap } from "@/local/repos/plan/calendar-gap";
import { occurrenceAt } from "@/local/repos/plan/calendar-expansion";
import type { BlockRow } from "@/local/repos/plan/rows";
import { createLocalPlanningGap } from "@/local/repos/plan/planning-gap";
import { createLocalTaskLabels } from "@/local/repos/tasks/labels-repo";
import { addDaysToDay, weekdayOfDay } from "@/lib/dates/clock-time";
import { ORIGIN, createAccount, createDevice, rest, type Account, type Device } from "./device";

const today = getPlannerToday();
const day = (n: number) => addDaysToDay(today, n);
/** The local week starts on Saturday. */
const saturday = [0, 1, 2, 3, 4, 5, 6].map((n) => day(n)).find((d) => weekdayOfDay(d) === 6)!;

/** The local week starts on Saturday; a new server account starts on Monday and refuses such weeks. */
async function saturdayWeeks(account: Account) {
  const current = await fetch(`http://127.0.0.1:${process.env.SYNC_LIVE_PORT}/api/v1/me/settings`, { headers: { Origin: ORIGIN, Cookie: account.cookie } });
  await rest(account, "PATCH", "me/settings", { firstDayOfWeek: 6 }, { "If-Match": current.headers.get("ETag")! });
  return account;
}

function gapOf(device: Device) {
  const ctx = makeRepoContext();
  return {
    labels: createLocalTaskLabels(device.db),
    cal: createLocalCalendarGap(device.db, ctx),
    planning: createLocalPlanningGap(device.db, ctx),
  };
}

const all = async (device: Device, table: string) => (await device.db.table(table).toArray()) as Record<string, unknown>[];

/** Runs cycles until both devices have nothing left to do (one command per task per round). */
async function settle(...devices: Device[]) {
  for (let round = 0; round < 2; round++) for (const device of devices) await device.run();
}

async function assertClean(...devices: Device[]) {
  for (const device of devices) {
    const status = await device.engine.status();
    expect({ refused: status.refused, held: status.held, waiting: status.waiting, conflicts: status.conflicts, recovery: await device.engine.listRecovery() }).toEqual({ refused: [], held: [], waiting: [], conflicts: 0, recovery: [] });
  }
}

async function pair(account: Account, a: Device) {
  const b = await createDevice(account);
  await b.turnOn();
  expect((await b.run()).state).toBe("synced");
  return b;
}

/*
 * NOT carried, and therefore removed before comparing (everything else must be equal):
 * - every row: rev / revision / updatedAt / createdAt (per device bookkeeping).
 * - tasks: activity, notes, links, order, area, project; goalId/goalTitle (goals lane); completedAt (each side's own
 *   clock or the server's); labelDetails (only where label rows exist: labels are compared by name on the task).
 * - planBlocks.calendar of time blocks: description is always null, createdAt and selectedTaskRevision are per device.
 * - planBlocks: calendarSchedule / calendarKind / calendarResourceId exist only on the receiving side of a block made by
 *   scheduling a task; calendar.selectedTaskRevision is a local revision. energy and a done mark without a task: not sent.
 * - planDays: item id, selectedTaskRevision, row id is kept.
 */
const BOOK = ["rev", "revision", "updatedAt", "createdAt"];
function clean(value: unknown, drop: string[]): unknown {
  if (Array.isArray(value)) return value.map((v) => clean(v, drop));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([k, v]) => !drop.includes(k) && v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => [k, clean(v, drop)]),
  );
}
const key = (row: unknown) => JSON.stringify([(row as Record<string, unknown>).id ?? (row as Record<string, unknown>).day ?? (row as Record<string, unknown>).date ?? (row as Record<string, unknown>).weekStartDate ?? (row as Record<string, unknown>).key]);
async function dump(device: Device, table: string, drop: string[] = []) {
  const rows = await all(device, table);
  return rows.map((r) => clean(r, [...BOOK, ...drop])).sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

const TASK_DROP = ["activity", "notes", "links", "order", "area", "project", "done", "completedAt", "labelDetails"];
/**
 * A label typed as plain text ("free") has no label row on the device that typed it; the receiving device gets a row.
 * Names are compared on the tasks; rows are compared without the free ones; label order on a task is per device.
 */
async function snap(device: Device, free: string[] = []) {
  const tasks = (await all(device, "tasks")).map((t) => ({
    ...(Object.fromEntries(Object.entries(clean(t, [...BOOK, ...TASK_DROP]) as Record<string, unknown>).filter(([, v]) => v !== null)) as Record<string, unknown>),
    ...(t.labels ? { labels: [...(t.labels as string[])].sort() } : {}),
    done: t.status === "done",
  }));
  const labels = (await all(device, "taskLabels"))
    .filter((l) => !free.includes(l.name as string))
    .map((l) => ({ id: l.id, name: l.name, color: l.color, archived: l.archivedAt !== null }));
  return {
    tasks: tasks.sort((a, b) => (key(a) < key(b) ? -1 : 1)),
    labels: labels.sort((a, b) => (key(a) < key(b) ? -1 : 1)),
    blocks: await dump(device, "planBlocks", ["calendarSchedule", "calendarKind", "calendarResourceId", "selectedTaskRevision", "calendar"]),
    priorities: await dump(device, "planPriorities"),
    hours: await dump(device, "planWorkingHours"),
    days: await dump(device, "planDays", ["selectedTaskRevision", "items"]),
    dayItems: (await all(device, "planDays")).map((d) => `${d.date}:${(d.items as { taskId: string; plannedMinutes: number | null }[]).map((i) => `${i.taskId}=${i.plannedMinutes}`).join(",")}`).sort(),
    weeks: await dump(device, "planWeeks"),
    reviews: (await all(device, "reviewWeekly")).map((r) => clean(r.review, ["updatedAt"])).sort(),
  };
}

const HOURS = { intervalsByWeekday: [[{ start: "09:00", end: "17:00" }], [], [], [], [], [], []], exceptions: [] };
const win = (title: string) => ({ id: title, title, source: "own" as const });
const reviewPatch = { step: "reflect" as const, wins: [win("shipped")], priorities: [{ id: "p1", title: "rest" }], wentWell: "good week", slipped: "sleep", change: "earlier" };

describe("labels, working hours, weekly plan, weekly review", () => {
  it("first upload of existing data, download, edits, deletes, conflicts, lost response", async () => {
    const account = await saturdayWeeks(await createAccount());
    const a = await createDevice(account);
    const ua = gapOf(a);
    const label = await ua.labels.create({ name: "Work", color: "#112233" });
    const old = await ua.labels.create({ name: "Old", color: null });
    const task = await a.repos.tasks.create({ title: "Tagged", labels: ["errand"] });
    await ua.labels.assign(task.id, label.id);
    await ua.labels.assign(task.id, old.id);
    await ua.labels.update(old.id, { archived: true });
    await a.repos.workingHours.update(() => HOURS);
    await ua.planning.planning.createWeeksByDate({ path: { date: saturday } });
    await a.repos.review.save(saturday, reviewPatch);

    await a.turnOn();
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    const first = await a.run();
    await assertClean(a);
    expect(first.state).toBe("synced");

    const b = await pair(account, a);
    const ub = gapOf(b);
    const free = ["errand", "new one"];
    expect(await snap(b, free)).toEqual(await snap(a, free));
    expect((await ub.labels.list()).items.map((l) => l.name)).toContain("errand");
    expect(await b.db.outbox.count()).toBe(0);

    // Edit, delete and a plain (free text) label.
    await ua.labels.update(label.id, { name: "Office", color: "#445566" });
    await a.repos.workingHours.update(() => ({ ...HOURS, exceptions: [{ date: day(3), intervals: [] }] }));
    await a.repos.review.save(saturday, { wins: [win("shipped"), win("slept")] });
    await a.repos.tasks.update(task.id, { labels: ["Office", "Old", "errand", "new one"] });
    await settle(a, b);
    await assertClean(a, b);
    expect(await snap(b, free)).toEqual(await snap(a, free));

    const bLabel = (await ub.labels.list()).items.find((l) => l.name === "Office")!;
    await ub.labels.remove(bLabel.id);
    await ub.planning.planning.removeReviewsById({ path: { id: saturday }, header: { "If-Match": `"${(await b.db.table("reviewWeekly").get(saturday)).rev}"` } } as never);
    await settle(b, a);
    await assertClean(a, b);
    expect(await snap(a, free)).toEqual(await snap(b, free));
    expect((await ua.labels.list()).items.map((l) => l.name)).toEqual(["Old"]);
    expect((await ub.labels.list()).items.map((l) => l.name).sort()).toEqual(["Old", "errand", "new one"]);
    expect(await all(a, "reviewWeekly")).toEqual([]);

    // Two-sided: different review answers merge; the same working hours changed twice wait for the person.
    await a.repos.review.save(saturday, reviewPatch);
    await settle(a, b);
    await a.repos.review.save(saturday, { wentWell: "from A" });
    await b.repos.review.save(saturday, { slipped: "from B" });
    await settle(a, b, a);
    expect((await a.repos.review.get(saturday))!).toMatchObject({ wentWell: "from A", slipped: "from B" });
    expect((await b.repos.review.get(saturday))!).toMatchObject({ wentWell: "from A", slipped: "from B" });

    await a.repos.workingHours.update(() => ({ ...HOURS, intervalsByWeekday: [[{ start: "08:00", end: "12:00" }], [], [], [], [], [], []] }));
    await b.repos.workingHours.update(() => null);
    await a.run();
    await b.run();
    const [conflict] = await b.engine.listRecovery();
    expect(conflict).toMatchObject({ kind: "conflict", type: "WORKING_HOURS" });
    await b.engine.resolve(conflict!.id, "theirs");
    await settle(b, a);
    await assertClean(a, b);
    expect(await snap(b, free)).toEqual(await snap(a, free));
  });
});

describe("task checklist and labels", () => {
  it("first upload with three items, edits, removal in the middle, delete/restore, two-sided edits", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const task = await a.repos.tasks.create({ title: "Pack", date: today });
    await a.repos.tasks.update(task.id, { checklist: [{ title: "one", done: false }, { title: "two", done: true }, { title: "three", done: false }], labels: ["trip", "home"] });
    await a.turnOn();
    a.state.fault = "drop-push-response";
    await a.run();
    expect((await a.run()).state).toBe("synced");
    await assertClean(a);
    const b = await pair(account, a);
    const free = ["trip", "home"];
    expect(await snap(b, free)).toEqual(await snap(a, free));

    const items = async (d: Device) => (await d.repos.tasks.get(task.id))!.checklist ?? [];
    const [one, two, three] = await items(a);
    await a.repos.tasks.update(task.id, { checklist: [{ ...one!, done: true }, { ...three!, title: "three!" }, { title: "four", done: false }] });
    expect((await a.run()).state).toBe("synced");
    await b.run();
    await assertClean(a, b);
    expect(await items(b)).toEqual(await items(a));
    expect((await items(b)).map((i) => i.id)).not.toContain(two!.id);
    a.pushes.length = 0;
    await a.run();
    expect(a.pushes).toEqual([]);

    // Two devices add and tick different items: both survive.
    await a.repos.tasks.update(task.id, { checklist: (await items(a)).map((i, n) => (n === 0 ? { ...i, done: false } : i)) });
    await b.repos.tasks.update(task.id, { checklist: [...(await items(b)), { title: "from B", done: false }] });
    await settle(a, b, a);
    await assertClean(a, b);
    expect(await items(b)).toEqual(await items(a));
    expect((await items(a)).map((i) => i.title)).toEqual(["one", "three!", "four", "from B"]);
    expect((await items(a))[0]!.done).toBe(false);

    // Delete then restore keeps the checklist everywhere.
    const removed = await a.repos.tasks.remove([task.id]);
    await settle(a, b);
    expect(await b.repos.tasks.get(task.id)).toBeNull();
    await a.repos.tasks.restore(removed.restore);
    await settle(a, b);
    await assertClean(a, b);
    expect(await items(b)).toEqual(await items(a));
    expect(await snap(b, free)).toEqual(await snap(a, free));
  });

  it("uploads a repeating task with labels and a checklist", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const master = await a.repos.tasks.create({ title: "Gym", date: today });
    await a.repos.tasks.update(master.id, { checklist: [{ title: "warm up", done: false }, { title: "lift", done: false }], labels: ["health", "body"] });
    await a.recurrences.create({ taskId: master.id, definition: { version: 1, startDate: today, endDate: null, localTime: "09:00", timezone: "Asia/Tehran", rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] } });
    await a.turnOn();
    for (let i = 0; i < 3; i++) await a.run();
    await assertClean(a);
    expect((await a.run()).state).toBe("synced");
    const b = await pair(account, a);
    await assertClean(b);
    const view = async (d: Device) =>
      (await all(d, "tasks"))
        .map((t) => `${t.id as string}|${t.title as string}|${(t.labels as string[] | undefined)?.slice().sort().join(",")}|${(t.checklist as { title: string; done: boolean }[] | undefined)?.map((i) => `${i.title}:${i.done}`).join(",")}`)
        .sort();
    expect(await view(b)).toEqual(await view(a));
  });
});

describe("time blocks, day plans, priorities", () => {
  it("first upload of a scheduled, planned and completed task; edits; deletes; conflicts", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const ua = gapOf(a);
    const done = await a.repos.tasks.create({ title: "Finished", date: today });
    const open = await a.repos.tasks.create({ title: "Open", date: today });
    const third = await a.repos.tasks.create({ title: "Third", date: today });
    await a.repos.blocks.schedule(done.id, { day: today, start: "09:00", durationMinutes: 60 });
    const block = await a.repos.blocks.schedule(open.id, { day: today, start: "11:00", durationMinutes: 30 });
    const free = await ua.cal.calendar.createTimeBlocks({ body: { title: "Deep work", schedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${day(1)}T14:00`, localEnd: `${day(1)}T15:00` } } } as never);
    await ua.planning.planning.createDaysByDate({ path: { date: today } } as never);
    const select = async (taskId: string, minutes: number) =>
      ua.planning.planning.setDaysByDateItemsByTaskId({
        path: { date: today, taskId },
        header: { "If-Match": `"${(await a.db.table("planDays").get(today)).rev}"` },
        body: { taskRevision: (await a.db.table("tasks").get(taskId)).rev, plannedMinutes: minutes },
      } as never);
    for (const [t, m] of [[done, 60], [open, 30], [third, 15]] as const) await select(t.id, m);
    await a.repos.plan.setPriorities(today, [{ kind: "task", id: open.id }, { kind: "block", id: block.id }]);
    await a.repos.tasks.setDone(done.id, true);

    await a.turnOn();
    a.state.fault = "drop-push-response";
    await a.run();
    for (let i = 0; i < 3; i++) await a.run();
    await assertClean(a);
    expect((await a.run()).state).toBe("synced");
    const b = await pair(account, a);
    const ub = gapOf(b);
    expect(await snap(b)).toEqual(await snap(a));
    expect(await b.db.outbox.count()).toBe(0);

    // Edits: move a block, rename the free one, remove two selections from one day, reorder priorities.
    await a.repos.blocks.move(block.id, { day: day(1), start: "12:00", durationMinutes: 45 });
    await ua.cal.calendar.updateTimeBlocksById({ path: { id: free.id }, header: { "If-Match": `"${free.revision}"` }, body: { title: "Deeper work" } } as never);
    for (const id of [done.id, third.id])
      await ua.planning.planning.removeDaysByDateItemsByTaskId({ path: { date: today, taskId: id }, header: { "If-Match": `"${(await a.db.table("planDays").get(today)).rev}"` } } as never);
    await a.repos.plan.setPriorities(today, [{ kind: "block", id: block.id }]);
    for (let i = 0; i < 3; i++) await a.run();
    await b.run();
    await assertClean(a, b);
    expect(await snap(b)).toEqual(await snap(a));
    expect((await snap(b)).dayItems).toEqual([`${today}:${open.id}=30`]);

    // Deletes and clearing.
    await a.repos.blocks.unschedule(block.id);
    await ua.cal.calendar.removeTimeBlocksById({ path: { id: free.id }, header: { "If-Match": `"${(await a.db.table("planBlocks").get(free.id)).rev}"` } } as never);
    await a.repos.plan.setPriorities(today, []);
    await settle(a, b);
    await assertClean(a, b);
    expect(await snap(b)).toEqual(await snap(a));

    // Both move the same block: the person decides.
    const again = await a.repos.blocks.schedule(third.id, { day: day(2), start: "10:00", durationMinutes: 30 });
    await settle(a, b);
    await a.repos.blocks.move(again.id, { day: day(2), start: "13:00" });
    await b.repos.blocks.move(again.id, { day: day(2), start: "16:00" });
    await a.run();
    await b.run();
    const conflicts = await b.engine.listRecovery();
    expect(conflicts.map((c) => c.type)).toContain("TIME_BLOCK");
    for (const c of conflicts) await b.engine.resolve(c.id, "theirs");
    await settle(b, a);
    await assertClean(a, b);
    expect(await snap(b)).toEqual(await snap(a));
    expect(ub).toBeTruthy();
  });
});

describe("the same natural key on two devices, and restore", () => {
  it("merges a week, a day, priorities and a label made offline on both; restores a task with its block", async () => {
    const account = await saturdayWeeks(await createAccount());
    const a = await createDevice(account);
    const b = await createDevice(account);
    await a.turnOn();
    await a.run();
    await b.turnOn();
    await b.run();
    const tasks: string[] = [];
    for (const [device, title] of [[a, "from A"], [b, "from B"]] as const) {
      const u = gapOf(device);
      await u.labels.create({ name: "Shared" });
      const task = await device.repos.tasks.create({ title, date: today, labels: ["Shared"] });
      tasks.push(task.id);
      await u.planning.planning.createWeeksByDate({ path: { date: saturday } });
      await u.planning.planning.createDaysByDate({ path: { date: today } } as never);
      await device.repos.plan.setPriorities(today, [{ kind: "task", id: task.id }]);
    }
    for (const device of [a, b, a]) for (let i = 0; i < 2; i++) await device.run();
    // Priorities are one list per day: the second device is asked which one stands.
    const conflicts = await b.engine.listRecovery();
    expect(conflicts.map((c) => c.type)).toEqual(["DAY_PRIORITIES"]);
    await b.engine.resolve(conflicts[0]!.id, "theirs");
    await settle(b, a);
    await assertClean(a, b);
    expect((await gapOf(b).labels.list()).items.map((l) => l.name)).toEqual(["Shared"]);
    expect((await a.db.table("planDays").count()) + (await b.db.table("planWeeks").count())).toBe(2);

    await a.repos.blocks.schedule(tasks[0]!, { day: today, start: "09:00", durationMinutes: 30 });
    await settle(a, b);
    const removed = await a.repos.tasks.remove([tasks[0]!]);
    await settle(a, b);
    expect(await b.db.table("planBlocks").count()).toBe(0);
    await a.repos.tasks.restore(removed.restore);
    await settle(a, b);
    await assertClean(a, b);
    expect(await b.db.table("planBlocks").count()).toBe(1);
    expect((await snap(b, ["Shared"])).tasks).toEqual((await snap(a, ["Shared"])).tasks);
  });
});

describe("lost responses on edits and deletes, and two-sided edits", () => {
  it("resends the same request and asks the person when both sides changed one value", async () => {
    const account = await saturdayWeeks(await createAccount());
    const a = await createDevice(account);
    const ua = gapOf(a);
    const label = await ua.labels.create({ name: "Home" });
    const one = await a.repos.tasks.create({ title: "One", date: today });
    const two = await a.repos.tasks.create({ title: "Two", date: today });
    await a.repos.tasks.update(one.id, { checklist: [{ title: "item", done: false }] });
    await ua.planning.planning.createDaysByDate({ path: { date: today } } as never);
    await a.repos.review.save(saturday, reviewPatch);
    await a.turnOn();
    for (let i = 0; i < 2; i++) await a.run();
    const b = await pair(account, a);
    const ub = gapOf(b);

    const lost = async (edit: () => Promise<unknown>) => {
      await edit();
      a.state.fault = "drop-push-response";
      await a.run();
      expect(a.state.fault).toBe("none"); // the response really was lost
      for (let i = 0; i < 2; i++) await a.run();
      await assertClean(a);
      await b.run();
      await assertClean(b);
      expect(await snap(b)).toEqual(await snap(a));
    };
    const select = async (device: Device, taskId: string, minutes: number) =>
      gapOf(device).planning.planning.setDaysByDateItemsByTaskId({
        path: { date: today, taskId },
        header: { "If-Match": `"${(await device.db.table("planDays").get(today)).rev}"` },
        body: { taskRevision: (await device.db.table("tasks").get(taskId)).rev, plannedMinutes: minutes },
      } as never);
    const item = async (device: Device) => (await device.repos.tasks.get(one.id))!.checklist![0]!;

    await lost(async () => ua.labels.update(label.id, { color: "#000000" }));
    await lost(async () => a.repos.tasks.update(one.id, { checklist: [{ ...(await item(a)), done: true }] }));
    await lost(() => select(a, one.id, 20));
    await lost(() => a.repos.plan.setPriorities(today, [{ kind: "task", id: one.id }]));
    await lost(() => a.repos.review.save(saturday, { change: "lost and found" }));
    await lost(() => a.repos.workingHours.update(() => HOURS));
    await lost(async () => a.repos.tasks.update(one.id, { checklist: [] }));
    await lost(async () => ua.labels.remove(label.id));

    await a.repos.tasks.update(one.id, { checklist: [{ title: "again", done: false }] });
    await ua.labels.create({ name: "Desk" });
    await a.repos.tasks.update(two.id, { labels: ["Desk"] });
    await settle(a, b);
    await assertClean(a, b);
    const desk = (await ua.labels.list()).items.find((l) => l.name === "Desk")!;

    await ua.labels.update(desk.id, { name: "Desk A" });
    await ub.labels.update(desk.id, { name: "Desk B" });
    await a.repos.tasks.update(one.id, { checklist: [{ ...(await item(a)), title: "from A" }] });
    await b.repos.tasks.update(one.id, { checklist: [{ ...(await item(b)), title: "from B" }] });
    await select(a, one.id, 45);
    await select(b, two.id, 10);
    await a.repos.review.save(saturday, { change: "A" });
    await b.repos.review.save(saturday, { change: "B" });
    for (let i = 0; i < 2; i++) await a.run();
    for (let i = 0; i < 2; i++) await b.run();
    const conflicts = await b.engine.listRecovery();
    expect([...new Set(conflicts.map((c) => c.type))].sort()).toEqual(["CHECKLIST", "DAILY_PLAN", "LABEL", "PLANNING_REVIEW"]);
    // Nothing of this device was overwritten while the person has not decided.
    expect((await item(b)).title).toBe("from B");
    for (const c of conflicts) await b.engine.resolve(c.id, "theirs");
    await settle(b, a);
    await assertClean(a, b);
    // "Desk" was typed on the task as text, so the local rename did not reach it: it stays that text on both devices.
    expect((await a.db.table("tasks").get(two.id)).labels).toEqual(["Desk"]);
    expect(await snap(b, ["Desk"])).toEqual(await snap(a, ["Desk"]));
    expect((await item(b)).title).toBe("from A");
  }, 400_000);
});

describe("edges found in review", () => {
  it("a day plan and priorities naming a Project task arrive on the other device", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "P", key: "PLAN", template: "kanban", startDate: "", endDate: "" });
    const phase = (await a.db.table("projectPhases").where("projectId").equals(project.id).first())!.id as string;
    const projectTask = await a.repos.projectTasks.create(project.id, { title: "Project work", phaseId: phase });
    const personal = await a.repos.tasks.create({ title: "Mine", date: today });
    const ua = gapOf(a);
    await ua.planning.planning.createDaysByDate({ path: { date: today } } as never);
    for (const id of [projectTask.id, personal.id])
      await ua.planning.planning.setDaysByDateItemsByTaskId({
        path: { date: today, taskId: id },
        header: { "If-Match": `"${(await a.db.table("planDays").get(today)).rev}"` },
        body: { taskRevision: (await a.db.table("tasks").get(id)).rev, plannedMinutes: 10 },
      } as never);
    await a.repos.plan.setPriorities(today, [{ kind: "task", id: projectTask.id }]);
    await a.repos.tasks.setDone(personal.id, true);
    await a.turnOn();
    for (let i = 0; i < 4; i++) await a.run();
    const status = await a.engine.status();
    expect(status.waiting).toEqual([]);
    expect(status.refused).toEqual([]);
    const b = await pair(account, a);
    expect((await b.db.table("tasks").get(personal.id)).status).toBe("done");
    const day = async (d: Device) => ({
      items: ((await d.db.table("planDays").get(today)).items as { taskId: string; plannedMinutes: number | null }[]).map((i) => [i.taskId, i.plannedMinutes]),
      refs: (await d.db.table("planPriorities").get(today)).refs,
    });
    expect((await day(a)).items).toHaveLength(2);
    expect(await day(b)).toEqual(await day(a));
  });

  it("creating a label whose name was synced as free text keeps the new label", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const task = await a.repos.tasks.create({ title: "Pack", labels: ["Travel"] });
    await a.turnOn();
    await a.run();
    await gapOf(a).labels.create({ name: "Travel", color: "#aa0000" });
    for (let i = 0; i < 2; i++) await a.run();
    await assertClean(a);
    expect((await gapOf(a).labels.list()).items.map((l) => [l.name, l.color])).toEqual([["Travel", "#aa0000"]]);
    expect((await a.db.table("tasks").get(task.id)).labelDetails).toHaveLength(1);
    const b = await pair(account, a);
    expect(await snap(b)).toEqual(await snap(a));
  });

  it("brings back a deleted task, block and checklist item once when the response is lost", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const task = await a.repos.tasks.create({ title: "Undo me", date: today });
    await a.repos.tasks.update(task.id, { checklist: [{ title: "keep", done: false }, { title: "undo", done: false }] });
    await a.repos.blocks.schedule(task.id, { day: today, start: "09:00", durationMinutes: 30 });
    await a.turnOn();
    for (let i = 0; i < 3; i++) await a.run();
    const b = await pair(account, a);
    const lostThenClean = async () => {
      a.state.fault = "drop-push-response";
      await a.run();
      expect(a.state.fault).toBe("none");
      for (let i = 0; i < 3; i++) await a.run();
      await assertClean(a);
      await b.run();
      await assertClean(b);
    };
    const counts = async (d: Device) => [await d.db.table("planBlocks").count(), (await d.db.table("tasks").get(task.id))?.checklist?.length ?? 0];

    const items = (await a.repos.tasks.get(task.id))!.checklist!;
    await a.repos.tasks.update(task.id, { checklist: [items[0]!] });
    await settle(a, b);
    await a.repos.tasks.update(task.id, { checklist: items });
    await lostThenClean();
    expect(await counts(a)).toEqual([1, 2]);
    expect(await counts(b)).toEqual([1, 2]);

    const removed = await a.repos.tasks.remove([task.id]);
    await settle(a, b);
    await a.repos.tasks.restore(removed.restore);
    await lostThenClean();
    await settle(a, b);
    await assertClean(a, b);
    expect(await counts(a)).toEqual([1, 2]);
    expect(await counts(b)).toEqual([1, 2]);
  });

  it("uploads series that were split before Sync was on (in the past and in the future)", async () => {
    const at = (n: number) => addDaysToDay(new Date().toISOString().slice(0, 10), n);
    const timed = (d: string) => ({ kind: "TIMED" as const, timezone: "Asia/Tehran", localStart: `${d}T08:00`, localEnd: `${d}T08:30` });
    const rule = (d: string) => ({ version: 1, startDate: d, endDate: null, localTime: "08:00", timezone: "Asia/Tehran", rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] });
    const account = await createAccount();
    const a = await createDevice(account);
    const cal = gapOf(a).cal.calendar;
    const make = async (title: string, start: number, split: number) => {
      const series = await cal.createEvents({ body: { title, schedule: timed(at(start)), recurrence: rule(at(start)) } } as never);
      await cal.createEventsByIdSeries({
        path: { id: series.id },
        header: { "If-Match": '"1"' },
        body: { scope: "THIS_AND_FUTURE", recurrenceKey: `${at(split)}T08:00`, event: { title: `${title} after`, schedule: timed(at(split)), recurrence: rule(at(split)) } },
      } as never);
      return series.id;
    };
    const past = await make("Past", -6, -2);
    const future = await make("Future", 1, 5);
    await a.turnOn();
    for (let i = 0; i < 4; i++) await a.run();
    await assertClean(a);
    expect((await a.run()).state).toBe("synced");
    const b = await pair(account, a);
    const rows = async (d: Device) => (await all(d, "planBlocks")) as unknown as BlockRow[];
    const there = await rows(b);
    expect(there.map((r) => r.title).sort()).toEqual(["Future", "Future after", "Past", "Past after"]);
    const row = (id: string) => there.find((r) => r.id === id)!;
    // The server takes a split in the past: the other device holds the same split, not a shortened rule.
    expect(row(past).calendar!.splitBefore).toBe(`${at(-2)}T08:00`);
    expect(there.find((r) => r.title === "Past after")!.calendar!.previousSeriesId).toBe(past);
    expect(row(future).calendar!.splitBefore).toBe(`${at(5)}T08:00`);
    expect(there.find((r) => r.title === "Future after")!.calendar!.previousSeriesId).toBe(future);
    // The device that split them keeps its own form.
    expect((await a.db.table("planBlocks").get(past)).calendar.splitBefore).toBe(`${at(-2)}T08:00`);
  }, 400_000);
});

describe("calendar events", () => {
  // The server judges "past occurrence" by its own clock, not the planner's demo date.
  const day = (n: number) => addDaysToDay(new Date().toISOString().slice(0, 10), n);
  const timed = (d: string, from: string, to: string) => ({ kind: "TIMED" as const, timezone: "Asia/Tehran", localStart: `${d}T${from}`, localEnd: `${d}T${to}` });
  const events = async (d: Device) =>
    (await all(d, "planBlocks"))
      .map((r) => {
        const c = r.calendar as { description: string | null; status: string; recurrence: unknown; splitBefore?: string | null; previousSeriesId?: string | null; fromKey?: string | null; exceptions: Record<string, Record<string, unknown>> };
        return clean(
          {
            ...r,
            calendar: { ...c, splitBefore: c.splitBefore ?? null, previousSeriesId: c.previousSeriesId ?? null, fromKey: c.fromKey ?? null },
          },
          BOOK,
        );
      })
      .sort((a, b) => (key(a) < key(b) ? -1 : 1));

  it("single events: create, edit, delete, lost response, conflict", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const ua = gapOf(a);
    const timedEvent = await ua.cal.calendar.createEvents({ body: { title: "Dentist", description: "bring card", schedule: timed(day(2), "10:00", "11:00") } } as never);
    await ua.cal.calendar.createEvents({ body: { title: "Holiday", schedule: { kind: "ALL_DAY", timezone: "Asia/Tehran", startDate: day(5), endDate: day(7) } } } as never);
    await a.turnOn();
    a.state.fault = "drop-push-response";
    await a.run();
    expect((await a.run()).state).toBe("synced");
    await assertClean(a);
    const b = await pair(account, a);
    const ub = gapOf(b);
    expect(await events(b)).toEqual(await events(a));

    const rev = async (d: Device) => `"${(await d.db.table("planBlocks").get(timedEvent.id)).rev}"`;
    await ua.cal.calendar.updateEventsById({ path: { id: timedEvent.id }, header: { "If-Match": await rev(a) }, body: { description: "bring two cards", schedule: timed(day(3), "09:00", "09:30") } } as never);
    await settle(a, b);
    await assertClean(a, b);
    expect(await events(b)).toEqual(await events(a));

    await ua.cal.calendar.updateEventsById({ path: { id: timedEvent.id }, header: { "If-Match": await rev(a) }, body: { title: "From A" } } as never);
    await ub.cal.calendar.updateEventsById({ path: { id: timedEvent.id }, header: { "If-Match": await rev(b) }, body: { title: "From B" } } as never);
    await a.run();
    await b.run();
    const [conflict] = await b.engine.listRecovery();
    expect(conflict).toMatchObject({ kind: "conflict", type: "CALENDAR_EVENT" });
    await b.engine.resolve(conflict!.id, "mine");
    await settle(b, a);
    await assertClean(a, b);
    expect(await events(b)).toEqual(await events(a));

    await ua.cal.calendar.removeEventsById({ path: { id: timedEvent.id }, header: { "If-Match": await rev(a) } } as never);
    await settle(a, b);
    await assertClean(a, b);
    expect(await events(b)).toEqual(await events(a));
    expect(await events(b)).toHaveLength(1);
  });

  it("series: upload, one occurrence, whole series, split, cancel future", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const ua = gapOf(a);
    const recurrence = { version: 1, startDate: day(1), endDate: null, localTime: "08:00", timezone: "Asia/Tehran", rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] };
    const series = await ua.cal.calendar.createEvents({ body: { title: "Standup", schedule: timed(day(1), "08:00", "08:15"), recurrence } } as never);
    const header = async (d: Device) => ({ "If-Match": `"${(await d.db.table("planBlocks").get(series.id)).rev}"` });
    const edit = async (d: Device, body: unknown) => createLocalCalendarGap(d.db, makeRepoContext()).calendar.createEventsByIdSeries({ path: { id: series.id }, header: await header(d), body } as never);
    await edit(a, { scope: "THIS_OCCURRENCE", recurrenceKey: `${day(2)}T08:00`, exceptionRevision: 0, patch: { title: "Standup (long)" } });
    await a.turnOn();
    await a.run();
    await a.run();
    await assertClean(a);
    expect((await a.run()).state).toBe("synced");
    const b = await pair(account, a);
    await assertClean(b);
    /** Everything of a series; an exception by what it shows (the editing device keeps only what it changed). */
    const flat = async (d: Device) =>
      ((await all(d, "planBlocks")) as unknown as BlockRow[])
        .map((r) => ({
          id: r.id,
          title: r.title,
          schedule: r.calendarSchedule,
          start: r.start,
          end: r.end,
          description: r.calendar!.description,
          status: r.calendar!.status,
          recurrence: r.calendar!.recurrence,
          split: r.calendar!.splitBefore ?? null,
          previous: r.calendar!.previousSeriesId ?? null,
          from: r.calendar!.fromKey ?? null,
          exceptions: Object.keys(r.calendar!.exceptions)
            .sort()
            .map((at) => {
              const o = occurrenceAt(r, at);
              if (!o) return { at, beyondTheSplit: true };
              return o.status === "CANCELED" ? { at, status: o.status } : { at, status: o.status, title: o.title, description: o.description, schedule: o.schedule };
            }),
        }))
        .sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(await flat(b)).toEqual(await flat(a));

    a.state.fault = "drop-push-response";
    await edit(a, { scope: "THIS_OCCURRENCE", recurrenceKey: `${day(3)}T08:00`, exceptionRevision: 0, patch: { status: "CANCELED" } });
    await a.run();
    await settle(a, b);
    await assertClean(a, b);
    expect(await flat(b)).toEqual(await flat(a));

    await edit(b, { scope: "ENTIRE_SERIES", event: { title: "Daily sync", schedule: timed(day(1), "08:00", "08:30"), recurrence } });
    await settle(b, a);
    await assertClean(a, b);
    expect(await flat(a)).toEqual(await flat(b));

    await edit(a, { scope: "THIS_AND_FUTURE", recurrenceKey: `${day(6)}T08:00`, event: { title: "New era", schedule: timed(day(6), "08:00", "08:30"), recurrence: { ...recurrence, startDate: day(6) } } });
    for (let i = 0; i < 3; i++) await a.run();
    await b.run();
    await assertClean(a, b);
    expect((await a.run()).state).toBe("synced");
    expect(await flat(b)).toEqual(await flat(a));
    expect(await flat(b)).toHaveLength(2);

    await edit(a, { scope: "CANCEL_FUTURE", recurrenceKey: `${day(4)}T08:00` });
    await settle(a, b);
    await assertClean(a, b);
    expect(await flat(b)).toEqual(await flat(a));
  }, 400_000);
});
