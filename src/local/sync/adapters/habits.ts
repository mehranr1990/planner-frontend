/*
 * HABIT, HABIT_ENTRY, ROUTINE and ROUTINE_RUN.
 * Pinned, order, the spelling of the unit, a later start day, routine creation time and zone, and run times travel as
 * CLIENT_RECORD (kinds below). Not carried: a change of a habit's type or unit, and reminderArmedAt (this device's).
 */
import Dexie from "dexie";
import type { Habit, HabitIcon, HabitTimeOfDay } from "@/data/domain";
import type { RoutineSchedule } from "@/data/personal-services";
import { weekdayOfDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { decimalText, entryDays, startOf, unitCodeOf } from "../../repos/habits/entries";
import { appendEntryRevisions } from "../../repos/habits/entry-revisions";
import { habitsTable, routineDaysTable, routinesTable, toHabit, type HabitRow, type RoutineRow, type RunState } from "../../repos/habits/rows";
import { createAdapterCtx, joinKey } from "../ctx";
import { same } from "../merge";
import { opsTable, recordsTable } from "../tables";
import type { AdapterCtx, Command, EntityAdapter, Fields, Ref } from "../types";
import { changed } from "./goals";
import type { RecordKind } from "./client-record";
import { agreedOnly, arrived, clientValue, known, markArrived, ownStamp, say, spoken } from "./client-record-b";

const recordOf = (ctx: AdapterCtx, type: string, localId: string) => recordsTable(ctx.db).where("localKey").equals(joinKey(type, localId)).first();
const queued = async (ctx: AdapterCtx, type: string, localId: string) => {
  const record = await recordOf(ctx, type, localId);
  return record ? (await opsTable(ctx.db).where("recordKey").equals(record.key).count()) > 0 : false;
};

/** Children that will not be sent (refused, kept here, or waiting for a reason) never hold a parent's archiving. */
const stuck = (record: { blocked?: string; keptLocal?: boolean; waiting?: string } | undefined) => !!(record?.blocked || record?.keptLocal || record?.waiting);

// ── HABIT ────────────────────────────────────────────────────────────────────────────────────────────────────

type Rule = { kind: "DAILY" } | { kind: "WEEKLY" } | { kind: "WEEKDAYS"; weekdays: number[] } | { kind: "INTERVAL"; days: number };
type ServerSchedule = { revision: number; effectiveFrom: string; target: string; status: string; schedule: { startDate: string; rule: Rule } };
type ServerHabit = {
  title: string;
  icon?: string;
  category?: string | null;
  unitLabel?: string | null;
  timeOfDay?: string;
  preferredTime?: string | null;
  reminder?: { time: string; ifNotDone?: boolean } | null;
  type: "CHECKBOX" | "QUANTITY" | "DURATION";
  unit: string;
  schedules: ServerSchedule[];
};

type HabitFields = {
  title: string;
  icon: string;
  area: string | null;
  restWeekdays: number[];
  /** Null: a checkbox habit. */
  targetAmount: string | null;
  unit: string | null;
  unitLabel: string | null;
  startDay: string;
  archived: boolean;
  timeOfDay: string;
  preferredTime: string | null;
  reminder: { time: string; ifNotDone: boolean } | null;
};

const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
const latestOf = (habit: ServerHabit) => [...habit.schedules].sort((a, b) => a.revision - b.revision).at(-1)!;
/** Version in force on a day: the highest revision of those effective by then (the server's `scheduleAt`). */
const scheduleOn = (schedules: ServerSchedule[], day: string) => schedules.filter((v) => v.effectiveFrom <= day).sort((a, b) => a.revision - b.revision).at(-1);

function restOf(schedule: ServerSchedule["schedule"]): number[] {
  const { rule } = schedule;
  const allBut = (due: number[]) => ALL_WEEKDAYS.filter((day) => !due.includes(day));
  if (rule.kind === "WEEKDAYS") return allBut(rule.weekdays.map((iso) => iso % 7));
  if (rule.kind === "WEEKLY" || (rule.kind === "INTERVAL" && rule.days === 7)) return allBut([weekdayOfDay(schedule.startDate)]);
  return [];
}

function ruleFor(rest: number[]): Rule {
  if (!rest.length) return { kind: "DAILY" };
  return { kind: "WEEKDAYS", weekdays: ALL_WEEKDAYS.filter((day) => !rest.includes(day)).map((day) => day || 7).sort((a, b) => a - b) };
}

/** The server refuses entries before the start day, the local app does not: the earlier of the two is the start. */
function startDayOf(habit: Habit): string {
  return [startOf(habit), ...entryDays(habit)].sort()[0]!;
}

function habitFields(habit: Habit): HabitFields {
  const unit = habit.target ? unitCodeOf(habit) : null;
  // A unit the server's Latin codes cannot spell travels as the display label.
  const unspelled = habit.target && unit === "COUNT" && habit.target.unit.trim().toUpperCase() !== "COUNT" ? habit.target.unit.trim() : null;
  return {
    title: habit.title.trim(),
    icon: habit.icon ?? "default",
    area: habit.area?.trim() || null,
    restWeekdays: [...habit.restWeekdays].sort(),
    targetAmount: habit.target ? decimalText(habit.target.amount) : null,
    unit,
    unitLabel: habit.target ? habit.target.label?.trim() || unspelled || null : null,
    startDay: startDayOf(habit),
    archived: habit.archived === true,
    timeOfDay: habit.timeOfDay ?? "anytime",
    preferredTime: habit.preferredTime ?? null,
    reminder: habit.reminder ? { time: habit.reminder.time, ifNotDone: habit.reminder.ifNotDone } : null,
  };
}

const habitBody = (diff: Partial<HabitFields>) => {
  const body: Record<string, unknown> = {};
  if ("title" in diff) body.title = diff.title;
  if ("icon" in diff) body.icon = diff.icon!.toUpperCase();
  if ("area" in diff) body.category = diff.area;
  if ("unitLabel" in diff) body.unitLabel = diff.unitLabel;
  if ("timeOfDay" in diff) body.timeOfDay = diff.timeOfDay!.toUpperCase();
  if ("preferredTime" in diff) body.preferredTime = diff.preferredTime;
  if ("reminder" in diff) body.reminder = diff.reminder;
  return body;
};

/** A change of type or unit, which the server can not express: the habit and its entries are left as they are. */
function frozen(base: HabitFields | null | undefined, fields: HabitFields): string | undefined {
  return base && (base.unit !== fields.unit || (base.targetAmount === null) !== (fields.targetAmount === null))
    ? "A habit's type and unit can not be changed in the cloud"
    : undefined;
}

export const habitAdapter: EntityAdapter<HabitFields> = {
  type: "HABIT",
  order: 12,
  space: "personal",
  tables: ["habits", "syncRecords", "syncOps", "syncIds"],
  important: ["title", "targetAmount", "unit", "restWeekdays", "startDay", "archived"],
  text: [],
  outbox: { habit: (op) => [op.entityId] },
  listLocal: async (ctx) => (await habitsTable(ctx.db).orderBy("rank").primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await habitsTable(ctx.db).get(localId);
    if (!row) return null;
    const fields = habitFields(toHabit(row));
    const record = await recordOf(ctx, "HABIT", localId);
    const base = record?.base as HabitFields | null | undefined;
    const reason = frozen(base, fields);
    if (reason) return { fields, waiting: reason };
    const requires: Ref[] = [];
    // The server takes no new entry for an archived habit: its entries go first. Only the archiving itself waits
    // (other changes go now, or the entries, which wait for them, would never be sent).
    if (fields.archived && record?.rev && base?.archived === false && same({ ...fields, archived: false }, base)) {
      for (const id of await habitEntryAdapter.listLocal(ctx)) {
        if (!id.startsWith(`${localId}|`)) continue;
        const entry = await recordOf(ctx, "HABIT_ENTRY", id);
        if (!stuck(entry)) requires.push({ type: "HABIT_ENTRY", localId: id });
      }
    }
    return { fields, requires };
  },
  toFields(_ctx, data) {
    const habit = data as ServerHabit;
    const latest = latestOf(habit);
    const quantity = habit.type !== "CHECKBOX";
    return {
      title: habit.title,
      icon: (habit.icon ?? "DEFAULT").toLowerCase(),
      area: habit.category ?? null,
      restWeekdays: restOf(latest.schedule),
      targetAmount: quantity ? decimalText(Number(latest.target)) : null,
      unit: quantity ? habit.unit : null,
      unitLabel: quantity ? (habit.unitLabel ?? null) : null,
      startDay: latest.schedule.startDate,
      archived: latest.status === "ARCHIVED",
      timeOfDay: (habit.timeOfDay ?? "ANYTIME").toLowerCase(),
      preferredTime: habit.preferredTime ?? null,
      reminder: habit.reminder ? { time: habit.reminder.time, ifNotDone: habit.reminder.ifNotDone ?? true } : null,
    };
  },
  command(_ctx, { desired, server, serverData }): Command | null {
    if (!desired) return null; // habits are archived, never deleted
    if (!server) {
      return {
        operation: "HABIT_CREATE",
        baseRevision: 0,
        body: {
          ...habitBody(desired),
          type: desired.targetAmount === null ? "CHECKBOX" : "QUANTITY",
          unit: desired.unit ?? "COUNT",
          purpose: desired.unit === "ML" ? "WATER" : "GENERIC",
          target: desired.targetAmount ?? "1",
          timezone: getPlannerTimeZone(),
          schedule: { version: 1, startDate: desired.startDay, rule: ruleFor(desired.restWeekdays) },
        },
      };
    }
    const latest = latestOf(serverData as ServerHabit);
    // A day before the start was logged: the start moves back first (the server then accepts that day).
    if (desired.startDay < server.startDay)
      return {
        operation: "HABIT_PATCH",
        body: { schedule: { version: 1, startDate: desired.startDay, rule: latest.schedule.rule }, effectiveFrom: desired.startDay, confirmHistoricalChange: true },
      };
    const diff = changed(desired, server);
    if (!diff) return null;
    const body = habitBody(diff);
    if ("targetAmount" in diff) body.target = desired.targetAmount;
    if ("restWeekdays" in diff || "startDay" in diff)
      body.schedule = { version: 1, startDate: desired.startDay, rule: "restWeekdays" in diff ? ruleFor(desired.restWeekdays) : latest.schedule.rule };
    // Archiving goes alone and last; restoring goes with the first change.
    if ("archived" in diff && (!desired.archived || Object.keys(diff).length === 1)) body.status = desired.archived ? "ARCHIVED" : "ACTIVE";
    return { operation: "HABIT_PATCH", body };
  },
  async write(ctx, { localId, fields }) {
    const stored = await habitsTable(ctx.db).get(localId);
    const last = stored ? undefined : await habitsTable(ctx.db).orderBy("rank").last();
    const row: HabitRow = stored
      ? structuredClone(stored)
      : { id: localId, title: "", pinned: false, doneDays: [], restWeekdays: [], rank: (last?.rank ?? -1) + 1, rev: 0, updatedAt: 0, reminderArmedAt: ctx.now() };
    const before = stored ? habitFields(toHabit(stored)) : null;
    row.title = fields.title;
    // Absent means the default: a row that never had the field does not get one.
    if (fields.icon !== "default" || row.icon) row.icon = fields.icon as HabitIcon;
    if (fields.area) row.area = fields.area;
    else delete row.area;
    row.restWeekdays = fields.restWeekdays;
    if (before?.startDay !== fields.startDay) row.startDay = fields.startDay;
    if (fields.targetAmount === null) row.target = null;
    else {
      const unit = row.target && unitCodeOf(row) === fields.unit ? row.target.unit : fields.unit!.toLowerCase().replace(/_/g, " ");
      const label = fields.unitLabel === unit && !row.target?.label ? null : fields.unitLabel;
      row.target = { amount: Number(fields.targetAmount), unit, label };
    }
    row.archived = fields.archived;
    if (fields.timeOfDay !== "anytime" || row.timeOfDay) row.timeOfDay = fields.timeOfDay as HabitTimeOfDay;
    row.preferredTime = fields.preferredTime;
    if (before && !same(before.reminder, fields.reminder)) row.reminderArmedAt = ctx.now();
    row.reminder = fields.reminder;
    row.rev = (stored?.rev ?? 0) + 1;
    row.updatedAt = ctx.now();
    await habitsTable(ctx.db).put(row);
    if (!stored) await markArrived(ctx, "HABIT", localId);
  },
  async remove(ctx, localId) {
    await habitsTable(ctx.db).delete(localId);
  },
};

// ── HABIT_ENTRY ──────────────────────────────────────────────────────────────────────────────────────────────

/*
 * Local id "habitId|day|LOG|SKIP|REST" (+ "|serverId" for a further server entry of the same day, e.g. several
 * quantity logs made online). The local model has one amount per day: one member carries the local value minus the
 * others; lowering the day below their sum voids them.
 */
type Family = "LOG" | "SKIP" | "REST";
type EntryFields = { habitId: string; day: string; family: Family; value: string | null };
type ServerEntry = { habitId: string; localDate: string; kind: string; value: string | null };

const parse = (localId: string) => {
  const [habitId, day, family] = localId.split("|") as [string, string?, Family?];
  return day && family ? { habitId, day, family, base: `${habitId}|${day}|${family}` } : null;
};
const num = (value: unknown) => Math.round(Number(value ?? 0) * 1000) / 1000;

async function members(ctx: AdapterCtx, base: string) {
  const key = joinKey("HABIT_ENTRY", base);
  const rows = await recordsTable(ctx.db).where("localKey").between(key, `${key}|￿`, true, true).toArray();
  return rows.filter((r) => r.localKey === key || r.localKey.startsWith(`${key}|`)).sort((a, b) => a.localKey.localeCompare(b.localKey));
}

/** The day's value of one family in the habit row, or undefined when the day has none. */
async function dayValue(ctx: AdapterCtx, habit: HabitRow, day: string, family: Family, agreed: string | null | undefined): Promise<string | null | undefined> {
  if (family === "SKIP") return habit.skippedDays?.includes(day) ? null : undefined;
  if (family === "REST") return habit.restDays?.includes(day) ? null : undefined;
  const done = habit.doneDays.includes(day);
  if (!habit.target) return done ? "1" : agreed === "0" ? "0" : undefined;
  const amount = habit.amounts?.[day];
  // The target that applied on that day, so a later target change never rewrites what was logged.
  const server = (await recordOf(ctx, "HABIT", habit.id))?.baseData as ServerHabit | null | undefined;
  const target = Number((server && scheduleOn(server.schedules, day)?.target) ?? habit.target.amount);
  if (amount === undefined) return done ? (agreed ?? decimalText(target)) : undefined;
  const value = done && amount < target ? target : amount;
  return value > 0 ? decimalText(value) : undefined;
}

/** Local entry ids of one habit's marked days. */
function daysOf(row: HabitRow): string[] {
  const habit = toHabit(row);
  return entryDays(habit).map((day) => `${habit.id}|${day}|${habit.skippedDays?.includes(day) ? "SKIP" : habit.restDays?.includes(day) ? "REST" : "LOG"}`);
}

/** Days of a habit that differ from what was agreed. */
async function changedDays(db: LocalDb, habitId: string): Promise<string[]> {
  const ctx = createAdapterCtx(db, Date.now);
  const row = await habitsTable(db).get(habitId);
  const ids = new Set(row ? daysOf(row) : []);
  const records = new Map((await recordsTable(db).where("localKey").startsWith(joinKey("HABIT_ENTRY", `${habitId}|`)).toArray()).map((r) => [r.localId, r]));
  for (const id of records.keys()) ids.add(id);
  const out: string[] = [];
  for (const id of ids) {
    const local = await habitEntryAdapter.read(ctx, id);
    if (!local) continue;
    const record = records.get(id);
    if (!record || record.shadow || record.blocked || !same(local.fields, record.base)) out.push(id);
  }
  return out;
}

/** One habit has many outbox rows: its days are compared once per engine transaction. */
const compared = new WeakMap<object, Map<string, string[]>>();

export const habitEntryAdapter: EntityAdapter<EntryFields> = {
  type: "HABIT_ENTRY",
  order: 13,
  space: "personal",
  tables: ["habits", "habitEntryRevisions", "syncRecords", "syncOps", "syncIds"],
  important: ["family", "value"],
  text: [],
  outbox: {
    // The habit row holds every day: only days that differ from what was agreed are offered.
    habit: async (op, db: LocalDb) => {
      const transaction = Dexie.currentTransaction as object | null;
      const cache = (transaction && compared.get(transaction)) || new Map<string, string[]>();
      if (transaction) compared.set(transaction, cache);
      let ids = cache.get(op.entityId);
      if (!ids) cache.set(op.entityId, (ids = await changedDays(db, op.entityId)));
      return ids;
    },
  },
  async listLocal(ctx) {
    const ids: string[] = [];
    for (const row of await habitsTable(ctx.db).orderBy("rank").toArray()) ids.push(...daysOf(row));
    return ids;
  },
  async read(ctx, localId) {
    const key = parse(localId);
    const habit = key && (await habitsTable(ctx.db).get(key.habitId));
    if (!key || !habit) return null;
    const all = await members(ctx, key.base);
    const live = all.filter((r) => r.base !== null && !r.deleted);
    const carrier = live[0]?.localId ?? key.base;
    const own = all.find((r) => r.localId === localId);
    // Null once the server agrees it is gone, so a later state from the server simply applies.
    const gone = own?.base ? { fields: null } : null;
    const extras = live.slice(1);
    const extra = extras.find((r) => r.localId === localId);
    // A habit whose type or unit changed here: nothing of its history is touched.
    const habitBase = (await recordOf(ctx, "HABIT", key.habitId))?.base as HabitFields | null | undefined;
    const reason = frozen(habitBase, habitFields(toHabit(habit)));
    if (reason) return { fields: (own?.base as EntryFields | null) ?? null, waiting: reason };
    if (!extra && localId !== carrier) return gone;
    const value = await dayValue(ctx, habit, key.day, key.family, live.length ? String(num(live.reduce((sum, r) => sum + num(r.base!.value), 0))) : undefined);
    if (value === undefined) return gone;
    const others = extras.reduce((sum, r) => sum + num(r.base!.value), 0);
    const keep = key.family === "LOG" && !!habit.target && others < num(value);
    if (extra && !keep) return { fields: null };
    const mine = extra ? (extra.base!.value as string) : keep && value !== null ? decimalText(num(value) - others) : value;
    return {
      fields: { habitId: await ctx.serverId("HABIT", key.habitId), day: key.day, family: key.family, value: mine },
      requires: [{ type: "HABIT", localId: key.habitId }],
    };
  },
  toFields(_ctx, data) {
    const entry = data as ServerEntry;
    const family: Family = entry.kind === "SKIP" || entry.kind === "REST" ? entry.kind : "LOG";
    return { habitId: entry.habitId, day: entry.localDate, family, value: family === "LOG" ? decimalText(Number(entry.value ?? 1)) : null };
  },
  async localIdOf(ctx, serverId, data) {
    const entry = data as ServerEntry | null;
    if (!entry) return null;
    const family = entry.kind === "SKIP" || entry.kind === "REST" ? entry.kind : "LOG";
    const base = `${await ctx.localId("HABIT", entry.habitId)}|${entry.localDate}|${family}`;
    const taken = await recordOf(ctx, "HABIT_ENTRY", base);
    return taken && (taken.rev || taken.shadow) && taken.id !== serverId ? `${base}|${serverId}` : base;
  },
  async command(ctx, { localId, desired, server, serverDeleted }): Promise<Command | null> {
    const key = parse(localId);
    if (!key || !(await habitsTable(ctx.db).get(key.habitId))) return null;
    const parentId = await ctx.serverId("HABIT", key.habitId);
    const habitRevision = await ctx.rev("HABIT", key.habitId);
    const value = desired && desired.family === "LOG" ? { value: desired.value } : {};
    if (server) {
      if (!desired) return { operation: "HABIT_CORRECT", parentId, body: { habitRevision, void: true } };
      return desired.value === server.value ? null : { operation: "HABIT_CORRECT", parentId, body: { habitRevision, ...value } };
    }
    if (!desired) return null;
    // New or revived: wait until the habit itself has arrived (except its archiving, which waits for the entries).
    const habit = await habitAdapter.read(ctx, key.habitId);
    const agreed = (await recordOf(ctx, "HABIT", key.habitId))?.base as HabitFields | null | undefined;
    if (!agreed || (await queued(ctx, "HABIT", key.habitId)) || !same({ ...habit!.fields!, archived: agreed.archived && habit!.fields!.archived }, agreed)) return null;
    // A day changing its mark: the old entry is voided before the new one is sent.
    for (const family of ["LOG", "SKIP", "REST"] as const) {
      if (family === key.family) continue;
      for (const other of await members(ctx, `${key.habitId}|${key.day}|${family}`))
        if (other.base !== null && !other.deleted && (await habitEntryAdapter.read(ctx, other.localId))?.fields === null) return null;
    }
    if (serverDeleted) return { operation: "HABIT_CORRECT", parentId, body: { habitRevision, void: false, ...value } };
    return { operation: "HABIT_LOG", parentId, baseRevision: 0, body: { habitRevision, localDate: key.day, action: key.family, ...value } };
  },
  /** A day marked again after it was cleared, held back by `command`: planned again. */
  async prepare(ctx) {
    await ctx.db.transaction("rw", [habitsTable(ctx.db), recordsTable(ctx.db), ctx.db.table("syncIds")], async () => {
      for (const record of await recordsTable(ctx.db).where("type").equals("HABIT_ENTRY").toArray())
        if (record.deleted && !record.blocked && !record.planned && (await habitEntryAdapter.read(ctx, record.localId))?.fields)
          await recordsTable(ctx.db).put({ ...record, planned: 1 });
    });
  },
  async write(ctx, { localId, fields }) {
    const habitId = await ctx.localId("HABIT", fields.habitId);
    const stored = await habitsTable(ctx.db).get(habitId);
    if (!stored) return false;
    const { day, family } = fields;
    const row = structuredClone(stored);
    if (family === "SKIP") row.skippedDays = [...new Set([...(row.skippedDays ?? []), day])];
    else if (family === "REST") row.restDays = [...new Set([...(row.restDays ?? []), day])];
    else if (!row.target) {
      row.doneDays = row.doneDays.filter((d) => d !== day);
      if (fields.value !== "0") row.doneDays.push(day);
    } else {
      const old = (await habitEntryAdapter.read(ctx, localId))?.fields?.value;
      const current = (await dayValue(ctx, row, day, "LOG", undefined)) ?? 0;
      await setAmount(ctx, row, day, num(current) - num(old) + num(fields.value));
    }
    await putDay(ctx, stored, row);
  },
  async remove(ctx, localId) {
    const key = parse(localId);
    const stored = key && (await habitsTable(ctx.db).get(key.habitId));
    if (!key || !stored) return;
    const row = structuredClone(stored);
    if (key.family === "SKIP") row.skippedDays = (row.skippedDays ?? []).filter((d) => d !== key.day);
    else if (key.family === "REST") row.restDays = (row.restDays ?? []).filter((d) => d !== key.day);
    else {
      const old = (await habitEntryAdapter.read(ctx, localId))?.fields?.value;
      const current = (await dayValue(ctx, row, key.day, "LOG", undefined)) ?? 0;
      const left = row.target ? num(current) - num(old) : 0;
      if (left > 0) await setAmount(ctx, row, key.day, left);
      else {
        row.doneDays = row.doneDays.filter((d) => d !== key.day);
        if (row.amounts) delete row.amounts[key.day];
      }
    }
    await putDay(ctx, stored, row);
  },
};

async function setAmount(ctx: AdapterCtx, row: HabitRow, day: string, total: number): Promise<void> {
  const server = (await recordOf(ctx, "HABIT", row.id))?.baseData as ServerHabit | null | undefined;
  const target = Number((server && scheduleOn(server.schedules, day)?.target) ?? row.target!.amount);
  row.amounts = { ...row.amounts, [day]: num(total) };
  row.doneDays = row.doneDays.filter((d) => d !== day);
  if (num(total) >= target) row.doneDays.push(day);
}

/** Stores a day change with its local history, as the repository does. */
async function putDay(ctx: AdapterCtx, before: HabitRow, row: HabitRow): Promise<void> {
  if (same(toHabit(before), toHabit(row))) return;
  row.rev = before.rev + 1;
  row.updatedAt = ctx.now();
  await habitsTable(ctx.db).put(row);
  await appendEntryRevisions(ctx.db, toHabit(before), toHabit(row), new Date(before.updatedAt).toISOString(), new Date(ctx.now()).toISOString());
}

/** A reason to wait that has gone: planned again (the engine drops the plan while a record waits). */
async function replan(ctx: AdapterCtx, adapter: EntityAdapter<RoutineFields> | EntityAdapter<RunFields>): Promise<void> {
  await ctx.db.transaction("rw", [routinesTable(ctx.db), routineDaysTable(ctx.db), recordsTable(ctx.db), ctx.db.table("syncIds")], async () => {
    for (const record of await recordsTable(ctx.db).where("type").equals(adapter.type).toArray()) {
      const local = record.waiting ? await adapter.read(ctx, record.localId) : null;
      if (local && !local.waiting) await recordsTable(ctx.db).put({ ...record, waiting: undefined, planned: 1 });
    }
  });
}

// ── ROUTINE ──────────────────────────────────────────────────────────────────────────────────────────────────

type RoutineFields = { title: string; habitIds: string[]; archived: boolean; schedule: RoutineSchedule | null };

const scheduleFields = (s: Partial<RoutineSchedule> | null | undefined): RoutineSchedule | null =>
  s
    ? {
        kind: s.kind!,
        startDate: s.startDate!,
        endDate: s.endDate ?? null,
        weekdays: s.kind === "WEEKDAYS" ? [...s.weekdays!].sort() : [],
        startTime: s.startTime!,
        expectedMinutes: s.expectedMinutes ?? null,
        reminder: s.reminder ?? false,
        timezone: s.timezone!,
      }
    : null;

/** The server's shape: no nulls, weekdays only for WEEKDAYS. */
const scheduleBody = (s: RoutineSchedule | null) =>
  s && {
    kind: s.kind,
    startDate: s.startDate,
    ...(s.endDate ? { endDate: s.endDate } : {}),
    ...(s.kind === "WEEKDAYS" ? { weekdays: s.weekdays } : {}),
    startTime: s.startTime,
    ...(s.expectedMinutes ? { expectedMinutes: s.expectedMinutes } : {}),
    reminder: s.reminder,
    timezone: s.timezone,
  };

export const routineAdapter: EntityAdapter<RoutineFields> = {
  type: "ROUTINE",
  order: 14,
  space: "personal",
  tables: ["habitRoutines", "habitRoutineDays", "syncRecords", "syncIds"],
  important: ["title", "habitIds", "archived", "schedule"],
  text: [],
  outbox: { routine: (op) => [op.entityId] },
  prepare: (ctx) => replan(ctx, routineAdapter),
  listLocal: async (ctx) => (await routinesTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await routinesTable(ctx.db).get(localId);
    if (!row) return null;
    const requires: Ref[] = row.habitIds.map((id) => ({ type: "HABIT", localId: id }));
    const record = await recordOf(ctx, "ROUTINE", localId);
    const habitIds = [];
    for (const id of row.habitIds) habitIds.push(await ctx.serverId("HABIT", id));
    const schedule = scheduleFields(row.schedule);
    // The server keeps schedules in the account's zone; the routine's own zone travels beside it (ROUTINE kind).
    const zone = await accountZone(ctx);
    if (schedule && zone) schedule.timezone = zone;
    const fields = { title: row.title.trim(), habitIds, archived: row.archived, schedule };
    // An archived routine takes no run: its runs go first. Only the archiving itself waits.
    const base = record?.base as RoutineFields | null | undefined;
    if (row.archived && record?.rev && base?.archived === false && same({ ...fields, archived: false }, base)) {
      for (const run of await routineDaysTable(ctx.db).where("routineId").equals(localId).toArray())
        if (!stuck(await recordOf(ctx, "ROUTINE_RUN", run.id))) requires.push({ type: "ROUTINE_RUN", localId: run.id });
    }
    return { fields, requires };
  },
  toFields(_ctx, data) {
    const routine = data as { title: string; habitIds: string[]; status: string; schedule: Partial<RoutineSchedule> | null };
    return { title: routine.title, habitIds: routine.habitIds, archived: routine.status === "ARCHIVED", schedule: scheduleFields(routine.schedule) };
  },
  command(_ctx, { desired, server }): Command | null {
    if (!desired) return null; // routines are archived, never deleted
    if (!server) return { operation: "ROUTINE_CREATE", baseRevision: 0, body: { title: desired.title, habitIds: desired.habitIds } };
    const body = changed(desired, server, ["schedule", "archived"]) as Record<string, unknown> | null;
    const unarchive = !desired.archived && server.archived;
    if (body || unarchive) return { operation: "ROUTINE_PATCH", body: { ...body, ...(unarchive ? { status: "ACTIVE" } : {}) } };
    if (!same(desired.schedule, server.schedule)) return { operation: "ROUTINE_SCHEDULE_SET", body: { schedule: scheduleBody(desired.schedule) } };
    return desired.archived && !server.archived ? { operation: "ROUTINE_PATCH", body: { status: "ARCHIVED" } } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await routinesTable(ctx.db).get(localId);
    const habitIds = [];
    for (const id of fields.habitIds) habitIds.push(await ctx.localId("HABIT", id));
    const row: RoutineRow = {
      createdAt: Date.parse((data as { createdAt: string }).createdAt),
      ...stored,
      id: localId,
      title: fields.title,
      habitIds,
      archived: fields.archived,
      schedule: fields.schedule && { ...fields.schedule, timezone: ((await clientValue(ctx, "ROUTINE", localId))?.timezone as string | undefined) ?? fields.schedule.timezone },
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    };
    await routinesTable(ctx.db).put(row);
    if (!stored) await markArrived(ctx, "ROUTINE", localId);
  },
  async remove(ctx, localId) {
    await routinesTable(ctx.db).delete(localId);
  },
};

// ── ROUTINE_RUN ──────────────────────────────────────────────────────────────────────────────────────────────

type RunFields = { routineId: string; date: string; state: RunState };
type ServerRun = { routineId: string; localDate: string; state: RunState; revision: number; scheduledAt: string; startedAt: string | null; completedAt: string | null };

export const routineRunAdapter: EntityAdapter<RunFields> = {
  type: "ROUTINE_RUN",
  order: 15,
  space: "personal",
  tables: ["habitRoutineDays", "habitRoutines", "syncRecords", "syncOps", "syncIds"],
  important: ["state"],
  text: [],
  outbox: { routineDay: (op) => [op.entityId] },
  prepare: (ctx) => replan(ctx, routineRunAdapter),
  listLocal: async (ctx) => (await routineDaysTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await routineDaysTable(ctx.db).get(localId);
    if (!row) return null;
    const fields = { routineId: await ctx.serverId("ROUTINE", row.routineId), date: row.date, state: row.state };
    const waiting = (await routineAdapter.read(ctx, row.routineId))?.waiting;
    return waiting ? { fields, waiting } : { fields, requires: [{ type: "ROUTINE", localId: row.routineId }] };
  },
  toFields(_ctx, data) {
    const run = data as ServerRun;
    return { routineId: run.routineId, date: run.localDate, state: run.state };
  },
  async localIdOf(ctx, _serverId, data) {
    const run = data as ServerRun | null;
    return run ? `${await ctx.localId("ROUTINE", run.routineId)}:${run.localDate}` : null;
  },
  async command(ctx, { localId, desired, server }): Promise<Command | null> {
    if (!desired) return null;
    const row = (await routineDaysTable(ctx.db).get(localId))!;
    const action = desired.state === "COMPLETED" ? "COMPLETE" : "SKIP";
    if (server) {
      if (desired.state === server.state || desired.state === "RUNNING") return null;
      return { operation: "ROUTINE_RUN_ADVANCE", parentId: desired.routineId, body: { action } };
    }
    // The routine (with its schedule) has to be there first.
    const routine = await routineAdapter.read(ctx, row.routineId);
    const agreed = (await recordOf(ctx, "ROUTINE", row.routineId))?.base as RoutineFields | null | undefined;
    if (!routine?.fields || !agreed || (await queued(ctx, "ROUTINE", row.routineId)) || !same({ ...routine.fields, archived: agreed.archived && routine.fields.archived }, agreed)) return null;
    return {
      operation: "ROUTINE_RUN_CREATE",
      resourceId: await ctx.serverId("ROUTINE_RUN", localId),
      parentId: desired.routineId,
      localDate: desired.date,
      baseRevision: await ctx.rev("ROUTINE", row.routineId),
      // A run that was started keeps its start: the end follows as a second command.
      body: { action: desired.state === "RUNNING" || row.startedAt ? "START" : action },
    };
  },
  async write(ctx, { localId, data }) {
    const run = data as ServerRun;
    const stored = await routineDaysTable(ctx.db).get(localId);
    await routineDaysTable(ctx.db).put({
      ...stored,
      id: localId,
      routineId: await ctx.localId("ROUTINE", run.routineId),
      date: run.localDate,
      state: run.state,
      revision: run.revision,
      // The times of the device that ran it, when it has said them; the server's otherwise.
      ...(await runTimes(ctx, localId, run)),
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    });
  },
  async remove(ctx, localId) {
    await routineDaysTable(ctx.db).delete(localId);
  },
};

export const habitAdapters = [habitAdapter, habitEntryAdapter, routineAdapter, routineRunAdapter];

// ── CLIENT_RECORD kinds ──────────────────────────────────────────────────────────────────────────────────────

const RUN_TIMES = ["scheduledAt", "startedAt", "completedAt"] as const;

async function runTimes(ctx: AdapterCtx, localId: string, run: ServerRun) {
  const mine = await clientValue(ctx, "ROUTINE_RUN", localId);
  return Object.fromEntries(RUN_TIMES.map((key) => [key, (mine?.[key] as string | null | undefined) ?? run[key]])) as Pick<ServerRun, (typeof RUN_TIMES)[number]>;
}

/** The account's time zone, as last pulled. */
async function accountZone(ctx: AdapterCtx): Promise<string | undefined> {
  const settings = await recordsTable(ctx.db).where("type").equals("SETTINGS").first();
  return ((settings?.shadow?.data ?? settings?.baseData) as { timezone?: string } | null | undefined)?.timezone;
}

const HABIT_SHAPE = ["pinned", "order", "unit", "startDay"] as const;

const habitKind: RecordKind = {
  kind: "HABIT",
  tables: ["habits"],
  shape: HABIT_SHAPE,
  important: [],
  outbox: {},
  pristine: async () => true,
  keys: async (ctx) => spoken(ctx, habitKind, (await habitsTable(ctx.db).toCollection().primaryKeys()) as string[]),
  key: (ctx, target) => ctx.serverId("HABIT", target),
  target: (ctx, key) => ctx.localId("HABIT", key),
  async read(ctx, { target, base }) {
    const row = await habitsTable(ctx.db).get(target);
    if (!row) return agreedOnly(base);
    const value: Fields = {};
    // A habit that only arrived here has no order or spelling of its own until a choice is made.
    const own = !!base || !(await arrived(ctx, "HABIT", target));
    if (own || row.pinned) value.pinned = row.pinned;
    if (own) value.order = row.rank;
    if (own && row.target) value.unit = row.target.unit.slice(0, 60);
    if (own && row.startDay) value.startDay = row.startDay;
    return say(HABIT_SHAPE, base, value, [{ type: "HABIT", localId: target }]);
  },
  async write(ctx, { target }, value) {
    const row = await habitsTable(ctx.db).get(target);
    if (!row) return false;
    const next: HabitRow = structuredClone(row);
    if (typeof value.pinned === "boolean") next.pinned = value.pinned;
    if (typeof value.order === "number") next.rank = value.order;
    if (typeof value.unit === "string" && next.target) {
      const spelled = { ...next.target, unit: value.unit };
      if (unitCodeOf({ ...toHabit(next), target: spelled }) === unitCodeOf(toHabit(next))) next.target = spelled;
    }
    if (typeof value.startDay === "string") next.startDay = value.startDay;
    if (same(next, row)) return;
    await habitsTable(ctx.db).put({ ...next, rev: row.rev + 1, updatedAt: ctx.now() });
  },
};

const ROUTINE_SHAPE = ["createdAt", "timezone"] as const;

const routineKind: RecordKind = {
  kind: "ROUTINE",
  tables: ["habitRoutines"],
  shape: ROUTINE_SHAPE,
  important: [],
  outbox: {},
  pristine: async () => true,
  keys: async (ctx) => spoken(ctx, routineKind, (await routinesTable(ctx.db).toCollection().primaryKeys()) as string[]),
  key: (ctx, target) => ctx.serverId("ROUTINE", target),
  target: (ctx, key) => ctx.localId("ROUTINE", key),
  async read(ctx, { target, base }) {
    const row = await routinesTable(ctx.db).get(target);
    if (!row) return agreedOnly(base);
    const value: Fields = {};
    const createdAt = ownStamp(row.createdAt, (await known<{ createdAt?: string }>(ctx, "ROUTINE", target))?.createdAt);
    if (createdAt) value.createdAt = createdAt;
    const zone = await accountZone(ctx);
    if (row.schedule && zone && row.schedule.timezone !== zone) value.timezone = row.schedule.timezone;
    else if (base?.timezone) value.timezone = null;
    return say(ROUTINE_SHAPE, base, value, [{ type: "ROUTINE", localId: target }]);
  },
  async write(ctx, { target }, value) {
    const row = await routinesTable(ctx.db).get(target);
    if (!row) return false;
    const next = structuredClone(row);
    if (typeof value.createdAt === "string") next.createdAt = Date.parse(value.createdAt);
    if (typeof value.timezone === "string" && next.schedule) next.schedule.timezone = value.timezone;
    if (!same(next, row)) await routinesTable(ctx.db).put({ ...next, rev: row.rev + 1, updatedAt: ctx.now() });
  },
};

const runKind: RecordKind = {
  kind: "ROUTINE_RUN",
  tables: ["habitRoutineDays", "habitRoutines"],
  shape: RUN_TIMES,
  important: [],
  outbox: {},
  pristine: async () => true,
  keys: async (ctx) => spoken(ctx, runKind, (await routineDaysTable(ctx.db).toCollection().primaryKeys()) as string[]),
  async key(ctx, target) {
    const at = target.lastIndexOf(":");
    return `${await ctx.serverId("ROUTINE", target.slice(0, at))}:${target.slice(at + 1)}`;
  },
  async target(ctx, key) {
    const [routineId, day] = key.split(":") as [string, string];
    return `${await ctx.localId("ROUTINE", routineId)}:${day}`;
  },
  async read(ctx, { target, base }) {
    const row = await routineDaysTable(ctx.db).get(target);
    if (!row) return agreedOnly(base);
    const server = await known<ServerRun>(ctx, "ROUTINE_RUN", target);
    const value: Fields = {};
    for (const key of RUN_TIMES) {
      const own = ownStamp(row[key], server?.[key]);
      if (own) value[key] = own;
    }
    return say(RUN_TIMES, base, value, [{ type: "ROUTINE_RUN", localId: target }]);
  },
  async write(ctx, { target }, value) {
    const row = await routineDaysTable(ctx.db).get(target);
    if (!row) return false;
    const next = structuredClone(row);
    for (const key of RUN_TIMES) if (typeof value[key] === "string") next[key] = value[key] as string;
    if (!same(next, row)) await routineDaysTable(ctx.db).put({ ...next, rev: row.rev + 1, updatedAt: ctx.now() });
  },
};

export const habitKinds: readonly RecordKind[] = [habitKind, routineKind, runKind];
