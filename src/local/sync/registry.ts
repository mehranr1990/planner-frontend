/* The one list of wired domains (owned by the coordinator). A type without an adapter is "only on this device". */
import { goalAdapter, lifeAreaAdapter } from "./adapters/goals";
import { habitAdapters } from "./adapters/habits";
import { reminderAdapters } from "./adapters/reminders";
import { writingAdapters } from "./adapters/writing";
import { createProjectAdapters, type ProjectSyncOptions } from "./adapters/projects";
import { occurrenceAdapter, recurrenceAdapter, taskAdapter } from "./adapters/tasks";
import type { SyncRegistry } from "./types";

export function createSyncRegistry(options: ProjectSyncOptions): SyncRegistry {
  const project = createProjectAdapters(options);
  return {
    adapters: [lifeAreaAdapter, goalAdapter, taskAdapter, recurrenceAdapter, occurrenceAdapter, ...project.adapters, ...habitAdapters, ...reminderAdapters, ...writingAdapters],
    projects: project.projects,
  };
}
