import type { Table, Transaction } from "dexie";
import { RepositoryError } from "@/data/repositories";
import { checkUpload, UPLOAD_MAX_BYTES, UPLOAD_NAME_MAX, type UploadProblem } from "@/data/file-limits";
import { getStorageStatus, type EmitOp, type LocalDb } from "../db";
import type { LocalRepoContext } from "../repos/shared/context";
import { writeFileDomain } from "./atomic";
import { readBytes, sha256Hex } from "./bytes";
import {
  FILE_UNDO_MS,
  LocalFileError,
  type FileOwnerType,
  type LocalFileBlobRow,
  type LocalFileFolderRow,
  type LocalFileRow,
  type LocalFileVersion,
  type LocalTaskFileLinkRow,
} from "./types";

/*
 * The local file store (design: DESIGN.md). Bytes + metadata + outbox op commit in ONE transaction; hashing and Blob reads happen
 * before it. Owner gating (Project writable / task exists) is a caller-supplied `gate` that runs INSIDE the transaction.
 */

export const T = {
  files: (db: LocalDb) => db.table<LocalFileRow, string>("localFiles"),
  blobs: (db: LocalDb) => db.table<LocalFileBlobRow, string>("localFileBlobs"),
  folders: (db: LocalDb) => db.table<LocalFileFolderRow, string>("localFileFolders"),
  links: (db: LocalDb) => db.table<LocalTaskFileLinkRow, string>("localTaskFileLinks"),
};

export interface OwnerScope {
  ownerType: Exclude<FileOwnerType, "voice">;
  ownerId: string;
  /** Runs inside the write transaction (Project writable, task exists). */
  gate?: (tx: Transaction) => Promise<void>;
  /** Tables the gate reads (e.g. projects, tasks, projectTasks). */
  gateTables?: (db: LocalDb) => Table[];
}

export interface PutInput {
  scope: OwnerScope;
  name: string;
  blob: Blob;
  folderId?: string | null;
  /** Same file, next version. */
  asNewVersionOf?: string;
  note?: string;
  /** Also attach the file to this task in the same transaction. */
  attachToTaskId?: string;
  /** The goal or document a new Project file belongs to. */
  target?: LocalFileRow["target"];
}

export const invalid = (message: string) => new RepositoryError("invalid", message);

const PROBLEM: Record<UploadProblem, string> = {
  type: "Only text, PDF, PNG or JPEG files are allowed",
  empty: "The file is empty",
  "too-large": `The file is larger than ${UPLOAD_MAX_BYTES / (1024 * 1024)} MB`,
};

export function cleanName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > UPLOAD_NAME_MAX) throw invalid(`File names are 1 to ${UPLOAD_NAME_MAX} characters`);
  return trimmed;
}

export function cleanFolderName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > UPLOAD_NAME_MAX) throw invalid(`Folder names are 1 to ${UPLOAD_NAME_MAX} characters`);
  return trimmed;
}

const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

const tombstone = (db: LocalDb, id: string, entityType: string, rev: number, at: number) => db.tombstones.put({ id, entityType, rev, updatedAt: at });

/** Deletes a file with everything hanging off it (bytes, task links) and writes tombstones + outbox deletes. Inside a transaction. */
export async function purgeFileInTx(db: LocalDb, row: LocalFileRow, now: number, emit: EmitOp): Promise<void> {
  await T.blobs(db).where("fileId").equals(row.id).delete();
  const links = await T.links(db).where("fileId").equals(row.id).toArray();
  for (const link of links) {
    await T.links(db).delete(link.id);
    await tombstone(db, link.id, "task-file-link", link.rev, now);
    emit({ entityType: "task-file-link", entityId: link.id, op: "delete", baseRev: link.rev, payload: { id: link.id, taskId: link.taskId, fileId: link.fileId } });
  }
  await T.files(db).delete(row.id);
  await tombstone(db, row.id, "file", row.rev, now);
  emit({ entityType: "file", entityId: row.id, op: "delete", baseRev: row.rev, payload: { id: row.id, ownerType: row.ownerType, ownerId: row.ownerId } });
}

/** Tables a purge touches. */
export const purgeTables = (db: LocalDb): Table[] => [T.files(db), T.blobs(db), T.links(db), db.tombstones];

