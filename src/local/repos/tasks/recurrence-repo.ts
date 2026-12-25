import type { Table } from "dexie";
import type { Task } from "@/data/domain";
import { RepositoryError } from "@/data/repositories";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { EmitOp, LocalDb, OutboxOp } from "../../db";
import { isRecurrenceDefinition, matchesDate, nextDate, recurrenceBatch, resolveRecurrenceInstant, type RecurrenceDefinition } from "../../rules/recurrence";
import { makeRepoContext, type LocalRepoContext, type LocalRepoContextOptions } from "../shared/context";
import type { TaskCouplingPart } from "../shared/coupling";
import { putTaskCreate, putTaskUpdate, toTask, type TaskRow, type TombstoneRow } from "../shared/task-rows";
import { pushActivity } from "./activity";
import { occurrenceId, occurrenceTaskId } from "./recurrence-markers";
import { writeOrRefuse } from "./write-or-refuse";

export { isHiddenRecurrenceMaster, isRecurrenceOccurrenceTask, occurrenceId, occurrenceTaskId, parseOccurrenceId } from "./recurrence-markers";

/*
 * Recurring tasks, same meaning as online (Backend tasks/application/recurrence.service.ts):
 * a series = a hidden MASTER task + a RecurrenceDefinition; every occurrence is an INDEPENDENT task with a stable id,
 * copied from the master (`copyMaster`: title, description, priority, energy, context, labels, checklist as new undone
 * items; date = the occurrence day, deadline = that day, no time/duration) and tied to its series by a mapping row
 * `taskRecurrenceOccurrences` keyed `${seriesId}@${localDate}` (Backend TaskOccurrence, unique per recurrenceKey).
 *
 * Materialisation = the Backend `catchUp`, run client-side like the online adapter (api-tasks-repository.ts:58,241:
 * through today + 7 days, from `scannedThrough` or startDate). It is one idempotent function that runs INSIDE the
 * writing transaction: it reads the mapping row, then `add()`s task + mapping, so a second tab / re-run / refresh finds
 * the row and writes nothing (IndexedDB serialises read-write transactions over the same stores). DST-gap days get a
 * mapping row (SKIPPED / DST_GAP) and no task, as the Backend. The first scan of a series looks back 30 days only
 * (the Backend scans from startDate; unbounded local catch-up of a years-old legacy series would flood the list).
 *
 * Occurrence state follows the task (Backend updateTask sync): task done -> DONE, reopened -> PENDING, deleted ->
 * CANCELED/TASK_DELETED (undo revives it), a content/schedule edit of a pending occurrence -> exception. That sync
 * runs in the task coupling below (the same transaction as the Tasks-screen write); complete / skip / cancel from the
 * panel are one transaction here. Local TaskStatus has no "canceled": a skipped / cancelled / series-removed
 * occurrence task is DELETED (row + tombstone + task delete op, block follow through `options.coupling`) and its
 * mapping row keeps the decision; completed or edited occurrence tasks are never removed by a series edit / cancel.
 *
 * Differences from online, on purpose: only ENTIRE_SERIES edits exist (the online RecurrencePanel offers nothing else;
 * THIS_OCCURRENCE / THIS_AND_FUTURE are calendar-event features); series cancel keeps an edited pending occurrence
 * instead of cancelling it (owner rule: an edited task is never removed); the series master keeps its flags forever.
 */

export type OccurrenceState = "PENDING" | "DONE" | "SKIPPED" | "CANCELED";
export type OccurrenceReason = "DST_GAP" | "USER_SKIP" | "USER_CANCEL" | "SERIES_CANCELED" | "SERIES_EDIT" | "TASK_DELETED";

/** Round-2 storage of a user decision on the series row; kept after conversion (never deleted) until verified. */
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
  /** LEGACY (round 2): decisions by local date. Converted into occurrence rows + tasks; never deleted. */
  exceptions: Record<string, OccurrenceException>;
  rev: number;
  updatedAt: number;
  createdAt: number;
  /** ISO instant; set when the series was canceled or its master task was deleted. */
  retiredAt: string | null;
  retiredReason: "canceled" | "task-deleted" | null;
  /** Local cache (no rev bump, no outbox op, like the Backend): last local date examined by materialisation. */
  scannedThrough?: string | null;
  /** Epoch ms when the legacy `exceptions` were converted and verified. */
  legacyConvertedAt?: number;
}

