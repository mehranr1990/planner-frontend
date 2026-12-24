// Framework-agnostic registry of unsaved work. An update may only reload this tab when it is empty.
import { useEffect, useRef, useSyncExternalStore } from "react";

export type DirtyKind = "form" | "timer" | "other";

export interface DirtySourceSpec {
  isDirty(): boolean;
  persist(): Promise<void>;
  kind: DirtyKind;
}

export interface DirtySourceInfo {
  id: string;
  kind: DirtyKind;
  dirty: boolean;
}

export interface PersistFailure {
  id: string;
  kind: DirtyKind;
  error: unknown;
}

const sources = new Map<string, DirtySourceSpec>();
const listeners = new Set<() => void>();
let snapshot: readonly DirtySourceInfo[] = [];

function recompute() {
  const next: DirtySourceInfo[] = [];
  for (const [id, s] of sources) {
    let dirty = false;
    try {
      dirty = s.isDirty();
    } catch {
      dirty = true; // an unreadable source is treated as unsaved: never lose work
    }
    next.push({ id, kind: s.kind, dirty });
  }
  const same =
    next.length === snapshot.length &&
    next.every((n, i) => n.id === snapshot[i].id && n.kind === snapshot[i].kind && n.dirty === snapshot[i].dirty);
  if (same) return;
  snapshot = next;
  for (const l of [...listeners]) l();
}

/** Call when a source's isDirty() result may have changed (useDirtyForm does this for you). */
export function notifyDirtyChanged(): void {
  recompute();
}

export function registerDirtySource(id: string, spec: DirtySourceSpec): () => void {
  sources.set(id, spec);
  recompute();
  return () => {
    // Only remove our own registration (a re-registered id must survive a stale cleanup).
    if (sources.get(id) === spec) {
      sources.delete(id);
      recompute();
    }
  };
}

/**
 * Sources holding work: every registered timer (registered == running, unregister on stop)
 * plus every form/other whose isDirty() is true.
 */
export function getDirtySources(): readonly DirtySourceInfo[] {
  recompute();
  return snapshot.filter((s) => s.kind === "timer" || s.dirty);
}

export function hasActiveTimer(): boolean {
  return [...sources.values()].some((s) => s.kind === "timer");
}

export function canReloadNow(): boolean {
  return getDirtySources().length === 0;
}

/** Runs persist on every dirty source (and timers). Never throws; failures are returned. */
export async function persistAllDirty(): Promise<{ ok: boolean; failures: PersistFailure[] }> {
  const failures: PersistFailure[] = [];
  const entries = [...sources.entries()].filter(([, s]) => {
    try {
      return s.kind === "timer" || s.isDirty();
    } catch {
      return true;
    }
  });
  await Promise.all(
    entries.map(async ([id, s]) => {
      try {
        await s.persist();
      } catch (error) {
        failures.push({ id, kind: s.kind, error });
      }
    }),
  );
  recompute();
  return { ok: failures.length === 0, failures };
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

export function useDirtySources(): readonly DirtySourceInfo[] {
  const all = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
  return all.filter((s) => s.kind === "timer" || s.dirty);
}

export function useDirtyForm(
  id: string,
  opts: { isDirty: boolean | (() => boolean); persist: () => Promise<void>; kind?: DirtyKind },
): void {
  const ref = useRef(opts);
  useEffect(() => {
    ref.current = opts;
  });
  const kind = opts.kind ?? "form";
  useEffect(
    () =>
      registerDirtySource(id, {
        kind,
        isDirty: () => (typeof ref.current.isDirty === "function" ? ref.current.isDirty() : ref.current.isDirty),
        persist: () => ref.current.persist(),
      }),
    [id, kind],
  );
  const dirty = typeof opts.isDirty === "function" ? undefined : opts.isDirty;
  useEffect(() => {
    notifyDirtyChanged();
  }, [dirty]);
}

/** Test helper. */
export function __resetDirtySources(): void {
  sources.clear();
  snapshot = [];
}
