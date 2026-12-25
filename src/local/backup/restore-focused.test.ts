import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, describe, expect, it } from "vitest";
import { createBackup, deleteSnapshots, estimateBackup, executeRestore, inspectBackup, listDirtyCarry, planRestore, snapshotDbName } from "./index";
import { U, dropProfile, dumpProfile, freshDb, newProfileId, profileOf, seedAll } from "./test-fixtures";
import type { LocalDb } from "../db/types";

const opened: string[] = [];
afterEach(async () => {
  for (const p of opened.splice(0)) {
    await dropProfile(p);
    await Dexie.delete(snapshotDbName(p));
  }
});
async function open(profile = newProfileId()): Promise<LocalDb> {
  opened.push(profile);
  return freshDb(profile);
}
const info = (db: LocalDb) => ({ id: profileOf(db), mode: "no-account" as const });
async function backupOf(db: LocalDb) {
  const { blob } = await createBackup(db, info(db), { newId: () => "backup-focused-1" });
  return inspectBackup(blob);
}
/** Sum of effective postings (the "financial effect"): history rows never count. */
async function effectiveTotal(db: LocalDb): Promise<bigint> {
  return (await db.table("financeTransactions").toArray()).reduce((n, r) => n + (r.amountRial as bigint), 0n);
}
const ids = async (db: LocalDb, t: string) => (await db.table(t).toArray()).map((r) => r.id as string).sort();

describe("durable dirty-carry (merge / import-as-new)", () => {
  it("import-as-new writes one row per restored entity with unsent work, in the batch of the entity, without payload text; re-import changes nothing", async () => {
    const src = await open();
    await seedAll(src);
    const inspection = await backupOf(src);
    const target = await open();
    const plan = await planRestore(target, inspection, "import-as-new");
    const result = await executeRestore(target, plan);
    const rows = (await listDirtyCarry(target)).filter((r) => r.restoreId === result.restoreId);
    expect(rows.length).toBe(plan.dirtyCarry.length);
    const task = rows.find((r) => r.originalId === U("task-plain"))!;
    expect(task).toMatchObject({ table: "tasks", mode: "import-as-new", backupId: "backup-focused-1", restoreId: result.restoreId, backupRev: 3 });
    expect(task.entityId).not.toBe(U("task-plain"));
    expect(task.id).toBe(`tasks:${task.entityId}`);
    expect(await target.table("tasks").get(task.entityId)).toBeDefined();
    expect(task.outboxOpIds).toEqual([
      { opId: "op-1", entityType: "task", op: "create", status: "pending" },
      { opId: "op-2", entityType: "task", op: "update", status: "pending", baseRev: 2 },
    ]);
    expect(JSON.stringify(rows)).not.toContain("payload");
    const fin = rows.find((r) => r.originalId === U("tx-plain"))!;
    expect(fin.outboxOpIds[0]).toMatchObject({ status: "sending" });
    // confirmed work is NOT unsent work
    expect(rows.some((r) => r.originalId === U("tx-repl"))).toBe(false);
    expect(await target.table("outbox").count()).toBe(0);
    // idempotent
    const before = JSON.stringify(await listDirtyCarry(target));
    await executeRestore(target, await planRestore(target, inspection, "import-as-new"));
    expect(JSON.stringify(await listDirtyCarry(target))).toBe(before);
  });

  it("merge: only entities that were actually restored get a mark; a later backup keeps the information", async () => {
    const db = await open();
    await seedAll(db);
    const inspection = await backupOf(db);
    await db.table("tasks").delete(U("task-plain")); // lost locally -> restored by merge
    await db.table("tasks").update(U("task-master"), { rev: 7 }); // local newer -> not restored
    const result = await executeRestore(db, await planRestore(db, inspection, "merge"));
    const rows = await listDirtyCarry(db);
    expect(rows.map((r) => r.entityId)).toContain(U("task-plain"));
    expect(rows.find((r) => r.entityId === U("task-plain"))).toMatchObject({ originalId: U("task-plain"), mode: "merge", restoreId: result.restoreId });
    expect(rows.filter((r) => r.table === "tasks" && r.entityId === U("task-master"))).toHaveLength(0);
    const later = await inspectBackup((await createBackup(db, info(db))).blob);
    expect(later.rows.backupDirtyCarry!.map((r) => r.id)).toContain(`tasks:${U("task-plain")}`);
  });

  it("a restore that rolls back leaves no carry rows", async () => {
    const db = await open();
    await seedAll(db);
    const inspection = await backupOf(db);
    await db.table("tasks").delete(U("task-plain"));
    const before = JSON.stringify(await listDirtyCarry(db));
    const plan = await planRestore(db, inspection, "merge");
    await expect(executeRestore(db, plan, { faultInjection: { afterBatchWrites: (i, s) => { if (s.table === "tasks") throw new Error(`boom ${i}`); } } })).rejects.toMatchObject({ rolledBack: true });
    expect(JSON.stringify(await listDirtyCarry(db))).toBe(before);
  });
});

