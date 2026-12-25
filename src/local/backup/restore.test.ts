import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import {
  createBackup,
  executeRestore,
  getRestoreState,
  inspectBackup,
  planRestore,
  recoverInterruptedRestore,
  RestoreFailedError,
  SimulatedCrash,
  type RestoreMode,
} from "./index";
import { listSnapshots } from "./snapshot-store";
import { subscribeLocalChanges } from "../db/change-bus";
import { occurrenceTaskId } from "../repos/tasks/recurrence-markers";
import { U, dropProfile, dumpOutbox, dumpProfile, freshDb, newProfileId, profileOf, seedAll } from "./test-fixtures";
import type { LocalDb } from "../db/types";

const opened: string[] = [];
afterEach(async () => {
  for (const p of opened.splice(0)) await dropProfile(p);
});
async function open(profile = newProfileId()): Promise<LocalDb> {
  opened.push(profile);
  return freshDb(profile);
}
const info = (db: LocalDb) => ({ id: profileOf(db), mode: "no-account" as const });
const state = async (db: LocalDb) => JSON.stringify([await dumpProfile(db), await dumpOutbox(db)]);
const effective = async (db: LocalDb) => (await db.table("financeTransactions").toArray()).map((r) => r.id as string).sort();

async function backupOf(db: LocalDb) {
  const { blob, manifest } = await createBackup(db, info(db), { newId: () => "backup-aaaa-0001" });
  return { inspection: await inspectBackup(blob), manifest };
}
async function run(db: LocalDb, source: Awaited<ReturnType<typeof backupOf>>, mode: RestoreMode, extra: Parameters<typeof executeRestore>[2] = {}) {
  const plan = await planRestore(db, source.inspection, mode);
  expect(plan.blockers, JSON.stringify(plan.blockers)).toEqual([]);
  return { plan, result: await executeRestore(db, plan, extra) };
}

