import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { createBackup, executeRestore, FORMAT_VERSION, inspectBackup, planRestore } from "./index";
import { readBlob, sha256Hex } from "./codec";
import { buildZip, openZip } from "./zip";
import { TABLE_POLICY } from "./policy";
import { U, dropProfile, dumpOutbox, dumpProfile, freshDb, newProfileId, profileOf, seedAll } from "./test-fixtures";
import type { LocalDb } from "../db/types";
import { openLocalDb } from "../db";

const opened: string[] = [];
afterEach(async () => {
  for (const p of opened.splice(0)) await dropProfile(p);
});
async function open(profile = newProfileId()): Promise<LocalDb> {
  opened.push(profile);
  return freshDb(profile);
}
const asBlob = (b: Uint8Array) => new Blob([b as BlobPart]);
const info = (db: LocalDb) => ({ id: profileOf(db), mode: "no-account" as const });

/** Rebuilds a backup after `edit` changed its entries (keeps everything else byte for byte). */
async function tamper(file: Blob, edit: (files: Map<string, Uint8Array>) => void): Promise<Blob> {
  const zip = await openZip(file);
  const files = new Map<string, Uint8Array>();
  for (const e of zip.entries) files.set(e.name, await zip.read(e.name));
  edit(files);
  return buildZip([...files].map(([name, data]) => ({ name, data })));
}
const json = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b));
const bin = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

describe("createBackup", () => {
  it("the seed covers EVERY included table (so every family is exercised)", async () => {
    const db = await open();
    await seedAll(db);
    for (const [t, p] of Object.entries(TABLE_POLICY)) {
      if (p.class !== "include") continue;
      expect(await db.table(t).count(), t).toBeGreaterThan(0);
    }
  });

  it("writes a deterministic container with manifest, per-table ndjson, blobs and the pending/confirmed split", async () => {
    const db = await open();
    await seedAll(db);
    const opts = { now: () => 5000, newId: () => "backup-id-0001", appBuild: "test-build" };
    const a = await createBackup(db, info(db), opts);
    const b = await createBackup(db, info(db), opts);
    expect(Array.from(await readBlob(a.blob))).toEqual(Array.from(await readBlob(b.blob)));
    const m = a.manifest;
    expect(m.formatVersion).toBe(FORMAT_VERSION);
    expect(m.appBuild).toBe("test-build");
    expect(m.profile.profileId).not.toContain(profileOf(db));
    expect(Object.keys(m.entities).sort()).toEqual(Object.entries(TABLE_POLICY).filter(([, p]) => p.class === "include").map(([t]) => t).sort());
    expect(m.outboxCount).toBe(5);
    expect(m.pendingVsConfirmed).toEqual({ pending: 2, sending: 1, failed: 1, confirmed: 1 });
    expect(m.blobs.map((x) => x.id)).toEqual([U("blob-file-1"), U("blob-voice-1")]);
    expect(m.blobs[0]).toMatchObject({ size: 4, mime: "image/png" });
    expect((m.includes as { journalAndMood: boolean }).journalAndMood).toBe(true);
    const excluded = a.manifest.missing.filter((x) => x.kind === "table").map((x) => x.table);
    expect(excluded).toEqual(expect.arrayContaining(["meta", "drafts", "habitReminderFires", "focusMeta", "settingsNotifications", "settingsNotificationPrefs"]));
  });

  it("never exports credentials, drafts or device-local rows (bytes searched)", async () => {
    const db = await open();
    await seedAll(db);
    const { blob } = await createBackup(db, info(db));
    const zip = await openZip(blob);
    let all = "";
    for (const e of zip.entries) if (!e.name.startsWith("blobs/")) all += new TextDecoder().decode(await zip.read(e.name));
    for (const secret of ["SECRET-META-TOKEN", "SECRET-CURSOR", "SECRET-DRAFT-TEXT", "SECRET-PUSH", "authToken", "pushSubscription"]) expect(all).not.toContain(secret);
    expect(zip.entries.map((e) => e.name)).not.toContain("data/meta.ndjson");
    expect(zip.entries.map((e) => e.name)).not.toContain("data/drafts.ndjson");
  });

  it("refuses to export a row with a credential-looking field instead of leaking it", async () => {
    const db = await open();
    await db.table("tasks").put({ id: "bad-task", rev: 1, updatedAt: 1, extra: { accessToken: "x" } });
    await expect(createBackup(db, info(db))).rejects.toMatchObject({ code: "secret-field" });
  });

  it("includeSyncedFiles=false leaves out only bytes of synced files (voice and unsynced stay) and lists them as missing", async () => {
    const db = await open();
    await seedAll(db);
    await db.table("localFiles").update(U("file-1"), { syncState: "synced" });
    await db.table("localFiles").update(U("file-voice-1"), { syncState: "synced" }); // voice is never skipped
    const small = await createBackup(db, info(db), { includeSyncedFiles: false });
    expect(small.manifest.blobs.map((b) => b.id)).toEqual([U("blob-voice-1")]);
    expect(small.report.blobsOmitted).toBe(1);
    expect(small.manifest.missing.find((x) => x.kind === "synced-file-bytes")).toMatchObject({ ids: [U("blob-file-1")], count: 1 });
    const full = await createBackup(db, info(db), { includeSyncedFiles: true });
    expect(full.manifest.blobs).toHaveLength(2);
    expect(full.report.sizeBytes).toBeGreaterThan(small.report.sizeBytes);
    // the reduced file is still a consistent backup
    const inspection = await inspectBackup(small.blob);
    expect(inspection.ok).toBe(true);
    expect(inspection.omittedBlobIds.has(U("blob-file-1"))).toBe(true);
  });

  it("reports progress", async () => {
    const db = await open();
    const phases = new Set<string>();
    await createBackup(db, info(db), { onProgress: (p) => phases.add(p.phase) });
    expect([...phases]).toEqual(["reading", "encoding", "packing", "done"]);
  });
});

