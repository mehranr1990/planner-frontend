import { writeAtomic, type LocalDb } from "../../db";
import type { DueItem } from "../habits/reminder-schedule";
import { firesTable } from "../habits/rows";
import type { LocalRepoContext } from "../shared/context";
import { NOTIFICATION_PREFS_KEY, notificationStateTable, prefsTable, type NotificationPrefsRow } from "./rows";

/*
 * Applies the in-app preferences to reminders that came due. Quiet hours deliver only urgent reminders (the same copy
 * the online panel shows); in-app off delivers nothing. A held-back item is recorded as shown + suppressed (so it is
 * neither toasted nor listed, and never re-fires) in ONE transaction, device-local (no outbox).
 */

/** Wall-clock "HH:mm" of a planner instant (ctx.now() carries the planner offset). */
const wallTime = (instant: string) => instant.slice(11, 16);

export function isQuietNow(prefs: Pick<NotificationPrefsRow, "quietStart" | "quietEnd"> | undefined, now: string): boolean {
  if (!prefs?.quietStart || !prefs.quietEnd) return false;
  const time = wallTime(now);
  const { quietStart: start, quietEnd: end } = prefs;
  // A window that crosses midnight (22:00-07:00) is quiet after the start OR before the end.
  return start < end ? time >= start && time < end : time >= start || time < end;
}

export function shouldDeliverInApp(prefs: Pick<NotificationPrefsRow, "inApp" | "quietStart" | "quietEnd"> | undefined, item: Pick<DueItem, "urgent">, now: string): boolean {
  if (prefs && !prefs.inApp) return false;
  return item.urgent || !isQuietNow(prefs, now);
}

export interface SplitDue {
  show: DueItem[];
  held: DueItem[];
}

export async function splitDueByPreferences(db: LocalDb, ctx: LocalRepoContext, items: readonly DueItem[]): Promise<SplitDue> {
  const prefs = await prefsTable(db).get(NOTIFICATION_PREFS_KEY);
  const now = ctx.now();
  const show: DueItem[] = [];
  const held: DueItem[] = [];
  for (const item of items) (shouldDeliverInApp(prefs, item, now) ? show : held).push(item);
  return { show, held };
}

/** Records held-back items as shown + suppressed so they never toast, list or re-fire. */
export async function suppressDue(db: LocalDb, ctx: LocalRepoContext, items: readonly DueItem[]): Promise<void> {
  if (items.length === 0) return;
  const at = ctx.clock();
  const fires = firesTable(db);
  const states = notificationStateTable(db);
  await writeAtomic(db, [fires, states], async () => {
    for (const item of items) {
      const id = `${item.kind}:${item.id}:${item.plannedMs}`;
      await fires.put({ id, kind: item.kind, entityId: item.id, plannedMs: item.plannedMs, shownAt: at });
      await states.put({ id, rev: 1, updatedAt: at, readAt: null, dismissed: true, snoozedUntil: null, source: "suppressed" });
    }
  });
}

/** The in-app test notification (the online "test" diagnostic, local): an unread inbox row, nothing sent anywhere. */
export async function createTestNotification(db: LocalDb, ctx: LocalRepoContext, content: { title: string; body: string | null }): Promise<string> {
  const prefs = await prefsTable(db).get(NOTIFICATION_PREFS_KEY);
  if (prefs && !prefs.inApp) throw new Error("in-app notifications are off");
  const at = ctx.clock();
  const id = `test:${ctx.newId()}`;
  await writeAtomic(db, [notificationStateTable(db)], async () => {
    await notificationStateTable(db).put({ id, rev: 1, updatedAt: at, readAt: null, dismissed: false, snoozedUntil: null, source: "test", title: content.title, body: content.body, scheduledAtMs: at });
  });
  return id;
}