/** The mapping row: one per (series, local date); primary key `${seriesId}@${localDate}`. */
export interface OccurrenceRow {
  id: string;
  seriesId: string;
  localDate: string;
  localTime: string;
  timezone: string;
  /** The occurrence task (stable id). null = DST gap, or a legacy decision that never had a task. */
  taskId: string | null;
  /** ISO instant; null = the wall time does not exist (DST gap). */
  scheduledAt: string | null;
  state: OccurrenceState;
  reason: OccurrenceReason | null;
  /** The user edited this pending occurrence: entire-series edits leave it alone. */
  exception: boolean;
  rev: number;
  updatedAt: number;
  createdAt: number;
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
  /** The occurrence task; null for a DST-gap day and once the task was removed (skip / cancel / series cancel). */
  taskId: string | null;
  recurrenceKey: string;
  localDate: string;
  localTime: string;
  timezone: string;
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
  /** Makes the task the master of a new series and materialises its first occurrences (one transaction). */
  create(input: { taskId: string; definition: RecurrenceDefinition }): Promise<LocalSeries>;
  /** ENTIRE_SERIES edit: un-actioned future occurrences follow the new rule, then the window is re-materialised. */
  updateDefinition(id: string, definition: RecurrenceDefinition, ifRev?: number): Promise<LocalSeries>;
  /** Retires the series and removes its un-actioned, un-edited pending occurrence tasks. */
  cancel(id: string, ifRev?: number): Promise<void>;
  /** Stored occurrences, ascending by local date; cursor = a local date (inclusive). */
  listOccurrences(seriesId: string, query?: { limit?: number; cursor?: string }): Promise<Page<LocalOccurrence>>;
  getOccurrence(id: string): Promise<LocalOccurrence>;
  /** complete = the occurrence task is completed; skip / cancel = it is removed. All in one transaction. */
  act(id: string, action: "complete" | "skip" | "cancel", ifRev?: number): Promise<LocalOccurrence>;
  /** Idempotent catch-up of one series (also converts its legacy exceptions); returns the number of tasks created. */
  materialise(seriesId: string): Promise<number>;
  /** `materialise` for every series: call once per profile open (and when the planner day changes). */
  materialiseAll(): Promise<number>;
}

export interface LocalTaskRecurrencesOptions extends LocalRepoContextOptions {
  /** Block-follow and goal parts of the task coupling WITHOUT the recurrence part (removing / completing a task moves its block). */
  coupling?: TaskCouplingPart;
}

const DEFAULT_LIMIT = 100;
/** Occurrences are materialised through today + this many days (online CATCH_UP_DAYS, api-tasks-repository.ts:58). */
export const OCCURRENCE_HORIZON_DAYS = 7;
/** First scan of a series looks back this many days at most. */
export const OCCURRENCE_LOOKBACK_DAYS = 30;

interface Kit {
  db: LocalDb;
  ctx: LocalRepoContext;
  coupling: TaskCouplingPart | undefined;
}

const seriesTable = (db: LocalDb): Table<RecurrenceRow, string> => db.table("taskRecurrences");
const occurrenceTable = (db: LocalDb): Table<OccurrenceRow, string> => db.table("taskRecurrenceOccurrences");
const taskTable = (db: LocalDb): Table<TaskRow, string> => db.table("tasks");
const tombstoneTable = (db: LocalDb): Table<TombstoneRow, string> => db.table("tombstones");

const transactionTables = (kit: Kit): Table[] => [
  seriesTable(kit.db),
  occurrenceTable(kit.db),
  taskTable(kit.db),
  tombstoneTable(kit.db),
  ...(kit.coupling?.tableNames ?? []).map((name) => kit.db.table(name)),
];

export const RECURRENCE_TABLE_NAMES = ["taskRecurrences", "taskRecurrenceOccurrences"] as const;

function toSeries(row: RecurrenceRow): LocalSeries {
  return { id: row.id, masterTaskId: row.taskId, definition: structuredClone(row.rule), revision: row.rev, createdAt: row.createdAt, updatedAt: row.updatedAt, retiredAt: row.retiredAt };
}

function toOccurrence(row: OccurrenceRow): LocalOccurrence {
  return {
    id: row.id,
    seriesId: row.seriesId,
    taskId: row.state === "PENDING" || row.state === "DONE" ? row.taskId : null,
    recurrenceKey: `${row.localDate}T${row.localTime}:00`,
    localDate: row.localDate,
    localTime: row.localTime,
    timezone: row.timezone,
    scheduledAt: row.scheduledAt,
    state: row.state,
    reason: row.reason,
    exception: row.exception,
    revision: row.rev,
  };
}

