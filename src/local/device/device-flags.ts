"use client";

// Dismissals live in the PROFILE database `meta` table (decision): they describe this profile's data, so a profile
// that is removed shows the notice again, an account profile gets its own, and nothing needs the registry or the
// network. Not user data: no outbox row, so plain meta puts (like drafts) instead of writeAtomic. Failures never
// block use: the flag then only lasts until reload.
import { useCallback, useEffect, useState } from "react";
import type { LocalDb } from "../db/types";

export const DEVICE_FLAG_KEYS = {
  firstUseNotice: "device.firstUseNoticeDismissedAt",
  accountSuggestion: "device.accountSuggestionDismissedAt",
  loginGateSkipped: "device.loginGateSkippedAt",
  persistAsked: "device.persistAskedAt",
} as const;

export type DeviceFlagKey = (typeof DEVICE_FLAG_KEYS)[keyof typeof DEVICE_FLAG_KEYS];

export async function readFlag(db: LocalDb, key: DeviceFlagKey): Promise<boolean> {
  try {
    return (await db.meta.get(key))?.value != null;
  } catch {
    return false;
  }
}

export async function writeFlag(db: LocalDb, key: DeviceFlagKey, now: number = Date.now()): Promise<boolean> {
  try {
    await db.meta.put({ key, value: now });
    return true;
  } catch {
    return false;
  }
}

/** `loading` is true until the stored value is known, so a dismissed notice never flashes on load. */
export function useDeviceFlag(db: LocalDb | null | undefined, key: DeviceFlagKey) {
  const [state, setState] = useState<{ loading: boolean; set: boolean }>({ loading: true, set: false });

  useEffect(() => {
    let alive = true;
    if (!db) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset/sync on dependency change, no cascade (guarded)
      setState({ loading: true, set: false });
      return;
    }
    void readFlag(db, key).then((set) => {
      if (alive) setState({ loading: false, set });
    });
    return () => {
      alive = false;
    };
  }, [db, key]);

  const set = useCallback(() => {
    setState({ loading: false, set: true }); // optimistic: hide now, persist best-effort
    if (db) void writeFlag(db, key);
  }, [db, key]);

  return { loading: state.loading, isSet: state.set, set };
}
