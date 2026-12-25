/* Test helpers only (no production import): deterministic seed covering EVERY included table family + a profile dump. */
import Dexie from "dexie";
import { closeLocalDb, dbNameFor, openLocalDb } from "../db";
import type { LocalDb } from "../db/types";
import { canonical } from "./codec";
import { TABLE_POLICY } from "./policy";
import { listFileTablesForBackup } from "../files/backup-description";

/** Deterministic UUID-shaped id for a readable name (production ids are UUIDs; import-as-new only rewrites those). */
export function U(name: string): string {
  const seeds = [0x811c9dc5, 0x01000193, 0xdeadbeef, 0x9e3779b1];
  const parts = seeds.map((seed) => {
    let h = seed >>> 0;
    for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193) >>> 0;
    return h.toString(16).padStart(8, "0");
  });
  const hex = parts.join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

let counter = 0;
export const newProfileId = (label = "t") => `acct-bk${label}${Date.now().toString(36)}${counter++}`;

export async function freshDb(profile = newProfileId()): Promise<LocalDb> {
  return openLocalDb(profile);
}
export async function dropProfile(profile: string): Promise<void> {
  closeLocalDb(profile);
  await Dexie.delete(dbNameFor(profile));
}
export const profileOf = (db: LocalDb) => db.name.replace(/^planexa-local-/, "");

export const bytesOf = (...n: number[]) => new Uint8Array(n).buffer.slice(0) as ArrayBuffer;
export async function sha(buf: ArrayBuffer): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

type Row = Record<string, unknown>;
const base = (n = 1): Row => ({ rev: n, updatedAt: 1000 + n });

/** Explicit rows for tables whose rows reference each other (chains, mappings, files). Everything else is generic. */
async function explicit(): Promise<Record<string, Row[]>> {
  const b1 = bytesOf(1, 2, 3, 4);
  const b2 = bytesOf(9, 8, 7);
  const v1 = { version: 1, blobId: U("blob-file-1"), sizeBytes: 4, sha256: await sha(b1), mime: "image/png", name: "a.png", at: 1 };
  const v2 = { version: 1, blobId: U("blob-voice-1"), sizeBytes: 3, sha256: await sha(b2), mime: "audio/wav", name: "v.wav", at: 1 };
  return {
    tasks: [
      { id: U("task-plain"), title: "Plain", done: 0, status: "open", ...base(3) },
      { id: U("task-master"), title: "Series master", done: 0, status: "open", recurrenceSeriesId: U("series-1"), ...base() },
      { id: U("task-occ-1"), title: "Occurrence 1", done: 0, status: "open", recurrenceSeriesId: U("series-1"), recurrenceOccurrenceId: `${U("series-1")}@2026-05-01`, ...base() },
    ],
    taskRecurrences: [{ id: U("series-1"), taskId: U("task-master"), rule: { freq: "daily" }, exceptions: [{ date: "2026-05-03", kind: "SKIPPED" }], ...base() }],
    taskRecurrenceOccurrences: [
      { id: `${U("series-1")}@2026-05-01`, seriesId: U("series-1"), taskId: U("task-occ-1"), localDate: "2026-05-01", state: "open", updatedAt: 1001, rev: 1 },
      // skipped occurrence: its task row is gone, the tombstone below remembers it
      { id: `${U("series-1")}@2026-05-02`, seriesId: U("series-1"), taskId: U("task-occ-2"), localDate: "2026-05-02", state: "skipped", updatedAt: 1002, rev: 1 },
    ],
    tombstones: [
      { id: U("task-occ-2"), entityType: "task", rev: 2, updatedAt: 1002 },
      { id: U("fin-legacy-deleted"), entityType: "finance-transaction", rev: 3, updatedAt: 1003 },
    ],
    financeAccounts: [{ id: U("acct-main"), name: "Personal", currency: "IRR", ...base() }],
    financeTransactions: [
      { id: U("tx-plain"), kind: "expense", amountRial: 1000n, day: "2026-05-01", accountId: U("acct-main"), ...base() },
      { id: U("tx-repl"), kind: "expense", amountRial: 2500n, day: "2026-05-02", accountId: U("acct-main"), replacesId: U("tx-orig"), rootId: U("tx-orig"), effect: "POSTED", state: "POSTED", ...base() },
      { id: U("tx-undo"), kind: "expense", amountRial: 700n, day: "2026-05-03", accountId: U("acct-main"), restoredFromId: U("tx-del-orig"), rootId: U("tx-undo"), ...base() },
    ],
    financeTxHistory: [
      { id: U("tx-orig"), kind: "expense", amountRial: 2000n, day: "2026-05-02", accountId: U("acct-main"), effect: "POSTED", state: "REVERSED", rootId: U("tx-orig"), reversalId: U("tx-reversal"), replacementId: U("tx-repl"), ...base(2) },
      { id: U("tx-reversal"), kind: "expense", amountRial: 2000n, day: "2026-05-02", accountId: U("acct-main"), effect: "REVERSAL", state: "POSTED", originalId: U("tx-orig"), rootId: U("tx-orig"), ...base() },
      { id: U("tx-del-orig"), kind: "expense", amountRial: 700n, day: "2026-05-03", accountId: U("acct-main"), effect: "POSTED", state: "REVERSED", rootId: U("tx-del-orig"), reversalId: U("tx-del-rev"), replacementId: null, ...base(2) },
      { id: U("tx-del-rev"), kind: "expense", amountRial: 700n, day: "2026-05-03", accountId: U("acct-main"), effect: "REVERSAL", state: "POSTED", originalId: U("tx-del-orig"), rootId: U("tx-del-orig"), ...base() },
    ],
    projects: [{ id: U("project-1"), name: "Individual project", status: "active", ...base() }],
    projectTasks: [{ id: U("ptask-1"), projectId: U("project-1"), title: "Project task", ...base() }],
    localFiles: [
      { id: U("file-1"), ownerType: "project", ownerId: U("project-1"), folderId: null, name: "a.png", mime: "image/png", sizeBytes: 4, sha256: v1.sha256, version: 1, versions: [v1], scan: "not-scanned-local", createdAt: 1, ...base() },
      { id: U("file-voice-1"), ownerType: "voice", ownerId: "voice", folderId: null, name: "v.wav", mime: "audio/wav", sizeBytes: 3, sha256: v2.sha256, version: 1, versions: [v2], scan: "not-scanned-local", createdAt: 1, ...base() },
    ],
    localFileBlobs: [
      { id: U("blob-file-1"), fileId: U("file-1"), sizeBytes: 4, sha256: v1.sha256, bytes: b1 },
      { id: U("blob-voice-1"), fileId: U("file-voice-1"), sizeBytes: 3, sha256: v2.sha256, bytes: b2 },
    ],
    localTaskFileLinks: [{ id: `${U("task-plain")}:${U("file-1")}`, taskId: U("task-plain"), fileId: U("file-1"), attachedAt: 1, rev: 1 }],
    localVoiceCaptures: [{ id: U("voice-1"), fileId: U("file-voice-1"), durationMs: 1000, sampleRate: 16000, createdAt: 1, updatedAt: 1, rev: 1 }],
  };
}

