/*
 * The client sync engine (P18). Nothing here touches the network unless the profile's link row exists and is on.
 * One cycle: account check -> lease -> pull -> (build ops, persist bytes, push, acknowledge) -> pull -> tidy.
 */
import type { Table } from "dexie";
import { announceLocalChange } from "../db/change-bus";
import { profileIdForAccount } from "../db/registry";
import type { LocalDb, ProfileId } from "../db";
import { createAdapterCtx, joinKey } from "./ctx";
import { safeLocalStorage } from "../boot/prefs";
import { merge3, same } from "./merge";
import { recoverAsNew as recoverCopy, Refused, type RecoverResult } from "./recover";
import { scanStays, type Stays } from "./stays";
import { adoptServerId, commit, ensureRecord, evaluate, getRecord, ingest, recordByLocal, setAside, settle, type Core } from "./records";
import { idsTable, opsTable, readLink, readScopes, recordsTable, recoveryTable, scopeKey, stateTable } from "./tables";
import { SyncHttpError, SyncNetworkError, type PullPage, type PushResult, type ScopeInfo, type SyncTransport } from "./transport";
import type { Fields, LeaseRow, LinkRow, OpRow, RecordRow, RecoveryRow, ScopeRow, SyncRegistry } from "./types";

export const CONSENT_VERSION = "p18-1";
const LEASE_MS = 60_000;
/** Further rounds of one cycle while the last one moved something (a parent before its files, files before records). */
const MAX_PASSES = 10;
/** How long one session answer serves a cycle, at most (and only while the session stamp has not moved). */
const SESSION_SHARE_MS = 10_000;
const BATCH_OPS = 50;
const BATCH_BYTES = 120 * 1024;
/** Refusals that store no server receipt: the same opId is sent again later. */
const RETRYABLE = new Set([
  "ACCOUNT_SUSPENDED", "WORKSPACE_READ_ONLY", "COMMERCIAL_ENTITLEMENT_REQUIRED", "FEATURE_KILLED", "FEATURE_DISABLED",
  "NOTIFICATIONS_PAUSED", "SHARED_ACTIVATION_GATED", "PROJECT_NOT_INDIVIDUAL", "FUTURE_DATE", "ACCOUNT_ARCHIVED", "BUDGET_ARCHIVED",
  "FILE_ATTACH_IN_PROGRESS", "RATE_LIMITED",
]);
/** Worth a few more tries, then shown: the server cannot tell an infected source file from a busy scanner. */
const RETRY_LIMITS: Record<string, number> = { FILE_SOURCE_UNREADABLE: 5 };
const WRITABLE = new Set(["ACTIVE"]);
const WITH_DATA = new Set(["ACTIVE", "ARCHIVED"]);
/** What the feed of an archived Project stops showing without deleting it (no file grant exists there). */
const HIDDEN_BY_ARCHIVE = new Set(["PROJECT_FILE", "PROJECT_FILE_FOLDER"]);

export interface SyncEngineOptions {
  db: LocalDb;
  registry: SyncRegistry;
  transport: SyncTransport;
  /** The signed-in server user id (from the session, never from /sync), or null. */
  sessionAccountId: () => Promise<string | null>;
  /** Moves when any tab changes who is signed in; null = ask every time. Absent = ask every time. */
  sessionStamp?: () => string | null;
  /** Id of the open profile: an account profile only ever links to its own account. */
  profileId?: ProfileId;
  now?: () => number;
  /** Where the browser keeps settings (for the report of what stays on this device). */
  storage?: Pick<Storage, "getItem"> | null;
  tabId?: string;
  pageLimit?: number;
}

export type CycleState = "off" | "synced" | "pending" | "busy" | "paused" | "offline" | "backoff";
export interface CycleReport {
  state: CycleState;
  reason?: string;
  retryAfterSeconds?: number;
  /** Local changes sync cannot send (see status().waiting); never reported as synced. */
  waiting?: number;
  /** Stopped while still moving: run again soon. */
  more?: boolean;
  /** Project feeds that could not be read this time. */
  scopeErrors?: string[];
  applied: number;
  pushed: number;
}

export interface SyncPreview {
  accountId: string;
  /** What Turn on Sync would do. There is no replace and no silent merge. */
  action: "upload" | "download" | "merge" | "nothing";
  localOnly: Record<string, number>;
  cloudOnly: Record<string, number>;
  /** Same id on both sides. */
  matched: Record<string, number>;
  /** Matched records whose content differs: the person decides. */
  differing: Record<string, number>;
  /** Server entity types in the cloud that this build cannot show yet. */
  unsupportedCloud: Record<string, number>;
  /** Local tables with data that no adapter syncs: "only on this device". */
  onlyOnThisDevice: Record<string, number>;
}

/** Server types that are not user data of their own, with why nothing is missing without them. */
const NOT_SHOWN_HERE: Readonly<Record<string, string>> = {
  FOCUS_SESSION: "a server-timed session; its recorded time arrives as TIME_ENTRY",
};
/** Outbox rows no adapter maps, because the same change is carried by the row of another entity. */
const CARRIED_ELSEWHERE: Readonly<Record<string, string>> = {
  "voice-capture": "the recording is its file row and its inbox row",
  projectDocumentVersion: "written together with its document",
};

class LeaseLost extends Error {}
class AccountChanged extends Error {
  constructor(readonly account: string | null) {
    super("The signed-in account changed during the cycle");
  }
}

/** Only the server saying so restarts a feed; per-operation conflicts come inside a 200 result. */
const isResync = (error: unknown) => error instanceof SyncHttpError && error.status === 409 && error.code === "RESYNC_REQUIRED";

const SYNC_TABLES = ["syncState", "syncRecords", "syncOps", "syncIds", "syncRecovery", "outbox"];
/** Never reported as user data that stays on this device. */
const BOOKKEEPING = new Set([...SYNC_TABLES, "meta", "drafts", "schemaLog", "backupJournal", "backupDirtyCarry", "focusMeta", "focusSession"]);