/** Outbox payload of a series: the definition and lifecycle, no local caches and no legacy exceptions. */
function seriesPayload(row: RecurrenceRow) {
  return { id: row.id, taskId: row.taskId, rule: structuredClone(row.rule), createdAt: row.createdAt, retiredAt: row.retiredAt, retiredReason: row.retiredReason };
}

function occurrencePayload(row: OccurrenceRow) {
  const { rev: _rev, updatedAt: _updatedAt, ...payload } = row;
  return payload;
}

function emitSeries(row: RecurrenceRow, before: RecurrenceRow | undefined, emit: EmitOp): void {
  emit({ entityType: "taskRecurrence", entityId: row.id, op: before ? "update" : "create", ...(before ? { baseRev: before.rev } : {}), payload: seriesPayload(row) } satisfies OutboxOp);
}

function emitOccurrence(row: OccurrenceRow, before: OccurrenceRow | undefined, emit: EmitOp): void {
  emit({ entityType: "taskRecurrenceOccurrence", entityId: row.id, op: before ? "update" : "create", ...(before ? { baseRev: before.rev } : {}), payload: occurrencePayload(row) } satisfies OutboxOp);
}

/** Active = not retired and repeating after this day (endDate is inclusive), like the online `repeatsAfter`. */
const repeatsAfter = (def: RecurrenceDefinition, retired: boolean, localDate: string) => !retired && (def.endDate === null || def.endDate > localDate);

const instantOf = (def: RecurrenceDefinition, localDate: string): number | null => resolveRecurrenceInstant(`${localDate}T${def.localTime}:00`, def.timezone);

async function putOccurrence(kit: Kit, before: OccurrenceRow, patch: Partial<OccurrenceRow>, now: number, emit: EmitOp): Promise<OccurrenceRow> {
  const next: OccurrenceRow = { ...before, ...patch, rev: before.rev + 1, updatedAt: now };
  await occurrenceTable(kit.db).put(next);
  emitOccurrence(next, before, emit);
  return next;
}

/** Backend `copyMaster` as a Task: the independent task of one occurrence. */
function buildOccurrenceTask(master: Task, seriesId: string, localDate: string, createdAt: string, recurring: boolean): Task {
  const id = occurrenceTaskId(seriesId, localDate);
  const task: Task = {
    id,
    title: master.title,
    scope: "personal",
    priority: master.priority,
    energy: master.energy,
    context: master.context ?? null,
    durationMinutes: null,
    date: localDate,
    time: null,
    deadline: localDate,
    status: "open",
    createdAt,
    recurrenceSeriesId: seriesId,
    recurrenceOccurrenceId: occurrenceId(seriesId, localDate),
  };
  if (recurring) task.recurring = true;
  if (master.description) task.description = master.description;
  if (master.labels?.length) task.labels = [...master.labels];
  if (master.labelDetails?.length) task.labelDetails = structuredClone(master.labelDetails);
  if (master.checklist?.length) {
    task.checklist = master.checklist.map((item, index) => ({ id: `${id}:c${index}`, title: item.title, done: false }));
    task.subtasks = { done: 0, total: task.checklist.length };
  }
  return task;
}

/** Deletes task rows with tombstones and delete ops, then lets the other task-coupling parts (blocks, goals) follow. */
async function removeTasks(kit: Kit, ids: readonly string[], now: number, emit: EmitOp): Promise<void> {
  const rows = (await taskTable(kit.db).bulkGet([...ids])).filter((row): row is TaskRow => row !== undefined);
  if (rows.length === 0) return;
  await taskTable(kit.db).bulkDelete(rows.map((row) => row.id));
  await tombstoneTable(kit.db).bulkPut(rows.map((row) => ({ id: row.id, entityType: "task" as const, deletedAt: now, updatedAt: now, rev: row.rev })));
  for (const row of rows) emit({ entityType: "task", entityId: row.id, op: "delete", baseRev: row.rev, payload: { id: row.id } } satisfies OutboxOp);
  await kit.coupling?.afterTaskWrite?.({ db: kit.db, changes: rows.map((before) => ({ before, after: null })), now, emit });
}