describe("safety: pre-restore snapshot, journal and rollback", () => {
  async function scenario() {
    const db = await open();
    await seedAll(db);
    const source = await backupOf(db);
    // The live profile then moves on (edits, new rows, a deleted row, new outbox work).
    await db.table("tasks").update(U("task-plain"), { title: "Edited later", rev: 4 });
    await db.table("tasks").put({ id: U("task-later"), rev: 1, updatedAt: 9, title: "Later" });
    await db.table("planBlocks").delete(U("planBlocks-1"));
    await db.table("localFileBlobs").delete(U("blob-file-1"));
    await db.table("localFiles").update(U("file-1"), { name: "renamed.png" });
    await db.table("outbox").add({ opId: "op-later", entityType: "task", entityId: U("task-later"), op: "create", payload: {}, status: "pending", createdAt: 999, attempts: 0 });
    return { db, source };
  }

  it("replace needs an explicit confirmation, keeps a snapshot (Blob + IndexedDB) and restores the backup state", async () => {
    const { db, source } = await scenario();
    const mid = await state(db);
    const plan = await planRestore(db, source.inspection, "replace");
    expect(plan.requiresConfirmation).toBe(true);
    await expect(executeRestore(db, plan)).rejects.toMatchObject({ code: "needs-confirmation" });
    expect(await state(db)).toBe(mid);
    const result = await executeRestore(db, plan, { confirmDestructive: "REPLACE" });
    expect((await db.table("tasks").get(U("task-plain"))).title).toBe("Plain");
    expect(await db.table("tasks").get(U("task-later"))).toBeUndefined();
    expect(await db.table("planBlocks").get(U("planBlocks-1"))).toBeDefined();
    expect((await db.table("outbox").toArray()).map((o) => o.opId)).not.toContain("op-later");
    // snapshot = the state before the restore, both as a Blob and in the separate database
    const snap = await inspectBackup(result.snapshot.blob);
    expect(snap.fatal).toBeUndefined(); // a snapshot is taken even when the live profile is inconsistent (blob deleted above)
    expect(snap.rows.tasks!.map((t) => t.id)).toContain(U("task-later"));
    expect((await listSnapshots(profileOf(db))).map((s) => s.id)).toContain(result.snapshot.id);
    expect((await getRestoreState(db)).state).toBe("idle");
    expect((await getRestoreState(db)).journal).toMatchObject({ state: "completed" });
  });

  it("a failure injected AFTER the writes of EVERY batch rolls the profile back byte-identical", async () => {
    const { db, source } = await scenario();
    const before = await state(db);
    const plan = await planRestore(db, source.inspection, "replace");
    expect(plan.steps.length).toBeGreaterThan(40);
    for (let i = 0; i < plan.steps.length; i++) {
      await expect(
        executeRestore(db, plan, {
          confirmDestructive: "REPLACE",
          faultInjection: {
            afterBatchWrites: (index) => {
              if (index === i) throw new Error(`boom at ${i}`);
            },
          },
        }),
        `batch ${i}`,
      ).rejects.toMatchObject({ code: "restore-failed", rolledBack: true });
      expect(await state(db), `after failure at batch ${i}`).toBe(before);
      expect((await getRestoreState(db)).state).toBe("idle");
    }
  }, 180_000);

  it("a failure injected BEFORE every batch (earlier batches already committed) also rolls back", async () => {
    const { db, source } = await scenario();
    const before = await state(db);
    const plan = await planRestore(db, source.inspection, "replace");
    for (let i = 0; i < plan.steps.length; i++) {
      const err = await executeRestore(db, plan, {
        confirmDestructive: "REPLACE",
        faultInjection: {
          beforeBatch: (index) => {
            if (index === i) throw new Error(`boom before ${i}`);
          },
        },
      }).catch((e) => e);
      expect(err).toBeInstanceOf(RestoreFailedError);
      expect(await state(db), `before batch ${i}`).toBe(before);
    }
  }, 180_000);

  it("a crash (no rollback by the process) leaves 'needs-recovery'; recoverInterruptedRestore restores the snapshot; writes are never silently mixed", async () => {
    const { db, source } = await scenario();
    const before = await state(db);
    const plan = await planRestore(db, source.inspection, "replace");
    await expect(
      executeRestore(db, plan, {
        confirmDestructive: "REPLACE",
        faultInjection: { beforeBatch: (i) => { if (i === 30) throw new SimulatedCrash(); } },
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await state(db)).not.toBe(before); // genuinely half applied
    expect((await getRestoreState(db, 0)).state).toBe("needs-recovery");
    expect((await getRestoreState(db)).state).toBe("in-progress"); // fresh heartbeat: maybe another tab
    // a new restore is refused while the profile is mixed
    await expect(executeRestore(db, plan, { confirmDestructive: "REPLACE" })).rejects.toMatchObject({ code: "restore-not-idle" });
    expect(await recoverInterruptedRestore(db)).toMatchObject({ action: "none" });
    const recovered = await recoverInterruptedRestore(db, { staleAfterMs: 0 });
    expect(recovered.action).toBe("rolled-back");
    expect(await state(db)).toBe(before);
    expect((await getRestoreState(db)).state).toBe("idle");
    expect((await recoverInterruptedRestore(db)).action).toBe("none");
  });

  it("an unrecoverable interruption (snapshot gone) is reported, never hidden", async () => {
    const { db, source } = await scenario();
    const plan = await planRestore(db, source.inspection, "replace");
    await executeRestore(db, plan, {
      confirmDestructive: "REPLACE",
      faultInjection: { beforeBatch: (i) => { if (i === 5) throw new SimulatedCrash(); } },
    }).catch(() => {});
    const { default: Dexie } = await import("dexie");
    await Dexie.delete(`planexa-backup-snapshot-${profileOf(db)}`);
    const r = await recoverInterruptedRestore(db, { staleAfterMs: 0 });
    expect(r.action).toBe("unrecoverable");
    expect((await getRestoreState(db, 0)).state).toBe("needs-recovery");
  });

  it("restored rows announce their tables on the change bus", async () => {
    const profile = newProfileId("bus");
    const db = await open(profile);
    await seedAll(db);
    const source = await backupOf(db);
    await db.table("tasks").clear();
    const seen = new Set<string>();
    const off = subscribeLocalChanges(db.name, (c) => c.tables.forEach((t) => seen.add(t)));
    await run(db, source, "merge");
    off();
    expect(seen.has("tasks")).toBe(true);
    expect(seen.has("financeTransactions") || seen.has("planBlocks") || seen.has("tasks")).toBe(true);
  });
});

describe("merge (same identity)", () => {
  async function pair() {
    const db = await open();
    await seedAll(db);
    const source = await backupOf(db);
    return { db, source };
  }

  it("is idempotent: merging the same backup twice changes nothing the second time", async () => {
    const { db, source } = await pair();
    await db.table("tasks").clear(); // pretend the rows were lost
    const first = await run(db, source, "merge");
    expect(first.plan.tables.tasks!.insert).toBeGreaterThan(0);
    const after = await state(db);
    const again = await planRestore(db, source.inspection, "merge");
    const totals = Object.values(again.tables).reduce((n, c) => n + c.insert + c.update + c.delete, 0);
    expect(totals).toBe(0);
    await run(db, source, "merge");
    expect(await state(db)).toBe(after);
    // outbox rows are NOT restored in merge
    expect(await db.table("outbox").count()).toBe(5);
    expect(again.outbox.restore).toBe(false);
  });

  it("higher rev wins, lower rev is kept, equal rev + different content is a conflict, dirty rows are never overwritten", async () => {
    const { db, source } = await pair();
    // backup has task-plain rev 3. Local variants:
    await db.table("tasks").put({ id: U("task-plain"), title: "Local newer", rev: 5, updatedAt: 9, done: 0, status: "open" });
    await db.table("tasks").put({ id: U("task-master"), title: "Local older", rev: 0, updatedAt: 9, recurrenceSeriesId: U("series-1"), status: "open" });
    await db.table("tasks").put({ id: U("task-occ-1"), title: "Same rev, other text", rev: 1, updatedAt: 1001, status: "open", recurrenceSeriesId: U("series-1"), recurrenceOccurrenceId: `${U("series-1")}@2026-05-01` });
    await db.table("planBlocks").update(U("planBlocks-1"), { rev: 0 }); // older locally but dirty
    await db.table("outbox").add({ opId: "op-dirty", entityType: "plan-block", entityId: U("planBlocks-1"), op: "update", baseRev: 0, payload: {}, status: "pending", createdAt: 1, attempts: 0 });
    const plan = await planRestore(db, source.inspection, "merge");
    const result = await executeRestore(db, plan);
    expect((await db.table("tasks").get(U("task-plain"))).title).toBe("Local newer");
    expect((await db.table("tasks").get(U("task-master"))).rev).toBe(1);
    expect((await db.table("tasks").get(U("task-occ-1"))).title).toBe("Same rev, other text");
    expect((await db.table("planBlocks").get(U("planBlocks-1"))).rev).toBe(0);
    const kinds = Object.fromEntries(plan.conflicts.map((c) => [`${c.table}/${c.id}`, c.kind]));
    expect(kinds[`tasks/${U("task-occ-1")}`]).toBe("same-rev-different-content");
    expect(kinds[`planBlocks/${U("planBlocks-1")}`]).toBe("dirty-local");
    expect(result.conflicts).toBe(plan.conflicts);
  });

  it("a row that turned dirty AFTER the plan is not overwritten", async () => {
    const { db, source } = await pair();
    await db.table("planBlocks").update(U("planBlocks-1"), { rev: 0 });
    const plan = await planRestore(db, source.inspection, "merge");
    expect(plan.tables.planBlocks!.update).toBe(1);
    await db.table("outbox").add({ opId: "op-late", entityType: "plan-block", entityId: U("planBlocks-1"), op: "update", baseRev: 0, payload: {}, status: "pending", createdAt: 1, attempts: 0 });
    const result = await executeRestore(db, plan);
    expect((await db.table("planBlocks").get(U("planBlocks-1"))).rev).toBe(0);
    expect(result.changedSincePlan).toContainEqual({ table: "planBlocks", id: U("planBlocks-1") });
  });

  it("tombstones win only if rev >= row rev (both directions)", async () => {
    const { db, source } = await pair();
    // local tombstone newer than the backup row: the row stays deleted
    await db.table("tasks").delete(U("task-plain"));
    await db.table("tombstones").put({ id: U("task-plain"), entityType: "task", rev: 3, updatedAt: 1 });
    // local tombstone older than the backup row: the row comes back and the tombstone is lifted
    await db.table("tasks").delete(U("task-master"));
    await db.table("tombstones").put({ id: U("task-master"), entityType: "task", rev: 0, updatedAt: 1 });
    // backup tombstone (task-occ-2, rev 2) vs a local row: rev 3 local is newer -> kept; rev 1 -> deleted
    await db.table("tasks").put({ id: U("task-occ-2"), title: "newer local", rev: 3, updatedAt: 1 });
    await executeRestore(db, await planRestore(db, source.inspection, "merge"));
    expect(await db.table("tasks").get(U("task-plain"))).toBeUndefined();
    expect(await db.table("tasks").get(U("task-master"))).toBeDefined();
    expect(await db.table("tombstones").get(U("task-master"))).toBeUndefined();
    expect(await db.table("tasks").get(U("task-occ-2"))).toBeDefined();

    const { db: db2, source: s2 } = await pair();
    await db2.table("tasks").put({ id: U("task-occ-2"), title: "older local", rev: 1, updatedAt: 1 });
    await db2.table("tombstones").delete(U("task-occ-2"));
    await executeRestore(db2, await planRestore(db2, s2.inspection, "merge"));
    expect(await db2.table("tasks").get(U("task-occ-2"))).toBeUndefined();
    expect((await db2.table("tombstones").get(U("task-occ-2"))).rev).toBe(2);
  });

  it("append-only rows with the same id but different content are collisions and the whole finance chain is rejected", async () => {
    const { db, source } = await pair();
    await db.table("financeTxHistory").update(U("tx-reversal"), { amountRial: 1n });
    await db.table("financeTransactions").clear();
    const plan = await planRestore(db, source.inspection, "merge");
    expect(plan.conflicts.some((c) => c.table === "financeTxHistory" && c.id === U("tx-reversal") && c.kind === "append-only-collision")).toBe(true);
    expect(plan.rejected.map((r) => r.id)).toEqual(expect.arrayContaining([U("tx-repl")]));
    await executeRestore(db, plan);
    expect(await db.table("financeTransactions").get(U("tx-repl"))).toBeUndefined(); // chain refused as a whole
    expect(await db.table("financeTransactions").get(U("tx-plain"))).toBeDefined(); // unrelated chain restored
  });

  it("finance: a REVERSED history row removes the stale effective row, so the effect is never counted twice", async () => {
    const profileId = newProfileId("chn");
    const sourceDb = await dbWithProfile(profileId, async (s) => {
      await s.table("financeAccounts").put({ id: U("acct-main"), rev: 1, updatedAt: 1 });
      await seedChainOnly(s);
    });
    const { blob } = await createBackup(sourceDb, info(sourceDb));
    const inspection = await inspectBackup(blob);
    expect(inspection.ok).toBe(true);
    await dropProfile(profileId);
    const target = await open(profileId);
    await target.table("financeAccounts").put({ id: U("acct-main"), rev: 1, updatedAt: 1 });
    await target.table("financeTransactions").put({ id: U("tx-orig"), kind: "expense", amountRial: 2000n, accountId: U("acct-main"), rootId: U("tx-orig"), rev: 1, updatedAt: 1 });
    const plan = await planRestore(target, inspection, "merge");
    expect(plan.financial).toMatchObject({ ok: true, effectiveBefore: 1 });
    await executeRestore(target, plan);
    expect(await effective(target)).toEqual([U("tx-repl")]);
    expect((await target.table("financeTxHistory").toArray()).map((r) => r.id).sort()).toEqual([U("tx-orig"), U("tx-reversal")].sort());
  });

  it("a plan that WOULD double an effect is blocked (two effective rows in one chain)", async () => {
    const profile = newProfileId("dbl");
    const sourceDb = await dbWithProfile(profile, async (s) => {
      await s.table("financeAccounts").put({ id: U("acct-main"), rev: 1, updatedAt: 1 });
      await s.table("financeTransactions").put({ id: U("tx-new"), rootId: "chain-a", accountId: U("acct-main"), rev: 1, updatedAt: 1 });
    });
    const { blob } = await createBackup(sourceDb, info(sourceDb));
    await dropProfile(profile);
    const target = await open(profile);
    await target.table("financeAccounts").put({ id: U("acct-main"), rev: 1, updatedAt: 1 });
    await target.table("financeTransactions").put({ id: U("tx-local"), rootId: "chain-a", accountId: U("acct-main"), rev: 1, updatedAt: 1 });
    const plan = await planRestore(target, await inspectBackup(blob), "merge");
    expect(plan.blockers.map((b) => b.code)).toContain("financial-double-effect");
    expect(plan.financial.introduced).toEqual(["chain:chain-a"]);
    await expect(executeRestore(target, plan)).rejects.toMatchObject({ code: "plan-blocked" });
  });
});

async function seedChainOnly(db: LocalDb) {
  await db.table("financeTransactions").put({ id: U("tx-repl"), kind: "expense", amountRial: 2500n, accountId: U("acct-main"), replacesId: U("tx-orig"), rootId: U("tx-orig"), rev: 1, updatedAt: 2 });
  await db.table("financeTxHistory").bulkPut([
    { id: U("tx-orig"), kind: "expense", amountRial: 2000n, accountId: U("acct-main"), effect: "POSTED", state: "REVERSED", rootId: U("tx-orig"), reversalId: U("tx-reversal"), replacementId: U("tx-repl"), rev: 2, updatedAt: 2 },
    { id: U("tx-reversal"), kind: "expense", amountRial: 2000n, accountId: U("acct-main"), effect: "REVERSAL", state: "POSTED", originalId: U("tx-orig"), rootId: U("tx-orig"), rev: 1, updatedAt: 2 },
  ]);
}
async function dbWithProfile(profile: string, seed: (db: LocalDb) => Promise<void>): Promise<LocalDb> {
  await dropProfile(profile);
  const db = await open(profile);
  await seed(db);
  return db;
}

describe("import-as-new", () => {
  async function imported() {
    const src = await open();
    await seedAll(src);
    const source = await backupOf(src);
    const target = await open(); // a different profile identity
    await seedTargetUnrelated(target);
    const { plan, result } = await run(target, source, "import-as-new");
    return { src, source, target, plan, result };
  }
  async function seedTargetUnrelated(db: LocalDb) {
    await db.table("tasks").put({ id: U("existing-task"), title: "Mine", rev: 1, updatedAt: 1, done: 0 });
    await db.table("notesJournal").put({ id: "2026-02-01", rev: 9, updatedAt: 9, entry: "existing day" });
  }

  it("regenerates ids consistently across relations: occurrences, finance chains, projects/tasks/files; no outbox", async () => {
    const { target, plan } = await imported();
    expect(plan.outbox.restore).toBe(false);
    expect(await target.table("outbox").count()).toBe(0);
    const ids = async (t: string) => (await target.table(t).toArray()).map((r) => r.id as string);
    // nothing kept an old id
    expect(await ids("projects")).not.toContain(U("project-1"));
    expect(await ids("tasks")).toContain(U("existing-task"));

    const [project] = await target.table("projects").toArray();
    const [ptask] = await target.table("projectTasks").toArray();
    expect(ptask.projectId).toBe(project.id);
    expect((await target.table("projectWorkflows").toArray())[0].projectId).toBe(project.id);
    expect((await target.table("projectFields").toArray())[0].projectId).toBe(project.id);

    // recurrence: mapping key, mapping task id, task markers and master all agree
    const [series] = await target.table("taskRecurrences").toArray();
    const master = await target.table("tasks").get(series.taskId);
    expect(master.recurrenceSeriesId).toBe(series.id);
    const mappings = await target.table("taskRecurrenceOccurrences").toArray();
    expect(mappings.map((m) => m.id).sort()).toEqual([`${series.id}@2026-05-01`, `${series.id}@2026-05-02`]);
    const live = mappings.find((m) => m.localDate === "2026-05-01");
    expect(live.seriesId).toBe(series.id);
    expect(live.taskId).toBe(occurrenceTaskId(series.id, "2026-05-01")); // name-based id every device derives
    const occTask = await target.table("tasks").get(live.taskId);
    expect(occTask.recurrenceOccurrenceId).toBe(live.id);
    expect(occTask.recurrenceSeriesId).toBe(series.id);
    const skipped = mappings.find((m) => m.localDate === "2026-05-02");
    expect(await target.table("tasks").get(skipped.taskId)).toBeUndefined();
    expect(await target.table("tombstones").get(skipped.taskId)).toBeDefined(); // the tombstone moved with the mapping

    // finance chain: references rewritten together
    const [account] = await target.table("financeAccounts").toArray();
    const eff = await target.table("financeTransactions").toArray();
    const hist = await target.table("financeTxHistory").toArray();
    expect(eff).toHaveLength(3);
    const repl = eff.find((r) => r.replacesId);
    const orig = hist.find((h) => h.id === repl.replacesId);
    expect(orig.state).toBe("REVERSED");
    expect(orig.replacementId).toBe(repl.id);
    expect(hist.find((h) => h.id === orig.reversalId).originalId).toBe(orig.id);
    expect(repl.rootId).toBe(orig.id);
    expect(eff.every((r) => r.accountId === account.id)).toBe(true);
    expect(typeof repl.amountRial).toBe("bigint");
    expect(eff.map((r) => r.id)).not.toContain(U("tx-plain"));
    // legacy finance tombstone is imported under the new id too
    expect((await target.table("tombstones").toArray()).some((t) => t.entityType === "finance-transaction" && t.id !== U("fin-legacy-deleted"))).toBe(true);

    // files: version blob ids, blob rows, link ids and the bytes
    const files = await target.table("localFiles").toArray();
    const file = files.find((f) => f.ownerType === "project");
    expect(file.ownerId).toBe(project.id);
    const blob = await target.table("localFileBlobs").get(file.versions[0].blobId);
    expect(blob.fileId).toBe(file.id);
    expect(Array.from(new Uint8Array(blob.bytes))).toEqual([1, 2, 3, 4]);
    const link = (await target.table("localTaskFileLinks").toArray())[0];
    expect(link.id).toBe(`${link.taskId}:${link.fileId}`);
    expect(link.fileId).toBe(file.id);
    expect((await target.table("localVoiceCaptures").toArray())[0].fileId).toBe(files.find((f) => f.ownerType === "voice").id);

    // unique-index ids are regenerated too (no ConstraintError / collision with the source's opIds)
    expect((await target.table("timeEntry").toArray())[0].opId).not.toBe(U("op-timeEntry-1"));
    // natural keys: inserted only when absent, existing day untouched
    expect((await target.table("notesJournal").get("2026-02-01")).entry).toBe("existing day");
    expect((await target.table("notesJournal").get("2026-02-02"))).toBeDefined();
  });

  it("importing the same file twice is a no-op the second time (same derived ids), edits made in between are kept", async () => {
    const { target, source } = await imported();
    const after = await state(target);
    const second = await planRestore(target, source.inspection, "import-as-new");
    const changes = Object.values(second.tables).reduce((n, c) => n + c.insert + c.update + c.delete, 0);
    expect(changes).toBe(0);
    await executeRestore(target, second);
    expect(await state(target)).toBe(after);
    // an edit of an imported row is reported as collision, never overwritten
    const [t] = await target.table("projects").toArray();
    await target.table("projects").update(t.id, { name: "Edited after import" });
    const third = await planRestore(target, source.inspection, "import-as-new");
    expect(third.conflicts.some((c) => c.table === "projects" && c.kind === "import-collision")).toBe(true);
    await executeRestore(target, third);
    expect((await target.table("projects").get(t.id)).name).toBe("Edited after import");
  });

  it("restoring finance twice never doubles the effective postings (same profile: chain already present = no-op)", async () => {
    const db = await open();
    await seedAll(db);
    const source = await backupOf(db);
    const effBefore = await effective(db);
    const histBefore = (await db.table("financeTxHistory").toArray()).length;
    const plan = await planRestore(db, source.inspection, "import-as-new");
    expect(plan.blockers).toEqual([]);
    for (const t of ["financeTransactions", "financeTxHistory", "financeAccounts"]) {
      expect(plan.tables[t]!.insert, t).toBe(0);
      expect(plan.tables[t]!.noop, t).toBeGreaterThan(0);
    }
    expect(plan.tables.tasks!.insert).toBeGreaterThan(0); // everything else is imported as copies (that is what the mode means)
    await executeRestore(db, plan);
    await run(db, source, "import-as-new");
    expect(await effective(db)).toEqual(effBefore);
    expect((await db.table("financeTxHistory").toArray()).length).toBe(histBefore);
    expect(plan.financial.ok).toBe(true);
  });

  it("finance ids that collide with different content are flagged and not imported; a partly present chain is refused", async () => {
    const db = await open();
    await seedAll(db);
    const source = await backupOf(db);
    await db.table("financeTxHistory").update(U("tx-reversal"), { amountRial: 5n });
    await db.table("financeTxHistory").delete(U("tx-del-rev")); // another chain only partly present
    const plan = await planRestore(db, source.inspection, "import-as-new");
    expect(plan.conflicts.some((c) => c.table === "financeTxHistory" && c.id === U("tx-reversal") && c.kind === "finance-chain")).toBe(true);
    expect(plan.rejected.map((r) => r.id)).toEqual(expect.arrayContaining([U("tx-repl"), U("tx-orig"), U("tx-del-orig"), U("tx-del-rev")]));
    expect(plan.tables.financeTransactions!.insert).toBe(0);
    await executeRestore(db, plan);
    expect((await db.table("financeTransactions").toArray()).map((r) => r.id).sort()).toEqual([U("tx-plain"), U("tx-repl"), U("tx-undo")].sort());
  });

  it("reports which imported entities carried pending work, and hands the sync phase an emitOutbox hook", async () => {
    const src = await open();
    await seedAll(src);
    const source = await backupOf(src);
    const target = await open();
    const plan = await planRestore(target, source.inspection, "import-as-new");
    expect(plan.dirtyCarry.map((d) => d.table)).toEqual(expect.arrayContaining(["tasks", "financeTransactions", "financeAccounts"]));
    const calls: string[] = [];
    await executeRestore(target, plan, {
      emitOutbox: ({ table, row, kind, carriedPending }) => {
        if (table !== "projects") return null;
        calls.push(`${kind}:${carriedPending}`);
        return { entityType: "project", entityId: String(row.id), op: "create", payload: { id: row.id } };
      },
    });
    expect(calls).toEqual(["insert:false"]);
    const ops = await target.table("outbox").toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ entityType: "project", status: "pending", attempts: 0 });
  });
});

