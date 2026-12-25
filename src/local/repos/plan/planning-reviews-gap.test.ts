import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { decodeReview, encodeReview } from "@/data/api/api-review-repository";
import type { Repositories } from "@/data/repositories";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createLocalCalendarPersonalGap } from "../../routes/screens/calendar-personal-gap";
import { createLocalRepositories } from "../index";
import { makeRepoContext } from "../shared/context";
import { createLocalPlanningGap } from "./planning-gap";

// The Planning screen's weekly review history over the rows the Review screen writes (reviewWeekly).
const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";
const WEEK = "2026-10-10"; // a Saturday: the account week start (Iran)
const PREVIOUS = "2026-10-03";
const SECRET = "my private reflection text";

let counter = 0;
let profile: string;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let ids = 0;

const opts = () => ({ today: () => TODAY, now: () => NOW, clock: () => 1_000 + ids, newId: () => `id-${++ids}` });
const gapOn = (target: LocalDb = db) => createLocalPlanningGap(target, makeRepoContext(opts())).planning;
const repos = (target: LocalDb = db): Repositories => createLocalRepositories(target, opts());
const match = (revision: number) => ({ "If-Match": `"${revision}"` });

beforeEach(async () => {
  counter += 1;
  ids = 0;
  profile = `acct-reviews-${counter}`;
  db = await openLocalDb(profile);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

async function status(promise: Promise<unknown>): Promise<number | string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return error instanceof ApiHttpError ? error.status : error instanceof Error ? error.name : "?";
  }
}

const outbox = async () => (await listOutbox(db)).map((o) => [o.entityType, o.op, o.entityId, o.baseRev] as const);
const rows = () => db.table("reviewWeekly").toArray();

