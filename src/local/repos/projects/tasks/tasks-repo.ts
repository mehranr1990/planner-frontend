import type { ProjectPerson, ProjectPriority, ProjectTask, ProjectWorkflow } from "@/data/project-domain";
import type {
  BulkUpdateResult,
  NewProjectTaskInput,
  ProjectTaskFilters,
  ProjectTaskPatch,
  ProjectTaskQuery,
  ProjectTaskRepository,
  ProjectTaskView,
} from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import type { EmitOp } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import { LOCAL_USER_ID } from "../shared";
import { LOCAL_PERSON } from "../core/rows";
import { EMPTY_DERIVED, toTasks, WRITABLE_CAN } from "./derive";
import {
  atomic,
  checkDay,
  checkEstimate,
  cleanTitle,
  initialStatusId,
  isDoneStatus,
  categoryOf,
  readableScope,
  writableScope,
  type Kit,
  type ProjectScope,
} from "./kit";
import { createProjection, deleteTasks, followOtherParts, followProjection, type ProjectionWrites } from "./projection";
import { selfAssignees, taskPayload, taskRows, toProjectTask, type ProjectTaskRow } from "./rows";

/*
 * ProjectTaskRepository over Dexie (behaviour: mock-project-tasks.ts, api-project-tasks-repository.ts). Local mode is one person:
 * every task is self-assigned and accepted, so "mine" = all open tasks and "unassigned" is always empty. Every write is ONE
 * writeAtomic: the Project gate, the ProjectTask row + op, its Personal projection row + op, and the other coupling parts.
 */

const SELF_IDS = new Set<string>([LOCAL_USER_ID, "me"]);

/** Assignees are always exactly yourself locally; anything else is a collaboration feature (refused, never invented). */
function checkAssignees(ids: readonly string[]): void {
  if (ids.some((id) => !SELF_IDS.has(id))) throw new RepositoryError("invalid", "Not a member of this project");
  if (ids.length === 0) throw new LocalUnavailableError("project-task-unassign");
}

/** The public patch, plus "no priority" which only the Personal side can ask for. */
export type InternalPatch = Omit<ProjectTaskPatch, "priority"> & { priority?: ProjectPriority | null };

export interface ChangeOptions {
  /** A status move needs a workflow transition (update / bulk / transition); schedule moves never change status. */
  enforceTransition?: boolean;
  /** Over-the-limit moves need this (Manager+ online; the owner locally). */
  exceedWip?: boolean;
  checkWip?: boolean;
}

/** Applies `patch` to a copy of `before`; returns null when nothing changed. Throws RepositoryError before anything is written. */
export function patched(kit: Kit, scope: ProjectScope, before: ProjectTaskRow, patch: InternalPatch, options: ChangeOptions, wipCount?: number): ProjectTaskRow | null {
  const next = structuredClone(before);
  const now = kit.ctx.now();
  if (patch.title !== undefined) next.title = cleanTitle(patch.title);
  if (patch.statusId !== undefined && patch.statusId !== before.statusId) {
    const { workflow } = scope;
    if (!workflow.statuses.some((status) => status.id === patch.statusId)) throw new RepositoryError("invalid", `Unknown status ${patch.statusId}`);
    if (options.enforceTransition && !(workflow.transitions[before.statusId] ?? []).includes(patch.statusId)) throw new RepositoryError("invalid", "transition");
    if (options.checkWip) {
      const limit = workflow.wipLimits?.[patch.statusId];
      if (limit !== undefined && (wipCount ?? 0) + 1 > limit && !options.exceedWip) throw new RepositoryError("invalid", "wip-limit");
    }
    const category = categoryOf(workflow, patch.statusId);
    const wasDone = isDoneStatus(workflow, before.statusId);
    if (category === "done") {
      next.completedAt = now;
      if (!wasDone) next.statusBeforeDone = before.statusId;
    } else delete next.completedAt;
    if ((category === "active" || category === "done") && !next.startedAt) next.startedAt = now;
    next.statusId = patch.statusId;
  }
  if (patch.phaseId !== undefined) {
    if (!patch.phaseId) throw new RepositoryError("invalid", "A task needs a phase");
    next.phaseId = patch.phaseId;
  }
  if (patch.milestoneId !== undefined) next.milestoneId = patch.milestoneId;
  if (patch.priority !== undefined) next.priority = patch.priority;
  if (patch.due !== undefined) {
    checkDay(patch.due, "Due date");
    next.due = patch.due;
  }
  if (patch.start !== undefined) {
    checkDay(patch.start, "Start date");
    next.start = patch.start;
  }
  if (patch.estimateHours !== undefined) {
    checkEstimate(patch.estimateHours);
    next.estimateHours = patch.estimateHours;
  }
  if (patch.assigneeIds !== undefined) checkAssignees(patch.assigneeIds);
  if (next.start && next.due && next.start > next.due) {
    // Only the due day moved: the stored start is stale, so the start is derived again; an explicit start after the due day is refused.
    if (patch.start === undefined) next.start = null;
    else throw new RepositoryError("invalid", "The start day is after the due day");
  }
  const sameFields = JSON.stringify({ ...next, rev: 0, updatedAt: 0, modifiedAt: "" }) === JSON.stringify({ ...before, rev: 0, updatedAt: 0, modifiedAt: "" });
  if (sameFields) return null;
  next.rev = before.rev + 1;
  next.updatedAt = kit.ctx.clock();
  next.modifiedAt = now;
  return next;
}

