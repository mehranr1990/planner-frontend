/* Block energy, routine/break blocks, Project tasks in blocks/day/priorities, and past occurrences, against the real server. */
// Keep first: it installs IndexedDB before any module loads Dexie.
import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { createLocalCalendarBlocks } from "@/local/repos/plan/calendar-blocks";
import { createLocalCalendarGap } from "@/local/repos/plan/calendar-gap";
import { createLocalPlanningGap } from "@/local/repos/plan/planning-gap";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createAccount, createDevice, type Device } from "./device";

const today = getPlannerToday();
const upload = async (device: Device) => {
  let report = await device.run();
  for (let extra = 0; extra < 5 && report.state === "pending"; extra++) report = await device.run();
  return report;
};
/** Scheduling a Project task also sets its own duration, which is the Projects adapters' (listed as staying here). */
const sent = async (d: Device) => {
  await upload(d);
  const status = await d.engine.status();
  expect({ refused: status.refused, held: status.held, other: status.waiting.filter((w) => !w.record.startsWith("PROJECT_DEVICE_ONLY|")), recovery: await d.engine.listRecovery() }).toEqual({ refused: [], held: [], other: [], recovery: [] });
};
const settle = async (from: Device, to: Device) => {
  expect((await upload(from)).state).toBe("synced");
  expect((await upload(to)).state).toBe("synced");
};
const pair = async () => {
  const account = await createAccount();
  return { a: await createDevice(account), b: await createDevice(account) };
};
/** A block as the person sees it. Not compared: local bookkeeping, the calendar record's own stamp, the local task revision. */
const blocks = async (d: Device) =>
  ((await d.db.table("planBlocks").toArray()) as Record<string, unknown>[])
    .map((row) => Object.fromEntries(["id", "title", "start", "end", "scope", "kind", "calendarKind", "taskId", "done", "energy"].map((key) => [key, row.kind === "task" && key === "calendarKind" ? null : (row[key] ?? null)])))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
const day = async (d: Device) => ({
  items: (((await d.db.table("planDays").get(today))?.items ?? []) as { taskId: string; plannedMinutes: number | null }[]).map((i) => [i.taskId, i.plannedMinutes]),
  refs: (await d.db.table("planPriorities").get(today))?.refs ?? [],
});
/** A screen's edit of a block field that has no local writer of its own. */
const edit = async (d: Device, id: string, change: Record<string, unknown>) => {
  await d.db.transaction("rw", [d.db.table("planBlocks"), d.db.table("outbox")], async () => {
    const row = await d.db.table("planBlocks").get(id);
    await d.db.table("planBlocks").put({ ...row, ...change, rev: row.rev + 1 });
    await d.db.table("outbox").add({ opId: randomUUID(), entityType: "block", entityId: id, op: "update", baseRev: row.rev, payload: {}, status: "pending", createdAt: Date.now(), attempts: 0 });
  });
};
const planning = (d: Device) => createLocalPlanningGap(d.db, makeRepoContext()).planning;
const select = async (d: Device, taskId: string, minutes: number) =>
  planning(d).setDaysByDateItemsByTaskId({
    path: { date: today, taskId },
    header: { "If-Match": `"${(await d.db.table("planDays").get(today)).rev}"` },
    body: { taskRevision: (await d.db.table("tasks").get(taskId)).rev, plannedMinutes: minutes },
  } as never);

