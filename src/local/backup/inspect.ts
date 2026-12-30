import { z } from "zod";
import { SCHEMA_VERSION } from "../db/schema";
import { hideSplitEdits } from "../repos/plan/series-exceptions";
import type { BlockRow } from "../repos/plan/rows";
import { bytesTablesOf } from "./files-adapter";
import type { FileTableForBackup } from "../files/backup-description";
import { BackupError, decodeRows, sha256Hex } from "./codec";
import {
  FORMAT_MIGRATIONS,
  FORMAT_VERSION,
  MANIFEST_FILE,
  manifestHeadSchema,
  manifestSchema,
  type BackupManifest,
  type FormatMigration,
} from "./manifest";
import { findSecretField, OUTBOX_ENTITY_TABLES, REFS, TABLE_POLICY } from "./policy";
import { openZip } from "./zip";

export type Row = Record<string, unknown>;

export interface InspectIssue {
  severity: "error" | "warning";
  code: string;
  table?: string;
  id?: string;
  message: string;
}

export interface InspectOptions {
  /** Newest format this reader accepts (tests may lower/raise it to exercise the chain). */
  supportedFormatVersion?: number;
  migrations?: readonly FormatMigration[];
  appSchemaVersion?: number;
  fileTables?: readonly FileTableForBackup[];
}

export interface BackupInspection {
  /** True when the file is structurally valid and has no error-level issue. */
  ok: boolean;
  /** Set when the file could not be read at all (nothing else is available). */
  fatal?: { code: string; message: string };
  manifest?: BackupManifest;
  formatVersion?: number;
  migratedFromFormat?: number;
  issues: InspectIssue[];
  rows: Record<string, Row[]>;
  counts: Record<string, number>;
  /** Reads (and re-verifies) the bytes of a blob entry. */
  readBlob(id: string): Promise<Uint8Array>;
  /** Blob ids whose bytes the backup deliberately omitted (synced files). */
  omittedBlobIds: ReadonlySet<string>;
}

const MAX_ISSUES_PER_CODE = 25;
const rowBase = z.looseObject({
  rev: z.number().int().nonnegative().optional(),
  updatedAt: z.number().optional(),
});
const outboxRow = z.looseObject({
  seq: z.number().int().optional(),
  opId: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  op: z.enum(["create", "update", "delete"]),
  baseRev: z.number().int().nonnegative().optional(),
  status: z.string().min(1),
  createdAt: z.number(),
  attempts: z.number().int().nonnegative(),
});
const TABLE_SCHEMAS: Record<string, z.ZodType> = {
  outbox: outboxRow,
  financeTxHistory: rowBase.extend({ effect: z.enum(["POSTED", "REVERSAL"]).optional(), state: z.string().optional(), rootId: z.string().optional() }),
  taskRecurrenceOccurrences: rowBase.extend({ seriesId: z.string().min(1) }),
  projectTasks: rowBase.extend({ projectId: z.string().min(1) }),
  localFiles: rowBase.extend({ versions: z.array(z.looseObject({ blobId: z.string().min(1) })).optional() }),
};

