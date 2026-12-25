// Privacy-safe diagnostics export (P12 matrix A5-016). ALLOWLIST serializer: the output object is built field by field
// from counts, enums and sanitized build strings. Nothing is ever copied from a row wholesale, so a new column or table
// can never leak by accident. No network: the result is a local JSON the person may attach to a support request.
import type { SwSnapshot } from "../update/env";
import { FORMAT_VERSION } from "../backup/manifest";
import { SCHEMA_VERSION } from "../db/schema";
import type { LocalDb, ProfileMode, StorageStatus } from "../db/types";

export const DIAGNOSTICS_VERSION = 1;

export interface DiagnosticsEnv {
  now(): number;
  appBuild?: string;
  appVersion?: string;
  userAgent?: string;
  online?: boolean;
  storage?(): Promise<StorageStatus>;
  /** Service-worker snapshot exposed by src/local/update (booleans/counters only are read). */
  serviceWorker?: SwSnapshot;
}

export interface DiagnosticsProfile {
  mode: ProfileMode;
  // The profile id is deliberately NOT part of the type's use: it is never exported.
  id?: string;
}

export interface Diagnostics {
  kind: "planexa-diagnostics";
  exportVersion: number;
  generatedAt: string;
  app: { build: string; version: string };
  schema: { local: number; opened: number | null; backupFormat: number };
  browser: { family: string; major: number | null };
  online: boolean | null;
  profile: { mode: ProfileMode | "unknown" };
  storage: { available: boolean; usageBytes: number | null; quotaBytes: number | null; persisted: boolean | null };
  tables: { count: number; totalRows: number; rowCounts: Record<string, number> };
  outbox: {
    total: number;
    byStatus: Record<string, number>;
    byEntityType: Record<string, number>;
    byOp: Record<string, number>;
    oldestPendingAgeMs: number | null;
    attempts: Record<string, number>;
  };
  restoreJournal: {
    entries: number;
    byState: Record<string, number>;
    latestState: string | null;
    latestMode: string | null;
    latestBatchesDone: number | null;
    latestBatchesTotal: number | null;
    latestHadError: boolean;
  };
  serviceWorker: {
    supported: boolean | null;
    registered: boolean | null;
    controlled: boolean | null;
    installing: boolean | null;
    waiting: boolean | null;
    hadError: boolean;
    controllerChanges: number | null;
  } | null;
}

const MODES: readonly string[] = ["no-account", "account-sync-off", "account-sync-on"];
const STATUSES = ["pending", "sending", "failed", "confirmed"];
const OPS = ["create", "update", "delete"];
const JOURNAL_STATES = ["snapshotting", "applying", "rolling-back", "rolled-back", "completed", "aborted", "needs-recovery"];
const JOURNAL_MODES = ["empty-profile", "merge", "import-as-new", "replace"];
/** Entity types the local repos write today. An allowlist: any other value (new type, corrupt row) is bucketed as "other", never echoed. */
const ENTITY_TYPES = [
  "task", "goal", "habit", "routine", "reminder", "block", "note", "journal", "project", "file", "file-folder", "task-file-link", "voice-capture",
  "finance-transaction", "finance-account", "finance-budget", "finance-budget-period", "finance-bill", "finance-bill-payment",
  "finance-savings-goal", "finance-category", "finance-ledger-entry",
];
const BUILD_STRING = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const buildString = (v: unknown): string => (typeof v === "string" && BUILD_STRING.test(v) ? v : "unknown");
const bump = (map: Record<string, number>, key: string) => {
  map[key] = (map[key] ?? 0) + 1;
};
const oneOf = (allowed: readonly string[], v: unknown): string => (typeof v === "string" && allowed.includes(v) ? v : "other");

/** Browser family + major version only (never the full user-agent string). */
export function browserOf(userAgent: string | undefined): { family: string; major: number | null } {
  const ua = userAgent ?? "";
  const pick = (re: RegExp, family: string) => {
    const m = re.exec(ua);
    return m ? { family, major: Number.parseInt(m[1]!, 10) } : null;
  };
  return (
    pick(/Edg(?:e|A|iOS)?\/(\d+)/, "edge") ??
    pick(/OPR\/(\d+)/, "opera") ??
    pick(/(?:Firefox|FxiOS)\/(\d+)/, "firefox") ??
    pick(/(?:Chrome|CriOS)\/(\d+)/, "chrome") ??
    pick(/Version\/(\d+)[\d.]*.*Safari/, "safari") ?? { family: "other", major: null }
  );
}

export function defaultDiagnosticsEnv(): DiagnosticsEnv {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  return {
    now: () => Date.now(),
    appVersion: process.env.NEXT_PUBLIC_APP_VERSION,
    appBuild: process.env.NEXT_PUBLIC_APP_VERSION,
    userAgent: nav?.userAgent,
    online: nav ? nav.onLine : undefined,
  };
}

