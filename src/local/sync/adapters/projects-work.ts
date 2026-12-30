/*
 * PROJECT_TASK and what hangs off a task: PROJECT_CHECKLIST, PROJECT_WORK_LOG, PROJECT_FIELD, PROJECT_FIELD_VALUE.
 * A Project task and its Personal copy (the `tasks` row with the same id) are one server record: description, planned
 * day and time are read from the copy.
 */
import type { Table } from "dexie";
import { localInstant, localParts } from "@/data/api/api-tasks-repository";
import type { CustomField } from "@/data/project-domain";
import type { LocalDb } from "../../db";
import { fieldsTable, LOCAL_PERSON, projectsTable, workflowsTable, type ProjectFieldRow } from "../../repos/projects/core/rows";
import { phasesTable } from "../../repos/projects/extras/rows";
import { buildProjection, projectedChange } from "../../repos/projects/tasks/projection";
import { isDoneStatus, initialStatusId } from "../../repos/projects/tasks/kit";
import {
  checklistRows, depRows, detailRows, fieldValueRows, selfAssignees, taskRows, taskTombstones, workLogRows,
  type ProjectTaskRow, type ProjectTaskWorkLogRow,
} from "../../repos/projects/tasks/rows";
import { tasksTable, type TaskRow } from "../../repos/shared/task-rows";
import { joinKey } from "../ctx";
import { same } from "../merge";
import { idsTable, recordsTable } from "../tables";
import type { AdapterCtx, AnyAdapter, Command, EntityAdapter, LocalRecord } from "../types";
import { readSubtask, removeSubtask, subtaskIds, writeSubtask } from "./projects-subtasks";
import { UNPLACED } from "./projects-unplaced";
import { refillRecords } from "./client-record";
import { clientValue } from "./client-record-b";
import { taskRecordKinds } from "./record-tasks";
import { busy, checklistChange, keptForUndo, gate, missing, record, sectionOf, serverDataOf, TABLES, taskRevision, WAIT_DELETE } from "./projects-shared";

export type TaskFields = {
  title: string;
  description: string | null;
  priority: string;
  status: "OPEN" | "IN_PROGRESS" | "DONE" | "CANCELED";
  estimatedMinutes: number | null;
  /** Server phase id (the server files the task under it through a section). */
  phaseId: string | null;
  milestoneId: string | null;
  position: number;
  /** Days. `date` is the Personal planned day; `time` only when the server can hold it (no separate start day). */
  due: string | null;
  start: string | null;
  date: string | null;
  time: string | null;
  /** Server id of the task this one is a subtask of. */
  parentId: string | null;
};

export const workflowOf = async (db: LocalDb, projectId: string) => (await workflowsTable(db).get(projectId))?.workflow;

const DUE_TIME = "23:59";
const START_TIME = "00:00";

/** The Personal planned day as the server can say it (a cleared day on a task with a due day can not be said). */
const plannedDay = (personal: TaskRow | undefined, row: ProjectTaskRow) => personal?.date ?? row.due ?? null;
const sendableTime = (personal: TaskRow | undefined, row: ProjectTaskRow) => {
  const time = personal?.date ? (personal.time ?? null) : null;
  return time && time !== START_TIME && time !== DUE_TIME && row.start === null && (!row.due || personal!.date! <= row.due) ? time : null;
};

/** A column with this prefix shows something the server's board has no column for: it is never sent. */
export const KEPT = "kept:";
const CANCELLED_HERE = `${KEPT}canceled`;

/**
 * A task cancelled elsewhere on a board without a cancelled column gets the column. The row's revision stays: the
 * column only shows what the server already holds, it is no change of the workflow to send.
 */
async function withCancelledColumn(ctx: AdapterCtx, projectId: string) {
  const row = await workflowsTable(ctx.db).get(projectId);
  if (!row || row.workflow.statuses.some((s) => s.category === "canceled")) return row?.workflow;
  const workflow = {
    ...row.workflow,
    statuses: [...row.workflow.statuses, { id: CANCELLED_HERE, name: "Canceled", key: "canceled" as const, category: "canceled" as const }],
    transitions: { ...row.workflow.transitions, [CANCELLED_HERE]: [initialStatusId(row.workflow)] },
  };
  await workflowsTable(ctx.db).put({ ...row, workflow, updatedAt: ctx.now() });
  return workflow;
}

export async function taskFields(ctx: AdapterCtx, row: ProjectTaskRow, personal: TaskRow | undefined): Promise<TaskFields> {
  const workflow = await workflowOf(ctx.db, row.projectId);
  const category = workflow?.statuses.find((s) => s.id === row.statusId)?.category;
  const found = await record(ctx, "PROJECT_TASK", row.id);
  const phase = row.phaseId ? await phasesTable(ctx.db).get(row.phaseId) : undefined;
  return {
    title: row.title.trim(),
    description: personal ? personal.description?.trim() || null : ((found?.base?.description as string | null | undefined) ?? null),
    priority: row.priority ? row.priority.toUpperCase() : "NONE",
    status: category === "done" ? "DONE" : category === "canceled" ? "CANCELED" : category === "todo" || !category ? "OPEN" : "IN_PROGRESS",
    estimatedMinutes: row.estimateHours === null ? null : Math.round(row.estimateHours * 60),
    phaseId: phase ? await ctx.serverId("PHASE", phase.id) : null,
    milestoneId: row.milestoneId ? await ctx.serverId("MILESTONE", row.milestoneId) : null,
    position: Math.max(0, Math.round(row.order)),
    due: row.due,
    start: row.start,
    date: plannedDay(personal, row),
    time: sendableTime(personal, row),
    // A task with its own row here has no parent here.
    parentId: null,
  };
}

