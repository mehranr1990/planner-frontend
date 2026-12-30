/* Unit checks that need no server. End-to-end behaviour is proven against the real Backend in tooling/sync-live. */
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openLocalDb } from "../db";
import { createLocalRepositories } from "../repos/create";
import { assertAdapterContract } from "./adapter-contract";
import { goalAdapter, lifeAreaAdapter } from "./adapters/goals";
import { historyAdapters } from "./adapters/histories";
import { taskAdapter } from "./adapters/tasks";
import { createAdapterCtx } from "./ctx";
import { createSyncEngine } from "./engine";
import { createProjectLifecycle } from "./project-lifecycle";
import { merge3 } from "./merge";
import { createSyncRegistry } from "./registry";
import { resetSyncLink } from "./reset";
import { SyncNetworkError, type SyncTransport } from "./transport";

const registry = createSyncRegistry({ retentionPolicyVersion: async () => "v" });
let seq = 0;
const open = () => openLocalDb(`sync-unit-${++seq}`);

/** Records every call; used only to prove which calls are (not) made. */
function spyTransport(status: SyncTransport["status"] = async () => Promise.reject(new SyncNetworkError())) {
  return { status: vi.fn(status), scopes: vi.fn(), pull: vi.fn(), push: vi.fn() };
}
const calls = (t: ReturnType<typeof spyTransport>) => t.status.mock.calls.length + t.scopes.mock.calls.length + t.pull.mock.calls.length + t.push.mock.calls.length;

afterEach(() => vi.unstubAllGlobals());

