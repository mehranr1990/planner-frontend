"use client";

// No silent data loss on a hard navigation (BINDING condition 2). Three layers:
// 1. in-app navigation never unloads the document (navigation.ts), so screens keep their state;
// 2. before anything that can unload it (pagehide, tab hidden, a link to an online page, router.push to one)
//    every registered dirty source is asked to persist, and a still-unsaved form makes beforeunload warn;
// 3. screens whose form state we cannot reach (task create) get a generic "has unsaved input" dirty source:
//    it cannot persist, so the update flow refuses to reload under it and tells the user (UPD needs-save).
import { useEffect, useMemo } from "react";
import { addLeaveHook } from "./navigation";
import { clearDraft, getDirtySources, loadDraft, notifyDirtyChanged, persistAllDirty, registerDirtySource, saveDraft, useLocalProfile } from "../boot/adapters";

export function installLeaveFlush(): () => void {
  const flush = () => void persistAllDirty();
  const onVisibility = () => {
    if (document.visibilityState === "hidden") flush();
  };
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    flush();
    if (getDirtySources().some((s) => s.kind !== "timer" && s.dirty)) {
      event.preventDefault();
      event.returnValue = ""; // legacy browsers need this for the confirmation prompt
    }
  };
  window.addEventListener("pagehide", flush);
  window.addEventListener("beforeunload", onBeforeUnload);
  document.addEventListener("visibilitychange", onVisibility);
  const removeHook = addLeaveHook(flush);
  return () => {
    window.removeEventListener("pagehide", flush);
    window.removeEventListener("beforeunload", onBeforeUnload);
    document.removeEventListener("visibilitychange", onVisibility);
    removeHook();
  };
}

const isEditable = (el: Element | null): boolean => {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type;
    return type !== "search" && type !== "hidden" && type !== "button" && type !== "submit";
  }
  return (el as HTMLElement).isContentEditable === true;
};

/** Pure: should this event target count as user-entered form input? */
export const countsAsFormInput = (target: Element | null): boolean =>
  isEditable(target) && !target?.closest("[data-local-ignore],[role=searchbox],[role=search]");

/** Marks the screen dirty after any real input until it unmounts or a form is submitted. */
export function useScreenInputGuard(active: boolean, id: string, message: string): void {
  useEffect(() => {
    if (!active) return;
    let dirty = false;
    const set = (next: boolean) => {
      if (dirty === next) return;
      dirty = next;
      notifyDirtyChanged();
    };
    const unregister = registerDirtySource(id, {
      kind: "form",
      isDirty: () => dirty,
      persist: () => Promise.reject(new Error(message)),
    });
    const onInput = (event: Event) => {
      if (event.isTrusted && countsAsFormInput(event.target as Element | null)) set(true);
    };
    const onSubmit = () => set(false);
    document.addEventListener("input", onInput, true);
    document.addEventListener("submit", onSubmit, true);
    return () => {
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("submit", onSubmit, true);
      unregister();
    };
  }, [active, id, message]);
}

/** Durable draft slot for a screen's own form state (IndexedDB `drafts`, survives reload and old-tab closure). */
export function useRouteDraft<T>(key: string) {
  const { db } = useLocalProfile();
  return useMemo(() => {
    const k = `route:${key}`;
    return {
      ready: db !== null,
      save: (value: T) => (db ? saveDraft(db, k, value) : Promise.resolve()),
      load: () => (db ? loadDraft<T>(db, k) : Promise.resolve(undefined)),
      clear: () => (db ? clearDraft(db, k) : Promise.resolve()),
    };
  }, [db, key]);
}
