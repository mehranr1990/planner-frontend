/* The one list of wired domains (owned by the coordinator). A type without an adapter is "only on this device". */
import { financeAdapters } from "./adapters/finance";
import { goalAdapter, lifeAreaAdapter } from "./adapters/goals";
import { createProjectAdapters, type ProjectSyncOptions } from "./adapters/projects";
import { occurrenceAdapter, recurrenceAdapter, taskAdapter } from "./adapters/tasks";
import type { SyncRegistry } from "./types";

export function createSyncRegistry(options: ProjectSyncOptions): SyncRegistry {
  const project = createProjectAdapters(options);
  return {
    adapters: [lifeAreaAdapter, goalAdapter, taskAdapter, recurrenceAdapter, occurrenceAdapter, ...project.adapters, ...financeAdapters],
    projects: project.projects,
  };
}
