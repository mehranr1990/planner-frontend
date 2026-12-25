"use client";

import { useLocalProfile } from "../../repos";
import { habitsMessages, type HabitsLocale } from "../../repos/habits/messages";
import { useDueReminders } from "../../repos/habits/use-due-reminders";

/*
 * Mount once inside the local profile provider. Shows reminders that came due while the app is open. It makes
 * no promise about closed apps (see repos/habits/LIMITATIONS.md) and asks for no notification permission.
 */
export function HabitsReminderWatcher({ locale }: { locale: HabitsLocale }) {
  const { db } = useLocalProfile();
  const { due, dismiss } = useDueReminders(db);
  if (due.length === 0) return null;
  return (
    <div role="status" aria-live="polite" className="fixed inset-x-0 bottom-4 z-50 mx-auto flex w-full max-w-md flex-col gap-2 px-4">
      {due.map((item) => (
        <div key={`${item.kind}:${item.id}:${item.plannedMs}`} className="flex items-start gap-3 rounded-xl border border-border bg-raised p-3 shadow-lg">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-fg-muted">
              {item.kind === "habit" ? habitsMessages.habitDue[locale] : habitsMessages.dueTitle[locale]}
              {item.late ? ` · ${habitsMessages.missed[locale]}` : ""}
            </p>
            <p className="truncate font-bold">{item.title}</p>
            {item.body ? <p className="text-sm text-fg-muted">{item.body}</p> : null}
          </div>
          <button type="button" className="rounded-lg px-3 py-1 text-sm font-bold" onClick={() => void dismiss([item])}>
            {habitsMessages.dismiss[locale]}
          </button>
        </div>
      ))}
    </div>
  );
}
