import type { ProfileId } from "../db";
import { deleteMeta, readMeta, writeMeta } from "./registry-meta";

/*
 * What the local tree remembers about the account between page loads (registry meta, not the profile DBs):
 * - lastSession: the last session answer the server gave, so offline boots can still say who was signed in.
 *   It is a display/inference cache only; it NEVER chooses a profile (the last ACTIVE profile does that).
 * - declinedUserId: the person chose to keep the open profile although this account is signed in; boot then
 *   does not switch to the account's profile on its own.
 * - transition: the last time boot opened a different profile than before (A -> B, device -> account) and
 *   whether the person has dismissed the "kept separate" notice.
 */
export interface CachedSession {
  state: "signed-in" | "signed-out";
  userId?: string;
  label?: string;
  expiresAt?: string;
  at: number;
}

export interface ProfileTransition {
  from: ProfileId;
  to: ProfileId;
  /** The server user id of the account whose profile was opened. */
  userId?: string;
  at: number;
  dismissedAt?: number;
}

const K = {
  last: "account.lastSession",
  declined: "account.declinedUserId",
  transition: "account.transition",
  signIn: "account.signInStarted",
} as const;

export const readLastSession = () => readMeta<CachedSession>(K.last);
export const writeLastSession = (value: CachedSession) => writeMeta(K.last, value);

export const readDeclinedUser = () => readMeta<string>(K.declined);
export const writeDeclinedUser = (userId: string) => writeMeta(K.declined, userId);
export const clearDeclinedUser = () => deleteMeta(K.declined);

/** Written right before leaving for /sign-in; the only reason a device with no account makes a session request. */
export const SIGN_IN_MARKER_TTL_MS = 15 * 60 * 1000;
export const markSignInStarted = (now: number) => writeMeta(K.signIn, now);
export const clearSignInMarker = () => deleteMeta(K.signIn);
export async function signInMarkerActive(now: number): Promise<boolean> {
  const at = await readMeta<number>(K.signIn);
  return typeof at === "number" && now - at >= 0 && now - at < SIGN_IN_MARKER_TTL_MS;
}

export const readTransition = () => readMeta<ProfileTransition>(K.transition);
export const writeTransition = (value: ProfileTransition) => writeMeta(K.transition, value);
export async function dismissTransition(now: number): Promise<void> {
  const current = await readTransition();
  if (current && current.dismissedAt === undefined) await writeTransition({ ...current, dismissedAt: now });
}
