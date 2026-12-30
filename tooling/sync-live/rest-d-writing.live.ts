/* Journal and mood versions made online are listed on the device like device-made ones. */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, rest, type Account, type Device } from "./device"; // first: it installs IndexedDB
import { createLocalJournalRecords } from "@/local/repos/notes/journal-records";
import { makeRepoContext } from "@/local/repos/shared/context";
import { readCloudOnly } from "@/local/sync/cloud-only";

const serverId = async (device: Device, id: string) => {
  const mapped = (await device.db.table("syncIds").get(`JOURNAL|${id}`)) as { server: string } | undefined;
  return mapped ? mapped.server.slice("JOURNAL|".length) : id;
};
const records = (device: Device) => createLocalJournalRecords(device.db, makeRepoContext());
const DAY = "2026-12-20";
const md = (content: string) => ({ format: "MARKDOWN", version: 1, content });
const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 3; round++) for (const device of devices) expect((await device.run()).state).toBe("synced");
};
const dayHistory = async (device: Device) => (await records(device).journal.getByIdHistory({ path: { id: DAY } })).items.map((i) => `${i.deleted ? "-" : ""}${i.content.content}`);
const moodHistory = async (device: Device) => (await records(device).moods.getByIdHistory({ path: { id: DAY } })).items.map((i) => `${i.state === "VOID" ? "-" : ""}${i.mood}/${i.energy}`);
const recordHistory = async (device: Device, id: string) => (await records(device).journal.getByIdHistory({ path: { id } })).items.map((i) => `${i.deleted ? "-" : ""}${i.title}:${i.content.content}`);
const revisions = async (device: Device) => JSON.stringify([await device.db.table("notesJournalRevisions").toArray(), await device.db.table("notesJournal").toArray(), await device.db.table("notesJournalRecords").toArray()]);

/** The online app: the same REST calls it makes. */
function web(account: Account) {
  const create = (path: string, body: unknown) => rest(account, "POST", path, body, { "Idempotency-Key": randomUUID() }) as unknown as Promise<{ id: string; revision: number }>;
  const patch = (path: string, revision: number, body: unknown) => rest(account, "PATCH", path, body, { "If-Match": `"${revision}"` }) as unknown as Promise<{ id: string; revision: number }>;
  const list = async (path: string) => ((await rest(account, "GET", path)) as unknown as { items: { id: string; revision: number; localDate: string; kind?: string }[] }).items;
  return {
    create,
    patch,
    async entry() {
      return (await list("journal/entries?from=2026-12-20&to=2026-12-21")).find((e) => e.kind === "CHECK_IN")!;
    },
    async mood() {
      return (await list("moods?from=2026-12-20&to=2026-12-21"))[0]!;
    },
  };
}

async function pair() {
  const account = await createAccount();
  const a = await createDevice(account);
  await a.turnOn();
  await settle(a);
  const b = await createDevice(account);
  await b.turnOn();
  await settle(b);
  return { account, a, b };
}

