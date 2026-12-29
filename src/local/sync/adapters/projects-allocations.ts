/*
 * PROJECT_TASK_ASSIGNMENT and PROJECT_ALLOCATION. This device has no assignments: its one person is always on every
 * task. The server files planned time under one, so a task with planned time gets the owner's own assignment (local id
 * `assign:<task id>`). The assignment is bookkeeping of the allocation, not a field of it: a task delete or a Project
 * restore ends it, and the planned time is then sent again under a new one, as a new server record.
 */
import { LOCAL_PERSON } from "../../repos/projects/core/rows";
import { allocationsTable, type AllocationRow } from "../../repos/projects/extras/rows";
import { taskRows, taskTombstones } from "../../repos/projects/tasks/rows";
import { isDoneStatus } from "../../repos/projects/tasks/kit";
import type { AdapterCtx, AnyAdapter, Command, EntityAdapter } from "../types";
import { gate, missing, ownerMember, record, serverDataOf, TABLES } from "./projects-shared";
import { retiredId } from "./projects-retired";
import { workflowOf } from "./projects-work";

const ASSIGNMENT = "PROJECT_TASK_ASSIGNMENT";
const ALLOCATION = "PROJECT_ALLOCATION";
const PREFIX = "assign:";
export const assignmentOf = (taskId: string) => `${PREFIX}${taskId}`;

type AssignmentFields = { taskId: string; kind: string; seat: string; ended: boolean };
type AssignmentData = { taskId: string; kind: string; recipientAccessId: string; recipientGeneration: number; endedAt: string | null };

const seatOf = async (ctx: AdapterCtx, projectId: string) => {
  const member = await ownerMember(ctx, projectId);
  return member ? `${member.accessId}:${member.generation}` : "";
};
const plannedFor = async (ctx: AdapterCtx, taskId: string) => (await allocationsTable(ctx.db).filter((row) => row.taskId === taskId).count()) > 0;
const closed = async (ctx: AdapterCtx, projectId: string, statusId: string) => isDoneStatus((await workflowOf(ctx.db, projectId))!, statusId);

/** The assignment planned time can go under: live, and of the owner's seat as it is now. */
async function usable(ctx: AdapterCtx, taskId: string, projectId: string): Promise<boolean> {
  const found = await record(ctx, ASSIGNMENT, assignmentOf(taskId));
  const base = found?.base as AssignmentFields | null | undefined;
  return !!found?.rev && !found.deleted && !!base && !base.ended && base.seat === (await seatOf(ctx, projectId));
}

const assignment: EntityAdapter<AssignmentFields> = {
  type: ASSIGNMENT,
  order: 82,
  space: "project",
  tables: TABLES,
  // Bookkeeping of the planned time: there is nothing for the person to decide.
  untouched: () => true,
  important: [],
  text: [],
  outbox: {
    projectAllocation: async (op, db) => {
      const row = await allocationsTable(db).get(op.entityId);
      return row ? [assignmentOf(row.taskId)] : [];
    },
    projectTask: (op) => [assignmentOf(op.entityId)],
  },
  listLocal: async (ctx) => [...new Set((await allocationsTable(ctx.db).toArray()).map((row) => assignmentOf(row.taskId)))],
  async read(ctx, localId) {
    const found = await record(ctx, ASSIGNMENT, localId);
    const taskId = localId.startsWith(PREFIX) ? localId.slice(PREFIX.length) : null;
    const task = taskId ? await taskRows(ctx.db).get(taskId) : undefined;
    if (!task || !(await plannedFor(ctx, task.id))) return missing<AssignmentFields>(ctx, ASSIGNMENT, localId, async () => false);
    const stop = await gate<AssignmentFields>(ctx, task.projectId);
    if (stop !== undefined) return stop;
    // A closed task takes no new planned time (see the allocation).
    if (!found?.rev && (await closed(ctx, task.projectId, task.statusId))) return null;
    const base = found?.base as AssignmentFields | null | undefined;
    const served = await record(ctx, "PROJECT_TASK", task.id);
    return {
      fields: { taskId: await ctx.serverId("PROJECT_TASK", task.id), kind: base?.kind ?? "PRIMARY", seat: await seatOf(ctx, task.projectId), ended: false },
      projectLocalId: task.projectId,
      requires: [{ type: "PROJECT_TASK", localId: task.id }, ...(served?.deleted ? [{ type: "BUSY", localId }] : [])],
    };
  },
  async localIdOf(ctx, _serverId, data) {
    const d = data as AssignmentData | null;
    if (!d || d.endedAt !== null) return null;
    const taskId = await ctx.localId("PROJECT_TASK", d.taskId);
    const task = await taskRows(ctx.db).get(taskId);
    const member = task ? await ownerMember(ctx, task.projectId) : null;
    return member?.accessId === d.recipientAccessId ? assignmentOf(taskId) : null;
  },
  toFields(_ctx, data) {
    const d = data as AssignmentData;
    return { taskId: d.taskId, kind: d.kind, seat: `${d.recipientAccessId}:${d.recipientGeneration}`, ended: d.endedAt !== null };
  },
  async command(ctx, { localId, desired, server, rev }): Promise<Command | null> {
    if (!desired || !localId.startsWith(PREFIX)) return null;
    const taskId = localId.slice(PREFIX.length);
    const task = await taskRows(ctx.db).get(taskId);
    if (!task || !(await plannedFor(ctx, taskId))) return null;
    const member = await ownerMember(ctx, task.projectId);
    if (!member) return null;
    if (server && !server.ended) {
      // An earlier seat of the owner (a restored Project): it goes first.
      return server.seat === `${member.accessId}:${member.generation}` ? null : { operation: "PROJECT_TASK_UNASSIGN", body: {} };
    }
    if (await closed(ctx, task.projectId, task.statusId)) return null;
    return {
      operation: "PROJECT_TASK_ASSIGN",
      baseRevision: 0,
      ...(rev ? { resourceId: await ctx.serverId("PROJECT_ASSIGNMENT_NEXT", `${taskId}:${rev}`) } : {}),
      body: { taskId: await ctx.serverId("PROJECT_TASK", taskId), kind: "PRIMARY", recipientAccessId: member.accessId, recipientGeneration: member.generation },
    };
  },
  async write() {},
  async remove() {},
};

