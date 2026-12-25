import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEVICE_PROFILE,
  LocalStorageError,
  SCHEMA_VERSION,
  classifyStorageError,
  clearDraft,
  closeLocalDb,
  countPending,
  dbNameFor,
  ensureProfile,
  getActiveProfile,
  getStorageStatus,
  listOutbox,
  listProfiles,
  loadDraft,
  markOutbox,
  onDbClosed,
  openLocalDb,
  profileIdForAccount,
  removeProfileData,
  requestPersistence,
  saveDraft,
  setActiveProfile,
  setProfileMode,
  writeAtomic,
  type LocalDb,
  type TaskRecord,
} from "./index";

let n = 0;
const fresh = () => `p${Date.now().toString(36)}${n++}`;
const created: string[] = [];
function newProfile(): string {
  const id = fresh();
  created.push(id);
  return id;
}
const task = (id: string, extra: Partial<TaskRecord> = {}): TaskRecord => ({
  id,
  rev: 1,
  updatedAt: 1000,
  date: "2026-01-01",
  done: 0,
  title: `t-${id}`,
  ...extra,
});

afterEach(async () => {
  for (const id of created.splice(0)) {
    closeLocalDb(id);
    await Dexie.delete(dbNameFor(id));
  }
  vi.restoreAllMocks();
});

describe("schema + CRUD", () => {
  it("declares the latest SCHEMA_VERSION and opens with all tables", async () => {
    expect(SCHEMA_VERSION).toBe(10);
    const db = await openLocalDb(newProfile());
    // Later lanes append tables; the P13 core must always be there.
    expect(db.tables.map((t) => t.name)).toEqual(expect.arrayContaining(["drafts", "meta", "outbox", "schemaLog", "tasks", "tombstones"]));
    expect(await db.schemaLog.toArray()).toEqual([]); // fresh DB: no upgrade ran
  });

  it("caches one instance per profile", async () => {
    const p = newProfile();
    expect(await openLocalDb(p)).toBe(await openLocalDb(p));
  });

  it("creates, reads, updates, deletes tasks", async () => {
    const db = await openLocalDb(newProfile());
    await db.tasks.put(task("a"));
    expect(await db.tasks.get("a")).toEqual(task("a"));
    await db.tasks.update("a", { rev: 2, done: 1 });
    expect(await db.tasks.get("a")).toEqual(task("a", { rev: 2, done: 1 }));
    expect((await db.tasks.where("rev").equals(2).toArray()).map((t) => t.id)).toEqual(["a"]);
    await db.tasks.delete("a");
    expect(await db.tasks.get("a")).toBeUndefined();
  });
});

