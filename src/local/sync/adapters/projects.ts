/*
 * Individual Projects: PROJECT and PROJECT_TASK. Not wired: phases/sections, milestones, task details, comments,
 * dependencies, workflow, fields, risks, goals, documents, files (they stay on this device; a shared Project's
 * copies of those types are kept in the sync records until an adapter applies them). Deleting a Project needs the
 * owner's password on the server, so it is never queued.
 */
import { PROJECT_KEY_MAX } from "@/data/project-key";
import type { Table } from "dexie";
import type { LocalDb } from "../../db";
import { projectsTable, workflowsTable, type ProjectRow } from "../../repos/projects/core/rows";
import { seedWorkflow } from "../../repos/projects/core/seed";
import { holdInTx, type HeldOutboxRecord } from "../../repos/projects/core/hold";
import { buildProjection, projectedChange } from "../../repos/projects/tasks/projection";
import { isDoneStatus, initialStatusId } from "../../repos/projects/tasks/kit";
import { detailRows, selfAssignees, taskRows, taskTombstones, type ProjectTaskRow } from "../../repos/projects/tasks/rows";
import { makeRepoContext } from "../../repos/shared/context";
import { projectTaskTables } from "../../repos/projects/tasks/kit";
import { deleteProjectTasksInTx } from "../../repos/projects/tasks/project-cleanup";
import { tasksTable, toTask } from "../../repos/shared/task-rows";
import { same } from "../merge";
import type { Command, EntityAdapter, ProjectScopeAdapter, AnyAdapter } from "../types";
import { changed } from "./goals";

/** Every local table that holds rows of a Project. */
const PROJECT_TABLES = [
  "projects", "projectWorkflows", "projectWorkflowDrafts", "projectFields", "projectHolds", "projectTasks", "projectTaskTombstones",
  "projectTaskDetails", "projectTaskComments", "projectTaskDeps", "projectImportBatches", "projectTaskChecklists", "projectTaskWorkLogs",
  "projectTaskFieldValues", "projectPhases", "projectMilestones", "projectRisks", "projectRiskHistory", "projectRiskComments",
  "projectGoals", "projectActivity", "projectCapacity", "projectAllocations", "projectMemberAssignments", "projectDocuments",
  "projectDocumentVersions", "localFiles", "localFileBlobs", "localFileFolders", "localTaskFileLinks", "localVoiceCaptures",
  "tasks", "tombstones",
] as const;

type ProjectFields = {
  title: string;
  description: string | null;
  key: string | null;
  startDate: string | null;
  endDate: string | null;
  manualStatus: string;
  state: "ACTIVE" | "ARCHIVED";
};

const MANUAL = { planned: "PLANNED", active: "ACTIVE", "on-hold": "ON_HOLD", completed: "COMPLETED", cancelled: "CANCELLED" } as const;
const manualLocal = (value: string) => (Object.keys(MANUAL) as (keyof typeof MANUAL)[]).find((k) => MANUAL[k] === value) ?? "planned";

export interface ProjectSyncOptions {
  /** The current PROJECT retention policy version (the online create flow's `catalogVersion(client, "PROJECT")`). */
  retentionPolicyVersion: () => Promise<string>;
}

