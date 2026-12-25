import {
  appendJournalLine,
  normalizeJournalTags,
  rebaseJournalText,
  type EnergyLevel,
  type JournalEntry,
  type MoodEntry,
  type MoodLevel,
} from "@/data/domain";
import { blankEntry, isBlankEntry } from "@/data/mock/mock-journal";
import { RepositoryError, type JournalChange, type JournalCheckInInput, type JournalEntryPatch, type ReflectionInput } from "@/data/repositories";
import { parseDay } from "@/lib/dates/clock-time";
import { LocalStorageError, type EmitOp, type LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { journalRevisionsTable, journalTable, tombstoneTable, type JournalRow } from "./rows";

/*
 * Journal rules on Dexie rows. Everything here runs INSIDE a caller's writeAtomic transaction: the row (and the
 * tombstone) is read in that same transaction, so no replan loop is needed and another tab can never slip a
 * write in between. PRIVACY: journal text never appears in an error message, and the outbox payload carries no
 * text at all (day + rev only); a syncer reads the row by id.
 */

const MOODS: readonly number[] = [1, 2, 3, 4, 5];
const ENERGIES: readonly string[] = ["low", "medium", "high"];

// Same rules as the mock (mock-journal.ts keeps these private; export request in the lane report).
export function checkLevels(mood: unknown, energy: unknown): void {
  if ((mood !== undefined && mood !== null && !MOODS.includes(mood as number)) || (energy !== undefined && energy !== null && !ENERGIES.includes(energy as string))) {
    throw new RepositoryError("invalid", "Mood must be 1-5 and energy low, medium or high");
  }
}

export function checkDay(day: string): void {
  if (parseDay(day) === null) throw new RepositoryError("invalid", `Bad day "${day}"`);
}

/** Validates an append before any transaction opens (lane C calls this first; the in-tx helper re-checks). */
export function validateJournalAppend(day: string, text: string): string {
  checkDay(day);
  const line = text.trim();
  if (!line) throw new RepositoryError("invalid", "Nothing to append");
  return line;
}

export function moodRow(entry: JournalEntry): MoodEntry | null {
  if (entry.mood === null || entry.energy === null) return null;
  const row: MoodEntry = { day: entry.day, mood: entry.mood, energy: entry.energy, at: entry.checkedInAt ?? entry.updatedAt };
  if (entry.wentWell.trim()) row.wentWell = entry.wentWell;
  return row;
}

/**
 * writeAtomic classifies every throw into LocalStorageError; a RepositoryError raised by the rules inside the
 * transaction is kept as `cause`. Callers that run rules in a transaction pass the error through here.
 */
export function unwrapRepositoryError(error: unknown): unknown {
  if (error instanceof LocalStorageError && error.cause instanceof RepositoryError) return error.cause;
  return error;
}

/** Outbox payload: identifiers and revision only (no private text). */
const payload = (day: string, rev: number) => ({ day, rev });

interface StoreOptions {
  /** Restore (Undo) stores the entry exactly as given, even when it is blank. */
  keepBlank?: boolean;
}

/**
 * History (journal records UI): every write leaves a snapshot in `notesJournalRevisions`, in the SAME transaction.
 * A day written before history existed has none yet, so the revision being left is saved first. The snapshot holds the
 * entry text on this device only (the outbox payload stays {day, rev}).
 */
async function snapshotInTx(db: LocalDb, day: string, rev: number, at: number, entry: JournalEntry, deleted: boolean): Promise<void> {
  await journalRevisionsTable(db).put({ id: deleted ? `${day}:${rev}:d` : `${day}:${rev}`, ref: day, rev, at, deleted, entry: structuredClone(entry) });
}

async function keepLeavingRevision(db: LocalDb, row: JournalRow): Promise<void> {
  if (!(await journalRevisionsTable(db).get(`${row.id}:${row.rev}`))) await snapshotInTx(db, row.id, row.rev, row.updatedAt, row.entry, false);
}

/** Writes `next` over the stored row (or removes the day when blank) and emits exactly one outbox op. */
async function storeInTx(db: LocalDb, ctx: LocalRepoContext, day: string, row: JournalRow | undefined, next: JournalEntry, emit: EmitOp, options: StoreOptions = {}): Promise<JournalChange> {
  const previous = row ? structuredClone(row.entry) : null;
  if (!options.keepBlank && isBlankEntry(next)) {
    if (!row) return { entry: next, previous: null };
    await removeRowInTx(db, ctx, row, emit);
    return { entry: next, previous };
  }
  const at = ctx.clock();
  if (row) {
    const stored: JournalRow = { id: day, rev: row.rev + 1, updatedAt: at, entry: structuredClone(next) };
    await keepLeavingRevision(db, row);
    await journalTable(db).put(stored);
    await snapshotInTx(db, day, stored.rev, at, stored.entry, false);
    emit({ entityType: "journal", entityId: day, op: "update", baseRev: row.rev, payload: payload(day, stored.rev) });
  } else {
    // A recreated day continues from the tombstone's rev (history stays monotonic across tabs and Undo).
    const tombstone = await tombstoneTable(db).get(day);
    const stored: JournalRow = { id: day, rev: (tombstone?.rev ?? 0) + 1, updatedAt: at, entry: structuredClone(next) };
    await journalTable(db).add(stored);
    await snapshotInTx(db, day, stored.rev, at, stored.entry, false);
    if (tombstone) await tombstoneTable(db).delete(day);
    emit({ entityType: "journal", entityId: day, op: "create", payload: payload(day, stored.rev) });
  }
  return { entry: next, previous };
}

async function removeRowInTx(db: LocalDb, ctx: LocalRepoContext, row: JournalRow, emit: EmitOp): Promise<void> {
  await keepLeavingRevision(db, row);
  await journalTable(db).delete(row.id);
  await tombstoneTable(db).put({ id: row.id, kind: "journal", rev: row.rev, deletedAt: ctx.clock() });
  // The removed entry is kept (device-private) so "removed records" can show it and history ends with the removal.
  await snapshotInTx(db, row.id, row.rev, ctx.clock(), row.entry, true);
  emit({ entityType: "journal", entityId: row.id, op: "delete", baseRev: row.rev, payload: payload(row.id, row.rev) });
}

/** Reads the day in this transaction, derives the next entry from it and stores it. */
export async function changeJournalInTx(db: LocalDb, ctx: LocalRepoContext, day: string, derive: (before: JournalEntry | null) => JournalEntry, emit: EmitOp): Promise<JournalChange> {
  const row = await journalTable(db).get(day);
  return storeInTx(db, ctx, day, row, derive(row ? structuredClone(row.entry) : null), emit);
}

/**
 * Lane C hook (Inbox / Brain Dump -> Journal): appends a trimmed line to the day's text inside the caller's
 * transaction. The transaction must declare `journalWriteTables(db)`. Throws RepositoryError("invalid") for a bad
 * day or blank text (validate first with validateJournalAppend to keep the error type outside the transaction).
 */
export function appendJournalLineInTx(db: LocalDb, ctx: LocalRepoContext, day: string, text: string, emit: EmitOp): Promise<JournalChange> {
  const line = validateJournalAppend(day, text);
  const now = ctx.now();
  return changeJournalInTx(db, ctx, day, (before) => {
    const base = before ?? blankEntry(day, now);
    return { ...base, text: appendJournalLine(base.text, line), updatedAt: now };
  }, emit);
}

function checkedIn(before: JournalEntry | null, day: string, mood: MoodLevel, energy: EnergyLevel, now: string): JournalEntry {
  return { ...(before ?? blankEntry(day, now)), mood, energy, checkedInAt: now, updatedAt: now };
}

export function checkInInTx(db: LocalDb, ctx: LocalRepoContext, day: string, { mood, energy, note }: JournalCheckInInput, emit: EmitOp): Promise<JournalChange> {
  const now = ctx.now();
  return changeJournalInTx(db, ctx, day, (before) => {
    const next = checkedIn(before, day, mood, energy, now);
    if (note?.trim()) next.text = appendJournalLine(next.text, note.trim());
    return next;
  }, emit);
}

export async function saveReflectionInTx(db: LocalDb, ctx: LocalRepoContext, day: string, { mood, energy, wentWell, note }: ReflectionInput, emit: EmitOp): Promise<MoodEntry> {
  const now = ctx.now();
  const { entry } = await changeJournalInTx(db, ctx, day, (before) => {
    const next = checkedIn(before, day, mood, energy, now);
    if (wentWell?.trim()) next.wentWell = wentWell.trim();
    if (note?.trim()) next.text = appendJournalLine(next.text, note.trim());
    return next;
  }, emit);
  const row = moodRow(entry)!;
  if (note?.trim()) row.note = note.trim();
  return row;
}

export function saveEntryInTx(db: LocalDb, ctx: LocalRepoContext, day: string, { baseText, ...fields }: JournalEntryPatch, emit: EmitOp): Promise<JournalChange> {
  const now = ctx.now();
  // Only the fields given move; undefined never erases the stored value.
  const patch = Object.fromEntries(Object.entries(structuredClone(fields)).filter(([, value]) => value !== undefined)) as typeof fields;
  return changeJournalInTx(db, ctx, day, (stored) => {
    const before = stored ?? blankEntry(day, now);
    const next: JournalEntry = { ...before, ...patch, updatedAt: now };
    if (patch.text !== undefined && baseText !== undefined) next.text = rebaseJournalText(patch.text, baseText, before.text);
    if (patch.tags) next.tags = normalizeJournalTags(patch.tags);
    if (patch.mood !== undefined && patch.mood !== before.mood) {
      next.checkedInAt = patch.mood === null ? null : now;
      if (patch.mood === null) next.energy = null;
      else next.energy ??= "medium";
    }
    if (next.mood === null) next.energy = null;
    return next;
  }, emit);
}

/** Removes the day; `null` when there is no entry (the caller reports not-found after the transaction). */
export async function removeJournalInTx(db: LocalDb, ctx: LocalRepoContext, day: string, emit: EmitOp): Promise<JournalEntry | null> {
  const row = await journalTable(db).get(day);
  if (!row) return null;
  await removeRowInTx(db, ctx, row, emit);
  return structuredClone(row.entry);
}

export async function restoreJournalInTx(db: LocalDb, ctx: LocalRepoContext, entry: JournalEntry, emit: EmitOp): Promise<void> {
  const row = await journalTable(db).get(entry.day);
  await storeInTx(db, ctx, entry.day, row, structuredClone(entry), emit, { keepBlank: true });
}
