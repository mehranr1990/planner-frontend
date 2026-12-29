/*
 * Individual Projects. This file owns PROJECT, the read-only handling and the purge; the other types are in
 * projects-records.ts and projects-work.ts, and what stays on this device in projects-device.ts.
 * Not wired (no local form, or no command): TaskAssignment-based allocations, dated capacity, risk history, workflows
 * with their drafts and bindings (the local categories, WIP limits and roles have no server form). Files belong to the
 * files domain. Deleting a Project needs the owner's password on the server, so it is never queued.
 */
import { PROJECT_KEY_MAX } from "@/data/project-key";
import type { Table } from "dexie";
import { projectsTable, workflowsTable, type ProjectRow } from "../../repos/projects/core/rows";
import { seedWorkflow } from "../../repos/projects/core/seed";
import { holdInTx, type HeldOutboxRecord } from "../../repos/projects/core/hold";
import { buildProjection } from "../../repos/projects/tasks/projection";
import { taskRows } from "../../repos/projects/tasks/rows";
import { makeRepoContext } from "../../repos/shared/context";
import { projectTaskTables } from "../../repos/projects/tasks/kit";
import { deleteProjectTasksInTx } from "../../repos/projects/tasks/project-cleanup";
import { tasksTable, toTask } from "../../repos/shared/task-rows";
import { same } from "../merge";
import type { Command, EntityAdapter, ProjectScopeAdapter, AnyAdapter } from "../types";
import { changed } from "./goals";
import { DEVICE_ONLY, deviceOnlyAdapter, forgetDeviceOnly } from "./projects-device";
import { arrivedNote, digest } from "./record-projects";
import { clientValue } from "./client-record-b";
import { extraAdapters, extrasOfRow } from "./projects-extras";
import { recordAdapters } from "./projects-records";
import { dropUploadedFile } from "./files";
import { PROJECT_TABLES, TABLES, WAIT_DELETE } from "./projects-shared";
import { workAdapters, workflowOf } from "./projects-work";
import { workflowAdapters } from "./projects-workflow";
import { allocationAdapters } from "./projects-allocations";

type ProjectFields = {
  title: string;
  description: string | null;
  key: string | null;
  startDate: string | null;
  endDate: string | null;
  manualStatus: string;
  state: "ACTIVE" | "ARCHIVED";
  statusNote: string | null;
  color: string | null;
};

