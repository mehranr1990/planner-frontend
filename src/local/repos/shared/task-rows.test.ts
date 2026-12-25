import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RepositoryError } from "@/data/repositories";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, writeAtomic, type LocalDb } from "../../db";
import { createLocalRepositories } from "../index";
import { putTaskCreate, putTaskDelete, putTaskRestore, putTaskUpdate, tasksTable, taskTombstonesTable, toTask } from "./task-rows";

/*
 * putTaskDelete / putTaskRestore are the ONE implementation behind repos/tasks remove / restore and the Project projection delete /
 * restore. These tests race two real connections to the same database: exactly one writer wins, the loser sees a conflict (or replans
 * to not-found), the rev chain has no gap or duplicate and the outbox holds exactly the winner's ops.
 */

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";
let counter = 0;
let db: LocalDb;
let db2: LocalDb;

const options = (extra: { beforeCommit?: () => Promise<void> } = {}) => ({ today: () => TODAY, now: () => NOW, ...extra });
const repos = (extra: { beforeCommit?: () => Promise<void> } = {}) => createLocalRepositories(db, options(extra)).tasks;
const other = () => createLocalRepositories(db2, options()).tasks;

beforeEach(async () => {
  counter += 1;
  const profile = `acct-task-rows-${counter}`;
  db = await openLocalDb(profile);
  const second = new Dexie(dbNameFor(profile));
  applyMigrations(second);
  await second.open();
  db2 = second as unknown as LocalDb;
});
afterEach(() => db2.close());

const ops = async () => (await listOutbox(db)).map((o) => [o.op, o.baseRev ?? null] as const);
const tombstone = (id: string) => taskTombstonesTable(db).get(id);
// writeAtomic classifies what it catches: a stale row surfaces as its message (the repositories catch StaleTaskRow inside the work).
const tables = (d: LocalDb) => [tasksTable(d), taskTombstonesTable(d)];
const seed = () => repos().create({ title: "race" });

describe("putTaskDelete / putTaskRestore semantics (helper level)", () => {
  const task = { id: "t1", title: "x", scope: "personal", status: "open", createdAt: NOW, priority: null, energy: null, durationMinutes: null, date: null, time: null } as never;

  it("delete: row gone, tombstone carries the rev, one delete op with baseRev; restore continues from the tombstone", async () => {
    let created = await writeAtomic(db, tables(db), (_tx, emit) => putTaskCreate(db, task, 10, emit));
    created = await writeAtomic(db, tables(db), (_tx, emit) => putTaskUpdate(db, created, { ...toTask(created), title: "y" }, 11, emit));
    expect(created.rev).toBe(2);
    await writeAtomic(db, tables(db), (_tx, emit) => putTaskDelete(db, created, 12, emit));
    expect(await tasksTable(db).get("t1")).toBeUndefined();
    expect(await tombstone("t1")).toEqual({ id: "t1", entityType: "task", deletedAt: 12, updatedAt: 12, rev: 2 });
    const restored = await writeAtomic(db, tables(db), (_tx, emit) => putTaskRestore(db, toTask(created), 13, emit));
    expect(restored).toMatchObject({ id: "t1", rev: 3, updatedAt: 13, title: "y" });
    expect(await tombstone("t1")).toBeUndefined();
    expect(await ops()).toEqual([["create", null], ["update", 1], ["delete", 2], ["create", null]]);
  });

  it("a restore without a tombstone starts at rev 1; a restore over an existing row throws StaleTaskRow and writes nothing", async () => {
    const stored = await writeAtomic(db, tables(db), (_tx, emit) => putTaskRestore(db, task, 1, emit));
    expect(stored.rev).toBe(1);
    await expect(writeAtomic(db, tables(db), (_tx, emit) => putTaskRestore(db, task, 2, emit))).rejects.toThrow(/changed concurrently/);
    expect(await ops()).toEqual([["create", null]]);
  });

  it("two connections holding the same `before`: the first writer wins, the loser throws StaleTaskRow and leaves no tombstone or op", async () => {
    const created = await seed();
    const before = (await tasksTable(db).get(created.id))!;
    await writeAtomic(db2, tables(db2), (_tx, emit) => putTaskUpdate(db2, before, { ...toTask(before), title: "winner" }, 5, emit));
    await expect(writeAtomic(db, tables(db), (_tx, emit) => putTaskDelete(db, before, 6, emit))).rejects.toThrow(/changed concurrently/);
    await expect(writeAtomic(db, tables(db), (_tx, emit) => putTaskUpdate(db, before, { ...toTask(before), title: "loser" }, 7, emit))).rejects.toThrow(/changed concurrently/);
    expect(await tasksTable(db).get(created.id)).toMatchObject({ rev: 2, title: "winner" });
    expect(await tombstone(created.id)).toBeUndefined();
    expect(await ops()).toEqual([["create", null], ["update", 1]]);
  });
});

