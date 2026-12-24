import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../db";
import { createLocalTasksRepository, type LocalTasksOptions } from "./tasks-repo";
import { unavailableRepository } from "./unavailable";

/*
 * Every Repositories slot except `tasks` (and the optional invalidatePlanning /
 * personalGap, which stay absent) refuses with LocalUnavailableError. The list is
 * explicit so a slot added to Repositories fails type-checking here until it is
 * either implemented or listed.
 */
const REFUSED_SLOTS = [
  // Personal modules
  "blocks", "inbox", "plan", "habits", "goals", "journal", "finance", "insights", "brainDump", "review",
  // ProjectRepositories
  "projects", "invitations", "milestones", "workflows", "activity", "risks", "files", "members", "grants",
  "reports", "workflowDrafts", "fields", "imports", "settings", "workload", "capacity", "assignments",
  "projectTasks", "taskDetails", "comments", "dependencies", "projectCreate", "memberInvites", "reassign",
  "schedule", "calendar",
  // TeamRepositories
  "teamWork", "teams", "teamInvitations", "presence", "teamPlans", "teamCapacity", "teamCalendar",
  "teamEvents", "teamActivity", "teamCheckins", "teamRecognition", "teamFeedback", "teamFiles",
  "teamReports", "teamSettings", "teamTasks", "teamSprints", "projectAssociations", "teamGoals",
  "teamMembers", "teamBacklog",
  // PersonalServiceRepositories
  "projectWork", "projectGoals", "figures", "guestAccess", "teamNotices", "notificationCenter", "recovery",
  "workingHours", "notifications", "invitationFeed", "reminders", "routines", "taskFiles", "bills",
  "financeReports",
] as const satisfies readonly (keyof Repositories)[];

type RefusedSlot = (typeof REFUSED_SLOTS)[number];
type Missing = Exclude<keyof Repositories, RefusedSlot | "tasks" | "invalidatePlanning" | "personalGap">;
// Compile-time exhaustiveness: errors if a slot of Repositories is neither real nor listed.
const _allSlotsCovered: [Missing] extends [never] ? true : Missing = true;
void _allSlotsCovered;

export const LOCAL_REFUSED_SLOTS: readonly string[] = REFUSED_SLOTS;

export function createLocalRepositories(db: LocalDb, options?: LocalTasksOptions): Repositories {
  const refused: Record<string, unknown> = {};
  for (const slot of REFUSED_SLOTS) refused[slot] = unavailableRepository<object>(slot);
  // The single cast: the generic stubs stand in for every refused slot.
  return { ...(refused as Omit<Repositories, "tasks">), tasks: createLocalTasksRepository(db, options) };
}
