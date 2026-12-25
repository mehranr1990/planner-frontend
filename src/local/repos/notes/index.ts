import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { createLocalJournalRepository } from "./journal-repo";

/** P15 Notes/folders, journal, mood, energy. Notes has no Repositories slot (the screen calls `personalGap.notes/folders`): see INTERFACE.md. */
export const NOTES_SLOTS = ["journal"] as const;
export type NotesSlots = Pick<Repositories, (typeof NOTES_SLOTS)[number]>;

export function createNotesSlots(db: LocalDb, ctx: LocalRepoContext): NotesSlots {
  return { journal: createLocalJournalRepository(db, ctx) };
}

export { createLocalJournalRepository } from "./journal-repo";
export { createLocalNotesRepository, createNoteInTx, validateNewNote } from "./notes-repo";
export type { LocalNotesRepository, NewNoteInput, NewFolderInput, NotePatchInput, FolderPatchInput } from "./notes-repo";
export { createLocalJournalRecords } from "./journal-records";
export type { JournalRecordDto, LocalJournalRecords, MoodRecordDto } from "./journal-records";
export {
  appendJournalLineInTx,
  checkInInTx,
  saveEntryInTx,
  saveReflectionInTx,
  unwrapRepositoryError,
  validateJournalAppend,
} from "./journal-tx";
export { journalWriteTables, notesWriteTables } from "./rows";
export type { FolderDto, NoteDto } from "./rows";
