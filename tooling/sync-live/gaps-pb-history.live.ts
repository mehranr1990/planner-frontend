/* Coverage gaps (histories): habit entry and note revisions, those the server keeps and those it never saw. */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, type Device } from "./device"; // first: it installs IndexedDB
import { getPlannerToday } from "@/data/clock";
import { createLocalNotesRepository } from "@/local/repos/notes/notes-repo";
import { makeRepoContext } from "@/local/repos/shared/context";

type Row = Record<string, unknown>;
const today = getPlannerToday();
const md = (content: string) => ({ format: "MARKDOWN" as const, version: 1 as const, content });
const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 3; round++) for (const d of devices) await d.run();
};
const clean = async (d: Device) => {
  const status = await d.engine.status();
  expect([status.conflicts, status.refused, status.waiting]).toEqual([0, [], []]);
  expect((await d.run()).state).toBe("synced");
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const notes = (d: Device) => createLocalNotesRepository(d.db, makeRepoContext()) as any;
const habitHistory = async (d: Device) =>
  ((await d.db.table("habitEntryRevisions").toArray()) as Row[]).sort((a, b) => Number(a.rev) - Number(b.rev)).map((r) => [r.kind, r.state, Number(r.value)]);
const noteHistory = async (d: Device, id: string) => ((await notes(d).notes.getByIdHistory({ path: { id } })).items as Row[]).map((n) => [n.title, (n.content as Row).content, n.current]);

describe("histories", () => {
  it("shows the same habit and note history on both devices, offline versions included, after edits on both", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const water = await a.repos.habits.create({ title: "Water", target: { amount: 8, unit: "glasses" } });
    const note = await notes(a).notes.create({ body: { title: "N", content: md("one") } });
    const edit = async (d: Device, content: string) => {
      const row = (await d.db.table("notesNotes").get(note.id)) as { rev: number };
      await notes(d).notes.updateById({ path: { id: note.id }, header: { "If-Match": `"${row.rev}"` }, body: { content: md(content) } });
    };
    // Several versions before Sync was ever on: the server only receives the last.
    await a.repos.habits.logAmount(water.id, today, 1);
    await a.repos.habits.logAmount(water.id, today, 2);
    await a.repos.habits.logAmount(water.id, today, 3);
    await edit(a, "two");
    await edit(a, "three");

    await a.turnOn();
    await settle(a);
    await clean(a);
    const b = await createDevice(account);
    await b.turnOn();
    await settle(b);
    await clean(b);
    expect(await habitHistory(a)).toEqual([["QUANTITY", "RECORDED", 1], ["QUANTITY", "RECORDED", 2], ["QUANTITY", "RECORDED", 3]]);
    expect(await habitHistory(b)).toEqual(await habitHistory(a));
    expect(await noteHistory(a, note.id)).toEqual([["N", "one", false], ["N", "two", false], ["N", "three", true]]);
    expect(await noteHistory(b, note.id)).toEqual(await noteHistory(a, note.id));

    await b.repos.habits.logAmount(water.id, today, 5);
    await edit(b, "four");
    await settle(b, a);
    await clean(a);
    await clean(b);
    expect((await habitHistory(a)).map((r) => r[2])).toEqual([1, 2, 3, 5]);
    expect(await habitHistory(b)).toEqual(await habitHistory(a));
    expect((await noteHistory(a, note.id)).map((r) => r[1])).toEqual(["one", "two", "three", "four"]);
    expect(await noteHistory(b, note.id)).toEqual(await noteHistory(a, note.id));
  });
});