describe("writeAtomic", () => {
  let db: LocalDb;
  beforeEach(async () => {
    db = await openLocalDb(newProfile());
  });

  it("commits entity write and outbox rows together", async () => {
    const r = await writeAtomic(
      db,
      [db.tasks],
      async () => {
        await db.tasks.put(task("a"));
        return "ok";
      },
      [
        { opId: "op-1", entityType: "task", entityId: "a", op: "create", payload: { title: "t-a" } },
        { entityType: "task", entityId: "a", op: "update", baseRev: 1, payload: { done: 1 } },
      ],
    );
    expect(r).toBe("ok");
    expect(await db.tasks.toArray()).toEqual([task("a")]);
    const box = await listOutbox(db);
    expect(box).toHaveLength(2);
    expect(box[0]).toMatchObject({
      seq: 1,
      opId: "op-1",
      entityType: "task",
      entityId: "a",
      op: "create",
      payload: { title: "t-a" },
      status: "pending",
      attempts: 0,
    });
    expect(box[1].opId).toMatch(/^[0-9a-f-]{36}$/); // auto-generated
    expect(box[1].baseRev).toBe(1);
    expect(await countPending(db)).toBe(2);
  });

  it("rolls back BOTH tables when work throws after the entity write", async () => {
    await db.tasks.put(task("keep"));
    await expect(
      writeAtomic(
        db,
        [db.tasks],
        async () => {
          await db.tasks.put(task("new"));
          await db.tasks.update("keep", { rev: 99 });
          throw new Error("boom");
        },
        [{ opId: "op-x", entityType: "task", entityId: "new", op: "create", payload: {} }],
      ),
    ).rejects.toMatchObject({ name: "LocalStorageError", kind: "unknown", message: "boom" });
    expect(await db.tasks.toArray()).toEqual([task("keep")]);
    expect(await db.outbox.toArray()).toEqual([]);
  });

  it("rolls back the entity write when the outbox add fails (duplicate opId)", async () => {
    await writeAtomic(db, [db.tasks], async () => void (await db.tasks.put(task("first"))), [
      { opId: "dup", entityType: "task", entityId: "first", op: "create", payload: 1 },
    ]);
    const before = await db.outbox.toArray();
    await expect(
      writeAtomic(db, [db.tasks], async () => void (await db.tasks.put(task("second"))), [
        { opId: "dup", entityType: "task", entityId: "second", op: "create", payload: 2 },
      ]),
    ).rejects.toBeInstanceOf(LocalStorageError);
    expect(await db.tasks.toArray()).toEqual([task("first")]);
    expect(await db.outbox.toArray()).toEqual(before);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ opId: "dup", entityId: "first", payload: 1 });
  });

  it("rolls back when the transaction is aborted inside work (aborted)", async () => {
    await expect(
      writeAtomic(
        db,
        [db.tasks],
        async (tx) => {
          await db.tasks.put(task("a"));
          tx.abort();
          await db.tasks.put(task("b"));
        },
        [{ opId: "o", entityType: "task", entityId: "a", op: "create", payload: {} }],
      ),
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(await db.tasks.toArray()).toEqual([]);
    expect(await db.outbox.toArray()).toEqual([]);
  });

  it("abort as the last step of work also reports aborted and rolls back", async () => {
    await expect(
      writeAtomic(db, [db.tasks], async (tx) => {
        await db.tasks.put(task("a"));
        tx.abort();
      }, [{ opId: "o", entityType: "task", entityId: "a", op: "create", payload: {} }]),
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(await db.tasks.toArray()).toEqual([]);
    expect(await db.outbox.toArray()).toEqual([]);
  });

  it("classifies a QuotaExceededError thrown inside work and rolls back", async () => {
    await expect(
      writeAtomic(
        db,
        [db.tasks],
        async () => {
          await db.tasks.put(task("a"));
          throw new DOMException("disk full", "QuotaExceededError");
        },
        [{ opId: "o", entityType: "task", entityId: "a", op: "create", payload: {} }],
      ),
    ).rejects.toMatchObject({ kind: "quota" });
    expect(await db.tasks.toArray()).toEqual([]);
    expect(await db.outbox.toArray()).toEqual([]);
  });

  it("works without ops and supports the outbox status lifecycle", async () => {
    await writeAtomic(db, [db.tasks], async () => void (await db.tasks.put(task("a"))));
    expect(await db.outbox.count()).toBe(0);
    await writeAtomic(db, [], async () => {}, [
      { opId: "o1", entityType: "task", entityId: "a", op: "update", payload: {} },
      { opId: "o2", entityType: "task", entityId: "a", op: "update", payload: {} },
    ]);
    expect(await markOutbox(db, "o1", "sending")).toBe(1);
    expect(await markOutbox(db, "o2", "failed")).toBe(1);
    expect(await markOutbox(db, "nope", "failed")).toBe(0);
    expect((await listOutbox(db, { status: "sending" })).map((r) => r.opId)).toEqual(["o1"]);
    expect((await listOutbox(db, { status: "failed" })).map((r) => r.opId)).toEqual(["o2"]);
    expect(await countPending(db)).toBe(0);
    await markOutbox(db, "o1", "pending");
    expect(await countPending(db)).toBe(1);
  });
});

