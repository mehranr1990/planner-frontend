import type { Table } from "dexie";
import type { Task, TimeBlock } from "@/data/domain";
import type { ProjectPriority, ProjectTask, TaskAssignee, TaskDependency } from "@/data/project-domain";
import type { LocalDb } from "../../../db";
import { LOCAL_PERSON } from "../core/rows";

/*
 * Stored shapes of lane B (index strings: ../stores-tasks.ts). `rev` / `updatedAt` are sync bookkeeping the UI never sees.
 * Every row carries projectId so a read can never leak another Project's data. See INTERFACE.md.
 */
export interface Stamped {
  rev: number;
  /** Epoch ms of the last local write. */
  updatedAt: number;
}

/** The one local assignee. Every local ProjectTask is self-assigned and accepted (collaboration is online only). */
export const SELF_ASSIGNEE: TaskAssignee = { person: LOCAL_PERSON, state: "accepted" };
export const selfAssignees = (): TaskAssignee[] => [structuredClone(SELF_ASSIGNEE)];

export interface ProjectTaskRow extends Stamped {
  id: string;
  projectId: string;
  title: string;
  statusId: string;
  phaseId: string | null;
  milestoneId: string | null;
  assignees: TaskAssignee[];
  priority: ProjectPriority | null;
  /** Gregorian day or null. */
  due: string | null;
  /** Planned start day (Gantt); null = derived from due + estimate. */
  start: string | null;
  estimateHours: number | null;
  /** Manual order inside the Project (board column order). */
  order: number;
  /** ISO instants (ctx.now()). */
  createdAt: string;
  completedAt?: string;
  startedAt?: string;
  /** The open status the task left when it moved to a done status (a reopen goes back there). */
  statusBeforeDone?: string;
  /** ISO instant of the last write (ProjectTask.updatedAt). */
  modifiedAt: string;
}

export interface ProjectTaskTombstone extends Stamped {
  id: string;
  projectId: string;
  deletedAt: number;
  reason: "task" | "project" | "personal" | "import-undo";
  row: ProjectTaskRow;
  /** The projection as it was (null when the Personal row had already left). */
  personal: Task | null;
  personalRev: number;
  /** Timeline blocks that followed the projection; they come back on restore. */
  blocks: TimeBlock[];
}

export interface ProjectTaskDetailRow extends Stamped {
  /** = task id. */
  id: string;
  projectId: string;
  subtasks: { id: string; title: string; done: boolean }[];
  showInCalendar: boolean;
}

export interface ProjectTaskCommentRow extends Stamped {
  id: string;
  projectId: string;
  taskId: string;
  authorId: string;
  at: string;
  body: string;
  versions: { revision: number; body: string; at: string }[];
}

export interface ProjectTaskDepRow extends Stamped {
  id: string;
  projectId: string;
  predecessorId: string;
  successorId: string;
  type: TaskDependency["type"];
  lagDays: number;
}

export interface ProjectImportBatchRow {
  id: string;
  projectId: string;
  taskIds: string[];
  createdAt: number;
  undoUntil: number;
}

export const taskRows = (db: LocalDb): Table<ProjectTaskRow, string> => db.table("projectTasks");
export const taskTombstones = (db: LocalDb): Table<ProjectTaskTombstone, string> => db.table("projectTaskTombstones");
export const detailRows = (db: LocalDb): Table<ProjectTaskDetailRow, string> => db.table("projectTaskDetails");
export const commentRows = (db: LocalDb): Table<ProjectTaskCommentRow, string> => db.table("projectTaskComments");
export const depRows = (db: LocalDb): Table<ProjectTaskDepRow, string> => db.table("projectTaskDeps");
export const batchRows = (db: LocalDb): Table<ProjectImportBatchRow, string> => db.table("projectImportBatches");

/** The tables of this lane (always present: registered in migration v11). */
export const OWN_TABLE_NAMES = [
  "projectTasks",
  "projectTaskTombstones",
  "projectTaskDetails",
  "projectTaskComments",
  "projectTaskDeps",
  "projectImportBatches",
  "projectTaskChecklists",
  "projectTaskWorkLogs",
  "projectTaskFieldValues",
] as const;

/** Derived-on-read parts of a ProjectTask (not stored on the row). */
export interface TaskDerived {
  blockedBy: readonly string[];
  subtasks: { done: number; total: number };
  commentCount: number;
}

export function toProjectTask(row: ProjectTaskRow, derived: TaskDerived, can?: ProjectTask["can"]): ProjectTask {
  const task: ProjectTask = {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    statusId: row.statusId,
    phaseId: row.phaseId,
    milestoneId: row.milestoneId,
    assignees: structuredClone(row.assignees),
    priority: row.priority,
    due: row.due,
    estimateHours: row.estimateHours,
    blockedBy: [...derived.blockedBy],
    subtasks: { ...derived.subtasks },
    commentCount: derived.commentCount,
    revision: row.rev,
    updatedAt: row.modifiedAt,
    createdAt: row.createdAt,
  };
  if (row.completedAt) task.completedAt = row.completedAt;
  if (row.startedAt) task.startedAt = row.startedAt;
  if (can) task.can = can;
  return task;
}

/** Outbox payload of a ProjectTask: structure and the task title (like every Personal task payload), never bookkeeping. */
export function taskPayload(row: ProjectTaskRow) {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    statusId: row.statusId,
    phaseId: row.phaseId,
    milestoneId: row.milestoneId,
    assigneeIds: row.assignees.map((assignee) => assignee.person.id),
    priority: row.priority,
    due: row.due,
    start: row.start,
    estimateHours: row.estimateHours,
    order: row.order,
    createdAt: row.createdAt,
    ...(row.completedAt ? { completedAt: row.completedAt } : {}),
    ...(row.startedAt ? { startedAt: row.startedAt } : {}),
    revision: row.rev,
  };
}

export const depPayload = (row: ProjectTaskDepRow) => ({
  id: row.id,
  projectId: row.projectId,
  predecessorId: row.predecessorId,
  successorId: row.successorId,
  type: row.type,
  lagDays: row.lagDays,
});

export const detailPayload = (row: ProjectTaskDetailRow) => ({
  id: row.id,
  projectId: row.projectId,
  subtasks: row.subtasks.map((item) => ({ ...item })),
  showInCalendar: row.showInCalendar,
});

export interface ProjectTaskChecklistRow extends Stamped {
  /** = task id. */
  id: string;
  projectId: string;
  items: { id: string; title: string; completed: boolean }[];
}
export interface ProjectTaskWorkLogRow extends Stamped {
  id: string;
  projectId: string;
  taskId: string;
  startedAt: string;
  endedAt: string;
  seconds: number;
  voided: boolean;
}
export interface ProjectTaskFieldValueRow extends Stamped {
  /** `${taskId}:${fieldId}` */
  id: string;
  projectId: string;
  taskId: string;
  fieldId: string;
  value: string | boolean | string[];
}
export const checklistRows = (db: LocalDb): Table<ProjectTaskChecklistRow, string> => db.table("projectTaskChecklists");
export const workLogRows = (db: LocalDb): Table<ProjectTaskWorkLogRow, string> => db.table("projectTaskWorkLogs");
export const fieldValueRows = (db: LocalDb): Table<ProjectTaskFieldValueRow, string> => db.table("projectTaskFieldValues");
