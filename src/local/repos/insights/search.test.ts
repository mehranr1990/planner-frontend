import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalDb, type LocalDb } from "../../db";
import { createLocalRepositories } from "../create";
import { createLocalJournalRecords, createLocalNotesRepository } from "../notes";
import { makeRepoContext } from "../shared/context";
import { createLocalPersonalSearch, type PersonalSearchInit } from "./index";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";

let counter = 0;
let tick = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let consoleSpies: ReturnType<typeof vi.spyOn>[];

const options = () => ({ today: () => TODAY, now: () => `2026-10-13T14:${String(10 + ++tick).padStart(2, "0")}:00+03:30`, clock: () => 1_000 + ++tick });
const ctx = () => makeRepoContext(options());
const search = () => createLocalPersonalSearch(db, ctx());
const q = (query: Partial<PersonalSearchInit["query"]> & { q: string }): PersonalSearchInit => ({ query });

async function seed() {
  const repos = createLocalRepositories(db, options());
  const notes = createLocalNotesRepository(db, ctx());
  const task = await repos.tasks.create({ title: "Buy Saffron" });
  await repos.tasks.create({ title: "Other", labels: ["saffron-run"] });
  await notes.notes.create({ body: { title: "Recipe", content: { format: "MARKDOWN", version: 1, content: "rice with SAFFRON and butter" } } });
  await repos.goals.create({ title: "Saffron farm", milestones: [{ title: "plant", dueDay: null }] });
  await repos.inbox.capture({ text: "ask about saffron price" });
  await repos.journal.saveEntry("2026-10-12", { text: "my secret saffron diary", wentWell: "mood words" });
  await repos.journal.saveReflection("2026-10-11", { mood: 4, energy: "medium", wentWell: "mood words" });
  return { repos, task };
}

