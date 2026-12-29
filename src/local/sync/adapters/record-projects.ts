/*
 * The CLIENT_RECORD kinds of a Project: what its owner's device holds that the server's Project has no place for.
 * Private to the owner: no server rule, audit trail or shared view reads them.
 *  PROJECT_NOTE            when the status note was written
 *  PROJECT_BOARD           the order of the columns, and the unpublished board draft
 *  PROJECT_TASK_COLUMN     the column of a task, where its server status cannot say which
 *  PROJECT_ACTIVITY_LOCAL  activity entries written by a device (the server writes its own, of other kinds)
 *  PROJECT_RISK_LOCAL      risk history lines written by a device
 *  PROJECT_DOCUMENT_SAVE   a document save whose number the server used for another text
 *  PROJECT_PLAN_LOCAL      planned time of a closed task the server never took
 * The log kinds only ever add: a row that is gone here (a purge) is never deleted from the account through them.
 */
import type { WorkflowDraft } from "@/data/project-domain";
import type { LocalDb, OutboxRecord } from "../../db";
import { draftsTable, LOCAL_PERSON, projectsTable, workflowsTable } from "../../repos/projects/core/rows";
import { documentVersionsTable } from "../../repos/projects/documents/rows";
import { activityTable, allocationsTable, riskHistoryTable, risksTable, type ActivityRow, type RiskHistoryRow } from "../../repos/projects/extras/rows";
import { isDoneStatus } from "../../repos/projects/tasks/kit";
import { taskRows } from "../../repos/projects/tasks/rows";
import { joinKey } from "../ctx";
import { idsTable, recordsTable } from "../tables";
import type { AdapterCtx, Fields, Ref } from "../types";
import type { RecordKind } from "./client-record";
import { agreedOnly, recordOf } from "./client-record-b";
import { servedRevision } from "./projects-shared";
import { KEPT, workflowOf } from "./projects-work";

const TABLES = ["meta", "projects", "projectWorkflows", "projectWorkflowDrafts", "projectTasks", "projectRisks", "projectActivity", "projectRiskHistory", "projectDocuments", "projectDocumentVersions"];

/** The Project can be written to from here: it is this person's, and not deleted. */
async function writable(db: LocalDb, projectId: string): Promise<boolean> {
  const project = await projectsTable(db).get(projectId);
  return !!project && !project.serverDeleted && project.deletedAt === undefined;
}
const closedTask = async (ctx: AdapterCtx, taskId: string): Promise<boolean> => {
  const task = await taskRows(ctx.db).get(taskId);
  const workflow = task ? await workflowOf(ctx.db, task.projectId) : null;
  return !!workflow && isDoneStatus(workflow, task!.statusId);
};
const inProject = (localId: string): Ref[] => [{ type: "PROJECT", localId }];
const ofProject = {
  key: (ctx: AdapterCtx, target: string) => ctx.serverId("PROJECT", target),
  target: (ctx: AdapterCtx, key: string) => ctx.localId("PROJECT", key),
};

// ── status note ──────────────────────────────────────────────────────────────────────────────────────────────

const noteKind: RecordKind = {
  ...ofProject,
  kind: "PROJECT_NOTE",
  tables: TABLES,
  shape: ["statusNoteAt", "noteDigest"],
  important: [],
  outbox: { project: (op) => [op.entityId] },
  keys: async (ctx) => (await projectsTable(ctx.db).toArray()).filter((p) => p.statusNote).map((p) => p.id),
  async read(ctx, { target, base }) {
    if (!(await writable(ctx.db, target))) return agreedOnly(base);
    const note = (await projectsTable(ctx.db).get(target))!.statusNote;
    // A note that only arrived from the cloud carries the time it was received, which says nothing.
    if (!note || (await ctx.db.meta.get(arrivedNote(target)))?.value === note.at) return agreedOnly(base);
    return { fields: { statusNoteAt: note.at, noteDigest: digest(note.text) }, requires: inProject(target) };
  },
  async write(ctx, { target }, fields) {
    const project = await projectsTable(ctx.db).get(target);
    if (!project) return false;
    if (!project.statusNote || typeof fields.statusNoteAt !== "string" || project.statusNote.at === fields.statusNoteAt) return;
    // The time of other words than the note has now.
    if (digest(project.statusNote.text) !== fields.noteDigest) return;
    await projectsTable(ctx.db).put({ ...project, statusNote: { ...project.statusNote, at: fields.statusNoteAt } });
  },
  remove: async () => {},
};

