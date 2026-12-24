"use client";

import { onFocusScopeChange, scopedFocusKey } from "./focus-scope";
import { useEffect, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { advance, type FocusSession } from "./domain/timer";

/*
 * The running Focus session, per viewer. One module-level store persisted to
 * localStorage (every access in try/catch), so leaving Focus keeps the timer
 * running and the schedule island / My Day Focus card can show it. The server
 * snapshot is null: nothing about the session renders until hydration.
 */

export const FOCUS_STORAGE_KEY = "mp-focus-session";

const sessionSchema = z.object({
  taskId: z.string().nullable(),
  config: z.object({
    focusMinutes: z.number().positive(),
    shortBreakMinutes: z.number().positive(),
    longBreakMinutes: z.number().positive(),
    cyclesBeforeLongBreak: z.number().int().positive(),
    autoStartNext: z.boolean(),
  }),
  phase: z.enum(["focus", "short", "long"]),
  cycle: z.number().int().positive(),
  status: z.enum(["running", "paused", "ready", "complete"]),
  durationMs: z.number().nonnegative(),
  accumulatedMs: z.number().nonnegative(),
  runningSince: z.number().nullable(),
  pausedSince: z.number().nullable(),
  completedCycles: z.number().int().nonnegative(),
  focusedMs: z.number().nonnegative(),
  unrecorded: z.number().int().nonnegative(),
  spans: z.array(z.object({ endAt: z.number(), ms: z.number(), opId: z.string().optional(), timezone: z.string().optional(), durable: z.boolean().optional() })).optional(),
  parked: z.array(z.string()),
  parkedCount: z.number().int().nonnegative(),
  startedAt: z.number(),
}) satisfies z.ZodType<FocusSession>;

export function parseFocusSession(raw: string | null): FocusSession | null {
  if (!raw) return null;
  try {
    const parsed = sessionSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

type Listener = () => void;
const listeners = new Set<Listener>();
let loaded = false;
let current: FocusSession | null = null;

function load(): FocusSession | null {
  if (!loaded && typeof window !== "undefined") {
    loaded = true;
    try {
      current = parseFocusSession(window.localStorage.getItem(scopedFocusKey(FOCUS_STORAGE_KEY)));
    } catch {
      current = null;
    }
  }
  return current;
}

function persist(session: FocusSession | null) {
  try {
    if (session) window.localStorage.setItem(scopedFocusKey(FOCUS_STORAGE_KEY), JSON.stringify(session));
    else window.localStorage.removeItem(scopedFocusKey(FOCUS_STORAGE_KEY));
  } catch {
    // Private mode or blocked storage: the session still lives for this tab.
  }
}

function emit() {
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key !== scopedFocusKey(FOCUS_STORAGE_KEY)) return;
  current = parseFocusSession(event.newValue);
  emit();
}

function subscribe(listener: Listener) {
  if (listeners.size === 0 && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** Store change listener (the live Focus recovery mirror). */
export const subscribeFocus = subscribe;

export const focusStore = {
  get: load,
  /** Applies a transition to the latest session (no-op when there is none, unless `update` creates one). */
  update(update: (session: FocusSession | null) => FocusSession | null) {
    const next = update(load());
    if (next === current) return;
    current = next;
    persist(next);
    emit();
  },
  clear() {
    focusStore.update(() => null);
  },
  /** Test seam: forget the cached session so the next read comes from storage. */
  reset() {
    loaded = false;
    current = null;
    pendingStore.reset();
  },
};

/*
 * Finished focus cycles that are not yet confirmed written. A cycle leaves the
 * session (drain) straight into this queue, persisted with the same
 * localStorage pattern as the session, and leaves it only when the write is
 * confirmed (or the user discards it). `opId` is the entry's stable operation
 * identity: every attempt sends it as the Idempotency-Key.
 */

export const FOCUS_PENDING_KEY = "mp-focus-pending-entries";

const pendingEntrySchema = z.object({
  opId: z.string().min(1).max(128),
  day: z.string(),
  endAt: z.number(),
  ms: z.number().nonnegative(),
  timezone: z.string(),
  cycle: z.number().int().positive(),
  /** Failed attempts so far; 0 = never failed (safe to send automatically). */
  attempts: z.number().int().nonnegative(),
  /** When the first request for this entry was started (epoch ms): the age of its Idempotency-Key. Absent on entries stored before it existed. */
  firstAttemptAt: z.number().optional(),
  /** opId is the Backend's durable clientOperationId (see FocusSpan.durable). Absent on entries queued by older builds (legacy lookup). */
  durable: z.boolean().optional(),
});

export type PendingFocusEntry = z.infer<typeof pendingEntrySchema>;

export function parsePendingEntries(raw: string | null): readonly PendingFocusEntry[] {
  if (!raw) return [];
  try {
    const parsed = z.array(pendingEntrySchema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

const NO_PENDING: readonly PendingFocusEntry[] = [];
const pendingListeners = new Set<Listener>();
let pendingLoaded = false;
let pending: readonly PendingFocusEntry[] = NO_PENDING;

function loadPending(): readonly PendingFocusEntry[] {
  if (!pendingLoaded && typeof window !== "undefined") {
    pendingLoaded = true;
    try {
      pending = parsePendingEntries(window.localStorage.getItem(scopedFocusKey(FOCUS_PENDING_KEY)));
    } catch {
      pending = NO_PENDING;
    }
  }
  return pending;
}

function setPending(next: readonly PendingFocusEntry[]) {
  pending = next.length ? next : NO_PENDING;
  try {
    if (next.length) window.localStorage.setItem(scopedFocusKey(FOCUS_PENDING_KEY), JSON.stringify(next));
    else window.localStorage.removeItem(scopedFocusKey(FOCUS_PENDING_KEY));
  } catch {
    // Private mode or blocked storage: the queue still lives for this tab.
  }
  for (const listener of pendingListeners) listener();
}

function onPendingStorage(event: StorageEvent) {
  if (event.key !== scopedFocusKey(FOCUS_PENDING_KEY)) return;
  pending = parsePendingEntries(event.newValue);
  for (const listener of pendingListeners) listener();
}

function subscribePending(listener: Listener) {
  if (pendingListeners.size === 0 && typeof window !== "undefined") window.addEventListener("storage", onPendingStorage);
  pendingListeners.add(listener);
  return () => {
    pendingListeners.delete(listener);
    if (pendingListeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onPendingStorage);
  };
}

export const pendingStore = {
  get: loadPending,
  /** Adds entries not already queued (matched by opId). */
  add(entries: readonly PendingFocusEntry[]) {
    const known = new Set(loadPending().map((entry) => entry.opId));
    const fresh = entries.filter((entry) => !known.has(entry.opId));
    if (fresh.length) setPending([...loadPending(), ...fresh]);
  },
  /** Write confirmed (or discarded by the user): the entry leaves the queue. */
  remove(opId: string) {
    const next = loadPending().filter((entry) => entry.opId !== opId);
    if (next.length !== loadPending().length) setPending(next);
  },
  /** Persisted just before a request goes out (so an interrupted one is remembered); keeps the first time. */
  markAttempt(opId: string, at: number) {
    const known = loadPending().find((entry) => entry.opId === opId);
    if (!known || known.firstAttemptAt !== undefined) return;
    setPending(loadPending().map((entry) => (entry.opId === opId ? { ...entry, firstAttemptAt: at } : entry)));
  },
  markFailed(opId: string) {
    if (!loadPending().some((entry) => entry.opId === opId)) return;
    setPending(loadPending().map((entry) => (entry.opId === opId ? { ...entry, attempts: entry.attempts + 1 } : entry)));
  },
  /** Test seam: forget the cached queue so the next read comes from storage. */
  reset() {
    pendingLoaded = false;
    pending = NO_PENDING;
  },
};

/** Cycles waiting to be written (empty on the server and before hydration). */
export function usePendingFocusEntries(): readonly PendingFocusEntry[] {
  return useSyncExternalStore(subscribePending, loadPending, () => NO_PENDING);
}

export type FocusClock = () => number;
const systemClock: FocusClock = () => Date.now();

/** The session (null on the server and before hydration). */
export function useFocusSession(): FocusSession | null {
  return useSyncExternalStore(subscribe, load, () => null);
}

/**
 * The session plus a `now` that re-renders once a second while it runs.
 * Elapsed time comes from timestamps; the interval only repaints. Ran-out
 * phases are caught up here, so any reader keeps the machine moving.
 */
export function useFocusTimer(clock: FocusClock = systemClock): { session: FocusSession | null; now: number } {
  const session = useFocusSession();
  const running = session?.status === "running";
  // Paused also repaints, for "Paused · 2m".
  const ticking = running || session?.status === "paused";
  const [now, setNow] = useState(() => clock());

  useEffect(() => {
    if (!ticking) return;
    const tick = () => {
      const at = clock();
      setNow(at);
      focusStore.update((latest) => (latest ? advance(latest, at) : latest));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [ticking, clock]);

  return { session, now: running ? Math.max(now, session.runningSince ?? now) : now };
}

// A new account scope must never see the previous scope's cached session or queue. Silent on purpose: the scope
// only changes while AccountProvider renders for another user (its subtree is keyed by user id and remounts), so
// notifying subscribers here would update components during another component's render.
onFocusScopeChange(() => {
  loaded = false;
  current = null;
  pendingStore.reset();
});
