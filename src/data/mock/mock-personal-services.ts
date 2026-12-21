import { addDaysToDay, diffDays, instantAtTime, parseDay, weekdayOfDay } from "@/lib/dates/clock-time";
import { shiftDecimal } from "@/lib/locale/decimal";
import { liveOnlyIn } from "../api/api-project-shared";
import type { ProjectWorkRepository } from "../project-work-domain";
import type { Transaction } from "../domain";
import type {
  Bill,
  BillOccurrence,
  BillVersion,
  ModuleChannels,
  NotificationPreferences,
  PersonalServiceRepositories,
  Reminder,
  RepeatRule,
  Routine,
  RoutineOccurrence,
  RoutineSchedule,
  TaskAttachment,
  WorkingHoursState,
} from "../personal-services";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, NOTIFICATION_MODULES } from "../personal-services";
import { RepositoryError } from "../repositories";

/*
 * Mock mode for the Personal services: in-memory, starting empty. The
 * notification inbox stays empty (nothing ever fires without a server), so
 * the bell keeps its "all caught up" state; reminders, routines, files and
 * bills behave like the API without delivery.
 */

const clone = <T>(value: T): T => structuredClone(value);
const notFound = (what: string): never => {
  throw new RepositoryError("not-found", `No ${what}`);
};
const invalid = (message: string): never => {
  throw new RepositoryError("invalid", message);
};
const conflict = (): never => {
  throw new RepositoryError("conflict", "Changed elsewhere");
};

/** Same due rule as the server: WEEKLY repeats on the start day's weekday. */
function routineDue(schedule: RoutineSchedule, day: string): boolean {
  if (day < schedule.startDate || (schedule.endDate !== null && day > schedule.endDate)) return false;
  if (schedule.kind === "DAILY") return true;
  const weekday = weekdayOfDay(day);
  return schedule.kind === "WEEKDAYS" ? schedule.weekdays.includes(weekday) : weekday === weekdayOfDay(schedule.startDate);
}

let sequence = 0;
const nextId = (prefix: string) => `${prefix}-${++sequence}`;

/** Due days of a rule from `start`, within [from, to] (at most 366). */
export function occurrencesOf(start: string, repeat: RepeatRule | null, from: string, to: string): string[] {
  if (!repeat) return start >= from && start <= to ? [start] : [];
  const days: string[] = [];
  const startDate = parseDay(start)!;
  let seen = 0;
  for (let day = start, n = 0; day <= to && n < 4000; n++) {
    const index = diffDays(start, day);
    const due =
      repeat.frequency === "daily" || repeat.frequency === "interval"
        ? index % repeat.interval === 0
        : repeat.frequency === "weekly"
          ? index % (7 * repeat.interval) === 0
          : repeat.frequency === "weekdays"
            ? repeat.weekdays.includes(weekdayOfDay(day)) && Math.floor(index / 7) % repeat.interval === 0
            : repeat.frequency === "monthly"
              ? parseDay(day)!.date === startDate.date
              : parseDay(day)!.date === startDate.date && parseDay(day)!.month === startDate.month;
    if (due) {
      if (repeat.until && day > repeat.until) break;
      seen += 1;
      if (repeat.count !== null && seen > repeat.count) break;
      if (day >= from) days.push(day);
    }
    day = addDaysToDay(day, 1);
  }
  return days;
}