// ── board ────────────────────────────────────────────────────────────────────────────────────────────────────

const statusServer = (ctx: AdapterCtx, projectId: string, id: string) => ctx.serverId("PROJECT_STATUS", `${projectId}/${id}`);
async function statusLocal(ctx: AdapterCtx, projectId: string, id: string): Promise<string> {
  const local = await ctx.localId("PROJECT_STATUS", id);
  if (local.startsWith(`${projectId}/`)) return local.slice(projectId.length + 1);
  // A column the published board has not got (a draft's new one) keeps the server's id here.
  if (local === id) await idsTable(ctx.db).put({ key: joinKey("PROJECT_STATUS", `${projectId}/${id}`), server: joinKey("PROJECT_STATUS", id) });
  return local;
}

/** The draft with every column id put through `map`. */
async function mapDraft(draft: WorkflowDraft, map: (id: string) => Promise<string>): Promise<WorkflowDraft> {
  const statuses = [];
  for (const status of draft.statuses) statuses.push({ ...status, id: await map(status.id) });
  const transitions: Record<string, string[]> = {};
  for (const [from, list] of Object.entries(draft.transitions)) {
    const to = [];
    for (const id of list) to.push(await map(id));
    transitions[await map(from)] = to;
  }
  let approvals: Record<string, readonly string[]> | undefined;
  if (draft.approvals) {
    approvals = {};
    for (const [pair, who] of Object.entries(draft.approvals)) {
      const [from = "", to = ""] = pair.split(">");
      approvals[`${await map(from)}>${await map(to)}`] = who;
    }
  }
  return { ...draft, statuses, transitions, ...(approvals ? { approvals } : {}) };
}

/** The columns of the cloud's board as last seen. */
async function publishedStates(ctx: AdapterCtx, projectId: string): Promise<Set<string>> {
  const record = await recordOf(ctx, "PROJECT_WORKFLOW", `board:${projectId}`);
  const data = (record?.shadow?.data ?? record?.baseData) as { definition?: { states: { id: string }[] } } | null | undefined;
  return new Set(data?.definition?.states.map((state) => state.id) ?? []);
}

const BOARD = ["columnOrder", "draft"] as const;
const boardKind: RecordKind = {
  ...ofProject,
  kind: "PROJECT_BOARD",
  tables: TABLES,
  shape: BOARD,
  important: ["draft"],
  outbox: { projectWorkflow: (op) => [op.entityId], projectWorkflowDraft: (op) => [op.entityId] },
  keys: async (ctx) => [...new Set([...(await workflowsTable(ctx.db).toCollection().primaryKeys()), ...(await draftsTable(ctx.db).toCollection().primaryKeys())] as string[])],
  async read(ctx, { target, base }) {
    if (!(await writable(ctx.db, target))) return agreedOnly(base);
    const board = await workflowsTable(ctx.db).get(target);
    const draft = await draftsTable(ctx.db).get(target);
    let columnOrder: string[] | null = null;
    // A board nobody changed has no order of its own to tell.
    if (board && (board.rev > 1 || base?.columnOrder)) {
      columnOrder = [];
      // A column kept only for tasks here (its board dropped it) is this device's own.
      for (const status of board.workflow.statuses) if (!status.id.startsWith(KEPT)) columnOrder.push(await statusServer(ctx, target, status.id));
    }
    const value = draft ? await mapDraft(draft.draft, (id) => statusServer(ctx, target, id)) : null;
    if (!base && !columnOrder && !value) return null;
    return { fields: { columnOrder, draft: value ? JSON.parse(JSON.stringify(value)) : null }, requires: inProject(target) };
  },
  async write(ctx, { target }, fields) {
    if (!(await projectsTable(ctx.db).get(target))) return false;
    const board = await workflowsTable(ctx.db).get(target);
    const order = fields.columnOrder as string[] | null;
    if (order && board) {
      const at = new Map<string, number>();
      for (const status of board.workflow.statuses) {
        const index = order.indexOf(await statusServer(ctx, target, status.id));
        at.set(status.id, index < 0 ? order.length : index);
      }
      // The columns themselves arrive with PROJECT_WORKFLOW: wait for one the cloud's board has and this one not yet.
      const here = new Set<string>();
      for (const status of board.workflow.statuses) here.add(await statusServer(ctx, target, status.id));
      const published = await publishedStates(ctx, target);
      if (order.some((id) => !here.has(id) && published.has(id))) return false;
      const statuses = [...board.workflow.statuses].sort((a, b) => at.get(a.id)! - at.get(b.id)!);
      if (statuses.some((s, i) => s.id !== board.workflow.statuses[i]!.id)) await workflowsTable(ctx.db).put({ ...board, workflow: { ...board.workflow, statuses }, rev: board.rev + 1, updatedAt: ctx.now() });
    }
    const stored = await draftsTable(ctx.db).get(target);
    if (fields.draft) {
      const draft = await mapDraft(fields.draft as WorkflowDraft, (id) => statusLocal(ctx, target, id));
      if (JSON.stringify(stored?.draft) !== JSON.stringify(draft)) await draftsTable(ctx.db).put({ projectId: target, draft, rev: (stored?.rev ?? 0) + 1, updatedAt: ctx.now() });
    } else if (stored) await draftsTable(ctx.db).delete(target);
  },
  remove: async () => {},
};

