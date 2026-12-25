import { getPlannerNow, getPlannerToday } from "@/data/clock";

/*
 * The one place a repository gets "today", "now" and ids from. Lanes never call Date.now() or
 * crypto.randomUUID() directly, so tests and the planner clock stay in control.
 */
export interface LocalRepoContext {
  /** Planner today, "YYYY-MM-DD" (account/profile timezone; Jalali is presentation only). */
  today: () => string;
  /** Planner now, ISO instant with offset. */
  now: () => string;
  /** Epoch ms for updatedAt / deletedAt. */
  clock: () => number;
  newId: () => string;
}

export type LocalRepoContextOptions = Partial<LocalRepoContext>;

export function makeRepoContext(options: LocalRepoContextOptions = {}): LocalRepoContext {
  return {
    today: options.today ?? getPlannerToday,
    now: options.now ?? getPlannerNow,
    clock: options.clock ?? (() => Date.now()),
    newId: options.newId ?? (() => crypto.randomUUID()),
  };
}
