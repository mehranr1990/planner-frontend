"use client";

/* One engine and one runner per open profile database; Settings uses the same pair as the automatic triggers. */
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { apiOrigin } from "@/api/config";
import { getApiClient, isLiveApi } from "@/api/runtime";
import { useOptionalLocalAccount } from "../account/provider";
import { setProfileMode, subscribeLocalChanges, type LocalDb, type ProfileId } from "../db";
import { useLocalProfile } from "../repos/provider";
import { createAppProjectLifecycle, createAppSyncEngine } from "../sync";
import type { SyncEngine } from "../sync/engine";
import { readLink } from "../sync/tables";
import { createSyncRunner, type RunnerState, type SyncRunner } from "./runner";

export interface SyncContextValue {
  db: LocalDb;
  profileId: ProfileId;
  engine: SyncEngine;
  runner: SyncRunner;
  /** Absent in tests that build no transport. */
  projects?: ReturnType<typeof createAppProjectLifecycle>;
}

export const SyncContext = createContext<SyncContextValue | null>(null);

/** A build without an API (mock mode, no origin) has nothing to sync with. */
export function syncAvailable(): boolean {
  try {
    return isLiveApi() || apiOrigin() !== "";
  } catch {
    return false;
  }
}

export function createSyncContext(db: LocalDb, profileId: ProfileId, engine: SyncEngine): SyncContextValue {
  const runner = createSyncRunner({
    isOn: async () => {
      const link = await readLink(db);
      return !!link && link.status !== "off";
    },
    cycle: () => engine.runOnce(),
    lastSeq: async () => (await db.outbox.orderBy("seq").last())?.seq ?? 0,
    subscribeChanges: (listener) => subscribeLocalChanges(db.name, (change) => listener(change.tables)),
    subscribeSettings: (listener) => {
      if (typeof BroadcastChannel === "undefined") return () => undefined;
      // The channels the preference and planner stores announce a change on.
      const channels = ["mp-preferences", "mp-planner"].map((name) => new BroadcastChannel(name));
      for (const channel of channels) channel.onmessage = () => listener();
      return () => channels.forEach((channel) => channel.close());
    },
  });
  return { db, profileId, engine, runner };
}

export function SyncProvider({ db, children }: { db: LocalDb; children: ReactNode }) {
  const { profile } = useLocalProfile();
  // The provider is remounted with every database; the id is the one that belongs to this one.
  const [profileId] = useState(profile);
  const value = useMemo(
    () => {
      if (!syncAvailable()) return null;
      const context = createSyncContext(db, profileId, createAppSyncEngine({ db, profileId, client: getApiClient(), apiOrigin: apiOrigin() }));
      return { ...context, projects: createAppProjectLifecycle({ db, engine: context.engine, client: getApiClient(), apiOrigin: apiOrigin() }) };
    },
    [db, profileId],
  );
  useEffect(() => {
    value?.runner.start();
    return () => value?.runner.stop();
  }, [value]);
  // Signing out (or into somebody else) must show at once as paused, not at the next interval.
  const account = useOptionalLocalAccount();
  const who = !account || account.session === "checking" || account.session === "unknown" ? undefined : (account.userId ?? "");
  const before = useRef(who);
  useEffect(() => {
    const changed = before.current !== undefined && who !== undefined && who !== before.current;
    if (who !== undefined) before.current = who;
    if (changed) void value?.runner.syncNow();
  }, [who, value]);
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export const useSync = (): SyncContextValue | null => useContext(SyncContext);

const IDLE: RunnerState = { on: null, running: false, report: null, failed: false, changed: false, retryAt: null, serverUntil: null, lastSyncedAt: null, revision: 0 };
const noop = () => () => undefined;

export function useRunnerState(sync: SyncContextValue | null): RunnerState {
  return useSyncExternalStore(sync?.runner.subscribe ?? noop, sync?.runner.getState ?? (() => IDLE), () => IDLE);
}

/** Remembered with the profile (Backup manifests and diagnostics read it); the link row stays the truth. */
export function rememberMode(profileId: ProfileId, on: boolean): Promise<void> {
  return setProfileMode(profileId, on ? "account-sync-on" : profileId.startsWith("acct-") ? "account-sync-off" : "no-account");
}