/** For Project deletion (lane A): purge every library file and folder of a Project. Inside the caller's transaction (include `purgeTables` + `T.folders`). */
export async function purgeProjectFilesInTx(db: LocalDb, projectId: string, now: number, emit: EmitOp): Promise<number> {
  const rows = await T.files(db).where("[ownerType+ownerId]").equals(["project", projectId]).toArray();
  for (const row of rows) await purgeFileInTx(db, row, now, emit);
  const folders = await T.folders(db).where("projectId").equals(projectId).toArray();
  for (const folder of folders) {
    await T.folders(db).delete(folder.id);
    await tombstone(db, folder.id, "file-folder", folder.rev, now);
    emit({ entityType: "file-folder", entityId: folder.id, op: "delete", baseRev: folder.rev, payload: { id: folder.id, projectId } });
  }
  return rows.length;
}

export interface PreparedBytes {
  bytes: ArrayBuffer;
  sha256: string;
}

export async function prepareBytes(blob: Blob): Promise<PreparedBytes> {
  const bytes = await readBytes(blob);
  return { bytes, sha256: await sha256Hex(bytes) };
}

/** Free-space estimate for the "large file" warning (approximate; never blocks by itself). */
export async function estimateRoom(sizeBytes: number): Promise<{ enough: boolean | null; free: number | null; usage: number | null; quota: number | null }> {
  const s = await getStorageStatus();
  if (s.usage === null || s.quota === null) return { enough: null, free: null, usage: s.usage, quota: s.quota };
  const free = Math.max(0, s.quota - s.usage);
  return { enough: sizeBytes <= free, free, usage: s.usage, quota: s.quota };
}

export interface FileStore {
  put(input: PutInput): Promise<LocalFileRow>;
  get(fileId: string): Promise<LocalFileRow | undefined>;
  list(ownerType: Exclude<FileOwnerType, "voice">, ownerId: string): Promise<LocalFileRow[]>;
  /** Current (or given) version's bytes after a sha256 check; throws LocalFileError integrity / missing-bytes. */
  getBytes(fileId: string, version?: number): Promise<Blob>;
  restoreVersion(scope: OwnerScope, fileId: string, version: number): Promise<LocalFileRow>;
  rename(scope: OwnerScope, fileId: string, name: string): Promise<void>;
  moveFile(scope: OwnerScope, fileId: string, folderId: string | null): Promise<void>;
  remove(scope: OwnerScope, fileId: string): Promise<{ row: LocalFileRow; undoUntil: number }>;
  undoRemove(scope: OwnerScope, fileId: string): Promise<void>;
  createFolder(scope: OwnerScope, name: string): Promise<LocalFileFolderRow>;
  renameFolder(scope: OwnerScope, folderId: string, name: string): Promise<void>;
  removeFolder(scope: OwnerScope, folderId: string): Promise<void>;
  listFolders(projectId: string): Promise<LocalFileFolderRow[]>;
  attach(scope: OwnerScope, taskId: string, fileId: string): Promise<void>;
  detach(scope: OwnerScope, taskId: string, fileId: string): Promise<void>;
}

async function linkInTx(db: LocalDb, taskId: string, fileId: string, at: number, emit: EmitOp): Promise<void> {
  const id = `${taskId}:${fileId}`;
  if (await T.links(db).get(id)) return;
  await T.links(db).add({ id, taskId, fileId, attachedAt: at, rev: 1 });
  emit({ entityType: "task-file-link", entityId: id, op: "create", payload: { id, taskId, fileId } });
}

