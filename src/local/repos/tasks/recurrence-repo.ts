import type { Table } from "dexie";
import { RepositoryError } from "@/data/repositories";
import type { EmitOp, LocalDb, OutboxOp } from "../../db";
import { isRecurrenceDefinition, matchesDate, nextDate, recurrenceBatch, type RecurrenceDefinition } from "../../rules/recurrence";
import { makeRepoContext, type LocalRepoContext, type LocalRepoContextOptions } from "../shared/context";
import type { TaskCouplingPart } from "../shared/coupling";
import { putTaskUpdate, tasksTable, toTask } from "../shared/task-rows";
import { writeOrRefuse } from "./write-or-refuse";

/*
 * Recurrence series for the Recurring tasks panel (Backend /task-recurrences). A series is the master task plus a
 * RecurrenceDefinition (rule, local time, zone, dates); occurrences are NOT stored one by one: they are computed
 * from the rule (rules/recurrence.ts) and only user decisions (complete / skip / cancel) are stored as
 * `exceptions` keyed by local date. Every write is one writeAtomic: the series row, the master task flags
 * (`recurring`, `recurrenceSeriesId`) and one outbox op per changed entity.
 *
 * Differences from the live API, on purpose: occurrences carry the MASTER task id (there is no per-occurrence
 * task row locally; online copyMaster makes one, recurrence.service.ts) and "complete" marks the occurrence only, it
 * does not complete the master task. A DST-gap occurrence is SKIPPED / DST_GAP with no task id and no instant, as the
 * Backend stores it. Only ENTIRE_SERIES edits exist because the online RecurrencePanel offers nothing else
 * (SeriesWindow: end date; cancel series; complete / skip / cancel one occurrence); THIS_OCCURRENCE and THIS_AND_FUTURE
 * exist online only for calendar EVENTS (event-dialog.tsx), served by calendar-gap.ts.
 */

export type OccurrenceState = "PENDING" | "DONE" | "SKIPPED" | "CANCELED";
export type OccurrenceReason = "DST_GAP" | "USER_SKIP" | "USER_CANCEL" | "SERIES_CANCELED" | "TASK_DELETED";

export interface OccurrenceException {
  state: Exclude<OccurrenceState, "PENDING">;
  reason: OccurrenceReason | null;
  rev: number;
  updatedAt: number;
}

export interface RecurrenceRow {
  id: string;
  taskId: string;
  rule: RecurrenceDefinition;
  exceptions: Record<string, OccurrenceException>;
  rev: number;
  updatedAt: number;
  createdAt: number;
  /** ISO instant; set when the series was canceled or its master task was deleted. */
  retiredAt: string | null;
  retiredReason: "canceled" | "task-deleted" | null;
}

export interface LocalSeries {
  id: string;
  masterTaskId: string;
  definition: RecurrenceDefinition;
  revision: number;
  createdAt: number;
  updatedAt: number;
  retiredAt: string | null;
}

