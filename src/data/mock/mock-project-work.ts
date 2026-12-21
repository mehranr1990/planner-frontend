import { projectWorkFixtures, sampleWorkflow } from "@/fixtures/project-work";
import type {
  MilestoneRow,
  MilestoneStatus,
  PhaseRow,
  ProjectActivity,
  ProjectKpis,
  ProjectMilestone,
  ProjectPhase,
  ProjectRisk,
  ProjectTask,
  ProjectWorkflow,
  WorkloadEntry,
} from "../project-domain";
import { compareMilestoneDue } from "../project-domain";
import type {
  ActivityRepository,
  AssignmentRepository,
  MilestoneRepository,
  WorkflowRepository,
  WorkloadRepository,
} from "../project-repositories";
import { RepositoryError } from "../repositories";
import { createMockRisks } from "./mock-project-risks";

/*
 * Work inside a project for the mock adapter (PJ-01 now; PJ-02/PJ-15 reuse
 * the same task store): phases, milestones, tasks, risks, activity, team
 * load, and my assignments. Counts (KPIs) are computed here, as the server
 * would, never in the UI. Writes check the task revision (If-Match → 409).
 */

export const CURRENT_USER_ID = "me";

export interface ProjectWorkStore {
  phases: Map<string, ProjectPhase[]>;
  milestones: Map<string, ProjectMilestone[]>;
  tasks: Map<string, ProjectTask[]>;
  risks: Map<string, ProjectRisk[]>;
  activity: Map<string, ProjectActivity[]>;
  workload: Map<string, WorkloadEntry[]>;
  workflow(projectId: string): ProjectWorkflow;
  /** Publish a new workflow version (PJ-14). */
  setWorkflow(projectId: string, workflow: ProjectWorkflow): void;
  findTask(taskId: string): ProjectTask | undefined;
}

export function createProjectWorkStore(): ProjectWorkStore {
  const entries = Object.entries(structuredClone(projectWorkFixtures));
  const map = <K extends keyof (typeof projectWorkFixtures)[string]>(key: K) =>
    new Map(entries.map(([id, work]) => [id, [...work[key]]])) as unknown as Map<
      string,
      (typeof projectWorkFixtures)[string][K] extends readonly (infer T)[] ? T[] : never
    >;
  const tasks = map("tasks");
  const workflows = new Map<string, ProjectWorkflow>();
  return {
    phases: map("phases"),
    milestones: map("milestones"),
    tasks,
    risks: map("risks"),
    activity: map("activity"),
    workload: map("workload"),
    workflow: (projectId) => workflows.get(projectId) ?? sampleWorkflow,
    setWorkflow: (projectId, workflow) => {
      workflows.set(projectId, workflow);
    },
    findTask: (taskId) => {
      for (const list of tasks.values()) {
        const found = list.find((task) => task.id === taskId);
        if (found) return found;
      }
      return undefined;
    },
  };
}

const DAY = 86_400_000;
const dayNumber = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / DAY;

/** Iran week (Sat–Fri) containing `today`, as [start, end] day numbers. */
function weekOf(today: string): [number, number] {
  const n = dayNumber(today);
  const weekday = new Date(n * DAY).getUTCDay(); // 0 Sun … 6 Sat
  const sinceSaturday = (weekday + 1) % 7;
  return [n - sinceSaturday, n - sinceSaturday + 6];
}

export function isTaskDone(task: ProjectTask, workflow: ProjectWorkflow): boolean {
  return workflow.statuses.find((status) => status.id === task.statusId)?.category === "done";
}

/** PJ-08 phase rows: done / all tasks placed in each phase (live computes the same from the visible task list). */
export function computePhaseRows(phases: readonly ProjectPhase[], tasks: readonly ProjectTask[], workflow: ProjectWorkflow): PhaseRow[] {
  return phases.map((phase) => {
    const inPhase = tasks.filter((task) => task.phaseId === phase.id);
    return { phase, tasksDone: inPhase.filter((task) => isTaskDone(task, workflow)).length, tasksTotal: inPhase.length };
  });
}

