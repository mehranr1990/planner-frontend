/* Shared helpers of the individual-Project adapters. */
import { joinKey, UUID } from "../ctx";
import { idsTable, opsTable, recordsTable, scopeKey, stateTable } from "../tables";
import type { AdapterCtx, Fields, LocalRecord, Ref, ScopeRow } from "../types";
import { projectsTable } from "../../repos/projects/core/rows";
import { taskTombstones } from "../../repos/projects/tasks/rows";

/** Every local table that holds rows of a Project. */
export const PROJECT_TABLES = [
  "projects", "projectWorkflows", "projectWorkflowDrafts", "projectFields", "projectHolds", "projectTasks", "projectTaskTombstones",
  "projectTaskDetails", "projectTaskComments", "projectTaskDeps", "projectImportBatches", "projectTaskChecklists", "projectTaskWorkLogs",
  "projectTaskFieldValues", "projectPhases", "projectMilestones", "projectRisks", "projectRiskHistory", "projectRiskComments",
  "projectGoals", "projectActivity", "projectCapacity", "projectAllocations", "projectMemberAssignments", "projectDocuments",
  "projectDocumentVersions", "localFiles", "localFileBlobs", "localFileFolders", "localTaskFileLinks", "localVoiceCaptures",
  "tasks", "tombstones",
] as const;

/** What a record adapter may read inside one transaction. */
export const TABLES: readonly string[] = [
  ...PROJECT_TABLES.filter((name) => !name.startsWith("local")),
  "syncRecords",
  "syncIds",
  "syncOps",
  "syncState",
];

export const WAIT_DELETE = "project-delete-needs-password";

export const record = (ctx: AdapterCtx, type: string, localId: string) =>
  recordsTable(ctx.db).where("localKey").equals(joinKey(type, localId)).first();

/** The newest server state seen for a record (applied or still waiting). */
export async function serverDataOf<T = Record<string, unknown>>(ctx: AdapterCtx, type: string, serverId: string): Promise<T | null> {
  const found = await recordsTable(ctx.db).get(joinKey(type, serverId));
  return ((found?.shadow ? found.shadow.data : found?.baseData) as T | undefined) ?? null;
}

/** The local id of the section made for a phase. Not a UUID: the server needs an id of its own for it. */
export const sectionOf = (phaseId: string) => `section:${phaseId}`;
const PREFIX = sectionOf("");
export const phaseOfSection = (localId: string) => (localId.startsWith(PREFIX) ? localId.slice(PREFIX.length) : null);

/** A read that stops here because of the record's Project; undefined = the Project is fine. */
export async function gate<F extends Fields>(ctx: AdapterCtx, projectId: string): Promise<LocalRecord<F> | null | undefined> {
  const project = await projectsTable(ctx.db).get(projectId);
  if (project?.serverDeleted) return null;
  if (project?.deletedAt !== undefined) return { fields: null, projectLocalId: projectId, waiting: WAIT_DELETE };
  return undefined;
}

/**
 * There is no local row. A synced record is only deleted on the server when the person deleted it here (a tombstone)
 * and its parent is still here. Anything else (never written here yet, no local home, or gone with its parent, which
 * the server keeps or drops with that parent) reads as the server has it.
 */
export async function missing<F extends Fields>(ctx: AdapterCtx, type: string, localId: string, parentExists: (base: F) => Promise<boolean>): Promise<LocalRecord<F> | null> {
  const found = await record(ctx, type, localId);
  if (!found?.base) return null;
  const scope = found.scope ? ((await stateTable(ctx.db).get(scopeKey(found.scope))) as ScopeRow | undefined) : undefined;
  const projectId = scope?.projectId ? await ctx.localId("PROJECT", scope.projectId) : undefined;
  if (projectId) {
    const stop = await gate<F>(ctx, projectId);
    if (stop !== undefined) return stop;
    // The Project itself is gone from this device (purged after its recovery window): nothing of it is a deletion.
    if (!(await projectsTable(ctx.db).get(projectId))) return { fields: null, projectLocalId: projectId, waiting: WAIT_DELETE };
  }
  if ((await ctx.db.table("tombstones").get(localId)) && (await parentExists(found.base as F))) return null;
  return { fields: found.base as F, ...(projectId ? { projectLocalId: projectId } : {}) };
}