type TaskData = {
  title: string;
  description?: string | null;
  priority: string;
  status: TaskFields["status"];
  estimatedMinutes?: number | null;
  projectId: string;
  sectionId?: string | null;
  milestoneId?: string | null;
  position?: number;
  plannedStartAt?: string | null;
  dueAt?: string | null;
  scheduledDate?: string | null;
  parentTaskId?: string | null;
  createdAt?: string;
  completedAt?: string | null;
};

const sectionPhase = async (ctx: AdapterCtx, sectionId: string | null | undefined) =>
  sectionId ? ((await serverDataOf<{ phaseId: string | null }>(ctx, "SECTION", sectionId))?.phaseId ?? null) : null;

const isProjectTask = async (db: LocalDb, id: string) => !!(await taskRows(db).get(id)) || !!(await taskTombstones(db).get(id));

type Days = Pick<TaskFields, "due" | "start" | "date" | "time">;
const sameDays = (a: Days, b: Days) => a.due === b.due && a.start === b.start && a.date === b.date && a.time === b.time;

type Instants = { dueAt: string | null; plannedStartAt: string | null };

/** The instants a schedule command sends: an unchanged day keeps the server's exact one. */
function instants(desired: Days, server: Days, data: Pick<TaskData, "dueAt" | "plannedStartAt">, startTime: string) {
  const { due, start, date, time } = desired;
  return {
    dueAt: due === server.due ? (data.dueAt ?? null) : due ? localInstant(due, DUE_TIME) : null,
    plannedStartAt:
      start === server.start && time === server.time && (!time || date === server.date) && startTime === START_TIME
        ? (data.plannedStartAt ?? null)
        : time && date
          ? localInstant(date, time)
          : start
            ? localInstant(start, startTime)
            : null,
  };
}

/**
 * Here a task may start on the day the one before it finishes; the server compares instants, so such a start is put at
 * the end of that day (read back as the same start day).
 */
async function startTimeFor(ctx: AdapterCtx, taskLocalId: string, start: string | null): Promise<string> {
  if (!start) return START_TIME;
  for (const link of await depRows(ctx.db).where("successorId").equals(taskLocalId).toArray()) {
    if (link.type !== "FS") continue;
    const before = await taskRows(ctx.db).get(link.predecessorId);
    if (before?.due && Date.parse(start) - Date.parse(before.due) === link.lagDays * 86_400_000) return DUE_TIME;
  }
  return START_TIME;
}

/**
 * The server checks each new schedule against the other end's current one. When both ends of a link moved, the end that
 * fits the other's old dates goes first and this one waits for it. When neither fits, both are sent and the refusal shows.
 */
async function waitsForLink(ctx: AdapterCtx, localId: string, fields: TaskFields): Promise<{ type: string; localId: string }[]> {
  const own = await record(ctx, "PROJECT_TASK", localId);
  const base = own?.base as TaskFields | null | undefined;
  if (!own || !base || sameDays(fields, base)) return [];
  const old = (own.baseData ?? {}) as TaskData;
  const mine = instants(fields, base, old, await startTimeFor(ctx, localId, fields.start));
  const links = await recordsTable(ctx.db).where("type").equals("PROJECT_DEPENDENCY").filter((r) => !r.deleted && (r.base?.predecessorId === own.id || r.base?.successorId === own.id)).toArray();
  for (const link of links) {
    const before = link.base!.predecessorId === own.id;
    const otherId = await ctx.localId("PROJECT_TASK", String(before ? link.base!.successorId : link.base!.predecessorId));
    const other = await record(ctx, "PROJECT_TASK", otherId);
    const row = await taskRows(ctx.db).get(otherId);
    if (!other?.base || !row) continue;
    const next = await taskFields(ctx, row, await tasksTable(ctx.db).get(otherId));
    if (sameDays(next, other.base as TaskFields)) continue;
    const theirOld = (other.baseData ?? {}) as TaskData;
    const theirs = instants(next, other.base as TaskFields, theirOld, await startTimeFor(ctx, otherId, next.start));
    const fits = (a: Instants, b: Instants) => {
      const [p, s] = before ? [a, b] : [b, a];
      const kind = String(link.base!.kind);
      const left = kind[0] === "F" ? (p.dueAt ?? p.plannedStartAt) : (p.plannedStartAt ?? p.dueAt);
      const right = kind[1] === "F" ? (s.dueAt ?? s.plannedStartAt) : (s.plannedStartAt ?? s.dueAt);
      return !left || !right || Date.parse(right) >= Date.parse(left) + Number(link.base!.lagDays) * 86_400_000;
    };
    const current = (data: TaskData): Instants => ({ dueAt: data.dueAt ?? null, plannedStartAt: data.plannedStartAt ?? null });
    if (!fits(mine, current(theirOld)) && fits(current(old), theirs)) return [{ type: "BUSY", localId }];
  }
  return [];
}