describe("classifyStorageError", () => {
  it.each([
    ["QuotaExceededError", "quota"],
    ["VersionError", "version-downgrade"],
    ["DatabaseClosedError", "closed"],
    ["InvalidStateError", "unavailable"],
    ["SecurityError", "unavailable"],
    ["AbortError", "aborted"],
    ["SomethingElse", "unknown"],
  ])("%s -> %s", (name, kind) => {
    expect(classifyStorageError(new DOMException("m", name)).kind).toBe(kind);
  });
  it("looks inside Dexie inner errors and detects blocked", () => {
    expect(classifyStorageError({ name: "UnknownError", inner: new DOMException("m", "QuotaExceededError") }).kind).toBe(
      "quota",
    );
    expect(classifyStorageError(new Error("open request blocked by other tab")).kind).toBe("blocked-version");
    expect(classifyStorageError("weird").kind).toBe("unknown");
  });
});

describe("migrations", () => {
  it("upgrades a v1-only database to v2 and preserves existing rows", async () => {
    const p = newProfile();
    const v1 = new Dexie(dbNameFor(p));
    v1.version(1).stores({
      meta: "key",
      outbox: "++seq, &opId, entityType, entityId, status, createdAt",
      drafts: "key",
      tasks: "id, updatedAt, date, done",
      tombstones: "id",
    });
    const tasks = [task("a", { title: "ß ünï ✓" }), task("b", { rev: 7, nested: { x: [1, 2, { y: null }] } })];
    const outbox = [
      { opId: "o1", entityType: "task", entityId: "a", op: "create", payload: { k: 1 }, status: "pending", createdAt: 5, attempts: 0 },
      { opId: "o2", entityType: "task", entityId: "b", op: "update", baseRev: 6, payload: [1, "2"], status: "failed", createdAt: 6, attempts: 2 },
    ];
    const drafts = [{ key: "form:x", value: { text: "unsaved" }, updatedAt: 42 }];
    await v1.table("tasks").bulkPut(tasks);
    await v1.table("outbox").bulkAdd(outbox);
    await v1.table("drafts").bulkPut(drafts);
    await v1.table("meta").put({ key: "k", value: "v" });
    await v1.table("tombstones").put({ id: "gone", updatedAt: 3 });
    const rawBefore = {
      tasks: await v1.table("tasks").toArray(),
      outbox: await v1.table("outbox").toArray(),
    };
    v1.close();

    const db = await openLocalDb(p);
    expect(db.verno).toBe(SCHEMA_VERSION);
    expect(await db.tasks.toArray()).toEqual(rawBefore.tasks);
    expect(await db.outbox.toArray()).toEqual(rawBefore.outbox);
    expect(rawBefore.outbox.map((r) => r.seq)).toEqual([1, 2]);
    expect(await db.drafts.toArray()).toEqual(drafts);
    expect(await db.meta.toArray()).toEqual([{ key: "k", value: "v" }]);
    expect(await db.tombstones.toArray()).toEqual([{ id: "gone", updatedAt: 3 }]);
    // upgrade() ran exactly once and the new index works on old rows
    const log = await db.schemaLog.toArray();
    expect(log).toHaveLength(1);
    expect(log[0].version).toBe(2);
    expect((await db.tasks.where("rev").equals(7).toArray()).map((t) => t.id)).toEqual(["b"]);
    // outbox unique opId still enforced; seq continues
    await db.outbox.add({ ...outbox[0], opId: "o3" } as never);
    expect((await db.outbox.orderBy("seq").last())?.seq).toBe(3);
    await expect(db.outbox.add({ ...outbox[0] } as never)).rejects.toBeTruthy();
  });
});

