import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import type { LocalDb } from "../../db";
import { createLocalHabitRecordsGap } from "../../repos/habits/records-gap";
import type { LocalHabitsRepository } from "../../repos/habits/habits-repo";
import { unavailableRepository } from "../../repos/unavailable";
import type { LocalRepoContext } from "../../repos/shared/context";

/*
 * The Habits screen only reads `personalGap.habits` and `personalGap.statistics.getHabitsByIdStats` (habit records
 * panel). Every other resource refuses (never fabricated); nothing else under HabitsScreen calls it. Mount only
 * around HabitsScreen (habits-route.tsx).
 */
export function createLocalHabitsPersonalGap(db: LocalDb, ctx: LocalRepoContext, habits: LocalHabitsRepository): PersonalGapServices {
  const real: Record<string, unknown> = { ...createLocalHabitRecordsGap(db, ctx, habits) };
  return new Proxy(real, {
    get(target, prop) {
      if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
      return prop in target ? target[prop] : (target[prop] = unavailableRepository<object>(prop));
    },
  }) as unknown as PersonalGapServices;
}
