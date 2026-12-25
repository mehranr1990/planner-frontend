import type { ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { signOut as apiSignOut } from "@/features/auth/auth-api";
import { DEVICE_PROFILE, getActiveProfile, listProfiles, profileIdForAccount, setActiveProfile } from "../db";
import { writeAccountHint } from "../repos/account-hint";
import type { LocalSession } from "../repos/profile";
import { probeLocalSession, DEFAULT_PROBE_TIMEOUT_MS, type SessionProbe } from "./probe";
import {
  clearDeclinedUser,
  clearSignInMarker,
  signInMarkerActive,
  readDeclinedUser,
  readLastSession,
  writeDeclinedUser,
  writeLastSession,
  writeTransition,
} from "./session-cache";

/*
 * The `getSession` of LocalProfileProvider. Contract with the provider (repos/provider.tsx):
 *   resolves {userId}  -> open that account's own profile
 *   rejects            -> open the LAST ACTIVE profile (never a silent switch)
 * It resolves ONLY for a definite signed-in answer. Signed out, expired, offline, timeout, 403, 5xx all
 * reject, so logout / expiry / Backend failure keep the same profile open with all its data. It never
 * resolves null: null would mean "switch to the device profile".
 */
export class SessionNotUsable extends Error {
  constructor(readonly probe: SessionProbe | { kind: "device-requested" }) {
    super("The session does not choose a profile; the last active profile stays open.");
    this.name = "SessionNotUsable";
  }
}

export type SwitchRequest = { kind: "session"; userId: string } | { kind: "device" };

export interface LocalSessionSource {
  getSession(): Promise<LocalSession | null>;
  /** One network read (short timeout); records the answer in the cache. Never throws. */
  probe(): Promise<SessionProbe>;
  /** The last probe answer of this page load, if any. */
  last(): SessionProbe | null;
  /** Consumed by the next getSession (the provider's refreshSession): an explicit, person-initiated switch. No network. */
  requestSwitch(target: SwitchRequest): void;
  /** Best-effort server sign-out; local data and the open profile are untouched. */
  signOut(): Promise<"signed-out" | "failed">;
}

export interface LocalSessionSourceOptions {
  getClient: () => ApiClient;
  /** False = there is no API to ask (mock build without an origin): no request is made, the answer is "unknown". */
  enabled?: () => boolean;
  timeoutMs?: number;
  now?: () => number;
}

export function createLocalSessionSource(options: LocalSessionSourceOptions): LocalSessionSource {
  const now = options.now ?? Date.now;
  let last: SessionProbe | null = null;
  let pending: SwitchRequest | null = null;

  // One read at a time: at boot the profile provider (getSession) and the account observer both ask; they share the answer.
  let inFlight: Promise<SessionProbe> | null = null;
  function probe(): Promise<SessionProbe> {
    inFlight ??= read().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function read(): Promise<SessionProbe> {
    let result: SessionProbe;
    if (options.enabled && !options.enabled()) result = { kind: "unknown", reason: "no-api" };
    else if (!(await accountKnown())) result = { kind: "unknown", reason: "no-account" }; // device never signed in: zero requests
    else {
      // The marker only covers the first read after returning from /sign-in, whatever the answer.
      await clearSignInMarker();
      try {
        result = await probeLocalSession(options.getClient(), { timeoutMs: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS });
      } catch {
        result = { kind: "unknown", reason: "invalid" }; // e.g. an invalid API origin configuration
      }
    }
    last = result;
    if (result.kind === "signed-in") {
      await writeLastSession({
        state: "signed-in",
        userId: result.userId,
        ...(result.label ? { label: result.label } : {}),
        ...(result.expiresAt ? { expiresAt: result.expiresAt } : {}),
        at: now(),
      });
      writeAccountHint({ userId: result.userId, ...(result.label ? { label: result.label } : {}), at: now() });
    } else if (result.kind === "signed-out") {
      // Keep who it was (display only); the profile is not touched.
      const previous = await readLastSession();
      // Never create a cache record for a device that has no account: it would unlock probing for good.
      if (previous) await writeLastSession({
        state: "signed-out",
        ...(previous?.userId ? { userId: previous.userId } : {}),
        ...(previous?.label ? { label: previous.label } : {}),
        at: now(),
      });
    }
    return result;
  }

  /** Is there any reason to ask the server: an account profile or cached session on this device, or a fresh sign-in marker. */
  async function accountKnown(): Promise<boolean> {
    if (await signInMarkerActive(now())) return true;
    if (await readLastSession()) return true;
    const profiles = await listProfiles().catch(() => []);
    return profiles.some((p) => p.accountRef !== undefined);
  }

  /** The profile that was open before this activation: the registry's active one, else the device profile if it exists. */
  async function previousProfile(): Promise<string | undefined> {
    const active = await getActiveProfile().catch(() => undefined);
    if (active) return active;
    const profiles = await listProfiles().catch(() => []);
    return profiles.some((p) => p.id === DEVICE_PROFILE) ? DEVICE_PROFILE : undefined;
  }

  async function noteTransition(userId: string, target: string) {
    const from = await previousProfile();
    if (from && from !== target) await writeTransition({ from, to: target, userId, at: now() });
  }

  async function getSession(): Promise<LocalSession | null> {
    const request = pending;
    pending = null;
    if (request?.kind === "device") {
      const signedIn = last?.kind === "signed-in" ? last.userId : undefined;
      // Staying on device data while signed in is a choice: boot must not undo it.
      if (signedIn) await writeDeclinedUser(signedIn);
      await setActiveProfile(DEVICE_PROFILE);
      throw new SessionNotUsable({ kind: "device-requested" }); // provider opens the last active = device
    }
    if (request?.kind === "session") {
      await clearDeclinedUser();
      await noteTransition(request.userId, await profileIdForAccount(request.userId));
      return { userId: request.userId };
    }

    const result = await probe();
    if (result.kind !== "signed-in") throw new SessionNotUsable(result);
    const target = await profileIdForAccount(result.userId);
    const previous = await previousProfile();
    if (previous !== target && (await readDeclinedUser()) === result.userId) throw new SessionNotUsable(result);
    await noteTransition(result.userId, target);
    return { userId: result.userId };
  }

  async function signOut(): Promise<"signed-out" | "failed"> {
    try {
      await apiSignOut(options.getClient());
    } catch (error) {
      // Already signed out server-side is the goal state; anything else leaves the person signed in.
      if (!(error instanceof ApiHttpError && error.status === 401)) return "failed";
    }
    await probe();
    return "signed-out";
  }

  return { getSession, probe, last: () => last, requestSwitch: (target) => void (pending = target), signOut };
}
