// Tab-wide "this tab is stale" flag. Non-React code (repositories) reads it through assertWritable().
import { useSyncExternalStore } from "react";

export type ReloadReason = "new-version" | "db-upgraded" | "db-closed";
export interface ReloadRequired {
  reason: ReloadReason;
}

let current: ReloadRequired | null = null;
const listeners = new Set<() => void>();

export function getReloadRequired(): ReloadRequired | null {
  return current;
}

/** First reason wins: it is the one that explains why writes stopped. */
export function setReloadRequired(reason: ReloadReason): void {
  if (current) return;
  current = { reason };
  for (const l of [...listeners]) l();
}

export function subscribeReloadRequired(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

export function __resetReloadRequired(): void {
  current = null;
  for (const l of [...listeners]) l();
}

/** Shape-compatible with the DB agent's LocalStorageError (kind "closed"), without importing it. */
export class ReloadRequiredError extends Error {
  kind = "closed" as const;
  reason: ReloadReason;
  constructor(reason: ReloadReason) {
    super(`Local writes are disabled in this tab (${reason}); reload the page`);
    this.name = "LocalStorageError";
    this.reason = reason;
  }
}

export function assertWritable(): void {
  if (current) throw new ReloadRequiredError(current.reason);
}

export type WriteGuard = { allowed: true } | { allowed: false; reason: ReloadReason };

export function useWriteGuard(): WriteGuard {
  const state = useSyncExternalStore(subscribeReloadRequired, getReloadRequired, () => null);
  return state ? { allowed: false, reason: state.reason } : { allowed: true };
}