const NON_ROW = new Set(["outbox"]);

/** Seeds one or two rows in EVERY included table (the list comes from TABLE_POLICY), a realistic outbox, and secrets in excluded tables. */
export async function seedAll(db: LocalDb): Promise<Record<string, Row[]>> {
  const rows = await explicit();
  const plan: Record<string, Row[]> = { ...rows };
  for (const [table, p] of Object.entries(TABLE_POLICY)) {
    if (p.class !== "include" || NON_ROW.has(table) || plan[table]) continue;
    const natural = p.idKind === "natural";
    const refPk = p.pk === "projectId";
    const out: Row[] = [];
    for (const n of refPk ? [1] : [1, 2]) {
      const key = refPk ? U("project-1") : natural ? `2026-02-0${n}` : U(`${table}-${n}`);
      const row: Row = { [p.pk]: key, label: `${table} ${n}`, ...base(n) };
      if (TABLE_POLICY[table]!.family === "projects") row.projectId = U("project-1");
      if (p.isTombstone) row.entityType = "x";
      for (const f of p.uniqueIdFields ?? []) row[f] = U(`op-${table}-${n}`);
      if (p.pk === "opId") row.opId = key;
      out.push(row);
    }
    plan[table] = out;
  }
  for (const [table, list] of Object.entries(plan)) {
    if (!db.tables.some((t) => t.name === table)) continue;
    await db.table(table).bulkPut(list);
  }
  const op = (n: number, extra: Row): Row => ({ opId: `op-${n}`, entityType: "task", entityId: U("task-plain"), op: "create", payload: { id: U("task-plain") }, status: "pending", createdAt: 100 + n, attempts: 0, ...extra });
  await db.table("outbox").bulkAdd([
    op(1, {}),
    op(2, { op: "update", baseRev: 2, payload: { id: U("task-plain"), rev: 3 } }),
    op(3, { entityType: "finance-transaction", entityId: U("tx-plain"), status: "sending", attempts: 1 }),
    op(4, { entityType: "finance-transaction", entityId: U("tx-repl"), status: "confirmed", attempts: 2 }),
    op(5, { entityType: "finance-account", entityId: U("acct-main"), status: "failed", attempts: 3 }),
  ]);
  // Excluded tables hold things that must never leave the device.
  await db.table("meta").bulkPut([
    { key: "authToken", value: "SECRET-META-TOKEN" },
    { key: "syncCursor", value: "SECRET-CURSOR" },
  ]);
  await db.table("drafts").put({ key: "form", value: { text: "SECRET-DRAFT-TEXT" }, updatedAt: 1 });
  await db.table("settingsNotificationPrefs").put({ key: "prefs", value: { pushSubscription: "SECRET-PUSH" } });
  await db.table("habitReminderFires").put({ id: "fire-1", entityId: "h", at: 1 });
  await db.table("focusSession").put({ key: "active", state: "running" });
  await db.table("focusMeta").put({ key: "focus-adoption:b", value: 1 });
  return plan;
}

/** Canonical dump of every backed-up table incl. the outbox (seq, opId, baseRev) and file bytes. */
export async function dumpProfile(db: LocalDb): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const [table, p] of Object.entries(TABLE_POLICY)) {
    if (p.class !== "include" || !db.tables.some((t) => t.name === table)) continue;
    const list = (await db.table(table).toArray()) as Row[];
    out[table] = list.map((r) => canonical(r)).sort();
  }
  return out;
}

export async function dumpOutbox(db: LocalDb): Promise<string[]> {
  return ((await db.table("outbox").orderBy("seq").toArray()) as Row[]).map((r) => canonical(r));
}

export const bytesTableNames = () => listFileTablesForBackup().filter((t) => t.holdsBytes).map((t) => t.table);