/** Inside a transaction: writes the changed row, its op, its projection and the status activity. */
export async function writeChanged(kit: Kit, scope: ProjectScope, before: ProjectTaskRow, after: ProjectTaskRow, emit: EmitOp, writes: ProjectionWrites): Promise<void> {
  await taskRows(kit.db).put(after);
  emit({ entityType: "projectTask", entityId: after.id, op: "update", baseRev: before.rev, payload: taskPayload(after) });
  await followProjection(kit, before, after, scope.name, scope.workflow, kit.ctx.clock(), emit, writes);
  if (kit.extras.logActivity && before.statusId !== after.statusId) {
    const status = scope.workflow.statuses.find((item) => item.id === after.statusId);
    await kit.extras.logActivity(kit.db, kit.ctx, after.projectId, isDoneStatus(scope.workflow, after.statusId) ? { kind: "completed", task: after.title } : { kind: "moved", task: after.title, status: status?.name ?? after.statusId }, emit);
  }
}

function viewPredicates(workflow: ProjectWorkflow, today: string): Record<ProjectTaskView, (task: ProjectTask) => boolean> {
  const done = (task: ProjectTask) => isDoneStatus(workflow, task.statusId);
  return {
    all: () => true,
    mine: (task) => !done(task),
    unassigned: (task) => !done(task) && task.assignees.length === 0,
    overdue: (task) => !done(task) && task.due !== null && task.due < today,
    completed: done,
  };
}

function matchesFilters(task: ProjectTask, filters: ProjectTaskFilters | undefined): boolean {
  if (!filters) return true;
  if (filters.statusIds?.length && !filters.statusIds.includes(task.statusId)) return false;
  if (filters.priorities?.length && !(task.priority && filters.priorities.includes(task.priority))) return false;
  if (filters.milestoneIds?.length && !(task.milestoneId && filters.milestoneIds.includes(task.milestoneId))) return false;
  if (filters.assigneeIds?.length) {
    const ids = task.assignees.filter((assignee) => assignee.state !== "declined").map((assignee) => assignee.person.id);
    const wantsUnassigned = filters.assigneeIds.includes("none") && ids.length === 0;
    if (!wantsUnassigned && !ids.some((id) => filters.assigneeIds!.includes(id) || (SELF_IDS.has(id) && filters.assigneeIds!.some((wanted) => SELF_IDS.has(wanted))))) return false;
  }
  return true;
}

const byOrder = (a: ProjectTaskRow, b: ProjectTaskRow) => a.order - b.order || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

