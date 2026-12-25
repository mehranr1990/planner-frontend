import type { CalendarSystem } from "@/lib/dates/format";
import { dayToLocalDate, localDateToDay } from "@/lib/dates/clock-time";
import { addCalendarMonths, startOfCalendarMonth } from "@/lib/dates/month-grid";
import {
  compareMilestoneDue,
  type MilestoneRow as MilestoneRowDto,
  type MilestoneStatus,
  type PhaseRow as PhaseRowDto,
  type ProjectMilestone,
  type ProjectPerson,
  type ProjectPhase,
  type ProjectRisk,
  type ProjectTask,
  type ProjectWorkflow,
  type WorkloadCell,
  type WorkloadGrid,
  type WorkloadPeriod,
  type WorkloadPeriodUnit,
} from "@/data/project-domain";
import { DAY_MS, dayNumber, fromDayNumber } from "./common";
import type { SourceTask } from "./task-source";

/*
 * Pure computations over real local records (ported from the mock/server rules: mock-project-work.ts,
 * mock-project-workload.ts, mock-project-reports.ts). Nothing here reads a store; callers pass the rows.
 */

export function isTaskDone(task: ProjectTask, workflow: ProjectWorkflow): boolean {
  return workflow.statuses.find((status) => status.id === task.statusId)?.category === "done";
}

export const isTaskCanceled = (task: ProjectTask, workflow: ProjectWorkflow): boolean =>
  workflow.statuses.find((status) => status.id === task.statusId)?.category === "canceled";
export const isTaskOpen = (task: ProjectTask, workflow: ProjectWorkflow): boolean => !isTaskDone(task, workflow) && !isTaskCanceled(task, workflow);

/** PJ-08 phase rows. Progress = done / eligible (not canceled) tasks of the phase; null without an eligible task. Behind-days is not computed. */
export function computePhaseRows(
  phases: readonly { id: string; name: string; start: string | null; end: string | null }[],
  tasks: readonly ProjectTask[],
  workflow: ProjectWorkflow,
): PhaseRowDto[] {
  return phases.map((phase) => {
    const inPhase = tasks.filter((task) => task.phaseId === phase.id && !isTaskCanceled(task, workflow));
    const done = inPhase.filter((task) => isTaskDone(task, workflow)).length;
    const dto: ProjectPhase = {
      id: phase.id,
      name: phase.name,
      start: phase.start,
      end: phase.end,
      progress: inPhase.length === 0 ? null : Math.round((done / inPhase.length) * 100),
      done: inPhase.length > 0 && done === inPhase.length,
      behindDays: null,
    };
    return { phase: dto, tasksDone: done, tasksTotal: inPhase.length };
  });
}

/**
 * SPEC PJ-08 status: Reached, At risk, Next (earliest open), Planned. At risk = an open high / critical risk linked to the
 * milestone, or due within 14 days with less than half its tasks done; an undated milestone is never "behind".
 */
export function computeMilestoneRows({
  milestones,
  tasks,
  workflow,
  risks,
  today,
}: {
  milestones: readonly ProjectMilestone[];
  tasks: readonly ProjectTask[];
  workflow: ProjectWorkflow;
  risks: readonly Pick<ProjectRisk, "open" | "milestoneId" | "severity">[];
  today: string;
}): MilestoneRowDto[] {
  const base = [...milestones].sort(compareMilestoneDue).map((milestone) => {
    const linked = tasks.filter((task) => task.milestoneId === milestone.id && !isTaskCanceled(task, workflow));
    const done = linked.filter((task) => isTaskDone(task, workflow)).length;
    const reached = milestone.done || (linked.length > 0 && done === linked.length);
    return { milestone, linked: linked.length, done, reached };
  });
  const nextId = base.find((row) => !row.reached)?.milestone.id;
  return base.map(({ milestone, linked, done, reached }) => {
    const highRisk = risks.some((risk) => risk.open && risk.milestoneId === milestone.id && (risk.severity === "high" || risk.severity === "critical"));
    const behind = milestone.due !== null && dayNumber(milestone.due) - dayNumber(today) <= 14 && (linked === 0 ? 0 : done / linked) < 0.5;
    const status: MilestoneStatus = reached ? "reached" : highRisk || behind ? "risk" : milestone.id === nextId ? "next" : "planned";
    return { milestone, status, tasksDone: done, tasksTotal: linked };
  });
}

// ── Workload (PJ-11) ─────────────────────────────────────────────────────

/** Saturday on or before `day` (Iran week). */
export function weekStartOf(day: string): string {
  const n = dayNumber(day);
  const weekday = new Date(n * DAY_MS).getUTCDay();
  return fromDayNumber(n - ((weekday + 1) % 7));
}

const period = (start: number, end: number): WorkloadPeriod => ({ start: fromDayNumber(start), end: fromDayNumber(end), weeks: (end - start + 1) / 7 });

