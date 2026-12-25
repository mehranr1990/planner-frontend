import "fake-indexeddb/auto";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS } from "../db/schema";
import { META_KEY_WHITELIST, TABLE_POLICY, findSecretField, REFS } from "./policy";
import { dropProfile, freshDb, profileOf } from "./test-fixtures";
import { bytesTablesOf } from "./files-adapter";
import { assertAllTablesClassified, livePrimaryKey } from "./create";

/** Tables registered by the migrations (a null schema drops a table). */
function registeredTables(): string[] {
  const set = new Set<string>();
  for (const m of MIGRATIONS) for (const [t, s] of Object.entries(m.stores)) (s === null ? set.delete(t) : set.add(t));
  return [...set].sort();
}

describe("TABLE_POLICY is exhaustive", () => {
  it("classifies EVERY registered table (add your table to policy.ts when this fails)", () => {
    const unclassified = registeredTables().filter((t) => !TABLE_POLICY[t]);
    expect(unclassified, `unclassified tables: ${unclassified.join(", ")}`).toEqual([]);
  });

  it("has no entry for a table that is not registered", () => {
    const registered = new Set(registeredTables());
    const stale = Object.keys(TABLE_POLICY).filter((t) => !registered.has(t));
    expect(stale, `stale policy entries: ${stale.join(", ")}`).toEqual([]);
  });

  it("every excluded / device-local table has a reason; included ones need none", () => {
    for (const [t, p] of Object.entries(TABLE_POLICY)) {
      if (p.class === "include") continue;
      expect(p.reason, t).toBeTruthy();
    }
  });

  it("declared primary keys equal the live schema and the live DB passes the classification guard", async () => {
    const db = await freshDb();
    try {
      assertAllTablesClassified(db);
      for (const t of db.tables) {
        const declared = TABLE_POLICY[t.name]!.pk;
        const live = livePrimaryKey(t);
        expect(live, t.name).toBe(declared);
      }
    } finally {
      await dropProfile(profileOf(db));
    }
  });

  it("the P12 families are included: journal/mood/notes, finance chain + ledger, recurrence, projects, files, outbox, tombstones", () => {
    for (const t of [
      "tasks", "tombstones", "taskRecurrences", "taskRecurrenceOccurrences", "financeTransactions", "financeTxHistory", "financeAccounts", "financeLedger",
      "notesJournal", "notesJournalRecords", "notesJournalRevisions", "notesRevisions", "projects", "projectTasks", "localFiles", "localFileBlobs", "localVoiceCaptures", "outbox",
    ])
      expect(TABLE_POLICY[t]?.class, t).toBe("include");
    for (const t of ["meta", "drafts", "habitReminderFires", "focusMeta", "settingsNotifications", "settingsNotificationPrefs", "backupJournal"]) expect(TABLE_POLICY[t]?.class, t).not.toBe("include");
  });

  it("bytes tables are policy-included and every reference rule names classified tables", () => {
    for (const s of bytesTablesOf()) expect(TABLE_POLICY[s.table]?.class).toBe("include");
    for (const r of REFS) {
      expect(TABLE_POLICY[r.table], r.table).toBeDefined();
      expect(TABLE_POLICY[r.target], r.target).toBeDefined();
    }
  });

  it("tombstone pairings point at tombstone tables; meta whitelist is empty", () => {
    for (const [t, p] of Object.entries(TABLE_POLICY)) for (const tt of p.tombstones ?? []) expect(TABLE_POLICY[tt]?.isTombstone, `${t} -> ${tt}`).toBe(true);
    expect(META_KEY_WHITELIST).toEqual([]);
  });

  it("the secret guard matches exact credential field names only", () => {
    expect(findSecretField({ a: { accessToken: "x" } })).toBe("$.a.accessToken");
    expect(findSecretField({ list: [{ pushSubscription: {} }] })).toBe("$.list[0].pushSubscription");
    expect(findSecretField({ key: "k", session: 1, tokenCount: 2, id: "x" })).toBeNull();
  });
});

afterAll(() => {});
