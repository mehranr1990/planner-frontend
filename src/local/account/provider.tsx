"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listProfiles, profileIdForAccount, type ProfileId } from "../db";
import { useLocalProfile } from "../repos/provider";
import { persistAllDirty } from "../update/dirty-guard";
import { deriveSessionView, type SessionProbe, type SessionView } from "./probe";
import {
  dismissTransition as dismissStoredTransition,
  readLastSession,
  readTransition,
  writeDeclinedUser,
  type CachedSession,
  type ProfileTransition,
} from "./session-cache";
import type { LocalSessionSource } from "./source";

/*
 * What the open local tab knows about the account. It only OBSERVES: it never changes the open profile by
 * itself. A different signed-in account shows `mismatch`; the profile changes only when the person calls
 * switchToAccount / switchToDevice (which reopens the other profile's own database; nothing is copied).
 */
export interface LocalAccountState {
  /** "checking" until the first answer of this page load. */
  session: SessionView | "checking";
  expiredByClock: boolean;
  userId?: string;
  label?: string;
  /** The open profile and the account it belongs to (undefined = the device profile). */
  openProfile: ProfileId;
  openAccountRef?: string;
  /** Signed in as an account whose profile is NOT the open one. */
  mismatch: boolean;
  /** The person chose "keep what is open" in this tab. */
  mismatchKept: boolean;
  transition: ProfileTransition | null;
  dismissTransition: () => Promise<void>;
  keepCurrent: () => Promise<void>;
  switchToAccount: () => Promise<void>;
  switchToDevice: () => Promise<void>;
  recheck: () => Promise<void>;
  signOut: () => Promise<"signed-out" | "failed">;
}

const Ctx = createContext<LocalAccountState | null>(null);

const RECHECK_MIN_MS = 15_000;
const RECHECK_EVERY_MS = 120_000;

export function LocalAccountProvider({ source, children }: { source: LocalSessionSource; children: ReactNode }) {
  const profile = useLocalProfile();
  const [probe, setProbe] = useState<SessionProbe | null>(() => source.last());
  const [cached, setCached] = useState<CachedSession | undefined>();
  const [transition, setTransition] = useState<ProfileTransition | null>(null);
  const [openAccountRef, setOpenAccountRef] = useState<string | undefined>();
  const [expected, setExpected] = useState<ProfileId | undefined>();
  const [kept, setKept] = useState<string | null>(null);
  const lastProbeAt = useRef(0);

  const recheck = useCallback(async () => {
    lastProbeAt.current = Date.now();
    const next = await source.probe();
    setProbe(next);
    setCached(await readLastSession());
  }, [source]);

  // First answer: reuse the boot probe when there is one (no second request), otherwise ask once.
  useEffect(() => {
    void readLastSession().then(setCached);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first probe result is applied once on mount
    if (!source.last()) void recheck();
    else lastProbeAt.current = Date.now();
  }, [source, recheck]);

  // Re-observe on focus / coming back online / slowly while the tab stays open. Observation only.
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastProbeAt.current >= RECHECK_MIN_MS) void recheck();
    };
    window.addEventListener("focus", again);
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", again);
    const timer = window.setInterval(again, RECHECK_EVERY_MS);
    return () => {
      window.removeEventListener("focus", again);
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", again);
      window.clearInterval(timer);
    };
  }, [recheck]);

  // Which account (if any) the OPEN profile belongs to, and the pending "kept separate" notice.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [profiles, stored] = await Promise.all([listProfiles().catch(() => []), readTransition()]);
      if (cancelled) return;
      setOpenAccountRef(profiles.find((p) => p.id === profile.profile)?.accountRef);
      setTransition(stored && stored.dismissedAt === undefined && stored.to === profile.profile ? stored : null);
    })();
    return () => {
      cancelled = true;
    };
  }, [profile.profile, profile.status]);

  const userId = probe?.kind === "signed-in" ? probe.userId : undefined;
  useEffect(() => {
    let cancelled = false;
    if (!userId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the expected profile when the session user disappears
      setExpected(undefined);
      return;
    }
    void profileIdForAccount(userId).then((id) => {
      if (!cancelled) setExpected(id);
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

// eslint-disable-next-line react-hooks/purity -- the expiry decision needs the current time on every render
  const { view, expiredByClock } = deriveSessionView(probe, cached, Date.now());
  const mismatch = view === "signed-in" && expected !== undefined && profile.status === "ready" && expected !== profile.profile;

  const switchTo = useCallback(
    async (target: Parameters<LocalSessionSource["requestSwitch"]>[0]) => {
      // Unsaved input goes first; the provider then reopens the other profile's database.
      await persistAllDirty().catch(() => undefined);
      source.requestSwitch(target);
      setKept(null);
      profile.refreshSession();
    },
    [source, profile],
  );

  const value = useMemo<LocalAccountState>(
    () => ({
      session: probe === null && !cached ? "checking" : view,
      expiredByClock,
      ...(userId ? { userId } : {}),
      ...(probe?.kind === "signed-in" && probe.label ? { label: probe.label } : {}),
      openProfile: profile.profile,
      ...(openAccountRef ? { openAccountRef } : {}),
      mismatch,
      mismatchKept: kept !== null && kept === userId,
      transition,
      dismissTransition: async () => {
        setTransition(null);
        await dismissStoredTransition(Date.now());
      },
      keepCurrent: async () => {
        if (!userId) return;
        setKept(userId);
        await writeDeclinedUser(userId);
      },
      switchToAccount: async () => {
        if (userId) await switchTo({ kind: "session", userId });
      },
      switchToDevice: () => switchTo({ kind: "device" }),
      recheck,
      signOut: async () => {
        const result = await source.signOut();
        setProbe(source.last());
        setCached(await readLastSession());
        return result;
      },
    }),
    [probe, cached, view, expiredByClock, userId, profile.profile, openAccountRef, mismatch, kept, transition, recheck, source, switchTo],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLocalAccount(): LocalAccountState {
  const value = useContext(Ctx);
  if (!value) throw new Error("useLocalAccount must be used inside <LocalAccountProvider>.");
  return value;
}

/** Null outside the provider (components that may render in tests or the online tree). */
export function useOptionalLocalAccount(): LocalAccountState | null {
  return useContext(Ctx);
}
