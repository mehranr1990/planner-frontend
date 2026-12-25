// P16 lane E: versioned Backup/Restore engine (library, no UI). Contract: ./CONTRACT.md
import { createBackup as create, type BackupProfileInfo, type CreateBackupOptions, type CreatedBackup } from "./create";
import type { LocalDb } from "../db/types";

export function createBackup(db: LocalDb, profile: BackupProfileInfo, options?: CreateBackupOptions): Promise<CreatedBackup> {
  return create(db, profile, options);
}

export type { BackupProfileInfo, BackupProgress, BackupReport, CreateBackupOptions, CreatedBackup } from "./create";
export { inspectBackup } from "./inspect";
export type { BackupInspection, InspectIssue, InspectOptions, Row } from "./inspect";
export { planRestore } from "./plan";
export type { FinancialCheck, PlanIssue, PlanOptions, RestoreConflict, RestoreMode, RestorePlan, TableCounts } from "./plan";
export { executeRestore, getRestoreState, recoverInterruptedRestore, RestoreFailedError, RestoreTakenOverError, SimulatedCrash } from "./execute";
export type { ExecuteOptions, FaultInjection, RecoveryResult, RestoreJournalRow, RestoreJournalState, RestoreResult, RestoreState } from "./execute";
export { listSnapshots, getSnapshot, discardSnapshot, deleteSnapshots, snapshotDbName } from "./snapshot-store";
export { BackupError } from "./codec";
export { listDirtyCarry, clearDirtyCarry } from "./dirty-carry";
export type { DirtyCarryRow } from "./dirty-carry";
export { estimateBackup, BACKUP_WARN_BYTES, BACKUP_MAX_BYTES } from "./estimate";
export type { BackupEstimate, EstimateOptions } from "./estimate";
export { BACKUP_EXTENSION, FORMAT_VERSION, manifestSchema } from "./manifest";
export type { BackupManifest } from "./manifest";
export { TABLE_POLICY, META_KEY_WHITELIST, findSecretField } from "./policy";
export type { TableClass, TablePolicy } from "./policy";