export function createProjectAdapters(options: ProjectSyncOptions): { adapters: AnyAdapter[]; projects: ProjectScopeAdapter } {
  let policy: string | undefined;

  const project: EntityAdapter<ProjectFields> = {
    type: "PROJECT",
    order: 60,
    space: "project",
    tables: ["projects", "projectWorkflows", "projectHolds"],
    important: ["title", "key", "startDate", "endDate", "state", "manualStatus"],
    text: ["description"],
    outbox: { project: (op) => [op.entityId] },
    async prepare() {
      policy ??= await options.retentionPolicyVersion().catch(() => undefined);
    },
    listLocal: async (ctx) => (await projectsTable(ctx.db).toArray()).filter((r) => r.deletedAt === undefined && !r.held).map((r) => r.id),
    async read(ctx, localId) {
      const row = await projectsTable(ctx.db).get(localId);
      // Deleted on the server: nothing here can be sent, and nothing is waiting.
      if (!row || row.serverDeleted) return null;
      // Deleting a Project on the server needs the password online: it is never sent from here.
      if (row.deletedAt !== undefined) return { fields: null, projectLocalId: localId, waiting: "project-delete-needs-password" };
      return {
        fields: {
          title: row.name.trim(),
          description: row.description.trim() || null,
          key: row.key,
          startDate: row.startDate,
          endDate: row.endDate,
          manualStatus: MANUAL[row.manualStatus ?? "planned"],
          state: row.status === "archived" ? "ARCHIVED" : "ACTIVE",
        },
        projectLocalId: localId,
      };
    },
    toFields(_ctx, data) {
      const p = data as ProjectFields;
      return { title: p.title, description: p.description || null, key: p.key, startDate: p.startDate, endDate: p.endDate, manualStatus: p.manualStatus, state: p.state };
    },
    command(_ctx, { desired, server }): Command | null {
      if (!desired) return null;
      if (!server) {
        if (!policy) return null;
        const { title, description, key, startDate, endDate } = desired;
        return { operation: "PROJECT_CREATE", account: true, baseRevision: 0, body: { title, ...(description ? { description } : {}), key, startDate, endDate, retentionPolicyVersion: policy } };
      }
      const body = changed(desired, server, ["state"]);
      if (body) return { operation: "PROJECT_PATCH", body };
      if (desired.state !== server.state) return { operation: desired.state === "ARCHIVED" ? "PROJECT_ARCHIVE" : "PROJECT_UNARCHIVE", account: true, body: {} };
      return null;
    },
    async write(ctx, { localId, fields }) {
      const stored = await projectsTable(ctx.db).get(localId);
      const repo = makeRepoContext();
      const row: ProjectRow = stored
        ? structuredClone(stored)
        : {
            id: localId, rev: 0, updatedAt: 0, status: "active", name: fields.title, key: "", initials: "", tint: "blue", description: "",
            template: "blank", startDate: null, endDate: null, health: null, statusNote: null, manualStatus: "planned", capacityHours: null, createdAt: ctx.now(),
          };
      row.name = fields.title;
      row.description = fields.description ?? "";
      row.key = fields.key ?? (row.key || localId.replace(/-/g, "").slice(0, Math.min(6, PROJECT_KEY_MAX)).toUpperCase());
      row.initials ||= Array.from(fields.title).slice(0, 2).join("").toLocaleUpperCase();
      row.startDate = fields.startDate;
      row.endDate = fields.endDate;
      row.manualStatus = manualLocal(fields.manualStatus);
      row.status = fields.state === "ARCHIVED" ? "archived" : "active";
      delete row.deletedAt;
      row.rev = (stored?.rev ?? 0) + 1;
      row.updatedAt = ctx.now();
      await projectsTable(ctx.db).put(row);
      if (!stored) await workflowsTable(ctx.db).put({ projectId: localId, rev: 1, updatedAt: row.updatedAt, workflow: seedWorkflow("blank", repo.now()) });
    },
    async remove(ctx, localId) {
      const row = await projectsTable(ctx.db).get(localId);
      if (row && row.deletedAt === undefined) await projectsTable(ctx.db).put({ ...row, deletedAt: ctx.now(), rev: row.rev + 1, updatedAt: ctx.now() });
    },
  };

  type TaskFields = { title: string; priority: string; status: "OPEN" | "IN_PROGRESS" | "DONE"; estimatedMinutes: number | null };

  const workflowOf = async (db: LocalDb, projectId: string) => (await workflowsTable(db).get(projectId))?.workflow;

  const projectTask: EntityAdapter<TaskFields> = {
    type: "PROJECT_TASK",
    order: 70,
    space: "project",
    tables: ["projects", "projectWorkflows", "projectTasks", "projectTaskTombstones", "projectTaskDetails", "tasks", "tombstones"],
    important: ["title", "status", "priority"],
    text: [],
    outbox: { projectTask: (op) => [op.entityId] },
    listLocal: async (ctx) => (await taskRows(ctx.db).toCollection().primaryKeys()) as string[],
    async read(ctx, localId) {
      const row = await taskRows(ctx.db).get(localId);
      if (!row) {
        const gone = await taskTombstones(ctx.db).get(localId);
        if (!gone) return null;
        // Tasks that went with their Project are not task deletions: the server keeps them until the Project goes.
        const project = await projectsTable(ctx.db).get(gone.projectId);
        if (project?.serverDeleted) return null;
        const withProject = gone.reason === "project" || project?.deletedAt !== undefined;
        return { fields: null, projectLocalId: gone.projectId, ...(withProject ? { waiting: "project-delete-needs-password" } : {}) };
      }
      const workflow = await workflowOf(ctx.db, row.projectId);
      const category = workflow?.statuses.find((s) => s.id === row.statusId)?.category;
      return {
        fields: {
          title: row.title.trim(),
          priority: row.priority ? row.priority.toUpperCase() : "NONE",
          status: category === "done" ? "DONE" : category === "todo" || !category ? "OPEN" : "IN_PROGRESS",
          estimatedMinutes: row.estimateHours === null ? null : Math.round(row.estimateHours * 60),
        },
        projectLocalId: row.projectId,
        requires: [{ type: "PROJECT", localId: row.projectId }],
      };
    },
    toFields(_ctx, data) {
      const t = data as { title: string; priority: string; status: string; estimatedMinutes?: number | null };
      return {
        title: t.title,
        priority: t.priority,
        status: t.status === "DONE" ? "DONE" : t.status === "IN_PROGRESS" ? "IN_PROGRESS" : "OPEN",
        estimatedMinutes: t.estimatedMinutes ?? null,
      };
    },
    command(_ctx, { desired, server }): Command | null {
      if (!desired) return server ? { operation: "PROJECT_TASK_DELETE", body: {} } : null;
      if (!server)
        return { operation: "PROJECT_TASK_CREATE", baseRevision: 0, body: { title: desired.title, priority: desired.priority } };
      const body = changed(desired, server, ["estimatedMinutes"]);
      if (body) return { operation: "PROJECT_TASK_PATCH", body };
      return desired.estimatedMinutes !== server.estimatedMinutes ? { operation: "PROJECT_TASK_ESTIMATE", body: { estimatedMinutes: desired.estimatedMinutes } } : null;
    },
    async write(ctx, { localId, fields, data }) {
      const stored = await taskRows(ctx.db).get(localId);
      const projectId = stored?.projectId ?? (await ctx.localId("PROJECT", (data as { projectId: string }).projectId));
      const workflow = await workflowOf(ctx.db, projectId);
      const project = await projectsTable(ctx.db).get(projectId);
      if (!workflow || !project) return false;
      const now = ctx.now();
      const at = new Date(now).toISOString();
      const inCategory = (status: TaskFields["status"]) =>
        workflow.statuses.find((s) => s.category === (status === "DONE" ? "done" : status === "OPEN" ? "todo" : "active"))?.id ??
        workflow.statuses.find((s) => (status === "DONE" ? s.category === "done" : s.category !== "done" && s.category !== "todo"))?.id;
      const current = stored ? workflow.statuses.find((s) => s.id === stored.statusId)?.category : undefined;
      const currentStatus = current === "done" ? "DONE" : current === "todo" ? "OPEN" : current ? "IN_PROGRESS" : undefined;
      const statusId = currentStatus === fields.status ? stored!.statusId : (inCategory(fields.status) ?? initialStatusId(workflow));
      const row: ProjectTaskRow = {
        ...(stored ?? {
          id: localId, projectId, phaseId: null, milestoneId: null, assignees: selfAssignees(), due: null, start: null,
          order: (await taskRows(ctx.db).where("projectId").equals(projectId).count()) + 1,
          createdAt: (data as { createdAt?: string }).createdAt ?? at,
        }),
        title: fields.title,
        priority: fields.priority === "NONE" ? null : (fields.priority.toLowerCase() as ProjectTaskRow["priority"]),
        statusId,
        estimateHours: fields.estimatedMinutes === null ? null : fields.estimatedMinutes / 60,
        modifiedAt: at,
        rev: (stored?.rev ?? 0) + 1,
        updatedAt: now,
      } as ProjectTaskRow;
      if (isDoneStatus(workflow, statusId)) row.completedAt ??= at;
      else delete row.completedAt;
      await taskRows(ctx.db).put(row);
      await taskTombstones(ctx.db).delete(localId);
      if (!(await detailRows(ctx.db).get(localId))) await detailRows(ctx.db).put({ id: localId, projectId, subtasks: [], showInCalendar: false, rev: 1, updatedAt: now });
      // The Personal projection (same id) follows, written directly: applying a pull never emits outbox rows.
      const personal = await tasksTable(ctx.db).get(localId);
      if (!personal) {
        const projection = buildProjection(row, project.name, workflow);
        await tasksTable(ctx.db).put({ ...projection, rev: 1, updatedAt: now, done: projection.status === "done" ? 1 : 0 });
        await ctx.db.table("tombstones").delete(localId);
      } else {
        const next = projectedChange(personal, stored ?? row, row, project.name, workflow);
        if (next) await tasksTable(ctx.db).put({ ...personal, ...next, rev: personal.rev + 1, updatedAt: now, done: next.status === "done" ? 1 : 0 });
      }
    },
    async remove(ctx, localId) {
      const row = await taskRows(ctx.db).get(localId);
      if (!row) return;
      const personal = await tasksTable(ctx.db).get(localId);
      const { rev: _rev, updatedAt: _u, done: _d, ...task } = personal ?? ({} as NonNullable<typeof personal>);
      await taskTombstones(ctx.db).put({
        id: localId, projectId: row.projectId, deletedAt: ctx.now(), reason: "task", row, personal: personal ? task : null,
        personalRev: personal?.rev ?? 0, blocks: [], rev: row.rev, updatedAt: ctx.now(),
      });
      await taskRows(ctx.db).delete(localId);
      await tasksTable(ctx.db).delete(localId);
    },
  };

  const projects: ProjectScopeAdapter = {
    tables: PROJECT_TABLES,
    entityType: "PROJECT",
    async purge(ctx, projectId, clean) {
      const removed: Record<string, unknown[]> = {};
      const unsent: Record<string, unknown[]> = {};
      type Row = Record<string, unknown>;
      const add = (into: Record<string, unknown[]>, name: string, rows: Row[]) => {
        if (rows.length) into[name] = [...(into[name] ?? []), ...rows];
      };
      const synced = (type: string, id: unknown) => clean.has(`${type}|${String(id)}`);
      /** Nothing here that the server lacks. Fields the adapters do not carry count as unsent. */
      const onServer: Record<string, (row: Row) => boolean> = {
        projects: (r) => synced("PROJECT", r.id) && !r.health && !r.statusNote && r.capacityHours == null,
        projectTasks: (r) => synced("PROJECT_TASK", r.id) && !r.due && !r.start && !r.phaseId && !r.milestoneId,
        tasks: (r) => untouched.has(r.id),
        projectTaskDetails: (r) => !(r.subtasks as unknown[] | undefined)?.length && !r.showInCalendar,
        projectWorkflows: (r) => r.rev === 1,
        projectHolds: () => true,
      };
      // Personal planning on a projection is not synced: it only counts as "on the server" while it is as generated.
      const untouched = new Set<unknown>();
      const name = (await projectsTable(ctx.db).get(projectId))?.name ?? "";
      const workflow = await workflowOf(ctx.db, projectId);
      for (const row of await taskRows(ctx.db).where("projectId").equals(projectId).toArray()) {
        const personal = await tasksTable(ctx.db).get(row.id);
        if (!personal || !workflow || !synced("PROJECT_TASK", row.id)) continue;
        const expected = buildProjection(row, name, workflow) as unknown as Row;
        const actual = toTask(personal) as unknown as Row;
        const own = ["date", "time", "durationMinutes", "energy", "context", "description", "notes", "checklist", "labels", "links", "category", "goalId", "deadline"];
        if (own.every((key) => same(actual[key] ?? null, expected[key] ?? null))) untouched.add(row.id);
      }
      const take = async (name: string, match: (row: Row) => boolean) => {
        const table: Table<Row, unknown> = ctx.db.table(name);
        const rows = await table.filter(match).toArray();
        if (!rows.length) return;
        const keyPath = table.schema.primKey.keyPath as string;
        await table.bulkDelete(rows.map((row) => row[keyPath]));
        add(removed, name, rows);
        add(unsent, name, rows.filter((row) => !onServer[name]?.(row)));
      };
      const ids = new Set<unknown>([projectId, ...(await taskRows(ctx.db).where("projectId").equals(projectId).primaryKeys())]);
      // No adapter syncs files yet: rows and bytes stay where Backup covers them, and are listed.
      const owned = (await ctx.db.table("localFiles").filter((row) => ids.has(row.ownerId) || row.projectId === projectId).toArray()) as Row[];
      add(unsent, "keptFiles", owned.map((row) => ({ id: row.id, name: row.name, projectId })));
      for (const name of PROJECT_TABLES) {
        if (name.startsWith("local") || name === "tombstones" || name === "projects") continue;
        await take(name, (row) => row.projectId === projectId);
      }
      await take("projects", (row) => row.id === projectId);
      return { removed, unsent };
    },
    async hold(ctx, projectId) {
      const row = await projectsTable(ctx.db).get(projectId);
      if (row && row.deletedAt === undefined && !row.held) await holdInTx(ctx.db, makeRepoContext(), projectId);
    },
    async release(ctx, projectId) {
      const row = await projectsTable(ctx.db).get(projectId);
      if (!row?.held) return;
      const next = { ...row };
      delete next.held;
      await projectsTable(ctx.db).put(next);
      await ctx.db.table("projectHolds").delete(projectId);
      await ctx.db.outbox.toCollection().modify((op) => {
        if ((op as HeldOutboxRecord).heldProjectId === projectId) delete (op as HeldOutboxRecord).heldProjectId;
      });
    },
    dbTables: (db) => projectTaskTables(db).map((table) => table.name),
    async softDelete(ctx, projectId) {
      const row = await projectsTable(ctx.db).get(projectId);
      if (!row) return;
      const now = ctx.now();
      if (row.deletedAt === undefined) {
        // The same soft delete as on this device (tasks and projections too), without outbox rows. The task seam
        // refuses a held or archived Project, so both marks are lifted for the duration.
        const open: ProjectRow = { ...row, status: "active" };
        delete open.held;
        await projectsTable(ctx.db).put(open);
        await deleteProjectTasksInTx(ctx.db, makeRepoContext(), projectId, () => {});
      }
      await projectsTable(ctx.db).put({ ...row, deletedAt: row.deletedAt ?? now, serverDeleted: true, rev: row.rev + 1, updatedAt: now });
    },
  };

  return { adapters: [project, projectTask], projects };
}
