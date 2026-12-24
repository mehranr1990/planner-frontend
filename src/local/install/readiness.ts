// Pure offline-readiness decision (the hook feeds it live facts).
export type OfflineState = "not-ready" | "preparing" | "ready" | "update-waiting";

export interface ReadinessFacts {
  supported: boolean;
  /** An active worker answered GET_VERSION with a local cacheId. */
  hasLocalWorker: boolean;
  installing: boolean;
  waiting: boolean;
  cachedAssets: number;
  expectedAssets: number;
}

export function computeReadiness(f: ReadinessFacts): OfflineState {
  if (!f.supported || !f.hasLocalWorker) return f.installing ? "preparing" : "not-ready";
  const complete = f.expectedAssets > 0 && f.cachedAssets >= f.expectedAssets;
  if (!complete) return "preparing";
  return f.waiting ? "update-waiting" : "ready";
}