function fatal(code: string, message: string): BackupInspection {
  return {
    ok: false,
    fatal: { code, message },
    issues: [{ severity: "error", code, message }],
    rows: {},
    counts: {},
    readBlob: () => Promise.reject(new BackupError("unreadable", message)),
    omittedBlobIds: new Set(),
  };
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

export async function inspectBackup(file: Blob, options: InspectOptions = {}): Promise<BackupInspection> {
  const supported = options.supportedFormatVersion ?? FORMAT_VERSION;
  const chain = options.migrations ?? FORMAT_MIGRATIONS;
  const appSchema = options.appSchemaVersion ?? SCHEMA_VERSION;
  try {
    return await inspect(file, supported, chain, appSchema, options);
  } catch (e) {
    if (e instanceof BackupError) return fatal(e.code, e.message);
    return fatal("unreadable", e instanceof Error ? e.message : "The file could not be read.");
  }
}

async function inspect(file: Blob, supported: number, chain: readonly FormatMigration[], appSchema: number, options: InspectOptions): Promise<BackupInspection> {
  const zip = await openZip(file);
  if (!zip.has(MANIFEST_FILE)) return fatal("manifest-missing", "manifest.json is missing: not a Planexa backup.");
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(text(await zip.read(MANIFEST_FILE)));
  } catch (e) {
    if (e instanceof BackupError) return fatal(e.code, e.message);
    return fatal("manifest-invalid", "manifest.json is not valid JSON.");
  }
  const head = manifestHeadSchema.safeParse(rawManifest);
  if (!head.success) return fatal("manifest-invalid", `manifest.json is invalid: ${head.error.issues[0]?.path.join(".") || "root"}.`);
  const formatVersion = head.data.formatVersion;
  // Newer than this reader: refuse before a single data file is parsed (and, outside this function, before any write).
  if (formatVersion > supported) return fatal("format-too-new", `This backup uses format ${formatVersion}; this app reads up to ${supported}. Update the app first.`);
  if (head.data.dbSchemaVersion > appSchema) return fatal("schema-too-new", `This backup was made by a newer app (database schema ${head.data.dbSchemaVersion} > ${appSchema}). Update the app first.`);
  const steps: FormatMigration[] = [];
  for (let v = formatVersion; v < supported; ) {
    const step = chain.find((m) => m.from === v);
    if (!step) return fatal("format-unsupported", `No migration from backup format ${v}.`);
    steps.push(step);
    v = step.to;
  }

  const fileLayer = z.object({
    entities: z.record(z.string(), z.object({ count: z.number().int().nonnegative(), file: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })),
    blobs: z.array(z.object({ id: z.string().min(1), table: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().nonnegative(), mime: z.string() })),
  });
  const layer = fileLayer.safeParse(rawManifest);
  if (!layer.success) return fatal("manifest-invalid", `manifest.json is invalid at ${layer.error.issues[0]?.path.join(".") || "root"}.`);
  const { entities, blobs } = layer.data;

  const issues: InspectIssue[] = [];
  const perCode = new Map<string, number>();
  const add = (i: InspectIssue) => {
    const key = `${i.severity}:${i.code}:${i.table ?? ""}`;
    const n = (perCode.get(key) ?? 0) + 1;
    perCode.set(key, n);
    if (n <= MAX_ISSUES_PER_CODE) issues.push(i);
    else if (n === MAX_ISSUES_PER_CODE + 1) issues.push({ ...i, id: undefined, message: `${i.code}: further occurrences in ${i.table ?? "the file"} are not listed.` });
  };

  // Structure of the archive vs the manifest.
  const expected = new Set<string>([MANIFEST_FILE]);
  for (const [table, e] of Object.entries(entities)) {
    const policy = TABLE_POLICY[table];
    if (!policy) throw new BackupError("unknown-table", `The backup contains a table this app does not know: "${table}".`);
    if (policy.class !== "include") throw new BackupError("forbidden-table", `The backup contains "${table}", which is never part of a backup.`);
    if (e.file !== `data/${table}.ndjson`) throw new BackupError("bad-file", `Table "${table}" points at an unexpected file "${e.file}".`);
    expected.add(e.file);
  }
  const bytesSpecs = new Map(bytesTablesOf(options.fileTables).map((s) => [s.table, s]));
  for (const b of blobs) {
    if (!bytesSpecs.has(b.table)) throw new BackupError("bad-blob", `Blob "${b.id}" belongs to "${b.table}", which holds no bytes.`);
    expected.add(`blobs/${b.id}`);
  }
  for (const e of zip.entries) if (!expected.has(e.name)) throw new BackupError("unlisted-entry", `The archive contains "${e.name}", which the manifest does not list.`);
  for (const name of expected) if (!zip.has(name)) throw new BackupError("zip-missing", `The archive is missing "${name}" (truncated or incomplete).`);

  // Per-file sha256 + row parsing.
  const rows: Record<string, Row[]> = {};
  for (const [table, e] of Object.entries(entities)) {
    const bytes = await zip.read(e.file); // CRC checked
    if ((await sha256Hex(bytes)) !== e.sha256) throw new BackupError("bad-sha256", `"${e.file}" does not match its recorded sha256 (file modified or damaged).`);
    const decoded = decodeRows(text(bytes));
    if (decoded.badLine) throw new BackupError("bad-row", `"${e.file}" line ${decoded.badLine} is not valid.`);
    if (decoded.rows.length !== e.count) throw new BackupError("count-mismatch", `"${e.file}" has ${decoded.rows.length} rows but the manifest says ${e.count}.`);
    rows[table] = decoded.rows as Row[];
  }
  const blobSha = new Map<string, string>();
  const blobIds = new Set<string>();
  for (const b of blobs) {
    if (blobIds.has(b.id)) throw new BackupError("bad-blob", `Blob "${b.id}" is listed twice.`);
    blobIds.add(b.id);
    const entry = zip.entry(`blobs/${b.id}`)!;
    if (entry.size !== b.size) throw new BackupError("bad-blob", `Blob "${b.id}" has ${entry.size} bytes, the manifest says ${b.size}.`);
    const bytes = await zip.read(`blobs/${b.id}`);
    if ((await sha256Hex(bytes)) !== b.sha256) throw new BackupError("bad-sha256", `Blob "${b.id}" does not match its recorded sha256.`);
    blobSha.set(b.id, b.sha256);
  }

  // Older format: forward chain over manifest + rows, then the complete manifest contract.
  let doc = { manifest: rawManifest as Record<string, unknown>, rows: rows as Record<string, unknown[]> };
  for (const step of steps) doc = step.migrate(doc);
  const full = manifestSchema.safeParse(doc.manifest);
  if (!full.success) return fatal("manifest-invalid", `manifest.json is invalid at ${full.error.issues[0]?.path.join(".") || "root"}: ${full.error.issues[0]?.message ?? ""}`);
  const manifest = full.data;
  const data = doc.rows as Record<string, Row[]>;

  // A backup from before schema v17 needs the repair the upgrade makes (a restore writes rows, it runs no upgrade).
  if (head.data.dbSchemaVersion < 17) hideSplitEdits((data.planBlocks ?? []) as unknown as BlockRow[]);

  validateRows(data, add);
  referential(data, manifest, add, options);

  const omitted = new Set<string>();
  for (const m of manifest.missing) if (m.kind === "synced-file-bytes" && Array.isArray(m.ids)) for (const id of m.ids as unknown[]) if (typeof id === "string") omitted.add(id);
  checkFiles(data, manifest, omitted, bytesSpecs, add);

  return {
    ok: !issues.some((i) => i.severity === "error"),
    manifest,
    formatVersion,
    ...(formatVersion < supported ? { migratedFromFormat: formatVersion } : {}),
    issues,
    rows: data,
    counts: Object.fromEntries(Object.entries(data).map(([t, r]) => [t, r.length])),
    readBlob: async (id) => {
      if (!blobSha.has(id)) throw new BackupError("zip-missing", `Blob "${id}" is not in the backup.`);
      const bytes = await zip.read(`blobs/${id}`);
      if ((await sha256Hex(bytes)) !== blobSha.get(id)) throw new BackupError("bad-sha256", `Blob "${id}" does not match its recorded sha256.`);
      return bytes;
    },
    omittedBlobIds: omitted,
  };
}

