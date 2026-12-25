import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import type { LocalDb } from "../../db";
import { createLocalCalendarGap } from "../../repos/plan/calendar-gap";
import { createLocalPlanningGap } from "../../repos/plan/planning-gap";
import type { LocalRepoContext } from "../../repos/shared/context";
import { unavailableRepository } from "../../repos/unavailable";

/*
 * The Calendar, Planning and Shutdown screens read `useRepositories().personalGap`: calendar events / time blocks,
 * working hours and the shared-calendar aggregate (repos/plan/calendar-gap.ts), day and week plans, capacity
 * schedule, rollover and task records (repos/plan/planning-gap.ts). Every other member refuses
 * (LocalUnavailableError), never fabricated (reviews, shared-task links, work.getTasks, day-item move...).
 * Mount it only around those screens: elsewhere a present `personalGap` means "live API" (command palette...).
 */
export function createLocalCalendarPersonalGap(db: LocalDb, ctx: LocalRepoContext): PersonalGapServices {
  const calendarGap: Record<string, Record<string, unknown>> = createLocalCalendarGap(db, ctx);
  const planningGap: Record<string, Record<string, unknown>> = createLocalPlanningGap(db, ctx);
  // `planning` is served by both (working hours | day/week plans, capacity): merge per namespace, never by spreading the top level.
  const served: Record<string, Record<string, unknown>> = { ...calendarGap, ...planningGap, planning: { ...calendarGap.planning, ...planningGap.planning } };
  // Namespaces are partial too (calendar.getViews, planning.getWeeksByDate, ...): refuse member by member.
  const namespace = (name: string): object => {
    const real = served[name] ?? {};
    const refusing = unavailableRepository<Record<string, unknown>>(name);
    return new Proxy(real, {
      get: (target, prop) => (typeof prop === "string" && prop in target ? target[prop] : (refusing as Record<string | symbol, unknown>)[prop]),
    });
  };
  const cache = new Map<string, object>();
  // The single cast: a Proxy stands in for the rest of the (large, API-shaped) service object.
  return new Proxy({}, {
    get(_target, prop) {
      if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
      let found = cache.get(prop);
      if (!found) {
        found = namespace(prop);
        cache.set(prop, found);
      }
      return found;
    },
  }) as unknown as PersonalGapServices;
}
