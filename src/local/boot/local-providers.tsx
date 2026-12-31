"use client";

// LocalProviders: what the online root (providers.tsx + the (app) layout) provides, minus everything that
// needs a server: no AuthGate, no session fetch, no AccountProvider (useAccount() is null-safe), no 401 handler,
// no isLiveApi() branches, no cookies/refresh (the router is local, see routes/router-context.tsx).
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { enableRealPlannerClock } from "@/data/clock";
import { DataProvider } from "@/data/provider";
import { MotionProvider } from "@/design-system/motion/motion-provider";
import { useLocalLocation } from "../routes/route-view";
import { markLocalTree } from "@/api/local-tree";
import { LocalNavigationScope } from "../routes/router-context";
import { LocalFocusProvider } from "../routes/screens/focus-local-provider";
import { HabitsReminderWatcher } from "../routes/screens/habits-reminder-watcher";
import { TaskRecurrenceMaterialiser } from "../routes/screens/tasks-recurrence-mount";
import { PaletteSearchContext } from "@/components/shell/palette-search-seam";
import type { Repositories } from "@/data/repositories";
import { LocalAccountProvider } from "../account";
import { createDefaultLocalSessionSource } from "../account/default-source";
import { subscribeLocalChanges } from "../db";
import { makeRepoContext } from "../repos/shared/context";
import { createLocalSearchGap } from "../routes/screens/search-personal-gap";
import { SyncProvider } from "../sync-ui/context";
import { createLocalRepositories, LocalProfileProvider, useLocalProfile, type LocalDb } from "./adapters";
import { LocalLocaleRoot } from "./local-locale-root";
import { installTestHooks } from "./test-hooks";
import { bootMessages as m, bt } from "./messages";
import { useBootLang } from "./use-lang";

// The local tree has no API: it must show the real day, not the fixture day (module-level, before any screen reads the clock).
enableRealPlannerClock();

/**
 * Which cached queries a committed local write refreshes: all of them, except a review SNAPSHOT. The rollover preview
 * (Shutdown dialog) is what the person confirmed: a refetch after the confirmed MOVE no longer lists the moved items,
 * so the exact task revisions the dialog hands on to the finishing writes would be lost ("Couldn't close the day").
 * The dialog refreshes its own preview explicitly when it wants to. The session is not refreshed either: no local
 * write changes who is signed in, and each refresh would ask the server.
 */
markLocalTree();

export const refreshesOnLocalWrite = (queryKey: readonly unknown[]): boolean => queryKey[0] !== "rollover-preview" && queryKey[0] !== "auth";

export function createLocalQueryClient(): QueryClient {
  // networkMode "always": the data is on this device, and navigator.onLine is not a usable signal (spike R5).
  // No onError handlers on purpose: nothing here may sign the person out or clear caches.
  return new QueryClient({
    queryCache: new QueryCache(),
    mutationCache: new MutationCache(),
    defaultOptions: {
      queries: { staleTime: 60_000, refetchOnWindowFocus: false, networkMode: "always" },
      mutations: { networkMode: "always" },
    },
  });
}

/** Profile-scoped singletons, mounted once above every routed screen (Focus storage, in-app habit reminders). */
function ProfileMounts({ children, db, repositories }: { children: ReactNode; db: LocalDb; repositories: Repositories }) {
  const lang = useBootLang();
  const searchGap = useMemo(() => createLocalSearchGap(db, makeRepoContext(), repositories), [db, repositories]);
  return (
    <PaletteSearchContext.Provider value={searchGap}>
      <LocalFocusProvider>
        {children}
        <HabitsReminderWatcher locale={lang} />
        <TaskRecurrenceMaterialiser />
      </LocalFocusProvider>
    </PaletteSearchContext.Provider>
  );
}