export interface LocalOccurrence {
  id: string;
  seriesId: string;
  /** The master task; null for a DST-gap occurrence (the Backend makes no task for a time that does not exist). */
  taskId: string | null;
  recurrenceKey: string;
  localDate: string;
  localTime: string;
  timezone: string;
  /** ISO instant; null when the wall time does not exist (DST gap). */
  scheduledAt: string | null;
  state: OccurrenceState;
  reason: OccurrenceReason | null;
  exception: boolean;
  revision: number;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface LocalTaskRecurrences {
  list(query?: { limit?: number; cursor?: string }): Promise<Page<LocalSeries>>;
  get(id: string): Promise<LocalSeries>;
  /** Makes the task the master of a new series (one live series per task). */
  create(input: { taskId: string; definition: RecurrenceDefinition }): Promise<LocalSeries>;
  /** ENTIRE_SERIES edit. */
  updateDefinition(id: string, definition: RecurrenceDefinition, ifRev?: number): Promise<LocalSeries>;
  /** Retires the series and clears the master task's recurrence flags. */
  cancel(id: string, ifRev?: number): Promise<void>;
  listOccurrences(seriesId: string, query?: { limit?: number; cursor?: string }): Promise<Page<LocalOccurrence>>;
  getOccurrence(id: string): Promise<LocalOccurrence>;
  act(id: string, action: "complete" | "skip" | "cancel", ifRev?: number): Promise<LocalOccurrence>;
}

const DEFAULT_LIMIT = 100;
/** Occurrences are listed from this many days back to this many days ahead (an unbounded series has no end). */
export const OCCURRENCE_LOOKBACK_DAYS = 30;
export const OCCURRENCE_HORIZON_DAYS = 90;

export const occurrenceId = (seriesId: string, localDate: string) => `${seriesId}@${localDate}`;

function parseOccurrenceId(id: string): { seriesId: string; localDate: string } | null {
  const at = id.lastIndexOf("@");
  return at > 0 ? { seriesId: id.slice(0, at), localDate: id.slice(at + 1) } : null;
}

function toSeries(row: RecurrenceRow): LocalSeries {
  return { id: row.id, masterTaskId: row.taskId, definition: structuredClone(row.rule), revision: row.rev, createdAt: row.createdAt, updatedAt: row.updatedAt, retiredAt: row.retiredAt };
}

function outboxPayload(row: RecurrenceRow) {
  const { rev: _rev, updatedAt: _updatedAt, ...payload } = structuredClone(row);
  return payload;
}

function occurrenceOf(row: RecurrenceRow, localDate: string, instant: number | null): LocalOccurrence {
  const exception = row.exceptions[localDate];
  const key = `${localDate}T${row.rule.localTime}:00`;
  let state: OccurrenceState = "PENDING";
  let reason: OccurrenceReason | null = null;
  if (exception) ({ state, reason } = exception);
  else if (row.retiredAt) {
    state = "CANCELED";
    reason = row.retiredReason === "task-deleted" ? "TASK_DELETED" : "SERIES_CANCELED";
  } else if (instant === null) {
    state = "SKIPPED";
    reason = "DST_GAP";
  }
  return {
    id: occurrenceId(row.id, localDate),
    seriesId: row.id,
    taskId: instant === null ? null : row.taskId,
    recurrenceKey: key,
    localDate,
    localTime: row.rule.localTime,
    timezone: row.rule.timezone,
    scheduledAt: instant === null ? null : new Date(instant).toISOString(),
    state,
    reason,
    exception: !!exception,
    revision: exception?.rev ?? 1,
  };
}

export function createLocalTaskRecurrences(db: LocalDb, options: LocalRepoContextOptions | LocalRepoContext = {}): LocalTaskRecurrences {
  const ctx = makeRepoContext(options);
  const series = (): Table<RecurrenceRow, string> => db.table("taskRecurrences");
  const tables = () => [series(), tasksTable(db)];

  async function require(id: string): Promise<RecurrenceRow> {
    const row = await series().get(id);
    if (!row) throw new RepositoryError("not-found", `No recurrence series "${id}"`);
    return row;
  }

  function emitSeries(row: RecurrenceRow, before: RecurrenceRow | undefined, emit: EmitOp): void {
    emit({
      entityType: "taskRecurrence",
      entityId: row.id,
      op: before ? "update" : "create",
      ...(before ? { baseRev: before.rev } : {}),
      payload: outboxPayload(row),
    } satisfies OutboxOp);
  }

  function checkRev(row: RecurrenceRow, ifRev: number | undefined): void {
    if (ifRev !== undefined && ifRev !== row.rev) throw new RepositoryError("conflict", `Series "${row.id}" changed (rev ${row.rev})`);
  }

  /** The occurrence of `seriesRow` on `localDate`, or null when the rule does not produce one there. */
  function occurrenceAt(row: RecurrenceRow, localDate: string): LocalOccurrence | null {
    if (!matchesDate(row.rule, localDate)) return null;
    const batch = recurrenceBatch(row.rule, localDate, localDate, 1);
    const candidate = batch.candidates[0];
    return candidate ? occurrenceOf(row, localDate, candidate.instant) : null;
  }

  function page(offsetCursor: string | undefined, limit: number | undefined): { offset: number; limit: number } {
    const offset = offsetCursor ? Number(offsetCursor) : 0;
    if (!Number.isInteger(offset) || offset < 0) throw new RepositoryError("invalid", "Bad cursor");
    return { offset, limit: Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), 100) };
  }

  return {
    async list(query = {}) {
      const rows = (await series().toArray()).sort((a, b) => a.rule.startDate.localeCompare(b.rule.startDate) || (a.id < b.id ? -1 : 1));
      const { offset, limit } = page(query.cursor, query.limit);
      return { items: rows.slice(offset, offset + limit).map(toSeries), nextCursor: offset + limit < rows.length ? String(offset + limit) : null };
    },

    async get(id) {
      return toSeries(await require(id));
    },

    async create(input) {
      if (!isRecurrenceDefinition(input.definition)) throw new RepositoryError("invalid", "Not a recurrence definition");
      const definition: RecurrenceDefinition = { ...structuredClone(input.definition), version: 1 };
      return writeOrRefuse(db, tables(), async (_tx, emit) => {
        const task = await tasksTable(db).get(input.taskId);
        if (!task) throw new RepositoryError("not-found", `No task "${input.taskId}"`);
        if (task.recurrenceSeriesId) {
          const existing = await series().get(task.recurrenceSeriesId);
          if (existing && !existing.retiredAt) throw new RepositoryError("conflict", "The task already repeats");
        }
        const at = ctx.clock();
        const row: RecurrenceRow = { id: ctx.newId(), taskId: task.id, rule: definition, exceptions: {}, rev: 1, updatedAt: at, createdAt: at, retiredAt: null, retiredReason: null };
        await series().add(row);
        emitSeries(row, undefined, emit);
        const next = toTask(task);
        next.recurring = true;
        next.recurrenceSeriesId = row.id;
        await putTaskUpdate(db, task, next, at, emit);
        return toSeries(row);
      });
    },

    async updateDefinition(id, definition, ifRev) {
      if (!isRecurrenceDefinition(definition)) throw new RepositoryError("invalid", "Not a recurrence definition");
      return writeOrRefuse(db, tables(), async (_tx, emit) => {
        const before = await require(id);
        checkRev(before, ifRev);
        if (before.retiredAt) throw new RepositoryError("conflict", "The series was canceled");
        const next: RecurrenceRow = { ...before, rule: { ...structuredClone(definition), version: 1 }, rev: before.rev + 1, updatedAt: ctx.clock() };
        await series().put(next);
        emitSeries(next, before, emit);
        return toSeries(next);
      });
    },

    async cancel(id, ifRev) {
      await writeOrRefuse(db, tables(), async (_tx, emit) => {
        const before = await require(id);
        checkRev(before, ifRev);
        if (before.retiredAt) throw new RepositoryError("conflict", "The series was already canceled");
        const at = ctx.clock();
        const next: RecurrenceRow = { ...before, retiredAt: ctx.now(), retiredReason: "canceled", rev: before.rev + 1, updatedAt: at };
        await series().put(next);
        emitSeries(next, before, emit);
        const task = await tasksTable(db).get(before.taskId);
        if (task?.recurrenceSeriesId === id) {
          const draft = toTask(task);
          delete draft.recurring;
          delete draft.recurrenceSeriesId;
          delete draft.recurrenceOccurrenceId;
          await putTaskUpdate(db, task, draft, at, emit);
        }
      });
    },

    async listOccurrences(seriesId, query = {}) {
      const row = await require(seriesId);
      const { limit } = page(undefined, query.limit);
      const from = row.rule.startDate;
      const windowStart = nextDate(ctx.today(), -OCCURRENCE_LOOKBACK_DAYS);
      const start = query.cursor ?? (windowStart > from ? windowStart : from);
      const through = nextDate(ctx.today(), OCCURRENCE_HORIZON_DAYS);
      const batch = recurrenceBatch(row.rule, start, through, limit);
      return { items: batch.candidates.map((c) => occurrenceOf(row, c.localDate, c.instant)), nextCursor: batch.nextDate };
    },

    async getOccurrence(id) {
      const parsed = parseOccurrenceId(id);
      const row = parsed ? await series().get(parsed.seriesId) : undefined;
      const found = row && parsed ? occurrenceAt(row, parsed.localDate) : null;
      if (!found) throw new RepositoryError("not-found", `No occurrence "${id}"`);
      return found;
    },

    async act(id, action, ifRev) {
      const parsed = parseOccurrenceId(id);
      return writeOrRefuse(db, tables(), async (_tx, emit) => {
        const before = parsed ? await series().get(parsed.seriesId) : undefined;
        const current = before && parsed ? occurrenceAt(before, parsed.localDate) : null;
        if (!before || !parsed || !current) throw new RepositoryError("not-found", `No occurrence "${id}"`);
        if (ifRev !== undefined && ifRev !== current.revision) throw new RepositoryError("conflict", "The occurrence changed");
        if (current.state !== "PENDING") throw new RepositoryError("conflict", "Only a pending occurrence can be changed");
        const at = ctx.clock();
        const state = action === "complete" ? "DONE" : action === "skip" ? "SKIPPED" : "CANCELED";
        const reason = action === "skip" ? "USER_SKIP" : action === "cancel" ? "USER_CANCEL" : null;
        const next: RecurrenceRow = {
          ...before,
          exceptions: { ...before.exceptions, [parsed.localDate]: { state, reason, rev: current.revision + 1, updatedAt: at } },
          rev: before.rev + 1,
          updatedAt: at,
        };
        await series().put(next);
        emitSeries(next, before, emit);
        return occurrenceAt(next, parsed.localDate)!;
      });
    },
  };
}

