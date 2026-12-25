import type { NotificationFilter, NotificationPreferences, NotificationPreferencesPatch, NotificationsRepository, PlannerNotification, PushDevice } from "@/data/personal-services";
import { RepositoryError } from "@/data/repositories";
import { LocalStorageError, writeAtomic, type LocalDb } from "../../db";
import { firesTable, habitsTable, remindersTable } from "../habits/rows";
import type { LocalRepoContext } from "../shared/context";
import { settingsMessages } from "./messages";
import { NOTIFICATION_PREFS_KEY, notificationStateTable, prefsTable, type NotificationPrefsRow, type NotificationStateRow } from "./rows";

/*
 * Local NotificationsRepository: the in-app inbox is the reminder fires this device showed (habitReminderFires), with
 * read / dismiss / snooze kept in an overlay table. Preferences: only the in-app channel and quiet hours exist locally.
 * Email / push / per-area switches need an account and a server and are refused with a clear message. Everything here
 * is device-local: NO outbox op is written (nothing to sync to), by design.
 */

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const DEFAULT_PREFS = { inApp: true, quietStart: null as string | null, quietEnd: null as string | null };

interface Entry {
  id: string;
  title: string;
  body: string | null;
  scheduledAtMs: number;
  reminderId: string;
  taskId: string | null;
  state: NotificationStateRow | undefined;
}

const refuse = (code: "invalid" | "unsupported", message: string): never => {
  throw new RepositoryError(code, message);
};

/** Domain errors thrown inside a transaction come out wrapped by writeAtomic: give the caller the RepositoryError back. */
async function unwrapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof LocalStorageError && error.cause instanceof RepositoryError) throw error.cause;
    throw error;
  }
}

function toNotification(entry: Entry): PlannerNotification {
  return {
    id: entry.id,
    revision: entry.state?.rev ?? 1,
    title: entry.title,
    body: entry.body,
    scheduledAt: new Date(entry.scheduledAtMs).toISOString(),
    read: entry.state?.readAt != null,
    reminderId: entry.reminderId,
    taskId: entry.taskId,
  };
}

export function toPreferences(row: Pick<NotificationPrefsRow, "inApp" | "quietStart" | "quietEnd"> | undefined): NotificationPreferences {
  const prefs = row ?? DEFAULT_PREFS;
  return {
    channels: { inApp: prefs.inApp, email: false, webPush: false },
    available: ["inApp"],
    // Local reminders always become eligible again when their task is reopened; switching it off is refused.
    reactivateOnReopen: true,
    quietStart: prefs.quietStart,
    quietEnd: prefs.quietEnd,
    pushPublicKey: null,
    modules: null,
  };
}

