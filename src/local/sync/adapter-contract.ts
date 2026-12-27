/*
 * The reusable contract every EntityAdapter must pass (domain lanes call it from their own test). It runs each method in a
 * transaction over EXACTLY `adapter.tables` (plus the sync id/record tables), so a missing table fails here.
 */
import { expect } from "vitest";
import type { LocalDb } from "../db";
import { createAdapterCtx } from "./ctx";
import { canonical } from "./merge";
import type { AnyAdapter } from "./types";

export async function assertAdapterContract(db: LocalDb, adapter: AnyAdapter, serverData: (fields: Record<string, unknown>, id: string) => unknown): Promise<void> {
  const ctx = createAdapterCtx(db, Date.now);
  const tables = [...adapter.tables, "syncIds", "syncRecords", "outbox"].map((name) => db.table(name));
  let step = "";
  const run = async <T>(work: () => T | Promise<T>): Promise<T> => {
    step = String(work);
    try {
      return await db.transaction("rw", tables, async () => await work());
    } catch (error) {
      throw new Error(`${adapter.type}: ${(error as Error).message} in ${step}`);
    }
  };
  const outbox = await db.outbox.count();

  const ids = await run(() => adapter.listLocal(ctx));
  expect(ids.length, `${adapter.type}: give it at least one local record`).toBeGreaterThan(0);
  for (const localId of ids) {
    const before = await run(() => adapter.read(ctx, localId));
    expect(before?.fields, `${adapter.type}: a listed record reads`).toBeTruthy();
    const fields = before!.fields as Record<string, unknown>;
    expect(Object.values(fields).includes(undefined), "fields use null, never undefined").toBe(false);
    for (const key of [...adapter.important, ...adapter.text]) expect(fields).toHaveProperty(key);
    // What the server echoes back maps to the same fields, and writing it changes nothing visible.
    const id = await run(() => ctx.serverId(adapter.type, localId));
    const data = serverData(fields, id);
    const echoed = await run(async () => adapter.toFields(ctx, data));
    expect(canonical(echoed), `${adapter.type}: toFields(server) equals read(local)`).toBe(canonical(fields));
    await run(() => adapter.write(ctx, { localId, fields: echoed, data, scopeId: "" }));
    expect(canonical((await run(() => adapter.read(ctx, localId)))!.fields)).toBe(canonical(fields));
    // A new record needs a create command and nothing is "different" once the server agrees.
    const same = await run(async () => adapter.command(ctx, { localId, id, desired: fields, server: fields, serverData: data, rev: 1, serverDeleted: false }));
    expect(same, `${adapter.type}: no command when both sides agree`).toBeNull();
  }
  expect(await db.outbox.count(), "apply never writes outbox rows").toBe(outbox);
}
