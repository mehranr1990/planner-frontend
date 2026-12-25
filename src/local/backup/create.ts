import type { Table } from "dexie";
import type { LocalDb, ProfileMode } from "../db/types";
import { SCHEMA_VERSION } from "../db/schema";
import { BackupError, encodeRows, sha256Hex } from "./codec";
import { bytesTablesOf, defaultIsSynced, splitBytes, type BytesTableSpec, type SyncedPredicate } from "./files-adapter";
import type { FileTableForBackup } from "../files/backup-description";
import { blobFile, dataFile, FORMAT_VERSION, MANIFEST_FILE, profileIdentity, type BackupManifest } from "./manifest";
import { excludedTables, findSecretField, includedTables, TABLE_POLICY } from "./policy";
import { buildZip, type ZipInput } from "./zip";
import { estimateBackup } from "./estimate";

export interface BackupProfileInfo {
  id: string;
  mode: ProfileMode;
}

export interface BackupProgress {
  phase: "reading" | "encoding" | "packing" | "done";
  table?: string;
  done: number;
  total: number;
}

export interface CreateBackupOptions {
  /** Export bytes of files the cloud already holds (their metadata is always exported). Unsynced files and voice are always exported. */
  includeSyncedFiles?: boolean;
  onProgress?: (p: BackupProgress) => void;
  appBuild?: string;
  now?: () => number;
  newId?: () => string;
  /** Overrides lane D's description of the bytes tables. */
  fileTables?: readonly FileTableForBackup[];
  isSyncedFile?: SyncedPredicate;
  /** Refuse above this estimated size (default BACKUP_MAX_BYTES). */
  maxBytes?: number;
}

export interface BackupReport {
  counts: Record<string, number>;
  tableCount: number;
  blobsIncluded: number;
  blobBytesIncluded: number;
  blobsOmitted: number;
  blobBytesOmitted: number;
  sizeBytes: number;
  excluded: Array<{ table: string; class: string; reason: string }>;
  warnings: string[];
  includes: Record<string, unknown>;
  missing: BackupManifest["missing"];
}

export interface CreatedBackup {
  blob: Blob;
  manifest: BackupManifest;
  report: BackupReport;
}

export const profileOfDb = (db: { name: string }): string => db.name.replace(/^planexa-local-/, "");

/** Every live table must be classified, otherwise a backup could silently omit it. */
export function assertAllTablesClassified(db: LocalDb): void {
  const unclassified = db.tables.map((t) => t.name).filter((name) => !TABLE_POLICY[name]);
  if (unclassified.length)
    throw new BackupError("unclassified-table", `Tables without a backup policy (add them to TABLE_POLICY): ${unclassified.join(", ")}`);
}

export function livePrimaryKey(table: Table): string | undefined {
  const kp = table.schema.primKey.keyPath;
  return typeof kp === "string" ? kp : undefined;
}

