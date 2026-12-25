import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiHttpError, hasApiReason } from "@/api/errors";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, writeAtomic, type LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import { makeRepoContext } from "../shared/context";
import { createLocalJournalPersonalGap, createLocalPersonalGap } from "../../routes/screens/notes-personal-gap";
import { appendJournalLineInTx, createLocalJournalRecords, createLocalJournalRepository, journalWriteTables, type LocalJournalRecords } from "./index";

const SECRET = "SECRET-SENTINEL-7731";
const TODAY = "2026-10-13";
let counter = 0;
let profile: string;
let db: LocalDb;
let tick: number;
let ids: number;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let records: LocalJournalRecords;
let journal: ReturnType<typeof createLocalJournalRepository>;

const ctx = () =>
  makeRepoContext({
    today: () => TODAY,
    now: () => `${TODAY}T10:00:${String(tick++).padStart(2, "0")}+03:30`,
    clock: () => 1_700_000_000_000 + tick,
    newId: () => `00000000-0000-4000-8000-${String(ids++).padStart(12, "0")}`,
  });
const content = (text: string) => ({ format: "MARKDOWN" as const, version: 1 as const, content: text });
const match = (rev: number) => ({ "If-Match": `"${rev}"` });
const status = (error: unknown) => (error instanceof ApiHttpError ? error.status : undefined);

