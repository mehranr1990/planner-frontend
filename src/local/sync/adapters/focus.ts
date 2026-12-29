/*
 * TIME_ENTRY (the recorded focus cycles). The cycle number, a task link the server entry cannot name and the
 * count-only sessions (`focusDay.extra`) travel as CLIENT_RECORD (kinds below). Not synced: cycles still waiting to be
 * recorded (`focusPending`). Focus sessions are server-timed (read-only there, no local history
 * table) and focus settings live in the planner-settings cookie, so neither has an adapter.
 */
import { focusDayTable, timeEntryTable, type TimeEntryRow } from "../../repos/focus/rows";
import { zonedDay } from "../../repos/focus/zoned-day";
import { tasksTable } from "../../repos/shared/task-rows";
import { joinKey } from "../ctx";
import { blankRecord } from "../records";
import type { RecordKind } from "./client-record";
import { agreedOnly, arrived, known, markArrived, recordOf, say, spoken, type NoticedKind } from "./client-record-b";
import { recordsTable } from "../tables";
import type { AdapterCtx, Command, EntityAdapter, Fields, Ref, RecordRow } from "../types";

type EntryFields = { startAt: string; endAt: string; timezone: string; taskId: string | null; voided: boolean };
type ServerEntry = { startAt: string; endAt: string; timezone: string; taskId: string | null; state: "RECORDED" | "VOID"; kind?: "MANUAL" | "TRACKED"; clientOperationId?: string | null };