/** Round-2 `exceptions` -> mapping rows (+ done tasks). Per date idempotent: a date that has a mapping row is not touched. */
async function convertLegacy(kit: Kit, row: RecurrenceRow, master: TaskRow | undefined, now: number, emit: EmitOp): Promise<RecurrenceRow> {
  const entries = Object.entries(row.exceptions ?? {});
  if (entries.length === 0 || row.legacyConvertedAt !== undefined) return row;
  const instant = kit.ctx.now();
  for (const [localDate, exception] of entries.sort(([a], [b]) => (a < b ? -1 : 1))) {
    const id = occurrenceId(row.id, localDate);
    if (await occurrenceTable(kit.db).get(id)) continue;
    const at = instantOf(row.rule, localDate);
    let taskId: string | null = null;
    if (exception.state === "DONE" && master) {
      // A completed round-2 occurrence becomes a completed task (it only ever existed as a decision on the master).
      const task = buildOccurrenceTask(toTask(master), row.id, localDate, instant, false);
      const completedAt = new Date(exception.updatedAt).toISOString();
      task.status = "done";
      task.completedAt = completedAt;
      pushActivity(task, { kind: "completed" }, completedAt, `a-${task.id}-completed`);
      if (!(await taskTable(kit.db).get(task.id))) await putTaskCreate(kit.db, task, now, emit);
      taskId = task.id;
    }
    const mapping: OccurrenceRow = {
      id,
      seriesId: row.id,
      localDate,
      localTime: row.rule.localTime,
      timezone: row.rule.timezone,
      taskId,
      scheduledAt: at === null ? null : new Date(at).toISOString(),
      state: exception.state,
      reason: exception.reason,
      exception: true,
      rev: 1,
      updatedAt: now,
      createdAt: now,
    };
    await occurrenceTable(kit.db).add(mapping);
    emitOccurrence(mapping, undefined, emit);
  }
  // Verify before the marker: every legacy decision must exist with the same state, or the whole transaction rolls back.
  for (const [localDate, exception] of entries) {
    const stored = await occurrenceTable(kit.db).get(occurrenceId(row.id, localDate));
    if (!stored || stored.state !== exception.state) throw new Error(`Legacy occurrence ${localDate} of series ${row.id} was not converted`);
  }
  return { ...row, legacyConvertedAt: now };
}

/**
 * The Backend `catchUp`, idempotent, INSIDE the caller's transaction (tables: transactionTables). Returns the number of
 * tasks created. Reads the series fresh; touches no row that already has a mapping.
 */
async function materialiseInTx(kit: Kit, seriesId: string, now: number, emit: EmitOp): Promise<number> {
  const stored = await seriesTable(kit.db).get(seriesId);
  if (!stored) return 0;
  const master = await taskTable(kit.db).get(stored.taskId);
  let row = await convertLegacy(kit, stored, master, now, emit);
  let created = 0;
  if (!row.retiredAt && master) {
    const def = row.rule;
    const today = kit.ctx.today();
    const horizon = nextDate(today, OCCURRENCE_HORIZON_DAYS);
    const through = def.endDate !== null && def.endDate < horizon ? def.endDate : horizon;
    const lookback = nextDate(today, -OCCURRENCE_LOOKBACK_DAYS);
    const first = def.startDate > lookback ? def.startDate : lookback;
    const from = row.scannedThrough ? nextDate(row.scannedThrough) : first;
    let cursor: string | null = from;
    while (cursor && cursor <= through) {
      const batch = recurrenceBatch(def, cursor, through, 366);
      for (const candidate of batch.candidates) {
        const id = occurrenceId(row.id, candidate.localDate);
        if (await occurrenceTable(kit.db).get(id)) continue;
        const base = { id, seriesId: row.id, localDate: candidate.localDate, localTime: def.localTime, timezone: def.timezone, exception: false, rev: 1, updatedAt: now, createdAt: now };
        if (candidate.instant === null) {
          const gap: OccurrenceRow = { ...base, taskId: null, scheduledAt: null, state: "SKIPPED", reason: "DST_GAP" };
          await occurrenceTable(kit.db).add(gap);
          emitOccurrence(gap, undefined, emit);
          continue;
        }
        const taskId = occurrenceTaskId(row.id, candidate.localDate);
        const scheduledAt = new Date(candidate.instant).toISOString();
        let mapping: OccurrenceRow;
        const existing = await taskTable(kit.db).get(taskId);
        if (existing) {
          // A task with this stable id but no mapping row (never produced by this code): adopt it, never duplicate it.
          mapping = { ...base, taskId, scheduledAt, state: existing.status === "done" ? "DONE" : "PENDING", reason: null };
        } else if (await tombstoneTable(kit.db).get(taskId)) {
          mapping = { ...base, taskId, scheduledAt, state: "CANCELED", reason: "TASK_DELETED" };
        } else {
          await putTaskCreate(kit.db, buildOccurrenceTask(toTask(master), row.id, candidate.localDate, kit.ctx.now(), true), now, emit);
          created += 1;
          mapping = { ...base, taskId, scheduledAt, state: "PENDING", reason: null };
        }
        await occurrenceTable(kit.db).add(mapping);
        emitOccurrence(mapping, undefined, emit);
      }
      cursor = batch.nextDate;
    }
    if (from <= through && row.scannedThrough !== through) row = { ...row, scannedThrough: through };
  }
  if (row !== stored && (row.legacyConvertedAt !== stored.legacyConvertedAt || row.scannedThrough !== stored.scannedThrough)) await seriesTable(kit.db).put(row);
  return created;
}