function ProfileScope({ db, children }: { db: LocalDb; children: ReactNode }) {
  const [queryClient] = useState(createLocalQueryClient);
  const repositories = useMemo(() => createLocalRepositories(db), [db]);
  // A committed write (this tab or another) refreshes this profile's cached queries. The query client is per
  // profile scope, so nothing leaks across profiles; the burst of invalidations of one write collapses to one.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = subscribeLocalChanges(db.name, () => {
      clearTimeout(timer);
      timer = setTimeout(() => void queryClient.invalidateQueries({ predicate: (query) => refreshesOnLocalWrite(query.queryKey) }), 30);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [db, queryClient]);
  return (
    <QueryClientProvider client={queryClient}>
      <DataProvider repositories={repositories}>
        <MotionProvider>
          <TooltipProvider delayDuration={300}>
            <SyncProvider db={db}>
              <ProfileMounts db={db} repositories={repositories}>{children}</ProfileMounts>
            </SyncProvider>
            <Toaster />
          </TooltipProvider>
        </MotionProvider>
      </DataProvider>
    </QueryClientProvider>
  );
}

/**
 * Renders the app once a profile database is open. After a "closed" event (another tab upgraded the schema)
 * the old tree stays mounted on its old repositories so unsaved input is not destroyed; the write guard and
 * the reload notice (frame) take over from there.
 */
function ProfileGate({ children }: { children: ReactNode }) {
  const profile = useLocalProfile();
  const lang = useBootLang();
  const [stable, setStable] = useState<{ db: LocalDb; generation: number } | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    if (profile.status === "ready" && profile.db) {
      const db = profile.db;
      setStable((current) => (current?.db === db ? current : { db, generation: ++generation.current }));
    }
  }, [profile.status, profile.db]);

  if (!stable) {
    return (
      <div role={profile.status === "error" ? "alert" : "status"} data-local-profile={profile.status} className="p-6 text-fg">
        {profile.status === "error" ? (
          <>
            <p>{bt(m.storageError, lang)}</p>
            {profile.error ? (
              <p dir="ltr" className="text-xs text-fg-secondary">
                {profile.error.kind}
              </p>
            ) : null}
            <button type="button" className="mt-2 underline" onClick={profile.reopen}>
              {bt(m.retry, lang)}
            </button>
          </>
        ) : (
          <p>{bt(m.opening, lang)}</p>
        )}
      </div>
    );
  }
  return (
    <ProfileScope key={stable.generation} db={stable.db}>
      {children}
    </ProfileScope>
  );
}

/**
 * next/link viewport-prefetches the RSC payload of links that point at online pages. Offline (or with the server
 * down) that fetch rejects inside Next with nobody to catch it; some engines (WebKit) report it as an uncaught
 * error. It is expected here, so it is swallowed - only for `?_rsc=` prefetch URLs, nothing else.
 */
function installPrefetchRejectionGuard() {
  if (typeof window === "undefined") return;
  // Module level (not an effect): the first prefetch can reject before any effect has run.
  window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    const message = String((event.reason as { message?: unknown } | null)?.message ?? event.reason ?? "");
    if (/[?&]_rsc=/.test(message)) event.preventDefault();
  });
}
installPrefetchRejectionGuard();
installTestHooks();

// One session source per page load: the boot probe, the explicit-switch request and the sign-out all go through it.
// Offline / signed out / expired / server down => getSession rejects => the last active profile opens (see account/DESIGN.md).
const accountSource = createDefaultLocalSessionSource();

export function LocalProviders({ children }: { children: ReactNode }) {
  const location = useLocalLocation();
  return (
    <LocalNavigationScope location={location}>
      <LocalLocaleRoot>
        <LocalProfileProvider getSession={accountSource.getSession}>
          <LocalAccountProvider source={accountSource}>
            <ProfileGate>{children}</ProfileGate>
          </LocalAccountProvider>
        </LocalProfileProvider>
      </LocalLocaleRoot>
    </LocalNavigationScope>
  );
}
