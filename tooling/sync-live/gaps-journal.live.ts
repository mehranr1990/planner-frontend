/* Coverage gap: a freeform journal record keeps the time zone it was written in. */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, type Device } from "./device";
import { createLocalJournalRecords } from "@/local/repos/notes/journal-records";
import { makeRepoContext } from "@/local/repos/shared/context";

const records = (device: Device) => createLocalJournalRecords(device.db, makeRepoContext());
const rows = async (device: Device) => (await device.db.table("notesJournalRecords").toArray()) as Record<string, unknown>[];

describe("freeform journal zone", () => {
  it("first upload and a later edit keep the record's own zone on the other device", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const made = await records(a).journal.create({ body: { title: "Abroad", content: { format: "MARKDOWN", version: 1, content: "x" }, timezone: "Europe/London" } });
    await a.turnOn();
    expect((await a.run()).state).toBe("synced");

    const b = await createDevice(account);
    await b.turnOn();
    expect((await b.run()).state).toBe("synced");
    const compare = (row: Record<string, unknown>) => ({ id: row.id, day: row.day, title: row.title, content: row.content, timezone: row.timezone, deleted: row.deleted });
    expect((await rows(b)).map(compare)).toEqual((await rows(a)).map(compare));
    expect((await rows(b))[0]!.timezone).toBe("Europe/London");

    await records(b).journal.updateById({ path: { id: made.id }, header: { "If-Match": `"${(await rows(b))[0]!.rev}"` }, body: { title: "Edited", content: { format: "MARKDOWN", version: 1, content: "y" } } });
    expect((await b.run()).state).toBe("synced");
    expect((await a.run()).state).toBe("synced");
    expect((await rows(a)).map(compare)).toEqual((await rows(b)).map(compare));
  });
});
