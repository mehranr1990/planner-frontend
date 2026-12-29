import type { LocalDb } from "../db/types";
import { occurrenceTaskId, parseOccurrenceId } from "../repos/tasks/recurrence-markers";
import { canonical, crc32, derivedUuid, rowsEqual } from "./codec";
import { livePrimaryKey, profileOfDb } from "./create";
import { bytesTablesOf, type BytesTableSpec } from "./files-adapter";
import type { FileTableForBackup } from "../files/backup-description";
import type { BackupInspection, Row } from "./inspect";
import { profileIdentity } from "./manifest";
import { TABLE_POLICY } from "./policy";

export type RestoreMode = "empty-profile" | "merge" | "import-as-new" | "replace";

export interface PlanIssue {
  code: string;
  message: string;
  table?: string;
  id?: string;
}
export interface TableCounts {
  insert: number;
  update: number;
  delete: number;
  noop: number;
  skipped: number;
  conflict: number;
  rejected: number;
}
export interface RestoreConflict {
  table: string;
  id: string;
  kind: "same-rev-different-content" | "dirty-local" | "append-only-collision" | "finance-chain" | "import-collision";
  message: string;
}
export interface FinancialCheck {
  effectiveBefore: number;
  effectiveAfter: number;
  /** Chains that would be counted twice (or ids both effective and in history) because of THIS plan. */
  introduced: string[];
  ok: boolean;
}

export type PlanAction =
  | { kind: "put"; key: string | number; row: Row; expect: number | null; blobId?: string; carried?: boolean; chain?: string; originalId?: string; carry?: Row }
  | { kind: "delete"; key: string | number; expect: number | null; chain?: string }
  | { kind: "clear" }
  | { kind: "addOutbox"; row: Row };
export interface PlanStep {
  table: string;
  actions: PlanAction[];
}

export interface RestorePlan {
  planId: string;
  mode: RestoreMode;
  createdAt: number;
  targetProfile: string;
  backupId?: string;
  identityMatch: boolean;
  /** Empty = executable. */
  blockers: PlanIssue[];
  warnings: PlanIssue[];
  tables: Record<string, TableCounts>;
  conflicts: RestoreConflict[];
  /** Rows that were refused (chain collisions, unsupported ids). */
  rejected: Array<{ table: string; id: string; reason: string }>;
  outbox: { restore: boolean; rows: number; reason: string };
  blobs: { restore: number; omittedByBackup: number };
  financial: FinancialCheck;
  /** merge / import-as-new: restored entities whose backup outbox still had unconfirmed work (not restored; see CONTRACT). */
  dirtyCarry: Array<{ table: string; id: string }>;
  requiresConfirmation: boolean;
  executable: boolean;
  /** Internal: what executeRestore applies. */
  steps: PlanStep[];
  inspection: BackupInspection;
}

export interface PlanOptions {
  now?: () => number;
  newId?: () => string;
  fileTables?: readonly FileTableForBackup[];
  /** Plan despite referential errors (missing parents / bytes); the broken rows are still restored as they are. */
  acceptReferentialErrors?: boolean;
}

const REFERENTIAL_CODES = new Set(["missing-reference", "missing-bytes", "occurrence-mismatch", "orphan-blob-entry"]);
const OPEN = new Set(["pending", "sending", "failed"]);
const BATCH_ROWS = 300;
const BATCH_BYTES = 8 * 1024 * 1024;
const enc = new TextEncoder();

export const fingerprint = (row: unknown): number => crc32(enc.encode(canonical(row)));
const emptyCounts = (): TableCounts => ({ insert: 0, update: 0, delete: 0, noop: 0, skipped: 0, conflict: 0, rejected: 0 });

type Local = Map<string, Row>;

/** Reads the live state needed to plan. Bytes of blob rows are dropped here (only their metadata is compared). */
export async function loadLocal(db: LocalDb, tables: string[], specs: Map<string, BytesTableSpec>): Promise<{ rows: Record<string, Local>; outbox: Row[] }> {
  const rows: Record<string, Local> = {};
  let outbox: Row[] = [];
  const handles = [...new Set([...tables, "outbox"])].map((t) => db.table(t));
  await db.transaction("r", handles, async () => {
    for (const t of tables) {
      if (t === "outbox") continue;
      const list = (await db.table(t).toArray()) as Row[];
      const spec = specs.get(t);
      const pk = TABLE_POLICY[t]!.pk;
      rows[t] = new Map(
        list.map((r) => {
          if (spec) {
            const { [spec.bytesField]: _bytes, ...rest } = r;
            void _bytes;
            return [String(r[pk]), rest] as [string, Row];
          }
          return [String(r[pk]), r] as [string, Row];
        }),
      );
    }
    outbox = (await db.table("outbox").orderBy("seq").toArray()) as Row[];
  });
  return { rows, outbox };
}

