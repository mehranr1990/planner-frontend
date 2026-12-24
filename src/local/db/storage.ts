import type { StorageStatus } from "./types";

export const WARN_RATIO = 0.8;
export const CRITICAL_RATIO = 0.95;

export async function getStorageStatus(): Promise<StorageStatus> {
  const unknown: StorageStatus = { persisted: null, usage: null, quota: null, ratio: null, level: "unknown" };
  const s = typeof navigator !== "undefined" ? navigator.storage : undefined;
  if (!s) return unknown;
  let persisted: boolean | null = null;
  try {
    if (typeof s.persisted === "function") persisted = await s.persisted();
  } catch {
    persisted = null;
  }
  if (typeof s.estimate !== "function") return { ...unknown, persisted };
  try {
    const { usage, quota } = await s.estimate();
    if (typeof usage !== "number" || typeof quota !== "number" || quota <= 0) {
      return { ...unknown, persisted, usage: usage ?? null, quota: quota ?? null };
    }
    const ratio = usage / quota;
    const level = ratio >= CRITICAL_RATIO ? "critical" : ratio >= WARN_RATIO ? "warn" : "ok";
    return { persisted, usage, quota, ratio, level };
  } catch {
    return { ...unknown, persisted };
  }
}

export async function requestPersistence(): Promise<boolean> {
  try {
    const s = typeof navigator !== "undefined" ? navigator.storage : undefined;
    if (!s || typeof s.persist !== "function") return false;
    return await s.persist();
  } catch {
    return false;
  }
}