export async function createBackup(db: LocalDb, profile: BackupProfileInfo, options: CreateBackupOptions = {}): Promise<CreatedBackup> {
  const now = options.now ?? Date.now;
  const progress = options.onProgress ?? (() => {});
  assertAllTablesClassified(db);
  // Refuse a file the browser could not build in memory, with a precise message, before reading everything.
  const estimate = await estimateBackup(db, { includeSyncedFiles: options.includeSyncedFiles, fileTables: options.fileTables, isSyncedFile: options.isSyncedFile, maxBytes: options.maxBytes });
  if (estimate.level === "blocked") throw new BackupError("too-large", estimate.message ?? "The backup is too large to build.");

  const live = new Set(db.tables.map((t) => t.name));
  const tables = includedTables().filter((t) => live.has(t)).sort();
  const bytesSpecs = new Map(bytesTablesOf(options.fileTables).map((s) => [s.table, s]));
  const isSynced = options.isSyncedFile ?? defaultIsSynced;

  // 1. One read transaction over everything: rows, outbox and bytes belong to the same point in time. Nothing but
  //    Dexie calls inside (IndexedDB would auto-commit on any other await).
  const raw: Record<string, Array<Record<string, unknown>>> = {};
  let step = 0;
  await db.transaction("r", tables.map((t) => db.table(t)), async () => {
    for (const name of tables) {
      progress({ phase: "reading", table: name, done: step++, total: tables.length });
      const t = db.table(name);
      raw[name] = (name === "outbox" ? await t.orderBy("seq").toArray() : await t.toArray()) as Array<Record<string, unknown>>;
    }
  });

  const warnings: string[] = [];
  const files: ZipInput[] = [];
  const encoder = new TextEncoder();
  const entities: BackupManifest["entities"] = {};
  const blobs: BackupManifest["blobs"] = [];
  const blobEntries: ZipInput[] = [];
  const counts: Record<string, number> = {};
  const omitted = { ids: [] as string[], bytes: 0 };

  // File metadata lookups for blob classification (mime, voice, synced).
  const fileRows = (raw.localFiles ?? []) as Array<Record<string, unknown>>;
  const fileById = new Map(fileRows.map((r) => [String(r.id), r]));
  const mimeOfBlob = new Map<string, string>();
  for (const f of fileRows) for (const v of (f.versions as Array<Record<string, unknown>> | undefined) ?? []) if (typeof v.blobId === "string" && typeof v.mime === "string") mimeOfBlob.set(v.blobId, v.mime);

  const seenBlobIds = new Set<string>();
  const totalEncode = tables.length;
  let encoded = 0;
  for (const name of tables) {
    progress({ phase: "encoding", table: name, done: encoded++, total: totalEncode });
    let rows = raw[name]!;
    const spec: BytesTableSpec | undefined = bytesSpecs.get(name);
    const pkField = TABLE_POLICY[name]!.pk;
    for (const row of rows) {
      if (row === null || typeof row !== "object") throw new BackupError("bad-row", `${name}: a stored row is not an object.`);
      const secret = findSecretField(row);
      if (secret) throw new BackupError("secret-field", `${name}: field ${secret} looks like a credential and cannot be put in a backup.`);
      if (row[pkField] === undefined || row[pkField] === null) throw new BackupError("bad-row", `${name}: a row has no ${pkField}.`);
    }
    if (spec) {
      const kept: Array<Record<string, unknown>> = [];
      for (const row of rows) {
        const id = String(row[spec.key]);
        const owner = typeof row[spec.fileRef ?? "fileId"] === "string" ? fileById.get(String(row[spec.fileRef ?? "fileId"])) : undefined;
        const { rest, bytes } = await splitBytes(spec, row);
        if (owner && isSynced(owner) && !options.includeSyncedFiles) {
          omitted.ids.push(id);
          omitted.bytes += bytes.length;
          continue; // metadata stays, bytes are re-downloadable from the cloud
        }
        if (seenBlobIds.has(id)) throw new BackupError("bad-blob", `Blob id "${id}" occurs in two bytes tables.`);
        seenBlobIds.add(id);
        const sha = await sha256Hex(bytes);
        if (spec.sha256Field && typeof row[spec.sha256Field] === "string" && row[spec.sha256Field] !== sha)
          warnings.push(`${name}/${id}: stored sha256 differs from the bytes (the bytes are exported as they are).`);
        if (!owner) warnings.push(`${name}/${id}: bytes without a file row (orphaned blob).`);
        blobs.push({ id, table: name, sha256: sha, size: bytes.length, mime: mimeOfBlob.get(id) ?? "application/octet-stream" });
        blobEntries.push({ name: blobFile(id), data: bytes });
        kept.push(rest);
      }
      rows = kept;
    }
    counts[name] = rows.length;
    const data = encoder.encode(encodeRows(rows));
    entities[name] = { count: rows.length, file: dataFile(name), sha256: await sha256Hex(data) };
    files.push({ name: dataFile(name), data });
  }

  // 2. Manifest
  const outbox = raw.outbox ?? [];
  const pvc = { pending: 0, sending: 0, failed: 0, confirmed: 0 };
  for (const o of outbox) {
    const s = o.status;
    if (s === "pending") pvc.pending++;
    else if (s === "sending") pvc.sending++;
    else if (s === "failed") pvc.failed++;
    else pvc.confirmed++;
  }
  const excluded = excludedTables();
  const missing: BackupManifest["missing"] = [
    ...excluded.filter((e) => live.has(e.table)).map((e) => ({ kind: "table", table: e.table, class: e.class, reason: e.reason })),
    { kind: "secrets", reason: "Credentials, tokens, auth sessions and push subscriptions are never exported." },
  ];
  if (omitted.ids.length)
    missing.push({ kind: "synced-file-bytes", reason: "Bytes of synced files were left out (toggle); they can be downloaded again from the cloud.", ids: omitted.ids.sort(), count: omitted.ids.length, bytes: omitted.bytes });
  const families = [...new Set(tables.map((t) => TABLE_POLICY[t]!.family))].sort();
  const includes: Record<string, unknown> = {
    families,
    personal: true,
    individualProjects: tables.some((t) => TABLE_POLICY[t]!.family === "projects"),
    finance: { effective: true, history: true, accounts: true, ledger: true, legacyTombstones: true },
    journalAndMood: true,
    files: { metadata: true, bytes: options.includeSyncedFiles ? "all" : "unsynced-and-voice" },
    outbox: { rows: outbox.length, baseRev: true },
    tombstones: true,
    drafts: false,
    deviceLocal: false,
    secrets: false,
  };

  const manifest: BackupManifest = {
    formatVersion: FORMAT_VERSION,
    ...(options.appBuild ? { appBuild: options.appBuild } : {}),
    dbSchemaVersion: SCHEMA_VERSION,
    createdAt: now(),
    backupId: options.newId ? options.newId() : crypto.randomUUID(),
    profile: { profileId: await profileIdentity(profile.id), mode: profile.mode },
    entities,
    blobs: blobs.sort((a, b) => (a.id < b.id ? -1 : 1)),
    outboxCount: outbox.length,
    pendingVsConfirmed: pvc,
    includes,
    missing,
  };

  progress({ phase: "packing", done: 0, total: 1 });
  const zipInputs: ZipInput[] = [
    { name: MANIFEST_FILE, data: encoder.encode(JSON.stringify(manifest, null, 2)) },
    ...files.sort((a, b) => (a.name < b.name ? -1 : 1)),
    ...blobEntries.sort((a, b) => (a.name < b.name ? -1 : 1)),
  ];
  const blob = buildZip(zipInputs);
  progress({ phase: "done", done: 1, total: 1 });

  const report: BackupReport = {
    counts,
    tableCount: tables.length,
    blobsIncluded: blobs.length,
    blobBytesIncluded: blobs.reduce((n, b) => n + b.size, 0),
    blobsOmitted: omitted.ids.length,
    blobBytesOmitted: omitted.bytes,
    sizeBytes: blob.size,
    excluded: excluded.filter((e) => live.has(e.table)),
    warnings,
    includes,
    missing,
  };
  return { blob, manifest, report };
}
