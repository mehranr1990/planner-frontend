import type { Routine, RoutineOccurrence, RoutineSchedule, RoutinesRepository } from "@/data/personal-services";
import { RepositoryError } from "@/data/repositories";
import { addDaysToDay, diffDays, instantAtTime, minutesOfInstant, parseClockTime, parseDay, weekdayOfDay } from "@/lib/dates/clock-time";
import type { EmitOp, LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { writeDomain } from "./atomic";
import { habitsTable, routineDaysTable, routinesTable, type HabitRow, type RoutineDayRow, type RoutineRow } from "./rows";

/*
 * Local Routines (semantics of src/data/mock/mock-personal-services.ts). Habits are linked by id; titles and the
 * archived flag are read from the habits table so a rename shows up. `remove` archives (the contract says the
 * server keeps archived routines). Only executed days are stored; pending days come from the schedule.
 */

const MAX_DAYS = 366;
const MAX_TITLE = 300;

/** Same due rule as the server: WEEKLY repeats on the start day's weekday. (The mock keeps this private; see report.) */
function routineDue(schedule: RoutineSchedule, day: string): boolean {
  if (day < schedule.startDate || (schedule.endDate !== null && day > schedule.endDate)) return false;
  if (schedule.kind === "DAILY") return true;
  const weekday = weekdayOfDay(day);
  return schedule.kind === "WEEKDAYS" ? schedule.weekdays.includes(weekday) : weekday === weekdayOfDay(schedule.startDate);
}

/** The wall time exists only if it survives the round trip (a spring-forward gap does not). */
function scheduledAtOf(day: string, time: string): string | null {
  const instant = instantAtTime(day, time);
  return minutesOfInstant(instant) === parseClockTime(time) ? instant : null;
}

function invalid(message: string): never {
  throw new RepositoryError("invalid", message);
}

export function createLocalRoutinesRepository(db: LocalDb, ctx: LocalRepoContext): RoutinesRepository {
  const toRoutine = (row: RoutineRow, habits: Map<string, HabitRow>): Routine => ({
    id: row.id,
    revision: row.rev,
    title: row.title,
    habits: row.habitIds.flatMap((id) => {
      const habit = habits.get(id);
      return habit ? [{ id, title: habit.title, archived: habit.archived === true }] : [];
    }),
  });

  async function habitMap(): Promise<Map<string, HabitRow>> {
    return new Map((await habitsTable(db).toArray()).map((row) => [row.id, row]));
  }

  /** Progress from the linked habits' real records for that day. */
  function progress(row: RoutineRow, habits: Map<string, HabitRow>, day: string) {
    const linked = row.habitIds.filter((id) => habits.has(id));
    const completed = linked.filter((id) => habits.get(id)!.doneDays.includes(day)).length;
    return { linkedHabits: linked.length, completedHabits: completed, percent: linked.length ? Math.round((completed / linked.length) * 100) : null };
  }

  const occurrenceOf = (row: RoutineRow, habits: Map<string, HabitRow>, run: RoutineDayRow): RoutineOccurrence => ({
    routineId: row.id,
    date: run.date,
    scheduledAt: run.scheduledAt,
    state: run.state,
    revision: run.revision,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    ...progress(row, habits, run.date),
  });

  /** Validates linked habits against the habits table inside the writing transaction. */
  async function checkHabits(habitIds: readonly string[]): Promise<void> {
    if (new Set(habitIds).size !== habitIds.length) invalid("A habit can be linked once");
    for (const id of habitIds) {
      const habit = await habitsTable(db).get(id);
      if (!habit || habit.archived) throw new RepositoryError("not-found", "No habit");
    }
  }

  function checkTitle(title: string): string {
    const trimmed = title.trim();
    if (!trimmed) invalid("A routine needs a title");
    if (trimmed.length > MAX_TITLE) invalid("The title is too long");
    return trimmed;
  }

  async function activeRow(id: string): Promise<RoutineRow> {
    const row = await routinesTable(db).get(id);
    if (!row || row.archived) throw new RepositoryError("not-found", "No routine");
    return row;
  }

  async function put(row: RoutineRow, before: RoutineRow | undefined, emit: EmitOp): Promise<void> {
    await routinesTable(db).put(row);
    const { rev: _rev, updatedAt: _updatedAt, ...payload } = row;
    emit(
      before
        ? { entityType: "routine", entityId: row.id, op: "update", baseRev: before.rev, payload }
        : { entityType: "routine", entityId: row.id, op: "create", payload },
    );
  }

  return {
    async list() {
      const habits = await habitMap();
      const rows = (await routinesTable(db).toArray()).filter((row) => !row.archived).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
      return rows.map((row) => toRoutine(row, habits));
    },
    async create(input) {
      const title = checkTitle(input.title);
      return writeDomain(db, [routinesTable(db), habitsTable(db)], async (_tx, emit) => {
        await checkHabits(input.habitIds);
        const now = ctx.clock();
        const row: RoutineRow = { id: ctx.newId(), rev: 1, updatedAt: now, createdAt: now, title, habitIds: [...input.habitIds], archived: false, schedule: null };
        await put(row, undefined, emit);
        return toRoutine(row, await habitMap());
      });
    },
    async update(current, patch) {
      const title = patch.title === undefined ? undefined : checkTitle(patch.title);
      return writeDomain(db, [routinesTable(db), habitsTable(db)], async (_tx, emit) => {
        const before = await activeRow(current.id);
        if (patch.habitIds !== undefined) await checkHabits(patch.habitIds);
        const row: RoutineRow = {
          ...before,
          rev: before.rev + 1,
          updatedAt: ctx.clock(),
          title: title ?? before.title,
          habitIds: patch.habitIds ? [...patch.habitIds] : before.habitIds,
        };
        await put(row, before, emit);
        return toRoutine(row, await habitMap());
      });
    },
    async remove(current) {
      await writeDomain(db, [routinesTable(db)], async (_tx, emit) => {
        const before = await activeRow(current.id);
        await put({ ...before, rev: before.rev + 1, updatedAt: ctx.clock(), archived: true }, before, emit);
      });
    },
    async schedule(routineId) {
      const row = await activeRow(routineId);
      return row.schedule ? structuredClone(row.schedule) : null;
    },
    async setSchedule(current, schedule) {
      if (schedule) {
        if (parseDay(schedule.startDate) === null || (schedule.endDate !== null && parseDay(schedule.endDate) === null)) invalid("Bad day");
        if (parseClockTime(schedule.startTime) === null) invalid("Bad start time");
        if (schedule.endDate !== null && schedule.endDate < schedule.startDate) invalid("The end day must not be before the start day");
        if (schedule.kind === "WEEKDAYS" && schedule.weekdays.length === 0) invalid("Pick at least one weekday");
      }
      return writeDomain(db, [routinesTable(db), habitsTable(db)], async (_tx, emit) => {
        const before = await activeRow(current.id);
        if (before.rev !== current.revision) throw new RepositoryError("conflict", "Changed elsewhere");
        const row: RoutineRow = { ...before, rev: before.rev + 1, updatedAt: ctx.clock(), schedule: schedule ? structuredClone(schedule) : null };
        await put(row, before, emit);
        return toRoutine(row, await habitMap());
      });
    },
    async occurrences(routineId, from, to) {
      if (parseDay(from) === null || parseDay(to) === null) invalid("Bad day");
      if (diffDays(from, to) > MAX_DAYS) invalid("At most 366 days at a time");
      const row = await activeRow(routineId);
      const habits = await habitMap();
      const runs = new Map((await routineDaysTable(db).where("routineId").equals(routineId).toArray()).map((run) => [run.date, run]));
      const out: RoutineOccurrence[] = [];
      for (let day = from; day < to; day = addDaysToDay(day, 1)) {
        const run = runs.get(day);
        if (run) out.push(occurrenceOf(row, habits, run));
        else if (row.schedule && routineDue(row.schedule, day)) {
          const scheduledAt = scheduledAtOf(day, row.schedule.startTime);
          out.push({
            routineId,
            date: day,
            scheduledAt,
            state: scheduledAt === null ? "DST_GAP" : "PENDING",
            revision: row.rev,
            startedAt: null,
            completedAt: null,
            ...progress(row, habits, day),
          });
        }
      }
      return out;
    },
    async execute(occurrence, action) {
      return writeDomain(db, [routinesTable(db), routineDaysTable(db), habitsTable(db)], async (_tx, emit) => {
        const row = await activeRow(occurrence.routineId);
        const id = `${occurrence.routineId}:${occurrence.date}`;
        const before = await routineDaysTable(db).get(id);
        const revision = before?.revision ?? row.rev;
        if (revision !== occurrence.revision || (before && before.state !== "RUNNING") || (action === "START" && before)) {
          throw new RepositoryError("conflict", "Changed elsewhere");
        }
        // The stored schedule decides the instant, not the caller's copy; a day that is not due cannot be executed.
        const scheduledAt = before
          ? before.scheduledAt
          : row.schedule && routineDue(row.schedule, occurrence.date)
            ? scheduledAtOf(occurrence.date, row.schedule.startTime)
            : null;
        if (scheduledAt === null || Date.parse(scheduledAt) > Date.parse(ctx.now())) invalid("This day hasn’t started yet");
        const now = ctx.now();
        const next: RoutineDayRow = {
          id,
          routineId: row.id,
          date: occurrence.date,
          rev: (before?.rev ?? 0) + 1,
          updatedAt: ctx.clock(),
          state: action === "START" ? "RUNNING" : action === "COMPLETE" ? "COMPLETED" : "SKIPPED",
          revision: revision + 1,
          scheduledAt,
          startedAt: action === "START" ? now : (before?.startedAt ?? null),
          completedAt: action === "COMPLETE" ? now : null,
        };
        await routineDaysTable(db).put(next);
        const { rev: _rev, updatedAt: _updatedAt, ...payload } = next;
        emit(
          before
            ? { entityType: "routineDay", entityId: id, op: "update", baseRev: before.rev, payload }
            : { entityType: "routineDay", entityId: id, op: "create", payload },
        );
        return occurrenceOf(row, await habitMap(), next);
      });
    },
  };
}
