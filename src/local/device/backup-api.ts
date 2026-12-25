// The UI's view of the lane-E backup library (src/local/backup/index.ts). The panels only know this small
// interface, so they are tested with a fake and the coordinator binds the real library with a thin adapter
// (see MOUNTING.md). The adapter closes over `db` and the profile; nothing here touches IndexedDB.

export type RestoreMode = "empty" | "merge" | "import-new" | "replace";

export type BackupIssueKind = "corrupt" | "newer" | "incomplete" | "unsupported" | "too-large" | "unknown";

export interface BackupSummary {
  /** Human label (already localised by the adapter or a key the UI shows as is) -> row count. */
  counts: { label: string; count: number }[];
  fileCount: number;
  fileBytes: number;
  /** Outbox rows the file carries as information (never restored across profiles). */
  unsyncedCount?: number;
  /** Anything the backup could not include, said plainly (e.g. "3 files not on this device"). */
  missing: string[];
}

export interface BackupCreated {
  blob: Blob;
  filename: string;
  summary: BackupSummary;
}

export type InspectionView =
  | {
      ok: true;
      /** Opaque handle the adapter needs back for planning (the parsed archive). */
      handle: unknown;
      createdAt: number | string;
      itemCount: number;
      fileCount: number;
      bytes: number;
    }
  | { ok: false; kind: BackupIssueKind; detail?: string };

export interface PlanView {
  handle: unknown;
  mode: RestoreMode;
  willAdd: number;
  willMerge: number;
  willSkip: number;
  collisions: number;
  conflicts: number;
  /** A pre-restore safety snapshot is taken by the library before writing. */
  snapshot: boolean;
  /** Set when the plan cannot run (e.g. "profile is not empty"). */
  blockedReason?: string;
}

export interface RestoreProgress {
  done: number;
  total: number;
}

export interface RestoreResultView {
  ok: boolean;
  added: number;
  merged: number;
  skipped: number;
  conflicts: number;
  /** When !ok: the earlier data was kept or put back. */
  rolledBack?: boolean;
  error?: unknown;
}

export interface RestoreStateView {
  interrupted: boolean;
}

export interface BackupApi {
  /** The destructive mode exists only when the library exposes it. */
  supportedModes: readonly RestoreMode[];
  createBackup(options?: { includeSyncedFiles?: boolean }): Promise<BackupCreated>;
  inspect(file: File): Promise<InspectionView>;
  plan(inspection: Extract<InspectionView, { ok: true }>, mode: RestoreMode): Promise<PlanView>;
  execute(plan: PlanView, options: { onProgress?: (p: RestoreProgress) => void }): Promise<RestoreResultView>;
  getRestoreState(): Promise<RestoreStateView>;
  recoverInterrupted(): Promise<RestoreResultView>;
}

/** Above this the UI warns before downloading (Blob lives in memory until saved). */
export const LARGE_BACKUP_BYTES = 100 * 1024 * 1024;