describe("inspectBackup", () => {
  async function good() {
    const db = await open();
    await seedAll(db);
    const created = await createBackup(db, info(db), { newId: () => "backup-id-0002" });
    return { db, ...created };
  }

  it("accepts a valid backup and reads every table back (row-for-row)", async () => {
    const { blob, manifest } = await good();
    const inspection = await inspectBackup(blob);
    expect(inspection.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(inspection.ok).toBe(true);
    for (const [t, e] of Object.entries(manifest.entities)) expect(inspection.rows[t]).toHaveLength(e.count);
    expect(typeof inspection.rows.financeTransactions!.find((r) => r.id === U("tx-plain"))!.amountRial).toBe("bigint");
  });

  it("rejects garbage, an empty file and a truncated archive without throwing", async () => {
    const { blob } = await good();
    for (const bad of [new Blob(["definitely not a backup"]), new Blob([]), blob.slice(0, Math.floor(blob.size / 2)), blob.slice(0, blob.size - 5)]) {
      const r = await inspectBackup(bad);
      expect(r.ok).toBe(false);
      expect(r.fatal).toBeDefined();
    }
  });

  it("detects a modified data file (sha256) even when the zip CRC is valid", async () => {
    const { blob } = await good();
    const edited = await tamper(blob, (files) => {
      const f = files.get("data/tasks.ndjson")!;
      files.set("data/tasks.ndjson", new TextEncoder().encode(new TextDecoder().decode(f).replace("Plain", "Edited")));
    });
    const r = await inspectBackup(edited);
    expect(r.fatal?.code).toBe("bad-sha256");
  });

  it("detects a flipped byte (CRC), a bad blob sha, a row-count mismatch and unlisted/missing entries", async () => {
    const { blob } = await good();
    const raw = await readBlob(blob);
    const at = new TextDecoder().decode(raw).indexOf("Series master");
    const flipped = raw.slice();
    flipped[at] = flipped[at]! ^ 0x20;
    expect((await inspectBackup(asBlob(flipped))).fatal?.code).toBe("zip-crc");

    const badBlob = await tamper(blob, (f) => f.set(`blobs/${U("blob-file-1")}`, new Uint8Array([1, 2, 3, 5])));
    expect((await inspectBackup(badBlob)).fatal?.code).toBe("bad-sha256");

    const badCount = await tamper(blob, (f) => {
      const m = json(f.get("manifest.json")!);
      m.entities.tasks.count = 99;
      f.set("manifest.json", bin(m));
    });
    expect((await inspectBackup(badCount)).fatal?.code).toBe("count-mismatch");

    const extra = await tamper(blob, (f) => f.set("data/extra.txt", new Uint8Array([1])));
    expect((await inspectBackup(extra)).fatal?.code).toBe("unlisted-entry");
    const lost = await tamper(blob, (f) => f.delete("data/tasks.ndjson"));
    expect((await inspectBackup(lost)).fatal?.code).toBe("zip-missing");
  });

  it("rejects a NEWER format before reading any data, and a plan from it writes nothing", async () => {
    const { blob } = await good();
    const target = await open();
    const before = JSON.stringify([await dumpProfile(target), await dumpOutbox(target), await target.table("backupJournal").toArray()]);
    const newer = await tamper(blob, (f) => {
      const m = json(f.get("manifest.json")!);
      m.formatVersion = FORMAT_VERSION + 1;
      f.set("manifest.json", bin(m));
      f.set("data/tasks.ndjson", new Uint8Array([123, 123])); // garbage that must never be parsed
    });
    const r = await inspectBackup(newer);
    expect(r.fatal?.code).toBe("format-too-new");
    const plan = await planRestore(target, r, "import-as-new");
    expect(plan.executable).toBe(false);
    await expect(executeRestore(target, plan)).rejects.toMatchObject({ code: "plan-blocked" });
    expect(JSON.stringify([await dumpProfile(target), await dumpOutbox(target), await target.table("backupJournal").toArray()])).toBe(before);
  });

  it("rejects a backup from a newer database schema", async () => {
    const { blob } = await good();
    const f = await tamper(blob, (files) => {
      const m = json(files.get("manifest.json")!);
      m.dbSchemaVersion = 999;
      files.set("manifest.json", bin(m));
    });
    expect((await inspectBackup(f)).fatal?.code).toBe("schema-too-new");
  });

  it("migrates an older format forward through the chain (and records it)", async () => {
    const { blob } = await good();
    const r = await inspectBackup(blob, {
      supportedFormatVersion: 2,
      migrations: [
        {
          from: 1,
          to: 2,
          migrate: (doc) => ({
            manifest: { ...doc.manifest, formatVersion: 2 },
            rows: { ...doc.rows, tasks: (doc.rows.tasks as Array<Record<string, unknown>>).map((t) => ({ ...t, title: `${String(t.title)} (migrated)` })) },
          }),
        },
      ],
    });
    expect(r.ok).toBe(true);
    expect(r.migratedFromFormat).toBe(1);
    expect(r.manifest!.formatVersion).toBe(2);
    expect(r.rows.tasks!.find((t) => t.id === U("task-plain"))!.title).toBe("Plain (migrated)");
    // no chain registered for 1 -> 2: refused, not guessed
    expect((await inspectBackup(blob, { supportedFormatVersion: 2, migrations: [] })).fatal?.code).toBe("format-unsupported");
  });

  it("rejects unknown and forbidden tables", async () => {
    const { blob } = await good();
    for (const [table, code] of [["bogusTable", "unknown-table"], ["drafts", "forbidden-table"], ["meta", "forbidden-table"]] as const) {
      const f = await tamper(blob, (files) => {
        const data = new TextEncoder().encode('{"key":"k"}\n');
        const m = json(files.get("manifest.json")!);
        m.entities[table] = { count: 1, file: `data/${table}.ndjson`, sha256: "0".repeat(64) };
        files.set("manifest.json", bin(m));
        files.set(`data/${table}.ndjson`, data);
      });
      expect((await inspectBackup(f)).fatal?.code, table).toBe(code);
    }
  });

  it("flags rows that break the light structural schemas", async () => {
    const { blob } = await good();
    const zip = await openZip(blob);
    const files = new Map<string, Uint8Array>();
    for (const e of zip.entries) files.set(e.name, await zip.read(e.name));
    const lines = new TextDecoder().decode(files.get("data/tasks.ndjson")!).trim().split("\n");
    lines.push(JSON.stringify({ id: "task-badrev", rev: "x" }), JSON.stringify({ title: "no id" }), lines[0]!);
    const data = new TextEncoder().encode(`${lines.join("\n")}\n`);
    files.set("data/tasks.ndjson", data);
    const m = json(files.get("manifest.json")!);
    m.entities.tasks.count = lines.length;
    m.entities.tasks.sha256 = await sha256Hex(data);
    files.set("manifest.json", bin(m));
    const r = await inspectBackup(buildZip([...files].map(([name, d]) => ({ name, data: d }))));
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => i.code)).toEqual(expect.arrayContaining(["bad-row", "bad-key", "duplicate-key"]));
  });

  it("referential checks: occurrence task mapping, finance chain, project task, file bytes, orphan blob, outbox entity", async () => {
    const db = await open();
    await seedAll(db);
    // occurrence mapping whose task is neither present nor tombstoned
    await db.table("taskRecurrenceOccurrences").put({ id: `${U("series-1")}@2026-05-09`, seriesId: U("series-1"), taskId: U("task-ghost"), localDate: "2026-05-09", updatedAt: 1, rev: 1 });
    // two effective postings in one chain + an id both effective and in history
    await db.table("financeTransactions").bulkPut([
      { id: U("tx-dup-a"), rootId: "chain-x", accountId: U("acct-main"), rev: 1, updatedAt: 1 },
      { id: U("tx-dup-b"), rootId: "chain-x", accountId: U("acct-main"), rev: 1, updatedAt: 1 },
      { id: U("tx-orig"), accountId: U("acct-main"), rev: 1, updatedAt: 1 },
    ]);
    await db.table("projectTasks").put({ id: U("ptask-orphan"), projectId: U("project-gone"), rev: 1, updatedAt: 1 });
    await db.table("localFileBlobs").delete(U("blob-file-1")); // file metadata without bytes
    await db.table("localFileBlobs").put({ id: U("blob-stray"), fileId: U("file-nowhere"), sizeBytes: 1, sha256: await sha256Hex(new Uint8Array([1])), bytes: new Uint8Array([1]).buffer });
    await db.table("outbox").add({ opId: "op-ghost", entityType: "task", entityId: U("task-never"), op: "update", baseRev: 1, payload: {}, status: "pending", createdAt: 1, attempts: 0 });
    const { blob } = await createBackup(db, info(db));
    const r = await inspectBackup(blob);
    const by = (code: string) => r.issues.filter((i) => i.code === code);
    expect(r.ok).toBe(false);
    expect(by("missing-reference").map((i) => i.id)).toEqual(expect.arrayContaining([`${U("series-1")}@2026-05-09`, U("ptask-orphan")]));
    expect(by("finance-double-effect").map((i) => i.id)).toContain("chain-x");
    expect(by("finance-id-both").map((i) => i.id)).toContain(U("tx-orig"));
    expect(by("missing-bytes").map((i) => i.id)).toContain(U("file-1"));
    expect(by("orphaned-blob").map((i) => i.id)).toContain(U("blob-stray"));
    expect(by("outbox-entity-missing").map((i) => i.id)).toContain("op-ghost");
    expect(by("outbox-entity-missing")[0]!.severity).toBe("warning");
    // the plan is blocked unless the user accepts referential problems explicitly
    const target = await open(profileOf(db) + "x");
    const plan = await planRestore(target, r, "import-as-new");
    expect(plan.executable).toBe(false);
    expect(plan.blockers.map((b) => b.code)).toEqual(expect.arrayContaining(["missing-reference"]));
  });
});