/**
 * Entire-series reconciliation after the definition changed or the series was canceled: un-actioned, un-edited
 * pending occurrences that no longer belong are removed (CANCELED SERIES_EDIT / SERIES_CANCELED) or skipped (DST gap);
 * the others follow the new wall time; the `recurring` flag of kept open occurrence tasks is kept in step.
 * Done / edited occurrence tasks are never removed. One write and one op per entity.
 */
async function reconcileSeries(kit: Kit, row: RecurrenceRow, mode: "edit" | "cancel", now: number, emit: EmitOp): Promise<void> {
  const mappings = await occurrenceTable(kit.db).where("seriesId").equals(row.id).toArray();
  const retired = row.retiredAt !== null;
  const removals: { mapping: OccurrenceRow; patch: Partial<OccurrenceRow> }[] = [];
  for (const mapping of mappings) {
    if (mapping.state !== "PENDING") continue;
    if (!mapping.exception) {
      if (mode === "cancel") {
        removals.push({ mapping, patch: { state: "CANCELED", reason: "SERIES_CANCELED" } });
        continue;
      }
      if (!matchesDate(row.rule, mapping.localDate)) {
        removals.push({ mapping, patch: { state: "CANCELED", reason: "SERIES_EDIT" } });
        continue;
      }
      const instant = instantOf(row.rule, mapping.localDate);
      if (instant === null) {
        removals.push({ mapping, patch: { state: "SKIPPED", reason: "DST_GAP", scheduledAt: null, localTime: row.rule.localTime, timezone: row.rule.timezone } });
        continue;
      }
      const scheduledAt = new Date(instant).toISOString();
      if (mapping.scheduledAt !== scheduledAt || mapping.localTime !== row.rule.localTime || mapping.timezone !== row.rule.timezone) {
        await putOccurrence(kit, mapping, { scheduledAt, localTime: row.rule.localTime, timezone: row.rule.timezone }, now, emit);
      }
    }
    // Kept (edited, or still matching): its repeat flag follows the series.
    if (mapping.taskId) {
      const task = await taskTable(kit.db).get(mapping.taskId);
      const want = repeatsAfter(row.rule, retired, mapping.localDate);
      if (task && (task.recurring === true) !== want) {
        const next = toTask(task);
        if (want) next.recurring = true;
        else delete next.recurring;
        await putTaskUpdate(kit.db, task, next, now, emit);
      }
    }
  }
  if (removals.length === 0) return;
  await removeTasks(kit, removals.flatMap(({ mapping }) => (mapping.taskId ? [mapping.taskId] : [])), now, emit);
  for (const { mapping, patch } of removals) await putOccurrence(kit, mapping, patch, now, emit);
}

/** Inside a transaction: ENTIRE_SERIES edit (rule replaced, rev + 1, one series op), reconcile, re-materialise. */
async function editDefinitionInTx(kit: Kit, before: RecurrenceRow, definition: RecurrenceDefinition, now: number, emit: EmitOp): Promise<RecurrenceRow> {
  const next: RecurrenceRow = { ...before, rule: { ...structuredClone(definition), version: 1 }, scannedThrough: null, rev: before.rev + 1, updatedAt: now };
  await seriesTable(kit.db).put(next);
  emitSeries(next, before, emit);
  await reconcileSeries(kit, next, "edit", now, emit);
  await materialiseInTx(kit, next.id, now, emit);
  return (await seriesTable(kit.db).get(next.id))!;
}

/** Inside a transaction: a new series on `task` (the master), the master flags, and the first occurrences. */
async function startSeriesInTx(kit: Kit, task: TaskRow, definition: RecurrenceDefinition, now: number, emit: EmitOp): Promise<RecurrenceRow> {
  const row: RecurrenceRow = { id: kit.ctx.newId(), taskId: task.id, rule: definition, exceptions: {}, rev: 1, updatedAt: now, createdAt: now, retiredAt: null, retiredReason: null };
  await seriesTable(kit.db).add(row);
  emitSeries(row, undefined, emit);
  const next = toTask(task);
  next.recurring = true;
  next.recurrenceSeriesId = row.id;
  delete next.recurrenceOccurrenceId;
  await putTaskUpdate(kit.db, task, next, now, emit);
  await materialiseInTx(kit, row.id, now, emit);
  return (await seriesTable(kit.db).get(row.id))!;
}

