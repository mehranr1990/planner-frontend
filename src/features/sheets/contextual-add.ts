"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback } from "react";
import { useOpenSheet, type SheetId } from "./sheet-params";

/*
 * The "+" of the shell does what the page you are on adds: an expense in Finance, a note in Notes, a habit in
 * Habits, a goal in Goals, a mood check-in in Journal and an event in Calendar; everywhere else Quick Add.
 * Openers read the query string at click time (see sheet-params.ts).
 */

export const CALENDAR_EVENT_PARAM = "calendarEvent";

type Target = { sheet: SheetId } | { event: true };

const TARGETS: readonly (readonly [prefix: string, target: Target])[] = [
  ["/personal/calendar", { event: true }],
  ["/personal/finance", { sheet: "expense" }],
  ["/personal/notes", { sheet: "note" }],
  ["/personal/habits", { sheet: "habit" }],
  ["/personal/goals", { sheet: "goal" }],
  ["/personal/journal", { sheet: "mood" }],
];

export function contextualTarget(pathname: string): Target {
  for (const [prefix, target] of TARGETS) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return target;
  }
  return { sheet: "quick-add" };
}

/** Opens the add flow that belongs to the current Personal page. */
export function useContextualAdd(): () => void {
  const router = useRouter();
  const pathname = usePathname();
  const openSheet = useOpenSheet();
  return useCallback(() => {
    const target = contextualTarget(pathname);
    if ("sheet" in target) return openSheet(target.sheet);
    const search = new URLSearchParams(window.location.search);
    search.set(CALENDAR_EVENT_PARAM, "new");
    router.replace(`${pathname}?${search.toString()}`, { scroll: false });
  }, [router, pathname, openSheet]);
}
