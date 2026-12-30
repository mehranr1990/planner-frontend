/*
 * REMINDER and NOTIFICATION_PREFERENCE.
 * Not carried: a reminder's fixed time zone and excluded dates (kept on the server), delivery marks and the
 * notification inbox (device-local), and the preference fields this app has no place for (email, web push,
 * per-area channels, reactivate on reopen).
 * Reminders the server manages for a habit or routine are not materialised: the habit's own setting reminds here.
 */
import type { ReminderSchedule, ReminderState } from "@/data/personal-services";
import { firesTable, remindersTable, tombstonesTable, type ReminderRow } from "../../repos/habits/rows";
import { NOTIFICATION_PREFS_KEY, prefsTable } from "../../repos/settings/rows";
import { blankRecord } from "../records";
import { joinKey } from "../ctx";
import { same } from "../merge";
import { idsTable, opsTable, recordsTable } from "../tables";
import type { AdapterCtx, Command, EntityAdapter, Fields } from "../types";
import { changed } from "./goals";
import type { RecordKind } from "./client-record";
import { agreedOnly, say, spoken } from "./client-record-b";

type Rule = Record<string, unknown> & { kind: "ABSOLUTE" | "LOCAL" | "TASK" };
type ReminderFields = {
  title: string | null;
  body: string | null;
  taskId: string | null;
  rule: Rule | null;
  channels: string[] | null;
  urgent: boolean | null;
  state: ReminderState | "canceled";
};
type ServerReminder = {
  title: string;
  body: string | null;
  taskId: string | null;
  rule: Rule;
  channels: string[];
  urgent: boolean;
  state: "ACTIVE" | "PAUSED" | "CANCELED";
  habitId: string | null;
  routineId: string | null;
};

/** One shape for every canceled reminder, so an edit made here against a cancel is a conflict, never lost. */
const CANCELED: ReminderFields = { title: null, body: null, taskId: null, rule: null, channels: null, urgent: null, state: "canceled" };
const CHANNEL: Record<string, string> = { inApp: "IN_APP", email: "EMAIL", webPush: "WEB_PUSH" };
const FIELD = { due: "DUE_AT", start: "PLANNED_START_AT", scheduled: "SCHEDULED_DATE" } as const;

function ruleOf(s: ReminderSchedule): Rule {
  if (s.kind === "at") return { version: 1, kind: "ABSOLUTE", at: new Date(s.at).toISOString() };
  if (s.kind === "local") {
    const r = s.repeat;
    return {
      version: 1,
      kind: "LOCAL",
      startDate: s.day,
      time: s.time,
      recurrence: r
        ? {
            version: 1,
            frequency: r.frequency === "weekdays" ? "SELECTED_WEEKDAYS" : r.frequency.toUpperCase(),
            interval: r.interval,
            weekdays: r.frequency === "weekdays" ? [...r.weekdays].sort() : [],
            until: r.until,
            count: r.count,
            exclusions: [],
          }
        : null,
    };
  }
  return { version: 1, kind: "TASK", field: FIELD[s.field], offsetMinutes: s.offsetMinutes, ...(s.field === "scheduled" ? { localTime: s.time } : {}) };
}

function scheduleOf(rule: Rule): ReminderSchedule {
  const r = rule as unknown as {
    at: string;
    startDate: string;
    time: string;
    recurrence: { frequency: string; interval: number; weekdays: number[]; until: string | null; count: number | null } | null;
    field: string;
    offsetMinutes: number;
    localTime?: string;
  };
  if (rule.kind === "ABSOLUTE") return { kind: "at", at: r.at };
  if (rule.kind === "LOCAL") {
    const x = r.recurrence;
    return {
      kind: "local",
      day: r.startDate,
      time: r.time,
      repeat: x
        ? ({
            frequency: x.frequency === "SELECTED_WEEKDAYS" ? "weekdays" : x.frequency.toLowerCase(),
            interval: x.interval,
            weekdays: x.weekdays,
            until: x.until,
            count: x.count,
          } as never)
        : null,
    };
  }
  const field = r.field === "DUE_AT" ? "due" : r.field === "PLANNED_START_AT" ? "start" : "scheduled";
  return { kind: "task", field, offsetMinutes: r.offsetMinutes, time: r.localTime ?? null };
}