type Verdict = "newer" | "older" | "equal";
function compareVersion(inc: Row, loc: Row): Verdict {
  const pairs: Array<[unknown, unknown]> = [[inc.rev, loc.rev], [inc.updatedAt, loc.updatedAt]];
  for (const [a, b] of pairs) {
    if (typeof a === "number" && typeof b === "number") return a > b ? "newer" : a < b ? "older" : "equal";
  }
  return "equal";
}

const chainOf = (row: Row): string => String(typeof row.rootId === "string" && row.rootId ? row.rootId : row.id);

// Only UUID-shaped ids are regenerated and token-replaced: constant/seeded ids (default categories, life areas...) keep
// their value and can never be matched inside free text (journal, notes).
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
function remapString(s: string, map: Map<string, string>): string {
  const direct = map.get(s);
  if (direct !== undefined) return direct;
  return s.replace(UUID, (t) => map.get(t) ?? t);
}
function remapValue(v: unknown, map: Map<string, string>): unknown {
  if (typeof v === "string") return remapString(v, map);
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => remapValue(x, map));
  if (Object.prototype.toString.call(v) !== "[object Object]") return v;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, remapValue(x, map)]));
}

export async function planRestore(db: LocalDb, inspection: BackupInspection, mode: RestoreMode, options: PlanOptions = {}): Promise<RestorePlan> {
  const now = options.now ?? Date.now;
  const target = profileOfDb(db);
  const blockers: PlanIssue[] = [];
  const warnings: PlanIssue[] = [];
  const base: RestorePlan = {
    planId: options.newId ? options.newId() : crypto.randomUUID(),
    mode,
    createdAt: now(),
    targetProfile: target,
    identityMatch: false,
    blockers,
    warnings,
    tables: {},
    conflicts: [],
    rejected: [],
    outbox: { restore: false, rows: 0, reason: "" },
    blobs: { restore: 0, omittedByBackup: inspection.omittedBlobIds.size },
    financial: { effectiveBefore: 0, effectiveAfter: 0, introduced: [], ok: true },
    dirtyCarry: [],
    requiresConfirmation: mode === "replace",
    executable: false,
    steps: [],
    inspection,
  };
  const manifest = inspection.manifest;
  if (!manifest || inspection.fatal) {
    blockers.push({ code: inspection.fatal?.code ?? "invalid-backup", message: inspection.fatal?.message ?? "The backup is not valid." });
    return base;
  }
  base.backupId = manifest.backupId;
  const errors = inspection.issues.filter((i) => i.severity === "error");
  const hard = errors.filter((i) => !(options.acceptReferentialErrors && REFERENTIAL_CODES.has(i.code)));
  for (const i of errors) {
    const issue = { code: i.code, message: i.message, table: i.table, id: i.id };
    if (hard.includes(i)) blockers.push(issue);
    else warnings.push(issue);
  }
  for (const i of inspection.issues) if (i.severity === "warning") warnings.push({ code: i.code, message: i.message, table: i.table, id: i.id });

  const live = new Set(db.tables.map((t) => t.name));
  const backupTables = Object.keys(manifest.entities);
  for (const t of backupTables) if (!live.has(t)) blockers.push({ code: "table-not-in-this-app", table: t, message: `This app has no table "${t}".` });
  for (const t of backupTables) {
    const lp = live.has(t) ? livePrimaryKey(db.table(t)) : undefined;
    if (lp && lp !== TABLE_POLICY[t]?.pk && !(t === "outbox" && lp === "seq")) blockers.push({ code: "pk-mismatch", table: t, message: `${t}: primary key differs from the backup policy.` });
  }

  const identity = await profileIdentity(target);
  base.identityMatch = manifest.profile.profileId === identity;
  if (mode !== "import-as-new" && !base.identityMatch)
    blockers.push({
      code: "identity-mismatch",
      message: "This backup belongs to a different profile. Use import-as-new to add its content as new items.",
    });
  if (blockers.length) return base;

  const specs = new Map(bytesTablesOf(options.fileTables).map((s) => [s.table, s]));
  const tables = backupTables.filter((t) => live.has(t)).sort();
  const tombTables = Object.entries(TABLE_POLICY).filter(([, p]) => p.isTombstone).map(([t]) => t);
  const local = await loadLocal(db, [...new Set([...tables, ...tombTables, "financeTransactions", "financeTxHistory"].filter((t) => live.has(t)))], specs);
  const dirty = new Set(local.outbox.filter((o) => OPEN.has(String(o.status))).map((o) => String(o.entityId)));
  const counts = (t: string) => (base.tables[t] ??= emptyCounts());
  const rejectedChains = new Set<string>();
  const actions: Record<string, PlanAction[]> = {};
  const push = (t: string, a: PlanAction) => (actions[t] ??= []).push(a);
  const conflict = (c: RestoreConflict) => {
    base.conflicts.push(c);
    counts(c.table).conflict++;
  };

  const backupRows = (t: string): Row[] => inspection.rows[t] ?? [];
  const keyOf = (t: string, r: Row) => String(r[TABLE_POLICY[t]!.pk]);
  const localOf = (t: string): Local => local.rows[t] ?? new Map();
  const blobIdOf = (t: string, r: Row): string | undefined => (specs.has(t) ? String(r[specs.get(t)!.key]) : undefined);
  const orphanBlobs = new Set(inspection.issues.filter((i) => i.code === "orphaned-blob").map((i) => `${i.table}/${i.id}`));

  // Outbox is exported always; restored only into an empty/replaced profile of the SAME identity (CONTRACT section 3).
  const outboxRows = backupRows("outbox");
  const restoreOutbox = (mode === "empty-profile" || mode === "replace") && base.identityMatch;
  base.outbox = {
    restore: restoreOutbox,
    rows: restoreOutbox ? outboxRows.length : 0,
    reason: restoreOutbox ? "same profile identity: pending work and baseRev are restored" : "outbox rows are not restored in this mode (merge/import-as-new)",
  };
  const backupOpen = new Set(outboxRows.filter((o) => OPEN.has(String(o.status))).map((o) => String(o.entityId)));

  if (mode === "empty-profile") {
    const nonEmpty: string[] = [];
    for (const t of tables) {
      if (t === "outbox") {
        if (local.outbox.length) nonEmpty.push("outbox");
      } else if (localOf(t).size) nonEmpty.push(t);
    }
    if (nonEmpty.length) blockers.push({ code: "profile-not-empty", message: `The profile already has data (${nonEmpty.join(", ")}). Use merge, import-as-new or replace.` });
  }
  if (mode === "replace") warnings.push({ code: "destructive", message: "Replace deletes all current data of the included tables (a snapshot is kept first)." });

  if (mode === "empty-profile" || mode === "replace") {
    for (const t of tables) {
      if (t === "outbox") continue;
      if (mode === "replace") push(t, { kind: "clear" });
      for (const row of backupRows(t)) {
        push(t, { kind: "put", key: keyOf(t, row), row, expect: null, ...(blobIdOf(t, row) ? { blobId: blobIdOf(t, row)! } : {}) });
        counts(t).insert++;
      }
    }
    if (restoreOutbox) {
      if (mode === "replace") push("outbox", { kind: "clear" });
      for (const row of outboxRows) push("outbox", { kind: "addOutbox", row });
      counts("outbox").insert += outboxRows.length;
    }
  } else if (mode === "merge") {
    planMerge();
  } else {
    await planImportAsNew();
  }

  // ---- durable dirty-carry rows: one per restored entity that had unconfirmed work in the backup's outbox -------------
  base.dirtyCarry = [];
  if ((mode === "merge" || mode === "import-as-new") && live.has("backupDirtyCarry")) {
    for (const [t, list] of Object.entries(actions)) {
      for (const a of list) {
        if (a.kind !== "put" || !a.carried || t === "backupDirtyCarry") continue;
        const original = a.originalId ?? String(a.key);
        const ops = outboxRows
          .filter((o) => String(o.entityId) === original && OPEN.has(String(o.status)))
          .map((o) => ({ opId: o.opId, entityType: o.entityType, op: o.op, status: o.status, ...(o.baseRev !== undefined ? { baseRev: o.baseRev } : {}) }));
        a.carry = {
          id: `${t}:${String(a.key)}`,
          table: t,
          entityId: String(a.key),
          originalId: original,
          backupId: manifest.backupId,
          restoreId: null,
          mode,
          backupRev: typeof a.row.rev === "number" ? a.row.rev : null,
          outboxOpIds: ops,
          at: null,
        };
        base.dirtyCarry.push({ table: t, id: String(a.key) });
      }
    }
  }

  // ---- financial double-effect check on the resulting state --------------------------------------------------------
  base.financial = financialCheck();
  if (!base.financial.ok) blockers.push({ code: "financial-double-effect", message: `The restore would count a financial effect twice: ${base.financial.introduced.join(", ")}.` });

  // ---- steps -------------------------------------------------------------------------------------------------------
  const order = (t: string) => (t === "outbox" ? 2 : TABLE_POLICY[t]?.isTombstone ? 1 : 0);
  for (const t of Object.keys(actions).sort((a, b) => order(a) - order(b) || (a < b ? -1 : 1))) {
    base.steps.push(...chunk(t, actions[t]!, specs.has(t) ? (a) => (a.kind === "put" && a.blobId ? blobSize(a.blobId) : 64) : () => 64));
  }
  base.blobs.restore = Object.values(actions).flat().filter((a) => a.kind === "put" && a.blobId).length;
  base.executable = blockers.length === 0;
  return base;

  // ------------------------------------------------------------------------------------------------------------------
  function blobSize(id: string): number {
    return manifest!.blobs.find((b) => b.id === id)?.size ?? 64;
  }

  function planMerge(): void {
    const backupTombTables = tables.filter((t) => TABLE_POLICY[t]!.isTombstone);
    const localTomb = (entity: string, id: string): Row | undefined => {
      for (const tt of TABLE_POLICY[entity]!.tombstones ?? []) {
        const r = local.rows[tt]?.get(id);
        if (r) return r;
      }
      return undefined;
    };
    const backupEntityKeys = new Map<string, Set<string>>();
    for (const t of tables) if (!TABLE_POLICY[t]!.isTombstone && t !== "outbox") backupEntityKeys.set(t, new Set(backupRows(t).map((r) => keyOf(t, r))));

    for (const t of tables) {
      const policy = TABLE_POLICY[t]!;
      if (t === "outbox" || policy.isTombstone) continue;
      const loc = localOf(t);
      for (const row of backupRows(t)) {
        const key = keyOf(t, row);
        const blobId = blobIdOf(t, row);
        const chain = t === "financeTransactions" || t === "financeTxHistory" ? chainOf(row) : undefined;
        if (orphanBlobs.has(`${t}/${key}`)) {
          counts(t).skipped++;
          continue;
        }
        const mine = loc.get(key);
        const carried = backupOpen.has(key);
        // A bill occurrence is paid once: a payment made here since wins over the one the backup holds.
        // Nor does the backup's mark replace the one that names the payment recorded here.
        if (t === "financeBillPayments" && mine?.transactionId && row.transactionId !== mine.transactionId) {
          counts(t).skipped++;
          continue;
        }
        if (!mine && paidAgainHere(row)) {
          if (chain) markRejectedChain(chain);
          conflict({ table: t, id: key, kind: "finance-chain", message: `${t}/${key}: this bill occurrence was recorded again on this device; the payment in the backup is not added.` });
          continue;
        }
        const put = (kindCount: "insert" | "update") => {
          push(t, { kind: "put", key, row, expect: mine ? fingerprint(mine) : null, ...(blobId ? { blobId } : {}), ...(carried ? { carried } : {}), ...(chain ? { chain } : {}) });
          counts(t)[kindCount]++;
        };
        // A newer deletion remembered locally wins (rev >=); an older one is lifted by the row.
        const tomb = localTomb(t, key);
        if (tomb && !mine) {
          if ((typeof tomb.rev === "number" ? tomb.rev : 0) >= (typeof row.rev === "number" ? row.rev : 0)) {
            counts(t).skipped++;
            continue;
          }
          put("insert");
          for (const tt of policy.tombstones ?? []) if (local.rows[tt]?.has(key)) push(tt, { kind: "delete", key, expect: fingerprint(local.rows[tt]!.get(key)) });
          continue;
        }
        // History wins over an effective row of the same id (a REVERSED original is never effective again).
        if (t === "financeTransactions" && local.rows.financeTxHistory?.has(key)) {
          counts(t).skipped++;
          continue;
        }
        if (!mine) {
          put("insert");
          continue;
        }
        if (policy.appendOnly) {
          if (rowsEqual(row, mine)) counts(t).noop++;
          else conflict({ table: t, id: key, kind: "append-only-collision", message: `${t}/${key} exists with different content (immutable rows).` });
          if (chain && !rowsEqual(row, mine)) markRejectedChain(chain);
          continue;
        }
        const verdict = compareVersion(row, mine);
        if (verdict === "older") {
          counts(t).skipped++;
        } else if (verdict === "equal") {
          if (rowsEqual(row, mine)) counts(t).noop++;
          else {
            conflict({ table: t, id: key, kind: "same-rev-different-content", message: `${t}/${key} has the same revision but different content.` });
            if (chain) markRejectedChain(chain);
          }
        } else if (dirty.has(key)) {
          conflict({ table: t, id: key, kind: "dirty-local", message: `${t}/${key} has unsent local changes; the local row is kept.` });
          if (chain) markRejectedChain(chain);
        } else put("update");
      }
    }

    // REVERSED history rows supersede the local effective row of the same id.
    for (const h of backupRows("financeTxHistory")) {
      if (h.effect === "REVERSAL") continue;
      const id = String(h.id);
      const eff = local.rows.financeTransactions?.get(id);
      if (!eff) continue;
      const chain = chainOf(h);
      if (dirty.has(id)) {
        conflict({ table: "financeTransactions", id, kind: "dirty-local", message: `Transaction ${id} has unsent local changes but the backup says it was reversed.` });
        markRejectedChain(chain);
      } else if (typeof h.rev === "number" && typeof eff.rev === "number" && h.rev < eff.rev) {
        conflict({ table: "financeTransactions", id, kind: "finance-chain", message: `Transaction ${id}: the backup history is older than the local row.` });
        markRejectedChain(chain);
      } else {
        push("financeTransactions", { kind: "delete", key: id, expect: fingerprint(eff), chain });
        counts("financeTransactions").delete++;
      }
    }

    // Tombstones: they win over a local row only when tombstone.rev >= row.rev and the row is not dirty.
    for (const tt of backupTombTables) {
      const loc = localOf(tt);
      for (const row of backupRows(tt)) {
        const key = keyOf(tt, row);
        const trev = typeof row.rev === "number" ? row.rev : 0;
        const entities = Object.entries(TABLE_POLICY).filter(([e, p]) => p.class === "include" && p.tombstones?.includes(tt) && live.has(e));
        let blocked = false;
        for (const [entity] of entities) {
          if (backupEntityKeys.get(entity)?.has(key)) {
            blocked = true; // the backup itself still has the row: data wins
            warnings.push({ code: "row-and-tombstone", table: entity, id: key, message: `${entity}/${key} is in the backup together with a tombstone; the row wins.` });
            continue;
          }
          const mine = local.rows[entity]?.get(key);
          if (!mine) continue;
          const mrev = typeof mine.rev === "number" ? mine.rev : 0;
          if (trev >= mrev) {
            if (dirty.has(key)) {
              conflict({ table: entity, id: key, kind: "dirty-local", message: `${entity}/${key} has unsent local changes but the backup deleted it; the local row is kept.` });
              blocked = true;
            } else {
              push(entity, { kind: "delete", key, expect: fingerprint(mine) });
              counts(entity).delete++;
            }
          } else blocked = true; // local row is newer than the deletion
        }
        if (blocked) {
          counts(tt).skipped++;
          continue;
        }
        const mineT = loc.get(key);
        if (!mineT) {
          push(tt, { kind: "put", key, row, expect: null });
          counts(tt).insert++;
        } else if (rowsEqual(row, mineT)) counts(tt).noop++;
        else if (trev > (typeof mineT.rev === "number" ? mineT.rev : 0)) {
          push(tt, { kind: "put", key, row, expect: fingerprint(mineT) });
          counts(tt).update++;
        } else counts(tt).skipped++;
      }
    }
    applyRejectedChains();
  }

  /** A bill occurrence is paid once: this row is a payment of one that this device has recorded again since. */
  function paidAgainHere(row: Row): boolean {
    if (!row.billId || !row.occurrenceKey) return false;
    const paidHere = local.rows.financeBillPayments?.get(`${String(row.billId)}:${String(row.occurrenceKey)}`)?.transactionId;
    return !!paidHere && paidHere !== row.id;
  }

  function markRejectedChain(chain: string): void {
    rejectedChains.add(chain);
  }
  function applyRejectedChains(): void {
    if (!rejectedChains.size) return;
    for (const t of Object.keys(actions)) {
      actions[t] = actions[t]!.filter((a) => {
        if ((a.kind !== "put" && a.kind !== "delete") || !a.chain || !rejectedChains.has(a.chain)) return true;
        const c = counts(t);
        if (a.kind === "put") (a.expect === null ? c.insert-- : c.update--);
        else c.delete--;
        c.rejected++;
        base.rejected.push({ table: t, id: String(a.key), reason: `finance chain ${a.chain} was rejected because it collides with local data` });
        return false;
      });
    }
  }

  async function planImportAsNew(): Promise<void> {
    const backupId = manifest!.backupId;
    const excludedIds = new Set<string>(); // finance ids that already exist locally unchanged (no-op) or were rejected
    const rejectedIds = new Set<string>();

    // 1. Finance: a chain that is already present is a no-op; a colliding or partly present one is refused.
    const financeTables = tables.filter((t) => TABLE_POLICY[t]!.family === "finance");
    // One combined local view: a posting that was reversed/corrected since the backup lives in the OTHER table now.
    const localAny = new Map<string, { table: string; row: Row }>();
    for (const t of ["financeTransactions", "financeTxHistory"]) for (const [id, row] of localOf(t)) localAny.set(id, { table: t, row });
    const localRoots = new Set([...localAny.values()].map((x) => chainOf(x.row)));
    const localFinTombstones = new Set([...(local.rows.tombstones?.values() ?? [])].filter((r) => r.entityType === "finance-transaction").map((r) => String(r.id)));
    const chainRows = new Map<string, Array<{ table: string; row: Row; status: "same" | "differ" | "absent" }>>();
    for (const t of financeTables) {
      const loc = localOf(t);
      for (const row of backupRows(t)) {
        const key = keyOf(t, row);
        const isChain = t === "financeTransactions" || t === "financeTxHistory";
        const mine = isChain ? localAny.get(key) : loc.get(key) ? { table: t, row: loc.get(key)! } : undefined;
        const status: "same" | "differ" | "absent" = mine
          ? mine.table === t && rowsEqual(row, mine.row)
            ? "same"
            : "differ"
          : paidAgainHere(row) || (isChain && localFinTombstones.has(key))
            ? "differ"
            : "absent";
        const chain = isChain ? `chain:${chainOf(row)}` : `row:${t}:${key}`;
        chainRows.set(chain, [...(chainRows.get(chain) ?? []), { table: t, row, status }]);
      }
    }
    for (const [chain, list] of chainRows) {
      const statuses = new Set(list.map((x) => x.status));
      // New content: none of its ids exists anywhere locally and no local chain has the same root.
      if (statuses.size === 1 && statuses.has("absent") && !(chain.startsWith("chain:") && localRoots.has(chain.slice(6)))) continue;
      for (const item of list) {
        const key = keyOf(item.table, item.row);
        excludedIds.add(key);
        if (statuses.size === 1 && statuses.has("same")) {
          counts(item.table).noop++;
        } else {
          rejectedIds.add(key);
          counts(item.table).rejected++;
          const why = statuses.has("differ")
            ? "an id of this chain exists locally with different content, or was reversed/corrected/deleted since (it lives in the history now)"
            : "this chain is only partly present locally (use merge to bring it up to date)";
          base.rejected.push({ table: item.table, id: key, reason: why });
          if (item.status === "differ") conflict({ table: item.table, id: key, kind: "finance-chain", message: `${item.table}/${key}: ${why}.` });
        }
      }
    }

    // 2. Ids to regenerate: every uuid-kind key, deleted-entity ids and unique-index ids found in the backup.
    const known = new Set<string>();
    for (const t of tables) {
      const p = TABLE_POLICY[t]!;
      if (t === "outbox") continue;
      for (const row of backupRows(t)) {
        const key = keyOf(t, row);
        if (p.idKind === "uuid" || p.isTombstone) {
          if (isUuid(key)) known.add(key); // constant ids (seeded defaults) are kept as they are
        }
        for (const f of p.uniqueIdFields ?? []) if (typeof row[f] === "string" && isUuid(row[f] as string)) known.add(row[f] as string);
      }
    }
    for (const id of excludedIds) known.delete(id);
    const entries = [...known];
    const map = new Map<string, string>();
    for (let i = 0; i < entries.length; i += 500) {
      const part = await Promise.all(entries.slice(i, i + 500).map((id) => derivedUuid(`${backupId}:${id}`)));
      part.forEach((v, j) => map.set(entries[i + j]!, v));
    }
    // Occurrence tasks keep the name-based id every device derives from (series, day).
    for (const m of backupRows("taskRecurrenceOccurrences")) {
      if (typeof m.taskId !== "string" || typeof m.seriesId !== "string") continue;
      const day = typeof m.localDate === "string" ? m.localDate : parseOccurrenceId(String(m.id))?.localDate;
      const newSeries = map.get(m.seriesId);
      if (day && newSeries) map.set(m.taskId, occurrenceTaskId(newSeries, day));
    }

    // 3. Rows
    for (const t of tables) {
      const p = TABLE_POLICY[t]!;
      if (t === "outbox") continue;
      const loc = localOf(t);
      for (const row of backupRows(t)) {
        const oldKey = keyOf(t, row);
        if (orphanBlobs.has(`${t}/${oldKey}`)) {
          counts(t).skipped++;
          continue;
        }
        if (excludedIds.has(oldKey)) continue; // finance rows already counted above
        const next = remapValue(row, map) as Row;
        const key = String(next[p.pk]);
        const mine = loc.get(key);
        const blobId = blobIdOf(t, row);
        if (!mine) {
          push(t, { kind: "put", key, row: next, expect: null, originalId: oldKey, ...(blobId ? { blobId } : {}), ...(backupOpen.has(oldKey) ? { carried: true } : {}) });
          counts(t).insert++;
        } else if (rowsEqual(next, mine)) counts(t).noop++;
        else if (p.idKind === "natural" || !isUuid(oldKey)) counts(t).skipped++; // natural/constant keys are never duplicated
        else conflict({ table: t, id: key, kind: "import-collision", message: `${t}/${key} already exists with different content (an earlier import was edited); it is kept.` });
      }
    }
  }

  function financialCheck(): FinancialCheck {
    const apply = (t: string): Map<string, Row> => {
      const m = new Map(localOf(t));
      for (const a of actions[t] ?? []) {
        if (a.kind === "clear") m.clear();
        else if (a.kind === "put") m.set(String(a.key), a.row);
        else if (a.kind === "delete") m.delete(String(a.key));
      }
      return m;
    };
    const violations = (eff: Map<string, Row>, hist: Map<string, Row>): Set<string> => {
      const out = new Set<string>();
      const perChain = new Map<string, number>();
      for (const [id, r] of eff) {
        if (hist.has(id)) out.add(`both:${id}`);
        const c = chainOf(r);
        perChain.set(c, (perChain.get(c) ?? 0) + 1);
      }
      for (const [c, n] of perChain) if (n > 1) out.add(`chain:${c}`);
      return out;
    };
    const effBefore = localOf("financeTransactions");
    const histBefore = localOf("financeTxHistory");
    const effAfter = apply("financeTransactions");
    const histAfter = apply("financeTxHistory");
    const before = violations(effBefore, histBefore);
    const introduced = [...violations(effAfter, histAfter)].filter((v) => !before.has(v)).sort();
    return { effectiveBefore: effBefore.size, effectiveAfter: effAfter.size, introduced, ok: introduced.length === 0 };
  }
}

function chunk(table: string, list: PlanAction[], weight: (a: PlanAction) => number): PlanStep[] {
  const steps: PlanStep[] = [];
  let cur: PlanAction[] = [];
  let w = 0;
  for (const a of list) {
    const aw = weight(a);
    if (cur.length && (cur.length >= BATCH_ROWS || w + aw > BATCH_BYTES)) {
      steps.push({ table, actions: cur });
      cur = [];
      w = 0;
    }
    cur.push(a);
    w += aw;
  }
  if (cur.length || !steps.length) steps.push({ table, actions: cur });
  return steps;
}
