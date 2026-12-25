import type { PersonalServiceRepositories } from "@/data/personal-services";
import type { ProjectRepositories } from "@/data/project-repositories";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { createLocalActivityRepository } from "./activity";
import { createLocalCapacityRepository, createLocalWorkloadRepository } from "./capacity-repo";
import { createLocalProjectCalendarRepository } from "./calendar-repo";
import { createLocalProjectGoalsRepository } from "./goals-repo";
import { createLocalMilestoneRepository } from "./milestones-repo";
import { createLocalAssignmentRepository, createLocalProjectWorkRepository } from "./project-work-repo";
import { createLocalReportRepository } from "./reports-repo";
import { createLocalRiskRepository } from "./risks-repo";

/** P16 lane C (milestones + phases, risks, goals, activity, reports, workload, capacity, assignments, calendar). */
export const PROJECT_SLOTS_EXTRAS = [
  "milestones",
  "risks",
  "activity",
  "reports",
  "workload",
  "capacity",
  "assignments",
  "calendar",
  "projectWork",
  "projectGoals",
] as const;

export type ProjectExtraSlots = Pick<ProjectRepositories, "milestones" | "risks" | "activity" | "reports" | "workload" | "capacity" | "assignments" | "calendar"> &
  Pick<PersonalServiceRepositories, "projectWork" | "projectGoals">;

export function createProjectExtraSlots(db: LocalDb, ctx: LocalRepoContext): ProjectExtraSlots {
  const risks = createLocalRiskRepository(db, ctx);
  return {
    milestones: createLocalMilestoneRepository(db, ctx),
    risks: risks.repository,
    activity: createLocalActivityRepository(db),
    reports: createLocalReportRepository(db, ctx),
    workload: createLocalWorkloadRepository(db),
    capacity: createLocalCapacityRepository(db, ctx),
    assignments: createLocalAssignmentRepository(db),
    calendar: createLocalProjectCalendarRepository(db),
    projectWork: createLocalProjectWorkRepository(db, ctx, risks),
    projectGoals: createLocalProjectGoalsRepository(db, ctx),
  };
}

export { PROJECT_EXTRAS_SEED_TABLES, seedPhasesInTx, type PhaseSeed } from "./phase-seed";
export { logProjectActivityInTx, PROJECT_ACTIVITY_TABLES } from "./activity";
export { computeProjectKpis } from "./reports-repo";
export type { ActivityEntry } from "./rows";
export type { AnalyticsCompleteness, LocalAnalyticsSummary } from "./stats";
export { createProjectTaskExtras } from "./task-hooks";