function reminderFields(data: unknown): ReminderFields {
  const r = data as ServerReminder;
  if (r.state === "CANCELED") return CANCELED;
  // Through the local shape and back: defaults and excluded dates do not make the two sides differ.
  return {
    title: r.title,
    body: r.body ?? null,
    taskId: r.taskId,
    rule: ruleOf(scheduleOf(r.rule)),
    channels: [...r.channels].sort(),
    urgent: r.urgent,
    state: r.state === "PAUSED" ? "paused" : "active",
  };
}

const managed = (data: unknown) => {
  const r = data as ServerReminder | null | undefined;
  return !!(r?.habitId || r?.routineId);
};

const recordOf = (ctx: AdapterCtx, type: string, localId: string) => recordsTable(ctx.db).where("localKey").equals(joinKey(type, localId)).first();

export const reminderAdapter: EntityAdapter<ReminderFields> = {
  type: "REMINDER",
  order: 55,
  space: "personal",
  tables: ["habitReminders", "habitReminderFires", "tombstones", "tasks", "projectTasks", "syncRecords", "syncOps"],
  important: ["title", "rule", "taskId", "state"],
  text: ["body"],
  // Cancelling is this entity's deletion: an edit made on the other side is kept as a copy, not merged into it.
  gone: (data) => (data as ServerReminder).state === "CANCELED",
  outbox: { reminder: (op) => [op.entityId] },
  listLocal: async (ctx) => (await remindersTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await remindersTable(ctx.db).get(localId);
    if (!row) {
      const record = await recordOf(ctx, "REMINDER", localId);
      const base = record?.base as ReminderFields | null | undefined;
      if (base && managed(record!.baseData)) return { fields: base };
      if ((await tombstonesTable(ctx.db).get(localId))?.entityType === "reminder") {
        const remote = (record?.shadow?.data ?? record?.baseData) as ServerReminder | null | undefined;
        return { fields: null };
      }
      return null;
    }
    // The cloud's reminder names neither a Project task nor one already deleted: the Project link travels beside it.
    const inProject = !!row.taskId && !!(await ctx.db.table("projectTasks").get(row.taskId));
    const agreed = (await recordOf(ctx, "REMINDER", localId))?.base as ReminderFields | null | undefined;
    const unnamed = inProject || (!!row.taskId && !(await ctx.db.table("tasks").get(row.taskId)) && !agreed?.taskId);
    const taskId = row.taskId && !unnamed ? await ctx.serverId("TASK", row.taskId) : null;
    const fields: ReminderFields = {
      title: row.title,
      body: row.body,
      taskId,
      rule: ruleOf(row.schedule),
      channels: row.channels.map((c) => CHANNEL[c]!).sort(),
      urgent: row.urgent,
      state: row.state,
    };
    // A reminder the cloud never had is carried whole by its private record (REMINDER_LOCAL).
    if (unnamed && row.schedule.kind === "task" && !(await recordOf(ctx, "REMINDER", localId))?.rev) return null;
    if (unnamed && row.schedule.kind === "task") return { fields, waiting: "A reminder counted from a Project or deleted task is not synced yet" };
    return { fields, requires: taskId ? [{ type: "TASK", localId: row.taskId! }] : [] };
  },
  toFields: (_ctx, data) => reminderFields(data),
  async command(ctx, { desired, server, serverData }): Promise<Command | null> {
    if (managed(serverData)) return null;
    if (!desired || desired.state === "canceled") return server && server.state !== "canceled" ? { operation: "REMINDER_CANCEL", body: {} } : null;
    if (server?.state === "canceled") return null;
    const task = async () => {
      if (!desired.taskId) return {};
      const localId = await ctx.localId("TASK", desired.taskId);
      return { taskId: desired.taskId, taskRevision: Math.max(1, await ctx.rev("TASK", localId)) };
    };
    if (!server) {
      if (desired.taskId) {
        // The task's newest revision is needed: wait while it is still being changed.
        const record = await recordOf(ctx, "TASK", await ctx.localId("TASK", desired.taskId));
        if (!record?.rev || (await opsTable(ctx.db).where("recordKey").equals(record.key).count())) return null;
      }
      return {
        operation: "REMINDER_CREATE",
        baseRevision: 0,
        body: { title: desired.title, body: desired.body, rule: desired.rule, channels: desired.channels, urgent: desired.urgent, ...(await task()) },
      };
    }
    const diff = changed(desired, server, ["state"]) as Partial<ReminderFields> | null;
    if (diff) {
      const body: Record<string, unknown> = { ...diff };
      if ("taskId" in diff || "rule" in diff) {
        Object.assign(body, { taskId: desired.taskId }, await task());
        const exclusions = (serverData as { rule?: { recurrence?: { exclusions?: string[] } | null } }).rule?.recurrence?.exclusions;
        const rule = desired.rule as Rule & { recurrence?: Record<string, unknown> | null };
        body.rule = rule.recurrence && exclusions?.length ? { ...rule, recurrence: { ...rule.recurrence, exclusions } } : rule;
      }
      return { operation: "REMINDER_PATCH", body };
    }
    return desired.state === server.state ? null : { operation: desired.state === "paused" ? "REMINDER_PAUSE" : "REMINDER_RESUME", body: {} };
  },
  async write(ctx, { localId, fields, data }) {
    if (managed(data)) return;
    const stored = await remindersTable(ctx.db).get(localId);
    if (fields.state === "canceled") {
      await remindersTable(ctx.db).delete(localId);
      await firesTable(ctx.db).where("entityId").equals(localId).delete();
      await tombstonesTable(ctx.db).put({ id: localId, entityType: "reminder", deletedAt: ctx.now(), updatedAt: ctx.now(), rev: stored?.rev ?? 1 });
      return;
    }
    const schedule = stored && same(ruleOf(stored.schedule), fields.rule) ? stored.schedule : scheduleOf(fields.rule!);
    const rearm = !stored || schedule !== stored.schedule || (stored.state === "paused" && fields.state === "active");
    const row: ReminderRow = {
      ...stored,
      id: localId,
      title: fields.title!,
      body: fields.body,
      // A link the cloud cannot name (Project or deleted task) stays.
      taskId: fields.taskId ? await ctx.localId("TASK", fields.taskId) : stored?.taskId && !(await ctx.db.table("tasks").get(stored.taskId)) ? stored.taskId : null,
      schedule,
      channels: Object.keys(CHANNEL).filter((c) => fields.channels!.includes(CHANNEL[c]!)) as ReminderRow["channels"],
      urgent: fields.urgent!,
      state: fields.state,
      nextAt: stored?.nextAt ?? null,
      armedAt: rearm ? ctx.now() : stored.armedAt,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    };
    await remindersTable(ctx.db).put(row);
    await tombstonesTable(ctx.db).delete(localId);
  },
  async remove(ctx, localId) {
    await remindersTable(ctx.db).delete(localId);
    await firesTable(ctx.db).where("entityId").equals(localId).delete();
  },
};