async function childrenOf(db: LocalDb, parentLocalId: string, deleted = false) {
  const parent = (await idsTable(db).get(joinKey("PROJECT_TASK", parentLocalId)))?.server.slice("PROJECT_TASK|".length) ?? parentLocalId;
  return recordsTable(db).where("type").equals("PROJECT_TASK").filter((r) => (deleted || !r.deleted) && (r.base?.parentId === parent || (deleted && (r.baseData as { parentTaskId?: string } | null)?.parentTaskId === parent))).toArray();
}

const projectTask: EntityAdapter<TaskFields> = {
  type: "PROJECT_TASK",
  version: 4,
  order: 70,
  space: "project",
  tables: TABLES,
  important: ["title", "status", "priority", "due", "start", "date", "time"],
  text: ["description"],
  outbox: {
    // A removed parent takes its subtasks along, and an Undo brings them back, so they are looked at too.
    projectTask: async (op, db) => [
      op.entityId,
      ...new Set([...(await childrenOf(db, op.entityId, true)).map((child) => child.localId), ...((await detailRows(db).get(op.entityId))?.subtasks ?? []).map((item) => item.id)]),
    ],
    // A change of the detail row may add, edit or take away any of its subtasks.
    projectTaskDetail: async (op, db) => {
      const parent = (await idsTable(db).get(joinKey("PROJECT_TASK", op.entityId)))?.server.slice("PROJECT_TASK|".length) ?? op.entityId;
      const known = await recordsTable(db).where("type").equals("PROJECT_TASK").filter((r) => r.base?.parentId === parent).toArray();
      return [...new Set([...((await detailRows(db).get(op.entityId))?.subtasks ?? []).map((item) => item.id), ...known.map((r) => r.localId)])];
    },
    // Edits made through the Personal copy belong to the Project task.
    task: async (op, db) => ((await isProjectTask(db, op.entityId)) ? [op.entityId] : []),
  },
  listLocal: async (ctx) => [...((await taskRows(ctx.db).toCollection().primaryKeys()) as string[]), ...(await subtaskIds(ctx))],
  async read(ctx, localId) {
    const row = await taskRows(ctx.db).get(localId);
    if (!row) {
      const sub = await readSubtask(ctx, localId);
      if (sub !== undefined) return sub;
      const gone = await taskTombstones(ctx.db).get(localId);
      // Gone on the server too and agreed: the copy kept for Undo is no deletion waiting to be sent.
      const agreed = gone ? await record(ctx, "PROJECT_TASK", localId) : undefined;
      if (agreed?.deleted && !agreed.base) return null;
      // Synced but never written here is not a deletion.
      if (!gone) {
        const base = (await record(ctx, "PROJECT_TASK", localId))?.base as TaskFields | null | undefined;
        return base ? { fields: base } : null;
      }
      // Tasks that went with their Project are not task deletions: the server keeps them until the Project goes.
      const project = await projectsTable(ctx.db).get(gone.projectId);
      if (project?.serverDeleted) return null;
      // The Project came back from the server: its tasks are written again.
      if (gone.reason === "project" && project && project.deletedAt === undefined) return null;
      const withProject = gone.reason === "project" || project?.deletedAt !== undefined;
      return { fields: null, projectLocalId: gone.projectId, ...(withProject ? { waiting: WAIT_DELETE } : {}) };
    }
    const stop = await gate<TaskFields>(ctx, row.projectId);
    if (stop !== undefined) return stop;
    const personal = await tasksTable(ctx.db).get(localId);
    const phase = row.phaseId ? await phasesTable(ctx.db).get(row.phaseId) : undefined;
    const fields = await taskFields(ctx, row, personal);
    return {
      fields,
      projectLocalId: row.projectId,
      requires: [
        { type: "PROJECT", localId: row.projectId },
        ...(phase ? [{ type: "SECTION", localId: sectionOf(phase.id) }] : []),
        ...(row.milestoneId ? [{ type: "MILESTONE", localId: row.milestoneId }] : []),
        ...(await busy(ctx, localId, "PROJECT_TASK")),
        ...(await waitsForLink(ctx, localId, fields)),
      ],
    };
  },
  async toFields(ctx, data) {
    const t = data as TaskData;
    const planned = t.plannedStartAt ? localParts(t.plannedStartAt) : null;
    const due = t.dueAt ? localParts(t.dueAt).day : null;
    const time = planned && planned.day === t.scheduledDate && planned.time !== START_TIME && planned.time !== DUE_TIME ? planned.time : null;
    return {
      title: t.title,
      description: t.description?.trim() || null,
      priority: t.priority,
      status: t.status,
      estimatedMinutes: t.estimatedMinutes ?? null,
      phaseId: await sectionPhase(ctx, t.sectionId),
      milestoneId: t.milestoneId ?? null,
      position: t.position ?? 0,
      due,
      start: time ? null : (planned?.day ?? null),
      date: t.scheduledDate ?? due,
      time,
      parentId: t.parentTaskId ?? null,
    };
  },
  async command(ctx, { localId, desired, server, serverData, serverDeleted }): Promise<Command | null> {
    if (!desired) {
      if (!server) return null;
      // The server keeps a parent while it has live subtasks: they are deleted first.
      if ((await childrenOf(ctx.db, localId)).length) return null;
      // A deleted task keeps its place on the server and would block deleting its phase: it leaves the section first.
      return server.phaseId ? { operation: "PROJECT_TASK_PATCH", body: { sectionId: null } } : { operation: "PROJECT_TASK_DELETE", body: {} };
    }
    const row = await taskRows(ctx.db).get(localId);
    const sectionId = async () => (desired.phaseId && row?.phaseId ? ctx.serverId("SECTION", sectionOf(row.phaseId)) : null);
    if (!server) {
      // Deleted on the server and back here: an Undo. What differs follows in later rounds.
      if (serverDeleted) return { operation: "PROJECT_TASK_RESTORE", body: {} };
      const { title, description, priority } = desired;
      const section = await sectionId();
      return {
        operation: "PROJECT_TASK_CREATE",
        baseRevision: 0,
        body: { ...(desired.parentId ? { parentTaskId: desired.parentId } : {}), title, priority, ...(description ? { description } : {}), ...(section ? { sectionId: section } : {}), ...(desired.milestoneId ? { milestoneId: desired.milestoneId } : {}) },
      };
    }
    const patch: Record<string, unknown> = {};
    for (const key of ["title", "description", "priority", "status", "position", "milestoneId"] as const) if (desired[key] !== server[key]) patch[key] = desired[key];
    if (desired.phaseId !== server.phaseId) patch.sectionId = await sectionId();
    if (Object.keys(patch).length) return { operation: "PROJECT_TASK_PATCH", body: patch };
    if (desired.estimatedMinutes !== server.estimatedMinutes) return { operation: "PROJECT_TASK_ESTIMATE", body: { estimatedMinutes: desired.estimatedMinutes } };
    if (sameDays(desired, server)) return null;
    const { due, date, time } = desired;
    // The server replaces all three together.
    return { operation: "PROJECT_TASK_SCHEDULE", body: { ...instants(desired, server, serverData as TaskData, await startTimeFor(ctx, localId, desired.start)), scheduledDate: date === due && !time ? null : date } };
  },
  async write(ctx, { localId, fields, data }) {
    const live = await taskRows(ctx.db).get(localId);
    const server = data as TaskData;
    // A task deleted here and back from the server starts from what was kept for Undo.
    const gone = live ? undefined : await taskTombstones(ctx.db).get(localId);
    const stored = live ?? (gone && !(gone.row as { purged?: boolean }).purged ? gone.row : undefined);
    const kept = (await tasksTable(ctx.db).get(localId)) ?? (stored && gone?.personal ? ({ ...gone.personal, rev: gone.personalRev, updatedAt: ctx.now(), done: 0 } as TaskRow) : undefined);
    if (fields.parentId && !stored) {
      const parent = await taskRows(ctx.db).get(await ctx.localId("PROJECT_TASK", fields.parentId));
      if (!parent) return false;
      return void (await writeSubtask(ctx, localId, fields, parent.projectId, parent.id));
    }
    const projectId = stored?.projectId ?? (await ctx.localId("PROJECT", server.projectId));
    const workflow = fields.status === "CANCELED" ? await withCancelledColumn(ctx, projectId) : await workflowOf(ctx.db, projectId);
    const project = await projectsTable(ctx.db).get(projectId);
    if (!workflow || !project) return false;
    // Its section is in the same feed but may come later.
    if (server.sectionId && !(await recordsTable(ctx.db).get(joinKey("SECTION", server.sectionId)))) return false;
    const now = ctx.now();
    const at = new Date(now).toISOString();
    const categories = { DONE: ["done"], CANCELED: ["canceled"], OPEN: ["todo"], IN_PROGRESS: ["active", "review", "blocked"] }[fields.status];
    const current = stored ? workflow.statuses.find((s) => s.id === stored.statusId)?.category : undefined;
    // The column the owner's other device named (PROJECT_TASK_COLUMN) may have arrived before this status did.
    const named = (await clientValue(ctx, "PROJECT_TASK_COLUMN", localId))?.statusId;
    const namedId = typeof named === "string" ? (await ctx.localId("PROJECT_STATUS", named)).replace(`${projectId}/`, "") : undefined;
    const column = workflow.statuses.find((s) => s.id === namedId && categories.includes(s.category));
    const statusId =
      current && categories.includes(current)
        ? stored!.statusId
        : (column?.id ?? categories.map((c) => workflow.statuses.find((s) => s.category === c)).find(Boolean)?.id ?? initialStatusId(workflow));
    const phaseId = fields.phaseId ? await ctx.localId("PHASE", fields.phaseId) : null;
    const before = stored ? await taskFields(ctx, stored, kept) : null;
    const { fromSync: _mark, ...base } = (stored ?? {}) as ProjectTaskRow & { fromSync?: boolean };
    const row: ProjectTaskRow = {
      ...(stored ? (base as ProjectTaskRow) : {
        id: localId, projectId, phaseId: null, milestoneId: null, assignees: selfAssignees(), due: null, start: null,
        order: fields.position, createdAt: server.createdAt ?? at,
      }),
      title: fields.title,
      priority: fields.priority === "NONE" ? null : (fields.priority.toLowerCase() as ProjectTaskRow["priority"]),
      statusId,
      estimateHours: fields.estimatedMinutes === null ? null : fields.estimatedMinutes / 60,
      phaseId: !before || before.phaseId !== fields.phaseId ? phaseId : stored!.phaseId,
      milestoneId: !before || before.milestoneId !== fields.milestoneId ? (fields.milestoneId ? await ctx.localId("MILESTONE", fields.milestoneId) : null) : stored!.milestoneId,
      order: !before || before.position !== fields.position ? fields.position : stored!.order,
      due: fields.due,
      start: fields.start,
      modifiedAt: at,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: now,
    } as ProjectTaskRow;
    if (isDoneStatus(workflow, statusId)) row.completedAt ??= server.completedAt ?? at;
    else delete row.completedAt;
    await taskRows(ctx.db).put(row);
    await taskTombstones(ctx.db).delete(localId);
    // The Personal copy (same id) follows, written directly: applying a pull never emits outbox rows.
    const personal = kept;
    const next: TaskRow = personal
      ? ({ ...personal, ...projectedChange(personal, stored ?? row, row, project.name, workflow) } as TaskRow)
      : ({ ...buildProjection(row, project.name, workflow), rev: 0, updatedAt: now, done: 0 } as TaskRow);
    if (fields.description) next.description = fields.description;
    else delete next.description;
    // A part that did not change on the server keeps what this device has (e.g. a planned day the person cleared).
    if (!before || before.date !== fields.date) next.date = fields.date;
    if (!before || before.time !== fields.time) next.time = fields.time;
    next.done = next.status === "done" ? 1 : 0;
    if (!live || !personal || !same({ ...next, rev: 0, updatedAt: 0 }, { ...personal, rev: 0, updatedAt: 0 })) {
      await tasksTable(ctx.db).put({ ...next, rev: (personal?.rev ?? 0) + 1, updatedAt: now });
      await ctx.db.table("tombstones").delete(localId);
    }
    // Private words that arrived while the task was away from here are not in what was kept for Undo.
    if (!live) await refillRecords(ctx, taskRecordKinds, localId);
  },
  async remove(ctx, localId) {
    const row = await taskRows(ctx.db).get(localId);
    if (!row) return void (await removeSubtask(ctx, localId));
    const personal = await tasksTable(ctx.db).get(localId);
    const { rev: _rev, updatedAt: _u, done: _d, ...task } = personal ?? ({} as NonNullable<typeof personal>);
    await taskTombstones(ctx.db).put({
      id: localId, projectId: row.projectId, deletedAt: ctx.now(), reason: "task", row: { ...row, fromSync: true } as ProjectTaskRow, personal: personal ? task : null,
      personalRev: personal?.rev ?? 0, blocks: [], rev: row.rev, updatedAt: ctx.now(),
    });
    await taskRows(ctx.db).delete(localId);
    await tasksTable(ctx.db).delete(localId);
  },
};

