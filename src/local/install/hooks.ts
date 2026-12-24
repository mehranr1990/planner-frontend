"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { askVersion, swStore } from "@/local/sw";
import { cacheNameFor } from "@/local/sw/protocol";
import { getInstallGuidance, type InstallGuidance } from "./guidance";
import { computeReadiness, type OfflineState } from "./readiness";

/* ---- beforeinstallprompt capture (the event fires once, often before any component mounts) ---- */

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
let installedFlag = false;
let capturing = false;
const promptListeners = new Set<() => void>();
const notify = () => promptListeners.forEach((l) => l());

/** Call once as early as possible on the client (the hook does it too). Idempotent. */
export function captureInstallPrompt(): void {
  if (capturing || typeof window === "undefined") return;
  capturing = true;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    installedFlag = true;
    notify();
  });
}

const promptStore = {
  subscribe(l: () => void) {
    promptListeners.add(l);
    return () => void promptListeners.delete(l);
  },
  canPrompt: () => deferred !== null,
  installed: () => installedFlag,
};

function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (navigator as Navigator & { standalone?: boolean }).standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true;
}

function subscribeDisplayMode(l: () => void) {
  const mq = window.matchMedia?.("(display-mode: standalone)");
  mq?.addEventListener?.("change", l);
  return () => mq?.removeEventListener?.("change", l);
}

export interface InstallPromptApi {
  guidance: InstallGuidance;
  canPrompt: boolean;
  installed: boolean;
  /** Shows the browser install dialog. Must be called from a user gesture. */
  promptInstall(): Promise<"accepted" | "dismissed" | "unavailable">;
}

const noopSubscribe = () => () => {};

export function useInstallPrompt(): InstallPromptApi {
  useEffect(() => captureInstallPrompt(), []);
  const canPrompt = useSyncExternalStore(promptStore.subscribe, promptStore.canPrompt, () => false);
  const appInstalled = useSyncExternalStore(promptStore.subscribe, promptStore.installed, () => false);
  const standalone = useSyncExternalStore(subscribeDisplayMode, isStandalone, () => false);
  const uaString = useSyncExternalStore(noopSubscribe, () => navigator.userAgent, () => "");
  const touch = useSyncExternalStore(noopSubscribe, () => navigator.maxTouchPoints || 0, () => 0);

  const installed = standalone || appInstalled;
  const guidance = useMemo(() => getInstallGuidance(uaString, { standalone: installed, canPrompt, touchPoints: touch }), [uaString, touch, installed, canPrompt]);

  const promptInstall = useCallback(async () => {
    const ev = deferred;
    if (!ev) return "unavailable" as const;
    deferred = null; // a captured event is single-use
    notify();
    await ev.prompt();
    return (await ev.userChoice).outcome;
  }, []);

  return { guidance, canPrompt, installed, promptInstall };
}

/* ---- offline readiness ---- */

export interface OfflineReadiness {
  state: OfflineState;
  cachedAssets: number;
  expectedAssets: number;
  supported: boolean;
}

async function countCached(cacheId: string): Promise<number> {
  try {
    if (typeof caches === "undefined" || !(await caches.has(cacheNameFor(cacheId)))) return 0;
    return (await (await caches.open(cacheNameFor(cacheId))).keys()).length;
  } catch {
    return 0;
  }
}

/** Offline readiness from Cache Storage vs the active worker's expected entry count. No network probes. */
export function useOfflineReadiness(): OfflineReadiness {
  const sw = useSyncExternalStore(swStore.subscribe, swStore.getSnapshot, swStore.getServerSnapshot);
  const [counts, setCounts] = useState({ cached: 0, expected: 0 });
  const cacheId = sw.activeCacheId;
  const expectedFromWorker = sw.activeExpectedEntries ?? 0;

  useEffect(() => {
    if (!cacheId) return;
    let alive = true;
    const tick = async () => {
      const cached = await countCached(cacheId);
      let expected = expectedFromWorker;
      if (!expected) expected = (await askVersion(await activeWorker()))?.expectedEntries ?? 0;
      if (alive) setCounts((c) => (c.cached === cached && c.expected === expected ? c : { cached, expected }));
      return expected > 0 && cached >= expected;
    };
    void tick();
    // Poll only while the precache is incomplete.
    const timer = setInterval(() => void tick().then((done) => done && clearInterval(timer)), 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [cacheId, expectedFromWorker, sw.installing, sw.waiting]);

  const hasLocalWorker = !!cacheId;
  const state = computeReadiness({
    supported: sw.supported,
    hasLocalWorker,
    installing: sw.installing,
    waiting: sw.waiting,
    cachedAssets: hasLocalWorker ? counts.cached : 0,
    expectedAssets: hasLocalWorker ? counts.expected : 0,
  });
  return { state, cachedAssets: hasLocalWorker ? counts.cached : 0, expectedAssets: hasLocalWorker ? counts.expected : 0, supported: sw.supported };
}

async function activeWorker(): Promise<ServiceWorker | null> {
  try {
    return (await navigator.serviceWorker.getRegistration("/"))?.active ?? null;
  } catch {
    return null;
  }
}
