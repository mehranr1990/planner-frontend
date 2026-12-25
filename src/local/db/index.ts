export type {
  ProfileId,
  ProfileMode,
  ProfileRecord,
  LocalDb,
  OutboxOp,
  OutboxRecord,
  OutboxStatus,
  MetaRecord,
  DraftRecord,
  TaskRecord,
  TombstoneRecord,
  SchemaLogRecord,
  StorageErrorKind,
  StorageStatus,
} from "./types";
export { LocalStorageError, classifyStorageError } from "./errors";
export { DEVICE_PROFILE, REGISTRY_DB_NAME, dbNameFor } from "./names";
export {
  profileIdForAccount,
  listProfiles,
  ensureProfile,
  setProfileMode,
  getActiveProfile,
  setActiveProfile,
  removeProfileData,
} from "./registry";
export { openLocalDb, closeLocalDb, onDbClosed, isConnectionClosed } from "./local-db";
export type { ClosedReason } from "./local-db";
export { SCHEMA_VERSION, MIGRATIONS, applyMigrations } from "./schema";
export type { Migration } from "./schema";
export { writeAtomic, listOutbox, countPending, markOutbox } from "./atomic";
export type { EmitOp } from "./atomic";
export { announceLocalChange, subscribeLocalChanges, LOCAL_CHANGE_ORIGIN } from "./change-bus";
export type { LocalChange } from "./change-bus";
export { saveDraft, loadDraft, clearDraft, listDrafts, moveDraft } from "./drafts";
export { getStorageStatus, requestPersistence } from "./storage";
