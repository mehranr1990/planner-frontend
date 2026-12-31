import { isAbortError, ApiHttpError, ApiNetworkError } from "@/api/errors";
import type { ApiClient } from "@/api/client";
import { probeSession } from "@/api/session";

/*
 * One session read through the existing client (GET /api/v1/auth/get-session, cookie only) with a short
 * timeout. The result is a plain value, never a throw: every failure is "unknown", which the local tree
 * treats as "keep what is open". 401 and a null body both mean "signed out" (as features/auth/session.tsx).
 */
export type UnknownReason = "offline" | "timeout" | "forbidden" | "server" | "rate-limited" | "no-api" | "no-account" | "invalid";

export type SessionProbe =
  | { kind: "signed-in"; userId: string; label?: string; expiresAt?: string }
  | { kind: "signed-out" }
  | { kind: "unknown"; reason: UnknownReason; retryAfterSeconds?: number };

export const DEFAULT_PROBE_TIMEOUT_MS = 2500;

export async function probeLocalSession(client: ApiClient, opts: { timeoutMs?: number } = {}): Promise<SessionProbe> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS);
  try {
    const state = await probeSession(client, controller.signal);
    if (!state) return { kind: "signed-out" };
    const userId = state.user?.id;
    if (typeof userId !== "string" || !userId) return { kind: "unknown", reason: "invalid" };
    const label = state.user.name || state.user.email || undefined;
    return { kind: "signed-in", userId, ...(label ? { label } : {}), ...(state.expiresAt ? { expiresAt: state.expiresAt } : {}) };
  } catch (error) {
    if (isAbortError(error)) return { kind: "unknown", reason: "timeout" };
    if (error instanceof ApiHttpError) {
      if (error.status === 401) return { kind: "signed-out" };
      if (error.status === 403) return { kind: "unknown", reason: "forbidden" };
      if (error.status !== 429) return { kind: "unknown", reason: "server" };
      return { kind: "unknown", reason: "rate-limited", ...(error.retryAfter ? { retryAfterSeconds: error.retryAfter } : {}) };
    }
    if (error instanceof ApiNetworkError) return { kind: "unknown", reason: "offline" };
    return { kind: "unknown", reason: "invalid" };
  } finally {
    clearTimeout(timer);
  }
}

/** The session as the UI should present it, adding the one offline inference we can make: the cached expiry passed. */
export type SessionView = "signed-in" | "signed-out" | "unknown";

export function deriveSessionView(
  probe: SessionProbe | null,
  cached: { state: "signed-in" | "signed-out"; expiresAt?: string } | undefined,
  now: number,
): { view: SessionView; expiredByClock: boolean } {
  if (!probe) return { view: "unknown", expiredByClock: false };
  // Nothing was asked because no account is known on this device: that is simply "no account", not a failure.
  if (probe.kind === "unknown" && (probe.reason === "no-account" || probe.reason === "no-api")) return { view: "signed-out", expiredByClock: false };
  if (probe.kind === "signed-in") return { view: "signed-in", expiredByClock: false };
  if (probe.kind === "signed-out") return { view: "signed-out", expiredByClock: false };
  if (cached?.state === "signed-out") return { view: "signed-out", expiredByClock: false };
  if (cached?.state === "signed-in" && cached.expiresAt) {
    const at = Date.parse(cached.expiresAt);
    if (Number.isFinite(at) && at <= now) return { view: "signed-out", expiredByClock: true };
  }
  return { view: "unknown", expiredByClock: false };
}
