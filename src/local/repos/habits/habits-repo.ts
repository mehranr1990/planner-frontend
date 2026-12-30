import type { Habit, HabitReminder, HabitTarget } from "@/data/domain";
import { RepositoryError, type HabitDayMark, type HabitInput, type HabitPatch, type HabitsRepository } from "@/data/repositories";
import { parseClockTime, parseDay } from "@/lib/dates/clock-time";
import type { LocalDb, OutboxOp } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { writeDomain } from "./atomic";
import { dropCleared, keepPast, measureKey, recordedEntry, targetOn } from "./entries";
import { appendEntryRevisions } from "./entry-revisions";
import { entryRevisionsTable, habitsTable, toHabit, type HabitRow } from "./rows";

/*
 * Local Habits. Rules are the mock repository's (src/data/mock/mock-habits.ts): a day is in at most one of
 * done / skipped / rested, logging the full target marks it done, a bad patch changes nothing. Every write is one
 * transaction: read the row, validate, put it (rev + 1) and queue one outbox op, so entries, marks, amounts and
 * archive/restore commit or roll back with their op.
 */

function checkDay(day: string): void {
  if (parseDay(day) === null) throw new RepositoryError("invalid", `Bad day "${day}"`);
}

function checkTime(time: string | null | undefined): void {
  if (time && parseClockTime(time) === null) throw new RepositoryError("invalid", `Bad time "${time}"`);
}

function checkWeekdays(days: readonly number[] | undefined): void {
  if (!days) return;
  if (days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) throw new RepositoryError("invalid", "Weekdays are 0–6");
  // A habit rests some days, never every day.
  if (new Set(days).size >= 7) throw new RepositoryError("invalid", "A habit needs at least one day");
}

function checkTarget(target: HabitTarget | null | undefined): void {
  if (target && !(target.amount > 0)) throw new RepositoryError("invalid", "A target needs a positive amount");
}

function checkReminder(reminder: HabitReminder | null | undefined): void {
  if (reminder) checkTime(reminder.time);
}

const without = (list: readonly string[] | undefined, day: string): string[] => (list ?? []).filter((item) => item !== day);

/** Mutates the working copy `habit`; throws before anything is written. Returns whether the reminder changed. */
function applyPatch(habit: Habit, patch: HabitPatch): boolean {
  if (patch.title !== undefined && !patch.title.trim()) throw new RepositoryError("invalid", "A habit needs a name");
  checkWeekdays(patch.restWeekdays);
  checkTarget(patch.target);
  checkTime(patch.preferredTime);
  checkReminder(patch.reminder);
  if (patch.title !== undefined) habit.title = patch.title.trim();
  if (patch.icon !== undefined) habit.icon = patch.icon;
  if (patch.area !== undefined) habit.area = patch.area?.trim() || undefined;
  if (patch.restWeekdays !== undefined) habit.restWeekdays = [...new Set(patch.restWeekdays)].sort();
  if (patch.target !== undefined) habit.target = patch.target ? { amount: patch.target.amount, unit: patch.target.unit.trim(), label: patch.target.label?.trim() || null } : null;
  if (patch.timeOfDay !== undefined) habit.timeOfDay = patch.timeOfDay;
  if (patch.preferredTime !== undefined) habit.preferredTime = patch.preferredTime;
  if (patch.reminder !== undefined) habit.reminder = patch.reminder;
  return patch.reminder !== undefined;
}

