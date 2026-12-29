/* The one list of wired domains (owned by the coordinator). A type without an adapter is "only on this device". */
import { calendarEventAdapter, timeBlockAdapter } from "./adapters/calendar";
import { brainDumpAdapter, textCaptureAdapter, voiceCaptureAdapter } from "./adapters/capture";
import { createClientRecordAdapter } from "./adapters/client-record";
import type { FileBytes } from "./adapters/file-bytes";
import { createFileAdapters } from "./adapters/files";
import { financeAdapters } from "./adapters/finance";
import { timeEntryAdapter } from "./adapters/focus";
import { goalAdapter, goalReviewAdapter, lifeAreaAdapter } from "./adapters/goals";
import { habitAdapters } from "./adapters/habits";
import { createProjectAdapters, type ProjectSyncOptions } from "./adapters/projects";
import { dailyPlanAdapter, planningReviewAdapter, prioritiesAdapter, weeklyPlanAdapter, workingHoursAdapter } from "./adapters/planning";
import { captureRecordKinds } from "./adapters/record-capture";
import { goalRecordKinds, goalTargetAdapter } from "./adapters/record-goals";
import { planRecordKinds } from "./adapters/record-plan";
import { taskRecordKinds } from "./adapters/record-tasks";
import { reminderAdapters } from "./adapters/reminders";
import { createSettingsAdapters, type SettingsStorage } from "./adapters/settings";
import { checklistAdapter, labelAdapter } from "./adapters/task-links";
import { occurrenceAdapter, recurrenceAdapter, taskAdapter } from "./adapters/tasks";
import { writingAdapters } from "./adapters/writing";
import type { AnyAdapter, SyncRegistry } from "./types";
import type { SaturdayWeek } from "./week-start";

export function createSyncRegistry(options: ProjectSyncOptions & { files?: FileBytes; saturdayWeek?: SaturdayWeek; settings?: SettingsStorage | null }): SyncRegistry {
  const project = createProjectAdapters(options);
  // Weeks here start on Saturday; the server refuses a week that does not start on the account's first day.
  const weekly: AnyAdapter = {
    ...weeklyPlanAdapter,
    async prepare(ctx, assertAccount) {
      if (options.saturdayWeek && ((await ctx.db.table("planWeeks").count()) || (await ctx.db.table("reviewWeekly").count()))) await options.saturdayWeek(assertAccount);
    },
  };
  return {
    adapters: [
      ...createSettingsAdapters(options),
      lifeAreaAdapter, goalAdapter, goalReviewAdapter,
      taskAdapter, recurrenceAdapter, occurrenceAdapter,
      workingHoursAdapter, labelAdapter, checklistAdapter, calendarEventAdapter, timeBlockAdapter, weekly, dailyPlanAdapter, planningReviewAdapter, prioritiesAdapter,
      ...project.adapters,
      ...createFileAdapters(options),
      textCaptureAdapter, voiceCaptureAdapter, brainDumpAdapter, timeEntryAdapter,
      ...financeAdapters,
      ...habitAdapters,
      ...reminderAdapters,
      ...writingAdapters,
      createClientRecordAdapter([...taskRecordKinds, ...planRecordKinds, ...captureRecordKinds, ...goalRecordKinds]),
      goalTargetAdapter,
    ],
    projects: project.projects,
  };
}