describe("planning records", () => {
  it("energy, done mark, routine and break blocks, both ways", async () => {
    const { a, b } = await pair();
    const calendar = createLocalCalendarBlocks(a.db, makeRepoContext());
    const lunch = await calendar.create({ title: "Lunch", kind: "break", day: today, start: "13:00", durationMinutes: 45 });
    const gym = await calendar.create({ title: "Gym", kind: "routine", day: today, start: "07:00", durationMinutes: 60, energy: "high" });
    const focus = await calendar.create({ title: "Block", calendarKind: "TIME_BLOCK", day: today, start: "09:00", durationMinutes: 60, energy: "low" });
    const event = await calendar.create({ title: "Talk", day: today, start: "15:00", durationMinutes: 30, energy: "medium" });
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    await b.turnOn();
    expect((await upload(b)).state).toBe("synced");
    expect(await blocks(b)).toEqual(await blocks(a));
    expect(b.pushes).toHaveLength(0);

    await edit(b, focus.id, { done: true, energy: "high" });
    await edit(b, gym.id, { title: "Swim" });
    await settle(b, a);
    expect(await blocks(a)).toEqual(await blocks(b));
    await edit(a, event.id, { energy: "low" });
    await createLocalCalendarBlocks(a.db, makeRepoContext()).remove(lunch.id);
    await settle(a, b);
    expect(await blocks(b)).toEqual(await blocks(a));
    expect(await blocks(b)).toHaveLength(3);
    expect(await a.engine.listRecovery()).toEqual([]);
    expect(await b.engine.listRecovery()).toEqual([]);
  });

  it("a Project task's block, day selection and priority", async () => {
    const { a, b } = await pair();
    const project = await a.repos.projectCreate.create({ name: "P", key: "PLNR", template: "kanban", startDate: "", endDate: "" });
    const phase = (await a.db.table("projectPhases").where("projectId").equals(project.id).first())!.id as string;
    const work = await a.repos.projectTasks.create(project.id, { title: "Project work", phaseId: phase });
    const mine = await a.repos.tasks.create({ title: "Mine", date: today });
    await planning(a).createDaysByDate({ path: { date: today } } as never);
    for (const id of [work.id, mine.id]) await select(a, id, 20);
    await a.repos.plan.setPriorities(today, [{ kind: "task", id: work.id }, { kind: "task", id: mine.id }]);
    await a.repos.blocks.schedule(work.id, { day: today, start: "10:00", durationMinutes: 60 });
    await a.turnOn();
    await sent(a);
    await b.turnOn();
    await sent(b);
    expect(await day(b)).toEqual(await day(a));
    expect(await blocks(b)).toEqual(await blocks(a));
    expect((await b.db.table("planBlocks").toArray())[0].taskId).toBe(work.id);

    await select(b, work.id, 50);
    await b.repos.plan.setPriorities(today, [{ kind: "task", id: mine.id }, { kind: "task", id: work.id }]);
    await sent(b);
    await sent(a);
    expect(await day(a)).toEqual(await day(b));
    await select(a, mine.id, 35);
    await sent(a);
    await sent(b);
    expect(await day(b)).toEqual(await day(a));
  });

  it("edits and brings back occurrences in the past", async () => {
    const { a, b } = await pair();
    const at = (n: number) => addDaysToDay(new Date().toISOString().slice(0, 10), n);
    const timed = (d: string) => ({ kind: "TIMED" as const, timezone: "Asia/Tehran", localStart: `${d}T08:00`, localEnd: `${d}T08:30` });
    const gap = (d: Device) => createLocalCalendarGap(d.db, makeRepoContext()).calendar;
    const series = await gap(a).createEvents({ body: { title: "Standup", schedule: timed(at(-6)), recurrence: { version: 1, startDate: at(-6), endDate: null, localTime: "08:00", timezone: "Asia/Tehran", rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] } } } as never);
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    await b.turnOn();
    await upload(b);
    const edit = async (d: Device, patch: unknown) => {
      const row = await d.db.table("planBlocks").get(series.id);
      await gap(d).createEventsByIdSeries({ path: { id: series.id }, header: { "If-Match": `"${row.rev}"` }, body: { scope: "THIS_OCCURRENCE", recurrenceKey: `${at(-3)}T08:00`, exceptionRevision: row.calendar.exceptions[`${at(-3)}T08:00`]?.rev ?? 0, patch } } as never);
    };
    const shown = async (d: Device) => {
      const exception = (await d.db.table("planBlocks").get(series.id)).calendar.exceptions[`${at(-3)}T08:00`];
      return { title: exception?.title ?? null, status: exception?.status ?? null };
    };
    await edit(a, { title: "Past edit" });
    await settle(a, b);
    expect(await shown(b)).toMatchObject({ title: "Past edit" });
    await edit(b, { status: "CANCELED" });
    await settle(b, a);
    expect(await shown(a)).toMatchObject({ status: "CANCELED" });
    await edit(a, { status: "ACTIVE" });
    await settle(a, b);
    expect(await shown(b)).toMatchObject({ status: "ACTIVE" });
    expect(await a.engine.listRecovery()).toEqual([]);
    expect(await b.engine.listRecovery()).toEqual([]);
  });
});
