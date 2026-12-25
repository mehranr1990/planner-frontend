import type { EmitOp, LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { logProjectActivityInTx, PROJECT_ACTIVITY_TABLES } from "./activity";
import { getOwned, updateRow } from "./common";
import { isTaskCanceled, isTaskDone } from "./compute";
import { milestonesTable, phasesTable, type ActivityEntry } from "./rows";
import { readProjectTasks, readWorkflow } from "./task-source";

/*
 * What lane B's `ProjectTaskExtras` asks of lane C. The coordinator spreads `createProjectTaskExtras()` into the object it hands to
 * `createProjectTaskSlots(db, ctx, coupling, extras)` (merging `tableNames` with its other lanes' hooks).
 */
export function createProjectTaskExtras() {
  return {
    /** Tables the hooks read or write inside lane B's transactions. */
    tableNames: ["projectPhases", "projectMilestones", "projectActivity"] as readonly string[],
    async phaseExists(db: LocalDb, projectId: string, phaseId: string): Promise<boolean> {
      return (await phasesTable(db).get(phaseId))?.projectId === projectId;
    },
    async milestoneExists(db: LocalDb, projectId: string, milestoneId: string): Promise<boolean> {
      return (await milestonesTable(db).get(milestoneId))?.projectId === projectId;
    },
    /** The first phase (in order) that is not complete; null when there is none. */
    async defaultPhaseId(db: LocalDb, projectId: string): Promise<string | null> {
      const phases = (await phasesTable(db).where("projectId").equals(projectId).toArray()).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
      if (phases.length === 0) return null;
      const tasks = (await readProjectTasks(db, projectId)).map((item) => item.task);
      const workflow = await readWorkflow(db, projectId);
      const complete = (phaseId: string) => {
        const eligible = tasks.filter((task) => task.phaseId === phaseId && !isTaskCanceled(task, workflow));
        return eligible.length > 0 && eligible.every((task) => isTaskDone(task, workflow));
      };
      return phases.find((phase) => !complete(phase.id))?.id ?? null;
    },
    async logActivity(db: LocalDb, ctx: LocalRepoContext, projectId: string, entry: ActivityEntry, emit: EmitOp): Promise<void> {
      await logProjectActivityInTx(db, ctx, projectId, entry, emit);
    },
    async milestones(db: LocalDb, projectId: string) {
      const rows = await milestonesTable(db).where("projectId").equals(projectId).toArray();
      return rows.flatMap((row) => (row.due !== null ? [{ id: row.id, title: row.title, due: row.due, rev: row.rev }] : []));
    },
    /** A schedule move of a milestone, inside the caller's transaction; a stale revision is a "conflict". */
    async moveMilestone(db: LocalDb, ctx: LocalRepoContext, projectId: string, milestoneId: string, due: string, revision: number, emit: EmitOp): Promise<void> {
      const before = await getOwned(milestonesTable(db), projectId, milestoneId, "milestone");
      await updateRow(milestonesTable(db), { ...before, due }, ctx, "projectMilestone", emit, { expectedRev: revision, what: "milestone" });
    },
  };
}

export { PROJECT_ACTIVITY_TABLES };