export function createSyncEngine(options: SyncEngineOptions) {
  const { db, registry, transport } = options;
  const now = options.now ?? Date.now;
  const tabId = options.tabId ?? crypto.randomUUID();
  const ctx = createAdapterCtx(db, now);
  const byType = new Map(registry.adapters.map((adapter) => [adapter.type, adapter]));
  if (byType.size !== registry.adapters.length) throw new Error("Two sync adapters name the same entity type");
  const core: Core = { db, ctx, registry, byType };
  // Looked up each time: the repositories may register coupled tables after the engine is created.
  const tableNames = () => [
    ...new Set([...SYNC_TABLES, ...registry.adapters.flatMap((a) => a.tables), ...(registry.projects?.tables ?? []), ...(registry.projects?.dbTables?.(db) ?? [])]),
  ];
  const tables = (): Table[] => tableNames().map((name) => db.table(name));

  const read = <T>(work: () => Promise<T>) => db.transaction("r", tables(), work);
  async function write<T>(work: () => Promise<T>, fenced = false): Promise<T> {
    const result = await db.transaction("rw", tables(), async () => {
      if (fenced) {
        const lease = (await stateTable(db).get("lease")) as LeaseRow | undefined;
        if (lease?.owner !== tabId) throw new LeaseLost();
        await stateTable(db).put({ key: "lease", owner: tabId, until: now() + LEASE_MS });
      }
      return work();
    });
    announceLocalChange(db.name, tableNames());
    return result;
  }

  /** `alone` = the Web Lock is held, so another tab's row was left by a page that is gone (a reload mid-cycle). */
  const acquireLease = (alone: boolean) =>
    write(async () => {
      const lease = (await stateTable(db).get("lease")) as LeaseRow | undefined;
      if (!alone && lease && lease.owner !== tabId && lease.until > now()) return false;
      await stateTable(db).put({ key: "lease", owner: tabId, until: now() + LEASE_MS });
      return true;
    });
  const releaseLease = () =>
    write(async () => {
      const lease = (await stateTable(db).get("lease")) as LeaseRow | undefined;
      if (lease?.owner === tabId) await stateTable(db).delete("lease");
    });

  /** The answer this cycle shares. */
  let session: { account: string | null; stamp: string; at: number } | null = null;
  async function askAccount(): Promise<string | null> {
    // Read before asking: a change made while the answer is under way retires it.
    const stamp = options.sessionStamp?.() ?? null;
    session = null;
    const account = await options.sessionAccountId();
    if (stamp !== null) session = { account, stamp, at: now() };
    return account;
  }

  /**
   * Cookies are shared by tabs: the account is checked again before anything that could cross accounts. The cycle's
   * answer is reused only while no tab has touched the session; `fresh` where the server itself would not refuse
   * another account (a feed read from its start).
   */
  async function assertAccount(fresh = false): Promise<void> {
    const shared = !fresh && session && session.stamp === options.sessionStamp?.() && now() - session.at < SESSION_SHARE_MS ? session : null;
    const account = shared ? shared.account : await askAccount().catch((error: unknown) => {
      if (error instanceof SyncHttpError) throw error;
      throw new SyncNetworkError();
    });
    const link = await read(() => readLink(db));
    if (!link || link.status === "off" || account !== link.accountId) throw new AccountChanged(account);
  }

  async function scopeRow(scopeId: string): Promise<ScopeRow> {
    return (
      ((await stateTable(db).get(scopeKey(scopeId))) as ScopeRow | undefined) ??
      { key: scopeKey(scopeId), scopeId, gen: 0, sweeping: false, status: "ACTIVE", mode: "READ_WRITE" }
    );
  }
  const setLink = (patch: Partial<LinkRow>) =>
    write(async () => {
      const link = await readLink(db);
      // A link the person switched off (possibly while this cycle ran) is only ever changed by `enable`.
      if (link && link.status !== "off") await stateTable(db).put({ ...link, ...patch });
    });

  /** Local records an outbox row stands for. Rows of types without an adapter stay untouched. */
  async function refsOf(row: Parameters<Core["registry"]["adapters"][number]["outbox"][string]>[0]) {
    const refs: { type: string; localId: string }[] = [];
    let handled = false;
    /*
     * Dexie follows its transaction only across about a hundred native awaits in a row; after that its next call runs
     * outside, and the transaction commits under the work (PrematureCommitError). The maps below are mostly plain
     * functions, and rows of one item need no further read: this request per row starts the count again.
     */
    await stateTable(db).get("lease");
    for (const adapter of registry.adapters) {
      const map = adapter.outbox[row.entityType];
      if (!map) continue;
      handled = true;
      for (const localId of await map(row, db)) refs.push({ type: adapter.type, localId });
    }
    return handled ? refs : null;
  }
  const outboxSince = (watermark: number) => db.outbox.where(":id").above(watermark).toArray();

  // ── upload plan ──────────────────────────────────────────────────────────────────────────────────────────────
  async function planTypes(): Promise<void> {
    await write(async () => {
      const link = (await readLink(db))!;
      const version = (a: (typeof registry.adapters)[number]) => `${a.type}@${a.version ?? 1}`;
      const missing = registry.adapters.filter((a) => !link.catalog.includes(version(a)));
      if (!missing.length) return;
      for (const adapter of missing) {
        // Records synced before are compared again too (edits and deletes made while Sync was off).
        for (const record of await recordsTable(db).where("type").equals(adapter.type).toArray()) await recordsTable(db).put({ ...record, planned: 1 });
        for (const localId of await adapter.listLocal(ctx)) {
          const record = await ensureRecord(core, adapter.type, localId);
          await recordsTable(db).put({ ...record, planned: 1 });
        }
        // Records pulled before this adapter existed were kept: apply them now.
        // Only what has something to apply: a loop of calls that read nothing would lose the transaction (see refsOf).
        for (const record of await recordsTable(db).where("type").equals(adapter.type).toArray()) if (record.shadow) await settle(core, record);
      }
      await stateTable(db).put({ ...link, catalog: [...link.catalog, ...missing.map(version)] });
    }, true);
  }

  // ── pull ─────────────────────────────────────────────────────────────────────────────────────────────────────
  async function applyPage(scopeId: string, page: PullPage, info: ScopeInfo | undefined): Promise<void> {
    await write(async () => {
      const scope = await scopeRow(scopeId);
      if (page.reset) {
        scope.gen += 1;
        scope.sweeping = true;
      }
      if (info) {
        scope.projectId = info.projectId;
        scope.mode = info.mode;
        if (info.mode === "READ_WRITE") scope.own = true;
      }
      scope.status = page.status;
      // Saved before the items: adapters read the mode while writing them (who authored a row).
      await stateTable(db).put(scope);
      // Only the person's own archived Project keeps what the archive hides. Everything else that leaves a feed is
      // removed, so reduced access on a shared Project is always honoured.
      const kept = page.status === "ARCHIVED" && scope.own ? HIDDEN_BY_ARCHIVE : new Set<string>();
      for (const item of page.items) if (!(item.removed && kept.has(item.entity))) await ingest(core, item, scopeId, scope.gen, false, scope.sweeping);
      if (scope.sweeping && page.phase === "INCREMENTAL" && !page.hasMore) {
        await sweep(scope, kept);
        scope.sweeping = false;
      }
      scope.cursor = page.cursor ?? undefined;
      scope.epoch = page.epoch ?? undefined;
      scope.lastPulledAt = page.serverTime;
      await stateTable(db).put(scope);
    }, true);
  }

  const LEDGER = "FINANCE_TRANSACTION";
  /** Records a finished bootstrap did not deliver were deleted on the server. Unsent local edits are kept. */
  async function sweep(scope: ScopeRow, kept: ReadonlySet<string>): Promise<void> {
    const stale = await recordsTable(db)
      .where("scope")
      .equals(scope.scopeId)
      .filter((r) => r.gen < scope.gen && r.rev > 0 && !r.deleted && byType.has(r.type) && !kept.has(r.type))
      .toArray();
    // Records only held for later (no adapter yet, or not writable yet) that the server no longer has.
    await recordsTable(db)
      .where("scope")
      .equals(scope.scopeId)
      .filter((r) => r.gen < scope.gen && !!r.shadow && (r.rev === 0 || !byType.has(r.type)) && !r.planned)
      .delete();
    // The ledger is never hard-deleted on the server: a transaction it did not deliver is kept here and named, not
    // dropped (the server leaves out a row it cannot read).
    for (const record of await recordsTable(db).where("scope").equals(scope.scopeId).filter((r) => r.type === LEDGER && (r.undelivered === true || r.gen < scope.gen)).toArray()) {
      const missing = record.gen < scope.gen && record.rev > 0 && !record.deleted;
      if (missing !== !!record.undelivered) await recordsTable(db).put({ ...record, undelivered: missing || undefined, differs: missing || undefined });
    }
    for (const record of stale.filter((r) => r.type !== LEDGER).sort((a, b) => byType.get(b.type)!.order - byType.get(a.type)!.order)) {
      record.shadow = { rev: record.rev, deleted: true, data: null };
      await recordsTable(db).put(record);
      await settle(core, record);
      const left = await getRecord(core, record.key);
      if (left?.shadow) await evaluate(core, left, 0); // edited here: preserved in recovery, the delete stands
    }
  }

  /** Access removed: the project's local data goes away; unsent own edits are preserved first. */
  async function purge(scope: ScopeRow): Promise<void> {
    await write(async () => {
      if (!registry.projects || !scope.projectId) return;
      const projectLocalId = await ctx.localId(registry.projects.entityType, scope.projectId);
      const records = await recordsTable(db).where("scope").equals(scope.scopeId).toArray();
      const link = (await readLink(db))!;
      // Provably on the server = synced, no pending request or decision, and unchanged since.
      const clean = new Set<string>();
      for (const record of records) {
        const adapter = byType.get(record.type);
        if (!adapter || !record.rev || record.shadow || record.blocked || (await opsTable(db).where("recordKey").equals(record.key).count())) continue;
        const local = await adapter.read(ctx, record.localId);
        if (local?.fields && same(local.fields, record.base)) clean.add(joinKey(record.type, record.localId));
      }
      const { removed, unsent } = await registry.projects.purge(ctx, projectLocalId, clean);
      const ids = new Set(Object.values(removed).flatMap((rows) => rows.map((row) => (row as { id?: string }).id)));
      await db.outbox.where(":id").above(link.watermark).filter((row) => ids.has(row.entityId) || row.entityId === projectLocalId).delete();
      // Everything that was only here is set aside (file bytes stay in their own tables, listed by the entry).
      if (Object.keys(unsent).length) {
        const project = { key: joinKey("PROJECT", scope.projectId), type: "PROJECT", localId: projectLocalId, base: null } as RecordRow;
        await setAside(core, project, "access-revoked", unsent, null);
      }
      for (const record of records) {
        for (const op of await opsTable(db).where("recordKey").equals(record.key).toArray()) await opsTable(db).delete(op.opId);
        await recordsTable(db).delete(record.key);
      }
      await stateTable(db).put({ ...scope, status: "ACCESS_REVOKED", cursor: undefined, sweeping: false });
    }, true);
  }

  /** Keeps unsent edits aside, soft-deletes the Project locally and forgets its feed's records and requests. */
  async function serverDeleted(scopeId: string, projectLocalId: string): Promise<void> {
    const records = await recordsTable(db).where("scope").equals(scopeId).toArray();
    const link = (await readLink(db))!;
    const gone = new Set<string>([projectLocalId]);
    // A restore names the deleted revision: one past the last seen, unless this device deleted it and was told.
    const project = await recordsTable(db).where("localKey").equals(joinKey("PROJECT", projectLocalId)).first();
    const revisionKey = `syncProjectDeleted:${projectLocalId}`;
    if (project?.rev && !(await db.meta.get(revisionKey))) await db.meta.put({ key: revisionKey, value: Math.max(project.rev, project.shadow?.rev ?? 0) + 1 });
    for (const record of records) {
      gone.add(record.localId);
      const local = await byType.get(record.type)?.read(ctx, record.localId);
      if (local?.fields && !same(local.fields, record.base)) await setAside(core, record, "deleted-elsewhere", local.fields, null);
      for (const op of await opsTable(db).where("recordKey").equals(record.key).toArray()) await opsTable(db).delete(op.opId);
      await recordsTable(db).delete(record.key);
    }
    await keepPrivate(projectLocalId, gone);
    // Rows made here and never sent have no record yet; their outbox rows go too (the soft delete keeps the data).
    await registry.projects!.softDelete(ctx, projectLocalId);
    await db.outbox.where(":id").above(link.watermark).filter((row) => gone.has(row.entityId) || (row.payload as { projectId?: string } | null)?.projectId === projectLocalId).delete();
  }

  /**
   * Private words about a task of a deleted Project that never reached the server. Their records are in the personal
   * feed, so they are still sent: the server takes them while the Project can be restored (and the restored task
   * gets them back), and refuses them, which the person is shown, once it is gone for good. A change to words the
   * server already has is set aside as a copy instead.
   */
  async function keepPrivate(projectLocalId: string, gone: ReadonlySet<string>): Promise<void> {
    const adapter = byType.get("CLIENT_RECORD");
    if (!adapter) return;
    const tasks = new Set([...gone, ...((await db.table("projectTasks").where("projectId").equals(projectLocalId).primaryKeys()) as string[])]);
    for (const localId of await adapter.listLocal(ctx)) {
      const [kind, target] = localId.split("/");
      if ((kind !== "TASK_NOTE" && kind !== "TASK_LINK") || !tasks.has(target!)) continue;
      const found = await recordByLocal(core, adapter.type, localId);
      const local = await adapter.read(ctx, localId);
      if (!local?.fields || same(local.fields, found?.base ?? null)) continue;
      if (found?.rev) await setAside(core, found, "deleted-elsewhere", local.fields, null);
      // The row goes with the Project: from here the record itself holds the words until the server answers.
      else await recordsTable(db).put({ ...(found ?? (await ensureRecord(core, adapter.type, localId))), base: local.fields, planned: 1 });
    }
  }

  async function pullScope(scopeId: string, info: ScopeInfo | undefined): Promise<number> {
    let count = 0;
    let resynced = false;
    for (;;) {
      const scope = await scopeRow(scopeId);
      if (scopeId && !info && !scope.cursor) return count;
      if (!scope.cursor) await assertAccount(true);
      let page: PullPage;
      try {
        page = await transport.pull({ ...(scopeId ? { scope: scopeId } : {}), ...(scope.cursor ? { cursor: scope.cursor } : {}), ...(options.pageLimit ? { limit: options.pageLimit } : {}) });
      } catch (error) {
        if (isResync(error) && !resynced) {
          resynced = true;
          await write(async () => stateTable(db).put({ ...(await scopeRow(scopeId)), cursor: undefined }), true);
          continue;
        }
        throw error;
      }
      if (scopeId && !WITH_DATA.has(page.status)) {
        const known = { ...scope, ...(info ? { projectId: info.projectId, mode: info.mode } : {}) };
        // Purge only on an explicit, authenticated ACCESS_REVOKED; never because something is missing.
        if (page.status === "ACCESS_REVOKED") await purge(known);
        else
          await write(async () => {
            if (registry.projects && known.projectId) {
              const local = await ctx.localId(registry.projects.entityType, known.projectId);
              // Only when it becomes deleted, not on every later cycle.
              if (page.status === "DELETED") {
                if (scope.status !== "DELETED") await serverDeleted(scopeId, local);
              }
              else await registry.projects.hold(ctx, local);
            }
            // Sent only while the deletion can still be taken back.
            await stateTable(db).put({ ...known, status: page.status, recoverableUntil: page.recoverableUntil });
          }, true);
        return count;
      }
      if (page.reset) await assertAccount(true);
      await applyPage(scopeId, page, info);
      count += page.items.length;
      if (!page.hasMore) return count;
    }
  }

  /** A record with no common base may turn out to be a local row under another id, once its parent is known. */
  async function rebind(record: RecordRow): Promise<RecordRow> {
    const adapter = byType.get(record.type);
    if (record.base !== null || !record.shadow || record.shadow.deleted || !adapter?.localIdOf) return record;
    const localId = await adapter.localIdOf(ctx, record.id, record.shadow.data);
    if (!localId || localId === record.localId) return record;
    const other = await recordByLocal(core, record.type, localId);
    if (other && other.key !== record.key) {
      if (other.rev) return record;
      await recordsTable(db).delete(other.key);
    }
    const moved = { ...record, localId, localKey: joinKey(record.type, localId) };
    await idsTable(db).put({ key: moved.localKey, server: record.key });
    await recordsTable(db).put(moved);
    return moved;
  }

  async function followMode(info: ScopeInfo): Promise<void> {
    // An archived Project is read-only through its own status, not through a hold (it can be unarchived).
    if (!registry.projects || info.status !== "ACTIVE") return;
    await write(async () => {
      // Both calls are idempotent and follow the server's mode as it is now (nothing is remembered).
      const local = await ctx.localId(registry.projects!.entityType, info.projectId);
      if (info.mode === "READ_ONLY") await registry.projects!.hold(ctx, local);
      else await registry.projects!.release(ctx, local);
    }, true);
  }

  /** One unreadable Project feed never stops the others or the personal pushes. */
  async function pullAll(errors: Set<string>): Promise<number> {
    let count = await pullScope("", undefined);
    if (!registry.projects) return count;
    const skippable = (error: unknown) => error instanceof SyncHttpError && error.status !== 401 && error.status !== 429 && error.status !== 426;
    let listed: ScopeInfo[] = [];
    try {
      listed = await transport.scopes();
    } catch (error) {
      if (!skippable(error)) throw error;
      errors.add(`scopes:${(error as SyncHttpError).code ?? (error as SyncHttpError).status}`);
    }
    const known = (await read(() => readScopes(db))).filter((s) => s.scopeId && s.status !== "ACCESS_REVOKED");
    for (const id of new Set([...listed.map((s) => s.scopeId), ...known.map((s) => s.scopeId)])) {
      const info = listed.find((s) => s.scopeId === id);
      try {
        count += await pullScope(id, info);
        if (info) await followMode(info);
      } catch (error) {
        if (!skippable(error)) throw error;
        errors.add(`${id}:${(error as SyncHttpError).code ?? (error as SyncHttpError).status}`);
      }
    }
    // Items that could not be written yet (a parent arrived later). Twice: a series unlocks its occurrence tasks.
    await write(async () => {
      for (let pass = 0; pass < 2; pass++) {
        const waiting = (await recordsTable(db).toArray()).filter((r) => r.shadow && !r.blocked).sort((a, b) => (byType.get(a.type)?.order ?? 0) - (byType.get(b.type)?.order ?? 0));
        for (const record of waiting) {
          const current = await getRecord(core, record.key);
          if (current?.shadow) await settle(core, await rebind(current));
        }
      }
    }, true);
    return count;
  }

  // ── push ─────────────────────────────────────────────────────────────────────────────────────────────────────
  async function build(): Promise<number> {
    return write(async () => {
      const link = (await readLink(db))!;
      const wanted = new Map<string, number>(); // record key -> first outbox seq
      for (const row of await outboxSince(link.watermark)) {
        for (const ref of (await refsOf(row)) ?? []) {
          const record = (await recordByLocal(core, ref.type, ref.localId)) ?? ((await byType.get(ref.type)!.read(ctx, ref.localId)) ? await ensureRecord(core, ref.type, ref.localId) : undefined);
          if (record && !wanted.has(record.key)) wanted.set(record.key, row.seq!);
        }
      }
      for (const record of await recordsTable(db).toArray())
        if ((record.planned || record.shadow) && !wanted.has(record.key)) wanted.set(record.key, 0);
      const records = (await recordsTable(db).bulkGet([...wanted.keys()])).filter((r): r is RecordRow => !!r && byType.has(r.type));
      records.sort((a, b) => byType.get(a.type)!.order - byType.get(b.type)!.order || wanted.get(a.key)! - wanted.get(b.key)!);
      let built = 0;
      const deferred: { key: string; seq: number }[] = [];
      for (const record of records) {
        const fresh = await getRecord(core, record.key);
        if (fresh && (await evaluate(core, fresh, wanted.get(record.key)!, deferred))) built += 1;
      }
      if (!built && !(await opsTable(db).where("state").anyOf("pending", "held").count())) {
        for (const { key, seq } of deferred) {
          const fresh = await getRecord(core, key);
          if (fresh && (await evaluate(core, fresh, seq))) built += 1;
        }
      }
      return built;
    }, true);
  }

  async function acknowledge(op: OpRow, result: PushResult): Promise<boolean> {
    let record = await getRecord(core, op.recordKey);
    if (!record) {
      await opsTable(db).delete(op.opId);
      return false;
    }
    const adapter = byType.get(record.type)!;
    const outcome = result.status === "DUPLICATE" ? result.originalStatus : result.status;
    const scope = await scopeRow(op.scope);
    if (outcome === "APPLIED") {
      await opsTable(db).delete(op.opId);
      if (result.resourceRef && result.resourceRef.entity === record.type) record = await adoptServerId(core, record, result.resourceRef.id);
      const resource = result.resource;
      if (result.scope) {
        const created = await scopeRow(result.scope.scopeId);
        await stateTable(db).put({ ...created, epoch: result.scope.epoch, ...(record.type === "PROJECT" ? { projectId: record.id, own: true } : {}) });
        record.scope = result.scope.scopeId;
      }
      if (resource && resource.entity === record.type) {
        record = await adoptServerId(core, record, resource.id);
        const deleted = resource.deleted || resource.data === null || !!adapter.gone?.(resource.data);
        // A replayed result (DUPLICATE) can be older than what a pull already brought: that state still has to apply.
        const newer = record.shadow && record.shadow.rev > resource.revision ? record.shadow : undefined;
        const owed = record.unwritten;
        commit(record, { rev: resource.revision, fields: deleted ? null : await adapter.toFields(ctx, resource.data), data: resource.data, deleted });
        if (newer) record.shadow = newer;
        else if (owed && !deleted) {
          const local = (await adapter.read(ctx, record.localId))?.fields;
          if (!local || !same(local, record.base) || (await adapter.write(ctx, { localId: record.localId, fields: local, data: resource.data, scopeId: record.scope })) === false) record.unwritten = true;
        }
        record.lastCommand = op.signature;
        record.conflicts = 0;
        record.gen = (await scopeRow(record.scope)).gen;
        await recordsTable(db).put(record);
      } else if (op.snapshot === null) {
        // An applied delete that returns no body: it is deleted, never to be sent again.
        commit(record, { rev: record.rev, fields: null, data: null, deleted: true });
        record.lastCommand = op.signature;
        record.planned = 0;
        await recordsTable(db).put(record);
        await stateTable(db).put({ ...scope, cursor: undefined });
      } else {
        // The stored result body expired: read the current state again instead of guessing it.
        await stateTable(db).put({ ...scope, cursor: undefined });
      }
      for (const item of result.affected ?? []) await ingest(core, item, record.scope, (await scopeRow(record.scope)).gen, true, false, result.status !== "DUPLICATE");
      return true;
    }
    const code = result.error?.code ?? "UNKNOWN";
    // A conflict without the server's record that is not a stale revision (e.g. a taken Project key) can only be
    // lifted by changing the item: it is kept as a refusal, so the next edit tries again with a new id.
    if (outcome === "CONFLICT" && (result.error?.server || code === "STALE_REVISION" || code === "CONFLICT")) {
      await opsTable(db).delete(op.opId);
      const server = result.error?.server;
      record.conflicts = (record.conflicts ?? 0) + 1;
      // Another id of the same type is adopted; an adapter whose refusals name the record acted on undoes it in `merge`.
      if (server && server.entity === record.type) {
        record = await adoptServerId(core, record, server.id);
        record.shadow = { rev: server.revision, deleted: server.deleted, data: server.data };
      } else {
        // The conflict may name the record it is about (a parent): take that state, or read the feed again.
        if (server) await ingest(core, server, record.scope, (await scopeRow(record.scope)).gen, true);
        await stateTable(db).put({ ...scope, cursor: undefined });
      }
      if ((record.conflicts ?? 0) > 3) {
        // Give up on this attempt only: a further edit (or "try again") builds a new one.
        record.conflicts = 0;
        record.blocked = "refused";
        await opsTable(db).put({ ...op, state: "rejected", error: code });
        await setAside(core, record, "refused", op.snapshot, server?.data ?? null, code);
      }
      await recordsTable(db).put(record);
      return true;
    }
    if (code === "MUTATION_ID_REUSED") {
      await opsTable(db).delete(op.opId);
      return false;
    }
    if (code === "RATE_LIMITED") limited = true;
    if (RETRYABLE.has(code) || code.startsWith("SCOPE_") || op.attempts + 1 < (RETRY_LIMITS[code] ?? 0)) {
      await opsTable(db).put({ ...op, state: "held", error: code, attempts: op.attempts + 1 });
    } else {
      // Refused: the item stays local and usable, shown with its reason; never marked as synced.
      await opsTable(db).put({ ...op, state: "rejected", error: code, attempts: op.attempts + 1 });
      record.blocked = "refused";
      await setAside(core, record, "refused", op.snapshot, null, code);
      await recordsTable(db).put(record);
    }
    return false;
  }

  const sizeOf = (op: OpRow) => new TextEncoder().encode(op.bytes).length;
  /** An item that can never be sent is set aside, instead of failing its whole batch for ever. */
  const refuse = (op: OpRow, code: string) =>
    write(async () => {
      await opsTable(db).put({ ...op, state: "rejected", error: code });
      const record = await getRecord(core, op.recordKey);
      if (!record) return;
      record.blocked = "refused";
      await setAside(core, record, "refused", op.snapshot, null, code);
      await recordsTable(db).put(record);
    }, true);

  /** Sends persisted ops (one scope per request, byte for byte) and commits their results. */
  async function send(sentHeld: Set<string>): Promise<number> {
    const prepared = await read(async () => {
      const ops = (await opsTable(db).where("state").anyOf("pending", "held").toArray()).filter((op) => !(op.state === "held" && sentHeld.has(op.opId)));
      const scopes = new Map<string, ScopeRow>();
      for (const op of ops) if (!scopes.has(op.scope)) scopes.set(op.scope, await scopeRow(op.scope));
      return { ops, scopes };
    });
    let progressed = 0;
    for (const [scopeId, scope] of prepared.scopes) {
      if (!scope.epoch || (scopeId && (!WRITABLE.has(scope.status) || scope.mode !== "READ_WRITE"))) continue;
      const queue = prepared.ops.filter((op) => op.scope === scopeId).sort((a, b) => byType.get(a.type)!.order - byType.get(b.type)!.order || a.createdSeq - b.createdSeq);
      while (queue.length) {
        const batch: OpRow[] = [];
        let size = 0;
        while (queue.length && batch.length < BATCH_OPS && (!batch.length || size + sizeOf(queue[0]!) < BATCH_BYTES)) {
          size += sizeOf(queue[0]!);
          const next = queue.shift()!;
          if (sizeOf(next) >= BATCH_BYTES) await refuse(next, "PAYLOAD_TOO_LARGE");
          else batch.push(next);
        }
        if (!batch.length) continue;
        const body = `{"epoch":${JSON.stringify(scope.epoch)},${scopeId ? `"scopeId":${JSON.stringify(scopeId)},` : ""}"operations":[${batch.map((op) => op.bytes).join(",")}]}`;
        batch.forEach((op) => sentHeld.add(op.opId));
        await assertAccount();
        let results: PushResult[];
        try {
          results = await transport.push(body);
        } catch (error) {
          if (isResync(error)) {
            session = null;
            // Keep every op; drop the cursor so the next pull brings the new epoch.
            await write(async () => stateTable(db).put({ ...(await scopeRow(scopeId)), cursor: undefined, epoch: undefined }), true);
            break;
          }
          throw error;
        }
        progressed += await write(async () => {
          let count = 0;
          for (const result of results) {
            const op = await opsTable(db).get(result.clientMutationId);
            if (op && (await acknowledge(op, result))) count += 1;
          }
          return count;
        }, true);
      }
    }
    return progressed;
  }

  /** Removes the outbox rows whose records now agree with the server. */
  async function tidy(): Promise<{ pending: number }> {
    return write(async () => {
      const link = (await readLink(db))!;
      let pending = 0;
      const clean = new Map<string, boolean>();
      const waiting = new Set<number>();
      const unsendable = new Set<string>(); // every later row of such a record is waiting too, not pending
      for (const row of await outboxSince(link.watermark)) {
        const refs = await refsOf(row);
        if (!refs) continue;
        let ok = true;
        for (const ref of refs) {
          const key = joinKey(ref.type, ref.localId);
          if (!clean.has(key)) {
            const adapter = byType.get(ref.type)!;
            const local = await adapter.read(ctx, ref.localId);
            const record = await recordByLocal(core, ref.type, ref.localId);
            const fields = local?.fields ?? null;
            if (record?.keptLocal) {
              clean.set(key, false);
              unsendable.add(key);
              waiting.add(row.seq!);
              ok = false; // the row is kept
              continue;
            }
            if (local?.waiting) {
              // Listed in status(), not counted as pending; the row is kept.
              if (record) await recordsTable(db).put({ ...record, waiting: local.waiting, planned: 0 });
              clean.set(key, false);
              unsendable.add(key);
              waiting.add(row.seq!);
              ok = false; // the row is kept
              continue;
            }
            if (record?.waiting) await recordsTable(db).put({ ...record, waiting: undefined });
            let agreed = !record ? local === null : !record.shadow && !record.blocked && !(await opsTable(db).where("recordKey").equals(record.key).count());
            if (agreed && record?.differs && same(fields, record.base)) await recordsTable(db).put({ ...record, differs: undefined });
            if (agreed && record && !same(fields, record.base)) {
              // Differences no command can express do not stay pending, but they are remembered and named.
              agreed = fields !== null && record.base !== null
                ? !(await adapter.command(ctx, { localId: ref.localId, id: record.id, desired: fields, server: record.base, serverData: record.baseData, rev: record.rev, serverDeleted: record.deleted }))
                : false;
              if (agreed) await recordsTable(db).put({ ...record, differs: true });
            }
            clean.set(key, agreed);
          }
          if (unsendable.has(key)) waiting.add(row.seq!);
          ok &&= clean.get(key)!;
        }
        if (ok) await db.outbox.delete(row.seq!);
        else if (!waiting.has(row.seq!)) pending += 1;
      }
      pending += (await recordsTable(db).filter((r) => r.planned === 1).count()) + (await opsTable(db).count());
      return { pending };
    }, true);
  }

  /** What no adapter carries, counted once per cycle. A scan that fails never reads as "nothing stays here". */
  async function scan(): Promise<void> {
    let stays: Stays[];
    try {
      stays = await scanStays(db, options.storage === undefined ? safeLocalStorage() : options.storage);
    } catch (error) {
      console.error("Could not check what stays on this device", error);
      stays = [{ gap: "unchecked", count: 1 }];
    }
    await write(async () => stateTable(db).put({ key: "stays", items: stays } as unknown as ScopeRow), true);
  }

  /** A command was answered RATE_LIMITED: its op is kept and sent again after a pause. */
  let limited = false;

  async function cycle(alone: boolean): Promise<CycleReport> {
    const report: CycleReport = { state: "off", applied: 0, pushed: 0 };
    const link = await read(() => readLink(db));
    if (!link || link.status === "off") return report;
    let waitFor: number | undefined;
    const account = await askAccount().catch((error: unknown) => {
      if (error instanceof SyncHttpError && error.status === 429) waitFor = error.retryAfter ?? 60;
      return undefined;
    });
    if (waitFor !== undefined) return { ...report, state: "backoff", reason: "rate-limited", retryAfterSeconds: waitFor };
    if (account === undefined) return { ...report, state: "offline" };
    if (account !== link.accountId) {
      // Signed out, or somebody else: nothing of this profile is ever sent to another account.
      const reason = account === null ? "auth" : "account";
      await setLink({ status: "paused", pausedReason: reason });
      return { ...report, state: "paused", reason };
    }
    if (link.status === "paused" && link.pausedReason === "user") return { ...report, state: "paused", reason: "user" };
    if (!(await acquireLease(alone))) return { ...report, state: "busy" };
    try {
      const status = await transport.status();
      await write(async () => stateTable(db).put({ ...(await scopeRow("")), epoch: status.epoch }), true);
      await planTypes();
      const errors = new Set<string>();
      report.applied += await pullAll(errors);
      limited = false;
      ctx.throttled = undefined;
      /*
       * One pass can only do what the last one made possible: files wait for their Project to reach the cloud, their
       * records for the files, and a few files go at a time. So it goes round again while something moved, instead of
       * leaving the rest to the next timed cycle.
       */
      // Both once per cycle, not per pass: a held command is sent once, a failed transfer is tried once.
      const sentHeld = new Set<string>();
      ctx.failed = new Set();
      for (let pass = 0; ; pass++) {
        ctx.moved = 0;
        for (const adapter of registry.adapters) await adapter.prepare?.(ctx, (fresh) => assertAccount(fresh));
        let sent = 0;
        for (let round = 0; round < 40; round++) {
          const built = await build();
          const acked = await send(sentHeld);
          sent += acked;
          if (!acked && !built) break;
          if (!acked) break;
        }
        report.pushed += sent;
        if (!sent && !ctx.moved) break;
        report.applied += await pullAll(errors);
        if (limited || ctx.throttled !== undefined) break;
        if (pass + 1 >= MAX_PASSES) {
          report.more = true;
          break;
        }
      }
      if (errors.size) report.scopeErrors = [...errors];
      const { pending } = await tidy();
      await scan();
      await setLink({ status: "linked", pausedReason: undefined });
      const waiting = await read(() => recordsTable(db).filter((r) => !!r.waiting && !r.acknowledged).count());
      if (waiting) report.waiting = waiting;
      const wait = Math.max(limited ? 60 : 0, ctx.throttled ?? 0);
      if (wait) return { ...report, state: "backoff", reason: "rate-limited", retryAfterSeconds: wait };
      return { ...report, state: pending || waiting ? "pending" : "synced" };
    } catch (error) {
      if (error instanceof LeaseLost) return { ...report, state: "busy" };
      if (error instanceof AccountChanged) {
        const reason = error.account === null ? "auth" : "account";
        await setLink({ status: "paused", pausedReason: reason });
        return { ...report, state: "paused", reason };
      }
      if (error instanceof SyncHttpError) {
        // A refusal right after another tab changed the cookie (e.g. a cursor signed for the owner) is that, nothing else.
        const account = await askAccount().catch(() => undefined);
        if (account !== undefined && account !== link.accountId) {
          const reason = account === null ? "auth" : "account";
          await setLink({ status: "paused", pausedReason: reason });
          return { ...report, state: "paused", reason };
        }
        if (error.status === 401 || error.status === 403) {
          await setLink({ status: "paused", pausedReason: "auth" });
          return { ...report, state: "paused", reason: error.code ?? "auth" };
        }
        if (error.status === 426) {
          await setLink({ status: "paused", pausedReason: "upgrade" });
          return { ...report, state: "paused", reason: "upgrade" };
        }
        return { ...report, state: "backoff", reason: error.status === 429 ? "rate-limited" : (error.code ?? `HTTP_${error.status}`), retryAfterSeconds: error.retryAfter ?? 30 };
      }
      if (error instanceof SyncNetworkError) return { ...report, state: "offline" };
      throw error;
    } finally {
      await releaseLease();
    }
  }

  /** One cycle; only one tab of the profile runs at a time (Web Locks when present, the DB lease always). */
  function runOnce(): Promise<CycleReport> {
    const locks = (globalThis.navigator as Navigator | undefined)?.locks;
    if (!locks) return cycle(false);
    return locks.request(`planexa-sync-${db.name}`, { ifAvailable: true }, async (lock): Promise<CycleReport> =>
      lock ? cycle(true) : { state: "busy", applied: 0, pushed: 0 },
    ) as unknown as Promise<CycleReport>;
  }

  // ── turning on / off ─────────────────────────────────────────────────────────────────────────────────────────
  async function assertBinding(accountId: string): Promise<void> {
    if ((await options.sessionAccountId()) !== accountId) throw new Error("SYNC_ACCOUNT_NOT_SIGNED_IN");
    if (options.profileId?.startsWith("acct-") && options.profileId !== (await profileIdForAccount(accountId))) throw new Error("SYNC_ACCOUNT_MISMATCH");
    const link = await read(() => readLink(db));
    // Data once linked to an account is never offered to another one.
    if (link && link.accountId !== accountId) throw new Error("SYNC_ACCOUNT_MISMATCH");
  }

  /** Read only: nothing is written here or on the server. */
  async function preview(accountId: string): Promise<SyncPreview> {
    await assertBinding(accountId);
    await transport.status();
    const cloud = new Map<string, unknown>();
    const listed = registry.projects ? await transport.scopes() : [];
    for (const scope of ["", ...listed.filter((s) => WITH_DATA.has(s.status)).map((s) => s.scopeId)]) {
      let cursor: string | undefined;
      for (;;) {
        const page = await transport.pull({ ...(scope ? { scope } : {}), ...(cursor ? { cursor } : {}) });
        for (const item of page.items) {
          const key = joinKey(item.entity, item.id);
          if (item.deleted || item.removed || byType.get(item.entity)?.untouched?.(item.revision) || byType.get(item.entity)?.gone?.(item.data)) cloud.delete(key);
          else cloud.set(key, item.data);
        }
        cursor = page.cursor ?? undefined;
        if (!page.hasMore) break;
      }
    }
    const result: SyncPreview = { accountId, action: "nothing", localOnly: {}, cloudOnly: {}, matched: {}, differing: {}, unsupportedCloud: {}, onlyOnThisDevice: {} };
    const add = (into: Record<string, number>, key: string, count = 1) => void (into[key] = (into[key] ?? 0) + count);
    await read(async () => {
      // Items whose content travels in a second record (cloud key -> data of that record), and the local ids of those.
      const carried = new Map<string, unknown>();
      const second = new Set<string>();
      for (const adapter of registry.adapters) {
        if (!adapter.previewCopy) continue;
        const data = new Map(cloud);
        for (const [key, copy] of adapter.previewCopy.fold(cloud)) carried.set(key, { key: copy, data: data.get(copy) });
      }
      for (const adapter of registry.adapters) {
        if (adapter.deviceOnly) {
          const count = (await adapter.listLocal(ctx)).length;
          if (count) add(result.onlyOnThisDevice, adapter.type, count);
          continue;
        }
        for (const localId of await adapter.listLocal(ctx)) {
          if (second.has(joinKey(adapter.type, localId))) continue;
          const mapped = await idsTable(db).get(joinKey(adapter.type, localId));
          const key = mapped?.server ?? joinKey(adapter.type, localId.toLowerCase());
          const copy = adapter.previewCopy;
          if (copy) second.add(joinKey(copy.type, copy.id(localId)));
          if (!cloud.has(key)) add(result.localOnly, adapter.type);
          else {
            add(result.matched, adapter.type);
            const other = carried.get(key) as { key: string; data: unknown } | undefined;
            // Carried in a second record: that record is what there is to compare.
            const holder = other ? byType.get(copy!.type)! : adapter;
            const local = await holder.read(ctx, other ? copy!.id(localId) : localId);
            if (!same(local?.fields ?? null, await holder.toFields(ctx, other ? other.data : cloud.get(key)))) add(result.differing, adapter.type);
            cloud.delete(key);
          }
        }
      }
      for (const key of cloud.keys()) {
        const type = key.slice(0, key.indexOf("|"));
        add(byType.has(type) ? result.cloudOnly : result.unsupportedCloud, type);
      }
    });
    const covered = new Set(tableNames());
    for (const table of db.tables) {
      if (covered.has(table.name) || BOOKKEEPING.has(table.name)) continue;
      const count = await table.count();
      if (count) result.onlyOnThisDevice[table.name] = count;
    }
    const some = (record: Record<string, number>) => Object.keys(record).length > 0;
    const local = some(result.localOnly) || some(result.matched);
    // Types this build cannot show (and server defaults such as settings) are reported, but do not make it a merge.
    const remote = some(result.cloudOnly) || some(result.matched);
    result.action = local && remote ? "merge" : local ? "upload" : remote ? "download" : "nothing";
    return result;
  }

  /** The explicit "Turn on Sync". `confirm` must name what the preview said would happen. */
  async function enable(input: { accountId: string; confirm: SyncPreview["action"] }): Promise<void> {
    const current = await preview(input.accountId);
    if (current.action !== input.confirm) throw new Error(`SYNC_PREVIEW_CHANGED:${current.action}`);
    await write(async () => {
      const link = await readLink(db);
      if (link && link.accountId !== input.accountId) throw new Error("SYNC_ACCOUNT_MISMATCH");
      const last = await db.outbox.orderBy("seq").last();
      // Off -> on: keep the agreed bases (they make the merge exact), start the feeds again, plan everything again.
      for (const scope of await readScopes(db)) await stateTable(db).put({ ...scope, cursor: undefined });
      await opsTable(db).clear();
      await recordsTable(db).toCollection().modify((r) => {
        if (r.blocked === "refused") delete r.blocked;
      });
      await stateTable(db).put({
        key: "link",
        accountId: input.accountId,
        status: "linking",
        watermark: last?.seq ?? 0,
        consent: { textVersion: CONSENT_VERSION, at: now() },
        catalog: [],
      });
    });
  }

  /** Stops syncing. Local data and outbox rows are kept; queued requests are dropped and rebuilt on the next enable. */
  async function disable(): Promise<void> {
    await write(async () => {
      const link = await readLink(db);
      if (link) await stateTable(db).put({ ...link, status: "off" });
      await opsTable(db).clear();
      await stateTable(db).delete("lease");
    });
  }

  const listRecovery = (): Promise<RecoveryRow[]> => read(() => recoveryTable(db).toArray());

  /** A conflict or a set-aside entry: keep this device's version, or take the cloud's. */
  async function resolve(recoveryId: string, choice: "mine" | "theirs"): Promise<void> {
    await write(async () => {
      const entry = await recoveryTable(db).get(recoveryId);
      if (!entry) return;
      const record = await getRecord(core, entry.recordKey);
      if (record && entry.kind === "refused") {
        // Try again as the item is now (or, with "theirs", stop asking).
        await opsTable(db).where("recordKey").equals(record.key).delete();
        delete record.blocked;
        delete record.lastCommand;
        record.conflicts = 0;
        record.planned = choice === "mine" ? 1 : 0;
        // Never on the server: "theirs" has nothing to take, so it means the item stays on this device only.
        if (choice === "theirs" && !record.base) record.keptLocal = true;
        else delete record.keptLocal;
        const adapter = byType.get(record.type);
        // "theirs": the person gives up their change and takes the cloud's version, when there is one.
        if (choice === "theirs" && adapter && record.base && !record.deleted)
          await adapter.write(ctx, { localId: record.localId, fields: record.base, data: record.baseData, scopeId: record.scope });
        await recordsTable(db).put(record);
      }
      if (record && entry.kind === "conflict") {
        const adapter = byType.get(record.type)!;
        const state = record.shadow ?? { rev: record.rev, deleted: record.deleted, data: record.baseData };
        const fields: Fields | null = state.deleted ? null : await adapter.toFields(ctx, state.data);
        // A write that cannot happen yet keeps the question open: going on would send the other choice.
        const write = async (values: Fields) => (await adapter.write(ctx, { localId: record.localId, fields: values, data: state.data, scopeId: record.scope })) !== false;
        let owed = false;
        if (choice === "theirs") {
          if (!fields) await adapter.remove(ctx, record.localId);
          else if (!(await write(fields))) return;
        } else {
          // "Mine" wins where this device changed something. What only the other device changed is taken in, never sent
          // back stale.
          const own = (await adapter.read(ctx, record.localId))?.fields;
          if (own && fields) {
            const merged = merge3(record.base, own, fields, []).fields;
            if (!same(merged, own) || same(merged, fields)) {
              if (!(await write(merged))) return;
            } else owed = true;
          }
        }
        commit(record, { rev: state.rev, fields, data: state.data, deleted: state.deleted });
        if (owed) record.unwritten = true;
        delete record.blocked;
        delete record.lastCommand;
        record.planned = 1;
        await recordsTable(db).put(record);
      }
      await recoveryTable(db).delete(recoveryId);
    });
  }

  /** "Recover as new" of a deletion copy: a new item from it, once (recover.ts). The original stays deleted. */
  async function recoverAsNew(recoveryId: string): Promise<RecoverResult> {
    try {
      return await write(() => recoverCopy(core, recoveryId));
    } catch (error) {
      if (error instanceof Refused) return { ok: false, reason: error.reason };
      throw error;
    }
  }

  /** Undo of "keep only on this device": the item is offered to the server again. */
  async function shareAgain(recordKey: string): Promise<void> {
    await write(async () => {
      if (!(await getRecord(core, recordKey))?.keptLocal) return;
      const all = await recordsTable(db).toArray();
      const share = [recordKey];
      for (const key of share) {
        const record = all.find((r) => r.key === key)!;
        delete record.keptLocal;
        delete record.keptWith;
        record.planned = 1;
        await recordsTable(db).put(record);
        // What was kept only because of it goes back with it.
        share.push(...all.filter((r) => r.keptWith === key).map((r) => r.key));
      }
    });
  }

  /** A waiting item the person leaves on this device on purpose (`on` false = ask about it again). */
  async function leaveHere(recordKey: string, on = true): Promise<void> {
    await write(async () => {
      const record = await getRecord(core, recordKey);
      if (!record?.waiting) return;
      if (on) record.acknowledged = true;
      else delete record.acknowledged;
      await recordsTable(db).put(record);
    });
  }

  async function status() {
    return read(async () => {
      const link = await readLink(db);
      const records = await recordsTable(db).toArray();
      const count = (keys: string[]) => Object.entries(keys.reduce<Record<string, number>>((all, key) => ({ ...all, [key]: (all[key] ?? 0) + 1 }), {}));
      const unsent = link ? (await outboxSince(link.watermark)).filter((row) => !CARRIED_ELSEWHERE[row.entityType] && !registry.adapters.some((a) => a.outbox[row.entityType])) : [];
      return {
        /** Cloud records received and not (yet) written here. */
        unapplied: records.filter((r) => !!r.shadow && !r.blocked && !r.waiting && !r.keptLocal && byType.has(r.type)).map((r) => r.key),
        /** Cloud records of types this build cannot show. */
        unsupported: count(records.filter((r) => !byType.has(r.type) && !!r.shadow && !r.shadow.deleted && !NOT_SHOWN_HERE[r.type]).map((r) => r.type)).map(([type, n]) => ({ type, count: n })),
        /** Changes made here that no adapter sends. */
        unsent: count(unsent.map((row) => row.entityType)).map(([entity, n]) => ({ entity, count: n })),
        differs: records.filter((r) => !!r.differs && !r.waiting && !r.keptLocal && !r.blocked).map((r) => r.key),
        stays: ((await stateTable(db).get("stays")) as { items?: Stays[] } | undefined)?.items ?? [],
        link: link ? { accountId: link.accountId, status: link.status, pausedReason: link.pausedReason } : null,
        held: (await opsTable(db).where("state").equals("held").toArray()).map((op) => ({ record: op.recordKey, code: op.error })),
        refused: (await opsTable(db).where("state").equals("rejected").toArray()).map((op) => ({ record: op.recordKey, code: op.error })),
        conflicts: await recordsTable(db).filter((r) => r.blocked === "conflict").count(),
        /** Local changes sync cannot send (the reason says where to do it instead). */
        waiting: (await recordsTable(db).filter((r) => !!r.waiting && !r.acknowledged).toArray()).map((r) => ({ record: r.key, reason: r.waiting! })),
        acknowledged: records.filter((r) => !!r.waiting && !!r.acknowledged).map((r) => ({ record: r.key, reason: r.waiting! })),
        keptLocal: (await recordsTable(db).filter((r) => !!r.keptLocal).toArray()).map((r) => r.key),
        scopes: (await readScopes(db)).map((s) => ({ scopeId: s.scopeId, status: s.status, mode: s.mode, lastPulledAt: s.lastPulledAt })),
      };
    });
  }

  return { runOnce, preview, enable, disable, resolve, recoverAsNew, shareAgain, leaveHere, listRecovery, status };
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;
