import type { Migration } from "../schema";

// P15 notes / journal. All names start with "notes" so no lane collides (the shared `tombstones` table is task-only).
//  notesJournal:    one row per day (primary key = the "YYYY-MM-DD" day), { id, rev, updatedAt, entry }
//  notesTombstones: removed journal days and archived-forever notes' rev memory, { id, kind, rev, deletedAt }
//  notesNotes:      note rows (id = client UUID); folderId/state for the list filters
//  notesFolders:    folder rows
//  notesRevisions:  previous versions of a note (history), keyed by "<noteId>:<revision>"
//  notesJournalRecords:   extra FREEFORM journal records (title + Markdown, several per day), like the API's
//                         POST /journal/entries; soft-deleted (the text stays on this device), never in outbox payloads
//  notesJournalRevisions: journal history, one snapshot per write: "<day>:<rev>" for a day entry, "<id>:<rev>" for a
//                         freeform record (a removal adds "<ref>:<rev>:d"). Written in the same transaction as the write.
export const v8: Migration = {
  version: 8,
  stores: {
    notesJournal: "id",
    notesTombstones: "id",
    notesNotes: "id, folderId, state, updatedAt",
    notesFolders: "id, parentId, state",
    notesRevisions: "id, noteId",
    notesJournalRecords: "id, day",
    notesJournalRevisions: "id, ref",
  },
};