describe("profile isolation + registry", () => {
  it("never shares tables or outbox between profiles", async () => {
    const pa = newProfile();
    const pb = newProfile();
    const a = await openLocalDb(pa);
    const b = await openLocalDb(pb);
    expect(a.name).not.toBe(b.name);
    await writeAtomic(a, [a.tasks], async () => void (await a.tasks.put(task("same", { title: "A" }))), [
      { entityType: "task", entityId: "same", op: "create", payload: "A" },
    ]);
    await writeAtomic(b, [b.tasks], async () => void (await b.tasks.put(task("same", { title: "B" }))), [
      { entityType: "task", entityId: "same", op: "create", payload: "B" },
    ]);
    expect((await a.tasks.get("same"))?.title).toBe("A");
    expect((await b.tasks.get("same"))?.title).toBe("B");
    expect((await listOutbox(a)).map((r) => r.payload)).toEqual(["A"]);
    expect((await listOutbox(b)).map((r) => r.payload)).toEqual(["B"]);
    await saveDraft(a, "k", 1);
    expect(await loadDraft(b, "k")).toBeUndefined();

    await ensureProfile({ id: pa, mode: "no-account" });
    await ensureProfile({ id: pb, mode: "no-account" });
    await removeProfileData(pa);
    expect((await listProfiles()).map((p) => p.id)).not.toContain(pa);
    expect((await listProfiles()).map((p) => p.id)).toContain(pb);
    const dbs = (await indexedDB.databases()).map((d) => d.name);
    expect(dbs).not.toContain(dbNameFor(pa));
    expect(dbs).toContain(dbNameFor(pb));
    const b2 = await openLocalDb(pb);
    expect((await b2.tasks.get("same"))?.title).toBe("B");
    expect(await b2.outbox.count()).toBe(1);
    // the removed profile reopens empty
    const a2 = await openLocalDb(pa);
    expect(await a2.tasks.count()).toBe(0);
    expect(await a2.outbox.count()).toBe(0);
  });

  it("profileIdForAccount is acct- + first 24 hex of sha256", async () => {
    const id = await profileIdForAccount("user-1");
    expect(id).toMatch(/^acct-[0-9a-f]{24}$/);
    expect(id).toBe(await profileIdForAccount("user-1"));
    expect(id).not.toBe(await profileIdForAccount("user-2"));
    // sha256("abc") = ba7816bf8f01cfea414140de5dae2223...
    expect(await profileIdForAccount("abc")).toBe("acct-ba7816bf8f01cfea414140de");
    expect(dbNameFor(DEVICE_PROFILE)).toBe("planexa-local-device");
  });

  it("registry: ensure, mode, active profile, remove clears active", async () => {
    const p = newProfile();
    const rec = await ensureProfile({ id: p, mode: "account-sync-off", accountRef: "u1" });
    expect(rec).toMatchObject({ id: p, mode: "account-sync-off", accountRef: "u1" });
    const again = await ensureProfile({ id: p, mode: "no-account" });
    expect(again.mode).toBe("account-sync-off");
    expect(again.createdAt).toBe(rec.createdAt);
    await setProfileMode(p, "account-sync-on");
    expect((await listProfiles()).find((x) => x.id === p)?.mode).toBe("account-sync-on");
    await setActiveProfile(p);
    expect(await getActiveProfile()).toBe(p);
    await removeProfileData(p);
    expect(await getActiveProfile()).toBeUndefined();
    expect((await listProfiles()).find((x) => x.id === p)).toBeUndefined();
  });
});

describe("drafts", () => {
  it("saves, loads, overwrites and clears with updatedAt", async () => {
    const db = await openLocalDb(newProfile());
    expect(await loadDraft(db, "k")).toBeUndefined();
    await saveDraft(db, "k", { a: 1 });
    expect(await loadDraft(db, "k")).toEqual({ a: 1 });
    expect(typeof (await db.drafts.get("k"))?.updatedAt).toBe("number");
    await saveDraft(db, "k", "two");
    expect(await loadDraft<string>(db, "k")).toBe("two");
    await clearDraft(db, "k");
    expect(await loadDraft(db, "k")).toBeUndefined();
    expect(await db.drafts.count()).toBe(0);
  });
});

