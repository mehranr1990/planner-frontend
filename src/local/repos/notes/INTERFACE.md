# repos/notes: interface for other lanes (lane C: Inbox / Brain Dump -> Journal / Note)

Import from `@/local/repos/notes` (the folder `index.ts`).

## In-transaction helpers

Both run inside the caller's `writeAtomic(db, tables, work)` and emit their own outbox op through the `emit` the
caller received. The caller's `tables` list MUST include the tables below, otherwise Dexie throws
`NotFoundError` (table not part of transaction).

```ts
journalWriteTables(db): Table[]   // notesJournal, notesTombstones, notesJournalRevisions   (for appendJournalLineInTx)
notesWriteTables(db): Table[]     // notesNotes, notesFolders, notesRevisions + tasks, tombstones, captureGoals (read-only checks)   (for createNoteInTx)

appendJournalLineInTx(db, ctx, day, text, emit): Promise<JournalChange>
//   trims `text`, appends it as its own line to the day's entry (creates the day if absent).
//   one op: journal create (new day / revived tombstone) or update (baseRev = previous rev).
//   returns { entry, previous } exactly like JournalRepository.append (Undo: restore `previous` or remove).

createNoteInTx(db, ctx, input, emit): Promise<NoteDto>
//   input = { title, content: { format: "MARKDOWN", version: 1, content }, folderId?: string | null }
//   one op: note create (rev 1). taskId / goalId are linked after an existence check INSIDE the transaction
//   (missing -> RepositoryError("not-found"), archived folder -> "invalid"); the HTTP seam maps those to 404 / 400.
//   Listing `tasks` / `captureGoals` yourself as well is fine (writeAtomic de-duplicates tables).
```

Validate before opening your transaction so errors keep their type:
`validateJournalAppend(day, text)` and `validateNewNote(input)` throw `RepositoryError("invalid" | "unsupported")`.
Anything thrown INSIDE `writeAtomic` comes out as `LocalStorageError` with the original as `cause`; pass it through
`unwrapRepositoryError(e)` to get the `RepositoryError` back.

Example:

```ts
const tables = [...tasksTables, ...journalWriteTables(db)];
await writeAtomic(db, tables, async (_tx, emit) => {
  // ... your inbox row writes + emit(...) ...
  return appendJournalLineInTx(db, ctx, day, capture.text, emit);
});
```

## Data and privacy rules

- Journal rows: table `notesJournal`, primary key = the day (`YYYY-MM-DD`), `{ id, rev, updatedAt (epoch ms), entry }`.
  Removed days leave `notesTombstones { id: day, kind: "journal", rev }`; a recreated day continues from that rev.
- Outbox payloads for journal and notes carry ids and revisions only (`{ day, rev }` / `{ id, rev }`), never text.
  A syncer must read the row by `entityId`. Entity types: `journal`, `note`, `noteFolder`. For notes and folders the
  API's DELETE is emitted as op `delete` while the row stays: a note goes to state DELETED (Backend notes.controller.ts:494-511,
readable with `includeDeleted`, restorable by PATCH state ACTIVE), a folder to state ARCHIVED (nothing cascades; restorable by PATCH).
Journal history snapshots (`notesJournalRevisions`, written in the same transaction by every journal write) and freeform
records (`notesJournalRecords`, entity type `journalRecord`) hold text on the device only, never in a payload.
- Never put journal or note text into console output, error messages or diagnostics when you call these helpers.

## Notes / journal-records seams (no Repositories slot)

The Notes screen reads `useRepositories().personalGap.notes / .folders` (HTTP-shaped client). `createLocalNotesRepository(db, ctx)`
returns `{ notes, folders }` with the same method names and `{ path, query, header, body }` inits. Errors are
`ApiHttpError(400 | 404 | 409)` so `RuntimeError` renders them. See `src/local/routes/screens/notes-route.tsx`.

The Journal screen's "Journal records" panel reads `personalGap.journal / .moods`: `createLocalJournalRecords(db, ctx)` returns
`{ journal, moods }` with the same names and inits (day entry = CHECK_IN record with id = the day, freeform records, mood =
the day's mood, history from the snapshots). See `src/local/routes/screens/journal-route.tsx` and the header of `journal-records.ts`.