type PrefsFields = { inApp: boolean; quiet: { start: string; end: string } | null };

export const notificationPreferenceAdapter: EntityAdapter<PrefsFields> = {
  type: "NOTIFICATION_PREFERENCE",
  order: 56,
  space: "personal",
  tables: ["settingsNotificationPrefs", "syncRecords", "syncIds"],
  important: ["inApp", "quiet"],
  text: [],
  outbox: {},
  listLocal: async (ctx) => ((await prefsTable(ctx.db).get(NOTIFICATION_PREFS_KEY)) ? [NOTIFICATION_PREFS_KEY] : []),
  async read(ctx) {
    const row = await prefsTable(ctx.db).get(NOTIFICATION_PREFS_KEY);
    if (!row) return null;
    return { fields: { inApp: row.inApp, quiet: row.quietStart && row.quietEnd ? { start: row.quietStart, end: row.quietEnd } : null } };
  },
  toFields(_ctx, data) {
    const p = data as { inApp: boolean; quietStart: string | null; quietEnd: string | null };
    return { inApp: p.inApp, quiet: p.quietStart && p.quietEnd ? { start: p.quietStart, end: p.quietEnd } : null };
  },
  localIdOf: () => NOTIFICATION_PREFS_KEY,
  /** The settings screen writes no outbox row: a change is found by comparing with what was agreed. */
  async prepare(ctx) {
    await ctx.db.transaction("rw", [prefsTable(ctx.db), recordsTable(ctx.db), idsTable(ctx.db)], async () => {
      const local = await notificationPreferenceAdapter.read(ctx, NOTIFICATION_PREFS_KEY);
      if (!local) return;
      const type = "NOTIFICATION_PREFERENCE";
      const record = (await recordOf(ctx, type, NOTIFICATION_PREFS_KEY)) ?? blankRecord(type, await ctx.serverId(type, NOTIFICATION_PREFS_KEY), NOTIFICATION_PREFS_KEY);
      if (!record.blocked && !record.shadow && !same(local.fields, record.base)) await recordsTable(ctx.db).put({ ...record, planned: 1 });
    });
  },
  command(_ctx, { desired, server }): Command | null {
    if (!desired) return null;
    const diff = server ? changed(desired, server) : desired;
    if (!diff) return null;
    const body = {
      ...(diff.inApp === undefined ? {} : { inApp: diff.inApp }),
      ...(diff.quiet === undefined ? {} : { quietStart: diff.quiet?.start ?? null, quietEnd: diff.quiet?.end ?? null }),
    };
    return { operation: "NOTIFICATION_PREFERENCE_PATCH", resourceId: null, ...(server ? {} : { baseRevision: 0 }), body };
  },
  async write(ctx, { fields }) {
    const stored = await prefsTable(ctx.db).get(NOTIFICATION_PREFS_KEY);
    await prefsTable(ctx.db).put({
      key: NOTIFICATION_PREFS_KEY,
      inApp: fields.inApp,
      quietStart: fields.quiet?.start ?? null,
      quietEnd: fields.quiet?.end ?? null,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    });
  },
  async remove(ctx) {
    await prefsTable(ctx.db).delete(NOTIFICATION_PREFS_KEY);
  },
};

