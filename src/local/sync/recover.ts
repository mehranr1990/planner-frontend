/*
 * "Recover as new" (P12 AT-B23): a deletion stands; on the person's click the preserved content becomes a NEW item
 * with new ids, which then syncs like anything made here. Everything happens in one engine transaction, so a double
 * click or a crash gives one copy or none.
 */
import { joinKey } from "./ctx";
import { ensureRecord, recordByLocal, type Core } from "./records";
import { readScopes, recordsTable, recoveryTable } from "./tables";
import type { Fields, KeptChild, RecoveryRow } from "./types";

export type RecoverRefusal =
  | "money" | "naturalKey" | "file" | "server" | "partOf" | "link" | "occurrence" | "useRestore" | "time" | "revoked"
  | "parent" | "project" | "sameName" | "noCopy" | "failed" | "kept" | "managed";
/** What could not be brought back with the item. */
export type RecoverDropped = "parentTask" | "labels" | "repeat" | "folder" | "link" | "task" | "phase" | "milestone" | "history" | "fields" | "time";

export type RecoverResult =
  | { ok: true; type: string; localId: string; dropped: RecoverDropped[] }
  | { ok: false; reason: RecoverRefusal };

export class Refused extends Error {
  constructor(readonly reason: RecoverRefusal) {
    super(`RECOVER_REFUSED:${reason}`);
  }
}

interface Source {
  type: string;
  localId: string;
  fields: Fields;
  data: Record<string, unknown> | null;
  children: KeptChild[];
}

interface Made {
  localId: string;
  fields: Fields;
  data: unknown;
  children?: { type: string; localId: string; fields: Fields }[];
}

interface Help {
  core: Core;
  now: string;
  dropped: Set<RecoverDropped>;
  /** Server id of the live item a reference names (or of what was recovered from it); null = it is gone. */
  alive(type: string, serverId: unknown): Promise<string | null>;
  /** Same, for a reference the item can do without. */
  optional(type: string, serverId: unknown, lost: RecoverDropped): Promise<string | null>;
  project(source: Source): Promise<void>;
}

type Recoverer = (source: Source, help: Help) => Promise<Made>;

const uuid = () => crypto.randomUUID();
const childrenOfKind = (source: Source, type: string, prefix = "") => source.children.filter((c) => c.type === type && c.localId.startsWith(prefix));
const projectData = (source: Source, extra: Record<string, unknown> = {}) => {
  if (typeof source.data?.projectId !== "string") throw new Refused("noCopy");
  return { ...source.data, ...extra };
};

/** Notes, links and activity of a task move to the new one, under new ids. */
async function taskRecords(source: Source, help: Help, localId: string): Promise<{ type: string; localId: string; fields: Fields }[]> {
  const out: { type: string; localId: string; fields: Fields }[] = [];
  for (const child of childrenOfKind(source, "CLIENT_RECORD")) {
    const kind = child.localId.split("/")[0]!;
    if (kind === "TASK") out.push({ type: child.type, localId: `TASK/${localId}`, fields: { ...child.fields, createdAt: null, completedAt: null, serverCompletedAt: null, linkOrder: null } });
    else out.push({ type: child.type, localId: `${kind}/${localId}/${uuid()}`, fields: child.fields });
  }
  return out;
}

const task: Recoverer = async (source, help) => {
  const f = source.fields;
  const localId = uuid();
  const labelIds: string[] = [];
  for (const id of (f.labelIds as string[] | undefined) ?? []) {
    const label = await help.optional("LABEL", id, "labels");
    if (label) labelIds.push(label);
  }
  if (source.data?.recurrence) help.dropped.add("repeat");
  const serverId = await help.core.ctx.serverId("TASK", localId);
  const items = childrenOfKind(source, "CHECKLIST").sort((a, b) => Number(a.fields.position) - Number(b.fields.position));
  return {
    localId,
    fields: { ...f, labelIds: labelIds.sort(), parentId: await help.optional("TASK", f.parentId, "parentTask") },
    data: { createdAt: help.now, completedAt: source.data?.completedAt ?? null, recurrence: null },
    children: [
      ...items.map((item, position) => ({ type: "CHECKLIST", localId: `${localId}/${uuid()}`, fields: { ...item.fields, taskId: serverId, position } })),
      ...(await taskRecords(source, help, localId)),
    ],
  };
};

