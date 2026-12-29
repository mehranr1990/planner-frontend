import type { Table } from "dexie";
import type { JournalEntry } from "@/data/domain";
import type { LocalDb } from "../../db";

/*
 * Stored shapes. The domain DTO is nested (`entry`) because JournalEntry already owns an ISO `updatedAt`;
 * the row-level `updatedAt` is the epoch-ms bookkeeping field. Reads return only the DTO.
 */

export interface JournalRow {
  /** The day, "YYYY-MM-DD": one entity per day. */
  id: string;
  rev: number;
  updatedAt: number;
  entry: JournalEntry;
}

export interface NotesTombstoneRow {
  id: string;
  kind: "journal";
  rev: number;
  deletedAt: number;
}

export interface NoteDto {
  id: string;
  revisionId: string;
  previousRevisionId: string | null;
  spaceId: string;
  createdByUserId: string;
  revision: number;
  current: boolean;
  createdAt: string;
  recordedAt: string;
  title: string;
  content: { format: "MARKDOWN"; version: 1; content: string };
  folderId: string | null;
  taskId: string | null;
  goalId: string | null;
  state: "ACTIVE" | "ARCHIVED" | "DELETED";
}

export interface NoteRow {
  id: string;
  /** Local revision counter; equals the DTO's `revision`. */
  rev: number;
  updatedAt: number;
  note: NoteDto;
}

export interface FolderDto {
  id: string;
  spaceId: string;
  createdByUserId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  title: string;
  parentId: string | null;
  position: number;
  state: "ACTIVE" | "ARCHIVED";
}

export interface FolderRow {
  id: string;
  rev: number;
  updatedAt: number;
  folder: FolderDto;
}

export interface NoteRevisionRow {
  /** `${noteId}:${revision}` */
  id: string;
  noteId: string;
  note: NoteDto;
}

/** A freeform journal record (the API's POST /journal/entries): its own title + Markdown, several per day. */
export interface JournalRecordRow {
  id: string;
  /** The record's local date. */
  day: string;
  rev: number;
  updatedAt: number;
  createdAt: string;
  recordedAt: string;
  deleted: boolean;
  title: string | null;
  content: string;
  timezone: string;
}

/** Content of a freeform record at one revision. */
export interface FreeformSnapshot {
  title: string | null;
  content: string;
  localDate: string;
  timezone: string;
  deleted: boolean;
}

/**
 * One history snapshot. `ref` is the day (day entries) or the record id (freeform). A removal of a day entry keeps
 * the same rev as its last live snapshot (the tombstone rev), so it is stored as "<ref>:<rev>:d". PRIVATE: holds the
 * text on this device only; never copied to an outbox payload, error or log.
 */
export interface JournalRevisionRow {
  id: string;
  ref: string;
  rev: number;
  /** Epoch ms of the write. */
  at: number;
  deleted: boolean;
  entry?: JournalEntry;
  free?: FreeformSnapshot;
  /** Written by sync while applying the cloud's state: an echo of another device's edit, or one made online. */
  arrived?: boolean;
}

export const journalTable = (db: LocalDb): Table<JournalRow, string> => db.table("notesJournal");
export const tombstoneTable = (db: LocalDb): Table<NotesTombstoneRow, string> => db.table("notesTombstones");
export const notesTable = (db: LocalDb): Table<NoteRow, string> => db.table("notesNotes");
export const foldersTable = (db: LocalDb): Table<FolderRow, string> => db.table("notesFolders");
export const revisionsTable = (db: LocalDb): Table<NoteRevisionRow, string> => db.table("notesRevisions");

export const journalRecordsTable = (db: LocalDb): Table<JournalRecordRow, string> => db.table("notesJournalRecords");
export const journalRevisionsTable = (db: LocalDb): Table<JournalRevisionRow, string> => db.table("notesJournalRevisions");

/** Tables a transaction must declare to call the journal in-tx helpers (lane C: add these to your writeAtomic table list). */
export const journalWriteTables = (db: LocalDb): Table[] => [journalTable(db), tombstoneTable(db), journalRevisionsTable(db)];
/**
 * Tables a transaction must declare to call createNoteInTx. `tasks`, `tombstones` and `captureGoals` are only read
 * (a note's taskId / goalId must exist, like the Backend's tx.task / tx.goal checks); Dexie accepts a table listed twice.
 */
export const notesWriteTables = (db: LocalDb): Table[] => [
  notesTable(db),
  foldersTable(db),
  revisionsTable(db),
  db.table("tasks"),
  db.table("tombstones"),
  db.table("captureGoals"),
];