describe("round trip (disaster recovery into an empty profile of the same identity)", () => {
  it("restores every table, the bytes, tombstones, finance chains and the outbox with opIds, baseRev and seq", async () => {
    const profile = newProfileId("rt");
    const db = await open(profile);
    await seedAll(db);
    const before = await dumpProfile(db);
    const outboxBefore = await dumpOutbox(db);
    const { blob } = await createBackup(db, info(db));
    await dropProfile(profile);

    const fresh = await openLocalDb(profile);
    expect(await dumpProfile(fresh)).not.toEqual(before);
    const inspection = await inspectBackup(blob);
    const plan = await planRestore(fresh, inspection, "empty-profile");
    expect(plan.blockers).toEqual([]);
    expect(plan.outbox).toMatchObject({ restore: true, rows: 5 });
    expect(plan.financial.ok).toBe(true);
    const result = await executeRestore(fresh, plan);
    expect(await dumpProfile(fresh)).toEqual(before);
    expect(await dumpOutbox(fresh)).toEqual(outboxBefore);
    const ops = await fresh.table("outbox").orderBy("seq").toArray();
    expect(ops.map((o) => [o.opId, o.status, o.baseRev])).toEqual([
      ["op-1", "pending", undefined],
      ["op-2", "pending", 2],
      ["op-3", "sending", undefined],
      ["op-4", "confirmed", undefined],
      ["op-5", "failed", undefined],
    ]);
    const blobRow = (await fresh.table("localFileBlobs").get(U("blob-file-1"))) as { bytes: ArrayBuffer };
    expect(Array.from(new Uint8Array(blobRow.bytes))).toEqual([1, 2, 3, 4]);
    expect((await fresh.table("financeTransactions").get(U("tx-plain"))).amountRial).toBe(1000n);
    expect(result.snapshot.blob.size).toBeGreaterThan(0);
    // device-local tables were never touched / created by the restore
    expect(await fresh.table("meta").count()).toBe(0);
    await dropProfile(profile);
  });

  it("an empty profile is required; a different identity is refused for every mode except import-as-new", async () => {
    const db = await open();
    await seedAll(db);
    const { blob } = await createBackup(db, info(db));
    const inspection = await inspectBackup(blob);
    const same = await planRestore(db, inspection, "empty-profile");
    expect(same.blockers.map((b) => b.code)).toContain("profile-not-empty");
    const other = await open();
    for (const mode of ["empty-profile", "merge", "replace"] as const) expect((await planRestore(other, inspection, mode)).blockers.map((b) => b.code)).toContain("identity-mismatch");
    expect((await planRestore(other, inspection, "import-as-new")).executable).toBe(true);
  });
});
