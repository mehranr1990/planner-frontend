/* The one list of wired domains (owned by the coordinator). A type without an adapter is "only on this device". */
import type { FileBytes } from "./adapters/file-bytes";
import { createFileAdapters } from "./adapters/files";
import { goalAdapter, lifeAreaAdapter } from "./adapters/goals";
import { createProjectAdapters, type ProjectSyncOptions } from "./adapters/projects";
import { occurrenceAdapter, recurrenceAdapter, taskAdapter } from "./adapters/tasks";
import type { SyncRegistry } from "./types";

export function createSyncRegistry(options: ProjectSyncOptions & { files?: FileBytes }): SyncRegistry {
  const project = createProjectAdapters(options);
  return {
    adapters: [lifeAreaAdapter, goalAdapter, taskAdapter, recurrenceAdapter, occurrenceAdapter, ...project.adapters, ...createFileAdapters(options)],
    projects: project.projects,
  };
}