/** The column a device with only the server's status would put the task in. */
const serverStatus = (category: string) => (category === "review" || category === "blocked" ? "active" : category);

const columnKind: RecordKind = {
  kind: "PROJECT_TASK_COLUMN",
  tables: TABLES,
  shape: ["statusId"],
  important: ["statusId"],
  outbox: { projectTask: (op) => [op.entityId] },
  keys: async (ctx) => (await taskRows(ctx.db).toCollection().primaryKeys()) as string[],
  key: (ctx, target) => ctx.serverId("PROJECT_TASK", target),
  target: (ctx, key) => ctx.localId("PROJECT_TASK", key),
  async read(ctx, { target, base }) {
    const task = await taskRows(ctx.db).get(target);
    if (!task || !(await writable(ctx.db, task.projectId))) return agreedOnly(base);
    const statuses = (await workflowsTable(ctx.db).get(task.projectId))?.workflow.statuses ?? [];
    const column = statuses.find((s) => s.id === task.statusId);
    if (!column || column.id.startsWith(KEPT)) return agreedOnly(base);
    // Which column it is must be said as soon as the server status fits more than one (another device may order them differently).
    const shared = statuses.filter((s) => serverStatus(s.category) === serverStatus(column.category)).length > 1;
    const needed = column.category === "review" || column.category === "blocked" || shared;
    if (!needed && !base) return null;
    return { fields: { statusId: await statusServer(ctx, task.projectId, column.id) }, requires: [{ type: "PROJECT_TASK", localId: target }] };
  },
  async write(ctx, { target }, fields) {
    const task = await taskRows(ctx.db).get(target);
    if (!task) return !!(await ctx.db.table("projectTaskTombstones").get(target));
    if (typeof fields.statusId !== "string") return;
    const statusId = await statusLocal(ctx, task.projectId, fields.statusId);
    const statuses = (await workflowsTable(ctx.db).get(task.projectId))?.workflow.statuses ?? [];
    const column = statuses.find((s) => s.id === statusId);
    // The column is not here yet: the board is on its way. One the cloud's board no longer has says nothing.
    if (!column) return (await publishedStates(ctx, task.projectId)).has(fields.statusId) ? false : undefined;
    // The task's status changed since (completed online, say): the status wins over an older column.
    const now = statuses.find((s) => s.id === task.statusId);
    if (now && serverStatus(now.category) !== serverStatus(column.category)) return;
    if (statusId !== task.statusId) await taskRows(ctx.db).put({ ...task, statusId, rev: task.rev + 1, updatedAt: ctx.now() });
  },
  remove: async () => {},
};

// ── logs ─────────────────────────────────────────────────────────────────────────────────────────────────────

type Flat = Record<string, string | number | boolean | null>;
/** A log row without what belongs to this database. */
function flat(row: object): Flat {
  const { id: _id, projectId: _project, rev: _rev, updatedAt: _updated, riskId: _risk, ...rest } = row as Record<string, unknown>;
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as Flat;
}
/** The value is the row's own fields, so the record's fields are one opaque row. */
const asRow = { value: (fields: Fields) => fields.row as Record<string, unknown>, decode: (_ctx: AdapterCtx, value: Record<string, unknown>): Fields => ({ row: value }) };

