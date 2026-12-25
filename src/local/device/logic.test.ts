import { describe, expect, it } from "vitest";
import en from "@/messages/en/localDevice.json";
import fa from "@/messages/fa/localDevice.json";
import { cloudStatus, isPhraseConfirmed, normalizePhrase, offlineCopy, persistOutcome, splitBytes, storageErrorKind, storagePercent } from "./logic";

type Tree = { [k: string]: string | Tree };
const paths = (t: Tree, p = ""): string[] => Object.entries(t).flatMap(([k, v]) => (typeof v === "string" ? [`${p}${k}`] : paths(v, `${p}${k}.`)));
const at = (t: Tree, path: string) => path.split(".").reduce<string | Tree>((n, k) => (n as Tree)[k]!, t) as string;
// Argument names only ("{count, plural, ...}" -> count); plural selectors may be dropped in Persian, nothing else.
const args = (s: string) => [...new Set([...s.matchAll(/\{(\w+)(?:,|\})/g)].map((m) => m[1]!))].sort();

describe("LocalDevice messages", () => {
  it("Persian has exactly the English keys, no empty strings, same placeholders", () => {
    expect(paths(fa as Tree).sort()).toEqual(paths(en as Tree).sort());
    for (const p of paths(en as Tree)) {
      expect(at(en as Tree, p).trim(), p).not.toBe("");
      expect(at(fa as Tree, p).trim(), p).not.toBe("");
      expect(args(at(fa as Tree, p)), p).toEqual(args(at(en as Tree, p)));
    }
  });

  it("never claims that Sync is available or running", () => {
    const all = JSON.stringify(en).toLowerCase();
    expect(all).not.toMatch(/is syncing|now syncing|sync is on|sync is running|synced to the cloud/);
  });
});

describe("typed confirmation", () => {
  it("accepts only the whole phrase, ignoring case, spaces and Arabic letter variants", () => {
    expect(isPhraseConfirmed("DELETE", "DELETE")).toBe(true);
    expect(isPhraseConfirmed("  delete ", "DELETE")).toBe(true);
    expect(isPhraseConfirmed("delete me", "DELETE")).toBe(false);
    expect(isPhraseConfirmed("DELET", "DELETE")).toBe(false);
    expect(isPhraseConfirmed("", "DELETE")).toBe(false);
    expect(isPhraseConfirmed("", "")).toBe(false);
    expect(isPhraseConfirmed("جايگزين", "جایگزین")).toBe(true); // Arabic yeh
    expect(normalizePhrase("حذ‌ف")).toBe("حذف");
  });
});

describe("storage helpers", () => {
  it("maps LocalStorageError kinds and falls back to unknown", () => {
    expect(storageErrorKind({ kind: "quota" })).toBe("quota");
    expect(storageErrorKind({ kind: "weird" })).toBe("unknown");
    expect(storageErrorKind(new Error("x"))).toBe("unknown");
    expect(storageErrorKind(null)).toBe("unknown");
  });
  it("tells a refusal from missing support", () => {
    expect(persistOutcome(true, true)).toBe("granted");
    expect(persistOutcome(false, true)).toBe("refused");
    expect(persistOutcome(false, false)).toBe("unsupported");
  });
  it("formats sizes and percent", () => {
    expect(splitBytes(512)).toEqual({ value: 512, unit: "B" });
    expect(splitBytes(1536)).toEqual({ value: 1.5, unit: "KB" });
    expect(storagePercent({ persisted: null, usage: 1, quota: 4, ratio: 0.25, level: "ok" })).toBe(25);
    expect(storagePercent({ persisted: null, usage: null, quota: null, ratio: null, level: "unknown" })).toBeNull();
  });
});

describe("status separation", () => {
  it("cloud sync is never reported as running, in any mode", () => {
    expect(cloudStatus("no-account")).toEqual({ state: "off", copy: "modeNoAccount" });
    expect(cloudStatus("account-sync-off")).toEqual({ state: "off", copy: "modeAccountOff" });
    expect(cloudStatus("account-sync-on")).toEqual({ state: "not-available", copy: "modeAccountOn" });
  });
  it("offline readiness needs the shell cached AND the data open", () => {
    expect(offlineCopy({ supported: true, state: "ready", dataOpen: true })).toBe("ready");
    expect(offlineCopy({ supported: true, state: "ready", dataOpen: false })).toBe("noData");
    expect(offlineCopy({ supported: true, state: "preparing", dataOpen: true })).toBe("preparing");
    expect(offlineCopy({ supported: true, state: "not-ready", dataOpen: true })).toBe("notReady");
    expect(offlineCopy({ supported: false, state: "ready", dataOpen: true })).toBe("unsupported");
    expect(offlineCopy({ supported: true, state: "update-waiting", dataOpen: true })).toBe("updateWaiting");
  });
});
