/*
 * What the person is told. "synced" only when nothing at all is left, waiting, set aside or unchecked; "partial" when
 * everything sync carries has moved but this device holds data it does not carry.
 */
import type { RecoveryRow } from "../sync/types";
import type { RunnerState } from "./runner";

export interface EngineStatus {
  link: { accountId: string; status: string; pausedReason?: string } | null;
  held: { record: string; code?: string }[];
  refused: { record: string; code?: string }[];
  conflicts: number;
  waiting: { record: string; reason: string }[];
  keptLocal: string[];
  acknowledged?: { record: string; reason: string }[];
  unapplied?: string[];
  unsupported?: { type: string; count: number }[];
  unsent?: { entity: string; count: number }[];
  differs?: string[];
  stays?: { gap: string; count: number }[];
  scopes?: { status: string }[];
}

/** Project feeds in these states are complete, or their local copy is gone on purpose. */
const SETTLED_SCOPES = new Set(["ACTIVE", "ARCHIVED", "ACCESS_REVOKED", "DELETED"]);
export const unreadScopes = (status: EngineStatus): number => (status.scopes ?? []).filter((scope) => !SETTLED_SCOPES.has(scope.status)).length;

export type Headline =
  | "off" | "checking" | "syncing" | "synced" | "partial" | "pending" | "attention" | "pausedAuth" | "pausedAccount" | "pausedUpgrade"
  | "offline" | "rateLimited" | "serverError" | "error";

export const isOn = (status: EngineStatus | null): boolean => !!status?.link && status.link.status !== "off";

export function headlineOf(run: RunnerState, status: EngineStatus | null, recovery: readonly RecoveryRow[]): Headline {
  if (!status) return "checking";
  if (!isOn(status)) return "off";
  if (run.running) return "syncing";
  if (status.link!.status === "paused") {
    const reason = status.link!.pausedReason;
    return reason === "account" ? "pausedAccount" : reason === "upgrade" ? "pausedUpgrade" : "pausedAuth";
  }
  if (run.failed) return "error";
  const report = run.report;
  if (!report || report.state === "off") return "checking";
  if (report.state === "offline") return "offline";
  if (report.state === "backoff") return report.reason === "rate-limited" ? "rateLimited" : "serverError";
  if (report.state === "busy") return "syncing";
  const attention =
    status.held.length || status.refused.length || status.conflicts || status.waiting.length || status.keptLocal.length || recovery.some((entry) => !entry.recoveredAs) || report.scopeErrors?.length ||
    status.unapplied?.length || status.unsupported?.length || status.unsent?.length || status.differs?.length || unreadScopes(status);
  if (attention) return "attention";
  if (report.state === "synced" && status.link!.status === "linked" && !run.changed) return status.stays?.length || status.acknowledged?.length ? "partial" : "synced";
  return "pending";
}

export const headlineTone = (headline: Headline): "ok" | "wait" | "bad" =>
  headline === "synced" ? "ok" : ["off", "checking", "syncing", "pending", "partial"].includes(headline) ? "wait" : "bad";

/** A waiting or refusal reason as a message key of LocalSync.reasons. Unknown text is never shown raw. */
const REASONS: Record<string, string> = {
  "Time blocks of Project tasks stay on this device": "projectTimeBlock",
  "The server can not add or remove the repeat rule of an existing event": "eventRepeatRule",
  "The server can not move the start of an existing series": "seriesStart",
  "The server can not edit a series that was already split": "seriesSplit",
  "The server can not end a series at a past occurrence": "seriesPast",
  "Sorting a capture is not carried by Sync: the cloud copy stays as it was.": "captureSorting",
  "A reminder counted from a Project or deleted task is not synced yet": "reminderTaskRule",
  "The task is closed or repeats: the cloud keeps this time without the task link.": "timeUnlinked",
  "A timer entry cannot be changed by Sync.": "timerEntry",
  "A day plan with a Project task stays on this device": "dayPlanProjectTask",
  "A habit's type and unit can not be changed in the cloud": "habitUnit",
  "Sorting a capture cannot be undone or sent to a deleted destination by Sync: the cloud copy stays as it was.": "captureSorting",
};
const CODES = new Set([
  "bill-mark-only", "delete-in-undo-window", "versions-not-synced", "upload-pending", "upload-blocked", "upload-not-finished", "server-rejected-upload", "not-downloaded",
  "file-not-downloaded", "file-still-used", "folder-not-empty-on-server", "detach-not-supported", "project-delete-needs-password", "project-not-here",
  "target-not-supported", "project-file-link-not-supported", "task-file-link", "file-not-on-this-device", "file-not-uploaded", "not-synced",
  "ACCOUNT_SUSPENDED", "WORKSPACE_READ_ONLY", "COMMERCIAL_ENTITLEMENT_REQUIRED", "FEATURE_KILLED", "FEATURE_DISABLED", "NOTIFICATIONS_PAUSED",
  "SHARED_ACTIVATION_GATED", "PROJECT_NOT_INDIVIDUAL", "FUTURE_DATE", "ACCOUNT_ARCHIVED", "BUDGET_ARCHIVED", "PAYLOAD_TOO_LARGE",
  "DUPLICATE_ON_SERVER", "NATURAL_KEY_EXISTS", "ID_UNAVAILABLE", "INVALID_OPERATION", "VALIDATION_FAILED", "STALE_REVISION", "CONFLICT",
  "RECURRENCE_MASTER", "NOT_FOUND", "FORBIDDEN",
  "FILE_SOURCE_UNREADABLE", "FILE_TYPE_NOT_ATTACHABLE", "FILE_CONTENT_REFUSED", "UNSCANNED_FILES_BLOCKED", "FILE_ATTACH_FAILED", "FILE_ATTACH_IN_PROGRESS", "LIBRARY_FILE_MISSING", "LIBRARY_FILE_DIFFERS", "FILE_HAS_PROJECT_VERSIONS", "RESOURCE_UNAVAILABLE",
]);

/** Every key reasonKey can return (each needs a message in both languages). */
export const REASON_KEYS: readonly string[] = [...new Set(["unknown", "scope", ...Object.values(REASONS), ...CODES])];

export function reasonKey(reason: string | undefined): string {
  if (!reason) return "unknown";
  // The routine's time zone sentence ends with the zone itself.
  const known = REASONS[reason.replace(/ \([^()]*\)$/, "")];
  if (known) return known;
  if (reason.startsWith("SCOPE_")) return "scope";
  const code = reason.split(":")[0]!;
  return CODES.has(code) ? code : "unknown";
}

/** The parts named by a "not-synced:<a>,<b>" reason (LocalSync.notSyncedParts). */
export const notSyncedParts = (reason: string | undefined): string[] => (reason?.startsWith("not-synced:") ? reason.slice("not-synced:".length).split(",") : []);
