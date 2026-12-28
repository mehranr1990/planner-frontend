/*
 * What of a Project exists only on this device. Nothing here is ever sent: each item is listed in `status().waiting`
 * ("not-synced:<what>") so partially carried data never reads as fully synced, and the same rules decide what a purge
 * after revoked access must set aside.
 */
import type { LocalDb } from "../../db";
import { projectsTable, type ProjectRow } from "../../repos/projects/core/rows";
import { documentVersionsTable } from "../../repos/projects/documents/rows";
import { milestonesTable, type RiskRow } from "../../repos/projects/extras/rows";
import { taskRows, type ProjectTaskRow } from "../../repos/projects/tasks/rows";
import { tasksTable } from "../../repos/shared/task-rows";
import { joinKey } from "../ctx";
import { recordsTable } from "../tables";
import type { AdapterCtx, EntityAdapter } from "../types";
import { record, TABLES } from "./projects-shared";
import { keptCancelled, taskFields, workflowOf } from "./projects-work";

type Row = Record<string, unknown>;
const filled = (value: unknown) => (Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && value !== "" && value !== false);

async function projectReasons(_ctx: AdapterCtx, row: ProjectRow): Promise<string[]> {
  return [
    ...(row.health ? ["health"] : []),
    ...(row.capacityHours != null ? ["capacity-hours"] : []),
  ];
}

/** Planning on a Project task (or its Personal copy) that the server has no place for. */
async function taskReasons(ctx: AdapterCtx, row: ProjectTaskRow): Promise<string[]> {
  const out: string[] = [];
  const workflow = await workflowOf(ctx.db, row.projectId);
  const category = workflow?.statuses.find((s) => s.id === row.statusId)?.category;
  if (category === "review" || category === "blocked") out.push("review-or-blocked-status");
  const found = await record(ctx, "PROJECT_TASK", row.id);
  if (keptCancelled(found?.base, workflow, row.statusId)) out.push("cancelled-status");
  const fields = await taskFields(ctx, row, await tasksTable(ctx.db).get(row.id));
  // The server takes a milestone only when the task is created.
  if (found?.base && (found.base.milestoneId ?? null) !== fields.milestoneId) out.push("milestone-change");
  if (!found?.base && row.milestoneId) {
    const milestone = await milestonesTable(ctx.db).get(row.milestoneId);
    if (milestone?.phaseId && milestone.phaseId !== row.phaseId) out.push("milestone-of-another-phase");
  }
  const personal = await tasksTable(ctx.db).get(row.id);
  if (!personal) return out;
  if (personal.time && fields.time !== personal.time) out.push("time");
  if (!personal.date && row.due) out.push("cleared-date");
  if (personal.durationMinutes !== null && personal.durationMinutes !== fields.estimatedMinutes) out.push("duration");
  const own = personal as unknown as Row;
  for (const key of ["energy", "context", "notes", "checklist", "labels", "links", "category", "goalId"]) if (filled(own[key])) out.push(key);
  return out;
}

async function riskReasons(ctx: AdapterCtx, row: RiskRow): Promise<string[]> {
  const items = row.checklist ?? [];
  return [
    ...(row.trigger ? ["trigger"] : []),
    ...(row.reviewBy ? ["review-date"] : []),
    ...(row.milestoneId ? ["milestone-link"] : []),
    ...(row.taskIds?.length ? ["task-links"] : []),
    ...(items.some((item) => item.person || item.doneOn || item.due || item.taskId) ? ["checklist-details"] : []),
    ...(row.status === "watching" ? ["watching-status"] : []),
  ];
}

/** table -> what of one row stays here. Tables not listed are carried completely (or are reported elsewhere). */
export const DEVICE_ONLY: Record<string, (ctx: AdapterCtx, row: never) => Promise<string[]>> = {
  projects: projectReasons,
  projectTasks: taskReasons,
  projectRisks: riskReasons,
  projectTaskDetails: async (_ctx, row: { subtasks?: unknown[]; showInCalendar?: boolean }) => [
    ...(row.subtasks?.length ? ["subtasks"] : []),
    ...(row.showInCalendar === false ? ["hidden-from-calendar"] : []),
  ],
  projectTaskDeps: async (ctx, row: { id: string; predecessorId: string; successorId: string; type: string }) => {
    const found = await record(ctx, "PROJECT_DEPENDENCY", row.id);
    if (found?.base) return found.base.kind !== row.type ? ["dependency-type"] : [];
    const tasks = await taskRows(ctx.db).bulkGet([row.predecessorId, row.successorId]);
    return tasks.every(Boolean) ? [] : ["milestone-dependency"];
  },
  projectFields: async (_ctx, row: { field: { type: string; required: boolean; appliesTo: string[] } }) => [
    ...(row.field.type === "url" ? ["url-format"] : []),
    ...(row.field.required ? ["required-flag"] : []),
    ...(row.field.appliesTo.join() !== "tasks" ? ["applies-to"] : []),
  ],
  projectDocuments: async (ctx, row: { id: string }) => {
    // Saves made between two sync runs reach the server as one version: the others exist only here.
    const served = (await recordsTable(ctx.db).where("type").equals("PROJECT_DOCUMENT_VERSION").filter((r) => r.localId.startsWith(`${row.id}:`)).toArray())
      .map((r) => (r.shadow?.data ?? r.baseData) as { title: string; body: string } | null);
    const local = await documentVersionsTable(ctx.db).where("documentId").equals(row.id).toArray();
    // The newest one is what gets sent; an older one the server does not have never will be.
    const newest = Math.max(...local.map((v) => v.version));
    return local.some((v) => v.version !== newest && !served.some((s) => s?.title === v.title && s.body === v.body)) ? ["older-versions"] : [];
  },
  projectWorkflows: async (_ctx, row: { rev: number }) => (row.rev > 1 ? ["workflow-changes"] : []),
  projectWorkflowDrafts: async () => ["workflow-draft"],
  projectAllocations: async () => ["allocation"],
  projectRiskHistory: async () => ["risk-history"],
  projectActivity: async () => ["activity-log"],
};

const OUTBOX: Record<string, string> = {
  project: "projects", projectTask: "projectTasks", projectTaskDetail: "projectTaskDetails", projectTaskDependency: "projectTaskDeps",
  projectRisk: "projectRisks", projectField: "projectFields", projectDocument: "projectDocuments", projectAllocation: "projectAllocations",
  projectRiskHistory: "projectRiskHistory", projectActivity: "projectActivity",
};

const table = (db: LocalDb, name: string) => db.table<Row, string>(name);
const local = (name: string, id: string) => `${name}:${id}`;

export const deviceOnlyAdapter: EntityAdapter<Record<string, never>> = {
  type: "PROJECT_DEVICE_ONLY",
    deviceOnly: true,
  order: 99,
  space: "project",
  tables: TABLES,
  important: [],
  text: [],
  outbox: {
    ...Object.fromEntries(Object.entries(OUTBOX).map(([entity, name]) => [entity, (op) => [local(name, op.entityId)]])),
    // A workflow and its draft are keyed by their Project.
    projectWorkflow: (op) => [local("projectWorkflows", op.entityId)],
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
