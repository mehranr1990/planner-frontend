import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import { createLocalPersonalSearch } from "../../repos/insights";
import { unavailableRepository } from "../../repos/unavailable";
import type { LocalRepoContext } from "../../repos/shared/context";

/*
 * The command palette searches content through `useRepositories().personalGap.search.personal`. This builds a
 * PersonalGapServices whose `search` is the local search; every other resource refuses (never fabricated).
 * Mount it ONLY around the palette: other screens treat a present `personalGap` as "live API" (Detailed
 * statistics, retention settings, journal records), so it must not be given to the whole tree.
 */
export function createLocalSearchGap(db: LocalDb, ctx: LocalRepoContext, repos: Pick<Repositories, "tasks" | "goals" | "journal">): PersonalGapServices {
  const real: Record<string, unknown> = { search: createLocalPersonalSearch(db, ctx, repos) };
  return new Proxy(real, {
    get(target, prop) {
      if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
      return prop in target ? target[prop] : (target[prop] = unavailableRepository<object>(prop));
    },
  }) as unknown as PersonalGapServices;
}
