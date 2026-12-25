import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startSession, type FocusConfig, type FocusSession } from "@/features/focus/domain/timer";
import { FOCUS_PENDING_KEY, FOCUS_STORAGE_KEY, attachFocusStorage, focusStore, pendingStore, type PendingFocusEntry } from "@/features/focus/focus-store";
import { REGISTRY_DB_NAME, ensureProfile, openLocalDb, profileIdForAccount, removeProfileData, type LocalDb } from "../../db";
import { adoptionKey, claimAdoption, readAdoption, recordDiscard } from "./adoption-registry";
import { createFocusStorage } from "./index";
import { CONFIRM_READOPT_TEXT, LEGACY_STATE_KEY, adoptFocusBatch, discardFocusBatch, importScopedFocus, removeScopedFocusSource, scanFocusSources } from "./legacy";
import { focusMetaTable, focusPendingTable, focusSessionTable, timeEntryTable } from "./rows";

const MIN = 60_000;
const DAY = "2026-10-13";
const T0 = Date.UTC(2026, 9, 13, 8, 0, 0);
const CONFIG: FocusConfig = { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, cyclesBeforeLongBreak: 4, autoStartNext: false };

let counter = 0;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let dbA: LocalDb;
let dbB: LocalDb;
const A = "acct-adopt-a";
const B = "acct-adopt-b";

const entry = (opId: string, over: Partial<PendingFocusEntry> = {}): PendingFocusEntry => ({ opId, day: DAY, endAt: T0, ms: 25 * MIN, timezone: "Asia/Tehran", cycle: 1, attempts: 0, durable: true, ...over });
const putKeys = (entries: PendingFocusEntry[], session?: FocusSession, userId?: string) => {
  const suffix = userId ? `:${userId}` : "";
  window.localStorage.setItem(`${FOCUS_PENDING_KEY}${suffix}`, JSON.stringify(entries));
  if (session) window.localStorage.setItem(`${FOCUS_STORAGE_KEY}${suffix}`, JSON.stringify(session));
};
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}
async function clearAdoptions() {
  await ensureProfile({ id: "acct-adopt-boot", mode: "no-account" });
  const registry = new Dexie(REGISTRY_DB_NAME);
  await registry.open();
  await registry.table("profiles").clear();
  const meta = registry.table("meta");
  for (const key of (await meta.toCollection().primaryKeys()) as string[]) if (key.startsWith("focus-adoption:")) await meta.delete(key);
  registry.close();
}
const pendingIds = async (db: LocalDb) => (await focusPendingTable(db).toArray()).map((row) => row.opId).sort();
const bareId = async (profile = A) => (await scanFocusSources(profile)).find((batch) => batch.kind === "bare")!.id;

