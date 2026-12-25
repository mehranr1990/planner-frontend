"use client";

import { createContext, use, useEffect, useRef } from "react";

/*
 * Optional seam: where the Project forms (New project sheet, task add row, Settings > General) keep their unsaved
 * draft. The online tree provides none, so `useProjectDraft` is inert there. The local-first tree provides a
 * durable per-tab implementation (src/local/routes/screens/project-draft-persistence.tsx) so a reload, a hard
 * navigation or the Update flow never drops what was typed.
 * `base` is an opaque fingerprint of the saved data the draft was edited from: a draft whose base no longer
 * matches is stale (the saved data changed meanwhile) and is never restored silently.
 */
export interface ProjectDraftEnvelope<T> {
  value: T;
  base?: string;
}

export interface ProjectDraftPersistence {
  load<T>(slot: string): Promise<ProjectDraftEnvelope<T> | undefined>;
  /** `value` null = the form is empty/clean: the stored draft is dropped shortly after, never written. */
  update<T>(slot: string, value: T | null, base?: string): void;
  /** Drops the slot's stored draft at once (saved, cancelled, discarded). */
  clear(slot: string): void;
}

const ProjectDraftContext = createContext<ProjectDraftPersistence | null>(null);
export const ProjectDraftPersistenceProvider = ProjectDraftContext.Provider;

export interface ProjectDraftOptions<T> {
  /** Current form state; written only while `empty` is false. */
  value: T;
  empty: boolean;
  base?: string;
  /** Called once after mount with a stored draft that is still valid. Not called if the person already typed. */
  onRestore: (value: T) => void;
  /** Called when a stored draft was dropped because its `base` changed. */
  onStale?: () => void;
}

/** Mirrors a form into its draft slot. Returns `clear()` for save / cancel / discard. Inert without a provider. */
export function useProjectDraft<T>(slot: string, options: ProjectDraftOptions<T>): { clear: () => void } {
  const provided = use(ProjectDraftContext);
  const store = slot ? provided : null; // an empty slot (no project scope) keeps no draft
  const ready = useRef(false);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  // Nothing is written before the stored draft was read: the empty first render must not delete it.
  useEffect(() => {
    ready.current = false;
    if (!store) return;
    let cancelled = false;
    void store
      .load<T>(slot)
      .then((stored) => {
        if (cancelled) return;
        const cur = latest.current;
        if (stored) {
          if (stored.base !== cur.base) {
            store.clear(slot);
            cur.onStale?.();
          } else if (cur.empty) cur.onRestore(stored.value);
        }
      })
      .catch(() => undefined) // a closed connection (old tab) is reported by the write guard, not here
      .finally(() => {
        if (!cancelled) ready.current = true;
        // Re-run the mirror once: restored state arrives with the next render, typed-while-loading state is already here.
        if (!cancelled && store && !latest.current.empty) store.update(slot, latest.current.value, latest.current.base);
      });
    return () => {
      cancelled = true;
    };
  }, [store, slot]);

  const { value, empty, base } = options;
  useEffect(() => {
    if (!store || !ready.current) return;
    store.update(slot, empty ? null : value, base);
  }, [store, slot, value, empty, base]);

  return { clear: () => store?.clear(slot) };
}
