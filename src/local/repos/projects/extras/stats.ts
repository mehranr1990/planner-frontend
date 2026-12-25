import type { AnalyticsRange, AnalyticsSummary, ProjectTask, ProjectWorkflow } from "@/data/project-domain";
import { SELF_ID } from "./common";
import { DAY_MS, dayNumber, fromDayNumber } from "./common";
import { isTaskDone, isTaskOpen } from "./compute";

/*
 * PJ-12 statistics from REAL local task records (ported from mock-project-reports.ts, same SPEC definitions).
 * Every number is a count of this Project's tasks; there is no score, no health and no prediction (owner decision OD-11).
 * What the records cannot support is reported in `completeness` instead of being guessed.
 */
export interface AnalyticsCompleteness {
  /** True when every figure below rests on complete records. */
  complete: boolean;
  /** Tasks with no creation instant: counted in EVERY burn-up week (scope is an upper bound for earlier weeks). */
  tasksWithoutCreatedAt: number;
  /** Done tasks with no completion instant: counted as done, but not placed in a week, not in on-time. */
  doneWithoutCompletedAt: number;
  /** Done tasks with no start instant: left out of the cycle-time median. */
  doneWithoutStartedAt: number;
  /** Done tasks with a due day but no completion instant (cannot be judged on time). */
  doneWithDueNotJudged: number;
  /** The Project has no start date: the "all" range starts at the oldest known task instead. */
  projectStartKnown: boolean;
}

export type LocalAnalyticsSummary = AnalyticsSummary & { completeness: AnalyticsCompleteness };

export interface StatsInput {
  tasks: readonly ProjectTask[];
  workflow: ProjectWorkflow;
  range: AnalyticsRange;
  weekStartsOn: number;
  /** Project start day; null = not set. */
  projectStart: string | null;
  today: string;
  now: string;
}

/** Local (planner-offset) calendar day of an instant: instants are stored with the planner offset. */
const dayOf = (instant: string) => instant.slice(0, 10);

export function weekStart(day: string, weekStartsOn: number): string {
  const n = dayNumber(day);
  const weekday = new Date(n * DAY_MS).getUTCDay();
  return fromDayNumber(n - ((weekday - weekStartsOn + 7) % 7));
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function computeLocalAnalytics({ tasks, workflow, range, weekStartsOn, projectStart, today, now }: StatsInput): LocalAnalyticsSummary {
  const done = tasks.filter((task) => isTaskDone(task, workflow));
  const open = tasks.filter((task) => isTaskOpen(task, workflow));
  const withDue = done.filter((task) => task.due && task.completedAt);
  const onTime = withDue.filter((task) => dayOf(task.completedAt!) <= task.due!).length;
  const cycles = done.filter((task) => task.startedAt && task.completedAt).map((task) => (Date.parse(task.completedAt!) - Date.parse(task.startedAt!)) / DAY_MS);
  const cycle = median(cycles);
  const overdue = open.filter((task) => task.due && task.due < today);
  const blockedIds = new Set(workflow.statuses.filter((status) => status.category === "blocked").map((status) => status.id));

  const oldestCreated = tasks.flatMap((task) => (task.createdAt ? [dayOf(task.createdAt)] : [])).sort()[0];
  const startDay = projectStart ?? oldestCreated ?? today;
  const current = dayNumber(weekStart(today, weekStartsOn));
  const first = dayNumber(weekStart(startDay, weekStartsOn));
  const count = range === "4w" ? 4 : range === "12w" ? 12 : Math.max(1, (current - first) / 7 + 1);
  const weeks = Array.from({ length: count }, (_, index) => fromDayNumber(current - (count - 1 - index) * 7));
  const weekIndexOf = (instant: string) => (dayNumber(weekStart(dayOf(instant), weekStartsOn)) - dayNumber(weeks[0]!)) / 7;
  const throughput = weeks.map(() => 0);
  let before = 0;
  for (const task of done) {
    if (!task.completedAt) continue;
    const index = weekIndexOf(task.completedAt);
    if (index < 0) before += 1;
    else if (index < weeks.length) throughput[index]! += 1;
  }
  let running = before;
  const doneCumulative = throughput.map((n) => (running += n));

  const mineDone = done.filter((task) => task.assignees.some((assignee) => assignee.person.id === SELF_ID && assignee.state !== "declined")).length;
  const person = tasks.flatMap((task) => task.assignees).find((assignee) => assignee.person.id === SELF_ID)?.person;

  const tasksWithoutCreatedAt = tasks.filter((task) => !task.createdAt).length;
  const doneWithoutCompletedAt = done.filter((task) => !task.completedAt).length;
  const doneWithoutStartedAt = done.filter((task) => !task.startedAt).length;
  const doneWithDueNotJudged = done.filter((task) => task.due && !task.completedAt).length;
  const projectStartKnown = projectStart !== null;
  const completeness: AnalyticsCompleteness = {
    complete: tasksWithoutCreatedAt === 0 && doneWithoutCompletedAt === 0 && doneWithoutStartedAt === 0 && (projectStartKnown || range !== "all"),
    tasksWithoutCreatedAt,
    doneWithoutCompletedAt,
    doneWithoutStartedAt,
    doneWithDueNotJudged,
    projectStartKnown,
  };

  return {
    asOf: now,
    kpis: {
      done: done.length,
      total: tasks.length,
      onTime,
      doneWithDue: withDue.length,
      cycleMedianDays: cycle === null ? null : Math.round(cycle * 10) / 10,
      cycleSample: cycles.length,
      overdue: overdue.length,
      overdueBlocked: overdue.filter((task) => blockedIds.has(task.statusId)).length,
    },
    weeks,
    scope: weeks.map((start) => {
      const end = fromDayNumber(dayNumber(start) + 6);
      return tasks.filter((task) => !task.createdAt || dayOf(task.createdAt) <= end).length;
    }),
    doneCumulative,
    throughput,
    byStatus: workflow.statuses.map((status) => ({ statusId: status.id, count: tasks.filter((task) => task.statusId === status.id).length })),
    byAssignee: person && mineDone > 0 ? [{ person, done: mineDone }] : [],
    enoughData: throughput.some((n) => n > 0),
    completeness,
  };
}