/**
 * Task coupling (compose it after the blocks and goals parts in create.ts): deleting a task retires its series,
 * restoring the task (undo) revives a series that was retired by that delete. Cheap on every other task write.
 */
export function createRecurrenceCoupling(db: LocalDb): TaskCouplingPart {
  const series = (): Table<RecurrenceRow, string> => db.table("taskRecurrences");
  return {
    tableNames: ["taskRecurrences"],
    async afterTaskWrite({ changes, now, emit, snapshot }) {
      for (const change of changes) {
        const deleted = change.after === null && change.before !== null;
        const restored = change.before === null && change.after !== null && snapshot !== undefined;
        if (!deleted && !restored) continue;
        const taskId = (deleted ? change.before : change.after)!.id;
        for (const before of await series().where("taskId").equals(taskId).toArray()) {
          if (deleted ? before.retiredAt : before.retiredReason !== "task-deleted") continue;
          const next: RecurrenceRow = deleted
            ? { ...before, retiredAt: new Date(now).toISOString(), retiredReason: "task-deleted", rev: before.rev + 1, updatedAt: now }
            : { ...before, retiredAt: null, retiredReason: null, rev: before.rev + 1, updatedAt: now };
          await series().put(next);
          emit({ entityType: "taskRecurrence", entityId: next.id, op: "update", baseRev: before.rev, payload: outboxPayload(next) });
        }
      }
    },
  };
}
