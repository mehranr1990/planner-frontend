/* The one list of wired domains (owned by the coordinator). A type without an adapter is "only on this device". */
import { brainDumpAdapter, textCaptureAdapter, voiceCaptureAdapter } from "./adapters/capture";
import type { FileBytes } from "./adapters/file-bytes";
import { createFileAdapters } from "./adapters/files";
import { financeAdapters } from "./adapters/finance";
import { timeEntryAdapter } from "./adapters/focus";
import { goalAdapter, goalReviewAdapter, lifeAreaAdapter } from "./adapters/goals";
import { habitAdapters } from "./adapters/habits";
import { createProjectAdapters, type ProjectSyncOptions } from "./adapters/projects";
import { reminderAdapters } from "./adapters/reminders";
import { occurrenceAdapter, recurrenceAdapter, taskAdapter } from "./adapters/tasks";
import { writingAdapters } from "./adapters/writing";
import type { SyncRegistry } from "./types";

export function createSyncRegistry(options: ProjectSyncOptions & { files?: FileBytes }): SyncRegistry {
  const project = createProjectAdapters(options);
  return {
    adapters: [
      lifeAreaAdapter, goalAdapter, goalReviewAdapter,
      taskAdapter, recurrenceAdapter, occurrenceAdapter,
      ...project.adapters,
      ...createFileAdapters(options),
      textCaptureAdapter, voiceCaptureAdapter, brainDumpAdapter, timeEntryAdapter,
      ...financeAdapters,
      ...habitAdapters,
      ...reminderAdapters,
      ...writingAdapters,
    ],
    projects: project.projects,
  };
}
