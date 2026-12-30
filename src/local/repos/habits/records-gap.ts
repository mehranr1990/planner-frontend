import { ApiHttpError } from "@/api/errors";
import type { Habit } from "@/data/domain";
import { RepositoryError } from "@/data/repositories";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { LocalStorageError } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { decimalText, entryDays, habitStats, isWaterHabit, recordedEntry, ruleOf, startOf, targetOn, targetText, unitCodeOf, type EntryKind } from "./entries";
import type { LocalHabitsRepository } from "./habits-repo";
import { entryRevisionsTable, habitsTable, toHabit, type EntryRevisionRow, type HabitRow } from "./rows";

/*
 * `personalGap.habits` / `personalGap.statistics.getHabitsByIdStats` for the habit records panel
 * (features/habits/habit-records.tsx), served from the local habit rows. HTTP-shaped (`{ path, query, header,
 * body }` in, API DTO out) so the screen is reused unchanged. Local model notes: one synthesized schedule version
 * (start day + rest weekdays), the entry id is the day, revision history starts when this device first saw the
 * day's entry (see entry-revisions.ts). Errors are ApiHttpError(400|404|409) so RuntimeError renders them.
 * PRIVACY: nothing here logs.
 */

const bad = () => new ApiHttpError(400, undefined, undefined);
const missing = () => new ApiHttpError(404, undefined, undefined);
const stale = () => new ApiHttpError(409, undefined, undefined);
const LOCAL_ID = "local";

const unquote = (tag: string | undefined): number => {
  const match = /^"?(\d+)"?$/.exec(tag ?? "");
  if (!match) throw bad();
  return Number(match[1]);
};

function toApiError(error: unknown): unknown {
  const cause = error instanceof LocalStorageError ? error.cause : error;
  if (cause instanceof RepositoryError) {
    if (cause.code === "not-found") return missing();
    if (cause.code === "conflict") return stale();
    return bad();
  }
  return error;
}

type Page<T> = { items: T[]; nextCursor: string | null };

function page<T>(all: T[], query: { limit?: string; cursor?: string } | undefined): Page<T> {
  const limit = Math.min(Math.max(Number(query?.limit ?? "100") || 100, 1), 100);
  const offset = query?.cursor ? Math.max(Number(query.cursor) || 0, 0) : 0;
  const items = all.slice(offset, offset + limit);
  return { items, nextCursor: offset + limit < all.length ? String(offset + limit) : null };
}

const isWaterDay = (habit: Habit, day: string) => isWaterHabit({ ...habit, target: targetOn(habit, day) });

