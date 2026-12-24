import "fake-indexeddb/auto";
import Dexie from "dexie";
import { describe, expect, it } from "vitest";
import { dbNameFor, MIGRATIONS, openLocalDb, SCHEMA_VERSION } from "./index";

// Contract for every later phase (P14–P16): these rules run over whatever migrations are registered, so a lane that
// appends vN is checked without writing a new test.
describe("migration registry contract", () => {
  it("versions are unique, ascending, start at 1 and SCHEMA_VERSION is the highest", () => {
    const versions = MIGRATIONS.map((m) => m.version);
    expect(versions[0]).toBe(1);
    expect(new Set(versions).size).toBe(versions.length);
    expect([...versions].sort((a, b) => a - b)).toEqual(versions);
    expect(SCHEMA_VERSION).toBe(Math.max(...versions));
  });

  it("a migration only declares its own tables; a table is removed only with an explicit null", () => {
    const seen = new Set<string>();
    for (const m of MIGRATIONS) {
      for (const [table, schema] of Object.entries(m.stores)) {
        if (schema === null) {
          expect(seen.has(table), `v${m.version} drops unknown table ${table}`).toBe(true);
          seen.delete(table);
        } else seen.add(table);
      }
    }
  });

  it("core tables of v1 are never removed (tasks, outbox, drafts, meta, tombstones)", () => {
    const removed = MIGRATIONS.flatMap((m) => Object.entries(m.stores).filter(([, s]) => s === null).map(([t]) => t));
    for (const core of ["tasks", "outbox", "drafts", "meta", "tombstones"]) expect(removed).not.toContain(core);
  });

  it("every upgrade path N -> latest keeps every pre-existing row byte-for-byte", async () => {
    for (const from of MIGRATIONS.map((m) => m.version)) {
      const profile = `acct-contract-from-${from}`;
      // A database exactly as release N left it, written with raw Dexie.
      const old = new Dexie(dbNameFor(profile));
      for (const m of MIGRATIONS.filter((x) => x.version <= from)) old.version(m.version).stores(m.stores);
      await old.open();
      const task = { id: `t-${from}`, rev: 1, updatedAt: 1, title: "kept", date: null, done: 0 };
      await old.table("tasks").put(task);
      await old.table("outbox").add({ opId: `op-${from}`, entityType: "task", entityId: task.id, op: "create", payload: { id: task.id }, status: "pending", createdAt: 1, attempts: 0 });
      await old.table("drafts").put({ key: "d", value: { x: from }, updatedAt: 1 });
      old.close();

      const db = await openLocalDb(profile);
      expect(await db.table("tasks").get(task.id)).toEqual(task);
      expect((await db.table("outbox").toArray()).map((o) => [o.opId, o.status])).toEqual([[`op-${from}`, "pending"]]);
      expect((await db.table("drafts").get("d"))?.value).toEqual({ x: from });
    }
  });
});
