/*
 * "Synced" is said only when everything really moved. One test per way something can be left behind, each against the
 * engine with a fake server, plus the guard that every open coverage gap is either counted or shown item by item.
 */
import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openLocalDb, type LocalDb } from "../db";
import { headlineOf } from "../sync-ui/view";
import type { RunnerState } from "../sync-ui/runner";
import { createSyncEngine, type CycleReport } from "./engine";
import { openGaps, PROBES, SHOWN_PER_ITEM } from "./stays";
import type { SyncTransport } from "./transport";
import type { AnyAdapter, ServerItem } from "./types";

type Note = { id: string; title: string };
/** A stand-in adapter over the `drafts` table: enough to drive the engine's own bookkeeping. */
function notes(options: { writable?: boolean } = {}): AnyAdapter {
  const rows = (ctx: { db: LocalDb }) => ctx.db.table("drafts");
  return {
    type: "NOTE",
    order: 1,
    space: "personal",
    tables: ["drafts"],
    important: [],
    text: [],
    outbox: { note: (op) => [op.entityId] },
    listLocal: async (ctx) => (await rows(ctx).toCollection().primaryKeys()) as string[],
    async read(ctx, id) {
      const row = (await rows(ctx).get(id)) as { value: Note } | undefined;
      return row ? { fields: { title: row.value.title } } : null;
    },
    toFields: (_ctx, data) => ({ title: (data as Note).title }),
    // Nothing can express an edit of an existing record.
    command: () => null,
    async write(ctx, { localId, fields }) {
      if (options.writable === false) return false;
      await rows(ctx).put({ key: localId, value: { id: localId, ...fields }, updatedAt: 1 });
    },
    async remove() {},
  } as AnyAdapter;
}

async function world(items: ServerItem[], options: { writable?: boolean } = {}) {
  const db = await openLocalDb(`honesty-${randomUUID()}`);
  await db.table("syncState").put({ key: "link", accountId: "a", status: "linked", watermark: 0, consent: { textVersion: "p18-1", at: 1 }, catalog: [] });
  let pending = items;
  const transport: SyncTransport = {
    status: async () => ({ epoch: "e1", entities: [], operations: [] }),
    scopes: async () => [],
    pull: async () => {
      const page = pending;
      pending = [];
      return { status: "ACTIVE", scopeId: null, phase: "INCREMENTAL", reset: false, epoch: "e1", cursor: "c1", hasMore: false, items: page };
    },
    push: async () => [],
  };
  const engine = createSyncEngine({ db, registry: { adapters: [notes(options)] }, transport, sessionAccountId: async () => "a", storage: null });
  return { db, engine };
}

const item = (entity: string, data: unknown = {}): ServerItem => ({ entity, id: randomUUID(), revision: 1, deleted: false, data });

async function headline(engine: Awaited<ReturnType<typeof world>>["engine"], report: CycleReport) {
  const run: RunnerState = { on: true, running: false, report, failed: false, changed: false, retryAt: null, serverUntil: null, lastSyncedAt: null, revision: 1 };
  return headlineOf(run, await engine.status(), await engine.listRecovery());
}

