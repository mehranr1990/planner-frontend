// Everything the update layer needs from the outside, injectable so tests need no real worker.
import { createContext, useContext, type ReactNode } from "react";

export interface SwSnapshot {
  supported?: boolean;
  registered?: boolean;
  controlled?: boolean;
  installing?: boolean;
  waiting?: boolean;
  waitingVersion?: string;
  activeVersion?: string;
  activeContentHash?: string;
  error?: string;
  controllerChanges?: number;
  controllerChangedSincePageLoad?: boolean;
}

export interface SwStoreLike {
  subscribe(cb: () => void): () => void;
  getSnapshot(): SwSnapshot;
}

export interface ChannelLike {
  postMessage(msg: unknown): void;
  addEventListener(type: "message", cb: (e: { data: unknown }) => void): void;
  removeEventListener(type: "message", cb: (e: { data: unknown }) => void): void;
  close(): void;
}

export interface UpdateEnv {
  swStore: SwStoreLike;
  applyUpdate(): void | Promise<void>;
  askVersion?(): Promise<{ version?: string; contentHash?: string } | null | undefined>;
  onDbClosed(profile: string, cb: (reason: "versionchange" | "close") => void): () => void;
  /** Return null when BroadcastChannel is unavailable; the storage-event fallback is used. */
  createChannel(name: string): ChannelLike | null;
  /** Per-tab storage (sessionStorage) and cross-tab storage (localStorage); null when blocked. */
  session: Storage | null;
  local: Storage | null;
  reload(): void;
  appVersion?: string;
  /** Unique per tab; only tests that simulate several tabs in one page need to set it. */
  tabId?: string;
}

let registeredDefault: UpdateEnv | null = null;
/** Called once by defaults.ts (imported from index.ts) so hooks work without a provider. */
export function setDefaultUpdateEnv(env: UpdateEnv): void {
  registeredDefault = env;
}

const Ctx = createContext<UpdateEnv | null>(null);

export function UpdateEnvProvider({ env, children }: { env: UpdateEnv; children: ReactNode }) {
  return <Ctx.Provider value={env}>{children}</Ctx.Provider>;
}

export function useUpdateEnv(): UpdateEnv {
  const env = useContext(Ctx) ?? registeredDefault;
  if (!env) throw new Error('Local update env missing: import from "@/local/update" or wrap in UpdateEnvProvider');
  return env;
}
