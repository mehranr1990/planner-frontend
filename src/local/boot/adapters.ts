// The single seam to the DB / repos / update / install / SW modules written by other agents.
// Boot code imports only from here, so a contract change is one edit.
export { DEVICE_PROFILE, getStorageStatus, requestPersistence, saveDraft, loadDraft, clearDraft, listDrafts, moveDraft } from "@/local/db";
export type { StorageStatus } from "@/local/db";
export { LocalProfileProvider, useLocalProfile, createLocalRepositories, LocalUnavailableError } from "@/local/repos";
export {
  UpdateBanner,
  ReloadRequiredNotice,
  VersionBadge,
  registerDirtySource,
  notifyDirtyChanged,
  persistAllDirty,
  getDirtySources,
} from "@/local/update";
export { registerLocalSw } from "@/local/sw";
export { InstallGuidance, OfflineReadiness, useInstallPrompt, useOfflineReadiness, captureInstallPrompt } from "@/local/install";
export type { LocalDb } from "@/local/db";
