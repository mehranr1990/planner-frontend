export type FileOwnerType = "project" | "task" | "voice";

/** The approved toast-Undo window for a user deletion (mock adapter 10 s, ROUTE_UNDO_MS). Not a retention policy. */
export const FILE_UNDO_MS = 10_000;

export interface LocalFileVersion {
  version: number;
  blobId: string;
  sizeBytes: number;
  sha256: string;
  mime: string;
  name: string;
  /** Epoch ms. */
  at: number;
  note?: string;
  restoredFrom?: number;
}

export interface RecordTarget {
  kind: "GOAL" | "DOCUMENT";
  id: string;
}

export interface LocalFileRow {
  id: string;
  ownerType: FileOwnerType;
  ownerId: string;
  folderId: string | null;
  /** A Project file that belongs to one of the Project's goals or documents (local id). Set once, with the file. */
  target?: RecordTarget;
  name: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  version: number;
  /** Newest first. */
  versions: LocalFileVersion[];
  /** Local files are never server-scanned; cloud upload keeps the server scan/auth path. */
  scan: "not-scanned-local";
  rev: number;
  createdAt: number;
  updatedAt: number;
  /** Open user-deletion window; bytes are kept until the sweep. */
  removed?: { at: number; undoUntil: number };
  /** Mirror of `removed.undoUntil` (indexed). */
  removedUntil?: number;
}

export interface LocalFileBlobRow {
  id: string;
  fileId: string;
  sizeBytes: number;
  sha256: string;
  bytes: ArrayBuffer;
}

export interface LocalFileFolderRow {
  id: string;
  projectId: string;
  name: string;
  /** Lower-cased trimmed name: folder names are unique per Project. */
  nameKey: string;
  rev: number;
  createdAt: number;
  updatedAt: number;
}

export interface LocalTaskFileLinkRow {
  /** `${taskId}:${fileId}` */
  id: string;
  taskId: string;
  fileId: string;
  attachedAt: number;
  rev: number;
}

export interface LocalVoiceCaptureRow {
  id: string;
  fileId: string;
  durationMs: number;
  sampleRate: number;
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export type LocalFileErrorKind = "quota" | "aborted" | "integrity" | "missing-bytes" | "closed" | "unavailable" | "unknown";

const formatBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);

/** A storage/integrity failure that names WHICH file was affected. Nothing is left half-written. */
export class LocalFileError extends Error {
  readonly kind: LocalFileErrorKind;
  readonly fileName: string;
  readonly sizeBytes?: number;
  declare cause?: unknown;
  constructor(kind: LocalFileErrorKind, fileName: string, sizeBytes?: number, cause?: unknown) {
    const size = sizeBytes === undefined ? "" : ` (${formatBytes(sizeBytes)})`;
    const why: Record<LocalFileErrorKind, string> = {
      quota: "could not be saved: device storage is full",
      aborted: "could not be saved: the write was interrupted, nothing was stored",
      integrity: "is damaged: its stored bytes no longer match their checksum",
      "missing-bytes": "is damaged: its stored bytes are missing",
      closed: "could not be saved: the database connection is closed, reload the page",
      unavailable: "could not be saved: device storage is unavailable",
      unknown: "could not be saved",
    };
    super(`"${fileName}"${size} ${why[kind]}`);
    this.name = "LocalFileError";
    this.kind = kind;
    this.fileName = fileName;
    if (sizeBytes !== undefined) this.sizeBytes = sizeBytes;
    this.cause = cause;
  }
}
