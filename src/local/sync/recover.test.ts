import { describe, expect, it } from "vitest";
import { createSyncRegistry } from "./registry";
import { neverRecoverable, RECOVERY } from "./recover";
import type { RecoveryRow } from "./types";

const registry = createSyncRegistry({ retentionPolicyVersion: async () => "" });
const types = registry.adapters.map((adapter) => adapter.type);
const entry = (type: string, localId = "x"): RecoveryRow => ({ id: "1", recordKey: `${type}|x`, kind: "deleted-elsewhere", type, localId, at: 0, local: { title: "t" }, remote: null, base: null });

describe("Recover as new: what may be recovered", () => {
  it("classifies every synced type by name", () => {
    expect(types.filter((type) => !RECOVERY[type])).toEqual([]);
    expect(Object.keys(RECOVERY).filter((type) => !types.includes(type))).toEqual([]);
  });

  it("never offers anything that holds or moves money", () => {
    const money = types.filter((type) => /FINANCE|BUDGET|BILL|SAVINGS/.test(type));
    expect(money.length).toBeGreaterThan(5);
    for (const type of money) expect([type, neverRecoverable(entry(type))]).toEqual([type, "money"]);
  });

  it("offers no button for a revoked Project, a day entry or one occurrence", () => {
    expect(neverRecoverable({ ...entry("TASK"), kind: "access-revoked" })).toBe("revoked");
    expect(neverRecoverable({ ...entry("JOURNAL"), local: { kind: "CHECK_IN" } })).toBe("naturalKey");
    expect(neverRecoverable(entry("CALENDAR_EVENT", "a/2027-01-01T09:00"))).toBe("occurrence");
    expect(neverRecoverable(entry("TASK"))).toBeNull();
  });
});