const keyOf = (table: string, row: Row): string => String(row[TABLE_POLICY[table]!.pk]);

function validateRows(data: Record<string, Row[]>, add: (i: InspectIssue) => void): void {
  for (const [table, list] of Object.entries(data)) {
    const policy = TABLE_POLICY[table];
    if (!policy || policy.class !== "include") {
      add({ severity: "error", code: "unknown-table", table, message: `Table "${table}" is not allowed in a backup.` });
      continue;
    }
    const schema = TABLE_SCHEMAS[table] ?? rowBase;
    const seen = new Set<string>();
    for (const row of list) {
      if (row === null || typeof row !== "object" || Array.isArray(row)) {
        add({ severity: "error", code: "bad-row", table, message: `${table}: a row is not an object.` });
        continue;
      }
      const pk = row[policy.pk];
      const pkOk = table === "outbox" ? pk === undefined || typeof pk === "number" : typeof pk === "string" && pk.length > 0;
      if (!pkOk) {
        add({ severity: "error", code: "bad-key", table, message: `${table}: a row has no valid ${policy.pk}.` });
        continue;
      }
      const parsed = schema.safeParse(row);
      if (!parsed.success) add({ severity: "error", code: "bad-row", table, id: String(pk), message: `${table}/${String(pk)}: ${parsed.error.issues[0]?.path.join(".") || "row"} ${parsed.error.issues[0]?.message ?? "is invalid"}.` });
      if (pk !== undefined) {
        const k = String(pk);
        if (seen.has(k)) add({ severity: "error", code: "duplicate-key", table, id: k, message: `${table}: key ${k} occurs twice.` });
        seen.add(k);
      }
      const secret = findSecretField(row);
      if (secret) add({ severity: "error", code: "secret-field", table, message: `${table}: field ${secret} looks like a credential.` });
    }
  }
  const ops = new Set<string>();
  for (const o of data.outbox ?? []) {
    const id = String(o.opId);
    if (ops.has(id)) add({ severity: "error", code: "duplicate-opid", table: "outbox", id, message: `outbox: opId ${id} occurs twice.` });
    ops.add(id);
  }
}