describe("estimateBackup", () => {
  it("reports counts per family, bytes, exclusions and writes nothing", async () => {
    const db = await open();
    await seedAll(db);
    const before = JSON.stringify(await dumpProfile(db));
    const e = await estimateBackup(db);
    expect(JSON.stringify(await dumpProfile(db))).toBe(before);
    expect(e.counts.tasks).toBe(3);
    expect(e.families.finance).toBeGreaterThan(5);
    expect(e.families.projects).toBeGreaterThan(0);
    expect(e.blobCount).toBe(2);
    expect(e.blobBytes).toBe(7);
    expect(e.estimatedBytes).toBeGreaterThan(e.blobBytes);
    expect(e.level).toBe("ok");
    const tables = e.excluded.filter((x) => x.kind === "table").map((x) => x.table);
    expect(tables).toEqual(expect.arrayContaining(["drafts", "meta", "habitReminderFires", "focusMeta", "settingsNotifications"]));
    expect(e.excluded.some((x) => x.kind === "secrets")).toBe(true);
    expect(e.memoryNote).toMatch(/memory/);
    // the real backup is not smaller than blobs + a plausible row estimate
    const real = (await createBackup(db, info(db))).report.sizeBytes;
    expect(real).toBeGreaterThan(e.blobBytes);
    expect(Math.abs(real - e.estimatedBytes) / real).toBeLessThan(0.6);
  });

  it("lists synced files as excluded when the toggle is off", async () => {
    const db = await open();
    await seedAll(db);
    await db.table("localFiles").update(U("file-1"), { syncState: "synced" });
    const off = await estimateBackup(db, { includeSyncedFiles: false });
    expect(off.blobsOmitted).toBe(1);
    expect(off.excluded.find((x) => x.kind === "synced-file-bytes")).toMatchObject({ count: 1, bytes: 4 });
    expect((await estimateBackup(db, { includeSyncedFiles: true })).blobsOmitted).toBe(0);
  });

  it("warns above the soft threshold and createBackup refuses above the hard ceiling with a precise message", async () => {
    const db = await open();
    await seedAll(db);
    const warn = await estimateBackup(db, { warnBytes: 1000 });
    expect(warn.level).toBe("warn");
    expect(warn.message).toMatch(/built in memory/);
    const blocked = await estimateBackup(db, { warnBytes: 10, maxBytes: 1000 });
    expect(blocked.level).toBe("blocked");
    expect(blocked.message).toMatch(/limit this version can build in memory/);
    await expect(createBackup(db, info(db), { maxBytes: 1000 })).rejects.toMatchObject({ code: "too-large" });
  });
});

describe("remove device data deletes the restore snapshots", () => {
  it("deleteSnapshots removes planexa-backup-snapshot-<profile> after a restore created one; a second call is harmless", async () => {
    const db = await open();
    await seedAll(db);
    const inspection = await backupOf(db);
    await executeRestore(db, await planRestore(db, inspection, "replace"), { confirmDestructive: "REPLACE" });
    const name = snapshotDbName(profileOf(db));
    expect(await Dexie.exists(name)).toBe(true);
    await deleteSnapshots(profileOf(db));
    expect(await Dexie.exists(name)).toBe(false);
    await deleteSnapshots(profileOf(db));
  });

  it("says so (throws) when another tab keeps the snapshot database open", async () => {
    const db = await open();
    await seedAll(db);
    await executeRestore(db, await planRestore(db, await backupOf(db), "replace"), { confirmDestructive: "REPLACE" });
    const name = snapshotDbName(profileOf(db));
    const handle = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name);
      req.onsuccess = () => resolve(req.result); // no onversionchange handler: never closes
      req.onerror = () => reject(req.error);
    });
    await expect(deleteSnapshots(profileOf(db))).rejects.toMatchObject({ code: "snapshot-delete-blocked" });
    handle.close();
    await deleteSnapshots(profileOf(db));
    expect(await Dexie.exists(name)).toBe(false);
  });
});

