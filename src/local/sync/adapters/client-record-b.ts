/*
 * CLIENT_RECORD (personal domains B): the person's data the server has no column for, one owner-only record per
 * (kind, key, slot). There can be only ONE adapter per entity type, so the kinds are plain handlers: another set of
 * kinds joins by being added to the array given to `createClientRecordAdapter`.
 *
 * Rules every kind follows:
 * - The local id is "KIND|ref"; `ref` is the local id of the record it is about.
 * - A parent adapter's write may restamp a field a kind owns, so a kind says only what was made or chosen HERE.
 *   Parent writes take the known value (`clientValue`) instead of the server's.
 * - `read` never drops what was agreed: what this device has nothing to say about keeps the agreed value, so a record
 *   is deleted only when a kind says so (`gone`).
 */
import { joinKey } from "../ctx";
import { same } from "../merge";
import { blankRecord } from "../records";
import { idsTable, recordsTable } from "../tables";
import type { AdapterCtx, Command, EntityAdapter, Fields, Ref, RecordRow } from "../types";

export type Value = Record<string, unknown>;

export interface LocalValue {
  value: Value;
  /** Records that must be on the server first. */
  requires?: Ref[];
  /** Delete the agreed record. */
  gone?: boolean;
}

export interface ClientKind {
  kind: string;
  /** Tables `list` / `read` / `write` touch. */
  tables: readonly string[];
  /** A first contact with a differing value takes the server's (stamps and order: the other device made them). */
  pristine?: boolean;
  list(ctx: AdapterCtx): Promise<string[]>;
  /** Server key (and slot) of a local ref. */
  server(ctx: AdapterCtx, ref: string): Promise<{ key: string; slot?: string }>;
  ref(ctx: AdapterCtx, key: string, slot: string): Promise<string>;
  /** null = this device has nothing to say. `base` = the agreed value. */
  read(ctx: AdapterCtx, ref: string, base: Value | null): Promise<LocalValue | null>;
  /** false = the record it is about is not here yet. */
  write(ctx: AdapterCtx, ref: string, value: Value): Promise<boolean | void>;
  remove?(ctx: AdapterCtx, ref: string): Promise<void>;
  /** Network-free bookkeeping before a cycle builds (inside one transaction). */
  allocate?(ctx: AdapterCtx): Promise<void>;
}

export const TYPE = "CLIENT_RECORD";
type ServerRecord = { kind: string; key: string; slot: string; value: Value };

export const recordOf = (ctx: AdapterCtx, type: string, localId: string) => recordsTable(ctx.db).where("localKey").equals(joinKey(type, localId)).first();

/** The server data of a record as last seen (a newer state not applied yet wins). */
export async function known<T>(ctx: AdapterCtx, type: string, localId: string): Promise<T | null> {
  const record = await recordOf(ctx, type, localId);
  return ((record?.shadow ? record.shadow.data : record?.baseData) as T | null | undefined) ?? null;
}

/** What another device (or this one) recorded for `kind` about `ref`, for parent writes to keep. */
export const clientValue = async (ctx: AdapterCtx, kind: string, ref: string): Promise<Value | null> =>
  (await known<ServerRecord>(ctx, TYPE, `${kind}|${ref}`))?.value ?? null;

/* A row a parent adapter created from the server: its order and stamps are not choices made on this device. */
export const markArrived = (ctx: AdapterCtx, type: string, localId: string) =>
  idsTable(ctx.db).put({ key: `ARRIVED|${type}|${localId}`, server: `ARRIVED|${type}|${localId}` });
export const arrived = async (ctx: AdapterCtx, type: string, localId: string) => !!(await idsTable(ctx.db).get(`ARRIVED|${type}|${localId}`));

/** An instant made here: null when it is what the server itself stamped on the parent record. */
export const ownStamp = (local: number | string | null | undefined, server: string | null | undefined): string | null => {
  if (local === null || local === undefined) return null;
  const at = new Date(local);
  if (Number.isNaN(at.getTime())) return null;
  return server && Date.parse(server) === at.getTime() ? null : at.toISOString();
};

const split = (localId: string) => {
  const at = localId.indexOf("|");
  return { kind: localId.slice(0, at), ref: localId.slice(at + 1) };
};
const bare = (value: Value): Value => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== undefined));
const valueOf = ({ kind: _kind, key: _key, slot: _slot, ...value }: Fields): Value => value;

