/* The one list of wired domains (owned by the coordinator). A type without an adapter is "only on this device". */
import { brainDumpAdapter, textCaptureAdapter, voiceCaptureAdapter } from "./adapters/capture";
import { timeEntryAdapter } from "./adapters/focus";
import { goalAdapter, goalReviewAdapter, lifeAreaAdapter } from "./adapters/goals";
import { createProjectAdapters, type ProjectSyncOptions } from "./adapters/projects";
import { occurrenceAdapter, recurrenceAdapter, taskAdapter } from "./adapters/tasks";
import type { SyncRegistry } from "./types";

export function createSyncRegistry(options: ProjectSyncOptions): SyncRegistry {
  const project = createProjectAdapters(options);
  return {
    adapters: [lifeAreaAdapter, goalAdapter, taskAdapter, recurrenceAdapter, occurrenceAdapter, ...project.adapters, textCaptureAdapter, voiceCaptureAdapter, brainDumpAdapter, timeEntryAdapter, goalReviewAdapter],
    projects: project.projects,
  };
}
