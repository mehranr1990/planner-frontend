# P16 lane D: local files, versions, voice (design note)

## Storage decision: bytes as `ArrayBuffer` rows in the profile IndexedDB (no OPFS)
- Bytes (`localFileBlobs.bytes: ArrayBuffer`), metadata (`localFiles`, folders, task links, voice rows) and the outbox op commit in ONE
  `writeAtomic` transaction. A reload can never find metadata without bytes or bytes without metadata, and a failed write leaves nothing.
- Not `Blob` in IDB: Safari Blob-in-IndexedDB has been unreliable (P12 section 8). Not OPFS: an OPFS write cannot join an IDB transaction, so
  it would need a two-phase protocol plus a crash-recovery scan. We take the simple, testable path. Cost: a 10 MiB file is held in memory
  during put/get (limit is 10 MiB, so acceptable).
- Hashing (`crypto.subtle`, async) and `Blob -> ArrayBuffer` happen BEFORE the transaction (nothing non-Dexie is awaited inside it).
- Integrity: every blob stores `sha256`; `getBytes` recomputes the hash on read and throws `LocalFileError("integrity")` on mismatch
  (never returns suspect bytes). A missing blob row throws `LocalFileError("missing-bytes")`.
- Errors: quota / aborted / closed / unknown storage failures are mapped to `LocalFileError` which names WHICH file (`fileName`, `sizeBytes`),
  e.g. `"plan.pdf" (4.2 MB) could not be saved: device storage is full`. The transaction has rolled back (no rows, no bytes, no outbox).
- Local files are never deleted automatically after a future upload and never evicted. The only automatic deletion is the finalisation of a
  USER deletion after its Undo window (`sweepExpiredFileRemovals`). No 7-day file policy exists here.
- Scan: every row carries `scan: "not-scanned-local"`. Local files are NOT server-scanned; when Sync later uploads them the existing
  server flow (auth, limits, ClamAV where enabled) applies unchanged. No bypass of upload/scan/auth is implemented here.
- Limits are reused from `src/data/file-limits.ts` (`checkUpload`, `checkVoiceUpload`, `UPLOAD_NAME_MAX`, `UPLOAD_MAX_BYTES`): not widened.

## Tables (index strings in `stores.ts`)
| table | indexes | holds |
|---|---|---|
| `localFiles` | `id, [ownerType+ownerId], folderId, updatedAt, removedUntil` | one row per logical file, versions inline (metadata only) |
| `localFileBlobs` | `id, fileId` | one row per stored byte string: `{id, fileId, sizeBytes, sha256, bytes}` |
| `localFileFolders` | `id, projectId, updatedAt` | one folder level per Project |
| `localTaskFileLinks` | `id, taskId, fileId` | task <-> file attachment (`id = taskId:fileId`) |
| `localVoiceCaptures` | `id, fileId, createdAt` | a voice recording: points at a `localFiles` row (`ownerType: "voice"`) |

Owner references are plain strings: `ownerType "project"` (library, `ownerId = projectId`), `"task"` (attachment; `ownerId` = the task it was
uploaded to), `"voice"` (`ownerId` = voice capture id).

## Row shapes (see `types.ts`)
- `LocalFileRow {id, ownerType, ownerId, folderId|null, name, mime, sizeBytes, sha256, version, versions[newest first], scan, rev, createdAt, updatedAt, removed?, removedUntil?}`
  - `versions[i] = {version, blobId, sizeBytes, sha256, mime, name, at, note?, restoredFrom?}`. `restoreVersion(n)` appends a NEW version
    that references the same immutable blob (no second copy: it cannot hit quota and keeps bytes single-sourced).
  - `removed = {at, undoUntil}` while the user's Undo window is open; the row is hidden from lists, bytes are kept.
- Folder / link / voice rows: see `types.ts`. Every row has an integer `rev` (outbox `baseRev`).

## Deletion
- `remove()` marks the row removed and returns a `FileRemoval` (`undoUntil` ISO, `clockOffsetMs: 0`, `revision`). Undo window =
  `FILE_UNDO_MS = 10_000` ms: the existing approved toast-Undo rule (mock adapter's 10 s, `ROUTE_UNDO_MS`). `undoRemove` before the deadline
  restores it; after it, `conflict` ("Undo window ended").
- `sweepExpiredFileRemovals(db, ctx)` finalises expired removals, one transaction per file: blobs, links, row deleted, tombstone, outbox `delete`.
  The coordinator should call it on profile open and on a timer. Voice recordings follow the online voice cleanup shape (detach + cleanup):
  `removeVoiceCapture` purges the capture row, file row and bytes in one transaction (the UI already confirms first).

## Outbox entity types (payload = ids/revs/sizes/hashes only, never names, notes or bytes)
`file` (create/update/delete), `file-folder`, `task-file-link`, `voice-capture`.
- create file: `{id, ownerType, ownerId, folderId, version, sizeBytes, sha256, mime}`; new version/restore/move/rename/remove/undo: `update` with `baseRev`.
- Bytes are NOT in the outbox: the future upload chain (`initiate -> complete`) reads them from `localFileBlobs` by sha256.

## Gates
Project-owned writes call `assertProjectWritable(db, projectId)` inside the transaction. Task attachments resolve the task in `tasks`
(Personal) or `projectTasks` (individual Project, gate applies) inside the transaction; an unknown task is `not-found`.

## Files of a deleted task (P16 follow-up)
A task soft delete never touches links or bytes (restore within 7 days finds them). `sweepExpiredTaskFiles(db, ctx)` (task-sweep.ts, wired hourly next to `sweepExpiredFileRemovals`) releases the attachments of tasks whose tombstone is older than `TASK_RECOVERY_MS`: link removed (link tombstone + `task-file-link` delete op), and the file purged (bytes, versions, tombstone, `file` delete op) only when no link remains, it is not a Project library / voice file, and its owner task is expired too. Unknown tasks (no row, no tombstone) are never touched. A direct file delete keeps its Undo toast window (unchanged). Project purge (repos/projects/core/purge.ts) uses `releaseTaskAttachmentsInTx` for the Project's tasks.