function referential(data: Record<string, Row[]>, manifest: BackupManifest, add: (i: InspectIssue) => void, options: InspectOptions): void {
  void options;
  const idSets = new Map<string, Set<string>>();
  const idsOf = (table: string) => {
    let s = idSets.get(table);
    if (!s) {
      s = new Set((data[table] ?? []).map((r) => keyOf(table, r)));
      idSets.set(table, s);
    }
    return s;
  };
  const tombstoneIds = new Set<string>();
  for (const [t, p] of Object.entries(TABLE_POLICY)) if (p.isTombstone) for (const r of data[t] ?? []) tombstoneIds.add(String(r.id));
  const present = (table: string) => manifest.entities[table] !== undefined;

  for (const rule of REFS) {
    if (!present(rule.table) || !present(rule.target)) continue; // table absent in an older backup: nothing to compare
    const targets = idsOf(rule.target);
    for (const row of data[rule.table] ?? []) {
      const v = row[rule.field];
      if (typeof v !== "string" || v === "") continue;
      if (targets.has(v) || tombstoneIds.has(v)) continue;
      add({ severity: rule.severity, code: "missing-reference", table: rule.table, id: keyOf(rule.table, row), message: `${rule.table}/${keyOf(rule.table, row)}: ${rule.field} "${v}" has no row in ${rule.target}.` });
    }
  }

  // Occurrence tasks vs mapping rows.
  if (present("tasks") && present("taskRecurrenceOccurrences")) {
    const mappings = new Map((data.taskRecurrenceOccurrences ?? []).map((m) => [String(m.id), m]));
    for (const t of data.tasks ?? []) {
      const oid = t.recurrenceOccurrenceId;
      if (typeof oid !== "string") continue;
      const m = mappings.get(oid);
      if (m && typeof m.taskId === "string" && m.taskId !== t.id)
        add({ severity: "error", code: "occurrence-mismatch", table: "tasks", id: String(t.id), message: `Task ${String(t.id)} claims occurrence ${oid}, which maps to task ${m.taskId}.` });
    }
  }

  // Finance chain.
  if (present("financeTransactions") || present("financeTxHistory")) financeChain(data, tombstoneIds, add);

  // Outbox entities (soft: a create for an entity that was deleted later is legitimate).
  for (const o of data.outbox ?? []) {
    const tables = OUTBOX_ENTITY_TABLES[String(o.entityType)];
    if (!tables || o.op === "delete") continue;
    if (!tables.some((t) => present(t))) continue;
    const id = String(o.entityId);
    if (!tables.some((t) => idsOf(t).has(id)) && !tombstoneIds.has(id))
      add({ severity: "warning", code: "outbox-entity-missing", table: "outbox", id: String(o.opId), message: `outbox ${String(o.opId)} refers to ${String(o.entityType)} ${id}, which is not in the backup.` });
  }
}