const projectTask: Recoverer = async (source, help) => {
  await help.project(source);
  const f = source.fields;
  const localId = uuid();
  const list = childrenOfKind(source, "PROJECT_CHECKLIST")[0];
  const items = ((list?.fields.items as { title: string; completed: boolean }[] | undefined) ?? []).map((item) => ({ ...item, id: uuid() }));
  const serverId = await help.core.ctx.serverId("PROJECT_TASK", localId);
  if (childrenOfKind(source, "PROJECT_FIELD_VALUE").length) help.dropped.add("fields");
  if (childrenOfKind(source, "PROJECT_WORK_LOG").length) help.dropped.add("time");
  const subtasks = childrenOfKind(source, "PROJECT_TASK").map((child) => ({ type: child.type, localId: uuid(), fields: { ...child.fields, parentId: serverId } }));
  const comments = childrenOfKind(source, "PROJECT_COMMENT").map((child) => ({ type: child.type, localId: uuid(), fields: { ...child.fields, targetId: serverId } }));
  return {
    localId,
    fields: {
      ...f,
      phaseId: await help.optional("PHASE", f.phaseId, "phase"),
      milestoneId: await help.optional("MILESTONE", f.milestoneId, "milestone"),
      parentId: await help.optional("PROJECT_TASK", f.parentId, "parentTask"),
    },
    data: projectData(source, { sectionId: null, createdAt: help.now, completedAt: source.data?.completedAt ?? null }),
    children: [...(items.length ? [{ type: "PROJECT_CHECKLIST", localId, fields: { items } }] : []), ...subtasks, ...comments, ...(await taskRecords(source, help, localId))],
  };
};

/** One checklist item or task note that was deleted on one side: it goes back into its (live or recovered) task. */
const checklistItem: Recoverer = async (source, help) => {
  const taskId = await help.alive("TASK", source.fields.taskId);
  if (!taskId) throw new Refused("parent");
  return { localId: `${await help.core.ctx.localId("TASK", taskId)}/${uuid()}`, fields: { ...source.fields, taskId }, data: null };
};

const taskRecord: Recoverer = async (source, help) => {
  const [kind = "", target = ""] = source.localId.split("/");
  if (kind !== "TASK_NOTE" && kind !== "TASK_LINK") throw new Refused("partOf");
  let into: string | null = null;
  for (const type of ["TASK", "PROJECT_TASK"]) {
    const found = await help.alive(type, await help.core.ctx.serverId(type, target));
    if (found) {
      into = await help.core.ctx.localId(type, found);
      break;
    }
  }
  if (!into) throw new Refused("parent");
  return { localId: `${kind}/${into}/${uuid()}`, fields: source.fields, data: null };
};

/** A plain row of a Project. */
const inProject: Recoverer = async (source, help) => {
  await help.project(source);
  return { localId: uuid(), fields: source.fields, data: projectData(source, { createdAt: help.now }) };
};

/** A comment on a task or a register item that still exists (or was recovered). */
const comment: Recoverer = async (source, help) => {
  const kind = source.fields.targetKind === "TASK" ? "PROJECT_TASK" : source.fields.targetKind === "REGISTER_ITEM" ? "PROJECT_RISK" : null;
  const targetId = kind ? await help.alive(kind, source.fields.targetId) : null;
  if (!targetId) throw new Refused("parent");
  return { localId: uuid(), fields: { ...source.fields, targetId }, data: { createdAt: help.now } };
};