describe("finance chains, recurrence mappings, files and outbox through merge and import-as-new", () => {
  /** A same-identity profile whose live state is an OLDER view of the backup's chains. */
  async function sameIdentityPair() {
    const profile = newProfileId("foc");
    const srcDb = await open(profile);
    await seedAll(srcDb);
    const inspection = await backupOf(srcDb);
    const sourceTotal = await effectiveTotal(srcDb);
    const sourceEffective = await ids(srcDb, "financeTransactions");
    await dropProfile(profile);
    const local = await open(profile);
    return { local, inspection, sourceTotal, sourceEffective };
  }

  it("merge: delete / correct / Undo history in the backup over a partially present local chain applies each effect once", async () => {
    const { local, inspection, sourceTotal, sourceEffective } = await sameIdentityPair();
    // Local still has the originals as effective postings (older state) plus the plain one.
    await local.table("financeAccounts").put({ id: U("acct-main"), rev: 1, updatedAt: 1 });
    await local.table("financeTransactions").bulkPut([
      { id: U("tx-orig"), kind: "expense", amountRial: 2000n, accountId: U("acct-main"), rootId: U("tx-orig"), rev: 1, updatedAt: 1 },
      { id: U("tx-del-orig"), kind: "expense", amountRial: 700n, accountId: U("acct-main"), rootId: U("tx-del-orig"), rev: 1, updatedAt: 1 },
    ]);
    const plan = await planRestore(local, inspection, "merge");
    expect(plan.blockers, JSON.stringify(plan.blockers)).toEqual([]);
    expect(plan.financial.ok).toBe(true);
    await executeRestore(local, plan);
    expect(await ids(local, "financeTransactions")).toEqual(sourceEffective);
    expect(await effectiveTotal(local)).toBe(sourceTotal);
    expect(await ids(local, "financeTxHistory")).toEqual([U("tx-orig"), U("tx-reversal"), U("tx-del-orig"), U("tx-del-rev")].sort());
    // run again: nothing changes, totals stay
    const again = await planRestore(local, inspection, "merge");
    expect(Object.values(again.tables).reduce((n, c) => n + c.insert + c.update + c.delete, 0)).toBe(0);
    await executeRestore(local, again);
    expect(await effectiveTotal(local)).toBe(sourceTotal);
    // the outbox of the backup is not restored by merge; the unsent work is remembered instead
    expect(await local.table("outbox").count()).toBe(0);
    expect((await listDirtyCarry(local)).some((r) => r.originalId === U("tx-plain"))).toBe(true);
  });

  it("merge: recurring series with a skipped occurrence keeps the mapping row and the tombstone, and never resurrects the skipped task", async () => {
    const { local, inspection } = await sameIdentityPair();
    await local.table("tasks").put({ id: U("task-occ-2"), title: "old local copy", rev: 1, updatedAt: 1 }); // tombstone rev 2 in the backup deletes it
    await executeRestore(local, await planRestore(local, inspection, "merge"));
    expect(await local.table("tasks").get(U("task-occ-2"))).toBeUndefined();
    expect((await local.table("tombstones").get(U("task-occ-2"))).rev).toBe(2);
    const mappings = await local.table("taskRecurrenceOccurrences").toArray();
    expect(mappings.map((m) => m.state).sort()).toEqual(["open", "skipped"]);
    expect((await local.table("taskRecurrences").get(U("series-1"))).exceptions).toHaveLength(1);
    expect((await local.table("tasks").get(U("task-occ-1"))).recurrenceOccurrenceId).toBe(`${U("series-1")}@2026-05-01`);
  });

  it("import-as-new into another profile: same financial effect once, relations preserved, files and carry rows written, outbox absent", async () => {
    const src = await open();
    await seedAll(src);
    const inspection = await backupOf(src);
    const total = await effectiveTotal(src);
    const target = await open();
    await executeRestore(target, await planRestore(target, inspection, "import-as-new"));
    expect(await effectiveTotal(target)).toBe(total);
    const eff = await target.table("financeTransactions").toArray();
    const hist = await target.table("financeTxHistory").toArray();
    const histIds = new Set(hist.map((h) => h.id));
    // every replacement/undo points at imported history, every history chain is closed
    for (const r of eff.filter((x) => x.replacesId || x.restoredFromId)) expect(histIds.has(r.replacesId ?? r.restoredFromId)).toBe(true);
    for (const h of hist.filter((x) => x.state === "REVERSED")) expect(histIds.has(h.reversalId)).toBe(true);
    // a second import (same file) does not apply anything again
    await executeRestore(target, await planRestore(target, inspection, "import-as-new"));
    expect(await effectiveTotal(target)).toBe(total);
    expect((await target.table("financeTxHistory").count())).toBe(hist.length);
    // files + voice bytes survive, links point to the new ids
    const files = await target.table("localFiles").toArray();
    for (const f of files) for (const v of f.versions) expect((await target.table("localFileBlobs").get(v.blobId)).fileId).toBe(f.id);
    expect(await target.table("outbox").count()).toBe(0);
    const carry = (await listDirtyCarry(target)).filter((c) => c.restoreId);
    expect(carry.length).toBeGreaterThan(2);
    for (const c of carry) expect(await target.table(c.table).get(c.entityId)).toBeDefined();
  });
});
