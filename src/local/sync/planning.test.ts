import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { encodeReview } from "@/data/api/api-review-repository";
import { openLocalDb } from "../db";
import { createLocalRepositories } from "../repos/create";
import { createLocalCalendarGap } from "../repos/plan/calendar-gap";
import { createLocalPlanningGap } from "../repos/plan/planning-gap";
import { makeRepoContext } from "../repos/shared/context";
import { createLocalTaskLabels } from "../repos/tasks/labels-repo";
import { assertAdapterContract } from "./adapter-contract";
import { calendarEventAdapter, timeBlockAdapter } from "./adapters/calendar";
import { dailyPlanAdapter, planningReviewAdapter, prioritiesAdapter, weeklyPlanAdapter, workingHoursAdapter } from "./adapters/planning";
import { checklistAdapter, labelAdapter } from "./adapters/task-links";
import { taskAdapter } from "./adapters/tasks";

const stamp = { createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z", revision: 1 };

it("the task extra and planning adapters keep the adapter contract", async () => {
  const db = await openLocalDb(`contract-${randomUUID()}`);
  const repos = createLocalRepositories(db);
  const ctx = makeRepoContext();
  const calendar = createLocalCalendarGap(db, ctx).calendar;
  const planning = createLocalPlanningGap(db, ctx).planning;
  const day = "2026-10-17"; // a Saturday

  const label = await createLocalTaskLabels(db).create({ name: "Work", color: "#112233" });
  const task = await repos.tasks.create({ title: "Pack", date: day, labels: ["free"] });
  await createLocalTaskLabels(db).assign(task.id, label.id);
  await repos.tasks.update(task.id, { checklist: [{ title: "one", done: true }, { title: "two", done: false }] });
  await repos.blocks.schedule(task.id, { day, start: "09:00", durationMinutes: 30 });
  const schedule = { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${day}T10:00`, localEnd: `${day}T11:00` };
  const recurrence = { version: 1, startDate: day, endDate: null, localTime: "10:00", timezone: "Asia/Tehran", rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] };
  const series = await calendar.createEvents({ body: { title: "Standup", schedule, recurrence } } as never);
  await calendar.createEventsByIdSeries({ path: { id: series.id }, header: { "If-Match": '"1"' }, body: { scope: "THIS_OCCURRENCE", recurrenceKey: `${day}T10:00`, exceptionRevision: 0, patch: { title: "Long" } } } as never);
  await repos.workingHours.update(() => ({ intervalsByWeekday: [[{ start: "09:00", end: "17:00" }], [], [], [], [], [], []], exceptions: [] }));
  await planning.createWeeksByDate({ path: { date: day } });
  await planning.createDaysByDate({ path: { date: day } } as never);
  await planning.setDaysByDateItemsByTaskId({ path: { date: day, taskId: task.id }, header: { "If-Match": '"1"' }, body: { taskRevision: (await db.table("tasks").get(task.id)).rev, plannedMinutes: 30 } } as never);
  await repos.plan.setPriorities(day, [{ kind: "task", id: task.id }]);
  await repos.review.save(day, { wins: [{ id: "w1", title: "a", source: "own" }], wentWell: "fine" });

  await assertAdapterContract(db, labelAdapter, (f) => ({ ...stamp, name: f.name, color: f.color, archivedAt: null }));
  await assertAdapterContract(db, taskAdapter, (f) => ({
    ...stamp,
    title: f.title,
    description: null,
    priority: "NONE",
    energy: null,
    context: null,
    parentTaskId: null,
    scheduledDate: f.date,
    plannedStartAt: f.time ? new Date(`${f.date}T${f.time}:00+03:30`).toISOString() : null,
    dueAt: null,
    estimatedMinutes: f.estimatedMinutes,
    category: f.category,
    status: "OPEN",
    completedAt: null,
    labelIds: f.labelIds,
  }));
  await assertAdapterContract(db, checklistAdapter, (f) => ({ taskId: f.taskId, title: f.title, completed: f.done, position: f.position }));
  await assertAdapterContract(db, timeBlockAdapter, (f) => ({ ...stamp, ...f, selectedTaskRevision: null }));
  await assertAdapterContract(db, calendarEventAdapter, (f) => ({ ...stamp, ...f }));
  await assertAdapterContract(db, workingHoursAdapter, (f) => ({ ...f }));
  await assertAdapterContract(db, weeklyPlanAdapter, (f) => ({ ...stamp, id: randomUUID(), firstDayOfWeek: 6, ...f }));
  await assertAdapterContract(db, dailyPlanAdapter, (f) => ({
    ...stamp,
    id: randomUUID(),
    localDate: f.localDate,
    items: (f.items as { taskId: string; plannedMinutes: number }[]).map((i, position) => ({ ...i, id: randomUUID(), position, disposition: "READY" })),
  }));
  await assertAdapterContract(db, prioritiesAdapter, (f) => ({ ...stamp, ...f }));
  await assertAdapterContract(db, planningReviewAdapter, (f) => {
    const review = Object.fromEntries(Object.entries(f).filter(([key]) => key !== "kind" && key !== "localDate"));
    return { ...stamp, kind: f.kind, localDate: f.localDate, reflection: encodeReview(review as never) };
  });
  expect(await db.table("tasks").count()).toBe(1);
  db.close();
});
