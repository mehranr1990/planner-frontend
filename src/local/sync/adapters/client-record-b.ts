/*
 * Helpers of the CLIENT_RECORD kinds of habits, writing, reminders, settings, finance, focus and files (the adapter
 * itself is client-record.ts).
 *  - A parent adapter's write may restamp a field a kind owns, so a kind says only what was made or chosen HERE, and
 *    parent writes take the known value (`clientValue`) instead of the server's.
 *  - A kind never drops what was agreed: what this device has nothing to say about keeps the agreed value (`say`).
 *  - `withNotice`: browser storage and rows changed without an outbox row are compared on every cycle.
 */
import { joinKey } from "../ctx";
import { same } from "../merge";
import { blankRecord } from "../records";
import { idsTable, recordsTable } from "../tables";
import type { AdapterCtx, AnyAdapter, Fields, Ref } from "../types";
import { blank, type RecordKind, type RecordRef } from "./client-record";

export const recordOf = (ctx: AdapterCtx, type: string, localId: string) => recordsTable(ctx.db).where("localKey").equals(joinKey(type, localId)).first();

/** The server data of a record as last seen (a newer state not applied yet wins). */
export async function known<T>(ctx: AdapterCtx, type: string, localId: string): Promise<T | null> {
  const record = await recordOf(ctx, type, localId);
  return ((record?.shadow ? record.shadow.data : record?.baseData) as T | null | undefined) ?? null;
}

/** What is recorded for `kind` about `target`, for parent writes to keep. */
export const clientValue = async (ctx: AdapterCtx, kind: string, target: string): Promise<Record<string, unknown> | null> =>
  (await known<{ value: Record<string, unknown> }>(ctx, "CLIENT_RECORD", `${kind}/${target}`))?.value ?? null;

/* A row a parent adapter created from the server: its order and stamps are not choices made on this device. */
export const markArrived = (ctx: AdapterCtx, type: string, localId: string) =>
  idsTable(ctx.db).put({ key: `ARRIVED|${type}|${localId}`, server: `ARRIVED|${type}|${localId}` });
export const arrived = async (ctx: AdapterCtx, type: string, localId: string) => !!(await idsTable(ctx.db).get(`ARRIVED|${type}|${localId}`));

/** An instant made here: null when it is what the server itself stamped on the parent record. */
export const ownStamp = (local: number | string | null | undefined, server: string | null | undefined): string | null => {
  if (local === null || local === undefined) return null;
  const at = new Date(local);
  if (Number.isNaN(at.getTime())) return null;
  return server && Date.parse(server) === at.getTime() ? null : typeof local === "string" ? local : at.toISOString();
};

/** The fields of a singleton kind: what was agreed, with what this device says over it. null = nothing at all. */
export function say(shape: readonly string[], base: Fields | null, value: Fields, requires: Ref[]): { fields: Fields; requires: Ref[] } | null {
  const fields = { ...blank(shape), ...base, ...value };
  return base || Object.values(fields).some((v) => v !== null) ? { fields, requires } : null;
}
export const agreedOnly = (base: Fields | null) => (base ? { fields: base } : null);

/** The targets (of those given) a kind has something to say about: a preview must not count every row. */
export async function spoken(ctx: AdapterCtx, kind: Pick<RecordKind, "read">, targets: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const target of targets) if ((await kind.read(ctx, { target, slot: "", base: null } satisfies RecordRef))?.fields) out.push(target);
  return out;
}

/** `allocate`: names, before noticing, what has no id of its own yet. */
export type NoticedKind = RecordKind & { allocate?(ctx: AdapterCtx): Promise<void> };

export function withNotice(adapter: AnyAdapter, kinds: readonly NoticedKind[]): AnyAdapter {
  return {
    ...adapter,
    async prepare(ctx, assertAccount) {
      await adapter.prepare?.(ctx, assertAccount);
      await ctx.db.transaction("rw", adapter.tables.map((name) => ctx.db.table(name)), async () => {
        for (const kind of kinds) if (kind.allocate) await kind.allocate(ctx);
        const records = await recordsTable(ctx.db).where("type").equals(adapter.type).toArray();
        for (const kind of kinds) {
          const ids = new Set((await kind.keys(ctx)).map((target) => `${kind.kind}/${target}`));
          for (const record of records) if (record.localId.startsWith(`${kind.kind}/`)) ids.add(record.localId);
          for (const localId of ids) {
            const found = await recordOf(ctx, adapter.type, localId);
            if (found?.blocked || found?.keptLocal || found?.planned) continue;
            const local = await adapter.read(ctx, localId);
            if (!local || (found ? same(local.fields, found.base) : !local.fields)) continue;
            await recordsTable(ctx.db).put({ ...(found ?? blankRecord(adapter.type, await ctx.serverId(adapter.type, localId), localId)), planned: 1 });
          }
        }
      });
    },
  };
}