export function createLocalNotificationsRepository(db: LocalDb, ctx: LocalRepoContext): NotificationsRepository {
  async function entries(): Promise<Entry[]> {
    const [fires, reminders, habits, states] = await Promise.all([
      firesTable(db).toArray(),
      remindersTable(db).toArray(),
      habitsTable(db).toArray(),
      notificationStateTable(db).toArray(),
    ]);
    const reminderById = new Map(reminders.map((row) => [row.id, row]));
    const habitById = new Map(habits.map((row) => [row.id, row]));
    const stateById = new Map(states.map((row) => [row.id, row]));
    const out: Entry[] = [];
    for (const fire of fires) {
      const state = stateById.get(fire.id);
      // A suppressed fire (quiet hours / in-app off) was never delivered.
      if (state?.source === "suppressed") continue;
      if (fire.kind === "reminder") {
        const reminder = reminderById.get(fire.entityId);
        if (reminder) out.push({ id: fire.id, title: reminder.title, body: reminder.body, scheduledAtMs: fire.plannedMs, reminderId: reminder.id, taskId: reminder.taskId, state });
      } else {
        const habit = habitById.get(fire.entityId);
        if (habit) out.push({ id: fire.id, title: habit.title, body: null, scheduledAtMs: fire.plannedMs, reminderId: habit.id, taskId: null, state });
      }
    }
    for (const state of states) {
      if (state.source === "test") out.push({ id: state.id, title: state.title ?? "", body: state.body ?? null, scheduledAtMs: state.scheduledAtMs ?? state.updatedAt, reminderId: state.id, taskId: null, state });
    }
    return out;
  }

  const visible = (entry: Entry, nowMs: number) => !entry.state?.dismissed && (entry.state?.snoozedUntil ?? 0) <= nowMs;

  async function find(id: string): Promise<Entry> {
    const entry = (await entries()).find((item) => item.id === id);
    if (!entry || !visible(entry, ctx.clock())) throw new RepositoryError("not-found", "Notification not found");
    return entry;
  }

  /** Revision-checked overlay write (revision read inside the transaction; a stale one is a conflict). */
  async function mutate(notification: PlannerNotification, change: (row: NotificationStateRow, nowMs: number) => void): Promise<PlannerNotification> {
    const entry = await find(notification.id);
    return unwrapped(async () => {
      const table = notificationStateTable(db);
      const updatedAt = ctx.clock();
      const next = await writeAtomic(db, [table], async () => {
        const stored = await table.get(entry.id);
        if ((stored?.rev ?? 1) !== notification.revision) throw new RepositoryError("conflict", "The notification changed; reload it");
        const row: NotificationStateRow = stored
          ? { ...stored }
          : { id: entry.id, rev: 1, updatedAt, readAt: null, dismissed: false, snoozedUntil: null, source: "fire" };
        change(row, updatedAt);
        row.rev = (stored?.rev ?? 1) + 1;
        row.updatedAt = updatedAt;
        await table.put(row);
        return row;
      });
      return toNotification({ ...entry, state: next });
    });
  }

  return {
    async list(filter: NotificationFilter) {
      const now = ctx.clock();
      return (await entries())
        .filter((entry) => visible(entry, now) && (filter === "all" || entry.state?.readAt == null))
        .sort((a, b) => b.scheduledAtMs - a.scheduledAtMs || b.id.localeCompare(a.id))
        .map(toNotification);
    },
    async get(id) {
      return toNotification(await find(id));
    },
    async unreadCount() {
      const now = ctx.clock();
      return (await entries()).filter((entry) => visible(entry, now) && entry.state?.readAt == null).length;
    },
    async setRead(notification, read) {
      const entry = await find(notification.id);
      if ((entry.state?.readAt != null) === read && (entry.state?.rev ?? 1) === notification.revision) return toNotification(entry);
      return mutate(notification, (row, nowMs) => {
        row.readAt = read ? nowMs : null;
      });
    },
    async dismiss(notification) {
      await mutate(notification, (row) => {
        row.dismissed = true;
      });
    },
    async snooze(notification, until) {
      const untilMs = Date.parse(until);
      if (!Number.isFinite(untilMs) || untilMs <= ctx.clock()) refuse("invalid", "Snooze until a future instant");
      await mutate(notification, (row) => {
        row.snoozedUntil = untilMs;
        // It comes back as a fresh, unread notification.
        row.readAt = null;
      });
    },
    async preferences() {
      return toPreferences(await prefsTable(db).get(NOTIFICATION_PREFS_KEY));
    },
    async updatePreferences(patch: NotificationPreferencesPatch) {
      if (patch.modules !== undefined && Object.keys(patch.modules).length > 0) refuse("unsupported", settingsMessages.modulesRefused.en);
      if (patch.channels?.email === true || patch.channels?.webPush === true) refuse("unsupported", settingsMessages.channelRefused.en);
      if (patch.reactivateOnReopen === false) refuse("unsupported", settingsMessages.reopenRefused.en);
      const quietGiven = patch.quietStart !== undefined || patch.quietEnd !== undefined;
      return unwrapped(async () => {
        const table = prefsTable(db);
        const updatedAt = ctx.clock();
        const row = await writeAtomic(db, [table], async () => {
          const stored = await table.get(NOTIFICATION_PREFS_KEY);
          const base: NotificationPrefsRow = stored ?? { key: NOTIFICATION_PREFS_KEY, rev: 0, updatedAt, ...DEFAULT_PREFS };
          const quietStart = patch.quietStart === undefined ? base.quietStart : patch.quietStart;
          const quietEnd = patch.quietEnd === undefined ? base.quietEnd : patch.quietEnd;
          if (quietGiven) {
            const both = quietStart !== null && quietEnd !== null;
            const none = quietStart === null && quietEnd === null;
            if (!both && !none) refuse("invalid", "Quiet hours need a start and an end");
            if (both && (!TIME.test(quietStart) || !TIME.test(quietEnd) || quietStart === quietEnd)) refuse("invalid", "Quiet hours are HH:mm and differ");
          }
          const next: NotificationPrefsRow = { ...base, inApp: patch.channels?.inApp ?? base.inApp, quietStart, quietEnd, rev: base.rev + 1, updatedAt };
          await table.put(next);
          return next;
        });
        return toPreferences(row);
      });
    },
    // Push needs a browser subscription registered with a server: nothing to list, nothing to register.
    async pushDevices(): Promise<PushDevice[]> {
      return [];
    },
    async registerPushDevice() {
      return refuse("unsupported", settingsMessages.pushRefused.en);
    },
    async revokePushDevice() {
      return refuse("unsupported", settingsMessages.pushRefused.en);
    },
  };
}
