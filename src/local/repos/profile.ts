import {
  DEVICE_PROFILE,
  ensureProfile,
  getActiveProfile,
  profileIdForAccount,
  setActiveProfile,
  type ProfileId,
  type ProfileMode,
} from "../db";

/*
 * Which local profile a session maps to. The rules, enforced by never having a
 * code path that does otherwise:
 * - No session -> the device profile. A session -> that account's own profile.
 * - Signing in never copies, uploads or merges the device profile into the
 *   account profile, and never deletes it. Sync is a separate explicit opt-in.
 * - Logout / session expiry only changes which profile is active; nothing here
 *   deletes data (the only deletion is removeProfileData, an explicit user action).
 * - Switching A -> B -> A reopens A's own database: a profile id is a pure
 *   function of the server user id, and each profile is its own IndexedDB
 *   (tasks, outbox, drafts included).
 */

export interface LocalSession {
  userId: string;
}

export async function resolveProfileForSession(
  session: LocalSession | null,
  opts: { syncEnabled: boolean },
): Promise<{ profile: ProfileId; mode: ProfileMode }> {
  if (!session) return { profile: DEVICE_PROFILE, mode: "no-account" };
  const profile = await profileIdForAccount(session.userId);
  return { profile, mode: opts.syncEnabled ? "account-sync-on" : "account-sync-off" };
}

/** Resolves, registers (an existing profile keeps its stored mode) and marks the profile active. */
export async function activateProfileForSession(
  session: LocalSession | null,
  opts: { syncEnabled: boolean },
): Promise<{ profile: ProfileId; mode: ProfileMode }> {
  const resolved = await resolveProfileForSession(session, opts);
  const record = await ensureProfile({
    id: resolved.profile,
    mode: resolved.mode,
    ...(session ? { accountRef: session.userId } : {}),
  });
  await setActiveProfile(resolved.profile);
  return { profile: resolved.profile, mode: record.mode };
}

/** The profile to open when the session is unknown (offline, not fetched): the last active one, else the device profile. */
export async function lastActiveProfile(): Promise<{ profile: ProfileId; mode: ProfileMode }> {
  const id = (await getActiveProfile()) ?? DEVICE_PROFILE;
  const record = await ensureProfile({ id, mode: id === DEVICE_PROFILE ? "no-account" : "account-sync-off" });
  return { profile: id, mode: record.mode };
}
