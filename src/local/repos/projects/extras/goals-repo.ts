import type { ProjectGoal, ProjectGoalStatus, ProjectGoalsRepository } from "@/data/personal-services";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { createRow, getOwned, projectWrite, requireText, stamp, updateRow } from "./common";
import { goalsTable, milestonesTable, type GoalRow } from "./rows";
import { requireReadableProject } from "./task-source";

/* FND-6 project goals: a title, a horizon, a manual 0-100 progress and an optional milestone. The description is free text (row only). */
const STATUSES: readonly ProjectGoalStatus[] = ["PLANNED", "ACTIVE", "PAUSED", "COMPLETED", "ABANDONED"];
const PRIVATE_TEXT = ["description"] as const;

const toGoal = (row: GoalRow): ProjectGoal => ({
  id: row.id,
  title: row.title,
  horizon: row.horizon,
  description: row.description,
  status: row.status,
  progress: row.progress,
  milestoneId: row.milestoneId,
});

export function createLocalProjectGoalsRepository(db: LocalDb, ctx: LocalRepoContext): ProjectGoalsRepository {
  const tables = () => [goalsTable(db), milestonesTable(db)];
  const requireMilestone = async (projectId: string, milestoneId: string | null) => {
    if (milestoneId !== null) await getOwned(milestonesTable(db), projectId, milestoneId, "milestone");
  };

  return {
    async list(projectId) {
      await requireReadableProject(db, projectId);
      const rows = await goalsTable(db).where("projectId").equals(projectId).toArray();
      return rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map(toGoal);
    },
    create(projectId, input) {
      return projectWrite(db, projectId, tables(), async (emit) => {
        const title = requireText(input.title, "Title");
        await requireMilestone(projectId, input.milestoneId);
        const description = input.description.trim();
        const row: GoalRow = {
          id: ctx.newId(),
          projectId,
          title,
          horizon: input.horizon,
          description: description || null,
          status: "PLANNED",
          progress: 0,
          milestoneId: input.milestoneId,
          createdAt: ctx.clock(),
          ...stamp(ctx),
        };
        return toGoal(await createRow(goalsTable(db), row, "projectGoal", emit, PRIVATE_TEXT));
      });
    },
    update(projectId, goalId, patch) {
      if (patch.status !== undefined && !STATUSES.includes(patch.status)) return Promise.reject(new RepositoryError("invalid", "Unknown status"));
      if (patch.progress !== undefined && (!Number.isInteger(patch.progress) || patch.progress < 0 || patch.progress > 100)) {
        return Promise.reject(new RepositoryError("invalid", "Progress must be 0-100"));
      }
      return projectWrite(db, projectId, tables(), async (emit) => {
        const before = await getOwned(goalsTable(db), projectId, goalId, "goal");
        const next: GoalRow = { ...before };
        if (patch.title !== undefined) next.title = requireText(patch.title, "Title");
        if (patch.status !== undefined) next.status = patch.status;
        if (patch.progress !== undefined) next.progress = patch.progress;
        return toGoal(await updateRow(goalsTable(db), next, ctx, "projectGoal", emit, { expectedRev: before.rev, omit: PRIVATE_TEXT, what: "goal" }));
      });
    },
    setMilestone(projectId, goalId, milestoneId) {
      return projectWrite(db, projectId, tables(), async (emit) => {
        const before = await getOwned(goalsTable(db), projectId, goalId, "goal");
        await requireMilestone(projectId, milestoneId);
        await updateRow(goalsTable(db), { ...before, milestoneId }, ctx, "projectGoal", emit, { expectedRev: before.rev, omit: PRIVATE_TEXT, what: "goal" });
      });
    },
  };
}