async function outboxSummary(db: LocalDb, now: number): Promise<Diagnostics["outbox"]> {
  const out: Diagnostics["outbox"] = { total: 0, byStatus: {}, byEntityType: {}, byOp: {}, oldestPendingAgeMs: null, attempts: {} };
  if (!db.tables.some((t) => t.name === "outbox")) return out;
  let oldest: number | null = null;
  // Only structural fields are read; payload / entityId / opId are never touched.
  await db.table("outbox").each((r: Record<string, unknown>) => {
    out.total++;
    const status = oneOf(STATUSES, r.status);
    bump(out.byStatus, status);
    bump(out.byEntityType, oneOf(ENTITY_TYPES, r.entityType));
    bump(out.byOp, oneOf(OPS, r.op));
    const attempts = num(r.attempts) ?? 0;
    bump(out.attempts, attempts >= 5 ? "5+" : String(Math.max(0, Math.floor(attempts))));
    const created = num(r.createdAt);
    if (status === "pending" && created !== null && (oldest === null || created < oldest)) oldest = created;
  });
  out.oldestPendingAgeMs = oldest === null ? null : Math.max(0, now - oldest);
  return out;
}

async function journalSummary(db: LocalDb): Promise<Diagnostics["restoreJournal"]> {
  const out: Diagnostics["restoreJournal"] = {
    entries: 0,
    byState: {},
    latestState: null,
    latestMode: null,
    latestBatchesDone: null,
    latestBatchesTotal: null,
    latestHadError: false,
  };
  if (!db.tables.some((t) => t.name === "backupJournal")) return out;
  let latest: Record<string, unknown> | null = null;
  await db.table("backupJournal").each((r: Record<string, unknown>) => {
    out.entries++;
    bump(out.byState, oneOf(JOURNAL_STATES, r.state));
    if (!latest || (num(r.startedAt) ?? 0) >= (num(latest.startedAt) ?? 0)) latest = r;
  });
  const l = latest as Record<string, unknown> | null;
  if (l) {
    out.latestState = oneOf(JOURNAL_STATES, l.state);
    out.latestMode = oneOf(JOURNAL_MODES, l.mode);
    out.latestBatchesDone = num(l.batchesDone);
    out.latestBatchesTotal = num(l.batchesTotal);
    out.latestHadError = typeof l.error === "string" && l.error.length > 0; // the message itself may quote data: boolean only
  }
  return out;
}

export async function buildDiagnostics(db: LocalDb, profile: DiagnosticsProfile, env: DiagnosticsEnv = defaultDiagnosticsEnv()): Promise<Diagnostics> {
  const now = env.now();
  // Counts are derived from the LIVE schema, so a table added later is counted (or visibly absent) by construction.
  const rowCounts: Record<string, number> = {};
  // Table names are schema constants (never user data), so they are exported as they are.
  for (const table of db.tables) rowCounts[table.name] = await table.count();
  const totalRows = Object.values(rowCounts).reduce((a, b) => a + b, 0);

  let storage: Diagnostics["storage"] = { available: false, usageBytes: null, quotaBytes: null, persisted: null };
  if (env.storage) {
    try {
      const s = await env.storage();
      storage = { available: s.usage !== null || s.quota !== null || s.persisted !== null, usageBytes: num(s.usage), quotaBytes: num(s.quota), persisted: bool(s.persisted) };
    } catch {
      // storage estimate is best effort
    }
  }

  const sw = env.serviceWorker;
  const browser = browserOf(env.userAgent);
  return {
    kind: "planexa-diagnostics",
    exportVersion: DIAGNOSTICS_VERSION,
    generatedAt: new Date(now).toISOString(),
    app: { build: buildString(env.appBuild), version: buildString(env.appVersion) },
    schema: { local: SCHEMA_VERSION, opened: num(db.verno), backupFormat: FORMAT_VERSION },
    browser,
    online: bool(env.online),
    profile: { mode: MODES.includes(profile.mode) ? profile.mode : "unknown" },
    storage,
    tables: { count: Object.keys(rowCounts).length, totalRows, rowCounts },
    outbox: await outboxSummary(db, now),
    restoreJournal: await journalSummary(db),
    serviceWorker: sw
      ? {
          supported: bool(sw.supported),
          registered: bool(sw.registered),
          controlled: bool(sw.controlled),
          installing: bool(sw.installing),
          waiting: bool(sw.waiting),
          hadError: typeof sw.error === "string" && sw.error.length > 0,
          controllerChanges: num(sw.controllerChanges),
        }
      : null,
  };
}

export const diagnosticsFilename = (d: Diagnostics): string => `planexa-diagnostics-${d.generatedAt.slice(0, 10)}.json`;
