import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../db";
import { createLocalTasksRepository, type LocalTasksOptions } from "./tasks-repo";
import { unavailableRepository } from "./unavailable";
import { composeTaskCoupling } from "./shared/coupling";
import { makeRepoContext } from "./shared/context";
import { createBlocksCoupling, createPlanSlots, PLAN_SLOTS } from "./plan";
import { CAPTURE_SLOTS, createCaptureSlots, createGoalsCoupling } from "./capture";
import { createFinanceSlots, FINANCE_SLOTS } from "./finance";
import { createHabitsSlots, HABITS_SLOTS } from "./habits";
import { createNotesSlots, NOTES_SLOTS } from "./notes";
import { createRecurrenceCoupling } from "./tasks/recurrence-repo";
import { createFocusPlanPart } from "./focus";
import { createInsightsSlots, INSIGHTS_SLOTS } from "./insights";
import { createSettingsSlots, SETTINGS_SLOTS } from "./settings";
import { createProjectComposition, PROJECT_SLOTS } from "./projects";
import { createFileSlots, FILE_SLOTS } from "./files-slots";

/*
 * Every Repositories slot is exactly one of: tasks (lane A), a lane slot list (each lane factory refuses the slots
 * it has not implemented yet), or the explicit REFUSED list below (Projects/Team/Company/Social/Shared/files: other
 * phases or online-only). A slot added to Repositories fails type-checking here until it is implemented or listed.
 */
const REFUSED_SLOTS = [
  // Project slots implemented in P16 are composed from ./projects; these remain online-only:
  "invitations", "grants", "memberInvites", "reassign",
  // TeamRepositories (online only)
  "teamWork", "teams", "teamInvitations", "presence", "teamPlans", "teamCapacity", "teamCalendar",
  "teamEvents", "teamActivity", "teamCheckins", "teamRecognition", "teamFeedback", "teamFiles",
  "teamReports", "teamSettings", "teamTasks", "teamSprints", "projectAssociations", "teamGoals",
  "teamMembers", "teamBacklog",
  // PersonalServiceRepositories not owned by a lane
  "figures", "guestAccess", "teamNotices", "recovery",
  "invitationFeed",
] as const satisfies readonly (keyof Repositories)[];

type RefusedSlot = (typeof REFUSED_SLOTS)[number];
type LaneSlot = (
  | typeof PLAN_SLOTS
  | typeof CAPTURE_SLOTS
  | typeof FINANCE_SLOTS
  | typeof HABITS_SLOTS
  | typeof NOTES_SLOTS
  | typeof INSIGHTS_SLOTS
  | typeof SETTINGS_SLOTS
  | typeof PROJECT_SLOTS
  | typeof FILE_SLOTS
)[number];
type Missing = Exclude<keyof Repositories, RefusedSlot | LaneSlot | "tasks" | "invalidatePlanning" | "personalGap">;
// Compile-time exhaustiveness: errors if a slot of Repositories is neither real nor listed.
const _allSlotsCovered: [Missing] extends [never] ? true : Missing = true;
void _allSlotsCovered;

export const LOCAL_REFUSED_SLOTS: readonly string[] = REFUSED_SLOTS;

export function createLocalRepositories(db: LocalDb, options?: LocalTasksOptions): Repositories {
  const refused: Record<string, unknown> = {};
  for (const slot of REFUSED_SLOTS) refused[slot] = unavailableRepository<object>(slot);
  const ctx = makeRepoContext(options);
  const blocksPart = createBlocksCoupling(ctx);
  const goalsPart = createGoalsCoupling(ctx);
  // The recurrence part acts on occurrence tasks inside its own transactions, so it needs the block/goal parts too.
  const recurrencePart = createRecurrenceCoupling(db, { ...ctx, coupling: composeTaskCoupling(blocksPart, goalsPart) });
  const baseCoupling = composeTaskCoupling(blocksPart, goalsPart, recurrencePart);
  const projects = createProjectComposition(db, ctx, baseCoupling);
  const coupling = composeTaskCoupling(blocksPart, goalsPart, recurrencePart, projects.taskCoupling);
  const tasks = createLocalTasksRepository(db, { ...options, coupling });
  const capture = createCaptureSlots(db, ctx);
  const plan = createPlanSlots(db, ctx, { focus: createFocusPlanPart(db, ctx) });
  const finance = createFinanceSlots(db, ctx);
  const habits = createHabitsSlots(db, ctx);
  const notes = createNotesSlots(db, ctx);
  const settings = createSettingsSlots(db, ctx);
  const insights = createInsightsSlots(db, ctx, {
    tasks,
    blocks: plan.blocks,
    goals: capture.goals,
    habits: habits.habits,
    journal: notes.journal,
    finance: finance.finance,
    plan: plan.plan,
  });
  // The single cast: the generic stubs stand in for every refused slot.
  return { ...(refused as object), ...plan, ...capture, ...finance, ...habits, ...notes, ...insights, ...settings, ...projects.slots, ...createFileSlots(db, ctx), tasks } as Repositories;
}