function clearDay(habit: Habit, day: string): void {
  habit.doneDays = without(habit.doneDays, day);
  if (habit.skippedDays) habit.skippedDays = without(habit.skippedDays, day);
  if (habit.restDays) habit.restDays = without(habit.restDays, day);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A correction of one day's entry (Backend `HabitEntryPatch`): the revisions are the optimistic-concurrency tokens. */
export interface EntryCorrection {
  habitRevision: number;
  entryRevision: number;
  void?: boolean;
  value?: string;
}

/** The repository plus the one additive method the habit records screen needs (`personalGap.habits` entry correction). */
export type LocalHabitsRepository = HabitsRepository & {
  /** Corrects or voids the day's entry; "conflict" for a stale revision, "not-found" for no entry, "invalid" for a bad value. */
  correctEntry(id: string, day: string, input: EntryCorrection): Promise<Habit>;
};

export function createLocalHabitsRepository(db: LocalDb, ctx: LocalRepoContext): LocalHabitsRepository {
  /** Read-modify-write of one habit in one transaction; an unchanged result writes nothing (no rev bump, no op). */
  async function change(id: string, edit: (habit: Habit) => boolean | void, guard?: (before: HabitRow) => Promise<void>): Promise<Habit> {
    return writeDomain(db, [habitsTable(db), entryRevisionsTable(db)], async (_tx, emit) => {
      const before = await habitsTable(db).get(id);
      if (!before) throw new RepositoryError("not-found", `No habit "${id}"`);
      if (guard) await guard(before);
      const draft = toHabit(before);
      const reminderChanged = edit(draft) === true;
      // A change of type or unit never re-measures what was already logged.
      if (measureKey(draft.target) !== measureKey(before.target)) keepPast(toHabit(before), draft);
      dropCleared(draft);
      if (same(draft, toHabit(before))) return draft;
      const row: HabitRow = {
        ...draft,
        rev: before.rev + 1,
        updatedAt: ctx.clock(),
        rank: before.rank,
        reminderArmedAt: reminderChanged ? ctx.clock() : before.reminderArmedAt,
      };
      await habitsTable(db).put(row);
      await appendEntryRevisions(db, toHabit(before), draft, new Date(before.updatedAt).toISOString(), ctx.now());
      emit({ entityType: "habit", entityId: id, op: "update", baseRev: before.rev, payload: toHabit(row) } satisfies OutboxOp);
      return toHabit(row);
    });
  }

  return {
    async correctEntry(id, day, input) {
      checkDay(day);
      return change(
        id,
        (habit) => {
          const entry = recordedEntry(habit, day);
          if (!entry) throw new RepositoryError("invalid", "The entry is void");
          if ((entry.kind === "SKIP" || entry.kind === "REST") && input.value !== undefined) throw new RepositoryError("invalid", "A skip or rest has no value");
          if (input.void === true || (input.void === undefined && input.value === undefined)) {
            clearDay(habit, day);
            if (habit.amounts) delete habit.amounts[day];
            return;
          }
          if (input.value === undefined) return;
          if (!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/.test(input.value)) throw new RepositoryError("invalid", "Bad value");
          const amount = Number(input.value);
          const target = targetOn(habit, day);
          if (!target) {
            // Checkbox: 1 keeps it done, 0 is "not done" (the local model has no zero-valued entry).
            if (amount !== 0 && amount !== 1) throw new RepositoryError("invalid", "A checkbox value is 0 or 1");
            if (amount === 0) clearDay(habit, day);
            return;
          }
          clearDay(habit, day);
          habit.amounts = { ...habit.amounts, [day]: amount };
          if (amount >= target.amount) habit.doneDays.push(day);
        },
        async (before) => {
          if (before.rev !== input.habitRevision) throw new RepositoryError("conflict", "The habit changed");
          const rows = await entryRevisionsTable(db).where("[habitId+localDate]").equals([id, day]).toArray();
          const latest = rows.reduce((max, row) => Math.max(max, row.rev), 0);
          const current = latest || (recordedEntry(toHabit(before), day) ? 1 : 0);
          if (current === 0) throw new RepositoryError("not-found", "No entry on that day");
          if (current !== input.entryRevision) throw new RepositoryError("conflict", "The entry changed");
        },
      );
    },
    async list() {
      const rows = await habitsTable(db).orderBy("rank").toArray();
      return rows.filter((row) => !row.archived).map(toHabit);
    },
    async setDone(id, day, done) {
      checkDay(day);
      return change(id, (habit) => {
        clearDay(habit, day);
        if (done) habit.doneDays.push(day);
        else if (habit.amounts) delete habit.amounts[day];
      });
    },
    async create(input: HabitInput) {
      if (!input.title.trim()) throw new RepositoryError("invalid", "A habit needs a name");
      const habit: Habit = { id: ctx.newId(), title: "", pinned: false, doneDays: [], restWeekdays: [], startDay: ctx.today() };
      applyPatch(habit, input);
      return writeDomain(db, [habitsTable(db)], async (_tx, emit) => {
        // The next rank is read in the writing transaction, so two tabs creating at once cannot share one.
        const last = await habitsTable(db).orderBy("rank").last();
        const row: HabitRow = { ...habit, rev: 1, updatedAt: ctx.clock(), rank: (last?.rank ?? -1) + 1, reminderArmedAt: ctx.clock() };
        await habitsTable(db).add(row);
        emit({ entityType: "habit", entityId: row.id, op: "create", payload: toHabit(row) } satisfies OutboxOp);
        return toHabit(row);
      });
    },
    async update(id, patch) {
      // Validated on the working copy inside `change`: a bad patch throws before the put.
      return change(id, (habit) => applyPatch(habit, patch));
    },
    async setArchived(id, archived) {
      return change(id, (habit) => {
        habit.archived = archived;
      });
    },
    async setDayMark(id, day: string, mark: HabitDayMark) {
      checkDay(day);
      return change(id, (habit) => {
        clearDay(habit, day);
        if (habit.amounts) delete habit.amounts[day];
        if (mark === "skip") habit.skippedDays = [...(habit.skippedDays ?? []), day];
        if (mark === "rest") habit.restDays = [...(habit.restDays ?? []), day];
      });
    },
    async logAmount(id, day, amount) {
      checkDay(day);
      if (!(amount >= 0)) throw new RepositoryError("invalid", "An amount cannot be negative");
      return change(id, (habit) => {
        const target = targetOn(habit, day);
        if (!target) throw new RepositoryError("invalid", "This habit has no target");
        clearDay(habit, day);
        habit.amounts = { ...habit.amounts, [day]: amount };
        if (amount >= target.amount) habit.doneDays.push(day);
      });
    },
  };
}