export function weekPeriods(from: string, count: number): WorkloadPeriod[] {
  const first = dayNumber(weekStartOf(from));
  return Array.from({ length: count }, (_, index) => period(first + index * 7, first + index * 7 + 6));
}

export function monthPeriods(from: string, count: number, calendar: CalendarSystem): WorkloadPeriod[] {
  const first = startOfCalendarMonth(dayToLocalDate(from), calendar);
  return Array.from({ length: count }, (_, index) => {
    const start = dayNumber(localDateToDay(addCalendarMonths(first, index, calendar)));
    const next = dayNumber(localDateToDay(addCalendarMonths(first, index + 1, calendar)));
    return period(start, next - 1);
  });
}

export const workloadPeriods = (from: string, unit: WorkloadPeriodUnit, count: number, calendar: CalendarSystem): WorkloadPeriod[] =>
  unit === "month" ? monthPeriods(from, count, calendar) : weekPeriods(from, count);

interface Bucket {
  hours: number;
  tasks: Map<string, number | null>;
}

/** The single member's grid: open estimates spread evenly start -> due (no start = the due week). Declined assignments carry no load. */
export function computeWorkloadGrid({
  periods,
  unit,
  tasks,
  workflow,
  member,
}: {
  periods: readonly WorkloadPeriod[];
  unit: WorkloadPeriodUnit;
  tasks: readonly SourceTask[];
  workflow: ProjectWorkflow;
  member: { person: ProjectPerson; capacity: number | null };
}): WorkloadGrid {
  const bounds = periods.map((entry) => [dayNumber(entry.start), dayNumber(entry.end)] as const);
  const indexOf = (n: number) => bounds.findIndex(([start, end]) => n >= start && n <= end);
  const open = tasks.filter(({ task }) => isTaskOpen(task, workflow));
  const mine: Bucket[] = periods.map(() => ({ hours: 0, tasks: new Map() }));
  let unestimated = 0;
  const unassigned = periods.map(() => ({ estimated: new Set<string>(), all: new Set<string>(), hours: 0 }));

  for (const { task, start: plannedStart } of open) {
    const assigned = task.assignees.some((assignee) => assignee.person.id === member.person.id && assignee.state !== "declined");
    const hasAssignee = task.assignees.some((assignee) => assignee.state !== "declined");
    const estimate = task.estimateHours;
    if (assigned && estimate === null) unestimated += 1;
    if (!task.due) continue;
    const end = dayNumber(task.due);
    const start = plannedStart ? Math.min(dayNumber(plannedStart), end) : dayNumber(weekStartOf(task.due));
    const perDay = estimate === null ? 0 : estimate / (end - start + 1);
    for (let n = start; n <= end; n += 1) {
      const index = indexOf(n);
      if (index < 0) continue;
      if (!hasAssignee) {
        const cell = unassigned[index]!;
        cell.all.add(task.id);
        if (estimate !== null) {
          cell.estimated.add(task.id);
          cell.hours += perDay;
        }
        continue;
      }
      if (!assigned) continue;
      const bucket = mine[index]!;
      if (estimate === null) {
        bucket.tasks.set(task.id, null);
        continue;
      }
      bucket.hours += perDay;
      bucket.tasks.set(task.id, (bucket.tasks.get(task.id) ?? 0) + perDay);
    }
  }

  const byId = new Map(tasks.map(({ task }) => [task.id, task]));
  const round = (value: number) => Math.round(value);
  return {
    unit,
    weeks: periods.map((entry) => entry.start),
    periods,
    rows: [
      {
        person: member.person,
        role: "owner",
        capacity: member.capacity,
        unestimated,
        cells: mine.map(
          (cell): WorkloadCell => ({
            hours: round(cell.hours),
            count: cell.tasks.size,
            tasks: [...cell.tasks.entries()]
              .map(([taskId, hours]) => ({
                taskId,
                title: byId.get(taskId)?.title ?? "",
                statusId: byId.get(taskId)?.statusId ?? "",
                hours: hours === null ? null : Math.max(1, round(hours)),
              }))
              .sort((a, b) => (b.hours ?? -1) - (a.hours ?? -1)),
          }),
        ),
      },
    ],
    unassigned: unassigned.map((cell) => ({ tasks: cell.estimated.size, hours: round(cell.hours), count: cell.all.size })),
  };
}

/** Open estimate hours of the person's open tasks (the "week" card; D13). */
export function openEstimateHours(tasks: readonly SourceTask[], workflow: ProjectWorkflow, personId: string): number {
  return tasks
    .filter(({ task }) => isTaskOpen(task, workflow) && task.assignees.some((assignee) => assignee.person.id === personId && assignee.state !== "declined"))
    .reduce((sum, { task }) => sum + (task.estimateHours ?? 0), 0);
}