/**
 * The stored author of a pulled row: this device's person only for the creator's own writable copy, else the server
 * actor (the register and page history show no name for it rather than "Me").
 */
export async function authorOf(ctx: AdapterCtx, projectLocalId: string, actorId: string | undefined, self: string): Promise<string> {
  const found = await record(ctx, "PROJECT", projectLocalId);
  const creator = (found?.baseData as { createdByActorId?: string } | null | undefined)?.createdByActorId;
  const scope = found?.scope ? ((await stateTable(ctx.db).get(scopeKey(found.scope))) as ScopeRow | undefined) : undefined;
  return !actorId || (actorId === creator && scope?.mode !== "READ_ONLY") ? self : actorId;
}

/** Task-versioned records take one request at a time: a second one in the same batch would always be stale. */
export async function busy(ctx: AdapterCtx, taskLocalId: string, own: string): Promise<Ref[]> {
  if (!UUID.test(taskLocalId) && !(await idsTable(ctx.db).get(joinKey("PROJECT_TASK", taskLocalId)))) return [];
  const taskId = await ctx.serverId("PROJECT_TASK", taskLocalId);
  for (const type of ["PROJECT_TASK", "PROJECT_CHECKLIST", "PROJECT_FIELD_VALUE"]) {
    if (type === own) continue;
    const ops = await opsTable(ctx.db).where("recordKey").equals(joinKey(type, taskId)).toArray();
    // A ref that never has a revision: the engine keeps the record planned and builds it next round.
    if (ops.some((op) => op.state === "pending")) return [{ type: "BUSY", localId: taskLocalId }];
  }
  return [];
}

/** The revision task-versioned commands are based on. */
export async function taskRevision(ctx: AdapterCtx, taskLocalId: string): Promise<number> {
  const found = await record(ctx, "PROJECT_TASK", taskLocalId);
  return Math.max(found?.rev ?? 0, found?.shadow?.rev ?? 0);
}

/** How many saves of a page the server has had (its revision); 0 = not there yet. */
export async function servedRevision(ctx: AdapterCtx, documentLocalId: string): Promise<number> {
  const found = await record(ctx, "PROJECT_DOCUMENT", documentLocalId);
  return found && !found.deleted ? Math.max(found.rev, found.shadow?.rev ?? 0) : 0;
}

/** A deleted task keeps what hangs under it here, for Undo: the server reports it all again on a restore. */
export async function keptForUndo(ctx: AdapterCtx, taskId: string): Promise<boolean> {
  const kept = await taskTombstones(ctx.db).get(taskId);
  // Only where the person deleted it: a device that just followed the server mirrors it and gets it all again.
  return kept?.reason === "task" && !(kept.row as { fromSync?: boolean }).fromSync;
}

/** The primary owner's seat (capacity, assignment and risk-owner commands name it). */
export async function ownerMember(ctx: AdapterCtx, projectLocalId: string): Promise<{ accessId: string; generation: number } | null> {
  const found = await record(ctx, "PROJECT", projectLocalId);
  const data = (found?.shadow ? found.shadow.data : found?.baseData) as { ownerMember?: { accessId: string; generation: number } | null } | null | undefined;
  return data?.ownerMember ?? null;
}

type Item = { id: string; title: string; completed: boolean };

/** The next single change that turns `server` into `desired`. */
export function checklistChange(desired: readonly Item[], server: readonly Item[]) {
  const wanted = new Map(desired.map((item) => [item.id, item]));
  const known = new Map(server.map((item) => [item.id, item]));
  const gone = server.find((item) => !wanted.has(item.id));
  if (gone) return { kind: "DELETE" as const, id: gone.id };
  for (const item of desired) {
    const other = known.get(item.id);
    if (!other) return { kind: "ADD" as const, id: item.id, title: item.title };
    if (other.title !== item.title || other.completed !== item.completed) return { kind: "UPDATE" as const, id: item.id, title: item.title, completed: item.completed };
  }
  return desired.some((item, i) => server[i]?.id !== item.id) ? { kind: "REORDER" as const, ids: desired.map((item) => item.id) } : null;
}
