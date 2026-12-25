import type { Repositories } from "@/data/repositories";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import type { TaskCouplingPart } from "../../shared/coupling";
import { createCommentRepository, createDependencyRepository, createTaskDetailRepository } from "./details-repo";
import { createImportRepository } from "./imports-repo";
import { atomic, registerKit, registeredKit, writableScope, type Kit, type ProjectTaskExtras } from "./kit";
import { restoreTasks } from "./projection";
import { taskRows, taskTombstones } from "./rows";
import { toTasks } from "./derive";
import type { ProjectTask } from "@/data/project-domain";
import { createScheduleRepository } from "./schedule-repo";
import { createProjectTasksRepository } from "./tasks-repo";

/** P16 lane B (ProjectTask, task detail, comments, dependencies, schedule, CSV import + the Personal projection). */
export const PROJECT_SLOTS_TASKS = ["projectTasks", "taskDetails", "comments", "dependencies", "schedule", "imports"] as const;
export type ProjectTaskSlots = Pick<Repositories, (typeof PROJECT_SLOTS_TASKS)[number]>;

/**
 * `coupling` = the OTHER task coupling parts (block follow, goals, recurrence), never `createProjectTaskCoupling`'s own part:
 * project-side writes call them for the projection rows they change. `extras` wires readers/writers of other lanes' rows.
 */
export function createProjectTaskSlots(db: LocalDb, ctx: LocalRepoContext, coupling?: TaskCouplingPart, extras: ProjectTaskExtras = {}): ProjectTaskSlots {
  const kit: Kit = { db, ctx, coupling, extras };
  registerKit(kit);
  return {
    projectTasks: createProjectTasksRepository(kit),
    taskDetails: createTaskDetailRepository(kit),
    comments: createCommentRepository(kit),
    dependencies: createDependencyRepository(kit),
    schedule: createScheduleRepository(kit),
    imports: createImportRepository(kit),
  };
}

/** Undo for `projectTasks.remove`: brings back tasks deleted individually (same ids, rev continues, projections too). */
export async function restoreRemovedProjectTasks(db: LocalDb, ctx: LocalRepoContext, projectId: string, ids: readonly string[]): Promise<string[]> {
  const kit: Kit = registeredKit(db) ?? { db, ctx, coupling: undefined, extras: {} };
  return atomic(kit, async (emit) => {
    const scope = await writableScope(db, projectId);
    const tombstones = (await taskTombstones(db).bulkGet([...ids])).flatMap((item) => (item && item.projectId === projectId && item.reason === "task" ? [item] : []));
    if (tombstones.length === 0) throw new RepositoryError("not-found", "Nothing to restore");
    return restoreTasks(kit, tombstones, scope.name, scope.workflow, ctx.clock(), emit);
  });
}

export { createProjectTaskCoupling } from "./coupling";
export { PROJECT_TASK_TX_TABLES } from "./kit";
export type { ProjectTaskExtras } from "./kit";
export { deleteProjectTasksInTx, isPurgedTombstone, purgeProjectTasksInTx, slimProjectTaskTombstonesInTx, remapProjectTaskStatusesInTx, restoreProjectTasksInTx } from "./project-cleanup";
export { renameProjectProjectionsInTx } from "./projection";
export type { ProjectTaskRow } from "./rows";

/** Read helper for other lanes: the Project's tasks as the domain type WITH derived blockedBy / subtasks / commentCount. */
export async function readProjectTasksDerived(db: LocalDb, projectId: string): Promise<ProjectTask[]> {
  return toTasks(db, projectId, await taskRows(db).where("projectId").equals(projectId).toArray(), true);
}
export { createProjectWorkTaskMethods } from "./work-methods";