export function createProjectTasksRepository(kit: Kit): ProjectTaskRepository {
  const { db, ctx } = kit;

  const rowIn = async (projectId: string, taskId: string): Promise<ProjectTaskRow> => {
    const row = await taskRows(db).get(taskId);
    if (!row || row.projectId !== projectId) throw new RepositoryError("not-found", `No task ${taskId}`);
    return row;
  };

  async function finish(projectId: string, rows: readonly ProjectTaskRow[], writable = true): Promise<ProjectTask[]> {
    return toTasks(db, projectId, rows, writable);
  }

  return {
    async list(projectId, query: ProjectTaskQuery = {}) {
      const scope = await readableScope(db, projectId);
      const rows = (await taskRows(db).where("projectId").equals(projectId).toArray()).sort(byOrder);
      const search = query.search?.trim().toLocaleLowerCase() ?? "";
      const all = await finish(projectId, rows, scope.writable);
      const base = all.filter((task) => matchesFilters(task, query.filters) && (!search || task.title.toLocaleLowerCase().includes(search)));
      const inView = viewPredicates(scope.workflow, ctx.today());
      const counts = Object.fromEntries((Object.keys(inView) as ProjectTaskView[]).map((view) => [view, base.filter(inView[view]).length])) as Record<ProjectTaskView, number>;
      return { tasks: base.filter(inView[query.view ?? "all"]), counts };
    },

    async get(projectId, taskId) {
      const scope = await readableScope(db, projectId);
      const [task] = await finish(projectId, [await rowIn(projectId, taskId)], scope.writable);
      return task!;
    },

    async members(projectId): Promise<readonly ProjectPerson[]> {
      await readableScope(db, projectId);
      return [structuredClone(LOCAL_PERSON)];
    },

    async create(projectId, input: NewProjectTaskInput) {
      const title = cleanTitle(input.title);
      checkDay(input.due, "Due date");
      checkEstimate(input.estimateHours);
      if (!input.phaseId) throw new RepositoryError("invalid", "A task needs a phase");
      if (input.assigneeId !== undefined) checkAssignees([input.assigneeId]);
      const row = await atomic(kit, async (emit) => {
        const scope = await writableScope(db, projectId);
        if (kit.extras.phaseExists && !(await kit.extras.phaseExists(db, projectId, input.phaseId))) throw new RepositoryError("not-found", `No phase ${input.phaseId}`);
        const siblings = await taskRows(db).where("projectId").equals(projectId).toArray();
        const id = ctx.newId();
        const created: ProjectTaskRow = {
          id,
          projectId,
          title,
          statusId: initialStatusId(scope.workflow),
          phaseId: input.phaseId,
          milestoneId: null,
          assignees: selfAssignees(),
          priority: input.priority ?? "medium",
          due: input.due ?? null,
          start: null,
          estimateHours: input.estimateHours ?? null,
          order: siblings.length ? Math.max(...siblings.map((item) => item.order)) + 1 : 0,
          createdAt: ctx.now(),
          rev: 1,
          updatedAt: ctx.clock(),
          modifiedAt: ctx.now(),
        };
        await taskRows(db).add(created);
        emit({ entityType: "projectTask", entityId: id, op: "create", payload: taskPayload(created) });
        const writes: ProjectionWrites = { changes: [] };
        await createProjection(kit, created, scope.name, scope.workflow, ctx.clock(), emit, writes);
        await followOtherParts(kit, writes, ctx.clock(), emit);
        return created;
      });
      return toProjectTask(row, EMPTY_DERIVED, WRITABLE_CAN);
    },

    async update(projectId, taskId, patch, revision) {
      const row = await atomic(kit, async (emit) => {
        const scope = await writableScope(db, projectId);
        const before = await rowIn(projectId, taskId);
        if (before.rev !== revision) throw new RepositoryError("conflict", `Task ${taskId} changed`);
        const after = patched(kit, scope, before, patch, { enforceTransition: true });
        if (!after) return before;
        const writes: ProjectionWrites = { changes: [] };
        await writeChanged(kit, scope, before, after, emit, writes);
        await followOtherParts(kit, writes, ctx.clock(), emit);
        return after;
      });
      const [task] = await finish(projectId, [row]);
      return task!;
    },

    async bulkUpdate(projectId, taskIds, patch): Promise<BulkUpdateResult> {
      if (patch.assigneeIds !== undefined) checkAssignees(patch.assigneeIds);
      const ids = [...new Set(taskIds)];
      const { done, failedIds } = await atomic(kit, async (emit) => {
        const scope = await writableScope(db, projectId);
        const writes: ProjectionWrites = { changes: [] };
        const out: ProjectTaskRow[] = [];
        const failed: string[] = [];
        for (const id of ids) {
          const before = await taskRows(db).get(id);
          if (!before || before.projectId !== projectId) {
            failed.push(id);
            continue;
          }
          let after: ProjectTaskRow | null;
          try {
            after = patched(kit, scope, before, patch, { enforceTransition: true });
          } catch (error) {
            // A task the patch cannot apply to (workflow transition, invalid value) is reported, nothing is applied to it.
            if (error instanceof RepositoryError) {
              failed.push(id);
              continue;
            }
            throw error;
          }
          if (after) await writeChanged(kit, scope, before, after, emit, writes);
          out.push(after ?? before);
        }
        await followOtherParts(kit, writes, ctx.clock(), emit);
        return { done: out, failedIds: failed };
      });
      return { updated: await finish(projectId, done), failedIds };
    },

    async remove(projectId, taskIds) {
      const ids = [...new Set(taskIds)];
      await atomic(kit, async (emit) => {
        await writableScope(db, projectId);
        const rows: ProjectTaskRow[] = [];
        for (const id of ids) rows.push(await rowIn(projectId, id));
        await deleteTasks(kit, rows, "task", ctx.clock(), emit);
      });
    },

    async transition(projectId, taskId, toStatusId, revision, { exceedWip = false } = {}) {
      const row = await atomic(kit, async (emit) => {
        const scope = await writableScope(db, projectId);
        const before = await rowIn(projectId, taskId);
        if (before.rev !== revision) throw new RepositoryError("conflict", `Task ${taskId} changed`);
        const inStatus = toStatusId === before.statusId ? 0 : await taskRows(db).where("[projectId+statusId]").equals([projectId, toStatusId]).count();
        const after = patched(kit, scope, before, { statusId: toStatusId }, { enforceTransition: true, checkWip: true, exceedWip }, inStatus);
        if (!after) return before;
        const writes: ProjectionWrites = { changes: [] };
        await writeChanged(kit, scope, before, after, emit, writes);
        await followOtherParts(kit, writes, ctx.clock(), emit);
        return after;
      });
      const [task] = await finish(projectId, [row]);
      return task!;
    },

    async reorder(projectId, orderedIds) {
      await atomic(kit, async (emit) => {
        await writableScope(db, projectId);
        if (new Set(orderedIds).size !== orderedIds.length) throw new RepositoryError("invalid", "A task can only be listed once");
        const rows: ProjectTaskRow[] = [];
        for (const id of orderedIds) {
          const row = await taskRows(db).get(id);
          if (!row || row.projectId !== projectId) throw new RepositoryError("invalid", "Unknown task in order");
          rows.push(row);
        }
        // The same set of order slots, handed out in the new sequence (other tasks keep their place).
        const slots = rows.map((row) => row.order).sort((a, b) => a - b);
        const unique = new Set(slots).size === slots.length;
        const orders = unique ? slots : rows.map((_row, index) => (slots[0] ?? 0) + index);
        for (const [index, before] of rows.entries()) {
          if (before.order === orders[index]) continue;
          const after: ProjectTaskRow = { ...before, order: orders[index]!, rev: before.rev + 1, updatedAt: ctx.clock(), modifiedAt: ctx.now() };
          await taskRows(db).put(after);
          emit({ entityType: "projectTask", entityId: after.id, op: "update", baseRev: before.rev, payload: taskPayload(after) });
        }
      });
    },

    async countByStatus(projectId) {
      const scope = await readableScope(db, projectId);
      const counts: Record<string, number> = Object.fromEntries(scope.workflow.statuses.map((status) => [status.id, 0]));
      for (const row of await taskRows(db).where("projectId").equals(projectId).toArray()) counts[row.statusId] = (counts[row.statusId] ?? 0) + 1;
      return counts;
    },
  };
}