describe("online journal and mood versions", () => {
  it("lists every online version between two syncs, in order, and repeats nothing", async () => {
    const { account, a, b } = await pair();
    await a.repos.journal.saveEntry(DAY, { text: "device one" } as never);
    await a.repos.journal.checkIn(DAY, { mood: 3, energy: "medium" });
    await a.repos.journal.saveEntry(DAY, { text: "device two" } as never);
    await settle(a, b);
    await settle(a, b);
    const made = await dayHistory(a);
    const moodsMade = await moodHistory(a);

    // Device edits alone add no rows anywhere, however often it syncs.
    const stable = await revisions(a);
    await settle(a);
    expect(await revisions(a)).toBe(stable);
    expect(moodsMade).toEqual(["3/3"]);
    expect(made.filter((c) => c.includes("device one")).length).toBeGreaterThan(0);

    const online = web(account);
    let entry = await online.entry();
    entry = { ...entry, ...(await online.patch(`journal/entries/${entry.id}`, entry.revision, { content: md("web one") })) };
    let mood = await online.mood();
    mood = { ...mood, ...(await online.patch(`moods/${mood.id}`, mood.revision, { mood: 5 })) };
    entry = { ...entry, ...(await online.patch(`journal/entries/${entry.id}`, entry.revision, { content: md("web two") })) };
    await online.patch(`moods/${mood.id}`, mood.revision, { mood: 1 });
    // Back to an earlier text: a version of its own.
    await online.patch(`journal/entries/${entry.id}`, entry.revision, { content: md("web one") });
    await settle(a, b);
    await settle(a, b);

    const seenA = await dayHistory(a);
    // Each row is the whole day: every text change and every mood change made online, nothing else.
    expect(seenA.slice(0, made.length)).toEqual(made);
    expect(seenA.slice(made.length)).toEqual(["web one", "web one", "web two", "web two", "web one"]);
    expect(seenA.join("|")).toMatch(/device two.*web one.*web two.*web one/);
    expect(seenA.at(-1)).toBe("web one");
    expect(await moodHistory(a)).toEqual(["3/3", "5/3", "1/3"]);

    const c = await createDevice(account);
    await c.turnOn();
    await settle(c);
    expect(await dayHistory(c)).toEqual(seenA);
    expect(await moodHistory(c)).toEqual(["3/3", "5/3", "1/3"]);
    expect(await dayHistory(b)).toEqual(seenA);

    for (const device of [a, b, c]) {
      const before = await revisions(device);
      await settle(device);
      await settle(device);
      expect(await revisions(device)).toBe(before);
    }
  });

  it("keeps device and online edits of one day, through a lost response", async () => {
    const { account, a, b } = await pair();
    await a.repos.journal.saveEntry(DAY, { text: "start" } as never);
    await settle(a, b);
    const online = web(account);
    const entry = await online.entry();
    await online.patch(`journal/entries/${entry.id}`, entry.revision, { content: md("online") });
    await settle(b);
    b.state.fault = "drop-push-response";
    await b.repos.journal.saveEntry(DAY, { text: "from b" } as never);
    await b.run();
    expect(b.state.fault).toBe("none");
    await settle(a, b);
    await settle(a, b);
    for (const device of [a, b]) expect(await dayHistory(device)).toEqual(["start", "online", "from b"]);
  });

  it("keeps an unsent device save and an online edit of the same day", async () => {
    const { account, a, b } = await pair();
    await a.repos.journal.saveEntry(DAY, { text: "start" } as never);
    await settle(a, b);
    await a.repos.journal.saveEntry(DAY, { text: "unsent on a" } as never);
    const online = web(account);
    const entry = await online.entry();
    await online.patch(`journal/entries/${entry.id}`, entry.revision, { content: md("online meanwhile") });
    // Both changed the same words: the person decides, and nothing reads "synced" until then.
    expect((await a.run()).state).not.toBe("synced");
    const conflict = (await a.engine.listRecovery()).find((e) => e.kind === "conflict")!;
    expect(JSON.stringify(conflict)).toContain("online meanwhile");
    await a.engine.resolve(conflict.id, "mine");
    for (let round = 0; round < 3; round++) for (const device of [a, b]) await device.run();
    for (const device of [a, b]) {
      expect((await device.run()).state).toBe("synced");
      for (const words of ["start", "unsent on a", "online meanwhile"]) expect((await dayHistory(device)).join("|")).toContain(words);
      expect((await dayHistory(device)).at(-1)).toBe("unsent on a");
    }
  });

  it("lists words that go back and forth between a device and the online app, both ways round", async () => {
    const { account, a, b } = await pair();
    const online = web(account);
    const write = async (text: string) => {
      const entry = await online.entry();
      await online.patch(`journal/entries/${entry.id}`, entry.revision, { content: md(text) });
    };
    const feel = async (value: number) => {
      const mood = await online.mood();
      await online.patch(`moods/${mood.id}`, mood.revision, { mood: value });
    };
    // Device first, then online away and back.
    await a.repos.journal.saveEntry(DAY, { text: "A" } as never);
    await a.repos.journal.checkIn(DAY, { mood: 3, energy: "medium" });
    await settle(a, b);
    await write("B");
    await feel(5);
    await write("A");
    await feel(3);
    await settle(a, b);
    await settle(a, b);
    const words = (list: string[]) => list.filter((v, i) => v !== list[i - 1]);
    for (const device of [a, b]) {
      expect(words(await dayHistory(device))).toEqual(["A", "B", "A"]);
      expect(await moodHistory(device)).toEqual(["3/3", "5/3", "3/3"]);
    }
    // Online first, then the device returns to the same words.
    await write("C");
    await write("D");
    await settle(a, b);
    await a.repos.journal.saveEntry(DAY, { text: "C" } as never);
    await settle(a, b);
    await settle(a, b);
    for (const device of [a, b]) expect(words(await dayHistory(device))).toEqual(["A", "B", "A", "C", "D", "C"]);

    // A freeform record written on the device, changed online and back.
    const made = await records(a).journal.create({ body: { title: "R", content: md("one") as never, timezone: "Europe/London" } });
    await settle(a, b);
    const served = async () => (await rest(account, "GET", `journal/entries/${await serverId(a, made.id)}`)) as unknown as { id: string; revision: number };
    for (const text of ["two", "one"]) {
      const now = await served();
      await online.patch(`journal/entries/${now.id}`, now.revision, { content: md(text) });
    }
    await settle(a, b);
    await settle(a, b);
    expect(await recordHistory(a, made.id)).toEqual(["R:one", "R:two", "R:one"]);

    // The note written on a mood online is named, not dropped.
    const mood = await online.mood();
    await online.patch(`moods/${mood.id}`, mood.revision, { note: "mood words" });
    await settle(a, b);
    expect((await readCloudOnly(b.db)).filter((i) => i.kind === "MOOD").map((i) => i.text)).toEqual(["mood words"]);
  });

  it("lists online versions of a freeform record and of a day removed and written again", async () => {
    const { account, a, b } = await pair();
    const online = web(account);
    let note = await online.create("journal/entries", { title: "Trip", content: md("first"), localDate: DAY, timezone: "Europe/London" });
    note = await online.patch(`journal/entries/${note.id}`, note.revision, { content: md("second") });
    await online.patch(`journal/entries/${note.id}`, note.revision, { title: "Trip 2" });
    await settle(a, b);
    await settle(a, b);
    const local = async (device: Device) => (await device.db.table("notesJournalRecords").toArray())[0]!.id as string;
    for (const device of [a, b]) expect(await recordHistory(device, await local(device))).toEqual(["Trip:first", "Trip:second", "Trip 2:second"]);

    // Removed online before this device ever saw it.
    const gone = await online.create("journal/entries", { title: "Gone", content: md("kept"), localDate: DAY, timezone: "Europe/London" });
    await online.patch(`journal/entries/${gone.id}`, gone.revision, { deleted: true });
    await online.create("journal/daily-checkins", { localDate: DAY, timezone: "Europe/London", title: null, content: md("old day"), mood: { mood: 4, energy: 3 } });
    let entry = await online.entry();
    await online.patch(`journal/entries/${entry.id}`, entry.revision, { deleted: true });
    await online.create("journal/daily-checkins", { localDate: DAY, timezone: "Europe/London", title: null, content: md("new day"), mood: { mood: 2, energy: 3 } });
    entry = await online.entry();
    await settle(a, b);
    await settle(a, b);
    for (const device of [a, b]) {
      const history = await dayHistory(device);
      expect(history.join("|")).toMatch(/old day.*new day/);
      expect(history.at(-1)).toBe("new day");
      const removed = (await records(device).journal.getAll({ query: {} })).items.map((i) => i.content.content);
      expect(removed).toContain("new day");
      const all = (await device.db.table("notesJournalRecords").toArray()) as { id: string; title: string; deleted: boolean }[];
      const lost = all.find((r) => r.title === "Gone")!;
      expect(lost.deleted).toBe(true);
      expect(await recordHistory(device, lost.id)).toEqual(["Gone:kept", "-Gone:kept"]);
    }
  });
});