function once(run: () => Promise<unknown>): () => Promise<void> {
  let fired = false;
  return async () => {
    if (fired) return;
    fired = true;
    await run();
  };
}

describe("races through the repository (replan on a moved row)", () => {
  it("update vs delete: the delete lands first, the update replans to not-found; no update op, tombstone at rev 1", async () => {
    const task = await seed();
    const racing = repos({ beforeCommit: once(() => other().remove([task.id])) });
    const error = await racing.update(task.id, { priority: "high" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RepositoryError);
    expect((error as RepositoryError).code).toBe("not-found");
    expect(await tasksTable(db).get(task.id)).toBeUndefined();
    expect(await tombstone(task.id)).toMatchObject({ rev: 1, entityType: "task" });
    expect(await ops()).toEqual([["create", null], ["delete", 1]]);
  });

  it("delete vs update: the update lands first, the delete replans and tombstones the NEW rev with baseRev 2", async () => {
    const task = await seed();
    await repos({ beforeCommit: once(() => other().update(task.id, { priority: "high" })) }).remove([task.id]);
    expect(await tombstone(task.id)).toMatchObject({ rev: 2 });
    expect(await ops()).toEqual([["create", null], ["update", 1], ["delete", 2]]);
  });

  it("delete vs delete: one winner, the loser replans to not-found, exactly one delete op", async () => {
    const task = await seed();
    const error = await repos({ beforeCommit: once(() => other().remove([task.id])) }).remove([task.id]).catch((e: unknown) => e);
    expect((error as RepositoryError).code).toBe("not-found");
    expect(await ops()).toEqual([["create", null], ["delete", 1]]);
    expect(await tombstone(task.id)).toMatchObject({ rev: 1 });
  });

  it("restore vs restore, then update: one create, gapless chain create, delete(1), create (rev 2), update(2) -> rev 3", async () => {
    const task = await seed();
    const { restore: snapshot } = await repos().remove([task.id]);
    await repos({ beforeCommit: once(() => other().restore(snapshot)) }).restore(snapshot); // replans: exists again -> skipped
    await repos().update(task.id, { priority: "high" });
    expect(await tasksTable(db).get(task.id)).toMatchObject({ rev: 3 });
    expect(await tombstone(task.id)).toBeUndefined();
    expect(await ops()).toEqual([["create", null], ["delete", 1], ["create", null], ["update", 2]]);
  });

  it("delete vs restore vs update across two connections ends consistent: row xor tombstone and a gapless rev chain in the outbox", async () => {
    const task = await seed();
    const { restore: snapshot } = await repos().remove([task.id]);
    await Promise.allSettled([other().restore(snapshot), repos().restore(snapshot), other().update(task.id, { priority: "low" }), repos().remove([task.id])]);
    const row = await tasksTable(db).get(task.id);
    const stone = await tombstone(task.id);
    expect(Boolean(row) !== Boolean(stone)).toBe(true);
    let rev = 0;
    let alive = false;
    for (const op of await listOutbox(db)) {
      if (op.op === "create") {
        expect(alive).toBe(false); // never two creates in a row
        rev += 1; // a restore continues from the tombstone rev
        alive = true;
      } else {
        expect(alive).toBe(true);
        expect(op.baseRev).toBe(rev);
        if (op.op === "update") rev += 1;
        else alive = false;
      }
    }
    expect(alive).toBe(Boolean(row));
    expect(row ? row.rev : stone?.rev).toBe(rev);
  });
});