describe("sync engine gating", () => {
  it("makes no call and writes nothing without consent, when signed out of sync, or after turning it off", async () => {
    const db = await open();
    await createLocalRepositories(db).tasks.create({ title: "local" });
    const transport = spyTransport();
    const session = vi.fn(async () => "user-1");
    const engine = createSyncEngine({ db, registry, transport: transport as unknown as SyncTransport, sessionAccountId: session });
    expect((await engine.runOnce()).state).toBe("off");
    await engine.disable();
    expect((await engine.runOnce()).state).toBe("off");
    expect(calls(transport)).toBe(0);
    expect(session).not.toHaveBeenCalled();
    expect(await db.table("syncState").count()).toBe(0);
    expect(await db.outbox.count()).toBe(1);
  });

  it("refuses another account before any call, also after a restore reset the link", async () => {
    const db = await open();
    await db.table("syncState").put({ key: "link", accountId: "user-1", status: "linked", watermark: 0, consent: { textVersion: "p18-1", at: 1 }, catalog: [] });
    await resetSyncLink(db);
    expect(await db.table("syncState").get("link")).toMatchObject({ accountId: "user-1", status: "off" });
    const transport = spyTransport();
    const engine = createSyncEngine({ db, registry, transport: transport as unknown as SyncTransport, sessionAccountId: async () => "user-2" });
    await expect(engine.preview("user-2")).rejects.toThrow("SYNC_ACCOUNT_MISMATCH");
    expect(calls(transport)).toBe(0);
  });

  it("lets one tab at a time run through the database lease when Web Locks is missing", async () => {
    vi.stubGlobal("navigator", {});
    const db = await open();
    await db.table("syncState").put({ key: "link", accountId: "u", status: "linked", watermark: 0, consent: { textVersion: "p18-1", at: 1 }, catalog: [] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const transport = spyTransport(async () => {
      await gate;
      throw new SyncNetworkError();
    });
    const tab = () => createSyncEngine({ db, registry, transport: transport as unknown as SyncTransport, sessionAccountId: async () => "u" });
    const first = tab().runOnce();
    await vi.waitFor(() => expect(transport.status).toHaveBeenCalledTimes(1));
    expect((await tab().runOnce()).state).toBe("busy");
    release();
    expect((await first).state).toBe("offline");
    expect(await db.table("syncState").get("lease")).toBeUndefined();
  });
});

describe("a deleted Project", () => {
  it("is offered for a cloud restore only while the server says the deletion can be taken back", async () => {
    const db = await open();
    const project = await createLocalRepositories(db).projectCreate.create({ name: "Gone", key: "GON", template: "kanban", startDate: "", endDate: "" });
    await db.table("syncState").put({ key: "link", accountId: "u", status: "linked", watermark: (await db.outbox.orderBy("seq").last())!.seq, consent: { textVersion: "p18-1", at: 1 }, catalog: registry.adapters.map((a) => `${a.type}@${a.version ?? 1}`) });
    await db.table("syncState").put({ key: "scope:s", scopeId: "s", projectId: project.id, cursor: "1", gen: 1, sweeping: false, status: "ACTIVE", mode: "READ_WRITE", own: true });
    let recoverableUntil: string | undefined = new Date(Date.now() + 86_400_000).toISOString();
    const page = (extra: object) => ({ scopeId: null, phase: "INCREMENTAL", reset: false, epoch: "e", cursor: "1", hasMore: false, items: [], ...extra });
    const transport: SyncTransport = {
      status: async () => ({ epoch: "e", entities: [], operations: [] }),
      scopes: async () => [],
      pull: async ({ scope }) => page(scope ? { status: "DELETED", ...(recoverableUntil ? { recoverableUntil } : {}) } : { status: "ACTIVE" }) as never,
      push: async () => [],
    };
    const engine = createSyncEngine({ db, registry, transport, sessionAccountId: async () => "u", storage: null });
    const lifecycle = createProjectLifecycle({ db, engine, transport, sessionAccountId: async () => "u" });
    await engine.runOnce();
    expect(await lifecycle.pending()).toEqual([{ projectId: project.id, name: "Gone", action: "restore" }]);
    // Known from before and not asked again (Sync off and on drops the cursor): the deadline still holds.
    await db.table("syncState").update("scope:s", { recoverableUntil: new Date(Date.now() - 1000).toISOString() });
    expect(await lifecycle.pending()).toEqual([]);
    // Deleted for good.
    recoverableUntil = undefined;
    await engine.runOnce();
    expect(await lifecycle.pending()).toEqual([]);
  });
});

/*
 * Dexie loses a transaction after about a hundred native awaits with no request of its own between them, and the cycle
 * then ends in PrematureCommitError. Both loops below once did exactly that.
 */
describe("long stretches inside one transaction", () => {
  it("sends on after many edits of one goal", async () => {
    const db = await open();
    const repos = createLocalRepositories(db);
    const transport: SyncTransport = {
      status: async () => ({ epoch: "e", entities: [], operations: [] }),
      scopes: async () => [],
      pull: async () => ({ status: "ACTIVE", scopeId: null, phase: "BOOTSTRAP", reset: true, epoch: "e", cursor: "0", hasMore: false, items: [] }),
      push: async () => [],
    };
    const engine = createSyncEngine({ db, registry, transport, sessionAccountId: async () => "u", storage: null });
    await engine.enable({ accountId: "u", confirm: (await engine.preview("u")).action });
    const goal = await repos.goals.create({ title: "g" });
    for (let i = 0; i < 40; i++) await repos.goals.update(goal.id, { title: `g${i}` });
    expect((await engine.runOnce()).state).toBe("pending");
  });

  it("merges a changed habit day after many unchanged ones", async () => {
    const db = await open();
    await db.table("habits").put({ id: "h" });
    const days = 600;
    const at = "2026-01-01T00:00:00.000Z";
    for (let i = 0; i < days; i++) {
      const day = `d${1000 + i}`;
      const value = { habitId: "h", localDate: day, kind: "BOOLEAN", state: "ACTIVE", value: null, recordedAt: at };
      await db.table("habitEntryRevisions").put({ ...value, id: `h|${day}|1`, rev: 1 });
      await db.table("syncRecords").put({ key: `HABIT_ENTRY_VERSION|${i}`, type: "HABIT_ENTRY_VERSION", id: String(i), localId: String(i), localKey: `HABIT_ENTRY_VERSION|${i}`, scope: "", rev: 1, deleted: false, base: {}, baseData: value, planned: 0, gen: 0 });
    }
    const last = `d${1000 + days - 1}`;
    // The same entry said twice: folded into one.
    await db.table("habitEntryRevisions").put({ id: `h|${last}|2`, habitId: "h", localDate: last, rev: 2, kind: "BOOLEAN", state: "ACTIVE", value: null, recordedAt: "2026-01-02T00:00:00.000Z" });
    await historyAdapters[0]!.prepare!(createAdapterCtx(db, Date.now), async () => {});
    expect(await db.table("habitEntryRevisions").where("[habitId+localDate]").equals(["h", last]).count()).toBe(1);
  });
});

describe("three-way merge", () => {
  it("merges independent changes and reports only two-sided important ones", () => {
    expect(merge3({ t: "a", n: 1 }, { t: "b", n: 1 }, { t: "a", n: 2 }, ["t"])).toEqual({ fields: { t: "b", n: 2 }, conflicts: [] });
    expect(merge3({ t: "a" }, { t: "b" }, { t: "c" }, ["t"]).conflicts).toEqual(["t"]);
    expect(merge3(null, { colour: null }, { colour: "red" }, []).conflicts).toEqual(["colour"]);
  });
});

describe("adapter contract", () => {
  it("holds for tasks, goals and life areas", async () => {
    const db = await open();
    const repos = createLocalRepositories(db);
    await repos.tasks.create({ title: "Timed", date: "2026-10-03", time: "09:15", priority: "high" });
    await repos.goals.create({ title: "Goal", area: "Health", milestones: [{ title: "m", dueDay: "2026-11-01" }] });
    await assertAdapterContract(db, taskAdapter, (f, id) => ({
      id,
      title: f.title,
      description: f.description ? { content: f.description } : null,
      priority: f.priority ? String(f.priority).toUpperCase() : "NONE",
      energy: f.energy ? String(f.energy).toUpperCase() : null,
      context: f.context,
      parentTaskId: f.parentId,
      scheduledDate: f.date,
      plannedStartAt: f.time ? new Date(`${f.date}T${f.time}:00+03:30`).toISOString() : null,
      dueAt: null,
      estimatedMinutes: f.estimatedMinutes,
      category: f.category,
      status: f.status === "done" ? "DONE" : "OPEN",
      createdAt: "2026-01-01T00:00:00.000Z",
      completedAt: null,
    }));
    await assertAdapterContract(db, lifeAreaAdapter, (f) => f);
    await assertAdapterContract(db, goalAdapter, (f) => ({
      ...f,
      milestones: (f.milestones as { id: string; title: string; targetDate: string | null; done: boolean }[]).map((m) => ({ ...m, status: m.done ? "COMPLETED" : "OPEN" })),
    }));
  });
});
