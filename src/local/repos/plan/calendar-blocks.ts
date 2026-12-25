import type { Scope, TimeBlock, TimeBlockKind } from "@/data/domain";
import { RepositoryError } from "@/data/repositories";
import { addDaysToDay, formatClockTime, instantAt, parseDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { tasksTable } from "../shared/task-rows";
import { insertBlock, removeBlock } from "./block-store";
import { blockTombstones, blocksTable, resolveSpan, toBlock, transact } from "./rows";

/*
 * Programmatic seam for non-task blocks (events, routines, breaks, all-day items). `BlocksRepository` has no
 * create method and the Calendar's event dialog needs `personalGap` (live API), so this is what a future local
 * event editor or another lane (routines -> "routine" blocks) calls. It is not a Repositories slot.
 * Recurring events: `recurrenceKey` is stored verbatim; there is NO local occurrence expansion (no existing client
 * recurrence engine to reuse), so a recurring series shows only its stored first occurrence.
 */
export type NewCalendarBlock = {
  title: string;
  scope?: Scope;
  kind?: Exclude<TimeBlockKind, "task">;
  /** "EVENT" (default) or "TIME_BLOCK": the API calendar record kind. */
  calendarKind?: "EVENT" | "TIME_BLOCK";
  energy?: TimeBlock["energy"];
} & (
  | { allDay: true; day: string; /** Last day, inclusive (default: `day`). */ endDay?: string }
  | { allDay?: false; day: string; start: string; durationMinutes: number }
);

export interface LocalCalendarBlocks {
  create(input: NewCalendarBlock): Promise<TimeBlock>;
  /** Removes an event/routine/break (a task block goes back with `blocks.unschedule`). */
  remove(blockId: string): Promise<void>;
}

export function createLocalCalendarBlocks(db: LocalDb, ctx: LocalRepoContext): LocalCalendarBlocks {
  const tables = () => [blocksTable(db), blockTombstones(db), tasksTable(db)];
  return {
    async create(input) {
      if (input.title.trim() === "") throw new RepositoryError("invalid", "An event needs a title");
      if (parseDay(input.day) === null) throw new RepositoryError("invalid", `Not a day: "${input.day}"`);
      const id = ctx.newId();
      const base: TimeBlock = {
        id,
        // Only an event is editable through the event dialog; a routine or break must not offer an "Edit event" button.
        ...(input.kind === undefined || input.kind === "event" ? { calendarResourceId: id } : {}),
        title: input.title.trim(),
        start: "",
        end: "",
        scope: input.scope ?? "personal",
        kind: input.kind ?? "event",
        calendarKind: input.calendarKind ?? "EVENT",
      };
      if (input.energy) base.energy = input.energy;
      let block: TimeBlock;
      if (input.allDay) {
        const endDay = input.endDay ?? input.day;
        if (parseDay(endDay) === null || endDay < input.day) throw new RepositoryError("invalid", "The end day must not be before the start day");
        // End is the exclusive next midnight, so the item overlaps exactly its days.
        const endExclusive = addDaysToDay(endDay, 1);
        block = {
          ...base,
          allDay: true,
          start: instantAt(input.day, 0),
          end: instantAt(endExclusive, 0),
          calendarSchedule: { kind: "ALL_DAY", timezone: getPlannerTimeZone(), startDate: input.day, endDate: endExclusive },
        };
      } else {
        const span = resolveSpan(input.day, input.start, input.durationMinutes, input.durationMinutes);
        const endMinutes = span.startMinutes + span.durationMinutes;
        block = {
          ...base,
          start: instantAt(input.day, span.startMinutes),
          end: instantAt(input.day, endMinutes),
          calendarSchedule: {
            kind: "TIMED",
            timezone: getPlannerTimeZone(),
            localStart: `${input.day}T${formatClockTime(span.startMinutes)}`,
            // A block ending exactly at midnight ends at 00:00 of the next day (same as `placed`).
            localEnd: `${addDaysToDay(input.day, Math.floor(endMinutes / 1440))}T${formatClockTime(endMinutes % 1440)}`,
          },
        };
      }
      return transact(db, tables(), async (emit) => toBlock(await insertBlock(db, block, ctx.clock(), emit)));
    },

    async remove(blockId) {
      await transact(db, tables(), async (emit) => {
        const row = await blocksTable(db).get(blockId);
        if (!row) throw new RepositoryError("not-found", `No block "${blockId}"`);
        if (row.kind === "task") throw new RepositoryError("forbidden", "A task block goes back with unschedule");
        await removeBlock(db, row, ctx.clock(), emit);
      });
    },
  };
}
