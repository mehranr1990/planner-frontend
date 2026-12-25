import type { TimeBlock } from "@/data/domain";
import { addDaysToDay, formatClockTime, instantAt } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { EmitOp, LocalDb } from "../../db";
import {
  BLOCK_ENTITY,
  blockTombstones,
  blocksTable,
  sameBlock,
  toBlock,
  type BlockRow,
  type CalendarExtras,
  type Span,
} from "./rows";

/*
 * Block row primitives. All of them run INSIDE a writeAtomic transaction (the caller's), read stored state
 * there, write the row and emit exactly one outbox op for it.
 */

/** The outbox payload: the block, plus its calendar record (description, recurrence...) when it has one. */
const payloadOf = (row: BlockRow) => (row.calendar ? { ...toBlock(row), calendar: structuredClone(row.calendar) } : toBlock(row));

/** Inserts a block (create op). Continues the rev after a tombstone (a block that comes back), clearing it. */
export async function insertBlock(db: LocalDb, block: TimeBlock, now: number, emit: EmitOp, calendar?: CalendarExtras): Promise<BlockRow> {
  const tombstone = await blockTombstones(db).get(block.id);
  const row: BlockRow = { ...structuredClone(block), ...(calendar ? { calendar: structuredClone(calendar) } : {}), rev: (tombstone?.rev ?? 0) + 1, updatedAt: now };
  await blocksTable(db).add(row);
  if (tombstone) await blockTombstones(db).delete(block.id);
  emit({ entityType: BLOCK_ENTITY, entityId: row.id, op: "create", payload: payloadOf(row) });
  return row;
}

/**
 * Replaces a stored block (update op, baseRev = stored rev). No write and no op when nothing changed.
 * The calendar extras stay as they were unless `calendar` is given (then they are replaced).
 */
export async function updateBlock(db: LocalDb, before: BlockRow, next: TimeBlock, now: number, emit: EmitOp, calendar?: CalendarExtras): Promise<BlockRow> {
  const extras = calendar ?? before.calendar;
  if (sameBlock(toBlock(before), next) && JSON.stringify(extras ?? null) === JSON.stringify(before.calendar ?? null)) return before;
  const row: BlockRow = { ...structuredClone(next), ...(extras ? { calendar: structuredClone(extras) } : {}), id: before.id, rev: before.rev + 1, updatedAt: now };
  await blocksTable(db).put(row);
  emit({ entityType: BLOCK_ENTITY, entityId: row.id, op: "update", baseRev: before.rev, payload: payloadOf(row) });
  return row;
}

/** Deletes a block: tombstone (rev kept) plus a delete op with baseRev. */
export async function removeBlock(db: LocalDb, row: BlockRow, now: number, emit: EmitOp): Promise<void> {
  await blocksTable(db).delete(row.id);
  await blockTombstones(db).put({ id: row.id, entityType: "block", deletedAt: now, updatedAt: now, rev: row.rev });
  emit({ entityType: BLOCK_ENTITY, entityId: row.id, op: "delete", baseRev: row.rev, payload: { id: row.id } });
}

export async function blocksOfTask(db: LocalDb, taskId: string): Promise<BlockRow[]> {
  return (await blocksTable(db).where("taskId").equals(taskId).toArray()).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** The block a task owns (first task block; there is one per task). */
export async function taskBlockOf(db: LocalDb, taskId: string): Promise<BlockRow | undefined> {
  const all = await blocksOfTask(db, taskId);
  return all.find((block) => block.kind === "task") ?? all[0];
}


/** The calendar record of a span (kept in step with start/end so moved events do not carry a stale schedule). */
export function scheduleFor(block: TimeBlock, day: string, span: Span): TimeBlock["calendarSchedule"] | undefined {
  const current = block.calendarSchedule;
  if (!current || current.kind !== "TIMED") return current;
  const endMinutes = span.startMinutes + span.durationMinutes;
  const endDay = addDaysToDay(day, Math.floor(endMinutes / 1440));
  const at = (d: string, minutes: number) => `${d}T${formatClockTime(minutes % 1440)}`;
  return { kind: "TIMED", timezone: getPlannerTimeZone(), localStart: at(day, span.startMinutes), localEnd: at(endDay, endMinutes) };
}

/** `block` at `day` + span; start/end are instants in the planner zone (a block may end exactly at midnight). */
export function placed(block: TimeBlock, day: string, span: Span): TimeBlock {
  const next: TimeBlock = {
    ...block,
    start: instantAt(day, span.startMinutes),
    end: instantAt(day, span.startMinutes + span.durationMinutes),
  };
  const schedule = scheduleFor(block, day, span);
  if (schedule) next.calendarSchedule = schedule;
  return next;
}


