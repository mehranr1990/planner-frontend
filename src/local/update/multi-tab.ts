// Cross-tab coordination over BroadcastChannel "planexa-local" (storage-event fallback). Leader-free.
import { useEffect } from "react";
import { useSyncExternalStore } from "react";
import { persistAllDirty } from "./dirty-guard";
import { useUpdateEnv, type UpdateEnv } from "./env";
import {
  getReloadRequired,
  setReloadRequired,
  subscribeReloadRequired,
  type ReloadReason,
  type ReloadRequired,
} from "./write-guard";

export const CHANNEL_NAME = "planexa-local";
export const STORAGE_KEY = "planexa-local:msg";

export type TabMessage =
  | { type: "version-active"; version?: string }
  | { type: "db-upgraded" }
  | { type: "update-later"; version?: string };
type Wire = TabMessage & { from: string; n: number };

const tabId = `t${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
let counter = 0;

function wire(env: UpdateEnv, msg: TabMessage): Wire {
  return { ...msg, from: env.tabId ?? tabId, n: ++counter };
}

/** Fire-and-forget broadcast to the other tabs. */
export function broadcast(env: UpdateEnv, msg: TabMessage): void {
  const w = wire(env, msg);
  let ch = null;
  try {
    ch = env.createChannel(CHANNEL_NAME);
  } catch {
    ch = null;
  }
  if (ch) {
    ch.postMessage(w);
    ch.close();
    return;
  }
  try {
    // A changing payload is required: setting an identical value fires no storage event.
    env.local?.setItem(STORAGE_KEY, JSON.stringify({ ...w, at: Date.now() }));
  } catch {
    /* storage blocked: other tabs just won't be told */
  }
}

function parse(env: UpdateEnv, data: unknown): Wire | null {
  let d = data;
  if (typeof d === "string") {
    try {
      d = JSON.parse(d);
    } catch {
      return null;
    }
  }
  if (!d || typeof d !== "object") return null;
  const m = d as Partial<Wire>;
  if (m.type !== "version-active" && m.type !== "db-upgraded" && m.type !== "update-later") return null;
  if (typeof m.from !== "string" || m.from === (env.tabId ?? tabId)) return null;
  return m as Wire;
}

/** Saves drafts first (writes still allowed), then flips the tab to read-only. */
async function enterReloadRequired(reason: ReloadReason): Promise<void> {
  if (getReloadRequired()) return;
  try {
    await persistAllDirty();
  } catch {
    /* persistAllDirty never throws; belt and braces */
  }
  setReloadRequired(reason);
}

const wired = new Map<UpdateEnv, { count: number; teardown: () => void }>();

function wireEnv(env: UpdateEnv, profiles: string[]): () => void {
  const cleanups: Array<() => void> = [];

  const handle = (data: unknown) => {
    const m = parse(env, data);
    if (!m) return;
    if (m.type === "version-active") void enterReloadRequired("new-version");
    else if (m.type === "db-upgraded") void enterReloadRequired("db-upgraded");
  };

  const ch = env.createChannel(CHANNEL_NAME);
  if (ch) {
    const cb = (e: { data: unknown }) => handle(e.data);
    ch.addEventListener("message", cb);
    cleanups.push(() => {
      ch.removeEventListener("message", cb);
      ch.close();
    });
  } else if (typeof window !== "undefined") {
    const cb = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY && e.newValue) handle(e.newValue);
    };
    window.addEventListener("storage", cb);
    cleanups.push(() => window.removeEventListener("storage", cb));
  }

  // Tell the other tabs when this tab's worker generation changes (the user clicked Update somewhere).
  let sawChange = !!env.swStore.getSnapshot().controllerChangedSincePageLoad;
  cleanups.push(
    env.swStore.subscribe(() => {
      const s = env.swStore.getSnapshot();
      if (s.controllerChangedSincePageLoad && !sawChange) {
        sawChange = true;
        broadcast(env, { type: "version-active", version: s.activeVersion });
      }
    }),
  );

  for (const p of profiles) cleanups.push(env.onDbClosed(p, () => void enterReloadRequired("db-closed")));

  return () => cleanups.forEach((c) => c());
}

export function useMultiTab(opts: { profiles?: string[] } = {}): {
  reloadRequired: ReloadRequired | null;
  announceDbUpgraded(): void;
} {
  const env = useUpdateEnv();
  const profileKey = (opts.profiles ?? ["device"]).join("|");
  useEffect(() => {
    let entry = wired.get(env);
    if (!entry) {
      entry = { count: 0, teardown: wireEnv(env, profileKey.split("|")) };
      wired.set(env, entry);
    }
    entry.count++;
    const e = entry;
    return () => {
      if (--e.count === 0) {
        e.teardown();
        wired.delete(env);
      }
    };
  }, [env, profileKey]);
  const reloadRequired = useSyncExternalStore(subscribeReloadRequired, getReloadRequired, () => null);
  return { reloadRequired, announceDbUpgraded: () => broadcast(env, { type: "db-upgraded" }) };
}