export const reminderAdapters = [reminderAdapter, notificationPreferenceAdapter];

// ── CLIENT_RECORD kind ───────────────────────────────────────────────────────────────────────────────────────

const reminderKind: RecordKind = {
  kind: "REMINDER",
  tables: ["habitReminders", "projectTasks"],
  shape: ["projectTask"],
  important: [],
  outbox: {},
  pristine: async () => true,
  keys: async (ctx) => spoken(ctx, reminderKind, (await remindersTable(ctx.db).toCollection().primaryKeys()) as string[]),
  key: (ctx, target) => ctx.serverId("REMINDER", target),
  target: (ctx, key) => ctx.localId("REMINDER", key),
  async read(ctx, { target, base }) {
    const row = await remindersTable(ctx.db).get(target);
    if (!row) return agreedOnly(base);
    const value: Fields = { projectTask: null };
    const requires = [{ type: "REMINDER", localId: target }];
    const task = row.taskId ? await ctx.db.table("projectTasks").get(row.taskId) : undefined;
    if (task) {
      value.projectTask = { projectId: await ctx.serverId("PROJECT", (task as { projectId: string }).projectId), taskId: await ctx.serverId("PROJECT_TASK", row.taskId!) };
      requires.push({ type: "PROJECT_TASK", localId: row.taskId! });
    }
    return say(["projectTask"], base, value, requires);
  },
  async write(ctx, { target }, value) {
    const row = await remindersTable(ctx.db).get(target);
    if (!row) return false;
    const link = value.projectTask as { taskId: string } | null | undefined;
    let taskId = row.taskId;
    if (link) {
      taskId = await ctx.localId("PROJECT_TASK", link.taskId);
      if (!(await ctx.db.table("projectTasks").get(taskId))) return false;
    } else if (taskId && (await ctx.db.table("projectTasks").get(taskId))) taskId = null;
    if (taskId !== row.taskId) await remindersTable(ctx.db).put({ ...row, taskId, rev: row.rev + 1, updatedAt: ctx.now() });
  },
};