describe("never an unqualified synced", () => {
  it("is synced when everything moved", async () => {
    const { engine } = await world([item("NOTE", { title: "cloud" })]);
    expect(await headline(engine, await engine.runOnce())).toBe("synced");
  });

  it("a cloud record of a type this build cannot show", async () => {
    const { engine } = await world([item("TASK_TEMPLATE"), item("FOCUS_SESSION")]);
    expect(await headline(engine, await engine.runOnce())).toBe("attention");
    expect((await engine.status()).unsupported).toEqual([{ type: "TASK_TEMPLATE", count: 1 }]);
  });

  it("a cloud record that could not be written here", async () => {
    const { engine } = await world([item("NOTE", { title: "cloud" })], { writable: false });
    expect(await headline(engine, await engine.runOnce())).toBe("attention");
    expect((await engine.status()).unapplied).toHaveLength(1);
  });

  it("a change made here that no adapter sends", async () => {
    const { db, engine } = await world([]);
    await db.outbox.add({ opId: randomUUID(), entityType: "somethingNew", entityId: "x", op: "create", payload: {}, status: "pending", createdAt: 1, attempts: 0 });
    expect(await headline(engine, await engine.runOnce())).toBe("attention");
    expect((await engine.status()).unsent).toEqual([{ entity: "somethingNew", count: 1 }]);
  });

  it("an edit no command can express stays named after its outbox row is gone", async () => {
    const cloud = item("NOTE", { title: "cloud" });
    const { db, engine } = await world([cloud]);
    await engine.runOnce();
    await db.table("drafts").put({ key: cloud.id, value: { id: cloud.id, title: "edited here" }, updatedAt: 2 });
    await db.outbox.add({ opId: randomUUID(), entityType: "note", entityId: cloud.id, op: "update", payload: {}, status: "pending", createdAt: 1, attempts: 0 });
    for (let round = 0; round < 2; round++) expect(await headline(engine, await engine.runOnce())).toBe("attention");
    expect((await engine.status()).differs).toEqual([`NOTE|${cloud.id}`]);
    expect(await db.outbox.count()).toBe(0);
    // Back to what the cloud holds: nothing is left to say.
    await db.table("drafts").put({ key: cloud.id, value: { id: cloud.id, title: "cloud" }, updatedAt: 3 });
    await db.outbox.add({ opId: randomUUID(), entityType: "note", entityId: cloud.id, op: "update", payload: {}, status: "pending", createdAt: 2, attempts: 0 });
    expect(await headline(engine, await engine.runOnce())).toBe("synced");
  });

  it("a ledger record a fresh bootstrap leaves out is kept and named, not dropped", async () => {
    const db = await openLocalDb(`honesty-${randomUUID()}`);
    await db.table("syncState").put({ key: "link", accountId: "a", status: "linked", watermark: 0, consent: { textVersion: "p18-1", at: 1 }, catalog: [] });
    const id = randomUUID();
    const key = `FINANCE_TRANSACTION|${id}`;
    await db.table("syncRecords").put({ key, localKey: key, type: "FINANCE_TRANSACTION", localId: id, id, scope: "", rev: 1, base: {}, baseData: {}, deleted: false, gen: 0, planned: 0 });
    const transport: SyncTransport = {
      status: async () => ({ epoch: "e1", entities: [], operations: [] }),
      scopes: async () => [],
      // A bootstrap from the start that does not name the transaction.
      pull: async () => ({ status: "ACTIVE", scopeId: null, phase: "INCREMENTAL", reset: true, epoch: "e1", cursor: "c1", hasMore: false, items: [] }),
      push: async () => [],
    };
    const engine = createSyncEngine({ db, registry: { adapters: [notes()] }, transport, sessionAccountId: async () => "a", storage: null });
    expect(await headline(engine, await engine.runOnce())).toBe("attention");
    expect((await db.table("syncRecords").get(key)).deleted).toBe(false);
    expect((await engine.status()).differs).toEqual([key]);
  });

  it("local data sync cannot place is named, not called synced", async () => {
    const { db, engine } = await world([]);
    await db.table("localFiles").put({ id: "f", ownerType: "task", ownerId: "nowhere", name: "a.txt", versions: [] });
    expect(await headline(engine, await engine.runOnce())).toBe("partial");
    expect((await engine.status()).stays).toContainEqual({ gap: "file-owner-unknown", count: 1 });
  });

  it("a rate limited command is kept and sent again after a pause, never set aside", async () => {
    const db = await openLocalDb(`honesty-${randomUUID()}`);
    await db.table("syncState").put({ key: "link", accountId: "a", status: "linked", watermark: 0, consent: { textVersion: "p18-1", at: 1 }, catalog: [] });
    await db.table("drafts").put({ key: "n", value: { id: "n", title: "mine" }, updatedAt: 1 });
    await db.outbox.add({ opId: randomUUID(), entityType: "note", entityId: "n", op: "create", payload: {}, status: "pending", createdAt: 1, attempts: 0 });
    const sent: string[] = [];
    const transport: SyncTransport = {
      status: async () => ({ epoch: "e1", entities: [], operations: [] }),
      scopes: async () => [],
      pull: async () => ({ status: "ACTIVE", scopeId: null, phase: "INCREMENTAL", reset: false, epoch: "e1", cursor: "c1", hasMore: false, items: [] }),
      push: async (body) => {
        sent.push(body);
        const { operations } = JSON.parse(body) as { operations: { clientMutationId: string }[] };
        return operations.map((op) => ({ clientMutationId: op.clientMutationId, status: "REJECTED", error: { code: "RATE_LIMITED" } })) as never;
      },
    };
    const adapter = { ...notes(), command: () => ({ operation: "NOTE_CREATE", baseRevision: 0, body: {} }) } as AnyAdapter;
    const engine = createSyncEngine({ db, registry: { adapters: [adapter] }, transport, sessionAccountId: async () => "a", storage: null });
    for (let round = 0; round < 7; round++) expect(await engine.runOnce()).toMatchObject({ state: "backoff", reason: "rate-limited" });
    expect(sent.length).toBe(7);
    expect(new Set(sent).size).toBe(1);
    expect((await db.table("syncOps").toArray()).map((op) => op.state)).toEqual(["held"]);
    expect(await engine.listRecovery()).toEqual([]);
    expect((await engine.status()).refused).toEqual([]);
  });

  it("every open gap is counted or shown item by item", () => {
    expect(openGaps().filter((gap) => !PROBES[gap] && !SHOWN_PER_ITEM[gap])).toEqual([]);
  });
});
