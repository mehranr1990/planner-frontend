import type { DayPriority, DayPriorityRef, EnergyLevel, Scope } from "@/data/domain";
import { RepositoryError, type PlanRepository } from "@/data/repositories";
import { durationBetween, formatClockTime, minutesOfInstant, parseDay } from "@/lib/dates/clock-time";
import { LocalUnavailableError } from "../errors";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { tasksTable } from "../shared/task-rows";
import { blocksTable, PRIORITIES_ENTITY, prioritiesTable, transact } from "./rows";

/** Focus is lane P15's: lane B only forwards these (never invents a summary). */
type FocusPlanPart = Pick<PlanRepository, "focusToday" | "recordFocusSessions" | "focusRecovery">;

const MAX_PRIORITIES = 3;

/*
 * Day priorities: one row per day holding the refs in the order the user ranked them (array order IS the
 * rank, so no rank key is needed). Refs may dangle (a task deleted, then restored by Undo); reads skip those
 * and the rank counts only what resolves, like the mock.
 */
export function createLocalPlanRepository(db: LocalDb, ctx: LocalRepoContext, deps: { focus?: FocusPlanPart }): PlanRepository {
  async function resolve(day: string): Promise<DayPriority[]> {
    const row = await prioritiesTable(db).get(day);
    const out: DayPriority[] = [];
    for (const ref of row?.refs ?? []) {
      const rank = (out.length + 1) as DayPriority["rank"];
      if (ref.kind === "task") {
        const task = await tasksTable(db).get(ref.id);
        if (!task) continue;
        out.push({ rank, kind: "task", id: task.id, title: task.title, scope: task.scope as Scope, time: task.time, durationMinutes: task.durationMinutes, energy: task.energy as EnergyLevel | null });
      } else {
        const block = await blocksTable(db).get(ref.id);
        if (!block) continue;
        const task = block.taskId ? await tasksTable(db).get(block.taskId) : undefined;
        out.push({
          rank,
          kind: "block",
          id: block.id,
          title: block.title,
          scope: block.scope,
          time: formatClockTime(minutesOfInstant(block.start)),
          durationMinutes: durationBetween(block.start, block.end),
          energy: block.energy ?? task?.energy ?? null,
        });
      }
    }
    return out.slice(0, MAX_PRIORITIES);
  }

  const focusUnavailable = () => Promise.reject(new LocalUnavailableError("focus"));

  return {
    priorities: async (day) => db.transaction("r", [prioritiesTable(db), tasksTable(db), blocksTable(db)], () => resolve(day)),

    async setPriorities(day, refs) {
      if (parseDay(day) === null) throw new RepositoryError("invalid", `Not a day: "${day}"`);
      if (refs.length > MAX_PRIORITIES) throw new RepositoryError("invalid", `At most ${MAX_PRIORITIES} priorities per day`);
      if (new Set(refs.map((ref) => `${ref.kind}:${ref.id}`)).size !== refs.length) {
        throw new RepositoryError("invalid", "A priority can only be ranked once");
      }
      // A virtual occurrence of a recurring event is not a stored block; online refuses every block priority.
      if (refs.some((ref) => ref.kind === "block" && ref.id.includes("/"))) throw new RepositoryError("unsupported", "A recurring event occurrence cannot be a priority");
      const clean: DayPriorityRef[] = refs.map((ref) => ({ kind: ref.kind, id: ref.id }));
      await transact(db, [prioritiesTable(db), tasksTable(db), blocksTable(db)], async (emit) => {
        // Targets are checked in the transaction that writes, so a delete from another tab cannot slip in.
        for (const ref of clean) {
          const found = ref.kind === "task" ? await tasksTable(db).get(ref.id) : await blocksTable(db).get(ref.id);
          if (!found) throw new RepositoryError("not-found", `No ${ref.kind} "${ref.id}"`);
        }
        const current = await prioritiesTable(db).get(day);
        const same = JSON.stringify(current?.refs ?? []) === JSON.stringify(clean);
        if (same) return;
        const row = { day, refs: clean, rev: (current?.rev ?? 0) + 1, updatedAt: ctx.clock() };
        await prioritiesTable(db).put(row);
        emit({
          entityType: PRIORITIES_ENTITY,
          entityId: day,
          op: current ? "update" : "create",
          ...(current ? { baseRev: current.rev } : {}),
          payload: { day, refs: clean },
        });
      });
      return resolve(day);
    },

    focusToday: (day) => (deps.focus ? deps.focus.focusToday(day) : focusUnavailable()),
    recordFocusSessions: (day, input) => (deps.focus ? deps.focus.recordFocusSessions(day, input) : focusUnavailable()),
    ...(deps.focus?.focusRecovery ? { focusRecovery: deps.focus.focusRecovery } : {}),
  };
}