export function createLocalTaskRecurrences(db: LocalDb, options: LocalTaskRecurrencesOptions | LocalRepoContext = {}): LocalTaskRecurrences {
  const ctx = makeRepoContext(options);
  const kit: Kit = { db, ctx, coupling: (options as LocalTaskRecurrencesOptions).coupling };

  async function require(id: string): Promise<RecurrenceRow> {
    const row = await seriesTable(db).get(id);
    if (!row) throw new RepositoryError("not-found", `No recurrence series "${id}"`);
    return row;
  }

  function checkRev(row: { rev: number; id: string }, ifRev: number | undefined): void {
    if (ifRev !== undefined && ifRev !== row.rev) throw new RepositoryError("conflict", `"${row.id}" changed (rev ${row.rev})`);
  }

  function page(offsetCursor: string | undefined, limit: number | undefined): { offset: number; limit: number } {
    const offset = offsetCursor ? Number(offsetCursor) : 0;
    if (!Number.isInteger(offset) || offset < 0) throw new RepositoryError("invalid", "Bad cursor");
    return { offset, limit: Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), 100) };
  }

  const materialiseOne = (seriesId: string) =>
    writeOrRefuse(db, transactionTables(kit), async (_tx, emit) => materialiseInTx(kit, seriesId, ctx.clock(), emit));

  return {
    async list(query = {}) {
      const rows = (await seriesTable(db).toArray()).sort((a, b) => a.rule.startDate.localeCompare(b.rule.startDate) || (a.id < b.id ? -1 : 1));
      const { offset, limit } = page(query.cursor, query.limit);
      return { items: rows.slice(offset, offset + limit).map(toSeries), nextCursor: offset + limit < rows.length ? String(offset + limit) : null };
    },

    async get(id) {
      return toSeries(await require(id));
    },

    async create(input) {
      if (!isRecurrenceDefinition(input.definition)) throw new RepositoryError("invalid", "Not a recurrence definition");
      const definition: RecurrenceDefinition = { ...structuredClone(input.definition), version: 1 };
      return writeOrRefuse(db, transactionTables(kit), async (_tx, emit) => {
        const task = await taskTable(db).get(input.taskId);
        if (!task) throw new RepositoryError("not-found", `No task "${input.taskId}"`);
        // P16: a Project task projection is owned by its ProjectTask and never becomes a recurrence master.
        if (task.scope !== undefined && task.scope !== "personal") throw new RepositoryError("invalid", "Only a Personal task can repeat");
        // Backend requireMasterCandidate: open, not already an occurrence or a master (retired or not).
        if (task.recurrenceOccurrenceId) throw new RepositoryError("conflict", "The task is already part of a series");
        if (task.recurrenceSeriesId) throw new RepositoryError("conflict", "The task already repeats");
        if (task.status !== "open") throw new RepositoryError("conflict", "Only an open task can repeat");
        return toSeries(await startSeriesInTx(kit, task, definition, ctx.clock(), emit));
      });
    },

    async updateDefinition(id, definition, ifRev) {
      if (!isRecurrenceDefinition(definition)) throw new RepositoryError("invalid", "Not a recurrence definition");
      return writeOrRefuse(db, transactionTables(kit), async (_tx, emit) => {
        const before = await require(id);
        checkRev(before, ifRev);
        if (before.retiredAt) throw new RepositoryError("conflict", "The series was canceled");
        return toSeries(await editDefinitionInTx(kit, before, definition, ctx.clock(), emit));
      });
    },

    async cancel(id, ifRev) {
      await writeOrRefuse(db, transactionTables(kit), async (_tx, emit) => {
        const before = await require(id);
        checkRev(before, ifRev);
        if (before.retiredAt) throw new RepositoryError("conflict", "The series was already canceled");
        const at = ctx.clock();
        const next: RecurrenceRow = { ...before, retiredAt: ctx.now(), retiredReason: "canceled", rev: before.rev + 1, updatedAt: at };
        await seriesTable(db).put(next);
        emitSeries(next, before, emit);
        // The master keeps its flags (online the master stays a master after cancel: no second series, never listed).
        await reconcileSeries(kit, next, "cancel", at, emit);
      });
    },

    async listOccurrences(seriesId, query = {}) {
      await require(seriesId);
      const { limit } = page(undefined, query.limit);
      const rows = (await occurrenceTable(db).where("seriesId").equals(seriesId).toArray()).sort((a, b) => (a.localDate < b.localDate ? -1 : a.localDate > b.localDate ? 1 : 0));
      const start = query.cursor ? rows.findIndex((row) => row.localDate >= query.cursor!) : 0;
      if (start < 0) return { items: [], nextCursor: null };
      const slice = rows.slice(start, start + limit);
      const next = rows[start + limit];
      return { items: slice.map(toOccurrence), nextCursor: next ? next.localDate : null };
    },

    async getOccurrence(id) {
      const row = await occurrenceTable(db).get(id);
      if (!row) throw new RepositoryError("not-found", `No occurrence "${id}"`);
      return toOccurrence(row);
    },

    async act(id, action, ifRev) {
      return writeOrRefuse(db, transactionTables(kit), async (_tx, emit) => {
        const mapping = await occurrenceTable(db).get(id);
        if (!mapping) throw new RepositoryError("not-found", `No occurrence "${id}"`);
        checkRev(mapping, ifRev);
        if (mapping.state !== "PENDING" || !mapping.taskId) throw new RepositoryError("conflict", "Only a pending occurrence can be changed");
        const task = await taskTable(db).get(mapping.taskId);
        if (!task) throw new RepositoryError("conflict", "The occurrence task is gone");
        const at = ctx.clock();
        if (action === "complete") {
          const next = toTask(task);
          const instant = ctx.now();
          pushActivity(next, { kind: "completed" }, instant, ctx.newId());
          next.status = "done";
          next.completedAt = instant;
          const saved = await putTaskUpdate(db, task, next, at, emit);
          await putOccurrence(kit, mapping, { state: "DONE", reason: null }, at, emit);
          await kit.coupling?.afterTaskWrite?.({ db, changes: [{ before: task, after: saved }], now: at, emit });
        } else {
          await removeTasks(kit, [mapping.taskId], at, emit);
          await putOccurrence(kit, mapping, action === "skip" ? { state: "SKIPPED", reason: "USER_SKIP" } : { state: "CANCELED", reason: "USER_CANCEL" }, at, emit);
        }
        return toOccurrence((await occurrenceTable(db).get(id))!);
      });
    },

    materialise: materialiseOne,

    async materialiseAll() {
      let created = 0;
      for (const row of await seriesTable(db).toArray()) {
        // Retired series only need their legacy decisions converted.
        if (row.retiredAt && (row.legacyConvertedAt !== undefined || Object.keys(row.exceptions ?? {}).length === 0)) continue;
        created += await materialiseOne(row.id);
      }
      return created;
    },
  };
}

