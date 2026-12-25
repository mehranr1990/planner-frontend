import type { ProjectKpis, ProjectMilestoneRef, ProjectWorkflow } from "@/data/project-domain";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { LOCAL_USER_ID } from "../shared";
import { existingTable, workflowsTable } from "./rows";

/*
 * Read-only counts over rows of other lanes (tasks: lane B, milestones / risks: lane C). Each lane's row shape is the
 * UI domain shape plus bookkeeping, so this reads only documented domain fields and tolerates a table that a db opened
 * before that lane registered it does not have (counts are then 0, never invented).
 */

/** The local person: the shared LOCAL_USER_ID, and "me" (the id the online UI recognises as the current user). */
export const isSelfId = (id: string): boolean => id === LOCAL_USER_ID || id === "me";

interface TaskFacts {
  statusId: string;
  due: string | null;
  assignees: readonly { person: { id: string }; state: string }[];
  deletedAt?: number;
}

export interface ProjectFacts {
  tasksTotal: number;
  tasksDone: number;
  /** My open accepted + pending assignments. */
  forYou: number;
  openTasks: number;
  openHighRisks: number;
  openRisks: number;
  milestonesDone: number;
  milestonesTotal: number;
  nextMilestone: ProjectMilestoneRef | null;
  overdueTasks: number;
  oldestOverdueDays: number;
  dueThisWeek: number;
}

const dayNumber = (day: string): number => Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);

/** Iran week (Saturday to Friday) containing `day`, as day numbers. */
function weekOf(day: string): [number, number] {
  const n = dayNumber(day);
  // 1970-01-01 (day 0) was a Thursday; Saturday = 2 mod 7 here.
  const sinceSaturday = (((n - 2) % 7) + 7) % 7;
  return [n - sinceSaturday, n - sinceSaturday + 6];
}

export function emptyFacts(): ProjectFacts {
  return {
    tasksTotal: 0,
    tasksDone: 0,
    forYou: 0,
    openTasks: 0,
    openHighRisks: 0,
    openRisks: 0,
    milestonesDone: 0,
    milestonesTotal: 0,
    nextMilestone: null,
    overdueTasks: 0,
    oldestOverdueDays: 0,
    dueThisWeek: 0,
  };
}

/** Facts of many Projects with one pass per foreign table. */
export async function readProjectFacts(
  db: LocalDb,
  ctx: LocalRepoContext,
  projectIds: readonly string[],
): Promise<Map<string, ProjectFacts>> {
  const out = new Map<string, ProjectFacts>(projectIds.map((id) => [id, emptyFacts()]));
  if (projectIds.length === 0) return out;
  const wanted = new Set(projectIds);
  const today = ctx.today();
  const now = dayNumber(today);
  const [weekStart, weekEnd] = weekOf(today);

  const workflows = new Map<string, ProjectWorkflow>();
  for (const row of await workflowsTable(db).toArray()) if (wanted.has(row.projectId)) workflows.set(row.projectId, row.workflow);
  const doneIds = (projectId: string) =>
    new Set((workflows.get(projectId)?.statuses ?? []).filter((status) => status.category === "done").map((status) => status.id));
  // A canceled status is closed too: it is neither open work nor counted as done.
  const closedIds = (projectId: string) =>
    new Set((workflows.get(projectId)?.statuses ?? []).filter((status) => status.category === "done" || status.category === "canceled").map((status) => status.id));
  const done = new Map(projectIds.map((id) => [id, doneIds(id)]));
  const closed = new Map(projectIds.map((id) => [id, closedIds(id)]));

  const tasks = existingTable(db, "projectTasks");
  if (tasks) {
    for (const row of (await tasks.toArray()) as (TaskFacts & { projectId: string })[]) {
      const facts = out.get(row.projectId);
      if (!facts || row.deletedAt !== undefined) continue;
      facts.tasksTotal += 1;
      if (done.get(row.projectId)!.has(row.statusId)) facts.tasksDone += 1;
      if (closed.get(row.projectId)!.has(row.statusId)) continue;
      facts.openTasks += 1;
      const mine = (row.assignees ?? []).some((assignee) => isSelfId(assignee.person.id) && assignee.state !== "declined");
      if (mine) facts.forYou += 1;
      if (row.due) {
        const due = dayNumber(row.due);
        if (due < now) {
          facts.overdueTasks += 1;
          facts.oldestOverdueDays = Math.max(facts.oldestOverdueDays, now - due);
        }
        if (due >= weekStart && due <= weekEnd) facts.dueThisWeek += 1;
      }
    }
  }

  const milestones = existingTable(db, "projectMilestones");
  if (milestones) {
    const next = new Map<string, { id: string; title: string; due: string }>();
    for (const row of (await milestones.toArray()) as { id: string; projectId: string; title: string; due: string | null; done: boolean }[]) {
      const facts = out.get(row.projectId);
      if (!facts) continue;
      facts.milestonesTotal += 1;
      if (row.done) facts.milestonesDone += 1;
      else if (row.due && (!next.get(row.projectId) || row.due < next.get(row.projectId)!.due)) next.set(row.projectId, { id: row.id, title: row.title, due: row.due });
    }
    for (const [projectId, milestone] of next) out.get(projectId)!.nextMilestone = milestone;
  }

  const risks = existingTable(db, "projectRisks");
  if (risks) {
    for (const row of (await risks.toArray()) as { projectId: string; kind: string; status: string; severity?: string }[]) {
      const facts = out.get(row.projectId);
      // The register's "open risk" = a risk (not an issue) that is not closed.
      if (!facts || row.kind !== "risk" || row.status === "closed") continue;
      facts.openRisks += 1;
      if (row.severity === "high" || row.severity === "critical") facts.openHighRisks += 1;
    }
  }
  return out;
}

export function kpisOf(facts: ProjectFacts): ProjectKpis {
  return {
    milestonesDone: facts.milestonesDone,
    milestonesTotal: facts.milestonesTotal,
    nextMilestone: facts.nextMilestone,
    overdueTasks: facts.overdueTasks,
    oldestOverdueDays: facts.oldestOverdueDays,
    openRisks: facts.openRisks,
    highRisks: facts.openHighRisks,
    dueThisWeek: facts.dueThisWeek,
    openTasks: facts.openTasks,
  };
}

/** Live tasks per status id (inside the caller's transaction when it lists projectTasks; 0 rows when lane B's table is absent). */
export async function taskCountsByStatus(db: LocalDb, projectId: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const tasks = existingTable(db, "projectTasks");
  if (!tasks) return out;
  for (const row of (await tasks.where("projectId").equals(projectId).toArray()) as { statusId: string; deletedAt?: number }[]) {
    if (row.deletedAt !== undefined) continue;
    out.set(row.statusId, (out.get(row.statusId) ?? 0) + 1);
  }
  return out;
}