export function createFileStore(db: LocalDb, ctx: LocalRepoContext): FileStore {
  const tablesOf = (scope: OwnerScope, extra: Table[]): Table[] => [...extra, ...(scope.gateTables?.(db) ?? [])];

  /** Reads inside the caller's transaction: the live (not removed) file of this owner. */
  const owned = async (scope: OwnerScope, fileId: string): Promise<LocalFileRow> => {
    const row = await T.files(db).get(fileId);
    if (!row || row.removed || row.ownerType !== scope.ownerType || row.ownerId !== scope.ownerId) throw new RepositoryError("not-found", `No file ${fileId}`);
    return row;
  };

  const requireFolder = async (projectId: string, folderId: string) => {
    const folder = await T.folders(db).get(folderId);
    if (!folder || folder.projectId !== projectId) throw new RepositoryError("not-found", `No folder ${folderId}`);
    return folder;
  };

  const store: FileStore = {
    async put({ scope, name: rawName, blob, folderId = null, asNewVersionOf, note, attachToTaskId, target }) {
      const name = cleanName(rawName);
      const check = checkUpload({ name, type: blob.type, size: blob.size });
      if (!check.ok) throw invalid(PROBLEM[check.problem]);
      if (folderId && scope.ownerType !== "project") throw invalid("Only Project files live in folders");
      const { bytes, sha256 } = await prepareBytes(blob);
      const at = ctx.clock();
      const blobId = ctx.newId();
      const newId = ctx.newId();
      const subject = { name, sizeBytes: blob.size };
      const tables = tablesOf(scope, [T.files(db), T.blobs(db), ...(folderId ? [T.folders(db)] : []), ...(attachToTaskId ? [T.links(db)] : [])]);
      return writeFileDomain(db, tables, subject, async (tx, emit) => {
        await scope.gate?.(tx);
        if (folderId) await requireFolder(scope.ownerId, folderId);
        const version: LocalFileVersion = { version: 1, blobId, sizeBytes: blob.size, sha256, mime: check.mime, name, at, ...(note ? { note } : {}) };
        if (asNewVersionOf) {
          const before = await owned(scope, asNewVersionOf);
          version.version = Math.max(...before.versions.map((v) => v.version)) + 1;
          const row: LocalFileRow = { ...before, name, mime: check.mime, sizeBytes: blob.size, sha256, version: version.version, versions: [version, ...before.versions], rev: before.rev + 1, updatedAt: at };
          await T.blobs(db).add({ id: blobId, fileId: row.id, sizeBytes: blob.size, sha256, bytes });
          await T.files(db).put(row);
          emit({ entityType: "file", entityId: row.id, op: "update", baseRev: before.rev, payload: { id: row.id, version: row.version, sizeBytes: row.sizeBytes, sha256, mime: row.mime } });
          return row;
        }
        const row: LocalFileRow = {
          id: newId,
          ownerType: scope.ownerType,
          ownerId: scope.ownerId,
          folderId,
          ...(target ? { target } : {}),
          name,
          mime: check.mime,
          sizeBytes: blob.size,
          sha256,
          version: 1,
          versions: [version],
          scan: "not-scanned-local",
          rev: 1,
          createdAt: at,
          updatedAt: at,
        };
        await T.blobs(db).add({ id: blobId, fileId: row.id, sizeBytes: blob.size, sha256, bytes });
        await T.files(db).add(row);
        emit({ entityType: "file", entityId: row.id, op: "create", payload: { id: row.id, ownerType: row.ownerType, ownerId: row.ownerId, folderId, version: 1, sizeBytes: row.sizeBytes, sha256, mime: row.mime } });
        if (attachToTaskId) await linkInTx(db, attachToTaskId, row.id, at, emit);
        return row;
      });
    },

    get: (fileId) => T.files(db).get(fileId),

    list: async (ownerType, ownerId) => {
      const rows = await T.files(db).where("[ownerType+ownerId]").equals([ownerType, ownerId]).toArray();
      return rows.filter((row) => !row.removed).sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async getBytes(fileId, version) {
      const row = await T.files(db).get(fileId);
      if (!row || row.removed) throw new RepositoryError("not-found", `No file ${fileId}`);
      const wanted = row.versions.find((v) => v.version === (version ?? row.version));
      if (!wanted) throw new RepositoryError("not-found", `No version ${version} of ${row.name}`);
      const stored = await T.blobs(db).get(wanted.blobId);
      if (!stored) throw new LocalFileError("missing-bytes", wanted.name, wanted.sizeBytes);
      if (stored.bytes.byteLength !== wanted.sizeBytes || (await sha256Hex(stored.bytes)) !== wanted.sha256) throw new LocalFileError("integrity", wanted.name, wanted.sizeBytes);
      return new Blob([stored.bytes], { type: wanted.mime });
    },

    async restoreVersion(scope, fileId, version) {
      const preview = await owned(scope, fileId);
      return writeFileDomain(db, tablesOf(scope, [T.files(db)]), { name: preview.name, sizeBytes: preview.sizeBytes }, async (tx, emit) => {
        await scope.gate?.(tx);
        const before = await owned(scope, fileId);
        const old = before.versions.find((v) => v.version === version);
        if (!old || version === before.version) throw invalid("Pick an older version");
        // The bytes are immutable and shared: the restored version points at the same blob (no second copy, cannot hit quota).
        const next: LocalFileVersion = { ...old, version: Math.max(...before.versions.map((v) => v.version)) + 1, at: ctx.clock(), restoredFrom: version };
        delete next.note;
        const row: LocalFileRow = { ...before, name: old.name, mime: old.mime, sizeBytes: old.sizeBytes, sha256: old.sha256, version: next.version, versions: [next, ...before.versions], rev: before.rev + 1, updatedAt: next.at };
        await T.files(db).put(row);
        emit({ entityType: "file", entityId: row.id, op: "update", baseRev: before.rev, payload: { id: row.id, version: row.version, restoredFrom: version, sizeBytes: row.sizeBytes, sha256: row.sha256, mime: row.mime } });
        return row;
      });
    },

    async rename(scope, fileId, rawName) {
      const name = cleanName(rawName);
      await writeFileDomain(db, tablesOf(scope, [T.files(db)]), { name }, async (tx, emit) => {
        await scope.gate?.(tx);
        const before = await owned(scope, fileId);
        await T.files(db).put({ ...before, name, rev: before.rev + 1, updatedAt: ctx.clock() });
        emit({ entityType: "file", entityId: fileId, op: "update", baseRev: before.rev, payload: { id: fileId, renamed: true } });
      });
    },

    async moveFile(scope, fileId, folderId) {
      await writeFileDomain(db, tablesOf(scope, [T.files(db), T.folders(db)]), { name: fileId }, async (tx, emit) => {
        await scope.gate?.(tx);
        const before = await owned(scope, fileId);
        if (folderId) await requireFolder(scope.ownerId, folderId);
        if (before.folderId === folderId) return;
        await T.files(db).put({ ...before, folderId, rev: before.rev + 1, updatedAt: ctx.clock() });
        emit({ entityType: "file", entityId: fileId, op: "update", baseRev: before.rev, payload: { id: fileId, folderId } });
      });
    },

    async remove(scope, fileId) {
      const preview = await owned(scope, fileId);
      return writeFileDomain(db, tablesOf(scope, [T.files(db)]), { name: preview.name }, async (tx, emit) => {
        await scope.gate?.(tx);
        const before = await owned(scope, fileId);
        const at = ctx.clock();
        const undoUntil = at + FILE_UNDO_MS;
        const row: LocalFileRow = { ...before, removed: { at, undoUntil }, removedUntil: undoUntil, rev: before.rev + 1, updatedAt: at };
        await T.files(db).put(row);
        emit({ entityType: "file", entityId: fileId, op: "update", baseRev: before.rev, payload: { id: fileId, removed: true, undoUntil } });
        return { row, undoUntil };
      });
    },

    async undoRemove(scope, fileId) {
      await writeFileDomain(db, tablesOf(scope, [T.files(db)]), { name: fileId }, async (tx, emit) => {
        await scope.gate?.(tx);
        const before = await T.files(db).get(fileId);
        if (!before || before.ownerType !== scope.ownerType || before.ownerId !== scope.ownerId) throw new RepositoryError("not-found", `No file ${fileId}`);
        if (!before.removed || before.removed.undoUntil <= ctx.clock()) throw new RepositoryError("conflict", "Undo window ended");
        const { removed: _removed, removedUntil: _until, ...rest } = before;
        await T.files(db).put({ ...rest, rev: before.rev + 1, updatedAt: ctx.clock() });
        emit({ entityType: "file", entityId: fileId, op: "update", baseRev: before.rev, payload: { id: fileId, removed: false } });
      });
    },

    async createFolder(scope, rawName) {
      const name = cleanFolderName(rawName);
      const id = ctx.newId();
      return writeFileDomain(db, tablesOf(scope, [T.folders(db)]), { name }, async (tx, emit) => {
        await scope.gate?.(tx);
        const key = nameKey(name);
        const siblings = await T.folders(db).where("projectId").equals(scope.ownerId).toArray();
        if (siblings.some((f) => f.nameKey === key)) throw new RepositoryError("conflict", "A folder with this name exists");
        const at = ctx.clock();
        const row: LocalFileFolderRow = { id, projectId: scope.ownerId, name, nameKey: key, rev: 1, createdAt: at, updatedAt: at };
        await T.folders(db).add(row);
        emit({ entityType: "file-folder", entityId: id, op: "create", payload: { id, projectId: scope.ownerId } });
        return row;
      });
    },

    async renameFolder(scope, folderId, rawName) {
      const name = cleanFolderName(rawName);
      await writeFileDomain(db, tablesOf(scope, [T.folders(db)]), { name }, async (tx, emit) => {
        await scope.gate?.(tx);
        const before = await requireFolder(scope.ownerId, folderId);
        const key = nameKey(name);
        const siblings = await T.folders(db).where("projectId").equals(scope.ownerId).toArray();
        if (siblings.some((f) => f.id !== folderId && f.nameKey === key)) throw new RepositoryError("conflict", "A folder with this name exists");
        await T.folders(db).put({ ...before, name, nameKey: key, rev: before.rev + 1, updatedAt: ctx.clock() });
        emit({ entityType: "file-folder", entityId: folderId, op: "update", baseRev: before.rev, payload: { id: folderId, renamed: true } });
      });
    },

    async removeFolder(scope, folderId) {
      await writeFileDomain(db, tablesOf(scope, [T.folders(db), T.files(db), db.tombstones]), { name: folderId }, async (tx, emit) => {
        await scope.gate?.(tx);
        const before = await requireFolder(scope.ownerId, folderId);
        // A file inside its Undo window still occupies the folder (Undo must be able to put it back).
        const inside = await T.files(db).where("folderId").equals(folderId).count();
        if (inside > 0) throw new RepositoryError("conflict", "Folder is not empty");
        await T.folders(db).delete(folderId);
        await tombstone(db, folderId, "file-folder", before.rev, ctx.clock());
        emit({ entityType: "file-folder", entityId: folderId, op: "delete", baseRev: before.rev, payload: { id: folderId, projectId: scope.ownerId } });
      });
    },

    listFolders: async (projectId) => (await T.folders(db).where("projectId").equals(projectId).toArray()).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),

    async attach(scope, taskId, fileId) {
      await writeFileDomain(db, tablesOf(scope, [T.files(db), T.links(db)]), { name: fileId }, async (tx, emit) => {
        await scope.gate?.(tx);
        await owned(scope, fileId);
        await linkInTx(db, taskId, fileId, ctx.clock(), emit);
      });
    },

    async detach(scope, taskId, fileId) {
      await writeFileDomain(db, tablesOf(scope, [T.links(db), db.tombstones]), { name: fileId }, async (tx, emit) => {
        await scope.gate?.(tx);
        const id = `${taskId}:${fileId}`;
        const link = await T.links(db).get(id);
        if (!link) throw new RepositoryError("not-found", "The file is not attached to this task");
        await T.links(db).delete(id);
        await tombstone(db, id, "task-file-link", link.rev, ctx.clock());
        emit({ entityType: "task-file-link", entityId: id, op: "delete", baseRev: link.rev, payload: { id, taskId, fileId } });
      });
    },
  };
  return store;
}