export interface RecurrenceCouplingOptions extends LocalRepoContextOptions {
  /** Block-follow and goal parts (without this recurrence part), so tasks removed by a series change take their blocks along. */
  coupling?: TaskCouplingPart;
}

/** Fields whose change by the user makes a pending occurrence an "exception" (entire-series edits then leave it alone). */
const EDIT_FIELDS = ["title", "date", "time", "durationMinutes", "priority", "energy", "context", "description", "deadline", "labels", "labelDetails", "checklist", "notes", "area", "category", "goalId"] as const;

function userEdited(before: TaskRow, after: TaskRow): boolean {
  return EDIT_FIELDS.some((field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null));
}

/**
 * Task coupling (composed after the blocks and goals parts in create.ts). Runs inside the task transaction:
 *  - occurrence task done / reopened / deleted / restored / edited -> its mapping row follows (Backend updateTask sync);
 *    turning "Repeat" off on an occurrence ends the series on that occurrence's day (online `stopRepeating`), turning it
 *    on is refused (online "Already part of a series");
 *  - turning "Repeat" on (create, or an edit of the flag) on a plain task starts a WEEKLY series from the task's day
 *    (or today) like online `startRepeating` and materialises its first occurrences in the same transaction;
 *  - deleting a master retires its series, restoring it revives a series retired by that delete.
 * Cheap on every other task write.
 */
