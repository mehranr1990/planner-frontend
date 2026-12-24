import { LocalUnavailableError } from "./errors";

/*
 * A repository that refuses everything: every method returns a rejected
 * promise with LocalUnavailableError. Never fabricated data, never a mock
 * fallback. A Proxy keeps this generic over the (large) repository interfaces;
 * the cast to T is confined here. A method that TypeScript declares synchronous
 * would receive a rejected promise instead of throwing: no such method exists
 * in the repository interfaces served locally (callers use Promises).
 */
export function unavailableRepository<T extends object>(feature: string): T {
  const cache = new Map<string, () => Promise<never>>();
  return new Proxy({} as T, {
    get(_target, prop) {
      // Not thenable, not iterable, not a Symbol-keyed protocol: plain refusing methods only.
      if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
      let method = cache.get(prop);
      if (!method) {
        method = () => Promise.reject(new LocalUnavailableError(feature));
        cache.set(prop, method);
      }
      return method;
    },
    has: () => true,
  });
}