/**
 * SPEC PJ-08 status: Reached · At risk · Next (earliest open) · Planned. At risk =
 * an open high / critical risk linked to the milestone, or due within 14 days
 * with less than half its tasks done; an undated milestone is never "behind".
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
  risks: readonly ProjectRisk[];
  today: string;
}): MilestoneRow[] {
  const base = [...milestones].sort(compareMilestoneDue).map((milestone) => {
    const linked = tasks.filter((task) => task.milestoneId === milestone.id);
    const done = linked.filter((task) => isTaskDone(task, workflow)).length;
    const reached = milestone.done || (linked.length > 0 && done === linked.length);
    return { milestone, linked: linked.length, done, reached };
  });
  const nextId = base.find((row) => !row.reached)?.milestone.id;
  return base.map(({ milestone, linked, done, reached }) => {
    const highRisk = risks.some(
      (risk) => risk.open && risk.milestoneId === milestone.id && (risk.severity === "high" || risk.severity === "critical"),
    );
    const behind = milestone.due !== null && dayNumber(milestone.due) - dayNumber(today) <= 14 && (linked === 0 ? 0 : done / linked) < 0.5;
    const status: MilestoneStatus = reached ? "reached" : highRisk || behind ? "risk" : milestone.id === nextId ? "next" : "planned";
    return { milestone, status, tasksDone: done, tasksTotal: linked };
  });
}

export function isMine(task: ProjectTask): boolean {
  return task.assignees.some((assignee) => assignee.person.id === CURRENT_USER_ID && assignee.state !== "declined");
}

export function computeKpis(store: ProjectWorkStore, projectId: string, today: string): ProjectKpis {
  const workflow = store.workflow(projectId);
  const tasks = store.tasks.get(projectId) ?? [];
  const open = tasks.filter((task) => !isTaskDone(task, workflow));
  const now = dayNumber(today);
  const overdue = open.filter((task) => task.due && dayNumber(task.due) < now);
  const [weekStart, weekEnd] = weekOf(today);
  const milestones = store.milestones.get(projectId) ?? [];
  const next = milestones
    .flatMap((milestone) => (!milestone.done && milestone.due ? [{ ...milestone, due: milestone.due }] : []))
    .sort((a, b) => a.due.localeCompare(b.due))[0];
  const risks = (store.risks.get(projectId) ?? []).filter((risk) => risk.open && risk.kind === "risk");
  return {
    milestonesDone: milestones.filter((milestone) => milestone.done).length,
    milestonesTotal: milestones.length,
    nextMilestone: next ? { id: next.id, title: next.title, due: next.due } : null,
    overdueTasks: overdue.length,
    oldestOverdueDays: overdue.reduce((max, task) => Math.max(max, now - dayNumber(task.due!)), 0),
    openRisks: risks.length,
    highRisks: risks.filter((risk) => risk.severity === "high" || risk.severity === "critical").length,
    dueThisWeek: open.filter((task) => task.due && dayNumber(task.due) >= weekStart && dayNumber(task.due) <= weekEnd)
      .length,
    openTasks: open.length,
  };
}

export interface MockProjectWorkOptions {
  store: ProjectWorkStore;
  now: string;
  respond<T>(value: T): Promise<T>;
  /** Whether the current user may see team load in a project (capabilities). */
  canSeeTeamLoad(projectId: string): boolean;
  /** Whether the current user may create / edit phases and milestones (Manager+, not archived). */
  canEditMilestones?(projectId: string): boolean;
  /** Mock "today" ("YYYY-MM-DD") for milestone status. */
  today?: string;
  /** Called after my assignments change (the directory's "n for you"). */
  onAssignmentsChanged(projectId: string, delta: number): void;
  /** My acceptance changed: the task enters / leaves my Personal projection. */
  onAcceptance?(task: ProjectTask, accepted: boolean): void;
}