beforeEach(async () => {
  counter += 1;
  tick = 0;
  db = await openLocalDb(`acct-search-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("local personal search (shape of GET /search/personal)", () => {
  it("journal FREEFORM records are found only with the journal opt-in; removed ones are not", async () => {
    const records = createLocalJournalRecords(db, ctx());
    const content = (text: string) => ({ format: "MARKDOWN" as const, version: 1 as const, content: text });
    const kept = await records.journal.create({ body: { title: "Cardamom trip", content: content("notes about CARDAMOM tea"), localDate: "2026-10-12" } });
    const gone = await records.journal.create({ body: { title: "Cardamom draft", content: content("x"), localDate: "2026-10-12" } });
    await records.journal.removeById({ path: { id: gone.id }, header: { "If-Match": `"${gone.revision}"` } });
    expect((await search().personal(q({ q: "cardamom" }))).items).toEqual([]);
    const page = await search().personal(q({ q: "cardamom", includeJournal: "true" }));
    expect(page.sources).toContain("JOURNAL");
    expect(page.items).toEqual([expect.objectContaining({ kind: "JOURNAL", id: kept.id, title: "Cardamom trip", localDate: "2026-10-12" })]);
  });

  it("default kinds are Notes, Tasks, Goals and Capture; journal and mood stay out", async () => {
    await seed();
    const page = await search().personal(q({ q: "saffron" }));
    expect(page.sources).toEqual(["NOTE", "TASK", "GOAL", "CAPTURE"]);
    expect(page.unavailable).toEqual([]);
    expect(page.items.map((i) => i.kind).sort()).toEqual(["CAPTURE", "GOAL", "NOTE", "TASK", "TASK"]);
    expect(page.nextCursor).toBeNull();
    expect(page.items.every((i) => !("localDate" in i))).toBe(true);
  });

  it("is literal and case-insensitive, with a bounded snippet around the match", async () => {
    await seed();
    const page = await search().personal(q({ q: "  SaFFrOn  ", types: "NOTE" }));
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ kind: "NOTE", title: "Recipe", snippet: "rice with SAFFRON and butter" });
    const none = await search().personal(q({ q: "sa.fron" })); // regex characters are literal
    expect(none.items).toEqual([]);
  });

  it("journal and mood need their explicit opt-in; a private type without its flag is a 400", async () => {
    await seed();
    await expect(search().personal(q({ q: "saffron", types: "JOURNAL" }))).rejects.toMatchObject({ status: 400 });
    await expect(search().personal(q({ q: "saffron", types: "MOOD", includeJournal: "true" }))).rejects.toMatchObject({ status: 400 });
    const journal = await search().personal(q({ q: "saffron", types: "JOURNAL", includeJournal: "true" }));
    expect(journal.items).toEqual([expect.objectContaining({ kind: "JOURNAL", id: "2026-10-12", localDate: "2026-10-12" })]);
    expect(journal.sources).toEqual(["JOURNAL"]);
    const mood = await search().personal(q({ q: "mood", types: "MOOD", includeMood: "true" }));
    expect(mood.items.map((i) => i.kind)).toEqual(["MOOD"]);
    // The flags alone (no types) add the kind to the defaults.
    const both = await search().personal(q({ q: "saffron", includeJournal: "true" }));
    expect(both.sources).toEqual(["NOTE", "TASK", "GOAL", "CAPTURE", "JOURNAL"]);
  });

  it("rejects bad input with plain 400s: empty/oversized query, bad limit, unknown type, foreign cursor", async () => {
    await seed();
    for (const bad of [q({ q: "" }), q({ q: "   " }), q({ q: "x".repeat(201) }), q({ q: "a", limit: "0" }), q({ q: "a", limit: "101" }), q({ q: "a", limit: "x" }), q({ q: "a", types: "FILE" }), q({ q: "a", cursor: "zzz.1" })]) {
      await expect(search().personal(bad)).rejects.toMatchObject({ status: 400 });
    }
  });

  it("pages with a stable cursor bound to the query (max 100 per page)", async () => {
    const repos = createLocalRepositories(db, options());
    for (let i = 0; i < 5; i++) await repos.tasks.create({ title: `page task ${i}` });
    const first = await search().personal(q({ q: "page task", limit: "2" }));
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const second = await search().personal(q({ q: "page task", limit: "2", cursor: first.nextCursor! }));
    const third = await search().personal(q({ q: "page task", limit: "2", cursor: second.nextCursor! }));
    expect(third.nextCursor).toBeNull();
    const ids = [...first.items, ...second.items, ...third.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(5);
    await expect(search().personal(q({ q: "different", limit: "2", cursor: first.nextCursor! }))).rejects.toMatchObject({ status: 400 });
  });

  it("archived notes, non-active goals and processed capture items are not searched", async () => {
    const { repos } = await seed();
    const goal = (await repos.goals.list())[0]!;
    await repos.goals.setLifecycle(goal.id, "archived");
    const inbox = (await repos.inbox.list())[0]!;
    await repos.inbox.archive([inbox.id]);
    const page = await search().personal(q({ q: "saffron", types: "GOAL,CAPTURE" }));
    expect(page.items).toEqual([]);
  });

  it("a kind whose source refuses is reported as unavailable, not as 'no matches'", async () => {
    const real = createLocalPersonalSearch(db, ctx());
    const spy = vi.spyOn(db, "table").mockImplementation(((name: string) => {
      if (name === "captureGoals") throw new (class extends Error { name = "InvalidTableError"; })("no table");
      return Object.getPrototypeOf(db).table.call(db, name);
    }) as never);
    const page = await real.personal(q({ q: "x", types: "TASK,GOAL" }));
    spy.mockRestore();
    expect(page.sources).toEqual(["TASK"]);
    expect(page.unavailable).toEqual(["GOAL"]);
  });

  it("an empty database answers an empty page", async () => {
    expect(await search().personal(q({ q: "anything" }))).toEqual({ items: [], nextCursor: null, sources: ["NOTE", "TASK", "GOAL", "CAPTURE"], unavailable: [] });
  });
});
