/* The one list of wired domains (owned by the coordinator). A type without an adapter is "only on this device". */
import { calendarEventAdapter, timeBlockAdapter } from "./adapters/calendar";
import { goalAdapter, lifeAreaAdapter } from "./adapters/goals";
import { createProjectAdapters, type ProjectSyncOptions } from "./adapters/projects";
import { occurrenceAdapter, recurrenceAdapter, taskAdapter } from "./adapters/tasks";
import { dailyPlanAdapter, planningReviewAdapter, prioritiesAdapter, weeklyPlanAdapter, workingHoursAdapter } from "./adapters/planning";
import { checklistAdapter, labelAdapter } from "./adapters/task-links";
import type { SyncRegistry } from "./types";

export function createSyncRegistry(options: ProjectSyncOptions): SyncRegistry {
  const project = createProjectAdapters(options);
  return {
    adapters: [lifeAreaAdapter, goalAdapter, taskAdapter, recurrenceAdapter, occurrenceAdapter,
      workingHoursAdapter, labelAdapter, checklistAdapter, calendarEventAdapter, timeBlockAdapter, weeklyPlanAdapter, dailyPlanAdapter, planningReviewAdapter, prioritiesAdapter,
      ...project.adapters],
    projects: project.projects,
  };
}
