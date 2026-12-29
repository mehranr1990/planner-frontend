/* The one list of wired domains (owned by the coordinator). A type without an adapter is "only on this device". */
import { calendarEventAdapter, timeBlockAdapter } from "./adapters/calendar";
import { brainDumpAdapter, textCaptureAdapter, voiceCaptureAdapter } from "./adapters/capture";
import { createClientRecordAdapter } from "./adapters/client-record";
import { withNotice } from "./adapters/client-record-b";
import type { FileBytes } from "./adapters/file-bytes";
import { createFileAdapters, fileKinds } from "./adapters/files";
import { financeAdapters, financeKinds, savingsHistoryAdapter } from "./adapters/finance";
import { focusKinds, timeEntryAdapter } from "./adapters/focus";
import { goalAdapter, goalReviewAdapter, lifeAreaAdapter } from "./adapters/goals";
import { habitAdapters, habitKinds } from "./adapters/habits";
import { historyAdapters, historyKinds } from "./adapters/histories";
import { createProjectAdapters, type ProjectSyncOptions } from "./adapters/projects";
import { dailyPlanAdapter, planningReviewAdapter, prioritiesAdapter, weeklyPlanAdapter, workingHoursAdapter } from "./adapters/planning";
import { captureRecordKinds } from "./adapters/record-capture";
import { goalRecordKinds, goalTargetAdapter } from "./adapters/record-goals";
import { taskFileStateKind } from "./adapters/record-file-links";
import { planRecordKinds } from "./adapters/record-plan";
import { projectRecordKinds } from "./adapters/record-projects";
import { taskRecordKinds } from "./adapters/record-tasks";
import { reminderAdapters, reminderKinds } from "./adapters/reminders";
import { createSettingsAdapters, createSettingsKinds, type SettingsStorage } from "./adapters/settings";
import { checklistAdapter, labelAdapter } from "./adapters/task-links";
import { occurrenceAdapter, recurrenceAdapter, taskAdapter } from "./adapters/tasks";
import { writingAdapters, writingKinds } from "./adapters/writing";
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
  const extras = [...createSettingsKinds(options), ...habitKinds, ...reminderKinds, ...writingKinds, ...financeKinds, ...focusKinds, ...fileKinds, taskFileStateKind, ...historyKinds];
  // Kinds whose changes leave no outbox row (browser storage, rows written directly): compared every cycle.
  const noticed = extras.filter((kind) => !Object.keys(kind.outbox).length);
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
      savingsHistoryAdapter,
      ...historyAdapters,
      ...habitAdapters,
      ...reminderAdapters,
      ...writingAdapters,
      withNotice(createClientRecordAdapter([...taskRecordKinds, ...planRecordKinds, ...captureRecordKinds, ...goalRecordKinds, ...projectRecordKinds, ...extras]), noticed),
      goalTargetAdapter,
    ],
    projects: project.projects,
  };
}
