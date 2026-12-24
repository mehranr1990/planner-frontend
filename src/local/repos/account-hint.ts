"use client";

import { useSyncExternalStore } from "react";

/*
 * Optional, cached last-known account marker (written by whoever signs in).
 * A display hint only: local use never requires it and it never decides which
 * profile opens.
 */
export const ACCOUNT_HINT_KEY = "planexa.local.accountHint";

export interface AccountHint {
  userId: string;
  label?: string;
  at?: number;
}

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedHint: AccountHint | null = null;

function parse(raw: string | null): AccountHint | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (value && typeof value === "object" && typeof (value as AccountHint).userId === "string") return value as AccountHint;
  } catch {
    // corrupt marker: treated as absent
  }
  return null;
}

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(ACCOUNT_HINT_KEY);
  } catch {
    return null;
  }
}

export function readAccountHint(): AccountHint | null {
  return parse(readRaw());
}

export function writeAccountHint(hint: AccountHint | null): void {
  try {
    if (hint) window.localStorage.setItem(ACCOUNT_HINT_KEY, JSON.stringify(hint));
    else window.localStorage.removeItem(ACCOUNT_HINT_KEY);
  } catch {
    // storage blocked: the hint is optional
  }
  for (const listener of listeners) listener();
}

function snapshot(): AccountHint | null {
  const raw = readRaw();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedHint = parse(raw);
  }
  return cachedHint;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === ACCOUNT_HINT_KEY || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The cached last-known account, or null. Never required; never fetched. */
export function useOptionalAccountHint(): AccountHint | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
