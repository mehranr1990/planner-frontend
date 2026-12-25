import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations, dbNameFor, subscribeLocalChanges, type LocalChange, type LocalDb } from "../../db";
import { createLocalTasksRepository } from "../tasks-repo";

/*
 * Cross-tab propagation at the db level. In Node every "tab" shares one change-bus module, so the same-process
 * listener path delivers; the BroadcastChannel path is checked with an independent channel instance (Node's
 * BroadcastChannel never echoes to the posting instance, other instances in the process do receive).
 * Real two-tab check (browser): open /personal/tasks in two tabs of one profile, add a task in tab 2,
 * tab 1's list must update without reload; a tab of a different profile must not refetch.
 */
async function connect(profile: string): Promise<LocalDb> {
  const db = new Dexie(dbNameFor(profile));
  applyMigrations(db);
  await db.open();
  return db as unknown as LocalDb;
}

const open: LocalDb[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

describe("local change propagation", () => {
  it("a write on connection 2 notifies subscribers registered for connection 1's db name", async () => {
    const one = await connect("xtab-a");
    const two = await connect("xtab-a");
    const other = await connect("xtab-b");
    open.push(one, two, other);
    const heard: LocalChange[] = [];
    const otherHeard: LocalChange[] = [];
    const off = subscribeLocalChanges(one.name, (change) => heard.push(change));
    const offOther = subscribeLocalChanges(other.name, (change) => otherHeard.push(change));

    await createLocalTasksRepository(two, { today: () => "2026-10-13" }).create({ title: "from tab 2" });

    expect(heard).toHaveLength(1);
    expect(heard[0]!.db).toBe(one.name);
    expect(heard[0]!.tables).toEqual(expect.arrayContaining(["tasks", "outbox"]));
    expect(JSON.stringify(heard[0])).not.toContain("from tab 2"); // names only, never content
    expect(otherHeard).toHaveLength(0);

    off();
    offOther();
    await createLocalTasksRepository(two, { today: () => "2026-10-13" }).create({ title: "after unsubscribe" });
    expect(heard).toHaveLength(1);
  });

  it("also posts the change on the BroadcastChannel for other tabs", async () => {
    if (typeof BroadcastChannel === "undefined") return; // documented: browser-only path
    const two = await connect("xtab-c");
    open.push(two);
    const probe = new BroadcastChannel("planexa-local-change");
    const received = new Promise<LocalChange>((resolve) => probe.addEventListener("message", (e) => resolve((e as MessageEvent<LocalChange>).data)));
    await createLocalTasksRepository(two, { today: () => "2026-10-13" }).create({ title: "x" });
    const change = await Promise.race([received, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("no broadcast")), 2000))]);
    probe.close();
    expect(change.db).toBe(two.name);
    expect(change.tables).toContain("tasks");
  });
});