describe("storage", () => {
  const setStorage = (v: unknown) =>
    Object.defineProperty(navigator, "storage", { value: v, configurable: true });
  afterEach(() => {
    delete (navigator as unknown as Record<string, unknown>).storage;
  });

  it("is unknown when the API is missing", async () => {
    setStorage(undefined);
    expect(await getStorageStatus()).toEqual({
      persisted: null,
      usage: null,
      quota: null,
      ratio: null,
      level: "unknown",
    });
    expect(await requestPersistence()).toBe(false);
  });

  it.each([
    [10, 100, "ok"],
    [79, 100, "ok"],
    [80, 100, "warn"],
    [94, 100, "warn"],
    [95, 100, "critical"],
  ])("usage %i/%i -> %s", async (usage, quota, level) => {
    setStorage({ estimate: async () => ({ usage, quota }), persisted: async () => true, persist: async () => true });
    const s = await getStorageStatus();
    expect(s).toMatchObject({ usage, quota, level, persisted: true });
    expect(s.ratio).toBeCloseTo(usage / quota);
    expect(await requestPersistence()).toBe(true);
  });

  it("stays unknown when estimate throws", async () => {
    setStorage({ estimate: async () => { throw new Error("x"); } });
    expect((await getStorageStatus()).level).toBe("unknown");
  });
});

describe("connection handling", () => {
  it("db.close() -> writeAtomic rejects with kind closed (no hang); openLocalDb reopens fresh", async () => {
    const p = newProfile();
    const db = await openLocalDb(p);
    await db.tasks.put(task("a"));
    db.close();
    await expect(writeAtomic(db, [db.tasks], async () => void (await db.tasks.put(task("b"))))).rejects.toMatchObject({
      kind: "closed",
    });
    await expect(saveDraft(db, "k", 1)).rejects.toMatchObject({ kind: "closed" });
    const db2 = await openLocalDb(p);
    expect(db2).not.toBe(db);
    expect(await db2.tasks.toArray()).toEqual([task("a")]);
  });

  it("closeLocalDb is intentional (no onDbClosed) and reopen gives a new instance", async () => {
    const p = newProfile();
    const cb = vi.fn();
    const off = onDbClosed(p, cb);
    const db = await openLocalDb(p);
    closeLocalDb(p);
    await Promise.resolve();
    expect(cb).not.toHaveBeenCalled();
    off();
    expect(await openLocalDb(p)).not.toBe(db);
  });

  it("another tab upgrading the schema -> versionchange: onDbClosed fires, writes fail closed, reopen works", async () => {
    const p = newProfile();
    const db = await openLocalDb(p);
    await db.tasks.put(task("a"));
    const reasons: string[] = [];
    const off = onDbClosed(p, (r) => reasons.push(r));

    const other = new Dexie(dbNameFor(p));
    other.version(3).stores({
      meta: "key",
      outbox: "++seq, &opId, entityType, entityId, status, createdAt",
      drafts: "key",
      tasks: "id, updatedAt, date, done, rev",
      tombstones: "id",
      schemaLog: "++id",
      futureTable: "id",
    });
    await other.open();
    expect(other.verno).toBe(3);
    await vi.waitFor(() => expect(reasons).toEqual(["versionchange"]));

    await expect(
      writeAtomic(db, [db.tasks], async () => void (await db.tasks.put(task("b"))), [
        { entityType: "task", entityId: "b", op: "create", payload: {} },
      ]),
    ).rejects.toMatchObject({ kind: "closed" });
    off();
    // the newer connection saw neither a partial write nor an outbox row
    expect(await other.table("tasks").toArray()).toEqual([task("a")]);
    expect(await other.table("outbox").count()).toBe(0);
    other.close();

    // a fresh open must not reuse the dead instance
    const db2 = await openLocalDb(p);
    expect(db2).not.toBe(db);
    expect(db2.isOpen()).toBe(true);
    expect(await db2.tasks.toArray()).toEqual([task("a")]);
  });
});
