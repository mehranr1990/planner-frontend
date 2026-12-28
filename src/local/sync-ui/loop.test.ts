/* The real engine under the real runner: its own writes (lease, records, pulled rows) never start another cycle. */
import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { openLocalDb, profileIdForAccount } from "../db";
import { createLocalRepositories } from "../repos/create";
import { createSyncEngine } from "../sync/engine";
import { createSyncRegistry } from "../sync/registry";
import type { PushResult, SyncTransport } from "../sync/transport";
import { createSyncContext } from "./context";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("sync runner with the real engine", () => {
  it("is quiet while off, runs once for an edit, then stays quiet", async () => {
    const db = await openLocalDb(`sync-loop-${randomUUID()}`);
    const repos = createLocalRepositories(db);
    const cloudId = randomUUID();
    const transport = {
      status: vi.fn(async () => ({ epoch: "e", entities: [], operations: [] })),
      scopes: vi.fn(async () => []),
      pull: vi.fn(async () => ({
        status: "ACTIVE", scopeId: null, phase: "INCREMENTAL" as const, reset: false, epoch: "e", cursor: "c", hasMore: false,
        items: [{ entity: "LIFE_AREA", id: cloudId, revision: 1, deleted: false, data: { title: "From cloud", position: 0, status: "ACTIVE" } }],
      })),
      push: vi.fn(async (body: string) =>
        (JSON.parse(body) as { operations: { clientMutationId: string }[] }).operations.map(
          (op): PushResult => ({ clientMutationId: op.clientMutationId, status: "REJECTED", originalStatus: null, resource: null, resultExpired: false, error: { code: "INVALID_OPERATION", server: null, client: null } }),
        ),
      ),
    };
    let session: string | null = "u1";
    const engine = createSyncEngine({
      db,
      profileId: await profileIdForAccount("u1"),
      registry: createSyncRegistry({ retentionPolicyVersion: async () => "v" }),
      transport: transport as unknown as SyncTransport,
      sessionAccountId: async () => session,
    });
    const run = vi.spyOn(engine, "runOnce");
    const { runner } = createSyncContext(db, "device", engine);
    runner.start();
    await repos.tasks.create({ title: "Written while off" });
    await sleep(4000);
    expect(run).not.toHaveBeenCalled();
    expect(transport.status).not.toHaveBeenCalled();

    await db.table("syncState").put({ key: "link", accountId: "u1", status: "linking", watermark: 0, consent: { textVersion: "p18-1", at: 1 }, catalog: [] });
    await runner.syncNow();
    expect(await db.table("captureLifeAreas").count()).toBe(1);
    await sleep(5000);
    expect(run).toHaveBeenCalledTimes(1);

    await repos.tasks.create({ title: "Written while on" });
    await sleep(8000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(transport.push.mock.calls.length).toBeGreaterThan(0);

    // Signed out, then somebody else: the link pauses and nothing more is asked of /sync.
    const calls = () => [transport.status, transport.scopes, transport.pull, transport.push].reduce((sum, f) => sum + f.mock.calls.length, 0);
    for (const [who, reason] of [[null, "auth"], ["u2", "account"]] as const) {
      session = who;
      const before = calls();
      await runner.syncNow();
      expect(calls()).toBe(before);
      expect((await engine.status()).link).toMatchObject({ accountId: "u1", status: "paused", pausedReason: reason });
    }
    runner.stop();
  }, 30_000);
});
