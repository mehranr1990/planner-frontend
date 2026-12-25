"use client";

// Moves the Focus stores of the local tree into the active profile's database (see features/focus/focus-storage.ts)
// and keeps the update flow honest while a timer runs. Nothing is read from localStorage here: bare legacy keys stay
// unassigned until the person adopts them (focus-legacy-panel.tsx). Mount ONCE above every screen that reads Focus
// (the Focus screen, the My Day Focus card, the schedule capsule), inside the local profile provider.
import { useEffect, useState, type ReactNode } from "react";
import { advance } from "@/features/focus/domain/timer";
import { attachFocusStorage, flushFocusStorage, focusStore, useFocusSession } from "@/features/focus/focus-store";
import { registerDirtySource, useLocalProfile } from "../../boot/adapters";
import { createFocusStorage } from "../../repos/focus";

const TIMER_SOURCE = "focus-timer";

export function LocalFocusProvider({ children }: { children: ReactNode }) {
  const { db: liveDb } = useLocalProfile();
  // The profile reports db = null once another tab upgraded the schema (connection closed). This provider sits inside ProfileScope
  // (one instance per opened database), so it keeps the database it was opened with: returning null here blanked the whole old tab and
  // destroyed unsaved input, which ProfileGate deliberately keeps on screen next to the reload-required notice.
  const [keptDb, setKeptDb] = useState(liveDb);
  if (liveDb && liveDb !== keptDb) setKeptDb(liveDb);
  const db = liveDb ?? keptDb;
  const [attachedTo, setAttachedTo] = useState<object | null>(null);
  // A Focus storage failure must not blank the whole app (tasks, notes...): the rest renders, Focus stays unattached.
  const [failedFor, setFailedFor] = useState<object | null>(null);

  useEffect(() => {
    if (!db) return;
    let cancelled = false;
    let detach: (() => Promise<void>) | undefined;
    void attachFocusStorage(createFocusStorage(db)).then(
      (done) => {
        if (cancelled) void done();
        else {
          detach = done;
          setAttachedTo(db);
        }
      },
      () => {
        if (!cancelled) setFailedFor(db);
      },
    );
    return () => {
      cancelled = true;
      setAttachedTo(null);
      void detach?.();
    };
  }, [db]);

  const session = useFocusSession();
  const running = session?.status === "running";

  // A running timer blocks an update reload until its state is written; unregistered the moment it stops.
  useEffect(() => {
    if (!running) return;
    return registerDirtySource(TIMER_SOURCE, { kind: "timer", isDirty: () => true, persist: () => flushFocusStorage() });
  }, [running]);

  // Timers are throttled or frozen while the tab sleeps: catch up from the stored timestamps the moment it wakes.
  useEffect(() => {
    if (!running) return;
    const wake = () => {
      if (document.visibilityState === "hidden") return;
      focusStore.update((latest) => (latest ? advance(latest, Date.now()) : latest));
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("online", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("online", wake);
    };
  }, [running]);

  // Children wait for the profile's state: a screen never starts a session over one that is still loading.
  return db && (attachedTo === db || failedFor === db) ? <>{children}</> : null;
}