// ── checklist ───────────────────────────────────────────────────────────────────────────────────────────────────────

type Item = { id: string; title: string; completed: boolean };
type ChecklistFields = { items: Item[] };

const taskIdOfRecord = (_ctx: AdapterCtx, serverId: string) => _ctx.localId("PROJECT_TASK", serverId);

const checklist: EntityAdapter<ChecklistFields> = {
  type: "PROJECT_CHECKLIST",
  order: 71,
  space: "project",
  tables: TABLES,
  important: ["items"],
  text: [],
  outbox: { projectTaskChecklist: (op) => [op.entityId] },
  localIdOf: taskIdOfRecord,
  listLocal: async (ctx) => (await checklistRows(ctx.db).toArray()).filter((row) => row.items.length).map((row) => row.id),
  async read(ctx, localId) {
    const row = await checklistRows(ctx.db).get(localId);
    const task = await taskRows(ctx.db).get(localId);
    if (!row || !task) return missing<ChecklistFields>(ctx, "PROJECT_CHECKLIST", localId, async () => !!task);
    const stop = await gate<ChecklistFields>(ctx, row.projectId);
    if (stop !== undefined) return stop;
    if (!row.items.length && !(await record(ctx, "PROJECT_CHECKLIST", localId))?.rev) return null;
    const items: Item[] = [];
    for (const item of row.items) items.push({ id: await ctx.serverId("PROJECT_CHECKLIST_ITEM", item.id), title: item.title.trim(), completed: item.completed });
    return { fields: { items }, projectLocalId: row.projectId, requires: [{ type: "PROJECT_TASK", localId }, ...(await busy(ctx, localId, "PROJECT_CHECKLIST"))] };
  },
  toFields: (_ctx, data) => ({
    items: [...(data as { items: (Item & { position: number })[] }).items].sort((a, b) => a.position - b.position).map(({ id, title, completed }) => ({ id, title, completed })),
  }),
  async command(ctx, { localId, desired, server }): Promise<Command | null> {
    const change = desired && checklistChange(desired.items, server?.items ?? []);
    return change
      ? { operation: "PROJECT_CHECKLIST_CHANGE", resourceId: await ctx.serverId("PROJECT_TASK", localId), baseRevision: await taskRevision(ctx, localId), body: change }
      : null;
  },
  async write(ctx, { localId, fields }) {
    // A deleted task keeps its rows for Undo: a later change from elsewhere goes there too.
    const task = (await taskRows(ctx.db).get(localId)) ?? (await taskTombstones(ctx.db).get(localId));
    if (!task) return false;
    const stored = await checklistRows(ctx.db).get(localId);
    const items: Item[] = [];
    for (const item of fields.items) items.push({ ...item, id: await ctx.localId("PROJECT_CHECKLIST_ITEM", item.id) });
    await checklistRows(ctx.db).put({ id: localId, projectId: task.projectId, items, rev: (stored?.rev ?? 0) + 1, updatedAt: ctx.now() });
  },
  async remove(ctx, localId) {
    if (!(await keptForUndo(ctx, localId))) await checklistRows(ctx.db).delete(localId);
  },
};