type AllocationFields = { date: string; timezone: string; plannedMinutes: number };
type AllocationData = AllocationFields & { assignmentId: string; taskId: string; member: { accessId: string } };

const allocation: EntityAdapter<AllocationFields> = {
  type: ALLOCATION,
  order: 83,
  space: "project",
  tables: TABLES,
  important: ["plannedMinutes", "date"],
  text: [],
  outbox: {
    projectAllocation: (op) => [op.entityId],
    projectTask: async (op, db) => (await allocationsTable(db).filter((row) => row.taskId === op.entityId).primaryKeys()) as string[],
  },
  listLocal: async (ctx) => (await allocationsTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await allocationsTable(ctx.db).get(localId);
    const task = row ? await taskRows(ctx.db).get(row.taskId) : undefined;
    if (!row || !task) return missing<AllocationFields>(ctx, ALLOCATION, localId, async () => false);
    const stop = await gate<AllocationFields>(ctx, row.projectId);
    if (stop !== undefined) return stop;
    const found = await record(ctx, ALLOCATION, localId);
    const fields = {
      date: row.date,
      timezone: (found?.base as AllocationFields | null | undefined)?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      plannedMinutes: row.plannedMinutes,
    };
    // The server takes planned time only for an open task.
    if (!found?.rev && (await closed(ctx, task.projectId, task.statusId))) return { fields, projectLocalId: row.projectId, waiting: "not-synced:allocation" };
    return {
      fields,
      projectLocalId: row.projectId,
      requires: [{ type: ASSIGNMENT, localId: assignmentOf(row.taskId) }, ...((await usable(ctx, row.taskId, row.projectId)) ? [] : [{ type: "BUSY", localId }])],
    };
  },
  localIdOf: (ctx, serverId) => retiredId(ctx, ALLOCATION, serverId),
  toFields(_ctx, data) {
    const a = data as AllocationData;
    return { date: a.date, timezone: a.timezone, plannedMinutes: a.plannedMinutes };
  },
  async command(ctx, { localId, desired, server, serverData, rev, serverDeleted }): Promise<Command | null> {
    const row = desired ? await allocationsTable(ctx.db).get(localId) : undefined;
    if (!desired || !row) return null;
    const assignmentId = await ctx.serverId(ASSIGNMENT, assignmentOf(row.taskId));
    const filed = (serverData as AllocationData | null)?.assignmentId;
    const moved = !!server && (filed !== assignmentId || server.date !== desired.date || server.timezone !== desired.timezone);
    if (server && !moved && server.plannedMinutes === desired.plannedMinutes && (await usable(ctx, row.taskId, row.projectId))) return null;
    // The server never moves a record to another assignment or day: a new one takes its place. On another day under the
    // same assignment the old record is emptied first, or it would go on counting there.
    if (server && moved && filed === assignmentId && server.plannedMinutes) {
      return { operation: "PROJECT_ALLOCATION_SET", body: { assignmentId, ...server, plannedMinutes: 0 } };
    }
    const fresh = moved || serverDeleted;
    return {
      operation: "PROJECT_ALLOCATION_SET",
      ...(fresh ? { resourceId: await ctx.serverId("PROJECT_ALLOCATION_NEXT", `${localId}:${rev}`) } : {}),
      ...(fresh || !server ? { baseRevision: 0 } : {}),
      body: { assignmentId, ...desired },
    };
  },
  async write(ctx, { localId, fields, data }) {
    // An older record this device already replaced.
    if (localId.startsWith("retired:")) return;
    const a = data as AllocationData;
    const under = await serverDataOf<AssignmentData>(ctx, ASSIGNMENT, a.assignmentId);
    if (!under) return false;
    const taskId = await ctx.localId("PROJECT_TASK", a.taskId);
    const task = await taskRows(ctx.db).get(taskId);
    if (!task) return false;
    // Another member's time, or time left under an ended assignment, has no place here.
    const member = await ownerMember(ctx, task.projectId);
    if (under.endedAt !== null || (member && member.accessId !== a.member.accessId)) return;
    const table = allocationsTable(ctx.db);
    const stored = await table.get(localId);
    // One plan per task and day here: the newer record takes the place of the one it replaced.
    await table.filter((other) => other.id !== localId && other.taskId === taskId && other.date === fields.date).delete();
    const next: AllocationRow = { id: localId, projectId: task.projectId, taskId, personId: LOCAL_PERSON.id, date: fields.date, plannedMinutes: fields.plannedMinutes, rev: (stored?.rev ?? 0) + 1, updatedAt: ctx.now() };
    await table.put(next);
  },
  async remove(ctx, localId) {
    const row = await allocationsTable(ctx.db).get(localId);
    // A deleted task keeps its planned time for Undo.
    if (row && !(await taskTombstones(ctx.db).get(row.taskId))) await allocationsTable(ctx.db).delete(localId);
  },
};

export const allocationAdapters = [assignment, allocation] as AnyAdapter[];