export interface SweepResult {
  finalized: number;
  freedBytes: number;
  failed: { fileId: string; name: string; error: unknown }[];
}

/**
 * Finalises user deletions whose Undo window has ended: bytes, links and the row are deleted (tombstone + outbox delete).
 * One transaction per file, so one failure never blocks the rest. Never touches a file that was not deleted by the user.
 */
export async function sweepExpiredFileRemovals(db: LocalDb, ctx: LocalRepoContext): Promise<SweepResult> {
  const due = await T.files(db).where("removedUntil").belowOrEqual(ctx.clock()).toArray();
  const result: SweepResult = { finalized: 0, freedBytes: 0, failed: [] };
  for (const candidate of due) {
    try {
      const freed = await writeFileDomain(db, purgeTables(db), { name: candidate.name, sizeBytes: candidate.sizeBytes }, async (_tx, emit) => {
        const row = await T.files(db).get(candidate.id);
        // Undone from another tab, or already swept: nothing to do.
        if (!row?.removed || row.removed.undoUntil > ctx.clock()) return -1;
        const blobs = await T.blobs(db).where("fileId").equals(row.id).toArray();
        await purgeFileInTx(db, row, ctx.clock(), emit);
        return blobs.reduce((sum, b) => sum + b.sizeBytes, 0);
      });
      if (freed >= 0) {
        result.finalized += 1;
        result.freedBytes += freed;
      }
    } catch (error) {
      result.failed.push({ fileId: candidate.id, name: candidate.name, error });
    }
  }
  return result;
}