export function createRecurrenceCoupling(db: LocalDb, options: RecurrenceCouplingOptions | LocalRepoContext = {}): TaskCouplingPart {
  const ctx = makeRepoContext(options);
  const kit: Kit = { db, ctx, coupling: (options as RecurrenceCouplingOptions).coupling };
  return {
    tableNames: [...RECURRENCE_TABLE_NAMES, ...(kit.coupling?.tableNames ?? [])],
    async afterTaskWrite({ changes, now, emit, snapshot }) {
      for (const change of changes) {
        const { before, after } = change;
        if (after && !snapshot) {
          if (after.recurrenceOccurrenceId) {
            if (before) await followOccurrenceTask(before, after, now, emit);
            continue;
          }
          const wasOn = before?.recurring === true;
          const isOn = after.recurring === true;
          if (isOn && !wasOn && !after.recurrenceSeriesId) {
            if (after.status !== "open") throw new RepositoryError("conflict", "Only an open task can repeat");
            const definition: RecurrenceDefinition = { version: 1, startDate: after.date ?? ctx.today(), endDate: null, localTime: after.time ?? "00:00", timezone: getPlannerTimeZone(), rule: { kind: "WEEKLY", interval: 1 }, exclusionDates: [] };
            await startSeriesInTx(kit, after, definition, now, emit);
            continue;
          }
          if (!isOn && wasOn && after.recurrenceSeriesId) {
            const current = await seriesTable(db).get(after.recurrenceSeriesId);
            if (current && !current.retiredAt) {
              // A (round-2 style) master turned off: end the series today, like online stopRepeating's end date.
              const end = ctx.today() < current.rule.startDate ? current.rule.startDate : ctx.today();
              await editDefinitionInTx(kit, current, { ...current.rule, endDate: end }, now, emit);
            }
            continue;
          }
        }
        const deleted = change.after === null && change.before !== null;
        const restored = change.before === null && change.after !== null && snapshot !== undefined;
        if (!deleted && !restored) continue;
        const task = (deleted ? change.before : change.after)!;
        if (task.recurrenceOccurrenceId) {
          await followOccurrenceTaskGone(task, deleted, now, emit);
          continue;
        }
        for (const row of await seriesTable(db).where("taskId").equals(task.id).toArray()) {
          if (deleted ? row.retiredAt : row.retiredReason !== "task-deleted") continue;
          const next: RecurrenceRow = deleted
            ? { ...row, retiredAt: new Date(now).toISOString(), retiredReason: "task-deleted", rev: row.rev + 1, updatedAt: now }
            : { ...row, retiredAt: null, retiredReason: null, rev: row.rev + 1, updatedAt: now };
          await seriesTable(db).put(next);
          emitSeries(next, row, emit);
        }
      }
    },
  };

  async function followOccurrenceTask(before: TaskRow, after: TaskRow, now: number, emit: EmitOp): Promise<void> {
    const mapping = await occurrenceTable(db).get(after.recurrenceOccurrenceId!);
    if (mapping) {
      let patch: Partial<OccurrenceRow> | null = null;
      if (before.status !== after.status) {
        if (after.status === "done" && mapping.state === "PENDING") patch = { state: "DONE", reason: null };
        else if (after.status === "open" && mapping.state === "DONE") patch = { state: "PENDING", reason: null };
      }
      const pending = (patch?.state ?? mapping.state) === "PENDING";
      if (pending && !mapping.exception && userEdited(before, after)) patch = { ...patch, exception: true };
      if (patch) await putOccurrence(kit, mapping, patch, now, emit);
    }
    const wasOn = before.recurring === true;
    const isOn = after.recurring === true;
    if (isOn && !wasOn) throw new RepositoryError("unsupported", "Already part of a series");
    if (wasOn && !isOn && mapping) {
      const series = await seriesTable(db).get(mapping.seriesId);
      // Online stopRepeating: the series ends on this occurrence's day; this task stays.
      if (series && !series.retiredAt && series.rule.endDate !== mapping.localDate) await editDefinitionInTx(kit, series, { ...series.rule, endDate: mapping.localDate }, now, emit);
    }
  }

  async function followOccurrenceTaskGone(task: TaskRow, deleted: boolean, now: number, emit: EmitOp): Promise<void> {
    const mapping = await occurrenceTable(db).get(task.recurrenceOccurrenceId!);
    if (!mapping) return;
    // A completed occurrence stays DONE when its task is deleted (history); only an open one is cancelled / revived.
    if (deleted && mapping.state === "PENDING") await putOccurrence(kit, mapping, { state: "CANCELED", reason: "TASK_DELETED" }, now, emit);
    else if (!deleted && mapping.state === "CANCELED" && mapping.reason === "TASK_DELETED") await putOccurrence(kit, mapping, { state: "PENDING", reason: null }, now, emit);
  }
}