/** A cancelled reminder that was edited on the other side. */
const reminder: Recoverer = async (source, help) => {
  if (source.data?.habitId || source.data?.routineId) throw new Refused("managed");
  const rule = source.fields.rule as { kind?: string } | null;
  const taskId = rule?.kind === "TASK" ? await help.alive("TASK", source.fields.taskId) : await help.optional("TASK", source.fields.taskId, "task");
  if (rule?.kind === "TASK" && !taskId) throw new Refused("parent");
  return { localId: uuid(), fields: { ...source.fields, taskId }, data: {} };
};

const NO = (reason: RecoverRefusal) => ({ no: reason });

/**
 * EVERY server type of the registry, by name (recover.test.ts fails on a missing one). Money is never recovered: a
 * second transaction, transfer, payment or balance would count the same money twice.
 */
export const RECOVERY: Readonly<Record<string, Recoverer | { no: RecoverRefusal }>> = {
  TASK: task,
  PROJECT_TASK: projectTask,
  CHECKLIST: checklistItem,
  PROJECT_COMMENT: comment,
  REMINDER: reminder,
  CLIENT_RECORD: taskRecord,
  async NOTE(source, help) {
    const f = source.fields;
    return {
      localId: uuid(),
      fields: {
        ...f,
        folderId: await help.optional("NOTE_FOLDER", f.folderId, "folder"),
        taskId: await help.optional("TASK", f.taskId, "task"),
        goalId: await help.optional("GOAL", f.goalId, "link"),
      },
      data: { createdAt: help.now },
    };
  },
  async JOURNAL(source, help) {
    // A day has one entry: a second one for it cannot exist.
    if (source.fields.kind !== "FREEFORM") throw new Refused("naturalKey");
    return { localId: uuid(), fields: source.fields, data: { createdAt: help.now, recordedAt: help.now, timezone: source.data?.timezone } };
  },
  async CALENDAR_EVENT(source, help) {
    if (source.localId.includes("/")) throw new Refused("occurrence");
    const localId = uuid();
    const serverId = await help.core.ctx.serverId("CALENDAR_EVENT", localId);
    // The new series is keyed by its own time of day; the old one may have kept an earlier time in its keys.
    const time = (source.fields.recurrence as { localTime?: string } | null)?.localTime;
    const rekey = (key: string) => (time ? `${key.slice(0, 10)}T${time}` : key);
    const split = source.fields.splitBefore as string | null | undefined;
    return {
      localId,
      fields: { ...source.fields, previousSeriesId: null, ...(split ? { splitBefore: rekey(split) } : {}) },
      data: { createdAt: help.now },
      children: childrenOfKind(source, "CALENDAR_EVENT").map((child) => {
        const key = rekey(child.localId.slice(child.localId.indexOf("/") + 1));
        return { type: child.type, localId: `${localId}/${key}`, fields: { ...child.fields, seriesId: serverId, recurrenceKey: key } };
      }),
    };
  },
  async TIME_BLOCK(source, help) {
    return { localId: uuid(), fields: { ...source.fields, taskId: await help.optional("TASK", source.fields.taskId, "task") }, data: { createdAt: help.now, selectedTaskRevision: null } };
  },
  async LABEL(source, help) {
    const name = String(source.fields.name).trim().toLocaleLowerCase("en");
    const rows = (await help.core.db.table("taskLabels").toArray()) as { name: string }[];
    if (rows.some((row) => row.name.trim().toLocaleLowerCase("en") === name)) throw new Refused("sameName");
    // The tasks that carried it lost it with the deletion.
    help.dropped.add("task");
    return { localId: uuid(), fields: { ...source.fields, archived: false }, data: { createdAt: help.now, archivedAt: null } };
  },
  PHASE: inProject,
  async MILESTONE(source, help) {
    const made = await inProject(source, help);
    return { ...made, fields: { ...made.fields, phaseId: await help.optional("PHASE", source.fields.phaseId, "phase") } };
  },
  async PROJECT_DOCUMENT(source, help) {
    help.dropped.add("history");
    return inProject(source, help);
  },
  async PROJECT_RISK(source, help) {
    const made = await inProject(source, help);
    const checklist = (source.fields.checklist as { title: string; completed: boolean }[]).map((item) => ({ ...item, id: uuid() }));
    help.dropped.add("history");
    return { ...made, fields: { ...made.fields, checklist }, data: { ...(made.data as object), code: null, convertedIssueId: null } };
  },

  FINANCE_ACCOUNT: NO("money"), FINANCE_CATEGORY: NO("money"), FINANCE_TRANSACTION: NO("money"), FINANCE_BUDGET: NO("money"), FINANCE_BUDGET_PERIOD: NO("money"),
  FINANCE_BILL: NO("money"), FINANCE_SAVINGS_GOAL: NO("money"), SAVINGS_GOAL_VERSION: NO("money"),
  SETTINGS: NO("naturalKey"), NOTIFICATION_PREFERENCE: NO("naturalKey"), FOCUS_SETTINGS: NO("naturalKey"), WORKING_HOURS: NO("naturalKey"),
  WEEKLY_PLAN: NO("naturalKey"), DAILY_PLAN: NO("naturalKey"), DAY_PRIORITIES: NO("naturalKey"), PLANNING_REVIEW: NO("naturalKey"), MOOD: NO("naturalKey"),
  HABIT_ENTRY: NO("naturalKey"), ROUTINE_RUN: NO("naturalKey"),
  FILE: NO("file"), PROJECT_FILE: NO("file"), PROJECT_FILE_FOLDER: NO("file"), FILE_LINK: NO("link"),
  PROJECT: NO("useRestore"), TIME_ENTRY: NO("time"), PROJECT_WORK_LOG: NO("time"),
  RECURRENCE: NO("occurrence"), TASK_OCCURRENCE: NO("occurrence"),
  PROJECT_CHECKLIST: NO("partOf"), PROJECT_FIELD_VALUE: NO("partOf"), GOAL_TARGET: NO("partOf"), PROJECT_COMMENT_VERSION: NO("server"),
  PROJECT_DOCUMENT_VERSION: NO("server"), PROJECT_RISK_HISTORY: NO("server"), PROJECT_ACTIVITY: NO("server"),
  PROJECT_DEPENDENCY: NO("link"), PROJECT_MEMBER_ASSIGNMENT: NO("link"), PROJECT_FIELD: NO("partOf"),
  PROJECT_GOAL: NO("partOf"), PROJECT_CAPACITY_TEMPLATE: NO("naturalKey"), SECTION: NO("server"), PROJECT_EXTRA: NO("partOf"),
  PROJECT_WORKFLOW: NO("partOf"), PROJECT_TASK_ASSIGNMENT: NO("link"), PROJECT_ALLOCATION: NO("link"),
  NOTE_VERSION: NO("server"), HABIT_ENTRY_VERSION: NO("server"), PROJECT_DEVICE_ONLY: NO("server"),
  JOURNAL_VERSION: NO("server"), MOOD_VERSION: NO("server"),
  // No delete command exists for these: they are archived or changed.
  GOAL: NO("kept"), GOAL_REVIEW: NO("naturalKey"), LIFE_AREA: NO("kept"), NOTE_FOLDER: NO("kept"), HABIT: NO("kept"), ROUTINE: NO("kept"),
  CAPTURE: NO("kept"), VOICE_CAPTURE: NO("file"), BRAIN_DUMP: NO("kept"),
};

