import type { Repositories } from "@/data/repositories";
import { unavailableRepository } from "../unavailable";

/** Refusing stand-ins for the given slots: the initial body of a lane factory, replaced slot by slot. */
export function refuseSlots<K extends keyof Repositories>(slots: readonly K[]): Pick<Repositories, K> {
  const out: Partial<Record<K, unknown>> = {};
  for (const slot of slots) out[slot] = unavailableRepository<object>(String(slot));
  // The single cast: the generic stubs stand in for every listed slot.
  return out as Pick<Repositories, K>;
}
