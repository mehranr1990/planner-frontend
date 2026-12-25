import type { ProjectKpis } from "@/data/project-domain";
import type { ProjectExportFormat, ReportRepository } from "@/data/project-repositories";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { DAY_MS, dayNumber } from "./common";
import { isTaskDone, isTaskOpen } from "./compute";
import { milestonesTable, risksTable } from "./rows";
import { computeLocalAnalytics } from "./stats";
import { readWork, requireReadableProject } from "./task-source";

/** Iran week (Sat-Fri) containing `today`, as [start, end] day numbers. */
function weekOf(today: string): [number, number] {
  const n = dayNumber(today);
  const weekday = new Date(n * DAY_MS).getUTCDay();
  const sinceSaturday = (weekday + 1) % 7;
  return [n - sinceSaturday, n - sinceSaturday + 6];
}

/** PJ-01 status-card KPIs from the real local milestones, risks and tasks (what lane A's `projects.summary` should return). */
export async function computeProjectKpis(db: LocalDb, ctx: LocalRepoContext, projectId: string): Promise<ProjectKpis> {
  await requireReadableProject(db, projectId);
  const { tasks: sourceTasks, workflow } = await readWork(db, projectId);
  const tasks = sourceTasks.map((item) => item.task);
  const milestones = await milestonesTable(db).where("projectId").equals(projectId).toArray();
  const risks = (await risksTable(db).where("projectId").equals(projectId).toArray()).filter((risk) => risk.kind === "risk" && risk.status !== "closed");
  const today = ctx.today();
  const now = dayNumber(today);
  const open = tasks.filter((task) => isTaskOpen(task, workflow));
  const overdue = open.filter((task) => task.due && dayNumber(task.due) < now);
  const [weekStart, weekEnd] = weekOf(today);
  const next = milestones
    .flatMap((milestone) => (!milestone.done && milestone.due ? [{ ...milestone, due: milestone.due }] : []))
    .sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id))[0];
  return {
    milestonesDone: milestones.filter((milestone) => milestone.done).length,
    milestonesTotal: milestones.length,
    nextMilestone: next ? { id: next.id, title: next.title, due: next.due } : null,
    overdueTasks: overdue.length,
    oldestOverdueDays: overdue.reduce((max, task) => Math.max(max, now - dayNumber(task.due!)), 0),
    openRisks: risks.length,
    highRisks: risks.filter((risk) => risk.severity === "high" || risk.severity === "critical").length,
    dueThisWeek: open.filter((task) => task.due && dayNumber(task.due) >= weekStart && dayNumber(task.due) <= weekEnd).length,
    openTasks: open.length,
  };
}

const csvCell = (value: string | number | null): string => {
  const text = value === null ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function createLocalReportRepository(db: LocalDb, ctx: LocalRepoContext): ReportRepository {
  return {
    async summary(projectId, { range, weekStartsOn }) {
      const project = await requireReadableProject(db, projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      const projectStart = (project as { startDate?: string | null }).startDate ?? null;
      return computeLocalAnalytics({
        tasks: tasks.map((item) => item.task),
        workflow,
        range,
        weekStartsOn,
        projectStart,
        today: ctx.today(),
        now: ctx.now(),
      });
    },
    async exportTasks(projectId, format: ProjectExportFormat) {
      await requireReadableProject(db, projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      const statusName = (id: string) => workflow.statuses.find((status) => status.id === id)?.name ?? id;
      const records = tasks
        .map(({ task, start }) => ({
          id: task.id,
          title: task.title,
          status: statusName(task.statusId),
          done: isTaskDone(task, workflow),
          phaseId: task.phaseId,
          milestoneId: task.milestoneId,
          priority: task.priority,
          start,
          due: task.due,
          estimateHours: task.estimateHours,
          createdAt: task.createdAt ?? null,
          startedAt: task.startedAt ?? null,
          completedAt: task.completedAt ?? null,
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
      if (format === "json") return new Blob([JSON.stringify(records, null, 2)], { type: "application/json" });
      const columns = ["id", "title", "status", "done", "phaseId", "milestoneId", "priority", "start", "due", "estimateHours", "createdAt", "startedAt", "completedAt"] as const;
      const lines = [columns.join(","), ...records.map((record) => columns.map((column) => csvCell(record[column] as string | number | null)).join(","))];
      return new Blob([lines.join("\r\n")], { type: "text/csv" });
    },
  };
}