describe("empty-profile double restore", () => {
  it("a second restore of the same file is refused (profile no longer empty) and the first changed nothing else", async () => {
    const profile = newProfileId("dbl2");
    const db = await dbWithProfile(profile, async (d) => void (await seedAll(d)));
    const source = await backupOf(db);
    await dropProfile(profile);
    const fresh = await open(profile);
    await run(fresh, source, "empty-profile");
    const after = await state(fresh);
    const again = await planRestore(fresh, source.inspection, "empty-profile");
    expect(again.blockers.map((b) => b.code)).toContain("profile-not-empty");
    expect(await state(fresh)).toBe(after);
  });
});

describe("import-as-new: finance reversed since the backup, constant ids, free text", () => {
  it("a posting that was deleted/corrected after the backup (now in the history) is never re-applied by importing the old backup", async () => {
    const db = await open();
    await seedAll(db);
    const source = await backupOf(db);
    // tx-plain is reversed locally: effective row gone, REVERSED original + REVERSAL entry in the history
    await db.table("financeTransactions").delete(U("tx-plain"));
    await db.table("financeTxHistory").bulkPut([
      { id: U("tx-plain"), kind: "expense", amountRial: 1000n, accountId: U("acct-main"), effect: "POSTED", state: "REVERSED", rootId: U("tx-plain"), reversalId: U("tx-plain-rev"), replacementId: null, rev: 2, updatedAt: 9 },
      { id: U("tx-plain-rev"), kind: "expense", amountRial: 1000n, accountId: U("acct-main"), effect: "REVERSAL", state: "POSTED", originalId: U("tx-plain"), rootId: U("tx-plain"), rev: 1, updatedAt: 9 },
    ]);
    const effBefore = await effective(db);
    const plan = await planRestore(db, source.inspection, "import-as-new");
    expect(plan.rejected.map((r) => r.id)).toContain(U("tx-plain"));
    expect(plan.tables.financeTransactions!.insert).toBe(0);
    await executeRestore(db, plan);
    expect(await effective(db)).toEqual(effBefore);
    // a legacy local finance tombstone blocks the same way
    const db2 = await open();
    await seedAll(db2);
    const s2 = await backupOf(db2);
    await db2.table("financeTransactions").delete(U("tx-plain"));
    await db2.table("tombstones").put({ id: U("tx-plain"), entityType: "finance-transaction", rev: 2, updatedAt: 9 });
    const p2 = await planRestore(db2, s2.inspection, "import-as-new");
    expect(p2.rejected.map((r) => r.id)).toContain(U("tx-plain"));
    expect(p2.tables.financeTransactions!.insert).toBe(0);
  });

  it("constant (non-UUID) ids are kept, never rewritten inside free text, and never duplicated", async () => {
    const src = await open();
    await seedAll(src);
    await src.table("financeCategories").put({ id: "cat-groceries", name: "Groceries", position: 1, rev: 1, updatedAt: 1 });
    await src.table("notesNotes").put({ id: U("note-1"), body: `see cat-groceries and ${U("task-plain")} and ${U("task-master")}`, rev: 1, updatedAt: 1 });
    const source = await backupOf(src);
    const target = await open();
    await run(target, source, "import-as-new");
    expect((await target.table("financeCategories").get("cat-groceries")).name).toBe("Groceries");
    const [note] = (await target.table("notesNotes").toArray()).filter((n) => String(n.body).includes("cat-groceries"));
    expect(note.id).not.toBe(U("note-1"));
    expect(note.body).toContain("see cat-groceries and ");
    expect(note.body).not.toContain(U("task-plain")); // a mapped id inside text follows its row
    const second = await planRestore(target, source.inspection, "import-as-new");
    expect(second.tables.financeCategories!.insert).toBe(0);
  });
});

describe("two tabs: takeover of a running restore", () => {
  it("recovery from another tab (force) rolls back; the running restore stops without writing again; the profile equals the state before", async () => {
    const db = await open();
    await seedAll(db);
    const source = await backupOf(db);
    await db.table("tasks").put({ id: U("task-later"), rev: 1, updatedAt: 9, title: "Later" });
    const before = await state(db);
    const plan = await planRestore(db, source.inspection, "replace");
    const err = await executeRestore(db, plan, {
      confirmDestructive: "REPLACE",
      faultInjection: {
        beforeBatch: async (i) => {
          if (i === 12) expect((await recoverInterruptedRestore(db, { force: true, staleAfterMs: 0 })).action).toBe("rolled-back");
        },
      },
    }).catch((e) => e);
    expect(err).toMatchObject({ code: "restore-taken-over" });
    expect(await state(db)).toBe(before);
    expect((await getRestoreState(db)).journal).toMatchObject({ state: "rolled-back" });
    expect((await getRestoreState(db)).state).toBe("idle");
  });
});
