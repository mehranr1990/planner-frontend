import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { unavailableRepository } from "../unavailable";
import { createCatalogGap } from "./gap-catalog";
import { createLedgerGap } from "./gap-ledger";
import { createPlanGap } from "./gap-plan";

/*
 * The members of `personalGap` the Finance screen calls (src/features/finance/finance-management.tsx and
 * finance-ledger.tsx): finance accounts, categories, budgets (+ periods), savings goals (+ history), transactions
 * (list, one, history), transfers, expense-from-capture, and the capture list/one they pick from. Every other member
 * of every namespace refuses (LocalUnavailableError), never fabricated; bills, reports and the month stay on the
 * ordinary local repositories. Mount it only around the Finance screen: elsewhere a present `personalGap` means
 * "live API" (command palette search, journal records...).
 */
export function createLocalFinancePersonalGap(db: LocalDb, ctx: LocalRepoContext): PersonalGapServices {
  const ledger = createLedgerGap(db, ctx);
  const served: Record<string, Record<string, unknown>> = {
    finance: { ...createCatalogGap(db, ctx), ...createPlanGap(db, ctx), ...ledger.ledger },
    captures: { ...ledger.captures },
  };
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