beforeEach(async () => {
  counter += 1;
  window.localStorage.clear();
  await clearAdoptions();
  dbA = await openLocalDb(`${A}-${counter}`);
  dbB = await openLocalDb(`${B}-${counter}`);
  await ensureProfile({ id: A, mode: "no-account" });
  await ensureProfile({ id: B, mode: "no-account" });
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("ownerless bare keys (device-level adoption)", () => {
  it("are listed with counts, never imported on their own", async () => {
    putKeys([entry("op-legacy-001"), entry("op-legacy-002")], startSession(CONFIG, null, T0));
    const [batch] = await scanFocusSources(A);
    expect(batch).toMatchObject({ kind: "bare", state: "unassigned", session: expect.anything(), pending: [expect.anything(), expect.anything()] });
    const detach = await attachFocusStorage(createFocusStorage(dbA));
    expect(focusStore.get()).toBeNull();
    expect(pendingStore.get()).toEqual([]);
    await detach();
    expect(window.localStorage.getItem(FOCUS_PENDING_KEY)).not.toBeNull();
    expect(await readAdoption(batch!.id)).toBeNull();
  });

  it("Adopt copies once, keeps opId and pending state, records the destination, keeps the keys; adopting again changes nothing", async () => {
    putKeys([entry("op-legacy-001", { attempts: 2 }), entry("op-legacy-002")], startSession(CONFIG, null, T0));
    const result = await adoptFocusBatch(dbA, A, { clock: () => T0 });
    expect(result).toMatchObject({ status: "adopted", adopted: 2, alreadyKnown: 0, sessionAdopted: true });
    expect(await pendingIds(dbA)).toEqual(["op-legacy-001", "op-legacy-002"]);
    expect((await focusPendingTable(dbA).get("op-legacy-001"))?.attempts).toBe(2);
    expect(await readAdoption(await bareId())).toMatchObject({ status: "adopted", profile: A, completedAt: T0 });
    expect(window.localStorage.getItem(FOCUS_PENDING_KEY)).not.toBeNull();
    expect(await adoptFocusBatch(dbA, A)).toMatchObject({ status: "already-adopted", adopted: 0 });
    expect(await focusPendingTable(dbA).count()).toBe(2);
    expect(await focusSessionTable(dbA).count()).toBe(1);
    expect((await scanFocusSources(A))[0]).toMatchObject({ state: "adopted-here", by: A });
  });

  it("two profiles race for the same batch: exactly one wins, the other copies nothing", async () => {
    putKeys([entry("op-race-0001"), entry("op-race-0002")], startSession(CONFIG, null, T0));
    const [first, second] = await Promise.all([adoptFocusBatch(dbA, A), adoptFocusBatch(dbB, B)]);
    expect([first.status, second.status].sort()).toEqual(["adopted", "taken"]);
    const winner = first.status === "adopted" ? A : B;
    const [won, lost] = winner === A ? [dbA, dbB] : [dbB, dbA];
    expect(await pendingIds(won)).toEqual(["op-race-0001", "op-race-0002"]);
    expect(await pendingIds(lost)).toEqual([]);
    expect(await focusSessionTable(lost).count()).toBe(0);
    const loser = winner === A ? B : A;
    expect(await adoptFocusBatch(lost, loser)).toMatchObject({ status: "taken", by: winner });
    expect(await pendingIds(lost)).toEqual([]);
    expect((await scanFocusSources(loser))[0]).toMatchObject({ state: "adopted-elsewhere", by: winner });
  });

  it("a crash between claim and copy: the other profile is locked out, the same profile's retry finishes the same adoption", async () => {
    putKeys([entry("op-crash-0001"), entry("op-crash-0002")]);
    const id = await bareId();
    await claimAdoption(id, A, { now: T0 }); // claimed, copy never ran
    expect((await scanFocusSources(A))[0]).toMatchObject({ state: "resume" });
    expect(await adoptFocusBatch(dbB, B)).toMatchObject({ status: "taken", by: A });
    expect(await pendingIds(dbB)).toEqual([]);
    expect(await adoptFocusBatch(dbA, A, { clock: () => T0 + 5 })).toMatchObject({ status: "resumed", adopted: 2 });
    expect(await pendingIds(dbA)).toEqual(["op-crash-0001", "op-crash-0002"]);
    expect(await readAdoption(id)).toMatchObject({ status: "adopted", profile: A });
  });

  it("a crash after the copy but before the registry update: the retry adds nothing and completes", async () => {
    putKeys([entry("op-crash-0001")]);
    const id = await bareId();
    await adoptFocusBatch(dbA, A);
    // Put the registry row back to "claimed" (what a crash before completeAdoption leaves).
    const registry = new Dexie(REGISTRY_DB_NAME);
    await registry.open();
    await registry.table("meta").put({ key: adoptionKey(id), value: { batchId: id, status: "claimed", profile: A, at: T0 } });
    registry.close();
    expect(await adoptFocusBatch(dbA, A)).toMatchObject({ status: "resumed", adopted: 0, alreadyKnown: 1 });
    expect(await focusPendingTable(dbA).count()).toBe(1);
    expect(await readAdoption(id)).toMatchObject({ status: "adopted" });
  });

  it("a claim of a profile that no longer exists and never finished can be taken over; a completed adoption cannot", async () => {
    putKeys([entry("op-gone-0001")]);
    const id = await bareId();
    await claimAdoption(id, "acct-removed", { now: T0 });
    expect(await adoptFocusBatch(dbB, B)).toMatchObject({ status: "adopted" });
    expect(await readAdoption(id)).toMatchObject({ status: "adopted", profile: B });
    await removeProfileData(B);
    expect(await adoptFocusBatch(dbA, A)).toMatchObject({ status: "taken", by: B });
  });

  it("an adoption into a profile that has another running session refuses before claiming anything", async () => {
    putKeys([entry("op-legacy-001")], startSession(CONFIG, "x", T0));
    await focusSessionTable(dbA).put({ key: "active", session: startSession(CONFIG, "y", T0 + MIN), updatedAt: 1 });
    expect(await rejection(adoptFocusBatch(dbA, A))).toMatchObject({ code: "conflict" });
    expect(await focusPendingTable(dbA).count()).toBe(0);
    expect(await readAdoption(await bareId())).toBeNull();
    expect(await adoptFocusBatch(dbB, B)).toMatchObject({ status: "adopted" });
  });

  it("cycles already queued or recorded in the profile are not duplicated", async () => {
    await timeEntryTable(dbA).add({ id: "e1", opId: "op-legacy-003", day: DAY, days: [DAY], startAt: "", endAt: "", startMs: 0, endMs: 1, durationMs: 1, timezone: "Asia/Tehran", cycle: 1, taskId: null, source: "focus", rev: 1, updatedAt: 1 });
    putKeys([entry("op-legacy-001"), entry("op-legacy-003")]);
    expect(await adoptFocusBatch(dbA, A)).toMatchObject({ adopted: 1, alreadyKnown: 1 });
    expect(await pendingIds(dbA)).toEqual(["op-legacy-001"]);
  });

  it("unreadable data is kept untouched and cannot be adopted", async () => {
    window.localStorage.setItem(FOCUS_PENDING_KEY, "{not json");
    expect((await scanFocusSources(A))[0]).toMatchObject({ unreadable: true });
    expect(await rejection(adoptFocusBatch(dbA, A))).toMatchObject({ code: "invalid" });
    expect(window.localStorage.getItem(FOCUS_PENDING_KEY)).toBe("{not json");
  });
});

describe("Discard", () => {
  it("needs confirmation, is recorded, removes the keys, and nobody can adopt it afterwards; new data later is a new batch", async () => {
    putKeys([entry("op-legacy-001")]);
    const id = await bareId();
    expect(await rejection(discardFocusBatch({ confirmed: false }))).toMatchObject({ code: "invalid" });
    expect(window.localStorage.getItem(FOCUS_PENDING_KEY)).not.toBeNull();
    await discardFocusBatch({ confirmed: true, at: T0 });
    expect(window.localStorage.getItem(FOCUS_PENDING_KEY)).toBeNull();
    expect(await readAdoption(id)).toMatchObject({ status: "discarded" });
    expect(await scanFocusSources(A)).toEqual([]);
    putKeys([entry("op-legacy-009")]);
    expect((await scanFocusSources(A))[0]).toMatchObject({ state: "unassigned" });
  });

  it("a crash after recording the decision leaves a leftover that Discard finishes, and Adopt refuses", async () => {
    putKeys([entry("op-legacy-001")]);
    const id = await bareId();
    await recordDiscard(id, T0);
    expect((await scanFocusSources(A))[0]).toMatchObject({ state: "discarded", leftover: true });
    expect(await adoptFocusBatch(dbA, A)).toMatchObject({ status: "discarded" });
    expect(await focusPendingTable(dbA).count()).toBe(0);
    await discardFocusBatch({ confirmed: true });
    expect(window.localStorage.getItem(FOCUS_PENDING_KEY)).toBeNull();
  });

  it("is refused once a profile adopted the batch (it is that profile's now)", async () => {
    putKeys([entry("op-legacy-001")]);
    await adoptFocusBatch(dbA, A);
    expect(await rejection(discardFocusBatch({ confirmed: true }))).toMatchObject({ code: "conflict" });
    expect(window.localStorage.getItem(FOCUS_PENDING_KEY)).not.toBeNull();
  });
});

describe("the old shared marker", () => {
  const oldFingerprint = (rawSession: string | null, rawPending: string | null) => {
    let hash = 5381;
    const text = [rawSession ?? "<none>", rawPending ?? "<none>"].join("|");
    for (let index = 0; index < text.length; index += 1) hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0;
    return `${text.length}:${(hash >>> 0).toString(16)}`;
  };
  const mark = (status: "adopted" | "discarded", profile?: string) => {
    const print = oldFingerprint(window.localStorage.getItem(FOCUS_STORAGE_KEY), window.localStorage.getItem(FOCUS_PENDING_KEY));
    window.localStorage.setItem(LEGACY_STATE_KEY, JSON.stringify({ status, fingerprint: print, at: T0, ...(profile ? { profile } : {}) }));
  };

  it("adopted without a known destination is adopted-unknown: no re-adoption without the confirmation text", async () => {
    putKeys([entry("op-old-0001")]);
    mark("adopted");
    expect((await scanFocusSources(A))[0]).toMatchObject({ state: "adopted-unknown" });
    expect(await adoptFocusBatch(dbA, A)).toMatchObject({ status: "needs-confirmation" });
    expect(await adoptFocusBatch(dbA, A, { confirmText: "adopt" })).toMatchObject({ status: "needs-confirmation" });
    expect(await focusPendingTable(dbA).count()).toBe(0);
    expect(await adoptFocusBatch(dbA, A, { confirmText: CONFIRM_READOPT_TEXT })).toMatchObject({ status: "adopted", adopted: 1 });
    expect(await adoptFocusBatch(dbB, B, { confirmText: CONFIRM_READOPT_TEXT })).toMatchObject({ status: "taken", by: A });
  });

  it("adopted with a known profile is that profile's; discarded is discarded; the marker is never used again once the registry has a record", async () => {
    putKeys([entry("op-old-0001")]);
    mark("adopted", B);
    expect((await scanFocusSources(A))[0]).toMatchObject({ state: "adopted-elsewhere", by: B });
    window.localStorage.removeItem(LEGACY_STATE_KEY);
    expect((await scanFocusSources(A))[0]).toMatchObject({ state: "adopted-elsewhere", by: B });
    window.localStorage.clear();
    putKeys([entry("op-old-0002")]);
    mark("discarded");
    expect((await scanFocusSources(A))[0]).toMatchObject({ state: "discarded", leftover: true });
  });
});

describe("scoped keys", () => {
  it("of this account: shows counts, imports once (marker verified), keeps the source until removal, claims the batch for this profile", async () => {
    const profile = await profileIdForAccount("user-a");
    const db = await openLocalDb(`${profile}-test-${counter}`);
    await ensureProfile({ id: profile, mode: "account-sync-off" });
    putKeys([entry("op-scoped-001"), entry("op-scoped-002")], startSession(CONFIG, null, T0), "user-a");
    putKeys([entry("op-scoped-b01")], undefined, "user-b");
    const batches = await scanFocusSources(profile, db);
    expect(batches.find((batch) => batch.userId === "user-a")).toMatchObject({ target: "this-profile", state: "unassigned", pending: [expect.anything(), expect.anything()], session: expect.anything() });
    expect(batches.find((batch) => batch.userId === "user-b")).toMatchObject({ target: "none" });
    expect(await rejection(removeScopedFocusSource(db, "user-a"))).toMatchObject({ code: "invalid" });
    expect(await importScopedFocus(db, "user-a", () => T0)).toMatchObject({ status: "imported", entries: 2, sessionImported: true, verified: true });
    expect(await pendingIds(db)).toEqual(["op-scoped-001", "op-scoped-002"]);
    expect(await importScopedFocus(db, "user-a")).toMatchObject({ status: "already-imported" });
    expect(await focusPendingTable(db).count()).toBe(2);
    expect((await scanFocusSources(profile, db)).find((batch) => batch.userId === "user-a")).toMatchObject({ state: "adopted-here" });
    expect(window.localStorage.getItem(`${FOCUS_PENDING_KEY}:user-a`)).not.toBeNull();
    // Another profile cannot adopt this account's keys: the account has a profile here.
    expect(await rejection(adoptFocusBatch(dbB, B, { userId: "user-a" }))).toMatchObject({ code: "invalid" });
    await removeScopedFocusSource(db, "user-a");
    expect(window.localStorage.getItem(`${FOCUS_PENDING_KEY}:user-a`)).toBeNull();
    expect(window.localStorage.getItem(`${FOCUS_PENDING_KEY}:user-b`)).not.toBeNull();
  });

  it("another account's profile sees them as belonging to that profile (read-only), and its import is refused when another profile already holds the batch", async () => {
    const profile = await profileIdForAccount("user-a");
    const db = await openLocalDb(`${profile}-race-${counter}`);
    putKeys([entry("op-scoped-001")], undefined, "user-a");
    // Before the account has a profile, the keys are ownerless: profile A adopts them.
    expect(await adoptFocusBatch(dbA, A, { userId: "user-a" })).toMatchObject({ status: "adopted", adopted: 1 });
    await ensureProfile({ id: profile, mode: "account-sync-off" });
    expect((await scanFocusSources(B)).find((batch) => batch.userId === "user-a")).toMatchObject({ target: "other-profile" });
    expect((await scanFocusSources(profile, db)).find((batch) => batch.userId === "user-a")).toMatchObject({ target: "this-profile", state: "adopted-elsewhere", by: A });
    expect(await importScopedFocus(db, "user-a")).toMatchObject({ status: "taken" });
    expect(await focusPendingTable(db).count()).toBe(0);
  });

  it("of an account with no profile on this device are ownerless: one adoption, the second profile sees read-only information", async () => {
    putKeys([entry("op-orphan-001"), entry("op-orphan-002")], undefined, "user-z");
    const [first, second] = await Promise.all([adoptFocusBatch(dbA, A, { userId: "user-z" }), adoptFocusBatch(dbB, B, { userId: "user-z" })]);
    expect([first.status, second.status].sort()).toEqual(["adopted", "taken"]);
    expect((await pendingIds(dbA)).length + (await pendingIds(dbB)).length).toBe(2);
    const loser = first.status === "taken" ? A : B;
    expect((await scanFocusSources(loser)).find((batch) => batch.userId === "user-z")).toMatchObject({ state: "adopted-elsewhere" });
    await focusMetaTable(dbA).count();
  });

  it("unreadable scoped data is not imported", async () => {
    const profile = await profileIdForAccount("user-a");
    const db = await openLocalDb(`${profile}-bad-${counter}`);
    window.localStorage.setItem(`${FOCUS_PENDING_KEY}:user-a`, "garbage");
    expect(await importScopedFocus(db, "user-a")).toMatchObject({ status: "unreadable", verified: false });
    expect(await focusPendingTable(db).count()).toBe(0);
  });
});
