// Pure decisions for the device/account UX. No React, no storage, no network.
import type { ProfileMode, StorageErrorKind, StorageStatus } from "../db/types";
import type { OfflineState } from "../install/readiness";

/* ---- typed confirmation ---- */

/** Arabic keyboard letters and every digit system fold to one form, so a Persian user typing "حذف" matches however it was typed. */
export function normalizePhrase(input: string): string {
  return input
    .normalize("NFKC")
    .replace(/ي/g, "ی") // ي -> ی
    .replace(/ك/g, "ک") // ك -> ک
    .replace(/[​-‏‪-‮⁦-⁩]/g, "") // zero-width and bidi marks
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("en");
}

/** Strict: the whole input must be the phrase (no substring, no empty phrase). */
export function isPhraseConfirmed(input: string, phrase: string): boolean {
  const want = normalizePhrase(phrase);
  return want.length > 0 && normalizePhrase(input) === want;
}

/* ---- storage ---- */

export type StorageErrorKey = StorageErrorKind;
const KINDS: readonly StorageErrorKind[] = ["quota", "blocked-version", "version-downgrade", "closed", "unavailable", "aborted", "unknown"];

/** Any thrown value -> the message key (LocalStorageError.kind when present, else "unknown"). */
export function storageErrorKind(e: unknown): StorageErrorKind {
  const kind = (e as { kind?: unknown } | null)?.kind;
  return typeof kind === "string" && (KINDS as readonly string[]).includes(kind) ? (kind as StorageErrorKind) : "unknown";
}

export type PersistOutcome = "granted" | "refused" | "unsupported";

/** `requestPersistence()` returns false for both "refused" and "no API"; tell them apart by feature detection. */
export function persistOutcome(granted: boolean, supported: boolean): PersistOutcome {
  if (granted) return "granted";
  return supported ? "refused" : "unsupported";
}

export function persistSupported(): boolean {
  return typeof navigator !== "undefined" && !!navigator.storage && typeof navigator.storage.persist === "function";
}

export function storagePercent(s: StorageStatus): number | null {
  return s.ratio === null ? null : Math.min(100, Math.max(0, Math.round(s.ratio * 100)));
}

/** Binary units, language-neutral (the number itself is formatted by the caller's locale). */
export function splitBytes(bytes: number): { value: number; unit: "B" | "KB" | "MB" | "GB" } {
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = Math.max(0, bytes);
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return { value: i === 0 ? Math.round(value) : Math.round(value * 10) / 10, unit: units[i]! };
}

/* ---- status strip ---- */

export type CloudCopyKey = "modeNoAccount" | "modeAccountOff" | "modeAccountOn";
export interface CloudStatus {
  /** Never "syncing": the engine does not exist in this version. */
  state: "off" | "not-available";
  copy: CloudCopyKey;
}

export function cloudStatus(mode: ProfileMode): CloudStatus {
  if (mode === "account-sync-on") return { state: "not-available", copy: "modeAccountOn" };
  if (mode === "account-sync-off") return { state: "off", copy: "modeAccountOff" };
  return { state: "off", copy: "modeNoAccount" };
}

export type OfflineCopyKey = "ready" | "preparing" | "notReady" | "updateWaiting" | "unsupported" | "noData";

/** Offline readiness = shell cached (from the install/SW module) AND the local database open. */
export function offlineCopy(input: { supported: boolean; state: OfflineState; dataOpen: boolean }): OfflineCopyKey {
  if (!input.supported) return "unsupported";
  if (input.state === "not-ready") return "notReady";
  if (input.state === "preparing") return "preparing";
  if (!input.dataOpen) return "noData";
  return input.state === "update-waiting" ? "updateWaiting" : "ready";
}

/** Tone for a non-colour-only indicator (the UI also prints the word). */
export function offlineTone(key: OfflineCopyKey): "ok" | "wait" | "bad" {
  return key === "ready" || key === "updateWaiting" ? "ok" : key === "preparing" ? "wait" : "bad";
}