export function createLocalHabitRecordsGap(db: LocalDb, ctx: LocalRepoContext, habits: Pick<LocalHabitsRepository, "correctEntry">) {
  const zone = () => getPlannerTimeZone();
  const scheduleId = (habit: Habit) => `${habit.id}:schedule`;

  const schedule = (row: HabitRow) => {
    const habit = toHabit(row);
    return {
      id: scheduleId(habit),
      habitId: habit.id,
      revision: row.rev,
      effectiveFrom: startOf(habit),
      timezone: zone(),
      target: targetText(habit),
      status: habit.archived ? ("ARCHIVED" as const) : ("ACTIVE" as const),
      schedule: { version: 1 as const, startDate: startOf(habit), rule: ruleOf(habit) },
      createdAt: new Date(row.updatedAt).toISOString(),
    };
  };

  async function load(id: string): Promise<HabitRow> {
    const row = await habitsTable(db).get(id);
    if (!row) throw missing();
    return row;
  }

  type Entry = {
    id: string;
    revisionId: string;
    habitId: string;
    scheduleId: string;
    revision: number;
    previousRevisionId: string | null;
    kind: EntryKind;
    state: "RECORDED" | "VOID";
    localDate: string;
    value: string | null;
    timezone: string;
    recordedTimezone: string;
    recordedAt: string;
    actorUserId: string;
    current: boolean;
  };

  const entryOf = (habit: Habit, revision: EntryRevisionRow, current: boolean): Entry => ({
    id: revision.localDate,
    revisionId: revision.id,
    habitId: habit.id,
    scheduleId: scheduleId(habit),
    revision: revision.rev,
    previousRevisionId: revision.rev > 1 ? `${habit.id}|${revision.localDate}|${revision.rev - 1}` : null,
    kind: revision.kind,
    state: revision.state,
    localDate: revision.localDate,
    value: revision.value,
    timezone: zone(),
    recordedTimezone: zone(),
    recordedAt: revision.recordedAt,
    actorUserId: LOCAL_ID,
    current,
  });

  /** All revisions of a day, oldest first; a recorded entry with no history yet is its synthesized revision 1. */
  async function revisionsOf(row: HabitRow, day: string): Promise<EntryRevisionRow[]> {
    const rows = (await entryRevisionsTable(db).where("[habitId+localDate]").equals([row.id, day]).toArray()).sort((a, b) => a.rev - b.rev);
    if (rows.length) return rows;
    const entry = recordedEntry(toHabit(row), day);
    if (!entry) return [];
    return [{ id: `${row.id}|${day}|1`, habitId: row.id, localDate: day, rev: 1, kind: entry.kind, state: "RECORDED", value: entry.value, recordedAt: new Date(row.updatedAt).toISOString() }];
  }

  /** Current logical entry per day (VOID ones included, like the API). */
  async function currentEntries(row: HabitRow): Promise<Entry[]> {
    const habit = toHabit(row);
    const stored = await entryRevisionsTable(db).where("habitId").equals(row.id).toArray();
    const days = new Set([...entryDays(habit), ...stored.map((revision) => revision.localDate)]);
    const out: Entry[] = [];
    for (const day of days) {
      const revisions = await revisionsOf(row, day);
      const latest = revisions.at(-1);
      if (latest) out.push(entryOf(habit, latest, true));
    }
    return out.sort((a, b) => (a.localDate < b.localDate ? 1 : a.localDate > b.localDate ? -1 : 0));
  }

  async function dto(row: HabitRow) {
    const habit = toHabit(row);
    const current = schedule(row);
    return {
      id: habit.id,
      spaceId: LOCAL_ID,
      createdByUserId: LOCAL_ID,
      revision: row.rev,
      createdAt: new Date(startOf(habit) + "T00:00:00Z").toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
      title: habit.title,
      icon: (habit.icon ?? "default").toUpperCase(),
      reminder: habit.reminder ? { time: habit.reminder.time, ifNotDone: habit.reminder.ifNotDone } : null,
      category: habit.area ?? null,
      unitLabel: habit.target?.label ?? null,
      timeOfDay: (habit.timeOfDay ?? "anytime").toUpperCase(),
      preferredTime: habit.preferredTime ?? null,
      type: habit.target ? "QUANTITY" : "CHECKBOX",
      unit: unitCodeOf(habit),
      purpose: isWaterHabit(habit) ? "WATER" : "GENERIC",
      currentSchedule: current,
      latestSchedule: current,
    };
  }

  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw toApiError(error);
    }
  };

  return {
    habits: {
      getById: ({ path }: { path: { id: string } }) => guard(async () => dto(await load(path.id))),
      getByIdSchedules: ({ path, query }: { path: { id: string }; query?: { limit?: string; cursor?: string } }) =>
        guard(async () => page([schedule(await load(path.id))], query)),
      getByIdEntries: ({ path, query }: { path: { id: string }; query?: { limit?: string; cursor?: string; from?: string; to?: string } }) =>
        guard(async () => {
          const all = (await currentEntries(await load(path.id))).filter((entry) => (!query?.from || entry.localDate >= query.from) && (!query?.to || entry.localDate < query.to));
          return page(all, query);
        }),
      getByIdEntriesByEntryId: ({ path }: { path: { id: string; entryId: string } }) =>
        guard(async () => {
          const row = await load(path.id);
          const latest = (await revisionsOf(row, path.entryId)).at(-1);
          if (!latest) throw missing();
          return entryOf(toHabit(row), latest, true);
        }),
      getByIdEntriesByEntryIdHistory: ({ path, query }: { path: { id: string; entryId: string }; query?: { limit?: string; cursor?: string } }) =>
        guard(async () => {
          const row = await load(path.id);
          const revisions = await revisionsOf(row, path.entryId);
          if (!revisions.length) throw missing();
          const habit = toHabit(row);
          return page(revisions.map((revision, index) => entryOf(habit, revision, index === revisions.length - 1)).reverse(), query);
        }),
      updateByIdEntriesByEntryId: ({ path, header, body }: { path: { id: string; entryId: string }; header: { "If-Match": string }; body: { habitRevision: number; void?: boolean; value?: string } }) =>
        guard(async () => {
          const entryRevision = unquote(header["If-Match"]);
          await habits.correctEntry(path.id, path.entryId, { habitRevision: body.habitRevision, entryRevision, void: body.void, value: body.value });
          const row = await load(path.id);
          const latest = (await revisionsOf(row, path.entryId)).at(-1);
          if (!latest) throw missing();
          return entryOf(toHabit(row), latest, true);
        }),
      getWaterSummary: ({ query }: { query: { from: string; to: string; habitId?: string } }) =>
        guard(async () => {
          const rows = (query.habitId ? [await load(query.habitId)] : await habitsTable(db).orderBy("rank").toArray()).filter((row) => {
            const habit = toHabit(row);
            return isWaterHabit(habit) || Object.keys(habit.pastTargets ?? {}).some((day) => isWaterDay(habit, day));
          });
          const ml = (habit: Habit, from: string, to: string) => {
            let total = 0;
            for (let day = from; day < to; day = addDaysToDay(day, 1)) {
              const entry = recordedEntry(habit, day);
              // Only what was counted in millilitres, whatever the habit counts now.
              if (entry && (entry.kind === "CHECKBOX" || entry.kind === "QUANTITY") && isWaterDay(habit, day)) total += Number(entry.value ?? 0);
            }
            return total;
          };
          const days: { localDate: string; totalML: string }[] = [];
          for (let day = query.from; day < query.to; day = addDaysToDay(day, 1)) {
            days.push({ localDate: day, totalML: decimalText(rows.reduce((sum, row) => sum + ml(toHabit(row), day, addDaysToDay(day, 1)), 0)) });
          }
          return {
            from: query.from,
            to: query.to,
            unit: "ML" as const,
            totalML: decimalText(rows.reduce((sum, row) => sum + ml(toHabit(row), query.from, query.to), 0)),
            days,
            habits: rows.map((row) => ({ habitId: row.id, title: row.title, totalML: decimalText(ml(toHabit(row), query.from, query.to)), targets: [schedule(row)] })),
          };
        }),
    },
    statistics: {
      getHabitsByIdStats: ({ path, query }: { path: { id: string }; query: { from: string; to: string; asOfDate?: string } }) =>
        guard(async () => {
          if (query.from > query.to) throw bad();
          const row = await load(path.id);
          return habitStats(toHabit(row), scheduleId(toHabit(row)), zone(), query.from, query.to, query.asOfDate ?? ctx.today());
        }),
    },
  };
}
