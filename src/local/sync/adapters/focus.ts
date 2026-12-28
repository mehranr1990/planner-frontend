/*
 * TIME_ENTRY (the recorded focus cycles). Not synced: the cycle number, the count-only sessions (`focusDay`), cycles
 * still waiting to be recorded (`focusPending`). Focus sessions are server-timed (read-only there, no local history
 * table) and focus settings live in the planner-settings cookie, so neither has an adapter.
 */
import { timeEntryTable, type TimeEntryRow } from "../../repos/focus/rows";
import { zonedDay } from "../../repos/focus/zoned-day";
import { tasksTable } from "../../repos/shared/task-rows";
import { joinKey } from "../ctx";
import { recordsTable } from "../tables";
import type { Command, EntityAdapter, Ref } from "../types";

type EntryFields = { startAt: string; endAt: string; timezone: string; taskId: string | null; voided: boolean };
type ServerEntry = { startAt: string; endAt: string; timezone: string; taskId: string | null; state: "RECORDED" | "VOID"; kind?: "MANUAL" | "TRACKED"; clientOperationId?: string | null };

const UNLINKABLE = "The task is closed or repeats: the cloud keeps this time without the task link.";
const TRACKED = "A timer entry cannot be changed by Sync.";

export const timeEntryAdapter: EntityAdapter<EntryFields> = {
  type: "TIME_ENTRY",
  // Before TASK: the server only links a task that is still open, at its current revision.
  order: 25,
  space: "personal",
  tables: ["timeEntry", "tasks", "taskRecurrences", "taskRecurrenceOccurrences"],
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
    let waiting: string | undefined;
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
        // A deleted task has no link to keep; otherwise say so once the time itself is in the cloud.
        if (task && record?.rev) waiting = UNLINKABLE;
      } else requires.push({ type: "TASK", localId: row.taskId });
    }
    if (known?.kind === "TRACKED" && known.taskId !== taskId) waiting = TRACKED;
    return { fields: { startAt: row.startAt, endAt: row.endAt, timezone: row.timezone, taskId, voided: false }, requires, ...(waiting ? { waiting } : {}) };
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
  },
  async remove(ctx, localId) {
    await timeEntryTable(ctx.db).delete(localId);
  },
};
