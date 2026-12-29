/*
 * CLIENT_RECORD kind CAPTURE: when an Inbox item was captured on the device, the recording's length, and where on this
 * app it was sorted to (the server's capture keeps only its own creation instant and its target ids).
 */
import { inboxTable } from "../../repos/capture/rows";
import type { AdapterCtx } from "../types";
import type { RecordKind } from "./client-record";
import { recordOf } from "./task-links";

const CAPTURE = ["capturedAt", "audioSeconds", "destinationDay", "processedTo"] as const;

async function captureOf(ctx: AdapterCtx, id: string) {
  const voice = await recordOf(ctx.db, "VOICE_CAPTURE", id);
  const row = await inboxTable(ctx.db).get(id);
  const type = row?.voiceFileId || voice?.rev ? "VOICE_CAPTURE" : "CAPTURE";
  const record = type === "VOICE_CAPTURE" ? voice : await recordOf(ctx.db, "CAPTURE", id);
  return { type, row, data: (record?.shadow?.data ?? record?.baseData) as { createdAt?: string } | null | undefined };
}

export const captureRecordKind: RecordKind = {
  kind: "CAPTURE",
  tables: ["captureInbox"],
  shape: CAPTURE,
  important: ["destinationDay", "processedTo"],
  outbox: { inboxItem: (op) => [op.entityId] },
  keys: async (ctx) => (await inboxTable(ctx.db).toCollection().primaryKeys()) as string[],
  async key(ctx, target) {
    return ctx.serverId((await captureOf(ctx, target)).type, target);
  },
  async target(ctx, key) {
    const id = await ctx.localId("CAPTURE", key);
    return id === key ? ctx.localId("VOICE_CAPTURE", key) : id;
  },
  async read(ctx, { target, base }) {
    const { type, row, data } = await captureOf(ctx, target);
    if (!row) return base ? { fields: base } : null;
    const sorted = row.state === "processed";
    return {
      fields: {
        capturedAt: row.capturedAt !== data?.createdAt ? row.capturedAt : null,
        audioSeconds: row.audioSeconds ?? null,
        // A destination belongs to a sorted item; until the sorting has arrived, the agreed one stands.
        destinationDay: sorted ? (row.destinationDay ?? null) : (base?.destinationDay ?? null),
        processedTo: sorted ? (row.processedTo ?? null) : (base?.processedTo ?? null),
      },
      requires: [{ type, localId: target }],
    };
  },
  async write(ctx, { target }, fields) {
    const row = await inboxTable(ctx.db).get(target);
    if (!row) return false;
    const next = structuredClone(row);
    if (typeof fields.capturedAt === "string") next.capturedAt = fields.capturedAt;
    if (typeof fields.audioSeconds === "number") next.audioSeconds = fields.audioSeconds;
    if (next.state === "processed") {
      if (fields.destinationDay) next.destinationDay = fields.destinationDay as string;
      if (fields.processedTo) next.processedTo = fields.processedTo as NonNullable<typeof next.processedTo>;
    }
    if (JSON.stringify(next) !== JSON.stringify(row)) await inboxTable(ctx.db).put({ ...next, rev: row.rev + 1, updatedAt: ctx.now() });
  },
};

export const captureRecordKinds: readonly RecordKind[] = [captureRecordKind];