export function createMockProjectWork({
  store,
  now,
  respond,
  canSeeTeamLoad,
  canEditMilestones = () => false,
  today = "2026-10-13",
  onAssignmentsChanged,
  onAcceptance,
}: MockProjectWorkOptions) {
  const editGuard = (projectId: string) => {
    if (!canEditMilestones(projectId)) throw new RepositoryError("forbidden", "Manager+ only");
  };

  const milestones: MilestoneRepository = {
    listPhases: (projectId) => respond(store.phases.get(projectId) ?? []),
    listMilestones: (projectId) => respond(store.milestones.get(projectId) ?? []),
    phaseRows: (projectId) =>
      respond(computePhaseRows(store.phases.get(projectId) ?? [], store.tasks.get(projectId) ?? [], store.workflow(projectId))),
    milestoneRows: (projectId) =>
      respond(
        computeMilestoneRows({
          milestones: store.milestones.get(projectId) ?? [],
          tasks: store.tasks.get(projectId) ?? [],
          workflow: store.workflow(projectId),
          risks: store.risks.get(projectId) ?? [],
          today,
        }),
      ),
    async reorderPhases(projectId, phaseIds) {
      editGuard(projectId);
      const list = store.phases.get(projectId) ?? [];
      if (phaseIds.length !== list.length || !list.every((phase) => phaseIds.includes(phase.id))) {
        throw new RepositoryError("invalid", "Order must list every phase");
      }
      const next = phaseIds.map((id) => list.find((phase) => phase.id === id)!);
      store.phases.set(projectId, next);
      return respond(next);
    },
    async updateMilestone(_projectId, milestoneId, change, revision) {
      for (const [projectId, list] of store.milestones) {
        const milestone = list.find((item) => item.id === milestoneId);
        if (!milestone) continue;
        editGuard(projectId);
        if ((milestone.revision ?? 1) !== revision) throw new RepositoryError("conflict", `Milestone ${milestoneId} changed`);
        if (change.title !== undefined) {
          const trimmed = change.title.trim();
          if (!trimmed) throw new RepositoryError("invalid", "Title is required");
          milestone.title = trimmed;
        }
        if (change.due !== undefined && change.due !== null) milestone.due = change.due;
        if (change.done !== undefined) milestone.done = change.done;
        milestone.revision = (milestone.revision ?? 1) + 1;
        return respond(milestone);
      }
      throw new RepositoryError("not-found", `No milestone ${milestoneId}`);
    },
    async createPhase(projectId, input) {
      editGuard(projectId);
      const name = input.name.trim();
      if (!name) throw new RepositoryError("invalid", "Name is required");
      if (input.start && input.end && input.end < input.start) throw new RepositoryError("invalid", "End is before start");
      const phase: ProjectPhase = { id: `phase-${crypto.randomUUID()}`, name, start: input.start, end: input.end, progress: null, done: false, behindDays: null };
      store.phases.set(projectId, [...(store.phases.get(projectId) ?? []), phase]);
      return respond(phase);
    },
    async updatePhase(projectId, phaseId, change) {
      editGuard(projectId);
      const phase = (store.phases.get(projectId) ?? []).find((item) => item.id === phaseId);
      if (!phase) throw new RepositoryError("not-found", `No phase ${phaseId}`);
      if (change.name !== undefined) {
        if (!change.name.trim()) throw new RepositoryError("invalid", "Name is required");
        phase.name = change.name.trim();
      }
      if (change.start !== undefined) phase.start = change.start;
      if (change.end !== undefined) phase.end = change.end;
      if (phase.start && phase.end && phase.end < phase.start) throw new RepositoryError("invalid", "End is before start");
      return respond(phase);
    },
    async deletePhase(projectId, phaseId) {
      editGuard(projectId);
      const list = store.phases.get(projectId) ?? [];
      if (!list.some((item) => item.id === phaseId)) throw new RepositoryError("not-found", `No phase ${phaseId}`);
      if ((store.tasks.get(projectId) ?? []).some((task) => task.phaseId === phaseId) || (store.milestones.get(projectId) ?? []).some((milestone) => milestone.phaseId === phaseId)) throw new RepositoryError("conflict", "in-use");
      store.phases.set(projectId, list.filter((item) => item.id !== phaseId));
      return respond(undefined);
    },
    async createMilestone(projectId, input) {
      editGuard(projectId);
      const title = input.title.trim();
      if (!title) throw new RepositoryError("invalid", "Title is required");
      const milestone: ProjectMilestone = { id: `milestone-${crypto.randomUUID()}`, title, due: input.due, phaseId: input.phaseId, done: false, tasksLeft: 0, revision: 1 };
      store.milestones.set(projectId, [...(store.milestones.get(projectId) ?? []), milestone]);
      return respond(milestone);
    },
    async deleteMilestone(projectId, milestoneId) {
      editGuard(projectId);
      const list = store.milestones.get(projectId) ?? [];
      if (!list.some((item) => item.id === milestoneId)) throw new RepositoryError("not-found", `No milestone ${milestoneId}`);
      if ((store.tasks.get(projectId) ?? []).some((task) => task.milestoneId === milestoneId)) throw new RepositoryError("conflict", "in-use");
      store.milestones.set(projectId, list.filter((item) => item.id !== milestoneId));
      return respond(undefined);
    },
  };

  const workflows: WorkflowRepository = {
    published: (projectId) => respond(store.workflow(projectId)),
  };

  const activity: ActivityRepository = {
    list: (projectId, { limit } = {}) => {
      const list = [...(store.activity.get(projectId) ?? [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      return respond(limit === undefined ? list : list.slice(0, limit));
    },
  };

  const risks = createMockRisks(store, { respond, now });

  const workload: Pick<WorkloadRepository, "week"> = {
    week: (projectId) => respond(canSeeTeamLoad(projectId) ? (store.workload.get(projectId) ?? []) : []),
  };

  function myAssignment(taskId: string, revision: number, expected: "pending" | "accepted" = "pending") {
    const task = store.findTask(taskId);
    if (!task) throw new RepositoryError("not-found", `No task ${taskId}`);
    if (task.revision !== revision)
      throw new RepositoryError("conflict", `Task ${taskId} changed (revision ${task.revision})`);
    const index = task.assignees.findIndex((assignee) => assignee.person.id === CURRENT_USER_ID);
    if (index < 0 || task.assignees[index]!.state !== expected) {
      throw new RepositoryError("forbidden", "No pending assignment for you");
    }
    return { task, index };
  }

  const assignments: AssignmentRepository = {
    listMine: (projectId) => {
      const workflow = store.workflow(projectId);
      const mine = (store.tasks.get(projectId) ?? []).filter((task) => !isTaskDone(task, workflow));
      const state = (task: ProjectTask) =>
        task.assignees.find((assignee) => assignee.person.id === CURRENT_USER_ID)?.state;
      return respond({
        pending: mine.filter((task) => state(task) === "pending"),
        open: mine.filter((task) => state(task) === "accepted"),
      });
    },
    async accept(_projectId, taskId, revision) {
      const { task, index } = myAssignment(taskId, revision);
      task.assignees = task.assignees.map((assignee, at) =>
        at === index ? { ...assignee, state: "accepted" } : assignee,
      );
      task.revision += 1;
      task.updatedAt = now;
      onAssignmentsChanged(task.projectId, 0);
      onAcceptance?.(task, true);
      return respond(task);
    },
    async revertAccept(_projectId, taskId, revision) {
      const { task, index } = myAssignment(taskId, revision, "accepted");
      task.assignees = task.assignees.map((assignee, at) =>
        at === index ? { ...assignee, state: "pending" } : assignee,
      );
      task.revision += 1;
      task.updatedAt = now;
      onAcceptance?.(task, false);
      return respond(task);
    },
    async remind(_projectId, taskId) {
      const task = store.findTask(taskId);
      if (!task) throw new RepositoryError("not-found", `No task ${taskId}`);
      if (!task.assignees.some((assignee) => assignee.state === "pending")) {
        throw new RepositoryError("invalid", "Nobody is pending");
      }
      return respond(undefined);
    },
    async decline(_projectId, taskId, { reason, note, revision }) {
      const { task, index } = myAssignment(taskId, revision);
      task.assignees = task.assignees.map((assignee, at) =>
        at === index ? { ...assignee, state: "declined", reason, ...(note ? { note } : {}) } : assignee,
      );
      task.revision += 1;
      task.updatedAt = now;
      onAssignmentsChanged(task.projectId, -1);
      return respond(task);
    },
  };

  return { milestones, workflows, activity, risks, workload, assignments };
}
