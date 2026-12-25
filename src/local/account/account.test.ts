import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEVICE_PROFILE,
  getActiveProfile,
  listOutbox,
  listProfiles,
  openLocalDb,
  profileIdForAccount,
  removeProfileData,
  type LocalDb,
} from "../db";
import { activateProfileForSession, createLocalRepositories, lastActiveProfile } from "../repos";
import { deriveSessionView, probeLocalSession } from "./probe";
import { clearDeclinedUser, markSignInStarted, readDeclinedUser, readLastSession, readTransition } from "./session-cache";
import { deleteMeta } from "./registry-meta";
import { localReturnTarget, localSignInHref } from "./sign-in";
import { createLocalSessionSource, type LocalSessionSource } from "./source";
import { createFakeServer, inOneHour, userA, userB } from "./test-support";

function setup() {
  const server = createFakeServer();
  const source = createLocalSessionSource({ getClient: () => server.client, timeoutMs: 60 });
  return { server, source };
}

/** Mirrors LocalProfileProvider's boot effect line for line (repos/provider.tsx): getSession rejects => last active profile. */
async function boot(source: LocalSessionSource) {
  let session: { userId: string } | null | undefined;
  await markSignInStarted(Date.now()); // a probe needs a reason (gating is tested in account-gating.test.tsx)
  try {
    session = await source.getSession();
  } catch {
    session = undefined;
  }
  const target = session === undefined ? await lastActiveProfile() : await activateProfileForSession(session, { syncEnabled: false });
  const db = await openLocalDb(target.profile);
  return { ...target, db, tasks: createLocalRepositories(db).tasks };
}

/** Every table's rows of one profile database: the "nothing moved" evidence. */
async function dump(db: LocalDb) {
  const out: Record<string, unknown[]> = {};
  for (const table of db.tables) out[table.name] = await table.toArray();
  return out;
}
const counts = (d: Record<string, unknown[]>) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.length]));

beforeEach(async () => {
  for (const key of ["account.lastSession", "account.declinedUserId", "account.transition"]) await deleteMeta(key);
  // Start every test on the device profile (no account), like a fresh boot after logout elsewhere.
  await activateProfileForSession(null, { syncEnabled: false });
});

describe("probeLocalSession", () => {
  it("maps every answer to a value and never throws", async () => {
    const { server } = setup();
    expect(await probeLocalSession(server.client)).toEqual({ kind: "signed-out" }); // 200 null

    server.session = { user: userA, expiresAt: inOneHour() };
    expect(await probeLocalSession(server.client)).toMatchObject({ kind: "signed-in", userId: userA.id, label: "Account A" });

    server.mode = "http401";
    expect(await probeLocalSession(server.client)).toEqual({ kind: "signed-out" });
    server.mode = "http403";
    expect(await probeLocalSession(server.client)).toEqual({ kind: "unknown", reason: "forbidden" });
    server.mode = "http500";
    expect(await probeLocalSession(server.client)).toEqual({ kind: "unknown", reason: "server" });
    server.mode = "offline";
    expect(await probeLocalSession(server.client)).toEqual({ kind: "unknown", reason: "offline" });
    server.mode = "hang";
    expect(await probeLocalSession(server.client, { timeoutMs: 20 })).toEqual({ kind: "unknown", reason: "timeout" });
    expect(server.calls.every((c) => c === "GET /api/v1/auth/get-session")).toBe(true);
  });

  it("infers expiry offline only from the cached expiry time", () => {
    const unknown = { kind: "unknown", reason: "offline" } as const;
    const past = new Date(Date.now() - 1000).toISOString();
    expect(deriveSessionView(unknown, { state: "signed-in", expiresAt: past }, Date.now())).toEqual({ view: "signed-out", expiredByClock: true });
    expect(deriveSessionView(unknown, { state: "signed-in", expiresAt: inOneHour() }, Date.now())).toEqual({ view: "unknown", expiredByClock: false });
    expect(deriveSessionView(unknown, undefined, Date.now())).toEqual({ view: "unknown", expiredByClock: false });
    expect(deriveSessionView(null, undefined, Date.now()).view).toBe("unknown");
  });
});