/** A reminder counted from a task the cloud cannot name: the cloud holds no reminder, only this private copy. */
async function localOnly(ctx: AdapterCtx, row: ReminderRow): Promise<boolean> {
  if (row.schedule.kind !== "task" || !row.taskId) return false;
  if ((await recordOf(ctx, "REMINDER", row.id))?.rev) return false;
  return !!(await ctx.db.table("projectTasks").get(row.taskId)) || !(await ctx.db.table("tasks").get(row.taskId));
}

const localKind: RecordKind = {
  kind: "REMINDER_LOCAL",
  tables: ["habitReminders", "projectTasks", "tasks", "syncRecords"],
  shape: ["title", "body", "rule", "channels", "urgent", "state", "projectTask", "taskId"],
  important: ["title", "rule", "state"],
  outbox: { reminder: (op) => [op.entityId] },
  keys: async (ctx) => {
    const out: string[] = [];
    for (const row of await remindersTable(ctx.db).toArray()) if (await localOnly(ctx, row)) out.push(row.id);
    return out;
  },
  key: (ctx, target) => ctx.serverId("REMINDER", target),
  target: (ctx, key) => ctx.localId("REMINDER", key),
  async read(ctx, { target, base }) {
    const row = await remindersTable(ctx.db).get(target);
    if (!row) return base ? { fields: null } : null;
    if (!(await localOnly(ctx, row))) return agreedOnly(base);
    const task = row.taskId ? ((await ctx.db.table("projectTasks").get(row.taskId)) as { projectId: string } | undefined) : undefined;
    const fields: Fields = {
      title: row.title,
      body: row.body,
      rule: ruleOf(row.schedule),
      channels: row.channels.map((c) => CHANNEL[c]!).sort(),
      urgent: row.urgent,
      state: row.state,
      projectTask: task ? { projectId: await ctx.serverId("PROJECT", task.projectId), taskId: await ctx.serverId("PROJECT_TASK", row.taskId!) } : null,
      // A task deleted here keeps its id, so the reminder stays the same everywhere.
      taskId: task ? null : row.taskId,
    };
    return { fields, requires: task ? [{ type: "PROJECT_TASK", localId: row.taskId! }] : [] };
  },
  async write(ctx, { target }, value) {
    const table = remindersTable(ctx.db);
    const stored = await table.get(target);
    const link = value.projectTask as { taskId: string } | null | undefined;
    const taskId = link ? await ctx.localId("PROJECT_TASK", link.taskId) : ((value.taskId as string | null | undefined) ?? null);
    if (link && !(await ctx.db.table("projectTasks").get(taskId!))) return false;
    if (typeof value.title !== "string") return;
    const schedule = scheduleOf(value.rule as Rule);
    const channels = (value.channels as string[]).map((c) => Object.keys(CHANNEL).find((key) => CHANNEL[key] === c)!) as ReminderRow["channels"];
    const next = {
      id: target,
      title: value.title,
      body: (value.body as string | null | undefined) ?? null,
      taskId,
      schedule,
      channels,
      urgent: value.urgent === true,
      state: value.state as ReminderRow["state"],
    };
    if (stored && same(next, Object.fromEntries(Object.keys(next).map((key) => [key, (stored as unknown as Fields)[key]])))) return;
    // A reminder that arrives fires from now on, never for occurrences already past.
    await table.put({ ...stored, ...next, nextAt: stored?.nextAt ?? null, armedAt: stored?.armedAt ?? ctx.now(), rev: (stored?.rev ?? 0) + 1, updatedAt: ctx.now() });
  },
  async remove(ctx, { target }) {
    await remindersTable(ctx.db).delete(target);
  },
};

export const reminderKinds: readonly RecordKind[] = [reminderKind, localKind];
