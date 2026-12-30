/*
 * CLIENT_RECORD: the person's data the server has no column for. ONE adapter for every domain (the engine takes one per
 * server type); each domain hands it `RecordKind`s. A record is private, so it changes nothing online.
 *
 * Local id = "<KIND>/<local target id>[/<slot>]". The server's `key` is the target's server id; `value` holds the fields.
 *  - Singleton kinds: every name of `shape` is always a field (null = not set); a record with nothing set does not exist.
 *  - List kinds (`list`): one record per item, `slot` = the item's own id (the same on every device).
 */
import type { LocalDb, OutboxRecord } from "../../db";
import { joinKey } from "../ctx";
import { same } from "../merge";
import { opsTable, recordsTable } from "../tables";
import type { AdapterCtx, Command, EntityAdapter, Fields, Ref } from "../types";
import { forgetDeleted, freshIfDeleted, recordOf } from "./task-links";

const TYPE = "CLIENT_RECORD";

export interface RecordRef {
  /** Local id of the record this one is about (or a day). */
  target: string;
  /** "" for singleton kinds. */
  slot: string;
  /** What both sides last agreed on, null before that. */
  base: Fields | null;
}

export interface RecordKind {
  kind: string;
  tables: readonly string[];
  /** Field names: always all present (null when not set), so both sides compare equal. */
  shape?: readonly string[];
  list?: boolean;
  /** Fields where a change on both sides is the person's decision. */
  important: readonly string[];
  /** Outbox entityType -> "target" or "target/slot". */
  outbox: Readonly<Record<string, (op: OutboxRecord, db: LocalDb) => Promise<string[]> | string[]>>;
  /** Every local record, as "target" or "target/slot". Never allocates an id (a preview reads only). */
  keys(ctx: AdapterCtx): Promise<string[]>;
  /** `fields` null = the item was removed. Return `ref.base` while the target itself is not here (never a deletion). */
  read(ctx: AdapterCtx, ref: RecordRef): Promise<{ fields: Fields | null; requires?: Ref[] } | null>;
  /** false = the target is not here yet. */
  write(ctx: AdapterCtx, ref: RecordRef, fields: Fields): Promise<boolean | void>;
  remove?(ctx: AdapterCtx, ref: RecordRef): Promise<void>;
  /** Overrides the adapter's rule for a first contact with a differing value (true = take the cloud's). */
  pristine?(ctx: AdapterCtx, ref: RecordRef): Promise<boolean>;
  /** Server `key` of a local target, and back. */
  key(ctx: AdapterCtx, target: string): Promise<string>;
  target(ctx: AdapterCtx, key: string): Promise<string>;
  /** The server value; null = nothing to store. Default: the fields that are not null. */
  value?(fields: Fields): Record<string, unknown> | null;
  /** Fields from a server value. Default: `shape` with nulls, or the value itself. */
  decode?(ctx: AdapterCtx, value: Record<string, unknown>, target: string): Fields | Promise<Fields>;
}

const parse = (localId: string) => {
  const [kind = "", target = "", ...rest] = localId.split("/");
  return { kind, target, slot: rest.join("/") };
};
const join = (kind: string, target: string, slot: string) => (slot ? `${kind}/${target}/${slot}` : `${kind}/${target}`);
const present = (fields: Fields) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null && v !== undefined));
const valueOf = (kind: RecordKind, fields: Fields) => {
  if (kind.value) return kind.value(fields);
  const out = present(fields);
  return Object.keys(out).length ? out : null;
};
export const blank = (shape: readonly string[]): Fields => Object.fromEntries(shape.map((name) => [name, null]));

type ServerRecord = { kind: string; key: string; slot: string; value: Record<string, unknown> };

/** Slots already known for a target: a removed item is no longer in the row, so its record names it. */
export async function knownSlots(db: LocalDb, kind: string, target: string): Promise<string[]> {
  const prefix = `${kind}/${target}/`;
  return (await recordsTable(db).where("localKey").startsWith(joinKey(TYPE, prefix)).toArray()).map((record) => record.localId.slice(prefix.length));
}

/**
 * A target row that sync creates again (deleted and brought back elsewhere) starts empty: its records are written into
 * it, or their absence would be sent back as deletions.
 */
export async function refillRecords(ctx: AdapterCtx, kinds: readonly RecordKind[], target: string): Promise<void> {
  for (const kind of kinds) {
    const prefix = `${kind.kind}/${target}`;
    const records = await recordsTable(ctx.db).where("localKey").startsWith(joinKey(TYPE, prefix)).toArray();
    for (const record of records) {
      const ref = parse(record.localId);
      if (ref.target === target && record.base && !record.deleted) await kind.write(ctx, { target, slot: ref.slot, base: record.base }, record.base);
    }
  }
}