describe("planning review history", () => {
  it("lists what the Review screen saved, newest week first, with the reflection the Review text decodes back", async () => {
    await repos().review.save(PREVIOUS, { wentWell: "a" });
    await repos().review.save(WEEK, { wentWell: SECRET, slipped: "late", change: "plan more", step: "reflect" });
    const page = await gapOn().getReviews({ query: { kind: "WEEKLY", limit: "25" } });
    expect(page.items.map((item) => item.localDate)).toEqual([WEEK, PREVIOUS]);
    expect(page.nextCursor).toBeNull();
    const dto = page.items[0]!;
    expect(dto).toMatchObject({ id: WEEK, kind: "WEEKLY", revision: 1, timezone: "Asia/Tehran", firstDayOfWeek: 6 });
    expect(decodeReview(dto.reflection)).toMatchObject({ wentWell: SECRET, slipped: "late", change: "plan more", step: "reflect" });
    expect(await gapOn().getReviewsById({ path: { id: WEEK } })).toEqual(dto);
    // Paging and the date range.
    expect((await gapOn().getReviews({ query: { limit: "1" } })).nextCursor).toBe("1");
    expect((await gapOn().getReviews({ query: { from: WEEK, to: WEEK } })).items.map((item) => item.id)).toEqual([WEEK]);
    expect(await status(gapOn().getReviews({ query: { from: WEEK } }))).toBe(400);
    // Daily reviews cannot exist offline: honestly empty.
    expect((await gapOn().getReviews({ query: { kind: "MORNING" } })).items).toEqual([]);
    expect(await status(gapOn().getReviewsById({ path: { id: "2026-01-03" } }))).toBe(404);
  });

  it("a reflection saved from the history is what the Review screen then reads, and the outbox never carries the text", async () => {
    await repos().review.save(WEEK, { wentWell: "before", step: "plan" });
    const dto = await gapOn().getReviewsById({ path: { id: WEEK } });
    const edited = encodeReview({ ...decodeReview(dto.reflection), wentWell: SECRET });
    const updated = await gapOn().updateReviewsById({ path: { id: WEEK }, header: match(dto.revision), body: { reflection: edited } });
    expect(updated.revision).toBe(2);
    expect(await repos().review.get(WEEK)).toMatchObject({ week: WEEK, wentWell: SECRET, step: "plan" });
    // The Review screen saving again continues from this revision (one row, no fork).
    await repos().review.save(WEEK, { change: "more" });
    expect(await rows()).toHaveLength(1);
    expect((await gapOn().getReviewsById({ path: { id: WEEK } })).revision).toBe(3);
    expect(await outbox()).toEqual([
      ["weeklyReview", "create", WEEK, undefined],
      ["weeklyReview", "update", WEEK, 1],
      ["weeklyReview", "update", WEEK, 2],
    ]);
    expect(JSON.stringify(await listOutbox(db))).not.toContain(SECRET);
  });

  it("create makes a WEEKLY review on the account week start only; a second one for the week is 409", async () => {
    const reflection = encodeReview({ ...decodeReview(""), wentWell: SECRET });
    const created = await gapOn().createReviews({ body: { kind: "WEEKLY", localDate: WEEK, reflection } });
    expect(created).toMatchObject({ id: WEEK, revision: 1, kind: "WEEKLY", localDate: WEEK });
    expect(await repos().review.get(WEEK)).toMatchObject({ wentWell: SECRET });
    expect(await outbox()).toEqual([["weeklyReview", "create", WEEK, undefined]]);
    expect(JSON.stringify(await listOutbox(db))).not.toContain(SECRET);
    const before = await outbox();
    expect(await status(gapOn().createReviews({ body: { kind: "WEEKLY", localDate: WEEK, reflection } }))).toBe(409);
    expect(await status(gapOn().createReviews({ body: { kind: "WEEKLY", localDate: TODAY, reflection } }))).toBe(400);
    expect(await status(gapOn().createReviews({ body: { kind: "WEEKLY", localDate: PREVIOUS, reflection: "x".repeat(10_001) } }))).toBe(400);
    expect(await status(gapOn().createReviews({ body: { kind: "MORNING", localDate: TODAY, reflection } }))).toBe("LocalUnavailableError");
    expect(await outbox()).toEqual(before);
  });

  it("update and delete are revision-checked (stale 409, missing 404); delete removes the row with one delete op", async () => {
    await repos().review.save(WEEK, { wentWell: "x" });
    const { reflection } = await gapOn().getReviewsById({ path: { id: WEEK } });
    expect(await status(gapOn().updateReviewsById({ path: { id: WEEK }, header: match(9), body: { reflection } }))).toBe(409);
    expect(await status(gapOn().updateReviewsById({ path: { id: "2026-01-03" }, header: match(1), body: { reflection } }))).toBe(404);
    expect(await status(gapOn().removeReviewsById({ path: { id: WEEK }, header: match(9), body: {} }))).toBe(409);
    await gapOn().removeReviewsById({ path: { id: WEEK }, header: match(1), body: {} });
    expect(await rows()).toEqual([]);
    expect(await repos().review.get(WEEK)).toBeNull();
    expect(await outbox()).toEqual([["weeklyReview", "create", WEEK, undefined], ["weeklyReview", "delete", WEEK, 1]]);
    expect((await gapOn().getReviews({ query: {} })).items).toEqual([]);
  });

  it("rolls back: an outbox failure leaves the row and the outbox unchanged", async () => {
    await repos().review.save(WEEK, { wentWell: "x" });
    const { reflection } = await gapOn().getReviewsById({ path: { id: WEEK } });
    const before = { rows: await rows(), outbox: await listOutbox(db) };
    vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    expect(await status(gapOn().updateReviewsById({ path: { id: WEEK }, header: match(1), body: { reflection: reflection + "\n" } }))).not.toBe("ok");
    expect(await status(gapOn().removeReviewsById({ path: { id: WEEK }, header: match(1), body: {} }))).not.toBe("ok");
    vi.restoreAllMocks();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
    expect({ rows: await rows(), outbox: await listOutbox(db) }).toEqual(before);
  });

  it("two connections updating the same revision: one wins, the other is 409", async () => {
    await repos().review.save(WEEK, { wentWell: "x" });
    const { reflection } = await gapOn().getReviewsById({ path: { id: WEEK } });
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const results = await Promise.all([
      status(gapOn().updateReviewsById({ path: { id: WEEK }, header: match(1), body: { reflection: reflection + "\na" } })),
      status(gapOn(db2 as unknown as LocalDb).updateReviewsById({ path: { id: WEEK }, header: match(1), body: { reflection: reflection + "\nb" } })),
    ]);
    expect([...results].sort()).toEqual([409, "ok"]);
    db2.close();
  });

  it("is served by the scoped personalGap of Planning", async () => {
    await repos().review.save(WEEK, { wentWell: "x" });
    const gap = createLocalCalendarPersonalGap(db, makeRepoContext(opts()));
    expect((await gap.planning.getReviews({ query: { kind: "WEEKLY", limit: "25" } })).items).toHaveLength(1);
  });
});
