"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeLocalChanges, type LocalDb } from "../../db";
import { makeRepoContext, type LocalRepoContext } from "../shared/context";
import { splitDueByPreferences, suppressDue } from "../settings/notifications-gate";
import { createReminderDelivery } from "./reminder-delivery";
import type { DueItem } from "./reminder-schedule";

/** How often the open app re-checks. A reminder is only ever shown while the app is open (LIMITATIONS.md). */
export const REMINDER_CHECK_MS = 30_000;

export interface UseDueRemindersOptions {
  /** Test seam / planner clock; default: the real planner context. */
  ctx?: LocalRepoContext;
  intervalMs?: number;
}

/**
 * Mount once under the local profile. Returns what is due now and `dismiss`, which records it as shown.
 * Re-checks on an interval, when the tab becomes visible / focused again, and after local writes to reminders,
 * habits or tasks. No Notification API, no permission prompt.
 */
export function useDueReminders(db: LocalDb | null, options: UseDueRemindersOptions = {}) {
  const [due, setDue] = useState<DueItem[]>([]);
  const ctxRef = useRef(options.ctx ?? makeRepoContext());
  const interval = options.intervalMs ?? REMINDER_CHECK_MS;

  const refresh = useCallback(async () => {
    if (!db) return;
    try {
      // In-app preference and quiet hours (Settings): held items are recorded as shown, never toasted.
      const { show, held } = await splitDueByPreferences(db, ctxRef.current, await createReminderDelivery(db, ctxRef.current).check());
      await suppressDue(db, ctxRef.current, held);
      setDue(show);
    } catch {
      // A closed / upgrading database: keep what is shown; the next tick retries. Nothing is logged (private text).
    }
  }, [db]);

  useEffect(() => {
    if (!db) return;
    void refresh();
    const timer = setInterval(() => void refresh(), interval);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const unsubscribe = subscribeLocalChanges(db.name, (change) => {
      if (change.tables.some((name) => name === "habitReminders" || name === "habits" || name === "tasks")) void refresh();
    });
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      unsubscribe();
    };
  }, [db, interval, refresh]);

  const dismiss = useCallback(
    async (items: readonly DueItem[]) => {
      if (!db) return;
      await createReminderDelivery(db, ctxRef.current).acknowledge(items);
      await refresh();
    },
    [db, refresh],
  );

  return { due, dismiss, refresh };
}
