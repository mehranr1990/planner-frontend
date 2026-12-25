import type { JournalEntry, MoodEntry } from "@/data/domain";
import { RepositoryError, type JournalRepository } from "@/data/repositories";
import { writeAtomic, type EmitOp, type LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { journalTable, journalWriteTables } from "./rows";
import {
  appendJournalLineInTx,
  checkDay,
  checkInInTx,
  checkLevels,
  moodRow,
  removeJournalInTx,
  restoreJournalInTx,
  saveEntryInTx,
  saveReflectionInTx,
  unwrapRepositoryError,
  validateJournalAppend,
} from "./journal-tx";

/*
 * The local Journal (mirror of src/data/mock/mock-journal.ts): one entry per day, mood/energy live on the day's
 * entry, so every source (composer, mood sheet, Shutdown, Inbox lines) moves the same record. Every write is one
 * writeAtomic: the row, its tombstone and exactly one outbox op.
 */

export function createLocalJournalRepository(db: LocalDb, ctx: LocalRepoContext): JournalRepository {
  async function entriesBetween(from: string, to: string): Promise<JournalEntry[]> {
    if (from > to) return [];
    const rows = await journalTable(db).where(":id").between(from, to, true, true).toArray();
    return rows.map((row) => structuredClone(row.entry));
  }

  /** One transaction; rules run inside it, and their RepositoryError surfaces unwrapped. */
  async function write<T>(work: (emit: EmitOp) => Promise<T>): Promise<T> {
    try {
      return await writeAtomic(db, journalWriteTables(db), (_tx, emit) => work(emit));
    } catch (error) {
      throw unwrapRepositoryError(error);
    }
  }

  return {
    async moods(from, to): Promise<MoodEntry[]> {
      return (await entriesBetween(from, to)).map(moodRow).filter((row): row is MoodEntry => row !== null);
    },
    async saveReflection(day, input) {
      checkDay(day);
      checkLevels(input.mood, input.energy);
      return write((emit) => saveReflectionInTx(db, ctx, day, input, emit));
    },
    async entries(from, to) {
      return (await entriesBetween(from, to)).reverse();
    },
    async entry(day) {
      const row = await journalTable(db).get(day);
      return row ? structuredClone(row.entry) : null;
    },
    async saveEntry(day, patch) {
      checkDay(day);
      checkLevels(patch.mood, patch.energy);
      return (await write((emit) => saveEntryInTx(db, ctx, day, patch, emit))).entry;
    },
    async checkIn(day, input) {
      checkDay(day);
      checkLevels(input.mood, input.energy);
      return write((emit) => checkInInTx(db, ctx, day, input, emit));
    },
    async append(day, text) {
      validateJournalAppend(day, text);
      return write((emit) => appendJournalLineInTx(db, ctx, day, text, emit));
    },
    async removeEntry(day) {
      const removed = await write((emit) => removeJournalInTx(db, ctx, day, emit));
      if (!removed) throw new RepositoryError("not-found", `No journal entry on "${day}"`);
      return removed;
    },
    async restoreEntry(entry) {
      checkDay(entry.day);
      await write((emit) => restoreJournalInTx(db, ctx, entry, emit));
      return entry;
    },
  };
}
