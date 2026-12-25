"use client";

// Durable Project-form drafts for the local tree: IndexedDB `drafts` (per profile), ONE ROW PER TAB AND SLOT
// (`route:project-draft:<slot>:<tabId>`; slot = "new-project" | "task-add/<projectId>/<phaseId>" |
// "settings-general/<projectId>"), so two tabs never overwrite each other. Same rules as task-draft-persistence:
// flushed through the dirty-source registry (update flow, pagehide, hidden tab), a tab without a draft of its own
// adopts the newest draft whose tab is gone (../tab-drafts.ts), empty forms are never stored. Online (isLocalTree()
// false) the provider adds nothing, so the forms behave exactly as before.
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { isLocalTree } from "@/api/local-tree";
import { ProjectDraftPersistenceProvider, type ProjectDraftEnvelope, type ProjectDraftPersistence } from "@/features/projects/draft-persistence";
import { clearDraft, listDrafts, loadDraft, moveDraft, notifyDirtyChanged, registerDirtySource, saveDraft, useLocalProfile } from "../../boot/adapters";
import { claimTabId, liveTabIds, pickOrphan } from "../tab-drafts";

const PREFIX = "route:project-draft";
const DEBOUNCE_MS = 300;

interface Slot {
  latest: ProjectDraftEnvelope<unknown> | null;
  saved: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export function LocalProjectDraftProvider({ children }: { children: ReactNode }) {
  return isLocalTree() ? <Durable>{children}</Durable> : <>{children}</>;
}

function Durable({ children }: { children: ReactNode }) {
  const { db } = useLocalProfile();
  const slots = useRef(new Map<string, Slot>());
  const slotOf = (slot: string): Slot => {
    let s = slots.current.get(slot);
    if (!s) slots.current.set(slot, (s = { latest: null, saved: null, timer: null }));
    return s;
  };
  const stop = (s: Slot) => {
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
  };
  const baseKey = (slot: string) => `${PREFIX}:${slot}`;
  const ownKey = async (slot: string) => `${baseKey(slot)}:${await claimTabId()}`;

  const api = useMemo(() => {
    // Writes the latest NON-empty draft (every leave path; a transition can blank the form for one render).
    const save = async (slot: string) => {
      const s = slotOf(slot);
      stop(s);
      if (!s.latest || !db) return;
      const text = JSON.stringify(s.latest);
      if (text === s.saved) return;
      await saveDraft(db, await ownKey(slot), s.latest);
      s.saved = text;
      notifyDirtyChanged();
    };
    const drop = async (slot: string) => {
      const s = slotOf(slot);
      stop(s);
      s.latest = null;
      if (!db) return;
      // Always delete (not only when this mount wrote): the row may have been loaded/adopted from an earlier session.
      await clearDraft(db, await ownKey(slot));
      s.saved = null;
      notifyDirtyChanged();
    };
    const persister: ProjectDraftPersistence & { saveAll: () => Promise<void>; isDirty: () => boolean } = {
      load: async <T,>(slot: string) => {
        if (!db) return undefined;
        const key = await ownKey(slot);
        let stored = await loadDraft<ProjectDraftEnvelope<T>>(db, key);
        if (!stored) {
          // Adopt the newest draft of a tab that is gone; drafts of live tabs are never touched.
          const rows = await listDrafts<ProjectDraftEnvelope<T>>(db, baseKey(slot));
          const orphan = pickOrphan(rows, baseKey(slot), key, await liveTabIds(), Date.now());
          if (orphan && (await moveDraft(db, orphan.key, key))) stored = await loadDraft<ProjectDraftEnvelope<T>>(db, key);
        }
        slotOf(slot).saved = stored ? JSON.stringify(stored) : null;
        return stored;
      },
      update: (slot, value, base) => {
        const s = slotOf(slot);
        stop(s);
        if (value !== null) {
          s.latest = base === undefined ? { value } : { value, base };
          notifyDirtyChanged();
          s.timer = setTimeout(() => void save(slot).catch(() => undefined), DEBOUNCE_MS);
        } else {
          // Emptied and stayed: drop after the debounce, only if something was stored or pending.
          s.latest = null;
          s.timer = setTimeout(() => void (s.saved !== null ? drop(slot) : Promise.resolve()).catch(() => undefined), DEBOUNCE_MS);
        }
      },
      clear: (slot) => void drop(slot).catch(() => undefined),
      saveAll: async () => {
        await Promise.all([...slots.current.keys()].map(save));
      },
      isDirty: () => [...slots.current.values()].some((s) => s.latest !== null && JSON.stringify(s.latest) !== s.saved),
    };
    return persister;
    // slotOf/stop/ownKey are stable closures over refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  useEffect(
    () => registerDirtySource("project-form-drafts", { kind: "form", isDirty: api.isDirty, persist: api.saveAll }),
    [api],
  );
  // Leaving inside the debounce window must not lose the last keystrokes: flush (save-only) on unmount.
  useEffect(
    () => () => {
      void api.saveAll().catch(() => undefined);
    },
    [api],
  );

  return <ProjectDraftPersistenceProvider value={api}>{children}</ProjectDraftPersistenceProvider>;
}
