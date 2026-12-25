import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalEntry } from "@/data/domain";
import type { JournalRepository } from "@/data/repositories";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, writeAtomic, type LocalDb } from "../../db";
import { makeRepoContext } from "../shared/context";
import { createLocalRepositories } from "../index";
import { appendJournalLineInTx, createNoteInTx, journalWriteTables, notesWriteTables, unwrapRepositoryError } from "./index";
import { createLocalJournalRepository } from "./journal-repo";
import type { JournalRow, NotesTombstoneRow } from "./rows";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";
const SECRET = "SECRET-SENTINEL-7731";

let counter = 0;
let profile: string;
let db: LocalDb;
let nowValue: string;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const ctxOptions = () => ({ today: () => TODAY, now: () => nowValue, clock: () => 1_700_000_000_000 });
const repoOn = (target: LocalDb): JournalRepository => createLocalJournalRepository(target, makeRepoContext(ctxOptions()));

beforeEach(async () => {
  counter += 1;
  profile = `acct-journal-${counter}`;
  db = await openLocalDb(profile);
  nowValue = NOW;
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const journal = () => repoOn(db);
const rawRow = (day: string) => (db.table("notesJournal") as Dexie.Table<JournalRow, string>).get(day);
const rawTombstone = (day: string) => (db.table("notesTombstones") as Dexie.Table<NotesTombstoneRow, string>).get(day);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("ported mock semantics", () => {
  it("lists a range newest first and keeps a check-in-only day", async () => {
    const repo = journal();
    await repo.saveEntry("2026-10-10", { text: "Long walk by the river", tags: ["#Walk"], mood: 4, energy: "medium" });
    await repo.saveEntry("2026-10-11", { text: "Quiet" });
    await repo.checkIn(TODAY, { mood: 4, energy: "medium" });
    const month = await repo.entries("2026-09-23", "2026-10-22");
    expect(month.map((entry) => entry.day)).toEqual([TODAY, "2026-10-11", "2026-10-10"]);
    expect(month[2]).toMatchObject({ mood: 4, energy: "medium", tags: ["walk"], text: "Long walk by the river" });
    expect(month[0]).toMatchObject({ mood: 4, text: "", checkedInAt: NOW });
    expect(await repo.entry("2026-09-01")).toBeNull();
    expect(await repo.entries("2026-10-22", "2026-09-23")).toEqual([]);
    expect(await repo.moods("2026-10-01", "2026-10-31")).toEqual([
      { day: "2026-10-10", mood: 4, energy: "medium", at: NOW },
      { day: TODAY, mood: 4, energy: "medium", at: NOW },
    ]);
  });

  it("auto-save upserts text, tags and prompts; a mood change stamps the check-in; a blank entry disappears", async () => {
    const repo = journal();
    const day = "2026-10-05";
    const saved = await repo.saveEntry(day, { text: "Quiet day", tags: ["#Calm", " calm ", ""], prompts: [{ id: "grateful", answer: "Tea" }] });
    expect(saved).toMatchObject({ text: "Quiet day", tags: ["calm"], mood: null, checkedInAt: null });
    const mood = await repo.saveEntry(day, { mood: 2 });
    expect(mood).toMatchObject({ mood: 2, energy: "medium", checkedInAt: NOW });
    expect(await repo.moods(day, day)).toHaveLength(1);
    await repo.saveEntry(day, { mood: null, text: "", tags: [], prompts: [] });
    expect(await repo.entry(day)).toBeNull();
    expect(await rawRow(day)).toBeUndefined();
  });

  it("check-in and append return the previous entry so Undo can restore or remove", async () => {
    const repo = journal();
    await repo.saveEntry("2026-10-12", { text: "Long walk.", mood: 4, energy: "medium" });
    const fresh = await repo.append("2026-10-01", "  Idea from Brain Dump ");
    expect(fresh.previous).toBeNull();
    expect(fresh.entry.text).toBe("Idea from Brain Dump");
    const more = await repo.append("2026-10-01", "Second line");
    expect(more.entry.text).toBe("Idea from Brain Dump\nSecond line");
    await repo.restoreEntry(more.previous!);
    expect((await repo.entry("2026-10-01"))?.text).toBe("Idea from Brain Dump");
    await repo.removeEntry("2026-10-01");
    expect(await repo.entry("2026-10-01")).toBeNull();

    const checkIn = await repo.checkIn("2026-10-12", { mood: 5, energy: "high", note: "Sunny" });
    expect(checkIn.previous?.mood).toBe(4);
    expect(checkIn.entry).toMatchObject({ mood: 5, energy: "high", text: "Long walk.\nSunny" });
    await expect(repo.checkIn(TODAY, { mood: 0 as never, energy: "low" })).rejects.toMatchObject({ code: "invalid" });
    await expect(repo.checkIn("2026-13-40", { mood: 3, energy: "low" })).rejects.toMatchObject({ code: "invalid" });
    await expect(repo.append(TODAY, "  ")).rejects.toMatchObject({ code: "invalid" });
    await expect(repo.removeEntry("2026-01-01")).rejects.toMatchObject({ code: "not-found" });
  });

  it("auto-save patches only the given fields: a newer mood from the sheet survives a text save", async () => {
    const repo = journal();
    const day = "2026-10-12";
    await repo.saveEntry(day, { text: "Long walk.", tags: ["walk"], mood: 4, energy: "medium" });
    const base = (await repo.entry(day))!;
    await repo.checkIn(day, { mood: 2, energy: "low" });
    const saved = await repo.saveEntry(day, { text: "Editor text", baseText: base.text });
    expect(saved).toMatchObject({ mood: 2, energy: "low", tags: base.tags, text: "Editor text" });
    const mood = await repo.saveEntry(day, { mood: 5, energy: "high" });
    expect(mood).toMatchObject({ mood: 5, energy: "high", text: "Editor text", tags: base.tags });
  });

  it("an editor text save re-appends Inbox / Brain Dump / note lines that arrived after its base", async () => {
    const repo = journal();
    const day = "2026-10-01";
    await repo.saveEntry(day, { text: "Morning", baseText: "" });
    await repo.append(day, "From Inbox");
    await repo.checkIn(day, { mood: 3, energy: "medium", note: "Sheet word" });
    const saved = await repo.saveEntry(day, { text: "Morning, then a calm afternoon", baseText: "Morning" });
    expect(saved.text).toBe("Morning, then a calm afternoon\nFrom Inbox\nSheet word");
    expect(saved.mood).toBe(3);
    await repo.append(day, "Brain Dump line");
    const again = await repo.saveEntry(day, { text: "Morning, then a calm afternoon.", baseText: "Morning, then a calm afternoon" });
    expect(again.text).toBe("Morning, then a calm afternoon.\nFrom Inbox\nSheet word\nBrain Dump line");
    const appended = await repo.append(day, "Undo me");
    await repo.restoreEntry(appended.previous!);
    expect((await repo.entry(day))?.text).toBe(again.text);
  });

  it("Shutdown's reflection keeps what was already written", async () => {
    const repo = journal();
    await repo.saveEntry("2026-10-12", { text: "Long walk.", tags: ["walk"] });
    const row = await repo.saveReflection("2026-10-12", { mood: 3, energy: "low", wentWell: "  Walk ", note: " Tired " });
    expect(row).toEqual({ day: "2026-10-12", mood: 3, energy: "low", at: NOW, wentWell: "Walk", note: "Tired" });
    expect(await repo.entry("2026-10-12")).toMatchObject({ mood: 3, wentWell: "Walk", text: "Long walk.\nTired" });
    await expect(repo.saveReflection("2026-10-12", { mood: 9 as never, energy: "low" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("returns clones: mutating a result never changes the store", async () => {
    const repo = journal();
    await repo.saveEntry(TODAY, { text: "kept", tags: ["a"] });
    const read = (await repo.entry(TODAY))!;
    read.text = "changed";
    read.tags.push("b");
    expect(await repo.entry(TODAY)).toMatchObject({ text: "kept", tags: ["a"] });
  });
});

describe("outbox contents", () => {
  it("create, update, delete, restore: exactly one op per change, revs continue through the tombstone, no text in payloads", async () => {
    const repo = journal();
    await repo.saveEntry(TODAY, { text: SECRET }); // create rev 1
    await repo.append(TODAY, `${SECRET} more`); // update rev 2
    const removed = await repo.removeEntry(TODAY); // delete, tombstone rev 2
    expect(await rawTombstone(TODAY)).toMatchObject({ kind: "journal", rev: 2 });
    await repo.restoreEntry(removed); // create rev 3, tombstone cleared
    expect(await rawTombstone(TODAY)).toBeUndefined();
    expect((await rawRow(TODAY))?.rev).toBe(3);
    await repo.saveEntry(TODAY, { text: "", tags: [] }); // blank -> delete again, tombstone rev 3
    expect((await rawTombstone(TODAY))?.rev).toBe(3);
    await repo.append(TODAY, "again"); // recreate rev 4
    expect((await rawRow(TODAY))?.rev).toBe(4);

    const ops = await listOutbox(db);
    expect(ops.map((op) => [op.entityType, op.entityId, op.op, op.baseRev, op.payload])).toEqual([
      ["journal", TODAY, "create", undefined, { day: TODAY, rev: 1 }],
      ["journal", TODAY, "update", 1, { day: TODAY, rev: 2 }],
      ["journal", TODAY, "delete", 2, { day: TODAY, rev: 2 }],
      ["journal", TODAY, "create", undefined, { day: TODAY, rev: 3 }],
      ["journal", TODAY, "delete", 3, { day: TODAY, rev: 3 }],
      ["journal", TODAY, "create", undefined, { day: TODAY, rev: 4 }],
    ]);
    expect(ops.every((op) => op.status === "pending")).toBe(true);
    expect(JSON.stringify(ops)).not.toContain(SECRET);
  });

  it("a write that changes nothing (blank on blank) writes no row and no op; a rejected one neither", async () => {
    const repo = journal();
    await repo.saveEntry("2026-10-02", { text: "", tags: [] });
    await rejection(repo.checkIn("2026-10-02", { mood: 7 as never, energy: "low" }));
    await rejection(repo.append("2026-10-02", " "));
    await rejection(repo.removeEntry("2026-10-02"));
    expect(await listOutbox(db)).toEqual([]);
    expect(await db.table("notesJournal").count()).toBe(0);
  });

  it("restore over an existing day is an update, not a duplicate create", async () => {
    const repo = journal();
    const first = await repo.append("2026-10-03", "one");
    await repo.append("2026-10-03", "two");
    await repo.restoreEntry(first.entry);
    expect((await repo.entry("2026-10-03"))?.text).toBe("one");
    expect((await listOutbox(db)).map((op) => op.op)).toEqual(["create", "update", "update"]);
  });

  it("a mood check-in persists in the profile's own database only", async () => {
    await journal().checkIn(TODAY, { mood: 4, energy: "high" });
    const other = await openLocalDb(`${profile}-other`);
    expect(await repoOn(other).entry(TODAY)).toBeNull();
    expect(await repoOn(other).moods("2026-01-01", "2026-12-31")).toEqual([]);
    expect(await repoOn(db).moods("2026-01-01", "2026-12-31")).toHaveLength(1);
  });
});

describe("rollback", () => {
  it("a throw after the first write leaves rows and outbox unchanged", async () => {
    const repo = journal();
    await repo.append(TODAY, "keep");
    const before = { row: await rawRow(TODAY), ops: await listOutbox(db) };
    // removeEntry deletes the row first, then writes the tombstone: fail on the tombstone.
    vi.spyOn(db.table("notesTombstones"), "put").mockRejectedValueOnce(new Error("disk full"));
    await rejection(repo.removeEntry(TODAY));
    expect(await rawRow(TODAY)).toEqual(before.row);
    expect(await rawTombstone(TODAY)).toBeUndefined();
    expect(await listOutbox(db)).toEqual(before.ops);
  });

  it("an outbox failure rolls the entity write back", async () => {
    const repo = journal();
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("outbox is broken"));
    await rejection(repo.append(TODAY, "never stored"));
    expect(await rawRow(TODAY)).toBeUndefined();
    expect(await listOutbox(db)).toEqual([]);
    await repo.append(TODAY, "stored now"); // and the repository still works
    expect((await rawRow(TODAY))?.rev).toBe(1);
  });
});

describe("two connections", () => {
  async function secondConnection(): Promise<LocalDb> {
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    return db2 as unknown as LocalDb;
  }

  it("concurrent appends from two connections both land, with consecutive revs", async () => {
    const db2 = await secondConnection();
    await journal().append(TODAY, "base");
    await Promise.all([journal().append(TODAY, "from tab one"), repoOn(db2).append(TODAY, "from tab two")]);
    const entry = (await journal().entry(TODAY))!;
    expect(entry.text.split("\n").sort()).toEqual(["base", "from tab one", "from tab two"]);
    expect((await rawRow(TODAY))?.rev).toBe(3);
    const ops = await listOutbox(db);
    expect(ops.map((op) => op.baseRev ?? 0).sort()).toEqual([0, 1, 2]);
    db2.close();
  });

  it("a remove + restore on another connection never produces a duplicate rev (tombstone read in the transaction)", async () => {
    const db2 = await secondConnection();
    const other = repoOn(db2);
    const first = await journal().append(TODAY, "race");
    await Promise.all([other.removeEntry(TODAY), journal().restoreEntry(first.entry)]);
    // Either order is valid; both continue from the same rev line: 1 (append), then 2 (restore or remove).
    const row = await rawRow(TODAY);
    const tombstone = await rawTombstone(TODAY);
    expect(row === undefined ? tombstone?.rev : row.rev).toBe(2);
    const ops = await listOutbox(db);
    expect(ops).toHaveLength(3);
    const written = ops.slice(1).find((op) => op.op !== "delete")!;
    expect((written.payload as { rev: number }).rev).toBe(2); // never a second "rev 1"
    db2.close();
  });
});

describe("lane C in-transaction helpers", () => {
  it("appendJournalLineInTx and createNoteInTx commit together with the caller's other writes, or not at all", async () => {
    const ctx = makeRepoContext(ctxOptions());
    const tables = [...journalWriteTables(db), ...notesWriteTables(db)];
    const change = await writeAtomic(db, tables, async (_tx, emit) => {
      const appended = await appendJournalLineInTx(db, ctx, TODAY, "from inbox", emit);
      const note = await createNoteInTx(db, ctx, { title: "From inbox", content: { format: "MARKDOWN", version: 1, content: "body" } }, emit);
      return { appended, note };
    });
    expect(change.appended.entry.text).toBe("from inbox");
    expect(change.note).toMatchObject({ title: "From inbox", revision: 1, state: "ACTIVE" });
    expect((await listOutbox(db)).map((op) => `${op.entityType}:${op.op}`)).toEqual(["journal:create", "note:create"]);

    await rejection(
      writeAtomic(db, tables, async (_tx, emit) => {
        await appendJournalLineInTx(db, ctx, TODAY, "second", emit);
        throw new Error("caller failed after the journal write");
      }),
    );
    expect((await journal().entry(TODAY))?.text).toBe("from inbox");
    expect(await listOutbox(db)).toHaveLength(2);
  });

  it("surfaces rule errors as RepositoryError through unwrapRepositoryError", async () => {
    const ctx = makeRepoContext(ctxOptions());
    const error = await rejection(writeAtomic(db, journalWriteTables(db), (_tx, emit) => appendJournalLineInTx(db, ctx, "nope", "x", emit)).catch((e) => Promise.reject(unwrapRepositoryError(e))));
    expect(error).toMatchObject({ code: "invalid" });
  });
});

describe("private content never leaks", () => {
  function spyConsole() {
    return (["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
  }
  const chainText = (error: unknown): string => {
    const parts: string[] = [];
    for (let cursor: unknown = error, depth = 0; cursor && depth < 6; depth++) {
      parts.push(String(cursor), JSON.stringify(cursor, Object.getOwnPropertyNames(Object(cursor))));
      cursor = (cursor as { cause?: unknown; inner?: unknown }).cause ?? (cursor as { inner?: unknown }).inner;
    }
    return parts.join("|");
  };

  it("errors from invalid input, not-found, storage failure and rollback carry no journal text", async () => {
    const spies = spyConsole();
    const repo = journal();
    const errors: unknown[] = [];
    errors.push(await rejection(repo.checkIn(TODAY, { mood: 9 as never, energy: "low", note: SECRET })));
    errors.push(await rejection(repo.saveEntry(TODAY, { text: SECRET, energy: "weird" as never })));
    errors.push(await rejection(repo.saveEntry("2026-99-99", { text: SECRET })));
    errors.push(await rejection(repo.append("2026-99-99", SECRET)));
    errors.push(await rejection(repo.restoreEntry({ ...(await repo.append("2026-10-09", "x")).entry, day: "bad", text: SECRET })));
    errors.push(await rejection(repo.removeEntry("2026-01-01")));
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("quota"));
    errors.push(await rejection(repo.saveEntry("2026-10-10", { text: SECRET, wentWell: SECRET })));
    vi.spyOn(db.table("notesJournal"), "put").mockRejectedValueOnce(new Error("write failed"));
    errors.push(await rejection(repo.saveEntry("2026-10-09", { text: SECRET })));
    for (const error of errors) expect(chainText(error)).not.toContain(SECRET);
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
    // The text was never stored either by the failed writes.
    expect(JSON.stringify(await db.table("notesJournal").toArray())).not.toContain(SECRET);
  });

  it("a successful write logs nothing and leaves the secret out of the outbox", async () => {
    const spies = spyConsole();
    const repo = journal();
    await repo.saveEntry(TODAY, { text: SECRET, wentWell: SECRET, tags: [SECRET] });
    await repo.checkIn(TODAY, { mood: 3, energy: "low", note: SECRET });
    await repo.removeEntry(TODAY);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(JSON.stringify(await listOutbox(db))).not.toContain(SECRET);
  });
});

describe("wiring", () => {
  it("createLocalRepositories serves the journal slot for real", async () => {
    const repos = createLocalRepositories(db, ctxOptions());
    const row = await repos.journal.saveReflection(TODAY, { mood: 5, energy: "high" });
    expect(row).toMatchObject({ day: TODAY, mood: 5, energy: "high" });
    const entry: JournalEntry | null = await repos.journal.entry(TODAY);
    expect(entry?.mood).toBe(5);
  });
});