describe("boot: which profile opens", () => {
  it("no network at all on a fresh device opens the device profile and sends nothing but the one session read", async () => {
    const { server, source } = setup();
    server.mode = "offline";
    const opened = await boot(source);
    expect(opened).toMatchObject({ profile: DEVICE_PROFILE, mode: "no-account" });
    expect(server.calls).toEqual(["GET /api/v1/auth/get-session"]);
  });

  it("the mock/no-API case makes no request at all", async () => {
    const { server } = setup();
    const source = createLocalSessionSource({ getClient: () => server.client, enabled: () => false });
    expect((await boot(source)).profile).toBe(DEVICE_PROFILE);
    expect(server.calls).toEqual([]);
  });

  it("device -> account: opens the account's own EMPTY profile; device rows, drafts and outbox are untouched; nothing is sent", async () => {
    const { server, source } = setup();
    const device = await boot(source); // signed out
    const deviceTask = await device.tasks.create({ title: "device task" });
    const deviceBefore = await dump(device.db);
    expect(counts(deviceBefore).outbox).toBeGreaterThan(0);
    const deviceOutbox = await listOutbox(device.db);

    server.session = { user: userA, expiresAt: inOneHour() };
    const a = await boot(source);
    expect(a.profile).toBe(await profileIdForAccount(userA.id));
    expect(a.profile).not.toBe(DEVICE_PROFILE);
    expect(a.mode).toBe("account-sync-off"); // signing in is not choosing Sync
    const aRows = await dump(a.db);
    expect(await a.tasks.list()).toEqual([]);
    expect(counts(aRows).tasks).toBe(0);
    expect(aRows.outbox).toEqual([]); // no upload intent created, nothing to drain

    // The device DB is byte-for-byte what it was (all tables), outbox rows still pending and unchanged.
    expect(await dump(device.db)).toEqual(deviceBefore);
    expect(await listOutbox(device.db)).toEqual(deviceOutbox);
    expect((await listOutbox(device.db)).every((o) => o.status === "pending" && o.attempts === 0)).toBe(true);
    expect((await device.tasks.list()).map((t) => t.id)).toEqual([deviceTask.id]);

    // The "kept separate" notice is queued, once, for the account profile.
    expect(await readTransition()).toMatchObject({ from: DEVICE_PROFILE, to: a.profile, userId: userA.id });
    // Only the session read went over the wire: no /sync, no /me/*, no upload.
    expect(server.calls.every((c) => c === "GET /api/v1/auth/get-session")).toBe(true);
    expect(await getActiveProfile()).toBe(a.profile);
  });

  it("A -> B -> A: each account sees only its own data; coming back restores exactly A's rows and outbox", async () => {
    const { server, source } = setup();
    server.session = { user: userA, expiresAt: inOneHour() };
    const a1 = await boot(source);
    const taskA = await a1.tasks.create({ title: "A only" });
    await a1.tasks.update(taskA.id, { priority: "high" });
    const aBefore = await dump(a1.db);
    const aOutbox = await listOutbox(a1.db);
    expect(aOutbox.length).toBeGreaterThan(0);

    server.session = { user: userB, expiresAt: inOneHour() };
    const b = await boot(source);
    expect(b.profile).not.toBe(a1.profile);
    expect(await b.tasks.list()).toEqual([]);
    expect(await b.tasks.get(taskA.id)).toBeNull();
    expect(await listOutbox(b.db)).toEqual([]);
    expect(await readTransition()).toMatchObject({ from: a1.profile, to: b.profile, userId: userB.id });
    const taskB = await b.tasks.create({ title: "B only" });
    const bBefore = await dump(b.db);
    expect(await dump(a1.db)).toEqual(aBefore); // B's session never touched A's database

    server.session = { user: userA, expiresAt: inOneHour() };
    const a2 = await boot(source);
    expect(a2.profile).toBe(a1.profile);
    expect(await dump(a2.db)).toEqual(aBefore);
    expect(await listOutbox(a2.db)).toEqual(aOutbox);
    expect(await a2.tasks.get(taskB.id)).toBeNull();
    expect(await dump(b.db)).toEqual(bBefore);
    expect(server.calls.every((c) => c === "GET /api/v1/auth/get-session")).toBe(true);
  });

  it("logout: the same account profile stays open with all data; the device profile is NOT silently opened", async () => {
    const { server, source } = setup();
    server.session = { user: userA, expiresAt: inOneHour() };
    const a = await boot(source);
    await a.tasks.create({ title: "kept after logout" });
    const before = await dump(a.db);

    server.session = null; // signed out
    const after = await boot(source);
    expect(after.profile).toBe(a.profile);
    expect(after.mode).toBe("account-sync-off");
    expect(await dump(after.db)).toEqual(before);
    expect(await source.probe()).toEqual({ kind: "signed-out" });
    expect(await readLastSession()).toMatchObject({ state: "signed-out", userId: userA.id });
    expect((await listProfiles()).map((p) => p.id)).toContain(a.profile);
  });

  it.each(["http401", "http500", "http403", "offline", "hang"] as const)("%s (expiry / Backend failure) keeps the open profile and deletes nothing", async (mode) => {
    const { server, source } = setup();
    server.session = { user: userB, expiresAt: inOneHour() };
    const b = await boot(source);
    await b.tasks.create({ title: "survives " + mode });
    const before = await dump(b.db);

    server.mode = mode;
    const after = await boot(source);
    expect(after.profile).toBe(b.profile);
    expect(await dump(after.db)).toEqual(before);
    expect((await listProfiles()).length).toBeGreaterThanOrEqual(2);
  });

  it("an offline boot after account use keeps that account's profile (cache does not pick the profile, the last active one does)", async () => {
    const { server, source } = setup();
    server.session = { user: userA, expiresAt: inOneHour() };
    const a = await boot(source);
    server.mode = "offline";
    expect((await boot(createLocalSessionSource({ getClient: () => server.client, timeoutMs: 60 }))).profile).toBe(a.profile);
  });

  it("explicit 'use device data' keeps the device profile on later boots while the account stays signed in; sign-in clears that choice", async () => {
    const { server, source } = setup();
    server.session = { user: userA, expiresAt: inOneHour() };
    const a = await boot(source);
    expect(a.profile).not.toBe(DEVICE_PROFILE);
    await source.probe();

    source.requestSwitch({ kind: "device" });
    const device = await boot(source);
    expect(device.profile).toBe(DEVICE_PROFILE);
    expect(await readDeclinedUser()).toBe(userA.id);

    // A later page load: signed in as A, but the person chose device data: no silent switch.
    expect((await boot(createLocalSessionSource({ getClient: () => server.client, timeoutMs: 60 }))).profile).toBe(DEVICE_PROFILE);

    // Explicit switch to the account (the notice button): opens A's own profile again.
    source.requestSwitch({ kind: "session", userId: userA.id });
    const back = await boot(source);
    expect(back.profile).toBe(a.profile);
    expect(await readDeclinedUser()).toBeUndefined();

    await clearDeclinedUser();
  });

  it("device data is never copied, merged or uploaded on any of these transitions (row counts and outbox of every DB)", async () => {
    const { server, source } = setup();
    const device = await boot(source);
    await device.tasks.create({ title: "d1" });
    await device.tasks.create({ title: "d2" });
    server.session = { user: userA, expiresAt: inOneHour() };
    const a = await boot(source);
    await a.tasks.create({ title: "a1" });
    const snap = async () => ({
      device: counts(await dump(await openLocalDb(DEVICE_PROFILE))),
      a: counts(await dump(await openLocalDb(a.profile))),
    });
    const base = await snap();
    const outboxBefore = { device: (await listOutbox(device.db)).length, a: (await listOutbox(a.db)).length };

    server.session = null;
    await boot(source); // logout
    server.session = { user: userA, expiresAt: inOneHour() };
    await boot(source); // sign in again
    source.requestSwitch({ kind: "device" });
    await boot(source);
    source.requestSwitch({ kind: "session", userId: userA.id });
    await boot(source);

    expect(await snap()).toEqual(base);
    expect({ device: (await listOutbox(device.db)).length, a: (await listOutbox(a.db)).length }).toEqual(outboxBefore);
    expect(server.calls.filter((c) => c !== "GET /api/v1/auth/get-session")).toEqual([]);
  });

  it("only an explicit removeProfileData deletes a profile (logout / switching never do)", async () => {
    const { server, source } = setup();
    server.session = { user: userA, expiresAt: inOneHour() };
    const a = await boot(source);
    server.session = null;
    await boot(source);
    expect((await listProfiles()).map((p) => p.id)).toContain(a.profile);
    await removeProfileData(a.profile);
    expect((await listProfiles()).map((p) => p.id)).not.toContain(a.profile);
  });
});

