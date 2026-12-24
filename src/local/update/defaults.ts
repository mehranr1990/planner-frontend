// The only file that touches the real SW/DB modules.
import { onDbClosed } from "@/local/db";
import { applyUpdate, askVersion, swStore } from "@/local/sw";
import { setDefaultUpdateEnv, type UpdateEnv } from "./env";

function safeStorage(kind: "sessionStorage" | "localStorage"): Storage | null {
  try {
    return typeof window === "undefined" ? null : window[kind];
  } catch {
    return null;
  }
}

export const defaultUpdateEnv: UpdateEnv = {
  swStore: swStore as unknown as UpdateEnv["swStore"],
  applyUpdate: () => applyUpdate(),
  askVersion: () => askVersion(typeof navigator === "undefined" ? null : navigator.serviceWorker?.controller),
  onDbClosed: (profile, cb) => onDbClosed(profile, cb),
  createChannel: (name) => (typeof BroadcastChannel === "undefined" ? null : (new BroadcastChannel(name) as never)),
  get session() {
    return safeStorage("sessionStorage");
  },
  get local() {
    return safeStorage("localStorage");
  },
  reload: () => window.location.reload(),
  appVersion: process.env.NEXT_PUBLIC_APP_VERSION,
};

setDefaultUpdateEnv(defaultUpdateEnv);
