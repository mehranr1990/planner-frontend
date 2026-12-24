"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Repositories } from "@/data/repositories";
import {
  classifyStorageError,
  DEVICE_PROFILE,
  onDbClosed,
  openLocalDb,
  type LocalDb,
  type LocalStorageError,
  type ProfileId,
  type ProfileMode,
} from "../db";
import { createLocalRepositories } from "./create";
import { activateProfileForSession, lastActiveProfile, type LocalSession } from "./profile";

/*
 * Opens the active profile's database for the local tree. No network, no
 * session fetch: the session is whatever the injected `getSession` says (the
 * boot code decides where that comes from). Without it, or when it rejects
 * (offline), the last active profile opens, so the app works with no server.
 */

export interface LocalProfileState {
  profile: ProfileId;
  mode: ProfileMode;
  db: LocalDb | null;
  /** "closed": another tab upgraded the schema or the connection was lost; see `reopen`. */
  status: "opening" | "ready" | "error" | "closed";
  error?: LocalStorageError;
  closed: boolean;
  closedReason?: "versionchange" | "close";
  /** Re-opens the profile database. Never called automatically: a closed tab may hold unsaved drafts. */
  reopen: () => void;
  /** Re-resolves the session (after sign-in / sign-out) and switches profile. Data of every profile stays. */
  refreshSession: () => void;
}

export interface LocalProfileProviderProps {
  children: ReactNode;
  /** null = signed out; rejecting = unknown (the last active profile opens). */
  getSession?: () => Promise<LocalSession | null>;
  syncEnabled?: boolean;
}

const LocalProfileContext = createContext<LocalProfileState | null>(null);

type Core = Pick<LocalProfileState, "profile" | "mode" | "db" | "status" | "error" | "closedReason">;

export function LocalProfileProvider({ children, getSession, syncEnabled = false }: LocalProfileProviderProps) {
  const [core, setCore] = useState<Core>({ profile: DEVICE_PROFILE, mode: "no-account", db: null, status: "opening" });
  const [generation, setGeneration] = useState(0);
  const getSessionRef = useRef(getSession);
  getSessionRef.current = getSession;
  const syncRef = useRef(syncEnabled);
  syncRef.current = syncEnabled;

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    setCore((current) => ({ profile: current.profile, mode: current.mode, db: null, status: "opening" }));
    void (async () => {
      try {
        let session: LocalSession | null | undefined;
        try {
          session = getSessionRef.current ? await getSessionRef.current() : undefined;
        } catch {
          session = undefined;
        }
        const target =
          session === undefined ? await lastActiveProfile() : await activateProfileForSession(session, { syncEnabled: syncRef.current });
        const db = await openLocalDb(target.profile);
        if (cancelled) return;
        unsubscribe = onDbClosed(target.profile, (reason) => {
          if (cancelled) return;
          setCore((current) => ({ ...current, db: null, status: "closed", closedReason: reason }));
        });
        setCore({ profile: target.profile, mode: target.mode, db, status: "ready" });
      } catch (error) {
        if (!cancelled) setCore((current) => ({ ...current, db: null, status: "error", error: classifyStorageError(error) }));
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [generation]);

  // openLocalDb drops a closed cached connection by itself, so reopening is just another generation.
  const reopen = useCallback(() => setGeneration((value) => value + 1), []);
  const refreshSession = useCallback(() => setGeneration((value) => value + 1), []);

  const value = useMemo<LocalProfileState>(
    () => ({ ...core, closed: core.status === "closed", reopen, refreshSession }),
    [core, reopen, refreshSession],
  );
  return <LocalProfileContext.Provider value={value}>{children}</LocalProfileContext.Provider>;
}

export function useLocalProfile(): LocalProfileState {
  const value = useContext(LocalProfileContext);
  if (!value) throw new Error("useLocalProfile must be used inside <LocalProfileProvider>.");
  return value;
}

/** The profile's repositories once its database is open; null before that (and while closed). */
export function useLocalRepositories(): Repositories | null {
  const { db } = useLocalProfile();
  return useMemo(() => (db ? createLocalRepositories(db) : null), [db]);
}