beforeEach(async () => {
  counter += 1;
  profile = `acct-jrec-${counter}`;
  db = await openLocalDb(profile);
  tick = 0;
  ids = 1;
  records = createLocalJournalRecords(db, ctx());
  journal = createLocalJournalRepository(db, ctx());
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

const range = { from: "2026-10-01", to: "2026-10-14" };

describe("journal records: day entries are the CHECK_IN records", () => {
  it("maps the day's entry (id = day, online Markdown encoding, rev, kind CHECK_IN) and lists / reads it", async () => {
    await journal.saveEntry(TODAY, { text: "hello", wentWell: "tea", tags: ["calm"] });
    const row = await db.table("notesJournal").get(TODAY);
    const list = await records.journal.getAll({ query: range });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id: TODAY, kind: "CHECK_IN", localDate: TODAY, title: null, deleted: false, revision: row.rev });
    expect(list.items[0]!.content.content).toBe("hello\n\n## Went well\ntea\n\n## Tags\n#calm");
    expect((await records.journal.getById({ path: { id: TODAY } })).revision).toBe(row.rev);
    expect((await records.journal.getAll({ query: { ...range, kind: "FREEFORM" } })).items).toEqual([]);
    // `to` is exclusive (Backend journal.repository.ts:124-129).
    expect((await records.journal.getAll({ query: { from: "2026-10-01", to: TODAY } })).items).toEqual([]);
    expect(status(await rejection(records.journal.getById({ path: { id: "2026-01-01" } })))).toBe(404);
  });

  it("applies the Backend range rules: from + to together, to after from, at most 366 days", async () => {
    for (const query of [{ from: "2026-10-01" }, { to: "2026-10-01" }, { from: "2026-10-05", to: "2026-10-05" }, { from: "2026-10-05", to: "2026-10-01" }, { from: "2025-01-01", to: "2026-10-01" }, { from: "bad", to: "2026-10-01" }]) {
      expect(status(await rejection(records.journal.getAll({ query })))).toBe(400);
      expect(status(await rejection(records.moods.getAll({ query })))).toBe(400);
    }
  });

  it("history is real from now on: one snapshot per write in the SAME transaction, ascending, current last; Inbox appends count too", async () => {
    await journal.saveEntry(TODAY, { text: "one" });
    await journal.saveEntry(TODAY, { text: "two" });
    await writeAtomic(db, journalWriteTables(db), (_tx, emit) => appendJournalLineInTx(db, ctx(), TODAY, "three", emit));
    const history = await records.journal.getByIdHistory({ path: { id: TODAY } });
    expect(history.items.map((item) => [item.revision, item.current, item.content.content])).toEqual([
      [1, false, "one"],
      [2, false, "two"],
      [3, true, "two\nthree"],
    ]);
    expect(await db.table("notesJournalRevisions").count()).toBe(3);
    expect(status(await rejection(records.journal.getByIdHistory({ path: { id: "2026-01-02" } })))).toBe(404);
  });

  it("a day written before history existed shows its current revision synthesized, and the next write keeps the revision it leaves", async () => {
    const entry = { day: "2026-10-05", mood: null, energy: null, checkedInAt: null, wentWell: "", text: "old text", prompts: [], tags: [], updatedAt: "2026-10-05T08:00:00+03:30" };
    await db.table("notesJournal").put({ id: entry.day, rev: 4, updatedAt: 1, entry });
    const before = await records.journal.getByIdHistory({ path: { id: entry.day } });
    expect(before.items.map((i) => [i.revision, i.current, i.content.content])).toEqual([[4, true, "old text"]]);
    expect(await db.table("notesJournalRevisions").count()).toBe(0); // reads never write
    await journal.saveEntry(entry.day, { text: "new text" });
    expect((await records.journal.getByIdHistory({ path: { id: entry.day } })).items.map((i) => [i.revision, i.current, i.content.content])).toEqual([
      [4, false, "old text"],
      [5, true, "new text"],
    ]);
  });

  it("remove needs the row's rev (If-Match, 409 otherwise), emits one delete op with ids only, and keeps the removed entry for 'Removed records'", async () => {
    await journal.saveEntry(TODAY, { text: SECRET });
    const row = await db.table("notesJournal").get(TODAY);
    expect(status(await rejection(records.journal.removeById({ path: { id: TODAY }, header: match(row.rev + 1), body: {} })))).toBe(409);
    expect(status(await rejection(records.journal.removeById({ path: { id: TODAY }, body: {} })))).toBe(400);
    const removed = await records.journal.removeById({ path: { id: TODAY }, header: match(row.rev), body: {} });
    expect(removed).toMatchObject({ deleted: true, id: TODAY });
    expect(removed.content.content).toBe(SECRET);
    expect((await records.journal.getAll({ query: range })).items).toEqual([]);
    expect((await records.journal.getAll({ query: { ...range, deleted: "true" } })).items.map((i) => [i.id, i.deleted, i.content.content])).toEqual([[TODAY, true, SECRET]]);
    expect(status(await rejection(records.journal.getById({ path: { id: TODAY } })))).toBe(404);
    expect((await records.journal.getById({ path: { id: TODAY }, query: { includeDeleted: "true" } })).deleted).toBe(true);
    const history = await records.journal.getByIdHistory({ path: { id: TODAY } });
    expect(history.items.map((i) => [i.revision, i.deleted, i.current])).toEqual([[1, false, false], [1, true, true]]);
    const ops = await listOutbox(db);
    expect(ops.map((op) => [op.entityType, op.op, op.baseRev, op.payload])).toEqual([
      ["journal", "create", undefined, { day: TODAY, rev: 1 }],
      ["journal", "delete", 1, { day: TODAY, rev: 1 }],
    ]);
    expect(JSON.stringify(ops)).not.toContain(SECRET);
    // A new entry on the same day continues from the tombstone rev and leaves the removal in history.
    await journal.saveEntry(TODAY, { text: "again" });
    expect((await records.journal.getAll({ query: { ...range, deleted: "true" } })).items).toEqual([]);
    expect((await records.journal.getByIdHistory({ path: { id: TODAY } })).items.map((i) => [i.revision, i.deleted])).toEqual([[1, false], [1, true], [2, false]]);
  });

  it("an edit decodes the content back into text / went well / tags (CHECK_IN edit is hidden in the UI, API allows it) and refuses a title", async () => {
    await journal.saveEntry(TODAY, { text: "t", wentWell: "w" });
    const updated = await records.journal.updateById({ path: { id: TODAY }, header: match(1), body: { content: content("new text\n\n## Went well\nbetter\n\n## Tags\n#x #y") } });
    expect(updated.revision).toBe(2);
    expect(await journal.entry(TODAY)).toMatchObject({ text: "new text", wentWell: "better", tags: ["x", "y"] });
    expect(status(await rejection(records.journal.updateById({ path: { id: TODAY }, header: match(2), body: { title: "Named" } })))).toBe(400);
    expect(status(await rejection(records.journal.updateById({ path: { id: TODAY }, header: match(1), body: { content: content("stale") } })))).toBe(409);
  });
});

