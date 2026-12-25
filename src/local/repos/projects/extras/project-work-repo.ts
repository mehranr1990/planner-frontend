import type { AssignmentRepository } from "@/data/project-repositories";
import type { ProjectWorkRepository, WorkAllocation, MemberAssignment, WorkloadRow } from "@/data/project-work-domain";
import { RepositoryError } from "@/data/repositories";
import { addDaysToDay } from "@/lib/dates/clock-time";
import type { LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import type { LocalRepoContext } from "../../shared/context";
import { SELF_ID } from "./common";
import { effectiveDays } from "./capacity-repo";
import { createRow, getOwned, localPerson, notFound, projectWrite, stamp, updateRow } from "./common";
import { isTaskDone, isTaskCanceled, isTaskOpen } from "./compute";
import type { LocalRiskParts } from "./risks-repo";
import { allocationsTable, assignmentsTable, milestonesTable, phasesTable, type AllocationRow, type MemberAssignmentRow } from "./rows";
import { readProjectTasks, readWork, requireReadableProject, sourceTables } from "./task-source";

/*
 * Assignments (task self-assignment views) and the project-level `projectWork` operations that exist for one person.
 * The task-depth operations (workflow binding / approvals, custom fields, checklist, work logs, comment edits, task
 * activity, goal linking) belong to the Tasks repository; they are refused here, never faked.
 */
const refuse = (feature: string) => () => Promise.reject(new LocalUnavailableError(feature));

export function createLocalAssignmentRepository(db: LocalDb): AssignmentRepository {
  return {
    async listMine(projectId) {
      await requireReadableProject(db, projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      const open = tasks.map((item) => item.task).filter((task) => isTaskOpen(task, workflow));
      const stateOf = (task: (typeof open)[number]) => task.assignees.find((assignee) => assignee.person.id === SELF_ID)?.state;
      return { pending: open.filter((task) => stateOf(task) === "pending"), open: open.filter((task) => stateOf(task) === "accepted") };
    },
    // One person assigns themselves: there is no pending offer to accept, decline or take back, and nobody to remind.
    accept: refuse("project assignment accept"),
    decline: refuse("project assignment decline"),
    revertAccept: refuse("project assignment revert"),
    remind: refuse("project assignment reminder"),
  };
}

const toMemberAssignment = (row: MemberAssignmentRow, person: Awaited<ReturnType<typeof localPerson>>): MemberAssignment => ({
  id: row.id,
  person,
  accessId: row.personId,
  target: structuredClone(row.target),
  revision: row.rev,
  revokedAt: row.revokedAt,
});

const toAllocation = (row: AllocationRow, person: Awaited<ReturnType<typeof localPerson>>): WorkAllocation => ({
  id: row.id,
  taskId: row.taskId,
  // The (task, person) assignment is identified by that pair: tasks keep no separate assignment ids locally.
  assignmentId: `${row.taskId}:${row.personId}`,
  person,
  date: row.date,
  plannedMinutes: row.plannedMinutes,
  revision: row.rev,
});

export function createLocalProjectWorkRepository(db: LocalDb, ctx: LocalRepoContext, risks: LocalRiskParts): ProjectWorkRepository {
  const requireSelf = (accessId: string) => {
    if (accessId !== SELF_ID) throw notFound("member", accessId);
  };

  const listAssignments = async (projectId: string): Promise<MemberAssignment[]> => {
    const person = await localPerson(db);
    const rows = await assignmentsTable(db).where("projectId").equals(projectId).toArray();
    return rows.sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id)).map((row) => toMemberAssignment(row, person));
  };

  const taskRefuse = (feature: string) => refuse(`project task ${feature}`);

  return {
    // PRJ-2 / PRJ-3: task depth (Tasks repository).
    workflowOf: taskRefuse("workflow state"),
    bindToLatest: taskRefuse("workflow binding"),
    decideApproval: taskRefuse("approvals"),
    history: taskRefuse("metadata history"),
    fields: taskRefuse("custom fields"),
    setFieldValue: taskRefuse("custom fields"),
    searchByField: taskRefuse("field search"),
    checklist: taskRefuse("checklist"),
    addChecklistItem: taskRefuse("checklist"),
    updateChecklistItem: taskRefuse("checklist"),
    removeChecklistItem: taskRefuse("checklist"),
    workLogs: taskRefuse("work logs"),
    addWorkLog: taskRefuse("work logs"),
    voidWorkLog: taskRefuse("work logs"),
    editComment: taskRefuse("comment edit"),
    deleteComment: taskRefuse("comment delete"),
    commentHistory: taskRefuse("comment history"),
    activity: taskRefuse("activity"),
    linkGoal: taskRefuse("goal link"),

    // PRJ-4 register items live in the same register as the risks repository.
    createRegisterItem: (projectId, input) => risks.createItem(projectId, input),
    deleteRegisterItem: (projectId, itemId) => risks.deleteItem(projectId, itemId),
    addRegisterChecklistItem: (projectId, itemId, title) => risks.addChecklist(projectId, itemId, title),
    removeRegisterChecklistItem: (projectId, itemId, checklistId) => risks.removeChecklist(projectId, itemId, checklistId),

    // PRJ-5
    async memberAssignments(projectId) {
      await requireReadableProject(db, projectId);
      return listAssignments(projectId);
    },
    assignMember(projectId, { accessId, target }) {
      return projectWrite(db, projectId, [assignmentsTable(db), phasesTable(db), milestonesTable(db)], async (emit) => {
        requireSelf(accessId);
        if (target.kind === "SECTION") throw new LocalUnavailableError("project section assignment");
        const name =
          target.kind === "PHASE"
            ? (await getOwned(phasesTable(db), projectId, target.id, "phase")).name
            : (await getOwned(milestonesTable(db), projectId, target.id, "milestone")).title;
        const live = (await assignmentsTable(db).where("projectId").equals(projectId).toArray()).some(
          (row) => row.revokedAt === null && row.target.kind === target.kind && row.target.id === target.id,
        );
        if (live) throw new RepositoryError("conflict", "already-assigned");
        await createRow(
          assignmentsTable(db),
          { id: ctx.newId(), projectId, personId: accessId, target: { kind: target.kind, id: target.id, name }, revokedAt: null, ...stamp(ctx) },
          "projectMemberAssignment",
          emit,
        );
        return listAssignments(projectId);
      });
    },
    revokeMemberAssignment(projectId, assignmentId) {
      return projectWrite(db, projectId, [assignmentsTable(db)], async (emit) => {
        const before = await getOwned(assignmentsTable(db), projectId, assignmentId, "assignment");
        if (before.revokedAt !== null) throw new RepositoryError("invalid", "already-revoked");
        await updateRow(assignmentsTable(db), { ...before, revokedAt: ctx.now() }, ctx, "projectMemberAssignment", emit, {
          expectedRev: before.rev,
          what: "assignment",
        });
        return listAssignments(projectId);
      });
    },
    async allocations(projectId, range) {
      await requireReadableProject(db, projectId);
      const person = await localPerson(db);
      const rows = await allocationsTable(db).where("projectId").equals(projectId).toArray();
      return rows
        .filter((row) => row.date >= range.from && row.date <= range.to)
        .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
        .map((row) => toAllocation(row, person));
    },
    saveAllocation(projectId, input) {
      return projectWrite(db, projectId, [allocationsTable(db), ...sourceTables(db)], async (emit) => {
        requireSelf(input.accessId);
        if (!Number.isInteger(input.plannedMinutes) || input.plannedMinutes < 0 || input.plannedMinutes > 1440) {
          throw new RepositoryError("invalid", "plannedMinutes");
        }
        const task = (await readProjectTasks(db, projectId)).find((item) => item.task.id === input.taskId)?.task;
        if (!task) throw notFound("task", input.taskId);
        // The person must hold a live (not declined) assignment on the task.
        if (!task.assignees.some((assignee) => assignee.person.id === input.accessId && assignee.state !== "declined")) {
          throw new RepositoryError("invalid", "no-assignment");
        }
        const rows = await allocationsTable(db).where("projectId").equals(projectId).toArray();
        const existing = input.id
          ? rows.find((row) => row.id === input.id)
          : rows.find((row) => row.taskId === input.taskId && row.personId === input.accessId && row.date === input.date);
        if (input.id && !existing) throw notFound("allocation", input.id);
        if (existing) {
          await updateRow(allocationsTable(db), { ...existing, taskId: input.taskId, date: input.date, plannedMinutes: input.plannedMinutes }, ctx, "projectAllocation", emit, {
            expectedRev: existing.rev,
            what: "allocation",
          });
          return;
        }
        await createRow(
          allocationsTable(db),
          { id: ctx.newId(), projectId, taskId: input.taskId, personId: input.accessId, date: input.date, plannedMinutes: input.plannedMinutes, ...stamp(ctx) },
          "projectAllocation",
          emit,
        );
      });
    },
    async workload(projectId, range): Promise<readonly WorkloadRow[]> {
      await requireReadableProject(db, projectId);
      const person = await localPerson(db);
      const days = await effectiveDays(db, projectId, { from: range.from, to: addDaysToDay(range.to, 1) });
      return days.map((day) => ({ person, accessId: SELF_ID, ...day }));
    },

    // Snapshots and documents were never asked for locally; scope history is not recorded.
    snapshots: refuse("project report snapshots"),
    createSnapshot: refuse("project report snapshots"),
    documents: refuse("project documents"),
    document: refuse("project documents"),
    createDocument: refuse("project documents"),
    saveDocument: refuse("project documents"),
    retireDocument: refuse("project documents"),
    documentVersions: refuse("project documents"),
    scopeHistory: refuse("project scope history"),

    /**
     * Counts of real records only. The state stays UNKNOWN: no health score is invented locally (OD-11);
     * the manual project health is the user's own and lives on the Project.
     */
    async health(projectId) {
      const project = await requireReadableProject(db, projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      const all = tasks.map((item) => item.task);
      const eligible = all.filter((task) => !isTaskCanceled(task, workflow));
      const completed = eligible.filter((task) => isTaskDone(task, workflow));
      const today = ctx.today();
      const blocked = new Set(workflow.statuses.filter((status) => status.category === "blocked").map((status) => status.id));
      return {
        state: "UNKNOWN" as const,
        advisory: true,
        asOf: ctx.now(),
        reasons: [],
        eligibleTasks: eligible.length,
        completedTasks: completed.length,
        overdueTasks: eligible.filter((task) => isTaskOpen(task, workflow) && task.due !== null && task.due < today).length,
        blockedTasks: eligible.filter((task) => blocked.has(task.statusId) && isTaskOpen(task, workflow)).length,
        progressPercent: eligible.length === 0 ? null : (completed.length / eligible.length) * 100,
        endDate: (project as { endDate?: string | null }).endDate ?? null,
      };
    },
  };
}