function financeChain(data: Record<string, Row[]>, tombstoneIds: Set<string>, add: (i: InspectIssue) => void): void {
  const eff = new Map((data.financeTransactions ?? []).map((r) => [String(r.id), r]));
  const hist = new Map((data.financeTxHistory ?? []).map((r) => [String(r.id), r]));
  const err = (code: string, table: string, id: string, message: string) => add({ severity: "error", code, table, id, message });
  for (const id of eff.keys()) if (hist.has(id)) err("finance-id-both", "financeTransactions", id, `Transaction ${id} is both an effective row and a history row.`);
  for (const [id, h] of hist) {
    if (h.effect === "REVERSAL") {
      if (typeof h.originalId !== "string" || !hist.has(h.originalId)) err("finance-chain", "financeTxHistory", id, `Reversal ${id} has no reversed original in the history.`);
    } else if (h.state === "REVERSED") {
      if (typeof h.reversalId !== "string" || !hist.has(h.reversalId)) err("finance-chain", "financeTxHistory", id, `Reversed transaction ${id} has no reversal entry.`);
      const rep = h.replacementId;
      if (typeof rep === "string" && rep !== "" && !eff.has(rep) && !hist.has(rep)) err("finance-chain", "financeTxHistory", id, `Transaction ${id} points at a missing replacement ${rep}.`);
    }
  }
  const perRoot = new Map<string, string[]>();
  for (const [id, r] of eff) {
    if (typeof r.replacesId === "string" && !hist.has(r.replacesId) && !tombstoneIds.has(r.replacesId))
      err("finance-chain", "financeTransactions", id, `Replacement ${id} replaces ${r.replacesId}, which is not in the history.`);
    if (typeof r.restoredFromId === "string" && !hist.has(r.restoredFromId) && !tombstoneIds.has(r.restoredFromId) && !eff.has(r.restoredFromId))
      add({ severity: "warning", code: "finance-chain", table: "financeTransactions", id, message: `Transaction ${id} was restored from ${r.restoredFromId}, which is not in the backup.` });
    const root = typeof r.rootId === "string" && r.rootId ? r.rootId : id;
    perRoot.set(root, [...(perRoot.get(root) ?? []), id]);
  }
  for (const [root, ids] of perRoot) if (ids.length > 1) err("finance-double-effect", "financeTransactions", root, `Chain ${root} has ${ids.length} effective postings (${ids.join(", ")}): the effect would be counted twice.`);
}

function checkFiles(data: Record<string, Row[]>, manifest: BackupManifest, omitted: ReadonlySet<string>, specs: Map<string, { table: string; key: string }>, add: (i: InspectIssue) => void): void {
  const blobsById = new Set(manifest.blobs.map((b) => b.id));
  const fileIds = new Set((data.localFiles ?? []).map((f) => String(f.id)));
  for (const f of data.localFiles ?? []) {
    for (const v of (f.versions as Array<Row> | undefined) ?? []) {
      const id = String(v.blobId);
      if (!blobsById.has(id) && !omitted.has(id))
        add({ severity: "error", code: "missing-bytes", table: "localFiles", id: String(f.id), message: `File ${String(f.id)} version ${String(v.version)}: its bytes (${id}) are not in the backup.` });
    }
  }
  for (const [table, spec] of specs) {
    if (manifest.entities[table] === undefined) continue;
    const rowIds = new Set((data[table] ?? []).map((r) => String(r[spec.key])));
    for (const b of manifest.blobs) if (b.table === table && !rowIds.has(b.id)) add({ severity: "error", code: "orphan-blob-entry", table, id: b.id, message: `Blob ${b.id} has no ${table} row.` });
    for (const id of rowIds) if (!blobsById.has(id) && !omitted.has(id)) add({ severity: "error", code: "missing-bytes", table, id, message: `${table}/${id} has no bytes in the backup.` });
    for (const r of data[table] ?? []) {
      const owner = r.fileId;
      if (typeof owner === "string" && !fileIds.has(owner) && manifest.entities.localFiles)
        add({ severity: "warning", code: "orphaned-blob", table, id: String(r[spec.key]), message: `${table}/${String(r[spec.key])}: its file ${owner} is not in the backup (orphaned bytes; skipped on restore).` });
    }
  }
}
