import { describe, expect, it } from "vitest";
import enSync from "@/messages/en/localSync.json";
import faSync from "@/messages/fa/localSync.json";
import { createSyncRegistry } from "../sync/registry";
import { PROBES } from "../sync/stays";
import type { RecoveryRow } from "../sync/types";
import type { RunnerState } from "./runner";
import { headlineOf, REASON_KEYS, reasonKey, type EngineStatus } from "./view";

const run: RunnerState = { on: true, running: false, report: { state: "synced", applied: 0, pushed: 0 }, failed: false, changed: false, retryAt: null, serverUntil: null, lastSyncedAt: 1, revision: 1 };
const clean: EngineStatus = { link: { accountId: "a", status: "linked" }, held: [], refused: [], conflicts: 0, waiting: [], keptLocal: [] };

describe("status headline", () => {
  it("says synced only when nothing at all is left", () => {
    expect(headlineOf(run, clean, [])).toBe("synced");
    const not: [Partial<RunnerState>, Partial<EngineStatus>, RecoveryRow[]][] = [
      [{ changed: true }, {}, []],
      [{ report: null }, {}, []],
      [{ report: { state: "pending", applied: 0, pushed: 0 } }, {}, []],
      [{ report: { state: "synced", applied: 0, pushed: 0, scopeErrors: ["x"] } }, {}, []],
      [{}, { held: [{ record: "TASK|1" }] }, []],
      [{}, { refused: [{ record: "TASK|1" }] }, []],
      [{}, { conflicts: 1 }, []],
      [{}, { waiting: [{ record: "TASK|1", reason: "x" }] }, []],
      [{}, { keptLocal: ["TASK|1"] }, []],
      [{}, {}, [{ kind: "deleted-elsewhere" } as RecoveryRow]],
      [{ running: true }, {}, []],
      [{ failed: true }, {}, []],
      [{}, { link: { accountId: "a", status: "linking" } }, []],
      [{}, { link: { accountId: "a", status: "paused", pausedReason: "auth" } }, []],
    ];
    for (const [r, s, recovery] of not) expect(headlineOf({ ...run, ...r }, { ...clean, ...s }, recovery), JSON.stringify([r, s, recovery])).not.toBe("synced");
  });

  it("names off, paused and failures", () => {
    expect(headlineOf(run, { ...clean, link: null }, [])).toBe("off");
    expect(headlineOf(run, { ...clean, link: { accountId: "a", status: "off" } }, [])).toBe("off");
    expect(headlineOf(run, { ...clean, link: { accountId: "a", status: "paused", pausedReason: "account" } }, [])).toBe("pausedAccount");
    expect(headlineOf({ ...run, report: { state: "backoff", reason: "rate-limited", applied: 0, pushed: 0 } }, clean, [])).toBe("rateLimited");
    expect(headlineOf({ ...run, report: { state: "offline", applied: 0, pushed: 0 } }, clean, [])).toBe("offline");
  });
});

describe("reasons and labels", () => {
  it("never passes unknown text through", () => {
    expect(reasonKey("Some new English sentence")).toBe("unknown");
    expect(reasonKey("upload-blocked:FILE_TOO_LARGE")).toBe("upload-blocked");
    expect(reasonKey("not-synced:energy,tags")).toBe("not-synced");
    expect(reasonKey("SCOPE_SUSPENDED")).toBe("scope");
  });

  it("has a label in both languages for every synced type and every reason key", () => {
    const types = createSyncRegistry({ retentionPolicyVersion: async () => "" }).adapters.map((a) => a.type);
    for (const messages of [enSync, faSync]) {
      expect(types.filter((type) => !(type in messages.types))).toEqual([]);
      expect(REASON_KEYS.filter((key) => !(key in messages.reasons))).toEqual([]);
      expect(Object.keys(PROBES).filter((gap) => !(gap in messages.gaps))).toEqual([]);
      // Every part a "not-synced:" reason can name (projects-device.ts, projects-allocations.ts).
      const parts = ["review-or-blocked-status", "notes", "links", "area", "order", "activity", "older-versions", "workflow-draft", "risk-history", "activity-log", "allocation"];
      expect(parts.filter((part) => !(part in messages.notSyncedParts))).toEqual([]);
    }
  });
});

describe("status headline: what was left behind", () => {
  it("is never synced with an unread Project feed or other left-over data", () => {
    const not: Partial<EngineStatus>[] = [
      { unapplied: ["TASK|1"] }, { unsupported: [{ type: "TASK_TEMPLATE", count: 1 }] }, { unsent: [{ entity: "x", count: 1 }] }, { differs: ["TASK|1"] },
      { scopes: [{ status: "SUSPENDED" }] }, { scopes: [{ status: "UNAVAILABLE" }] }, { stays: [{ gap: "task-notes", count: 1 }] },
    ];
    for (const s of not) expect(headlineOf(run, { ...clean, ...s }, []), JSON.stringify(s)).not.toBe("synced");
    expect(headlineOf(run, { ...clean, scopes: [{ status: "ACTIVE" }, { status: "ARCHIVED" }, { status: "ACCESS_REVOKED" }] }, [])).toBe("synced");
    expect(headlineOf(run, { ...clean, stays: [{ gap: "task-notes", count: 1 }] }, [])).toBe("partial");
  });
});
