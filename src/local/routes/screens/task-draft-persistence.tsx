"use client";

// Durable Task-create draft for the local tree: IndexedDB `drafts` (per profile), ONE ROW PER TAB
// (`route:task-create:<tabId>`), so two tabs never overwrite each other. Flushed through the dirty-source registry
// so the update flow, pagehide and hidden-tab paths persist it before anything unloads. A tab with no draft of
// its own adopts the newest draft whose tab is gone (closed tab / earlier session) - see ../tab-drafts.ts.
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { TaskDraftPersistenceProvider, type TaskDraftPersistence } from "@/features/tasks/create/draft-persistence";
import type { TaskDraft } from "@/features/tasks/create/create-draft";
import { clearDraft, listDrafts, loadDraft, moveDraft, notifyDirtyChanged, registerDirtySource, saveDraft, useLocalProfile } from "../../boot/adapters";
import { claimTabId, liveTabIds, pickOrphan } from "../tab-drafts";

const BASE = "route:task-create";
const DEBOUNCE_MS = 300;

export function LocalTaskDraftProvider({ children }: { children: ReactNode }) {
  const { db } = useLocalProfile();
  const latest = useRef<TaskDraft | null>(null);
  const saved = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const ownKey = async () => `${BASE}:${await claimTabId()}`;

  // Writes the latest NON-empty draft. Used by every leave path: a transition can blank the form for one render,
  // which must never delete what the person typed.
  const save = useMemo(
    () => async () => {
      stopTimer();
      const value = latest.current;
      if (!value || !db) return;
      const text = JSON.stringify(value);
      if (text === saved.current) return;
      await saveDraft(db, await ownKey(), value);
      saved.current = text;
      notifyDirtyChanged();
    },
    [db],
  );

  // Drops this tab's stored draft (explicit: after a create, or the person emptied the form and stayed).
  const drop = useMemo(
    () => async () => {
      stopTimer();
      latest.current = null;
      if (saved.current === null || !db) return;
      await clearDraft(db, await ownKey());
      saved.current = null;
      notifyDirtyChanged();
    },
    [db],
  );

  useEffect(
    () =>
      registerDirtySource("task-create-draft", {
        kind: "form",
        isDirty: () => latest.current !== null && JSON.stringify(latest.current) !== saved.current,
        persist: save,
      }),
    [save],
  );
  // Leaving the screen inside the debounce window must not lose the last keystrokes: flush (save-only) on unmount.
  useEffect(
    () => () => {
      stopTimer();
      void save().catch(() => undefined); // a closed connection (old tab) is reported by the write guard, not here
    },
    [save],
  );

  const api = useMemo<TaskDraftPersistence>(
    () => ({
      load: async () => {
        if (!db) return undefined;
        const key = await ownKey();
        let stored = await loadDraft<TaskDraft>(db, key);
        if (!stored) {
          // Adopt the newest draft of a tab that is gone; drafts of live tabs are never touched.
          const rows = await listDrafts<TaskDraft>(db, BASE);
          const orphan = pickOrphan(rows, BASE, key, await liveTabIds(), Date.now());
          if (orphan && (await moveDraft(db, orphan.key, key))) stored = await loadDraft<TaskDraft>(db, key);
        }
        saved.current = stored ? JSON.stringify(stored) : null;
        return stored;
      },
      update: (draft) => {
        stopTimer();
        if (draft) {
          latest.current = draft;
          notifyDirtyChanged();
          timer.current = setTimeout(() => void save().catch(() => undefined), DEBOUNCE_MS);
        } else {
          timer.current = setTimeout(() => void drop().catch(() => undefined), DEBOUNCE_MS);
        }
      },
      clear: () => void drop().catch(() => undefined),
    }),
    [db, save, drop],
  );

  return <TaskDraftPersistenceProvider value={api}>{children}</TaskDraftPersistenceProvider>;
}