const activityKind: RecordKind = {
  ...ofProject,
  ...asRow,
  kind: "PROJECT_ACTIVITY_LOCAL",
  tables: TABLES,
  list: true,
  important: [],
  outbox: { projectActivity: async (op, db) => { const row = await activityTable(db).get(op.entityId); return row ? [`${row.projectId}/${row.id}`] : []; } },
  keys: async (ctx) => (await activityTable(ctx.db).toArray()).map((row) => `${row.projectId}/${row.id}`),
  async read(ctx, { target, slot, base }) {
    if (base) return { fields: base };
    const row = await activityTable(ctx.db).get(slot);
    if (!row || !(await writable(ctx.db, row.projectId))) return null;
    return { fields: { row: flat(row) }, requires: inProject(target) };
  },
  async write(ctx, { target, slot }, fields) {
    if (!(await projectsTable(ctx.db).get(target))) return false;
    if (await activityTable(ctx.db).get(slot)) return;
    await activityTable(ctx.db).put({ ...(fields.row as object), id: slot, projectId: target, rev: 1, updatedAt: ctx.now() } as ActivityRow);
  },
  remove: async () => {},
};

/* Server history rows are named "<event>:<field>"; every other row was written by a device. */
const riskKind: RecordKind = {
  ...asRow,
  kind: "PROJECT_RISK_LOCAL",
  tables: TABLES,
  list: true,
  important: [],
  outbox: { projectRiskHistory: async (op, db) => { const row = await riskHistoryTable(db).get(op.entityId); return row ? [`${row.riskId}/${row.id}`] : []; } },
  keys: async (ctx) => (await riskHistoryTable(ctx.db).toArray()).filter((row) => !row.id.includes(":")).map((row) => `${row.riskId}/${row.id}`),
  key: (ctx, target) => ctx.serverId("PROJECT_RISK", target),
  target: (ctx, key) => ctx.localId("PROJECT_RISK", key),
  async read(ctx, { target, slot, base }) {
    if (base) return { fields: base };
    const row = await riskHistoryTable(ctx.db).get(slot);
    if (!row || !(await writable(ctx.db, row.projectId))) return null;
    return { fields: { row: flat(row) }, requires: [{ type: "PROJECT_RISK", localId: target }] };
  },
  async write(ctx, { target, slot }, fields) {
    const risk = await risksTable(ctx.db).get(target);
    if (!risk) return false;
    const table = riskHistoryTable(ctx.db);
    if (await table.get(slot)) return;
    const row = fields.row as unknown as RiskHistoryRow;
    // The server's history already tells this change.
    const told = await table.where("riskId").equals(target).filter((other) => other.id.includes(":") && other.field === row.field && (row.to === undefined || other.to === row.to)).count();
    if (!told) await table.put({ ...row, id: slot, riskId: target, projectId: risk.projectId, rev: 1, updatedAt: ctx.now() });
  },
  remove: async () => {},
};

type Save = { version: number; title: string; body: string; at: string };
/** Meta key: the time sync gave a status note that arrived from the cloud. */
export const arrivedNote = (projectId: string) => `syncNoteArrived:${projectId}`;
export const digest = (text: string) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
};
const saveSlot = (v: Pick<Save, "version" | "title" | "body">) => `${v.version}-${digest(JSON.stringify([v.title, v.body]))}`;

/** Saves the server never will take: an earlier number it has used for another text. */
async function colliding(ctx: AdapterCtx, documentId: string): Promise<Save[]> {
  const served = (await recordsTable(ctx.db).where("type").equals("PROJECT_DOCUMENT_VERSION").filter((r) => r.localId.startsWith(`${documentId}:`)).toArray())
    .map((r) => (r.shadow?.data ?? r.baseData) as { title: string; body: string } | null);
  const reached = await servedRevision(ctx, documentId);
  const local = await documentVersionsTable(ctx.db).where("documentId").equals(documentId).toArray();
  return local.filter((v) => v.version < reached && !served.some((s) => s?.title === v.title && s.body === v.body));
}

