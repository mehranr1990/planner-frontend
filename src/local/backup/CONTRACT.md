# Backup / Restore contract (P16 lane E)

Library only (no UI). Public API: `src/local/backup/index.ts`. Owner: lane E. Design sources: P12 doc sections 6-9, P12 owner decisions
(OD-04 journal and mood ARE included), P14/P15 baseline section 10 items 3-5.

## 1. Container: `.planexa-backup`
A ZIP, entries stored (method 0, no compression, no ZIP64, fixed 1980-01-01 timestamps, entry order = `manifest.json`, `data/*` sorted, `blobs/*` sorted),
so the same inputs give the same bytes. A small STORE-only writer and a reader with CRC32 live in `zip.ts` (no dependency). The reader reads the end-of-central-directory
record and slices entries lazily from the `Blob` (never reads the whole file as one buffer). Rejected: compressed entries, ZIP64, encrypted entries, duplicate
names, names with `..`, `\`, a leading `/` or a drive letter, entries not listed in the manifest, CRC or size mismatch, truncated archives.

```
manifest.json
data/<table>.ndjson     one row per line, tagged-JSON codec (bigint, Date, Uint8Array/ArrayBuffer, undefined, NaN/Infinity survive)
blobs/<id>              raw bytes of a file/voice recording (id = the localFileBlobs row id)
```
The file is UNENCRYPTED (no custom encryption approved): the UI must say so.

### manifest.json (zod-validated, `manifest.ts`)
`formatVersion` (this build writes 1), `appBuild?`, `dbSchemaVersion` (SCHEMA_VERSION of the writer), `createdAt` (epoch ms), `backupId` (random per file; used to make a repeated
import idempotent), `profile {profileId (opaque: first 32 hex of sha256("planexa-backup-profile:"+id)), mode}`, `entities {table: {count, file, sha256}}` (sha256 of the ndjson file),
`blobs [{id, table, sha256, size, mime}]`, `outboxCount`, `pendingVsConfirmed {pending, sending, failed, confirmed}` (confirmed = any status that is not pending/sending/failed),
`includes {...}` (what the backup contains, for the user), `missing [{kind, reason, ...}]` (what it deliberately does NOT contain, for the user).

### Versions
- `formatVersion` newer than the reader supports: REJECTED before any row is parsed or written (`inspectBackup` -> `ok:false`, `planRestore` refuses).
- `formatVersion` older: the migration chain in `manifest.ts` (`FORMAT_MIGRATIONS`, one step per version, applied in order to the parsed manifest + rows). Empty today (v1 is the first format).
- `dbSchemaVersion` newer than this build's `SCHEMA_VERSION`: rejected ("update the app first"). Older: tables that did not exist then are simply absent.
- Unknown table, or a table the policy forbids (meta, drafts, device-local): rejected.

## 2. What is in it: `policy.ts` `TABLE_POLICY` (exhaustive)
Every table registered in `MIGRATIONS` is classified `include`, `exclude` (+reason) or `device-local` (+reason). `policy.test.ts` FAILS when a registered table is unclassified,
when a policy entry has no live table, or when a declared primary key differs from the live schema, and `createBackup` refuses to run if the live DB has an unclassified table, so a
new table can never be silently left out of a backup. A lane that adds a table must add its policy entry in the same change.

Included families: Personal tasks + labels + recurrence series (incl. legacy `exceptions`) + `taskRecurrenceOccurrences` + occurrence tasks (they are ordinary `tasks`); plan blocks/days/weeks;
capture (inbox, brain dump, goals + log, life areas); finance (effective `financeTransactions` with replacesId/rootId/restoredFromId/accountId, `financeTxHistory` REVERSED + REVERSAL, accounts,
ledger, bills + versions + payments, budgets, categories, savings, legacy `tombstones` of finance); habits, routines, reminders, entry revisions; notes, folders, revisions, journal,
journal records and revisions and mood (OD-04); focus (pending queue, day, time entries); weekly reviews; individual Projects and everything under them; local file metadata and bytes;
`tombstones` (all kinds); the full `outbox`.

Excluded / device-local (never in a backup; listed under `missing` in the manifest): `meta` (whitelist is EMPTY: it may hold sync cursors/tokens in later phases), `drafts` (transient unsaved form/timer state,
may contain private text; a deliberate omission), `schemaLog`, `backupJournal` (restore journal), `habitReminderFires`, `focusSession` (live timer of one device), `focusMeta`, `settingsNotificationPrefs`,
`settingsNotifications`. Never exported anywhere: credentials, tokens, auth sessions, push subscriptions (there is no such table; rows with secret-looking field names make createBackup/inspectBackup fail).

Files: bytes tables are read from lane D's `src/local/files/backup-description.ts` (`listFileTablesForBackup`, `files-adapter.ts`): the row minus its bytes goes to `data/localFileBlobs.ndjson`, the bytes to `blobs/<row id>`, sha256 verified on export and import; override with `options.fileTables`.
Unsynced files and voice recordings are ALWAYS included with bytes; synced files only with `includeSyncedFiles` (their metadata is always included, their bytes are listed under `missing`). Local files carry no sync marker yet (nothing uploads before Sync exists), so by default no file counts as synced and every byte is exported; the sync phase passes `isSyncedFile` (default also understands `syncState === "synced"`).

## 3. Outbox rule (resolves the P12 text vs the owner requirement)
The outbox and `baseRev` are always EXPORTED (opId, entityType, entityId, op, baseRev, payload, status, attempts, createdAt, `seq` for order). They are RESTORED only in
mode `empty-profile` (and `replace`) when the target profile's identity equals the backup's `profile.profileId` (same device/profile round trip, disaster recovery). Identity is derived from the profile id alone, so the "device" profile (and an acct-* profile of the same account) on ANOTHER device counts as the same identity: restoring there into an empty profile restores the outbox too, which is the intended cross-device disaster recovery. A pending op may then also exist on the original device: P18 must rely on the stable opId (server idempotency). In `merge` and
`import-as-new` outbox rows are NOT restored (they would collide with the live opId/receipt space and `baseRev` belongs to another history); the report lists which restored entities
carried pending work (`dirtyCarry`) and an optional `emitOutbox` hook lets the sync phase create the corresponding ops. Status is kept as stored: only `pending` is pending work; confirmed work stays
confirmed; nothing is replayed as new. Restore never enables sync, never changes mode/link state, never attaches data to an account.

## 4. Restore modes (`planRestore` is a dry run, `executeRestore` applies a plan)
- `empty-profile`: every included table of the target must be empty and the identity must match. Inserts everything including outbox (with `seq`).
- `merge` (identity must match): by id keep the higher `rev` (no `rev`: higher `updatedAt`); equal rev + different content => conflict list, local kept; rows with unconfirmed outbox ops (dirty) are never
  overwritten or deleted (conflict list); a tombstone wins only if `tombstone.rev >= row.rev` (both directions); immutable tables (history, revisions, ledger versions) are append-only: same id + same content = no-op,
  different content = collision. Finance chain: a REVERSED history row supersedes the local effective row of the same id when its rev is higher; a resulting state with two effective rows in one chain or an id both
  effective and in history is a blocker (`financial-double-effect`).
- `import-as-new` (any target, no identity needed): every uuid-kind primary key, every id of a tombstoned entity and every unique-index id (`opId` of time entries/focus queue) gets a NEW id that is a pure
  function of (backupId, old id) (sha256-derived UUID), and every reference is rewritten by value: exact matches and id tokens inside composite keys (`series@date`, `task:file`, `bill:occurrence`, `note:rev`), so relations stay
  consistent in tables other lanes add later too. Occurrence tasks get the name-based id `occurrenceTaskId(newSeriesId, localDate)` (repos/tasks/recurrence-markers) so every device derives the same task for a
  mapping row. Natural-key rows (a day, a week, a singleton) are inserted only when absent. Because the ids are derived, importing the same file twice is a no-op (equal rows), an edited imported row is reported as
  `import-collision` and never overwritten. Finance never doubles: a chain (rows grouped by rootId) that already exists locally with identical content is a no-op and keeps its ids, a chain with an id that exists with
  different content, or only partly exists, is REJECTED and listed (use merge); only chains absent locally are imported (as a new effect). Only UUID-shaped ids are regenerated and rewritten (production ids are UUIDs); constant/seeded ids (default categories, life areas) keep their value, are inserted only when absent and are never matched inside free text such as notes or journal. A posting counts as already present when ANY of its ids exists in either finance table (or as a legacy finance tombstone) or its root exists locally: a deleted/corrected chain is never re-applied from an old backup.
- `replace`: only with `confirmDestructive: "REPLACE"`, identity must match; clears all included tables then inserts (with outbox), always behind the pre-restore snapshot.

## 5. Safety
Before any write: a full backup of the current profile (snapshot, includes synced bytes, outbox with `seq`) is kept, returned as a `Blob` in the result and stored in IndexedDB `planexa-backup-snapshot-<profile>` (last 2 kept).
Restore runs one transaction per table batch; the journal row (`backupJournal`, device-local) records state and the touched tables in the same transaction as each batch. Any failure rolls the touched tables back to the
snapshot (outbox `seq` preserved, so the profile is byte-identical). `recoverInterruptedRestore(db)` completes a rollback after a crash; `getRestoreState(db)` tells the UI whether the profile is idle, being restored or needs recovery
(the UI must block writes unless idle). Journal transitions are compare-and-set: a recovery from another tab flips the state to rolling-back in one transaction, the running restore sees it inside its next batch transaction and stops with `RestoreTakenOverError` without writing. Resume of an interrupted restore is NOT implemented (rollback only). `deleteSnapshots(profile)` must be called by "remove this device's data" (the snapshot DB holds full private copies). Every committed batch announces its tables on the change bus.

## 6. Not included / deferred
Drafts, device-local tables above, server-side data, other users' data, Team/Company/Social content, an encrypted container, compression, ZIP64 (backups > 4 GiB), streaming write to disk (a `Blob` is built in memory),
resume of an interrupted restore, per-row outbox synthesis for merge/import-as-new (hook only). The profile registry (`planexa-local-registry`) is not backed up.

## 7. Known limits and notes for other lanes
- `empty-profile` requires every included table to be empty: a profile whose lanes seed defaults on first open must use `replace` (identity match) for disaster recovery.
- The whole backup is built in memory (a `Blob` over per-entry buffers); the reader slices lazily. Very large file sets need the deferred streaming write.
- A lane that adds a table MUST add its `TABLE_POLICY` entry (`policy.test.ts` fails otherwise and `createBackup` refuses to run); `pk` must equal the live primary key, tombstone tables need `isTombstone`, entity tables name theirs in `tombstones`,
  immutable history rows are `appendOnly`, and ids that are not uuids/compositions of uuids need `idKind: "natural"`.
- `merge`/`import-as-new` do not create outbox ops (payload shapes belong to the lanes/sync phase): `plan.dirtyCarry` lists the entities that had unconfirmed work in the backup and `executeRestore(..., {emitOutbox})` lets P18 create the ops in the same transaction.
- Restore does not touch the profile registry, mode or link state, and never enables sync.

## 8. Durable dirty-carry (`backupDirtyCarry`, device-local table, in stores.ts / v14)
merge and import-as-new do not restore outbox rows, so every restored entity whose BACKUP outbox still had unconfirmed work (pending, sending, failed) gets one durable row, written in the SAME transaction as the batch that restores the entity
(rolled back with it): `{id: "<table>:<entityId>", table, entityId (the id in this profile: the new id after import-as-new), originalId, backupId, restoreId, mode, backupRev, outboxOpIds: [{opId, entityType, op, status, baseRev?}], at}`.
Ids, revisions and op identities only, no payload text. Idempotent: an existing mark is never duplicated or overwritten, and a row that is not restored (local newer, conflict, noop) gets none. Confirmed work gets none.
`listDirtyCarry(db)` returns them; the sync phase (P18) finds unsent work there, creates the ops (it may use `emitOutbox` or its own payload builders) and then calls `clearDirtyCarry(db, ids)`.
The table is included in backups (policy `backupDirtyCarry`) so a later backup keeps the information; restoring it with empty-profile/replace (which also restores the outbox) brings both back together; in merge/import it is treated as ordinary rows.

## 9. Estimate and size ceiling (`estimateBackup(db, options)`, no writes)
Row counts per table and family, bytes (rows sampled, blob bytes summed through the files adapter, honouring `includeSyncedFiles`), the exclusion list (device-local tables, drafts, secrets, synced file bytes when the toggle is off) and a memory note.
The archive is built in memory (rows read + encoded + copied into the Blob: peak about 3x the file). Level `warn` above `BACKUP_WARN_BYTES` (100 MiB). Level `blocked` above `BACKUP_MAX_BYTES` (500 MiB): `createBackup` then throws
`BackupError("too-large")` with a precise message instead of risking a crashed tab (500 MiB x 3 stays inside the 1-2 GiB tab memory of mobile browsers; override with `maxBytes`). The pre-restore snapshot uses the same check, so a restore of a profile that
large fails safely at the snapshot step with nothing changed. The Create-backup UI shows the estimate before creating.

## 10. Snapshots and "remove this device's data"
`deleteSnapshots(profile)` closes known handles, deletes `planexa-backup-snapshot-<profile>` and resolves only after verifying it is gone; if another tab keeps it open it throws `BackupError("snapshot-delete-blocked")`.
