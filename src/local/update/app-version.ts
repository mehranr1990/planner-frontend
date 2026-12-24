// Displayed version: build-time NEXT_PUBLIC_APP_VERSION, refined by what the active worker reports.
import { useEffect, useState, useSyncExternalStore } from "react";
import { useUpdateEnv } from "./env";

export interface AppVersion {
  version: string;
  contentHash: string;
  /** `version · hash8` (just the version while no hash is known). */
  label: string;
}

export function formatVersionLabel(version: string, contentHash: string): string {
  return contentHash ? `${version} · ${contentHash.slice(0, 8)}` : version;
}

export function useAppVersion(): AppVersion {
  const env = useUpdateEnv();
  const snap = useSyncExternalStore(env.swStore.subscribe, env.swStore.getSnapshot, env.swStore.getSnapshot);
  const [reply, setReply] = useState<{ version?: string; contentHash?: string } | null>(null);
  const active = snap.activeVersion;
  const controlled = !!snap.controlled;

  useEffect(() => {
    if (!controlled || !env.askVersion || snap.activeContentHash) return; // the store already has it
    let alive = true;
    env
      .askVersion()
      .then((r) => alive && setReply(r ?? null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [env, controlled, active, snap.activeContentHash]);

  const version = active ?? reply?.version ?? env.appVersion ?? "dev";
  const contentHash = snap.activeContentHash ?? reply?.contentHash ?? "";
  return { version, contentHash, label: formatVersionLabel(version, contentHash) };
}