// ── work logs ───────────────────────────────────────────────────────────────────────────────────────────────────────

type LogFields = { taskId: string; startedAt: string; endedAt: string; voided: boolean };
/** The server keeps whole seconds. */
const seconds = (instant: string) => new Date(Math.floor(Date.parse(instant) / 1000) * 1000).toISOString();

const workLog: EntityAdapter<LogFields> = {
  type: "PROJECT_WORK_LOG",
  order: 74,
  space: "project",
  tables: TABLES,
  important: ["voided"],
  text: [],
  outbox: { projectTaskWorkLog: (op) => [op.entityId] },
  listLocal: async (ctx) => (await workLogRows(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await workLogRows(ctx.db).get(localId);
    const task = row ? await taskRows(ctx.db).get(row.taskId) : undefined;
    if (!row || !task) return missing<LogFields>(ctx, "PROJECT_WORK_LOG", localId, async () => false);
    const stop = await gate<LogFields>(ctx, row.projectId);
    if (stop !== undefined) return stop;
    return {
      fields: { taskId: await ctx.serverId("PROJECT_TASK", row.taskId), startedAt: seconds(row.startedAt), endedAt: seconds(row.endedAt), voided: row.voided },
      projectLocalId: row.projectId,
      requires: [{ type: "PROJECT_TASK", localId: row.taskId }, ...(await busy(ctx, row.taskId, "PROJECT_WORK_LOG"))],
    };
  },
  toFields(_ctx, data) {
    const l = data as { taskId: string; startedAt: string; endedAt: string; voidedAt: string | null };
    return { taskId: l.taskId, startedAt: seconds(l.startedAt), endedAt: seconds(l.endedAt), voided: l.voidedAt !== null };
  },
  command(_ctx, { desired, server }): Command | null {
    if (!desired) return null;
    if (!server) {
      const { voided: _voided, ...body } = desired;
      return { operation: "PROJECT_WORK_LOG_CREATE", baseRevision: 0, body };
    }
    return desired.voided && !server.voided ? { operation: "PROJECT_WORK_LOG_DELETE", body: {} } : null;
  },
  async write(ctx, { localId, fields }) {
    const taskId = await ctx.localId("PROJECT_TASK", fields.taskId);
    const task = await taskRows(ctx.db).get(taskId);
    if (!task) return false;
    const stored = await workLogRows(ctx.db).get(localId);
    const row: ProjectTaskWorkLogRow = {
      ...(stored ?? {
        id: localId, projectId: task.projectId, taskId, startedAt: fields.startedAt, endedAt: fields.endedAt,
        seconds: Math.round((Date.parse(fields.endedAt) - Date.parse(fields.startedAt)) / 1000),
      }),
      voided: fields.voided,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    } as ProjectTaskWorkLogRow;
    await workLogRows(ctx.db).put(row);
  },
  async remove(ctx, localId) {
    const row = await workLogRows(ctx.db).get(localId);
    if (row && !(await keptForUndo(ctx, row.taskId))) await workLogRows(ctx.db).delete(localId);
  },
};

// ── custom fields ───────────────────────────────────────────────────────────────────────────────────────────────────

const KIND: Record<CustomField["type"], string> = {
  text: "TEXT", url: "TEXT", number: "NUMBER", date: "DATE", checkbox: "BOOLEAN",
  "single-select": "SINGLE_SELECT", "multi-select": "MULTI_SELECT", person: "PERSON",
};
const TYPE: Record<string, CustomField["type"]> = {
  TEXT: "text", NUMBER: "number", DATE: "date", BOOLEAN: "checkbox", SINGLE_SELECT: "single-select", MULTI_SELECT: "multi-select", PERSON: "person", CURRENCY: "text",
};

type FieldFields = { name: string; kind: string; options: string[]; min: number | null; max: number | null; deprecated: boolean };
type FieldData = {
  projectId?: string;
  name: string;
  kind: string;
  deprecatedAt: string | null;
  definition: { version: number; limits?: { minimum?: string; maximum?: string }; options?: { id: string; label: string }[] };
};

const fieldDefinition: EntityAdapter<FieldFields> = {
  type: "PROJECT_FIELD",
  order: 64,
  space: "project",
  tables: TABLES,
  important: ["name", "kind", "options", "deprecated"],
  text: [],
  outbox: { projectField: (op) => [op.entityId] },
  listLocal: async (ctx) => (await fieldsTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await fieldsTable(ctx.db).get(localId);
    if (!row) {
      // A deleted field stays on the server, marked deprecated.
      const gone = await missing<FieldFields>(ctx, "PROJECT_FIELD", localId, async () => true);
      if (gone !== null) return gone;
      const found = await record(ctx, "PROJECT_FIELD", localId);
      return found?.base ? ({ fields: { ...(found.base as FieldFields), deprecated: true } } as LocalRecord<FieldFields>) : null;
    }
    const stop = await gate<FieldFields>(ctx, row.projectId);
    if (stop !== undefined) return stop;
    const f = row.field;
    return {
      fields: { name: f.name.trim(), kind: KIND[f.type], options: [...(f.options ?? [])], min: f.min ?? null, max: f.max ?? null, deprecated: false },
      projectLocalId: row.projectId,
      requires: [{ type: "PROJECT", localId: row.projectId }],
    };
  },
  toFields(_ctx, data) {
    const d = data as FieldData;
    const limits = d.definition.limits ?? {};
    return {
      name: d.name,
      kind: d.kind,
      options: (d.definition.options ?? []).map((o) => o.label),
      min: limits.minimum === undefined ? null : Number(limits.minimum),
      max: limits.maximum === undefined ? null : Number(limits.maximum),
      deprecated: d.deprecatedAt !== null,
    };
  },
  async command(ctx, { localId, desired, server, serverData }): Promise<Command | null> {
    if (!desired || desired.deprecated) return server && !server.deprecated ? { operation: "PROJECT_FIELD_DELETE", body: {} } : null;
    if (server?.deprecated || same(desired, server)) return null;
    const known = new Map(((serverData as FieldData | null)?.definition.options ?? []).map((o) => [o.label, o.id]));
    const options: { id: string; label: string }[] = [];
    for (const label of desired.options) options.push({ id: known.get(label) ?? (await ctx.serverId("PROJECT_FIELD_OPTION", `${localId}:${label}`)), label });
    const body = {
      name: desired.name,
      kind: desired.kind,
      limits: { ...(desired.min === null ? {} : { minimum: String(desired.min) }), ...(desired.max === null ? {} : { maximum: String(desired.max) }) },
      ...(desired.kind.endsWith("SELECT") ? { options } : {}),
    };
    return server ? { operation: "PROJECT_FIELD_PATCH", body } : { operation: "PROJECT_FIELD_CREATE", baseRevision: 0, body };
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await fieldsTable(ctx.db).get(localId);
    if (fields.deprecated) return void (await fieldsTable(ctx.db).delete(localId));
    const projectId = stored?.projectId ?? (await projectOfScope(ctx, data as { scopeId: string }));
    if (!projectId) return false;
    const type = stored && KIND[stored.field.type] === fields.kind ? stored.field.type : (TYPE[fields.kind] ?? "text");
    const field: ProjectFieldRow["field"] = { appliesTo: ["tasks"], required: false, ...stored?.field, id: localId, name: fields.name, type };
    if (fields.options.length) field.options = fields.options;
    else delete field.options;
    if (fields.min === null) delete field.min;
    else field.min = fields.min;
    if (fields.max === null) delete field.max;
    else field.max = fields.max;
    await fieldsTable(ctx.db).put({
      id: localId,
      projectId,
      position: stored?.position ?? UNPLACED + (await fieldsTable(ctx.db).where("projectId").equals(projectId).count()),
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
      field,
    });
  },
  async remove(ctx, localId) {
    await fieldsTable(ctx.db).delete(localId);
  },
};

/** Fields carry their scope, not their Project: the Project's own record names it. */
async function projectOfScope(ctx: AdapterCtx, data: { scopeId: string }): Promise<string | null> {
  const project = await recordsTable(ctx.db).where("type").equals("PROJECT").filter((r) => r.scope === data.scopeId).first();
  return project?.localId ?? null;
}

type ValueFields = { values: Record<string, unknown> };

const number = (value: unknown) => (typeof value === "string" ? String(Number(value)) : value);

const fieldValue: EntityAdapter<ValueFields> = {
  type: "PROJECT_FIELD_VALUE",
  order: 72,
  space: "project",
  tables: TABLES,
  important: ["values"],
  text: [],
  outbox: {
    projectTaskFieldValue: (op) => [op.entityId.slice(0, op.entityId.indexOf(":"))],
  },
  localIdOf: taskIdOfRecord,
  listLocal: async (ctx) => [...new Set((await fieldValueRows(ctx.db).toArray()).map((row) => row.taskId))],
  async read(ctx, localId) {
    const task = await taskRows(ctx.db).get(localId);
    if (!task) return missing<ValueFields>(ctx, "PROJECT_FIELD_VALUE", localId, async () => false);
    const stop = await gate<ValueFields>(ctx, task.projectId);
    if (stop !== undefined) return stop;
    const rows = await fieldValueRows(ctx.db).where("taskId").equals(localId).toArray();
    const values: Record<string, unknown> = {};
    const requires = [{ type: "PROJECT_TASK", localId }];
    for (const row of rows) {
      const def = await fieldsTable(ctx.db).get(row.fieldId);
      if (!def) continue;
      const value = def.field.type === "number" ? number(row.value) : Array.isArray(row.value) ? [...row.value].sort() : row.value;
      values[await ctx.serverId("PROJECT_FIELD", row.fieldId)] = value;
      requires.push({ type: "PROJECT_FIELD", localId: row.fieldId });
    }
    if (!Object.keys(values).length && !(await record(ctx, "PROJECT_FIELD_VALUE", localId))?.rev) return null;
    return { fields: { values }, projectLocalId: task.projectId, requires: [...requires, ...(await busy(ctx, localId, "PROJECT_FIELD_VALUE"))] };
  },
  async toFields(ctx, data) {
    const values: Record<string, unknown> = {};
    for (const item of (data as { items: { fieldId: string; value: unknown }[] }).items) {
      const def = await serverDataOf<FieldData>(ctx, "PROJECT_FIELD", item.fieldId);
      if (!def || def.deprecatedAt !== null || item.value === null) continue;
      const label = (id: unknown) => def.definition.options?.find((o) => o.id === id)?.label ?? String(id);
      values[item.fieldId] =
        def.kind === "SINGLE_SELECT" ? label(item.value)
        : def.kind === "MULTI_SELECT" ? (item.value as string[]).map(label).sort()
        : def.kind === "NUMBER" ? number(item.value)
        : def.kind === "PERSON" ? LOCAL_PERSON.id
        : item.value;
    }
    return { values };
  },
  async command(ctx, { localId, desired, server }): Promise<Command | null> {
    if (!desired) return null;
    const theirs = server?.values ?? {};
    const fieldId = [...new Set([...Object.keys(desired.values), ...Object.keys(theirs)])].sort().find((id) => !same(desired.values[id] ?? null, theirs[id] ?? null));
    if (!fieldId) return null;
    const def = await serverDataOf<FieldData>(ctx, "PROJECT_FIELD", fieldId);
    if (!def) return null;
    const local = desired.values[fieldId] ?? null;
    const option = (label: unknown) => def.definition.options?.find((o) => o.label === label)?.id;
    let value: unknown = local;
    if (local !== null && def.kind === "SINGLE_SELECT") value = option(local) ?? local;
    if (local !== null && def.kind === "MULTI_SELECT") value = (local as string[]).map((label) => option(label) ?? label);
    if (local !== null && def.kind === "PERSON") {
      const project = await taskRows(ctx.db).get(localId);
      const found = project ? await record(ctx, "PROJECT", project.projectId) : undefined;
      value = (found?.baseData as { ownerMember?: unknown } | null | undefined)?.ownerMember ?? null;
    }
    return {
      operation: "PROJECT_FIELD_VALUE_SET",
      resourceId: await ctx.serverId("PROJECT_TASK", localId),
      baseRevision: await taskRevision(ctx, localId),
      body: { fieldId, version: def.definition.version, value },
    };
  },
  async write(ctx, { localId, fields }) {
    const task = await taskRows(ctx.db).get(localId);
    if (!task) return false;
    const table: Table<{ id: string; projectId: string; taskId: string; fieldId: string; value: string | boolean | string[]; rev: number; updatedAt: number }, string> = fieldValueRows(ctx.db);
    const stored = await table.where("taskId").equals(localId).toArray();
    const incoming = new Map<string, unknown>();
    for (const [fieldId, value] of Object.entries(fields.values)) incoming.set(await ctx.localId("PROJECT_FIELD", fieldId), value);
    for (const fieldId of incoming.keys()) if (!(await fieldsTable(ctx.db).get(fieldId))) return false;
    for (const row of stored) if (!incoming.has(row.fieldId) && (await fieldsTable(ctx.db).get(row.fieldId))) await table.delete(row.id);
    for (const [fieldId, value] of incoming) {
      const row = stored.find((r) => r.fieldId === fieldId);
      if (row && same(row.value, value)) continue;
      await table.put({ id: `${localId}:${fieldId}`, projectId: task.projectId, taskId: localId, fieldId, value: value as string, rev: (row?.rev ?? 0) + 1, updatedAt: ctx.now() });
    }
  },
  async remove(ctx, localId) {
    if (!(await keptForUndo(ctx, localId))) await fieldValueRows(ctx.db).where("taskId").equals(localId).delete();
  },
};

export const workAdapters = [fieldDefinition, projectTask, checklist, fieldValue, workLog] as AnyAdapter[];