export function createClientRecordAdapter(kinds: readonly ClientKind[]): EntityAdapter<Fields> {
  const byKind = new Map(kinds.map((k) => [k.kind, k]));
  const tables = [...new Set([...kinds.flatMap((k) => k.tables), "syncRecords", "syncIds", "syncOps"])];

  const adapter: EntityAdapter<Fields> = {
    type: TYPE,
    // After every record it can be about.
    order: 200,
    space: "personal",
    tables,
    important: [],
    text: [],
    outbox: {},
    async prepare(ctx) {
      await ctx.db.transaction("rw", tables.map((name) => ctx.db.table(name)), async () => {
        for (const kind of kinds) await kind.allocate?.(ctx);
        for (const localId of await adapter.listLocal(ctx)) {
          const found = await recordOf(ctx, TYPE, localId);
          if (found?.blocked || found?.keptLocal || found?.planned) continue;
          const local = await adapter.read(ctx, localId);
          if (!local || (found && same(local.fields, found.base))) continue;
          const record: RecordRow = found ?? blankRecord(TYPE, await ctx.serverId(TYPE, localId), localId);
          await recordsTable(ctx.db).put({ ...record, planned: 1 });
        }
        // What was agreed and is no longer said here (a `gone`).
        for (const record of await recordsTable(ctx.db).where("type").equals(TYPE).toArray()) {
          if (record.planned || record.blocked || !record.base) continue;
          const local = await adapter.read(ctx, record.localId);
          if (local && local.fields === null) await recordsTable(ctx.db).put({ ...record, planned: 1 });
        }
      });
    },
    async listLocal(ctx) {
      const out: string[] = [];
      for (const kind of kinds)
        for (const ref of await kind.list(ctx)) {
          const localId = `${kind.kind}|${ref}`;
          if ((await adapter.read(ctx, localId))?.fields) out.push(localId);
        }
      return out;
    },
    async pristine(_ctx, localId) {
      return !!byKind.get(split(localId).kind)?.pristine;
    },
    async read(ctx, localId) {
      const { kind: name, ref } = split(localId);
      const kind = byKind.get(name);
      if (!kind) return null;
      const base = (await recordOf(ctx, TYPE, localId))?.base ?? null;
      const local = await kind.read(ctx, ref, base ? valueOf(base) : null);
      if (local?.gone) return base ? { fields: null } : null;
      if (!local || (!base && !Object.keys(local.value).length)) return base ? { fields: base } : null;
      const { key, slot = "" } = await kind.server(ctx, ref);
      return { fields: { ...base, kind: name, key, slot, ...local.value }, requires: local.requires ?? [] };
    },
    async localIdOf(ctx, _serverId, data) {
      const record = data as ServerRecord | null;
      const kind = record && byKind.get(record.kind);
      return kind ? `${kind.kind}|${await kind.ref(ctx, record.key, record.slot)}` : null;
    },
    toFields(_ctx, data) {
      const record = data as ServerRecord;
      return { ...record.value, kind: record.kind, key: record.key, slot: record.slot };
    },
    command(_ctx, { desired, server, serverData, serverDeleted }): Command | null {
      if (!desired) return server ? { operation: "CLIENT_RECORD_DELETE", body: {} } : null;
      const { kind, key, slot } = desired as unknown as ServerRecord;
      if (!byKind.has(kind)) return null;
      const stored = (server ? (serverData as ServerRecord).value : {}) as Value;
      const value = { ...stored, ...valueOf(desired) };
      if (server && same(bare(value), bare(stored))) return null;
      const body = { kind, key, ...(slot ? { slot: slot as unknown as string } : {}), value };
      // A deleted id stays taken on the server.
      return { operation: "CLIENT_RECORD_PUT", body, ...(!server ? { baseRevision: 0 } : {}), ...(serverDeleted ? { resourceId: crypto.randomUUID() } : {}) };
    },
    async write(ctx, { localId, fields }) {
      const { kind, ref } = split(localId);
      return byKind.get(kind)?.write(ctx, ref, valueOf(fields));
    },
    async remove(ctx, localId) {
      const { kind, ref } = split(localId);
      await byKind.get(kind)?.remove?.(ctx, ref);
    },
  };
  return adapter;
}
