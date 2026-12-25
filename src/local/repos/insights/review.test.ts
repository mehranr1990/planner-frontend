import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalDb } from "../../db";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb } from "../../db";
import { makeRepoContext } from "../shared/context";
import { createInsightsSlots } from "./index";
import { reviewTable } from "./review-repo";
import { unavailableRepository } from "../unavailable";
import type { Repositories } from "@/data/repositories";

const WEEK = "2026-10-10"; // a Saturday: the Iranian week's first day
const NOW = "2026-10-13T14:35:00+03:30";

let counter = 0;
let tick = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const refused = unavailableRepository<object>("x");
const slots = (target: LocalDb = db) =>
  createInsightsSlots(target, makeRepoContext({ today: () => "2026-10-13", now: () => NOW, clock: () => 5_000 + ++tick }), {
    tasks: refused, blocks: refused, goals: refused, habits: refused, journal: refused, finance: refused, plan: refused,
  } as unknown as Pick<Repositories, "tasks" | "blocks" | "goals" | "habits" | "journal" | "finance" | "plan">);
const review = (target: LocalDb = db) => slots(target).review;

beforeEach(async () => {
  counter += 1;
  db = await openLocalDb(`acct-review-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("weekly review (ported from mock-review tests)", () => {
  it("is null before it is started", async () => {
    expect(await review().get(WEEK)).toBeNull();
  });

  it("creates with defaults, then merges field by field (absent keeps, undefined keeps)", async () => {
    const first = await review().save(WEEK, { step: "carry", wentWell: "shipped" });
    expect(first).toEqual({ week: WEEK, step: "carry", wins: [], priorities: [], routes: {}, wentWell: "shipped", slipped: "", change: "", completedAt: null, updatedAt: NOW });
    const second = await review().save(WEEK, { slipped: "sleep", wentWell: undefined, completedAt: "2026-10-16T10:00:00+03:30" });
    expect(second).toMatchObject({ step: "carry", wentWell: "shipped", slipped: "sleep", completedAt: "2026-10-16T10:00:00+03:30" });
    expect(await review().get(WEEK)).toEqual(second);
  });

  it("returns clones", async () => {
    await review().save(WEEK, { wins: [{ id: "w1", title: "a", source: "own" }] });
    const got = await review().get(WEEK);
    got!.wins.push({ id: "w2", title: "b", source: "own" });
    expect((await review().get(WEEK))!.wins).toHaveLength(1);
  });

  it("enforces wins <= 5 (5 ok, 6 rejected), priorities <= 3, a real date, step and text bounds, and writes nothing", async () => {
    const win = (n: number) => ({ id: `w${n}`, title: `w${n}`, source: "own" as const });
    await expect(review().save(WEEK, { wins: [1, 2, 3, 4, 5, 6].map(win) })).rejects.toMatchObject({ code: "invalid" });
    await expect(review().save(WEEK, { priorities: [1, 2, 3, 4].map((n) => ({ id: `p${n}`, title: "p" })) })).rejects.toMatchObject({ code: "invalid" });
    await expect(review().save("2026-02-31", {})).rejects.toMatchObject({ code: "invalid" });
    await expect(review().save("next week", {})).rejects.toMatchObject({ code: "invalid" });
    await expect(review().save(WEEK, { step: "nope" as never })).rejects.toMatchObject({ code: "invalid" });
    await expect(review().save(WEEK, { wentWell: "x".repeat(10_001) })).rejects.toMatchObject({ code: "invalid" });
    expect(await reviewTable(db).count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(0);
    await expect(review().save(WEEK, { wins: [1, 2, 3, 4, 5].map(win), priorities: [1, 2, 3].map((n) => ({ id: `p${n}`, title: "p" })) })).resolves.toBeTruthy();
  });

  it("does not require a Saturday week (the week start is a setting)", async () => {
    await expect(review().save("2026-10-13", { step: "plan" })).resolves.toMatchObject({ week: "2026-10-13" });
  });
});

describe("outbox and atomicity", () => {
  it("one op per save: create, then update with baseRev; payload carries ids and revision, never text", async () => {
    await review().save(WEEK, { wentWell: "private words" });
    await review().save(WEEK, { slipped: "more private words" });
    const ops = await listOutbox(db);
    expect(ops.map(({ entityType, entityId, op, baseRev, payload, status }) => ({ entityType, entityId, op, baseRev, payload, status }))).toEqual([
      { entityType: "weeklyReview", entityId: WEEK, op: "create", baseRev: undefined, payload: { week: WEEK, rev: 1 }, status: "pending" },
      { entityType: "weeklyReview", entityId: WEEK, op: "update", baseRev: 1, payload: { week: WEEK, rev: 2 }, status: "pending" },
    ]);
    expect(JSON.stringify(ops)).not.toContain("private");
    expect(await reviewTable(db).get(WEEK)).toMatchObject({ id: WEEK, rev: 2 });
  });

  it("an outbox failure after the row was written rolls back the row and the outbox", async () => {
    await review().save(WEEK, { wentWell: "keep" });
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("quota"));
    await expect(review().save(WEEK, { wentWell: "lost", slipped: "lost" })).rejects.toBeTruthy();
    expect((await review().get(WEEK))!.wentWell).toBe("keep");
    expect((await reviewTable(db).get(WEEK))!.rev).toBe(1);
    expect(await listOutbox(db)).toHaveLength(1);
  });

  it("a first save whose outbox op fails leaves no row", async () => {
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("quota"));
    await expect(review().save(WEEK, { step: "goals" })).rejects.toBeTruthy();
    expect(await reviewTable(db).count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(0);
  });

  it("two connections saving different fields of one week both survive (read inside the transaction)", async () => {
    const db2 = new Dexie(dbNameFor(`acct-review-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const other = review(db2 as unknown as LocalDb);
    await Promise.all([review().save(WEEK, { wentWell: "A" }), other.save(WEEK, { slipped: "B" })]);
    expect(await review().get(WEEK)).toMatchObject({ wentWell: "A", slipped: "B" });
    expect((await reviewTable(db).get(WEEK))!.rev).toBe(2);
    expect((await listOutbox(db)).map((o) => o.op)).toEqual(["create", "update"]);
    db2.close();
  });
});