export const timeEntryAdapter: EntityAdapter<EntryFields> = {
  type: "TIME_ENTRY",
  // Before TASK: the server only links a task that is still open, at its current revision.
  order: 25,
  space: "personal",
  tables: ["timeEntry", "tasks", "taskRecurrences", "taskRecurrenceOccurrences", "syncIds"],
  important: ["startAt", "endAt", "taskId"],
  text: [],
  outbox: { timeEntry: (op) => [op.entityId] },
  async localIdOf(ctx, _serverId, data) {
    const opId = (data as ServerEntry | null)?.clientOperationId;
    return opId ? ((await timeEntryTable(ctx.db).where("opId").equals(opId).first())?.id ?? null) : null;
  },
  merge: async (ctx, from) => void (await timeEntryTable(ctx.db).delete(from)),
  listLocal: async (ctx) => (await timeEntryTable(ctx.db).orderBy("endAt").primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await timeEntryTable(ctx.db).get(localId);
    if (!row) return null;
    const record = await recordsTable(ctx.db).where("localKey").equals(joinKey("TIME_ENTRY", localId)).first();
    const known = (record?.shadow ? record.shadow.data : record?.baseData) as ServerEntry | null | undefined;
    let taskId: string | null = row.taskId ? await ctx.serverId("TASK", row.taskId) : null;
    const requires: Ref[] = [];
    if (row.taskId && known?.taskId !== taskId) {
      const task = await tasksTable(ctx.db).get(row.taskId);
      const server = await recordsTable(ctx.db).where("localKey").equals(joinKey("TASK", row.taskId)).first();
      const repeats = !!task && !!(await ctx.db.table("taskRecurrences").where("taskId").equals(row.taskId).first());
      // The server links only a task that is open or in progress, and no skipped or cancelled occurrence.
      const status = ((server?.shadow?.data ?? server?.baseData) as { status?: string } | null | undefined)?.status;
      const closed = !!status && status !== "OPEN" && status !== "IN_PROGRESS";
      const occurrence = task?.recurrenceOccurrenceId ? await ctx.db.table("taskRecurrenceOccurrences").get(task.recurrenceOccurrenceId) : undefined;
      const skipped = occurrence?.state === "SKIPPED" || occurrence?.state === "CANCELED";
      if (!task || task.scope !== "personal" || repeats || closed || skipped) {
        taskId = null;
      } else requires.push({ type: "TASK", localId: row.taskId });
    }
    // A timer entry of the server is never changed: a different link travels beside it.
    if (known?.kind === "TRACKED") taskId = known.taskId;
    return { fields: { startAt: row.startAt, endAt: row.endAt, timezone: row.timezone, taskId, voided: false }, requires };
  },
  toFields(_ctx, data) {
    const entry = data as ServerEntry;
    return { startAt: entry.startAt, endAt: entry.endAt, timezone: entry.timezone, taskId: entry.taskId, voided: entry.state === "VOID" };
  },
  async command(ctx, { localId, desired, server, serverData }): Promise<Command | null> {
    if ((serverData as ServerEntry | null)?.kind === "TRACKED") return null;
    if (!desired) return server && !server.voided ? { operation: "TIME_ENTRY_DELETE", body: {} } : null;
    if (desired.voided || server?.voided) return null;
    const link = async (taskId: string | null) => (taskId ? { taskId, taskRevision: await ctx.rev("TASK", await ctx.localId("TASK", taskId)) } : { taskId: null });
    if (!server) {
      const row = (await timeEntryTable(ctx.db).get(localId))!;
      return {
        operation: "TIME_ENTRY_CREATE",
        baseRevision: 0,
        body: { startAt: desired.startAt, endAt: desired.endAt, timezone: desired.timezone, clientOperationId: row.opId, ...(desired.taskId ? await link(desired.taskId) : {}) },
      };
    }
    const body = {
      ...(desired.startAt !== server.startAt ? { startAt: desired.startAt } : {}),
      ...(desired.endAt !== server.endAt ? { endAt: desired.endAt } : {}),
      ...(desired.taskId !== server.taskId ? await link(desired.taskId) : {}),
    };
    return Object.keys(body).length ? { operation: "TIME_ENTRY_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    // A voided entry is gone from every list.
    if (fields.voided) return void (await timeEntryTable(ctx.db).delete(localId));
    const entry = data as ServerEntry;
    const stored = await timeEntryTable(ctx.db).get(localId);
    const record = await recordsTable(ctx.db).where("localKey").equals(joinKey("TIME_ENTRY", localId)).first();
    const startMs = Date.parse(fields.startAt);
    const endMs = Date.parse(fields.endAt);
    // A link the server never had stays; one it dropped is dropped.
    const linked = (record?.base as EntryFields | null | undefined)?.taskId;
    const row: TimeEntryRow = {
      cycle: 1,
      ...stored,
      id: localId,
      opId: stored?.opId ?? entry.clientOperationId ?? localId,
      day: stored?.day ?? zonedDay(endMs, fields.timezone),
      days: [...new Set([zonedDay(startMs, fields.timezone), zonedDay(endMs, fields.timezone)])],
      startAt: fields.startAt,
      endAt: fields.endAt,
      startMs,
      endMs,
      durationMs: endMs - startMs,
      timezone: fields.timezone,
      taskId: fields.taskId ? await ctx.localId("TASK", fields.taskId) : linked ? null : (stored?.taskId ?? null),
      source: "focus",
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    };
    await timeEntryTable(ctx.db).put(row);
    if (!stored) await markArrived(ctx, "TIME_ENTRY", localId);
  },
  async remove(ctx, localId) {
    await timeEntryTable(ctx.db).delete(localId);
  },
};

// ── CLIENT_RECORD kinds ──────────────────────────────────────────────────────────────────────────────────────

const ENTRY_SHAPE = ["cycle", "taskId", "projectTask"] as const;

const entryKind: RecordKind = {
  kind: "TIME_ENTRY",
  tables: ["timeEntry", "tasks", "projectTasks", "syncRecords", "syncIds"],
  shape: ENTRY_SHAPE,
  important: [],
  outbox: { timeEntry: (op) => [op.entityId] },
  pristine: async () => true,
  keys: async (ctx) => spoken(ctx, entryKind, (await timeEntryTable(ctx.db).toCollection().primaryKeys()) as string[]),
  key: (ctx, target) => ctx.serverId("TIME_ENTRY", target),
  target: (ctx, key) => ctx.localId("TIME_ENTRY", key),
  async read(ctx, { target, base }) {
    const row = await timeEntryTable(ctx.db).get(target);
    if (!row) return agreedOnly(base);
    const value: Fields = { taskId: null, projectTask: null };
    const requires: Ref[] = [{ type: "TIME_ENTRY", localId: target }];
    if (base || row.cycle !== 1 || !(await arrived(ctx, "TIME_ENTRY", target))) value.cycle = row.cycle;
    const inProject = row.taskId ? await ctx.db.table("projectTasks").get(row.taskId) : undefined;
    if (inProject) {
      value.projectTask = { projectId: await ctx.serverId("PROJECT", (inProject as { projectId: string }).projectId), taskId: await ctx.serverId("PROJECT_TASK", row.taskId!) };
      requires.push({ type: "PROJECT_TASK", localId: row.taskId! });
    } else if (row.taskId && (await ctx.db.table("tasks").get(row.taskId))) {
      const taskId = await ctx.serverId("TASK", row.taskId);
      // Only a link the server entry does not hold itself.
      const server = await known<{ taskId: string | null }>(ctx, "TIME_ENTRY", target);
      value.taskId = server?.taskId === taskId ? null : taskId;
      if (value.taskId) requires.push({ type: "TASK", localId: row.taskId });
    }
    return say(ENTRY_SHAPE, base, value, requires);
  },
  async write(ctx, ref, fields) {
    const { target } = ref;
    const row = await timeEntryTable(ctx.db).get(target);
    if (!row) return false;
    const next = { ...row };
    if (typeof fields.cycle === "number") next.cycle = fields.cycle;
    // A link another device took away: only one the server entry does not hold itself.
    if (!fields.taskId && !fields.projectTask && ref.base && (ref.base.taskId || ref.base.projectTask)) next.taskId = null;
    const link = typeof fields.taskId === "string" ? (["TASK", "tasks", fields.taskId] as const) : fields.projectTask ? (["PROJECT_TASK", "projectTasks", (fields.projectTask as { taskId: string }).taskId] as const) : null;
    if (link) {
      const taskId = await ctx.localId(link[0], link[2]);
      if (!(await ctx.db.table(link[1]).get(taskId))) return false;
      next.taskId = taskId;
    }
    if (next.cycle !== row.cycle || next.taskId !== row.taskId) await timeEntryTable(ctx.db).put({ ...next, rev: row.rev + 1, updatedAt: ctx.now() });
  },
};

/* One record per count-only session of a day, so two devices adding sessions offline both count. */
const COUNT = "FOCUS_COUNT";
const dayTable = (ctx: AdapterCtx) => focusDayTable(ctx.db);
/** Counted on this device: agreed with the server, or named here and on its way (not one still arriving). */
const counted = (record: RecordRow) => !record.deleted && (record.base !== null || (record.rev === 0 && !record.shadow));
const countRecords = async (ctx: AdapterCtx, day: string) =>
  (await recordsTable(ctx.db).where("localKey").startsWith(joinKey("CLIENT_RECORD", `${COUNT}/${day}/`)).toArray()).filter(counted).sort((a, b) => a.localId.localeCompare(b.localId));

async function addCount(ctx: AdapterCtx, day: string, by: number): Promise<void> {
  const row = await dayTable(ctx).get(day);
  const extra = Math.max(0, (row?.extra ?? 0) + by);
  await dayTable(ctx).put({ day, cycle: row?.cycle ?? 1, extra, rev: (row?.rev ?? 0) + 1, updatedAt: ctx.now() });
}

const countKind: NoticedKind = {
  kind: COUNT,
  tables: ["focusDay", "syncRecords", "syncIds"],
  list: true,
  important: [],
  outbox: {},
  pristine: async () => true,
  async allocate(ctx) {
    for (const row of await dayTable(ctx).toArray())
      for (let missing = row.extra - (await countRecords(ctx, row.day)).length; missing > 0; missing--) {
        const localId = `${COUNT}/${row.day}/${crypto.randomUUID()}`;
        await recordsTable(ctx.db).put({ ...blankRecord("CLIENT_RECORD", await ctx.serverId("CLIENT_RECORD", localId), localId), planned: 1 });
      }
  },
  async keys(ctx) {
    const out: string[] = [];
    for (const row of await dayTable(ctx).toArray()) for (const record of await countRecords(ctx, row.day)) out.push(record.localId.slice(COUNT.length + 1));
    return out;
  },
  key: async (_ctx, target) => target,
  target: async (_ctx, key) => key,
  async read(ctx, { target: day, slot, base }) {
    const mine = await recordOf(ctx, "CLIENT_RECORD", `${COUNT}/${day}/${slot}`);
    if (!mine || !counted(mine)) return agreedOnly(base);
    const at = (await countRecords(ctx, day)).findIndex((record) => record.key === mine.key);
    // More records than sessions: one was taken away here.
    if (at >= ((await dayTable(ctx).get(day))?.extra ?? 0)) return base ? { fields: null } : null;
    return { fields: { count: 1 } };
  },
  async write(ctx, { target: day, base }) {
    if (!base) await addCount(ctx, day, 1);
  },
  async remove(ctx, { target: day, base }) {
    if (base) await addCount(ctx, day, -1);
  },
};

export const focusKinds: readonly NoticedKind[] = [entryKind, countKind];
