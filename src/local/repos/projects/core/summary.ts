import type { ProjectCapabilities, ProjectModule, ProjectSummary } from "@/data/project-domain";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { emptyFacts, readProjectFacts, type ProjectFacts } from "./reads";
import { LOCAL_PERSON, type ProjectRow } from "./rows";

const MODULES: readonly ProjectModule[] = ["timeline", "gantt", "calendar", "milestones", "risks", "workload", "members", "files", "analytics", "settings"];

/**
 * Rights of the one local person (the owner). Everything that needs another person is off: invites, member / guest
 * management and assignment reminders. Access settings are not served (they are all about other people), so
 * `editAccess` is off. Archived and held Projects are read-only; only an archived one can be restored.
 */
export function localCapabilities(row: Pick<ProjectRow, "status" | "held">): ProjectCapabilities {
  const editable = row.status === "active" && !row.held;
  return {
    modules: Object.fromEntries(MODULES.map((module) => [module, true])) as Record<ProjectModule, boolean>,
    editStatus: editable,
    editManualStatus: editable,
    invite: false,
    createTask: editable,
    editTasks: editable,
    editAnyTask: editable,
    changeStatus: editable,
    deleteTasks: editable,
    bulkEdit: editable,
    importCsv: editable,
    assignTasks: editable,
    manageAssignments: false,
    acceptAssignments: editable,
    comment: editable,
    seeTeamLoad: true,
    createMilestone: editable,
    exceedWip: editable,
    reorderTasks: editable,
    createRisk: editable,
    editOwnRisk: editable,
    editAnyRisk: editable,
    closeRisk: editable,
    uploadFile: editable,
    manageFiles: editable,
    manageMembers: false,
    manageJuniorMembers: false,
    editCapacity: editable,
    manageGrants: false,
    seeAllWorkload: true,
    exportAnalytics: true,
    editGeneral: editable,
    editWorkflow: editable,
    editAccess: false,
    archiveProject: editable,
    ownProject: !row.held,
    restore: row.status === "archived" && !row.held,
    export: true,
  };
}

export function toSummary(row: ProjectRow, facts: ProjectFacts = emptyFacts(), restorable = false): ProjectSummary {
  const percent = facts.tasksTotal === 0 ? 0 : Math.round((facts.tasksDone / facts.tasksTotal) * 100);
  const summary: ProjectSummary = {
    id: row.id,
    name: row.name,
    key: row.key,
    initials: row.initials,
    tint: row.tint,
    description: row.description,
    role: "owner",
    health: row.health,
    lifecycle: row.status,
    statusNote: row.statusNote ? { text: row.statusNote.text, author: LOCAL_PERSON, at: row.statusNote.at } : null,
    progress: { done: facts.tasksDone, total: facts.tasksTotal, percent },
    // No approved baseline exists locally: unknown, never invented.
    expectedPercent: null,
    manualStatus: row.manualStatus,
    nextMilestone: facts.nextMilestone,
    startDate: row.startDate,
    endDate: row.endDate,
    members: [LOCAL_PERSON],
    memberCount: 1,
    forYou: facts.forYou,
    openHighRisks: facts.openHighRisks,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
  if (restorable) summary.restorable = true;
  if (row.status === "archived") {
    summary.lifecycleBy = LOCAL_PERSON;
    if (row.lifecycleAt) summary.lifecycleAt = row.lifecycleAt;
  }
  return summary;
}

/** The summary of one stored row with its real counts. */
export async function summaryOf(db: LocalDb, ctx: LocalRepoContext, row: ProjectRow): Promise<ProjectSummary> {
  const facts = (await readProjectFacts(db, ctx, [row.id])).get(row.id)!;
  return toSummary(row, facts, row.status === "archived" && !row.held);
}
