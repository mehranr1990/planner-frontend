import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import { unavailableRepository } from "../../repos/unavailable";

/*
 * A PersonalGapServices that serves only the given namespaces and members (each a real local implementation);
 * every other namespace or member refuses with LocalUnavailableError, never fabricated. Mount it only around the
 * screen that needs it: elsewhere a present `personalGap` means "live API".
 */
export function scopedGap(served: Record<string, Record<string, unknown>>): PersonalGapServices {
  const cache = new Map<string, object>();
  const namespace = (name: string): object => {
    const real = served[name] ?? {};
    const refusing = unavailableRepository<Record<string, unknown>>(name);
    return new Proxy(real, {
      get: (target, prop) => (typeof prop === "string" && prop in target ? target[prop] : (refusing as Record<string | symbol, unknown>)[prop]),
    });
  };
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