/** The server keeps a colour; this device one of four tints. An unknown server colour is kept as it is. */
const TINT_COLOR = { blue: "#2563EB", indigo: "#4F46E5", amber: "#D97706", purple: "#7C3AED" } as const;
type Tinted = ProjectRow & { syncColor?: { raw: string | null; tint: ProjectRow["tint"] } };
const colorOf = (row: Tinted) => (row.syncColor && row.syncColor.tint === row.tint ? row.syncColor.raw : TINT_COLOR[row.tint]);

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
    version: 2,
    order: 60,
    space: "project",
    tables: [...TABLES, "meta"],
    important: ["title", "key", "startDate", "endDate", "state", "manualStatus"],
    text: ["description", "statusNote"],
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
      if (row.deletedAt !== undefined) return { fields: null, projectLocalId: localId, waiting: WAIT_DELETE };
      return {
        fields: {
          title: row.name.trim(),
          description: row.description.trim() || null,
          key: row.key,
          startDate: row.startDate,
          endDate: row.endDate,
          manualStatus: MANUAL[row.manualStatus ?? "planned"],
          state: row.status === "archived" ? "ARCHIVED" : "ACTIVE",
          statusNote: row.statusNote?.text.trim() || null,
          color: colorOf(row),
        },
        projectLocalId: localId,
      };
    },
    toFields(_ctx, data) {
      const p = data as ProjectFields;
      return {
        title: p.title, description: p.description || null, key: p.key, startDate: p.startDate, endDate: p.endDate, manualStatus: p.manualStatus, state: p.state,
        statusNote: p.statusNote || null, color: p.color ?? null,
      };
    },
    command(_ctx, { desired, server }): Command | null {
      if (!desired) return null;
      if (!server) {
        if (!policy) return null;
        const { title, description, key, startDate, endDate, color } = desired;
        return {
          operation: "PROJECT_CREATE",
          account: true,
          baseRevision: 0,
          body: { title, ...(description ? { description } : {}), ...(color ? { color } : {}), key, startDate, endDate, retentionPolicyVersion: policy },
        };
      }
      const body = changed(desired, server, ["state"]);
      if (body) return { operation: "PROJECT_PATCH", body };
      if (desired.state !== server.state) return { operation: desired.state === "ARCHIVED" ? "PROJECT_ARCHIVE" : "PROJECT_UNARCHIVE", account: true, ...(desired.state === "ARCHIVED" ? { afterChildren: true } : {}), body: {} };
      return null;
    },
    async write(ctx, { localId, fields, data }) {
      const stored = await projectsTable(ctx.db).get(localId);
      const repo = makeRepoContext();
      const row: Tinted = stored
        ? structuredClone(stored)
        : {
            id: localId, rev: 0, updatedAt: 0, status: "active", name: fields.title, key: "", initials: "", tint: "blue", description: "",
            template: "blank", startDate: null, endDate: null, health: null, statusNote: null, manualStatus: "planned", capacityHours: null,
            createdAt: Date.parse((data as { createdAt?: string } | null)?.createdAt ?? "") || ctx.now(),
          };
      row.name = fields.title;
      row.description = fields.description ?? "";
      row.key = fields.key ?? (row.key || localId.replace(/-/g, "").slice(0, Math.min(6, PROJECT_KEY_MAX)).toUpperCase());
      row.initials ||= Array.from(fields.title).slice(0, 2).join("").toLocaleUpperCase();
      row.startDate = fields.startDate;
      row.endDate = fields.endDate;
      row.manualStatus = manualLocal(fields.manualStatus);
      row.status = fields.state === "ARCHIVED" ? "archived" : "active";
      if ((row.statusNote?.text.trim() || null) !== fields.statusNote) {
        // The writer's own time of these words, where its private record is here already (record-projects.ts).
        const told = fields.statusNote ? await clientValue(ctx, "PROJECT_NOTE", localId) : null;
        const own = told && told.noteDigest === digest(fields.statusNote!) ? (told.statusNoteAt as string) : null;
        row.statusNote = fields.statusNote ? { text: fields.statusNote, at: own ?? new Date(ctx.now()).toISOString() } : null;
        if (row.statusNote && !own) await ctx.db.meta.put({ key: arrivedNote(localId), value: row.statusNote.at });
      }
      if (colorOf(row) !== fields.color) {
        const tint = (Object.keys(TINT_COLOR) as ProjectRow["tint"][]).find((k) => TINT_COLOR[k] === fields.color?.toUpperCase());
        if (tint) row.tint = tint;
        row.syncColor = { raw: fields.color, tint: row.tint };
      }
      // A Project that is here again: the revision of its old deletion says nothing about the next one.
      if (stored?.deletedAt !== undefined || stored?.serverDeleted) await ctx.db.meta.delete(`syncProjectDeleted:${localId}`);
      delete row.deletedAt;
      delete row.serverDeleted;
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
      /** The server type that carries each table's rows, and the column naming the record. */
      const carried: Record<string, [string, string]> = {
        projects: ["PROJECT", "id"], projectTasks: ["PROJECT_TASK", "id"], projectPhases: ["PHASE", "id"], projectMilestones: ["MILESTONE", "id"],
        projectTaskDeps: ["PROJECT_DEPENDENCY", "id"], projectRisks: ["PROJECT_RISK", "id"], projectTaskComments: ["PROJECT_COMMENT", "id"],
        projectRiskComments: ["PROJECT_COMMENT", "id"], projectDocuments: ["PROJECT_DOCUMENT", "id"], projectDocumentVersions: ["PROJECT_DOCUMENT_VERSION", "id"],
        projectGoals: ["PROJECT_GOAL", "id"], projectCapacity: ["PROJECT_CAPACITY_TEMPLATE", "id"], projectMemberAssignments: ["PROJECT_MEMBER_ASSIGNMENT", "id"],
        projectTaskChecklists: ["PROJECT_CHECKLIST", "id"], projectTaskWorkLogs: ["PROJECT_WORK_LOG", "id"], projectFields: ["PROJECT_FIELD", "id"],
        projectTaskFieldValues: ["PROJECT_FIELD_VALUE", "taskId"], projectAllocations: ["PROJECT_ALLOCATION", "id"],
      };
      /** An extra of the row that the server does not have yet. */
      const extrasUnsent = async (table: string, row: Row) => {
        for (const localId of extrasOfRow(table, row)) {
          if ((await extraAdapters[0]!.read(ctx, localId))?.fields && !synced("PROJECT_EXTRA", localId)) return true;
        }
        return false;
      };
      // A Personal copy is on the server when its task is and it holds nothing of its own.
      const untouched = new Set<unknown>();
      const name = (await projectsTable(ctx.db).get(projectId))?.name ?? "";
      const workflow = await workflowOf(ctx.db, projectId);
      for (const row of await taskRows(ctx.db).where("projectId").equals(projectId).toArray()) {
        const personal = await tasksTable(ctx.db).get(row.id);
        if (!personal || !workflow || !synced("PROJECT_TASK", row.id)) continue;
        // A column the server cannot name is this device's own planning.
        const category = workflow.statuses.find((s) => s.id === row.statusId)?.category;
        if (category !== "review" && category !== "blocked" && !(await extrasUnsent("tasks", row as never))) untouched.add(row.id);
      }
      /** Nothing here that the server lacks. */
      const onServer = async (table: string, row: Row): Promise<boolean> => {
        if (await extrasUnsent(table === "tasks" ? "tasks" : table, row)) return false;
        if (table === "projectWorkflows") return row.rev === 1 || synced("PROJECT_WORKFLOW", `board:${String(row.projectId)}`);
        if (table === "projectRiskHistory") return String(row.id).includes(":");
        if (table === "projectTaskDetails") return ((row.subtasks ?? []) as { id: string }[]).every((item) => synced("PROJECT_TASK", item.id));
        if (table === "tasks") {
          if (untouched.has(row.id)) return true;
          // A task never synced: its copy counts as the generated one only while it still is.
          const task = await taskRows(ctx.db).get(row.id as string);
          return !!task && !!workflow && same(toTask(row as never), buildProjection(task, name, workflow));
        }
        if (table === "projectHolds") return true;
        // A link to a milestone is carried by its extra alone.
        if (table === "projectTaskDeps" && !synced("PROJECT_DEPENDENCY", row.id)) return synced("PROJECT_EXTRA", `MILESTONE_LINK:${String(row.id)}`);
        const [type, key] = carried[table] ?? [];
        if (!type || !synced(type, row[key!])) return false;
        return !(await DEVICE_ONLY[table]?.(ctx, row as never))?.length;
      };
      const take = async (name: string, match: (row: Row) => boolean) => {
        const table: Table<Row, unknown> = ctx.db.table(name);
        const rows = await table.filter(match).toArray();
        if (!rows.length) return;
        const own: Row[] = [];
        for (const row of rows) if (!(await onServer(name, row))) own.push(row);
        add(removed, name, rows);
        add(unsent, name, own);
      };
      const ids = new Set<unknown>([projectId, ...(await taskRows(ctx.db).where("projectId").equals(projectId).primaryKeys())]);
      // Files the server has go with the access; bytes only this device has stay (Backup covers them) and are listed.
      const owned = (await ctx.db.table("localFiles").filter((row) => ids.has(row.ownerId) || row.projectId === projectId).toArray()) as Row[];
      const kept: Row[] = [];
      for (const row of owned) if (!(await dropUploadedFile(ctx.db, row.id as string))) kept.push({ id: row.id, name: row.name, projectId });
      add(unsent, "keptFiles", kept);
      const folders = (await ctx.db.table("localFileFolders").filter((row) => row.projectId === projectId).toArray()) as Row[];
      add(removed, "localFileFolders", folders);
      add(unsent, "localFileFolders", folders.filter((row) => !synced("PROJECT_FILE_FOLDER", row.id)));
      for (const name of PROJECT_TABLES) {
        if (name.startsWith("local") || name === "tombstones" || name === "projects") continue;
        await take(name, (row) => row.projectId === projectId);
      }
      await take("projects", (row) => row.id === projectId);
      await forgetDeviceOnly(ctx, removed);
      for (const [name, rows] of Object.entries(removed)) {
        const table: Table<Row, unknown> = ctx.db.table(name);
        await table.bulkDelete(rows.map((row) => (row as Row)[table.schema.primKey.keyPath as string]));
      }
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

  return { adapters: [project, ...recordAdapters, ...workAdapters, ...workflowAdapters, ...allocationAdapters, ...extraAdapters, deviceOnlyAdapter], projects };
}
