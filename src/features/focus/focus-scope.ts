/*
 * Account scoping for Focus' browser storage (P12 OD-19, fixed in P13).
 * The session, the unsent-cycle queue and the server mirror are stored per account: the key carries the
 * user id, so another account signing in on the same browser never reads, flushes or recovers them, and
 * logout has nothing to clear. No account (device use, mock mode) keeps the legacy bare keys.
 * Entries written by older builds under the bare keys are neither deleted nor sent for an account.
 */
let scope = "";
const listeners = new Set<() => void>();

export function setFocusScope(next: string): void {
  if (next === scope) return;
  scope = next;
  for (const listener of listeners) listener();
}

export const focusScope = () => scope;

/** The storage key for `base` in the current scope. */
export const scopedFocusKey = (base: string): string => (scope ? `${base}:${scope}` : base);

/** The stores drop their cached copy when the scope changes. */
export function onFocusScopeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
