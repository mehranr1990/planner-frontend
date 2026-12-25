import type { FocusSummary } from "@/data/domain";
import { RepositoryError } from "@/data/repositories";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { parseDay } from "@/lib/dates/clock-time";
import type { LocalDb, OutboxOp } from "../../db";
import { writeFocus } from "./write";
import type { LocalRepoContext } from "../shared/context";
import type { FocusPlanPart } from "../plan";
import { focusDayTable, timeEntryTable, toTimeEntry, type TimeEntry, type TimeEntryRow } from "./rows";
import { zonedDay } from "./zoned-day";

export { createFocusStorage } from "./storage";
export type { TimeEntry } from "./rows";

/** The API rejects zero-length entries; a cycle skipped at once is not work (same floor as the online adapter). */
export const MIN_ENTRY_MS = 1000;
/** One cycle is minutes; a span beyond a day is a corrupt clock or a bug, refused rather than stored. */
export const MAX_ENTRY_MS = 24 * 60 * 60 * 1000;
/** The Backend's accepted shape of a clientOperationId (kept so a later sync can send opId unchanged). */
const OP_ID = /^[A-Za-z0-9._:-]{8,128}$/;

type SpanInput = { endAt: number; ms: number; opId?: string; timezone?: string; taskId?: string };

function planSpan(span: SpanInput, day: string, cycle: number, ctx: LocalRepoContext, fallbackZone: string): Omit<TimeEntryRow, "id" | "rev" | "updatedAt"> | null {
  if (!Number.isFinite(span.endAt) || !Number.isFinite(span.ms) || span.ms < 0) throw new RepositoryError("invalid", "Bad focus span");
  const ms = Math.round(span.ms);
  if (ms < MIN_ENTRY_MS) return null;
  if (ms > MAX_ENTRY_MS) throw new RepositoryError("invalid", "A focus span cannot be longer than 24 hours");
  const opId = span.opId ?? ctx.newId();
  if (!OP_ID.test(opId)) throw new RepositoryError("invalid", "Bad focus operation id");
  const timezone = span.timezone ?? fallbackZone;
  const endMs = Math.round(span.endAt);
  const startMs = endMs - ms;
  let days: string[];
  try {
    days = [...new Set([zonedDay(startMs, timezone), zonedDay(endMs, timezone)])];
  } catch {
    throw new RepositoryError("invalid", "Bad time zone for a focus span");
  }
  return {
    opId,
    day,
    days,
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(endMs).toISOString(),
    startMs,
    endMs,
    durationMs: ms,
    timezone,
    cycle,
    taskId: span.taskId ?? null,
    source: "focus",
  };
}

/** P15 Focus and time (profile DB; legacy unscoped keys stay recoverable and unassigned). */
export function createFocusPlanPart(db: LocalDb, ctx: LocalRepoContext): FocusPlanPart {
  async function summary(day: string): Promise<FocusSummary> {
    const [entries, row] = await Promise.all([timeEntryTable(db).where("days").equals(day).count(), focusDayTable(db).get(day)]);
    return { sessionsCompleted: entries + (row?.extra ?? 0), cycle: row?.cycle ?? 1 };
  }

  return {
    async focusToday(day) {
      if (parseDay(day) === null) throw new RepositoryError("invalid", `Bad day "${day}"`);
      return summary(day);
    },

    async recordFocusSessions(day, { count, cycle, spans }) {
      if (parseDay(day) === null) throw new RepositoryError("invalid", `Bad day "${day}"`);
      if (!Number.isInteger(count) || count < 1 || !Number.isInteger(cycle) || cycle < 1) throw new RepositoryError("invalid", "Focus sessions need a positive count and cycle");
      if (spans && spans.length !== count) throw new RepositoryError("invalid", "Focus sessions need one span per counted cycle");
      const fallbackZone = getPlannerTimeZone();
      // Validated before the transaction opens: any bad span writes nothing.
      const planned = (spans ?? []).map((span) => planSpan(span as SpanInput, day, cycle, ctx, fallbackZone));
      const now = ctx.clock();
      const ids = planned.map(() => ctx.newId());
      await writeFocus(
        db,
        [timeEntryTable(db), focusDayTable(db), db.table("tasks")],
        async (_tx, emit) => {
          for (const [index, plan] of planned.entries()) {
            if (!plan) continue;
            // Idempotent by opId: a repeat (retry after an uncertain result, reload, second tab) is confirmed as is.
            if (await timeEntryTable(db).where("opId").equals(plan.opId).first()) continue;
            // Read-only link check: a task that is gone leaves the entry unlinked, never refuses it.
            const taskId = plan.taskId && (await db.table("tasks").get(plan.taskId)) ? plan.taskId : null;
            const row: TimeEntryRow = { ...plan, taskId, id: ids[index], rev: 1, updatedAt: now };
            await timeEntryTable(db).add(row);
            emit({ entityType: "timeEntry", entityId: row.id, op: "create", payload: toTimeEntry(row), opId: row.opId } satisfies OutboxOp);
          }
          const current = await focusDayTable(db).get(day);
          const extra = (current?.extra ?? 0) + (spans ? 0 : count);
          await focusDayTable(db).put({ day, cycle, extra, rev: (current?.rev ?? 0) + 1, updatedAt: now });
        },
      );
      return summary(day);
    },
  };
}

/** Time entries of a day (any day they touch) or of a task, oldest first. Read-only. */
export async function listTimeEntries(db: LocalDb, filter: { day?: string; taskId?: string } = {}): Promise<TimeEntry[]> {
  if (filter.day !== undefined && parseDay(filter.day) === null) throw new RepositoryError("invalid", `Bad day "${filter.day}"`);
  const table = timeEntryTable(db);
  const rows = filter.day !== undefined ? await table.where("days").equals(filter.day).toArray() : filter.taskId !== undefined ? await table.where("taskId").equals(filter.taskId).toArray() : await table.toArray();
  return rows
    .filter((row) => filter.taskId === undefined || row.taskId === filter.taskId)
    .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id))
    .map(toTimeEntry);
}

/** Links (or, with null, unlinks) an entry to a task. The task is only read; an unknown one is "not-found". */
export async function linkTimeEntryToTask(db: LocalDb, ctx: LocalRepoContext, entryId: string, taskId: string | null): Promise<TimeEntry> {
  const now = ctx.clock();
  return writeFocus(db, [timeEntryTable(db), db.table("tasks")], async (_tx, emit) => {
    const row = await timeEntryTable(db).get(entryId);
    if (!row) throw new RepositoryError("not-found", "Time entry not found");
    if (taskId !== null && !(await db.table("tasks").get(taskId))) throw new RepositoryError("not-found", "Task not found");
    if (row.taskId === taskId) return toTimeEntry(row);
    const next: TimeEntryRow = { ...row, taskId, rev: row.rev + 1, updatedAt: now };
    await timeEntryTable(db).put(next);
    emit({ entityType: "timeEntry", entityId: row.id, op: "update", baseRev: row.rev, payload: toTimeEntry(next) });
    return toTimeEntry(next);
  });
}
