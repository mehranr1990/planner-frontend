/*
 * Cookies are shared by tabs, so a tab may only reuse a session answer while no tab has changed who is signed in.
 * The stamp is kept in localStorage (read synchronously by every tab): it moves before and after a sign-in, sign-up,
 * sign-out or revocation, and whenever a session read answers with another user (a redirect sign-in has no other
 * moment). Null = do not reuse any answer (a change is under way, or there is no storage).
 */
const KEY = "mp-session-stamp";
/** A tab closed in the middle of a sign-in does not stop sharing for good. */
const CHANGE_LIMIT_MS = 60_000;

interface Stamp {
  n: string;
  user?: string | null;
  busyUntil?: number;
}

const read = (): Stamp | null => {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Stamp) : { n: "0" };
  } catch {
    return null;
  }
};
const write = (stamp: Stamp): void => {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(stamp));
  } catch {
    // Without storage nothing is shared (read() fails the same way or keeps answering "0" on a full one).
  }
};
const fresh = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export function sessionStamp(): string | null {
  const stamp = read();
  return stamp && !(stamp.busyUntil && stamp.busyUntil > Date.now()) ? stamp.n : null;
}

/** Runs a request that changes who is signed in. */
export async function changingSession<T>(request: () => Promise<T>): Promise<T> {
  write({ ...read(), n: fresh(), busyUntil: Date.now() + CHANGE_LIMIT_MS });
  try {
    return await request();
  } finally {
    write({ ...read(), n: fresh(), busyUntil: 0 });
  }
}

/** Every session read reports who it answered for. */
export function noteSessionUser(userId: string | null): void {
  const stamp = read();
  if (stamp && stamp.user !== userId) write({ ...stamp, n: fresh(), user: userId });
}
