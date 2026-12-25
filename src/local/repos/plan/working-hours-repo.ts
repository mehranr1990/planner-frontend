import type { WorkingHours, WorkingHoursRepository, WorkingHoursState } from "@/data/personal-services";
import { RepositoryError } from "@/data/repositories";
import { parseDay, weekdayOfDay } from "@/lib/dates/clock-time";
import { IRAN_WEEK } from "@/lib/dates/week";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { EmitOp, LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { scheduleCapacity } from "./capacity";
import { transact, WORKING_HOURS_ENTITY, workingHoursTable } from "./rows";

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/*
 * Same rules as the API adapter's `check` (src/data/api/api-working-hours-repository.ts, module-private there:
 * REQUEST to export it so this copy can go). The mock stores anything; local hours must be sane because
 * capacity maths and the shutdown/day-plan screens read them.
 */
function check(hours: WorkingHours): void {
  const invalid = (message: string): never => {
    throw new RepositoryError("invalid", message);
  };
  const intervals = (list: { start: string; end: string }[]) => {
    if (list.length > 16) invalid("At most 16 intervals a day");
    const sorted = [...list].sort((a, b) => a.start.localeCompare(b.start));
    sorted.forEach((item, index) => {
      if (!TIME.test(item.start) || !TIME.test(item.end) || item.end <= item.start) invalid("An interval is HH:mm–HH:mm, end after start");
      if (index > 0 && item.start < sorted[index - 1]!.end) invalid("Intervals must not overlap");
    });
  };
  if (hours.intervalsByWeekday.length !== 7) invalid("Seven weekdays are required");
  hours.intervalsByWeekday.forEach(intervals);
  if (hours.exceptions.length > 366 || new Set(hours.exceptions.map((item) => item.date)).size !== hours.exceptions.length) invalid("Exceptions must be distinct days");
  hours.exceptions.forEach((item) => {
    if (!DAY.test(item.date)) invalid("An exception needs a day");
    intervals(item.intervals);
  });
}

/**
 * Availability is one singleton row. `revision` is what the UI sees (virtual 1 before the first save).
 * `timezone` is the planner zone (account/profile zone); `firstDayOfWeek` is the Iranian default (Saturday):
 * the week start preference lives in browser planner settings, which a repository cannot read.
 */
const state = (row: { workingHours: WorkingHours | null; rev: number } | undefined): WorkingHoursState => ({
  workingHours: structuredClone(row?.workingHours ?? null),
  revision: row?.rev ?? 1,
  timezone: getPlannerTimeZone(),
  firstDayOfWeek: IRAN_WEEK.weekStartsOn,
});

/**
 * Stores `apply(current)` (validated) and its outbox op, inside the caller's transaction. `expectedRevision` (the
 * revision the UI saw, virtual 1 before the first save) makes a stale save a `RepositoryError("conflict")`.
 */
async function writeHours(db: LocalDb, ctx: LocalRepoContext, emit: EmitOp, apply: (current: WorkingHours | null) => WorkingHours | null, expectedRevision?: number): Promise<WorkingHoursState> {
  const current = await workingHoursTable(db).get("workingHours");
  if (expectedRevision !== undefined && expectedRevision !== (current?.rev ?? 1)) throw new RepositoryError("conflict", "The working hours changed; reload them");
  // `apply` is synchronous: it reads the latest saved hours in the same transaction that stores its result.
  const next = apply(structuredClone(current?.workingHours ?? null));
  if (next) check(next);
  const row = { key: "workingHours" as const, workingHours: structuredClone(next), rev: (current?.rev ?? 1) + 1, updatedAt: ctx.clock() };
  await workingHoursTable(db).put(row);
  emit({
    entityType: WORKING_HOURS_ENTITY,
    entityId: "workingHours",
    op: current ? "update" : "create",
    ...(current ? { baseRev: current.rev } : {}),
    payload: { workingHours: row.workingHours, revision: row.rev },
  });
  return state(row);
}

/** Revision-checked replace (the Planning screen's `If-Match` save). The check and the write share one transaction. */
export function saveWorkingHoursAtRevision(db: LocalDb, ctx: LocalRepoContext, expectedRevision: number, hours: WorkingHours | null): Promise<WorkingHoursState> {
  return transact(db, [workingHoursTable(db)], (emit) => writeHours(db, ctx, emit, () => hours, expectedRevision));
}

export function createLocalWorkingHoursRepository(db: LocalDb, ctx: LocalRepoContext): WorkingHoursRepository {
  return {
    get: async () => state(await workingHoursTable(db).get("workingHours")),

    update: (apply) => transact(db, [workingHoursTable(db)], (emit) => writeHours(db, ctx, emit, apply)),

    // Same arithmetic as /planning/capacity/schedule (capacity.ts): the figures My Day and the week view read.
    capacity: async (query) => {
      const start = "date" in query ? query.date : query.weekStartDate;
      if (!DAY.test(start) || parseDay(start) === null) throw new RepositoryError("invalid", "A capacity day is YYYY-MM-DD");
      const current = state(await workingHoursTable(db).get("workingHours"));
      if ("weekStartDate" in query && weekdayOfDay(start) !== current.firstDayOfWeek) throw new RepositoryError("invalid", "Not the account's week start");
      const { state: overall, days, availableMinutes, reservedMinutes, remainingMinutes, overbookedMinutes } = await scheduleCapacity(db, current, start, "weekStartDate" in query ? 7 : 1);
      return { state: overall, days, availableMinutes, reservedMinutes, remainingMinutes, overbookedMinutes };
    },
  };
}