describe("sign-out and sign-in return path", () => {
  it("signOut: server session ends, data and open profile are untouched; failure leaves the person signed in", async () => {
    const { server, source } = setup();
    server.session = { user: userA, expiresAt: inOneHour() };
    const a = await boot(source);
    await a.tasks.create({ title: "x" });
    const before = await dump(a.db);

    server.mode = "offline";
    expect(await source.signOut()).toBe("failed");
    server.mode = "ok";
    expect(server.session).not.toBeNull();

    expect(await source.signOut()).toBe("signed-out");
    expect(server.session).toBeNull();
    expect(source.last()).toEqual({ kind: "signed-out" });
    expect(await dump(a.db)).toEqual(before);
    expect((await boot(source)).profile).toBe(a.profile);
  });

  it("returns to the local URL through the existing sign-in page's next parameter", () => {
    expect(localReturnTarget("/local/personal/tasks?view=board", "prefix")).toBe("/local/personal/tasks?view=board");
    expect(localReturnTarget("/personal/tasks", "takeover")).toBe("/personal/tasks");
    expect(localReturnTarget("/settings", "prefix")).toBe("/local/personal/tasks");
    expect(localSignInHref("/local/personal/tasks", "prefix")).toBe("/sign-in?next=%2Flocal%2Fpersonal%2Ftasks");
    // never an open redirect
    expect(localReturnTarget("//evil.test/x", "prefix")).toBe("/local/personal/tasks");
  });
});

describe("spy", () => {
  it("fetch is never used by the profile layer itself", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
    const { server, source } = setup();
    await boot(source);
    expect(server.calls.length).toBe(1);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