/** The content a copy preserves: what was edited on the side that lost to the deletion. */
export const preservedOf = (entry: RecoveryRow): Fields | null =>
  (entry.kind === "deleted-elsewhere" ? entry.local : entry.kind === "delete-kept-remote" ? entry.remote : null) as Fields | null;

/** Why a copy can never be recovered; null = the button is offered (a missing parent is only found on the click). */
export function neverRecoverable(entry: RecoveryRow): RecoverRefusal | null {
  if (entry.kind === "access-revoked") return "revoked";
  const rule = RECOVERY[entry.type];
  if (!rule) return "server";
  if (typeof rule !== "function") return rule.no;
  const fields = preservedOf(entry);
  if (!fields) return "noCopy";
  if (entry.type === "JOURNAL" && fields.kind !== "FREEFORM") return "naturalKey";
  if (entry.type === "CALENDAR_EVENT" && entry.localId.includes("/")) return "occurrence";
  if (entry.type === "CLIENT_RECORD" && !/^TASK_(NOTE|LINK)\//.test(entry.localId)) return "partOf";
  return null;
}

/** Runs inside the engine's transaction; throws `Refused` so that nothing at all is written. */
export async function recoverAsNew(core: Core, recoveryId: string): Promise<RecoverResult> {
  const entry = await recoveryTable(core.db).get(recoveryId);
  if (!entry) return { ok: false, reason: "noCopy" };
  if (entry.recoveredAs) return { ok: true, type: entry.recoveredAs.type, localId: entry.recoveredAs.localId, dropped: entry.recoveredAs.dropped as RecoverDropped[] };
  const never = neverRecoverable(entry);
  if (never) throw new Refused(never);
  const { db, ctx, byType } = core;
  const dropped = new Set<RecoverDropped>();

  const alive: Help["alive"] = async (type, serverId) => {
    const adapter = byType.get(type);
    if (typeof serverId !== "string" || !adapter) return null;
    const localId = await ctx.localId(type, serverId);
    if ((await adapter.read(ctx, localId))?.fields && !(await recordsTable(db).get(joinKey(type, serverId)))?.deleted) {
      // A task read gives the agreed state even when the row is gone: only a row counts.
      const table = type === "TASK" ? "tasks" : type === "PROJECT_TASK" ? "projectTasks" : null;
      if (!table || (await db.table(table).get(localId))) return serverId;
    }
    const again = (await recoveryTable(db).filter((r) => r.type === type && r.localId === localId && !!r.recoveredAs).first())?.recoveredAs;
    return again ? ctx.serverId(type, again.localId) : null;
  };
  const help: Help = {
    core,
    now: new Date(ctx.now()).toISOString(),
    dropped,
    alive,
    async optional(type, serverId, lost) {
      const found = await alive(type, serverId);
      if (!found && serverId) dropped.add(lost);
      return found;
    },
    async project(source) {
      if (typeof source.data?.projectId !== "string") throw new Refused("noCopy");
      const localId = await ctx.localId("PROJECT", source.data.projectId);
      const row = (await db.table("projects").get(localId)) as { deletedAt?: number; serverDeleted?: boolean } | undefined;
      if (!row || row.deletedAt !== undefined || row.serverDeleted) throw new Refused("project");
      const scopeId = (await recordByLocal(core, "PROJECT", localId))?.scope;
      const scope = scopeId ? (await readScopes(db)).find((s) => s.scopeId === scopeId) : undefined;
      if (scope && (scope.status !== "ACTIVE" || scope.mode !== "READ_WRITE")) throw new Refused("project");
    },
  };

  const source: Source = {
    type: entry.type,
    localId: entry.localId,
    fields: preservedOf(entry)!,
    data: (entry.data as Record<string, unknown> | undefined) ?? null,
    children: entry.children ?? [],
  };
  const made = await (RECOVERY[entry.type] as Recoverer)(source, help);

  const create = async (type: string, localId: string, fields: Fields, data: unknown) => {
    const adapter = byType.get(type)!;
    // Planned first: a client record's write and read look at its record.
    const record = await ensureRecord(core, type, localId);
    await recordsTable(db).put({ ...record, planned: 1 });
    if ((await adapter.write(ctx, { localId, fields, data, scopeId: "" })) === false) throw new Refused("parent");
  };
  await create(entry.type, made.localId, made.fields, made.data);
  for (const child of made.children ?? []) await create(child.type, child.localId, child.fields, { createdAt: help.now });
  if (!(await byType.get(entry.type)!.read(ctx, made.localId))?.fields) throw new Refused("failed");

  const recoveredAs = { type: entry.type, localId: made.localId, at: ctx.now(), dropped: [...dropped] };
  await recoveryTable(db).put({ ...entry, recoveredAs });
  return { ok: true, type: entry.type, localId: made.localId, dropped: [...dropped] };
}
