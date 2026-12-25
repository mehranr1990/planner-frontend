import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import type { LocalDb } from "../../db";
import { createLocalGoalManagement } from "../../repos/capture/goals-manage";
import { createLocalPlanningGap } from "../../repos/plan/planning-gap";
import type { LocalRepoContext } from "../../repos/shared/context";
import { scopedGap } from "./capture-scoped-gap";

/*
 * What the Goals screen's "Manage goal" and "Life areas" panels read from `useRepositories().personalGap`:
 * milestones, metrics, task / habit links, progress snapshots, reviews, target history, Life areas, and the task /
 * habit catalogs the link pickers list. Mount it only around the Goals screen (not the sheets): elsewhere a present
 * `personalGap` means "live API".
 */
export function createLocalGoalsPersonalGap(db: LocalDb, ctx: LocalRepoContext): PersonalGapServices {
  const manage = createLocalGoalManagement(db, ctx);
  const planning = createLocalPlanningGap(db, ctx) as unknown as Record<string, Record<string, unknown>>;
  return scopedGap({
    goals: manage.goals,
    lifeAreas: manage.lifeAreas,
    habits: manage.habits,
    taskRecords: { getAll: planning.taskRecords!.getAll },
  });
}
