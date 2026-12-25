import type { Table } from "dexie";
import type { ProjectTask, ProjectWorkflow } from "@/data/project-domain";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import { existingTable } from "../core/rows";
import { readWorkflowInTx } from "../core/workflow-read";
import { readProjectGate } from "../shared";

/*
 * The ONLY file of lane C that knows how lane B stores a ProjectTask and how lane A stores a workflow. Both are read-only
 * here (the tables are never written by this lane). A task row is the domain ProjectTask plus bookkeeping; the planned
 * start day and the soft-delete marker are extra fields. Reading defensively keeps one place to adapt.
 */
export const PROJECT_TASKS_TABLE = "projectTasks";
export const PROJECT_WORKFLOWS_TABLE = "projectWorkflows";

/** What lane C needs of a task: the domain task and its planned start day (not part of ProjectTask). */
export interface SourceTask {
  task: ProjectTask;
  start: string | null;
}

type TaskRowLike = Partial<ProjectTask> & {
  id: string;
  projectId: string;
  rev?: number;
  start?: string | null;
  deletedAt?: unknown;
};

export const tasksTable = (db: LocalDb): Table<TaskRowLike, string> => db.table(PROJECT_TASKS_TABLE);

/** Tables a transaction must list to read tasks and the workflow through this file. */
export function sourceTables(db: LocalDb): Table[] {
  return [tasksTable(db), existingTable(db, PROJECT_WORKFLOWS_TABLE)].filter((table): table is Table => table !== undefined);
}

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

export function toSourceTask(row: TaskRowLike): SourceTask {
  const createdAt = text(row.createdAt);
  const startedAt = text(row.startedAt);
  const completedAt = text(row.completedAt);
  const task: ProjectTask = {
    id: row.id,
    projectId: row.projectId,
    title: row.title ?? "",
    statusId: row.statusId ?? "",
    phaseId: row.phaseId ?? null,
    milestoneId: row.milestoneId ?? null,
    assignees: row.assignees ?? [],
    priority: row.priority ?? null,
    due: row.due ?? null,
    estimateHours: row.estimateHours ?? null,
    blockedBy: row.blockedBy ?? [],
    subtasks: row.subtasks ?? null,
    commentCount: row.commentCount ?? null,
    revision: row.rev ?? row.revision ?? 1,
    ...(createdAt ? { createdAt } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
  };
  return { task, start: row.start ?? null };
}

/** Live (not soft-deleted) tasks of the Project. Run inside a transaction that lists `sourceTables(db)` when atomicity matters. */
export async function readProjectTasks(db: LocalDb, projectId: string): Promise<SourceTask[]> {
  const rows = await tasksTable(db).where("projectId").equals(projectId).toArray();
  return rows.filter((row) => row.deletedAt === undefined || row.deletedAt === null).map(toSourceTask);
}

export const readWorkflow = (db: LocalDb, projectId: string): Promise<ProjectWorkflow> => readWorkflowInTx(db, projectId);

/** A consistent read of tasks + workflow (one read transaction). */
export async function readWork(db: LocalDb, projectId: string): Promise<{ tasks: SourceTask[]; workflow: ProjectWorkflow }> {
  return db.transaction("r", sourceTables(db), async () => ({
    tasks: await readProjectTasks(db, projectId),
    workflow: await readWorkflow(db, projectId),
  }));
}

/** Readers use the gate that ignores archive/hold but hides a soft-deleted Project. */
export async function requireReadableProject(db: LocalDb, projectId: string) {
  const row = await readProjectGate(db, projectId);
  if (!row) throw new RepositoryError("not-found", `No project ${projectId}`);
  return row;
}