export function createMockPersonalServices({
  habitTitles,
  transactions,
}: {
  habitTitles: () => Promise<Map<string, string>>;
  transactions: (from: string, to: string) => Promise<Transaction[]>;
}): PersonalServiceRepositories {
  const reminders: Reminder[] = [];
  const routines: Routine[] = [];
  let workingHours: WorkingHoursState = { workingHours: null, revision: 1, timezone: "Asia/Tehran", firstDayOfWeek: 6 };
  const routineSchedules = new Map<string, RoutineSchedule>();
  // Executed days by "routineId:date"; pending days are derived from the schedule.
  const executions = new Map<string, RoutineOccurrence>();
  const files = new Map<string, { attachment: TaskAttachment; blob: Blob }[]>();
  const bills: { bill: Bill; versions: BillVersion[]; paid: Set<string> }[] = [];
  let preferences: NotificationPreferences = {
    channels: { inApp: true, email: false, webPush: false },
    available: ["inApp"],
    reactivateOnReopen: true,
    quietStart: null,
    quietEnd: null,
    pushPublicKey: null,
    modules: Object.fromEntries(NOTIFICATION_MODULES.map((module) => [module, { inApp: true, email: true, webPush: true }])) as ModuleChannels,
  };

  const reminder = (id: string) => reminders.find((item) => item.id === id) ?? notFound("reminder");
  const routine = (id: string) => routines.find((item) => item.id === id) ?? notFound("routine");
  const billEntry = (id: string) => bills.find((item) => item.bill.id === id) ?? notFound("bill");
  const versionOf = (bill: Bill, current: boolean): BillVersion => ({
    effectiveFrom: bill.effectiveFrom,
    current,
    name: bill.name,
    amount: bill.amount,
    currency: bill.currency,
    dueDay: bill.dueDay,
    repeat: bill.repeat,
    archived: bill.archived,
  });
  const nextBill = (entry: (typeof bills)[number], next: Bill) => {
    entry.versions = [versionOf(next, true), ...entry.versions.map((version) => ({ ...version, current: false }))];
    entry.bill = next;
    return clone(next);
  };
  const withHabits = async (title: string, habitIds: string[]) => {
    const titles = await habitTitles();
    if (habitIds.some((id) => !titles.has(id))) notFound("habit");
    return { title: title.trim(), habits: habitIds.map((id) => ({ id, title: titles.get(id)!, archived: false })) };
  };

  return {
    // Mock Mode has no Project goals source (nothing fabricated).
    projectGoals: {
      list: async () => [],
      create: async () => invalid("Goals are not available in demo mode"),
      update: async () => notFound("goal"),
      setMilestone: async () => notFound("goal"),
    },
    // Mock Mode serves no analytics figures (nothing fabricated).
    figures: {
      team: async () => ({ window: { from: "", to: "" }, workload: null, portfolio: null, availability: null, forecast: null, crossTeam: null, readiness: null, capacity: null, members: [] }),
      setCapacity: async () => invalid("Capacity is not available in demo mode"),
      project: async () => ({ asOf: null, report: null, analytics: null }),
    },
    // Mock Mode has none of the P04 task-depth / project-level server data (nothing fabricated).
    projectWork: liveOnlyIn<ProjectWorkRepository>("Projects", "not available in demo mode"),
    // Mock Mode has no guest offers (nothing fabricated).
    guestAccess: {
      invite: async () => invalid("Guest access is not available in demo mode"),
      list: async () => ({ offers: [], grants: [], truncated: false }),
      read: async () => notFound("offer"),
      revokeOffer: async () => notFound("offer"),
      revokeGrant: async () => notFound("grant"),
      leave: async () => notFound("project"),
      preview: async () => notFound("offer"),
      accept: async () => notFound("offer"),
      decline: async () => notFound("offer"),
    },
    // Mock Mode has no Team notices (nothing fabricated).
    teamNotices: { list: async () => [], read: async () => notFound("team notice") },
    // Mock Mode has no other sources to aggregate: an empty center, nothing fabricated.
    notificationCenter: {
      list: async () => ({ items: [], next: null, unreadCount: 0, truncated: false }),
      canMarkRead: () => false,
      markRead: async () => undefined,
    },
    // Mock Mode has nothing deleted to recover: an empty directory, nothing fabricated.
    recovery: {
      list: async () => [],
      status: async () => ({ state: "ACTIVE", recoveryDeadline: null, jobState: null }),
      recover: async () => notFound("recoverable item"),
    },
    // Mock Mode has no other people inviting me: an empty feed, nothing fabricated.
    invitationFeed: {
      list: async () => ({ items: [], next: null }),
      markRead: async () => notFound("invitation"),
    },
    notifications: {
      list: async () => [],
      unreadCount: async () => 0,
      get: async () => notFound("notification"),
      setRead: async () => notFound("notification"),
      dismiss: async () => notFound("notification"),
      snooze: async () => notFound("notification"),
      preferences: async () => clone(preferences),
      updatePreferences: async (patch) => {
        preferences = { ...preferences, ...patch, channels: { ...preferences.channels, ...patch.channels }, modules: preferences.modules && { ...preferences.modules, ...patch.modules }, available: preferences.available };
        return clone(preferences);
      },
      pushDevices: async () => [],
      // The mock server has no Web Push (pushPublicKey null), so nothing can subscribe.
      registerPushDevice: async () => invalid("Web Push is not configured"),
      revokePushDevice: async () => notFound("push device"),
    },

    reminders: {
      list: async (filter = {}) => clone(reminders.filter((item) => !filter.taskId || item.taskId === filter.taskId)),
      create: async (input) => {
        if (!input.title.trim() || input.channels.length === 0) invalid("A reminder needs a title and a channel");
        const created: Reminder = { ...clone(input), id: nextId("reminder"), revision: 1, state: "active", nextAt: null, exhausted: false };
        reminders.push(created);
        return clone(created);
      },
      update: async (current, patch) => {
        const item = reminder(current.id);
        Object.assign(item, clone(patch), { revision: item.revision + 1 });
        return clone(item);
      },
      setPaused: async (current, paused) => {
        const item = reminder(current.id);
        Object.assign(item, { state: paused ? "paused" : "active", revision: item.revision + 1 });
        return clone(item);
      },
      remove: async (current) => {
        reminders.splice(reminders.indexOf(reminder(current.id)), 1);
      },
      deliveries: async (id) => {
        reminder(id);
        return [];
      },
    },

    workingHours: {
      get: async () => clone(workingHours),
      update: async (apply) => {
        workingHours = { ...workingHours, workingHours: clone(apply(clone(workingHours.workingHours))), revision: workingHours.revision + 1 };
        return clone(workingHours);
      },
      // Not served in mock mode: My Day and the weekly review keep the local work-hours model.
      capacity: async () => null,
    },

    routines: {
      list: async () => clone(routines),
      create: async (input) => {
        if (!input.title.trim()) invalid("A routine needs a title");
        const created: Routine = { id: nextId("routine"), revision: 1, ...(await withHabits(input.title, input.habitIds)) };
        routines.push(created);
        return clone(created);
      },
      update: async (current, patch) => {
        const item = routine(current.id);
        const next = await withHabits(patch.title ?? item.title, patch.habitIds ?? item.habits.map((habit) => habit.id));
        Object.assign(item, next, { revision: item.revision + 1 });
        return clone(item);
      },
      remove: async (current) => {
        routines.splice(routines.indexOf(routine(current.id)), 1);
      },
      schedule: async (routineId) => {
        routine(routineId);
        const schedule = routineSchedules.get(routineId);
        return schedule ? clone(schedule) : null;
      },
      setSchedule: async (current, schedule) => {
        const item = routine(current.id);
        if (item.revision !== current.revision) conflict();
        if (schedule && schedule.endDate !== null && schedule.endDate < schedule.startDate) invalid("The end day must not be before the start day");
        if (schedule?.kind === "WEEKDAYS" && schedule.weekdays.length === 0) invalid("Pick at least one weekday");
        if (schedule) routineSchedules.set(item.id, clone(schedule));
        else routineSchedules.delete(item.id);
        item.revision += 1;
        return clone(item);
      },
      occurrences: async (routineId, from, to) => {
        const item = routine(routineId);
        const schedule = routineSchedules.get(routineId);
        const out: RoutineOccurrence[] = [];
        for (let day = from; day < to; day = addDaysToDay(day, 1)) {
          const done = executions.get(`${routineId}:${day}`);
          if (done) out.push(clone(done));
          else if (schedule && routineDue(schedule, day))
            out.push({ routineId, date: day, scheduledAt: instantAtTime(day, schedule.startTime), state: "PENDING", revision: item.revision, startedAt: null, completedAt: null, linkedHabits: item.habits.length, completedHabits: 0, percent: item.habits.length ? 0 : null });
        }
        return out;
      },
      execute: async (occurrence, action) => {
        const key = `${occurrence.routineId}:${occurrence.date}`;
        const before = executions.get(key);
        const revision = before?.revision ?? routine(occurrence.routineId).revision;
        if (revision !== occurrence.revision || (before && before.state !== "RUNNING") || (action === "START" && before)) conflict();
        if (occurrence.scheduledAt === null || occurrence.scheduledAt > new Date().toISOString()) invalid("This day hasn’t started yet");
        const now = new Date().toISOString();
        const next: RoutineOccurrence = {
          ...occurrence,
          state: action === "START" ? "RUNNING" : action === "COMPLETE" ? "COMPLETED" : "SKIPPED",
          revision: revision + 1,
          startedAt: action === "START" ? now : (before?.startedAt ?? null),
          completedAt: action === "COMPLETE" ? now : null,
        };
        executions.set(key, next);
        return clone(next);
      },
    },

    taskFiles: {
      list: async (taskId) => (files.get(taskId) ?? []).map((item) => clone(item.attachment)),
      upload: async (taskId, file) => {
        if (!(ATTACHMENT_TYPES as readonly string[]).includes(file.type) || file.size <= 0 || file.size > ATTACHMENT_MAX_BYTES) invalid("Unsupported file");
        const attachment: TaskAttachment = { fileId: nextId("file"), name: file.name, mimeType: file.type, sizeBytes: file.size, status: "ready", attachedAt: new Date().toISOString() };
        files.set(taskId, [...(files.get(taskId) ?? []), { attachment, blob: file }]);
        return clone(attachment);
      },
      download: async (fileId) => {
        for (const list of files.values()) {
          const found = list.find((item) => item.attachment.fileId === fileId);
          if (found) return found.blob;
        }
        return notFound("file");
      },
      detach: async (taskId, fileId) => {
        files.set(taskId, (files.get(taskId) ?? []).filter((item) => item.attachment.fileId !== fileId));
      },
      remove: async (taskId, fileId) => {
        files.set(taskId, (files.get(taskId) ?? []).filter((item) => item.attachment.fileId !== fileId));
      },
    },

    bills: {
      list: async (archived) => bills.filter((item) => item.bill.archived === archived).map((item) => clone(item.bill)).sort((a, b) => a.dueDay.localeCompare(b.dueDay)),
      create: async (input) => {
        if (!input.name.trim()) invalid("A bill needs a name");
        const bill: Bill = {
          id: nextId("bill"),
          revision: 1,
          name: input.name.trim(),
          kind: input.kind,
          amount: input.amountRial,
          currency: "IRR",
          dueDay: input.dueDay,
          repeat: clone(input.repeat),
          archived: false,
          effectiveFrom: input.dueDay,
        };
        bills.push({ bill, versions: [versionOf(bill, true)], paid: new Set() });
        return clone(bill);
      },
      update: async (current, patch, effectiveFrom) => {
        const entry = billEntry(current.id);
        const { amountRial, ...rest } = patch;
        return nextBill(entry, { ...entry.bill, ...clone(rest), ...(amountRial ? { amount: amountRial } : {}), effectiveFrom, revision: entry.bill.revision + 1 });
      },
      setArchived: async (current, archived, effectiveFrom) => {
        const entry = billEntry(current.id);
        return nextBill(entry, { ...entry.bill, archived, effectiveFrom, revision: entry.bill.revision + 1 });
      },
      preview: async (billId, from, to) => {
        const { bill, paid } = billEntry(billId);
        return occurrencesOf(bill.dueDay, bill.repeat, from, to).map(
          (day): BillOccurrence => ({ key: day, dueDay: day, amount: bill.amount, currency: bill.currency, state: paid.has(day) ? "paid" : "unpaid" }),
        );
      },
      history: async (billId) => clone(billEntry(billId).versions),
      recordPayment: async (current, key) => {
        const entry = billEntry(current.id);
        if (entry.paid.has(key)) throw new RepositoryError("conflict", "Already paid");
        entry.paid.add(key);
      },
    },

    financeReports: {
      report: async (from, to) => {
        const list = await transactions(from, to);
        if (list.length === 0) return { from, to, postingCount: 0, currencies: [] };
        const sum = (kind: Transaction["kind"]) => list.filter((tx) => tx.kind === kind).reduce((total, tx) => total + tx.amountToman * 10, 0);
        const income = sum("income");
        const expense = sum("expense");
        const text = (value: number) => shiftDecimal(String(Math.round(value)), 0);
        return {
          from,
          to,
          postingCount: list.length,
          currencies: [{ currency: "IRR", income: text(income), expense: text(expense), fees: "0", transferIn: "0", transferOut: "0", adjustments: "0", net: text(income - expense) }],
        };
      },
      exportFile: async (from, to, format) => {
        const list = await transactions(from, to);
        const blob =
          format === "json"
            ? new Blob([JSON.stringify({ version: 1, from, to, transactions: list }, null, 2)], { type: "application/json" })
            : new Blob([["day,kind,title,amount_irr", ...list.map((tx) => `${tx.day},${tx.kind},"${tx.title.replaceAll('"', '""')}",${tx.amountToman * 10}`)].join("\n")], { type: "text/csv" });
        return { blob, filename: `personal-finance.${format}` };
      },
    },
  };
}
