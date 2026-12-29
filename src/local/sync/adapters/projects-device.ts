/*
 * What of a Project exists only on this device. Nothing here is ever sent: each item is listed in `status().waiting`
 * ("not-synced:<what>") so partially carried data never reads as fully synced, and the same rules decide what a purge
 * after revoked access must set aside.
 */
import type { LocalDb } from "../../db";
import { projectsTable } from "../../repos/projects/core/rows";
import { documentVersionsTable } from "../../repos/projects/documents/rows";
import { taskRows, type ProjectTaskRow } from "../../repos/projects/tasks/rows";
import { tasksTable } from "../../repos/shared/task-rows";
import { joinKey } from "../ctx";
import { recordsTable } from "../tables";
import type { AdapterCtx, EntityAdapter } from "../types";
import { servedRevision, TABLES } from "./projects-shared";
import { workflowOf } from "./projects-work";

type Row = Record<string, unknown>;
const filled = (value: unknown) => (Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && value !== "" && value !== false);

/** Planning on a Project task (or its Personal copy) that the server has no place for. */
async function taskReasons(ctx: AdapterCtx, row: ProjectTaskRow): Promise<string[]> {
  const out: string[] = [];
  const workflow = await workflowOf(ctx.db, row.projectId);
  const category = workflow?.statuses.find((s) => s.id === row.statusId)?.category;
  if (category === "review" || category === "blocked") out.push("review-or-blocked-status");
  const own = (await tasksTable(ctx.db).get(row.id)) as unknown as Row | undefined;
  for (const key of ["notes", "links", "area", "order", "activity"]) if (filled(own?.[key])) out.push(key);
  return out;
}

/** table -> what of one row stays here. Tables not listed are carried completely (or are reported elsewhere). */
export const DEVICE_ONLY: Record<string, (ctx: AdapterCtx, row: never) => Promise<string[]>> = {
  projectTasks: taskReasons,
  projectDocuments: async (ctx, row: { id: string }) => {
    // Saves go out one by one; a number the server already used for other text never will.
    const served = (await recordsTable(ctx.db).where("type").equals("PROJECT_DOCUMENT_VERSION").filter((r) => r.localId.startsWith(`${row.id}:`)).toArray())
      .map((r) => (r.shadow?.data ?? r.baseData) as { title: string; body: string } | null);
    const reached = await servedRevision(ctx, row.id);
    const local = await documentVersionsTable(ctx.db).where("documentId").equals(row.id).toArray();
    return local.some((v) => v.version < reached && !served.some((s) => s?.title === v.title && s.body === v.body)) ? ["older-versions"] : [];
  },
  projectWorkflowDrafts: async () => ["workflow-draft"],
  // A row made from the server's event is named after it; the rest were written here.
  projectRiskHistory: async (_ctx, row: { id: string }) => (row.id.includes(":") ? [] : ["risk-history"]),
  projectActivity: async () => ["activity-log"],
};

const OUTBOX: Record<string, string> = {
  projectTask: "projectTasks",
  projectDocument: "projectDocuments",
  projectRiskHistory: "projectRiskHistory", projectActivity: "projectActivity",
};

const table = (db: LocalDb, name: string) => db.table<Row, string>(name);
const local = (name: string, id: string) => `${name}:${id}`;

export const deviceOnlyAdapter: EntityAdapter<Record<string, never>> = {
  type: "PROJECT_DEVICE_ONLY",
  deviceOnly: true,
  version: 3,
  order: 99,
  space: "project",
  tables: TABLES,
  important: [],
  text: [],
  outbox: {
    ...Object.fromEntries(Object.entries(OUTBOX).map(([entity, name]) => [entity, (op) => [local(name, op.entityId)]])),
    // A workflow draft is keyed by its Project.
    projectWorkflowDraft: (op) => [local("projectWorkflowDrafts", op.entityId)],
    // Personal-only planning is written to the Personal copy (same id as the Project task).
    task: async (op, db) => ((await taskRows(db).get(op.entityId)) ? [local("projectTasks", op.entityId)] : []),
  },
  async listLocal(ctx) {
    const ids: string[] = [];
    for (const [name, reasons] of Object.entries(DEVICE_ONLY)) {
      const key = table(ctx.db, name).schema.primKey.keyPath as string;
      for (const row of await table(ctx.db, name).toArray()) if ((await reasons(ctx, row as never)).length) ids.push(local(name, String(row[key])));
    }
    return ids;
  },
  async read(ctx, localId) {
    const split = localId.indexOf(":");
    const name = localId.slice(0, split);
    const row = await table(ctx.db, name)?.get(localId.slice(split + 1));
    if (!row) return null;
    if ((await projectsTable(ctx.db).get(String(row.projectId ?? row.id)))?.deletedAt !== undefined) return null;
    const reasons = await DEVICE_ONLY[name]!(ctx, row as never);
    return reasons.length ? { fields: {}, waiting: `not-synced:${reasons.join(",")}` } : null;
  },
  toFields: () => ({}),
  command: () => null,
  async write() {},
  async remove() {},
};

/** Drops the sync bookkeeping of purged rows' device-only entries. */
export async function forgetDeviceOnly(ctx: AdapterCtx, removed: Record<string, unknown[]>): Promise<void> {
  for (const [name, rows] of Object.entries(removed)) {
    const key = table(ctx.db, name).schema.primKey.keyPath as string;
    for (const row of rows as Row[]) await recordsTable(ctx.db).where("localKey").equals(joinKey("PROJECT_DEVICE_ONLY", local(name, String(row[key])))).delete();
  }
}