describe("journal records: freeform records (title + Markdown, several per day)", () => {
  it("creates, lists, reads, edits, removes and keeps history, one op each with ids and revs only", async () => {
    const a = await records.journal.create({ body: { title: "Trip", localDate: "2026-10-10", timezone: "Asia/Tehran", content: content(SECRET) } });
    const b = await records.journal.create({ body: { title: null, localDate: "2026-10-10", content: content("second the same day") } });
    expect(a).toMatchObject({ id: "00000000-0000-4000-8000-000000000001", kind: "FREEFORM", title: "Trip", revision: 1, localDate: "2026-10-10", deleted: false });
    expect(b.id).not.toBe(a.id);
    expect((await records.journal.getAll({ query: range })).items.map((i) => i.id)).toEqual([a.id, b.id]);
    const edited = await records.journal.updateById({ path: { id: a.id }, header: match(1), body: { title: " Trip 2 ", content: content("edited") } });
    expect(edited).toMatchObject({ revision: 2, title: "Trip 2", content: { content: "edited" } });
    expect(status(await rejection(records.journal.updateById({ path: { id: a.id }, header: match(1), body: { title: "stale" } })))).toBe(409);
    expect(status(await rejection(records.journal.updateById({ path: { id: "ghost" }, header: match(1), body: { title: "x" } })))).toBe(404);
    expect(status(await rejection(records.journal.updateById({ path: { id: a.id }, header: match(2), body: {} })))).toBe(400);
    const removed = await records.journal.removeById({ path: { id: a.id }, header: match(2), body: {} });
    expect(removed).toMatchObject({ deleted: true, revision: 3, content: { content: "edited" } });
    expect((await records.journal.getAll({ query: range })).items.map((i) => i.id)).toEqual([b.id]);
    expect((await records.journal.getAll({ query: { ...range, deleted: "true" } })).items.map((i) => [i.id, i.content.content])).toEqual([[a.id, "edited"]]);
    expect(status(await rejection(records.journal.getById({ path: { id: a.id } })))).toBe(404);
    expect((await records.journal.getById({ path: { id: a.id }, query: { includeDeleted: "true" } })).title).toBe("Trip 2");
    expect((await records.journal.getByIdHistory({ path: { id: a.id } })).items.map((i) => [i.revision, i.title, i.content.content, i.deleted, i.current])).toEqual([
      [1, "Trip", SECRET, false, false],
      [2, "Trip 2", "edited", false, false],
      [3, "Trip 2", "edited", true, true],
    ]);
    const ops = await listOutbox(db);
    expect(ops.map((op) => [op.entityType, op.op, op.baseRev, op.payload])).toEqual([
      ["journalRecord", "create", undefined, { id: a.id, rev: 1 }],
      ["journalRecord", "create", undefined, { id: b.id, rev: 1 }],
      ["journalRecord", "update", 1, { id: a.id, rev: 2 }],
      ["journalRecord", "delete", 2, { id: a.id, rev: 3 }],
    ]);
    expect(JSON.stringify(ops)).not.toContain(SECRET);
  });

  it("refuses a future day (journal.service.ts:28-30), a bad title / content and unknown keys, writing nothing", async () => {
    const bodies = [
      { title: "t", localDate: "2026-10-14", content: content("x") },
      { title: "t".repeat(301), content: content("x") },
      { title: "  ", content: content("x") },
      { title: "t", content: content("x".repeat(50001)) },
      { title: "t", content: content("<b>html</b>") },
      { title: "t", localDate: "nope", content: content("x") },
      { title: "t", content: content("x"), extra: 1 },
    ];
    for (const body of bodies) expect(status(await rejection(records.journal.create({ body: body as never })))).toBe(400);
    expect(await db.table("notesJournalRecords").count()).toBe(0);
    expect(await db.table("notesJournalRevisions").count()).toBe(0);
    expect(await listOutbox(db)).toEqual([]);
  });

  it("a freeform record never touches the day's entry and the day composer never shows it", async () => {
    await records.journal.create({ body: { title: "Side note", content: content("freeform only") } });
    expect(await journal.entry(TODAY)).toBeNull();
    expect(await db.table("notesJournal").count()).toBe(0);
    expect((await records.journal.getAll({ query: { ...range, kind: "CHECK_IN" } })).items).toEqual([]);
  });

  it("two connections: removing with the same If-Match loses with 409 and writes once", async () => {
    const a = await records.journal.create({ body: { title: "Race", content: content("x") } });
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const other = createLocalJournalRecords(db2 as unknown as LocalDb, ctx());
    const results = await Promise.allSettled([
      records.journal.removeById({ path: { id: a.id }, header: match(1), body: {} }),
      other.journal.removeById({ path: { id: a.id }, header: match(1), body: {} }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(status((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toBe(409);
    expect((await listOutbox(db)).filter((op) => op.op === "delete")).toHaveLength(1);
    expect(await db.table("notesJournalRevisions").count()).toBe(2);
    db2.close();
  });

  it("rollback: an outbox failure or a throw after the first write leaves rows, revisions and outbox unchanged (record and day entry)", async () => {
    const a = await records.journal.create({ body: { title: "Keep", content: content("intact") } });
    await journal.saveEntry(TODAY, { text: "day text" });
    const snapshot = async () => ({ rows: await db.table("notesJournalRecords").toArray(), days: await db.table("notesJournal").toArray(), revisions: await db.table("notesJournalRevisions").toArray(), ops: await listOutbox(db) });
    const before = await snapshot();
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("outbox broken"));
    await rejection(records.journal.updateById({ path: { id: a.id }, header: match(1), body: { title: "lost" } }));
    vi.spyOn(db.table("notesJournalRevisions"), "put").mockRejectedValueOnce(new Error("write failed")); // after the row was written
    await rejection(records.journal.updateById({ path: { id: a.id }, header: match(1), body: { title: "lost too" } }));
    vi.spyOn(db.table("notesJournalRevisions"), "put").mockRejectedValueOnce(new Error("disk full"));
    await rejection(records.journal.removeById({ path: { id: TODAY }, header: match(1), body: {} }));
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("outbox broken"));
    await rejection(journal.saveEntry(TODAY, { text: "lost three" }));
    expect(await snapshot()).toEqual(before);
  });
});

describe("mood records: the day's mood", () => {
  const checkIn = (day: string, mood: 1 | 2 | 3 | 4 | 5, energy: "low" | "medium" | "high") => journal.checkIn(day, { mood, energy });

  it("lists RECORDED moods (energy 1/3/5 like the online adapter), reads one, and edits it with If-Match through one journal op", async () => {
    await checkIn(TODAY, 4, "high");
    const list = await records.moods.getAll({ query: range });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id: TODAY, mood: 4, energy: 5, state: "RECORDED", localDate: TODAY, journalEntryId: TODAY, revision: 1 });
    expect((await records.moods.getAll({ query: { ...range, mood: "2" } })).items).toEqual([]);
    const saved = await records.moods.updateById({ path: { id: TODAY }, header: match(1), body: { mood: 2, energy: 2, note: "tired later" } });
    expect(saved).toMatchObject({ mood: 2, energy: 1, revision: 2, state: "RECORDED" });
    expect(await journal.entry(TODAY)).toMatchObject({ mood: 2, energy: "low", text: "tired later" }); // note joins the day's text, like a check-in note
    expect(status(await rejection(records.moods.updateById({ path: { id: TODAY }, header: match(1), body: { mood: 3 } })))).toBe(409);
    expect(status(await rejection(records.moods.updateById({ path: { id: TODAY }, header: match(2), body: { mood: 9 } })))).toBe(400);
    expect(status(await rejection(records.moods.updateById({ path: { id: "2026-01-01" }, header: match(1), body: { mood: 3 } })))).toBe(404);
    expect((await listOutbox(db)).map((op) => [op.entityType, op.op, op.baseRev, op.payload])).toEqual([
      ["journal", "create", undefined, { day: TODAY, rev: 1 }],
      ["journal", "update", 1, { day: TODAY, rev: 2 }],
    ]);
  });

  it("removing a mood voids it: it leaves RECORDED, shows under state=VOID with its last values, cannot be edited, and history ends with the void", async () => {
    await checkIn(TODAY, 5, "medium");
    await journal.saveEntry(TODAY, { text: "keeps the day alive" });
    const removed = await records.moods.removeById({ path: { id: TODAY }, header: match(2), body: {} });
    expect(removed).toMatchObject({ state: "VOID", mood: 5, revision: 3 });
    expect(await journal.entry(TODAY)).toMatchObject({ mood: null, energy: null, text: "keeps the day alive" });
    expect((await records.moods.getAll({ query: range })).items).toEqual([]);
    expect((await records.moods.getAll({ query: { ...range, state: "VOID" } })).items.map((m) => [m.id, m.mood, m.state])).toEqual([[TODAY, 5, "VOID"]]);
    expect((await records.moods.getById({ path: { id: TODAY } })).state).toBe("VOID");
    expect(status(await rejection(records.moods.updateById({ path: { id: TODAY }, header: match(3), body: { mood: 1 } })))).toBe(409);
    expect((await records.moods.getByIdHistory({ path: { id: TODAY } })).items.map((m) => [m.mood, m.energy, m.state, m.current])).toEqual([
      [5, 3, "RECORDED", false],
      [5, 3, "VOID", true],
    ]);
  });

  it("history lists only writes that changed the mood or energy, ascending, with the current one last", async () => {
    await checkIn(TODAY, 3, "low");
    await journal.saveEntry(TODAY, { text: "text only change" });
    await checkIn(TODAY, 4, "low");
    await checkIn(TODAY, 4, "high");
    const history = await records.moods.getByIdHistory({ path: { id: TODAY } });
    expect(history.items.map((m) => [m.mood, m.energy, m.current])).toEqual([[3, 1, false], [4, 1, false], [4, 5, true]]);
    expect(status(await rejection(records.moods.getByIdHistory({ path: { id: "2026-01-01" } })))).toBe(404);
  });

  it("removing the only content of the day (a mood-only entry) removes the day and still lists the mood as VOID from history", async () => {
    await checkIn(TODAY, 2, "low");
    await records.moods.removeById({ path: { id: TODAY }, header: match(1), body: {} });
    expect(await journal.entry(TODAY)).toBeNull();
    expect((await listOutbox(db)).map((op) => op.op)).toEqual(["create", "delete"]);
    expect((await records.moods.getAll({ query: { ...range, state: "VOID" } })).items.map((m) => m.mood)).toEqual([2]);
  });
});

describe("privacy and seams", () => {
  it("private text never reaches errors, console or the outbox", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    const errors: unknown[] = [];
    const a = await records.journal.create({ body: { title: SECRET, content: content(SECRET) } });
    errors.push(await rejection(records.journal.create({ body: { title: SECRET, localDate: "2999-01-01", content: content(SECRET) } })));
    errors.push(await rejection(records.journal.updateById({ path: { id: a.id }, header: match(9), body: { title: SECRET, content: content(SECRET) } })));
    errors.push(await rejection(records.journal.updateById({ path: { id: "ghost" }, header: match(1), body: { content: content(SECRET) } })));
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("quota"));
    errors.push(await rejection(records.journal.updateById({ path: { id: a.id }, header: match(1), body: { content: content(SECRET) } })));
    for (const error of errors) expect(`${String(error)}|${(error as Error).message}|${String((error as Error).cause ?? "")}`).not.toContain(SECRET);
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(await listOutbox(db))).not.toContain(SECRET);
  });

  it("the journal gap serves journal + moods for real and refuses the rest; the notes gap serves notes and answers reporting as 'unavailable by configuration', not 'failed'", async () => {
    const gap = createLocalJournalPersonalGap(db, ctx());
    const made = await gap.journal.create({ header: { "Idempotency-Key": "k" }, body: { title: "Via seam", localDate: TODAY, timezone: "Asia/Tehran", content: content("x") } } as never);
    expect((await gap.journal.getById({ path: { id: made.id }, query: { includeDeleted: "true" } } as never)).title).toBe("Via seam");
    expect((await gap.moods.getAll({ query: {} } as never)).items).toEqual([]);
    await expect((gap as unknown as { notes: { getAll(): Promise<unknown> } }).notes.getAll()).rejects.toBeInstanceOf(LocalUnavailableError);
    await expect((gap as unknown as { search: { personal(): Promise<unknown> } }).search.personal()).rejects.toBeInstanceOf(LocalUnavailableError);
    const notesGap = createLocalPersonalGap(db, ctx()) as unknown as { moderation: { getReasons(): Promise<unknown>; createReports(): Promise<unknown> }; journal: { getAll(): Promise<unknown> } };
    for (const call of [notesGap.moderation.getReasons(), notesGap.moderation.createReports()]) {
      const error = await rejection(call);
      expect(error).toBeInstanceOf(ApiHttpError);
      expect(hasApiReason(error, ["FEATURE_DISABLED"])).toBe(true);
    }
    await expect(notesGap.journal.getAll()).rejects.toBeInstanceOf(LocalUnavailableError);
  });
});