export function createClientRecordAdapter(kinds: readonly RecordKind[]): EntityAdapter<Fields> {
  const byKind = new Map(kinds.map((k) => [k.kind, k]));
  const outbox: Record<string, (op: OutboxRecord, db: LocalDb) => Promise<string[]>> = {};
  for (const entity of new Set(kinds.flatMap((k) => Object.keys(k.outbox)))) {
    // Only the kinds that map this entity: an await per other kind would lose the transaction (see the engine's refsOf).
    const mapping = kinds.filter((k) => k.outbox[entity]);
    outbox[entity] = async (op, db) => {
      const out: string[] = [];
      for (const kind of mapping) for (const id of await kind.outbox[entity]!(op, db)) out.push(`${kind.kind}/${id}`);
      return out;
    };
  }
  const at = async (ctx: AdapterCtx, localId: string) => {
    const { kind, target, slot } = parse(localId);
    const handler = byKind.get(kind);
    const record = await recordOf(ctx.db, TYPE, localId);
    return { handler, ref: { target, slot, base: record?.base ?? null }, record };
  };
  return {
    type: TYPE,
    // A kind added later plans its records again.
    version: kinds.length,
    order: 200,
    space: "personal",
    tables: [...new Set([...kinds.flatMap((k) => k.tables), "syncRecords", "syncIds", "syncOps", "outbox"])],
    important: [...new Set(kinds.flatMap((k) => k.important))],
    text: [],
    outbox,
    /** A target this device never wrote to (it arrived by sync) takes the cloud's values on first contact. */
    async pristine(ctx, localId) {
      const { handler, ref, record } = await at(ctx, localId);
      if (handler?.pristine) return handler.pristine(ctx, ref);
      return !record?.planned && !(await ctx.db.table("outbox").filter((row: OutboxRecord) => row.entityId === ref.target).count());
    },
    async listLocal(ctx) {
      const ids: string[] = [];
      for (const kind of kinds) for (const id of await kind.keys(ctx)) ids.push(`${kind.kind}/${id}`);
      return ids;
    },
    async read(ctx, localId) {
      const { handler, ref } = await at(ctx, localId);
      if (!handler) return null;
      const found = await handler.read(ctx, ref);
      if (!found) return null;
      if (!handler.list && !ref.base && found.fields && !valueOf(handler, found.fields)) return null;
      return found;
    },
    async localIdOf(ctx, _serverId, data) {
      const value = data as ServerRecord | null;
      const handler = value ? byKind.get(value.kind) : undefined;
      if (!value || !handler) return null;
      const localId = join(value.kind, await handler.target(ctx, value.key), value.slot);
      // The same item recorded again after its record was deleted: the new one must not look older than the old.
      await forgetDeleted(ctx.db, TYPE, localId);
      return localId;
    },
    async toFields(ctx, data) {
      const record = data as ServerRecord;
      const handler = byKind.get(record.kind);
      if (!handler) return { ...record.value };
      const target = await handler.target(ctx, record.key);
      if (handler.decode) return handler.decode(ctx, record.value, target);
      return handler.shape ? Object.fromEntries(handler.shape.map((name) => [name, record.value[name] ?? null])) : { ...record.value };
    },
    /**
     * Two devices that each set different fields of one record before either saw the other are merged field by field:
     * the common starting point of a private record is "nothing set".
     */
    async prepare(ctx) {
      await ctx.db.transaction("rw", this.tables.map((name) => ctx.db.table(name)), async () => {
        for (const record of await recordsTable(ctx.db).where("type").equals(TYPE).toArray()) {
          if (record.base || record.blocked || !record.shadow || record.shadow.deleted) continue;
          const handler = byKind.get(parse(record.localId).kind);
          if (!handler?.shape || handler.list || (await opsTable(ctx.db).where("recordKey").equals(record.key).count())) continue;
          if ((await this.read(ctx, record.localId))?.fields) await recordsTable(ctx.db).put({ ...record, base: blank(handler.shape), baseData: null });
        }
      });
    },
    async command(ctx, { localId, desired, server, serverDeleted }): Promise<Command | null> {
      const { kind, target, slot } = parse(localId);
      const handler = byKind.get(kind);
      if (!handler) return null;
      const value = desired ? valueOf(handler, desired) : null;
      if (!value) return server ? { operation: "CLIENT_RECORD_DELETE", body: {} } : null;
      if (server && same(value, valueOf(handler, server))) return null;
      return {
        operation: "CLIENT_RECORD_PUT",
        ...(server ? {} : { ...freshIfDeleted(serverDeleted), baseRevision: 0 }),
        body: { kind, key: await handler.key(ctx, target), ...(slot ? { slot } : {}), value },
      };
    },
    async write(ctx, { localId, fields }) {
      const { handler, ref } = await at(ctx, localId);
      // A kind this build does not know is kept in the record until it does.
      if (!handler) return false;
      return handler.write(ctx, ref, fields);
    },
    async remove(ctx, localId) {
      const { handler, ref } = await at(ctx, localId);
      if (!handler) return;
      if (handler.remove) await handler.remove(ctx, ref);
      else if (handler.shape) await handler.write(ctx, ref, blank(handler.shape));
    },
  };
}