const saveKind: RecordKind = {
  kind: "PROJECT_DOCUMENT_SAVE",
  tables: [...TABLES, "syncRecords", "syncIds"],
  list: true,
  important: [],
  outbox: { projectDocument: async (op, db) => (await documentVersionsTable(db).where("documentId").equals(op.entityId).toArray()).map((v) => `${v.documentId}/${saveSlot(v)}`) },
  async keys(ctx) {
    const out: string[] = [];
    for (const id of new Set((await documentVersionsTable(ctx.db).toArray()).map((v) => v.documentId)))
      for (const save of await colliding(ctx, id)) out.push(`${id}/${saveSlot(save)}`);
    return out;
  },
  key: (ctx, target) => ctx.serverId("PROJECT_DOCUMENT", target),
  target: (ctx, key) => ctx.localId("PROJECT_DOCUMENT", key),
  async read(ctx, { target, slot, base }) {
    if (base) return { fields: base };
    const save = (await colliding(ctx, target)).find((v) => saveSlot(v) === slot) as (Save & { projectId?: string }) | undefined;
    if (!save?.projectId || !(await writable(ctx.db, save.projectId))) return null;
    return { fields: { version: save.version, title: save.title, body: save.body, at: save.at }, requires: [{ type: "PROJECT_DOCUMENT", localId: target }] };
  },
  value: (fields) => ({ version: fields.version, title: fields.title, body: fields.body, at: fields.at }),
  async write(ctx, { target, slot }, fields) {
    const document = (await ctx.db.table("projectDocuments").get(target)) as { projectId: string } | undefined;
    if (!document || !(await recordOf(ctx, "PROJECT_DOCUMENT", target))) return false;
    const table = documentVersionsTable(ctx.db);
    const save = fields as unknown as Save;
    const rows = await table.where("documentId").equals(target).toArray();
    if (rows.some((v) => v.version === save.version && v.title === save.title && v.body === save.body)) return;
    await table.put({ id: `${target}:${slot}`, projectId: document.projectId, documentId: target, version: save.version, title: save.title, body: save.body, at: save.at, actorId: "me", rev: 1, updatedAt: ctx.now() } as never);
  },
  remove: async () => {},
};

const taken = async (ctx: AdapterCtx, id: string) => !!(await recordOf(ctx, "PROJECT_ALLOCATION", id))?.rev;

const planKind: RecordKind = {
  kind: "PROJECT_PLAN_LOCAL",
  tables: [...TABLES, "projectAllocations"],
  list: true,
  important: ["plannedMinutes"],
  outbox: { projectAllocation: async (op, db) => { const row = await allocationsTable(db).get(op.entityId); return row ? [`${row.taskId}/${row.id}`] : []; } },
  keys: async (ctx) => {
    const out: string[] = [];
    for (const row of await allocationsTable(ctx.db).toArray()) if (!(await taken(ctx, row.id)) && (await closedTask(ctx, row.taskId))) out.push(`${row.taskId}/${row.id}`);
    return out;
  },
  key: (ctx, target) => ctx.serverId("PROJECT_TASK", target),
  target: (ctx, key) => ctx.localId("PROJECT_TASK", key),
  async read(ctx, { target, slot, base }) {
    const row = await allocationsTable(ctx.db).get(slot);
    const task = await taskRows(ctx.db).get(target);
    if (!task || !(await writable(ctx.db, task.projectId))) return agreedOnly(base);
    // Once the server has it (the task was reopened) its own record carries it, and this one goes.
    if (await taken(ctx, slot)) return base ? { fields: null } : null;
    if (!row) return base ? { fields: null } : null;
    if (!base && !(await closedTask(ctx, target))) return null;
    return { fields: { date: row.date, plannedMinutes: row.plannedMinutes }, requires: [{ type: "PROJECT_TASK", localId: target }] };
  },
  async write(ctx, { target, slot }, fields) {
    const task = await taskRows(ctx.db).get(target);
    if (!task) return !!(await ctx.db.table("projectTaskTombstones").get(target));
    if (await taken(ctx, slot)) return;
    const table = allocationsTable(ctx.db);
    const stored = await table.get(slot);
    const date = fields.date as string;
    const plannedMinutes = fields.plannedMinutes as number;
    if (stored?.date === date && stored.plannedMinutes === plannedMinutes) return;
    await table.put({ id: slot, projectId: task.projectId, taskId: target, personId: LOCAL_PERSON.id, date, plannedMinutes, rev: (stored?.rev ?? 0) + 1, updatedAt: ctx.now() });
  },
  async remove(ctx, { slot }) {
    if (!(await taken(ctx, slot))) await allocationsTable(ctx.db).delete(slot);
  },
};

export const projectRecordKinds: readonly RecordKind[] = [noteKind, boardKind, columnKind, activityKind, riskKind, saveKind, planKind];
