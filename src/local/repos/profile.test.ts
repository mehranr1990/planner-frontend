import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEVICE_PROFILE,
  getActiveProfile,
  listOutbox,
  listProfiles,
  loadDraft,
  openLocalDb,
  profileIdForAccount,
  removeProfileData,
  saveDraft,
} from "../db";
import {
  activateProfileForSession,
  createLocalRepositories,
  readAccountHint,
  resolveProfileForSession,
  writeAccountHint,
} from "./index";

let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
});

async function reposFor(session: { userId: string } | null, syncEnabled = false) {
  const { profile, mode } = await activateProfileForSession(session, { syncEnabled });
  const db = await openLocalDb(profile);
  return { profile, mode, db, tasks: createLocalRepositories(db).tasks };
}

describe("resolveProfileForSession", () => {
  it("maps no session to the device profile and a session to its own profile", async () => {
    expect(await resolveProfileForSession(null, { syncEnabled: false })).toEqual({ profile: DEVICE_PROFILE, mode: "no-account" });
    // sync flag is irrelevant without an account
    expect(await resolveProfileForSession(null, { syncEnabled: true })).toEqual({ profile: DEVICE_PROFILE, mode: "no-account" });
    const id = await profileIdForAccount("user-a");
    expect(id).toMatch(/^acct-[0-9a-f]{24}$/);
    expect(await resolveProfileForSession({ userId: "user-a" }, { syncEnabled: false })).toEqual({ profile: id, mode: "account-sync-off" });
    expect(await resolveProfileForSession({ userId: "user-a" }, { syncEnabled: true })).toEqual({ profile: id, mode: "account-sync-on" });
  });
});

describe("account isolation", () => {
  it("sign-in never copies, merges or deletes the device profile", async () => {
    const device = await reposFor(null);
    const local = await device.tasks.create({ title: "device task" });
    await saveDraft(device.db, "composer", { text: "device draft" });

    const a = await reposFor({ userId: "iso-user-a" });
    expect(a.mode).toBe("account-sync-off");
    expect(await a.tasks.list()).toEqual([]);
    expect(await listOutbox(a.db)).toEqual([]);
    expect(await loadDraft(a.db, "composer")).toBeUndefined();

    // Logout: back to the device profile, everything still there.
    const again = await reposFor(null);
    expect((await again.tasks.list()).map((t) => t.id)).toEqual([local.id]);
    expect(await loadDraft(again.db, "composer")).toEqual({ text: "device draft" });
    expect(await listOutbox(again.db)).toHaveLength(1);
    expect((await listProfiles()).map((p) => p.id)).toContain(DEVICE_PROFILE);
  });

  it("A -> B -> A returns to exactly A's data; B never sees A's tasks, outbox or drafts", async () => {
    const a1 = await reposFor({ userId: "swap-a" });
    const taskA = await a1.tasks.create({ title: "A only" });
    await a1.tasks.update(taskA.id, { priority: "high" });
    await saveDraft(a1.db, "draft", "A draft");
    const outboxA = await listOutbox(a1.db);
    const rowsA = await a1.db.tasks.toArray();

    const b = await reposFor({ userId: "swap-b" });
    expect(b.profile).not.toBe(a1.profile);
    expect(await getActiveProfile()).toBe(b.profile);
    expect(await b.tasks.list()).toEqual([]);
    expect(await b.tasks.get(taskA.id)).toBeNull();
    expect(await listOutbox(b.db)).toEqual([]);
    expect(await loadDraft(b.db, "draft")).toBeUndefined();
    const taskB = await b.tasks.create({ title: "B only" });
    expect(await listOutbox(b.db)).toHaveLength(1);

    const a2 = await reposFor({ userId: "swap-a" });
    expect(a2.profile).toBe(a1.profile);
    expect(await getActiveProfile()).toBe(a2.profile);
    expect(await a2.db.tasks.toArray()).toEqual(rowsA);
    expect(await a2.tasks.get(taskB.id)).toBeNull();
    expect(await listOutbox(a2.db)).toEqual(outboxA);
    expect(await loadDraft(a2.db, "draft")).toBe("A draft");
  });

  it("only an explicit removeProfileData deletes a profile", async () => {
    const x = await reposFor({ userId: "rm-x" });
    await x.tasks.create({ title: "keep" });
    await reposFor(null); // "logout"
    await reposFor({ userId: "rm-y" }); // another account
    const reopened = await reposFor({ userId: "rm-x" });
    expect(await reopened.tasks.list()).toHaveLength(1);
    await removeProfileData(x.profile);
    expect((await listProfiles()).map((p) => p.id)).not.toContain(x.profile);
    expect((await listProfiles()).map((p) => p.id)).toContain(DEVICE_PROFILE);
  });

  it("an existing profile keeps its stored mode when the session resolves with another sync flag", async () => {
    const on = await reposFor({ userId: "mode-a" }, true);
    expect(on.mode).toBe("account-sync-on");
    const off = await reposFor({ userId: "mode-a" }, false);
    expect(off.mode).toBe("account-sync-on");
  });
});

describe("account hint", () => {
  it("is optional, cached in localStorage and never required", () => {
    expect(readAccountHint()).toBeNull();
    writeAccountHint({ userId: "u1", label: "Mina" });
    expect(readAccountHint()).toMatchObject({ userId: "u1", label: "Mina" });
    window.localStorage.setItem("planexa.local.accountHint", "{not json");
    expect(readAccountHint()).toBeNull();
    writeAccountHint(null);
    expect(window.localStorage.getItem("planexa.local.accountHint")).toBeNull();
  });
});
