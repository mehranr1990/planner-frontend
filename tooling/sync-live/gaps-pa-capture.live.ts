/* Sorting a capture (CAPTURE_TRIAGE) and its private record, against the real server. */
// Keep first: it installs IndexedDB before any module loads Dexie.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { createAccount, createDevice, rest, type Device } from "./device";

const today = getPlannerToday();
const upload = async (device: Device) => {
  let report = await device.run();
  for (let extra = 0; extra < 5 && report.state === "pending"; extra++) report = await device.run();
  return report;
};
const settle = async (from: Device, to: Device) => {
  expect((await upload(from)).state).toBe("synced");
  expect((await upload(to)).state).toBe("synced");
};
/** Every field of every Inbox row but this database's bookkeeping and order. */
const inbox = async (d: Device) =>
  ((await d.db.table("captureInbox").toArray()) as Record<string, unknown>[])
    .map((row) => Object.fromEntries(Object.entries(row).filter(([key, v]) => !["rev", "updatedAt", "seq", "backFromSnooze"].includes(key) && v !== null && v !== undefined).sort(([a], [b]) => a.localeCompare(b))))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));

describe("capture", () => {
  it("sorts into every destination, keeps the capture time, both ways", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const capture = (text: string) => a.repos.inbox.capture({ text });
    const kinds = ["task", "note", "journal", "event", "reminder", "brain-dump", "keep", "later"];
    const items = Object.fromEntries(await Promise.all(kinds.map(async (kind) => [kind, await capture(`to ${kind}`)] as const)));
    const task = await a.repos.tasks.create({ title: "Linked" });
    const rev = async (table: string, id: string) => (await a.db.table(table).get(id)).rev as number;
    const triage = (id: string, body: unknown) => a.repos.inbox.convert!(id, body as never);
    await triage(items.task!.id, { action: "LINK_TASK", targetId: task.id, targetRevision: await rev("tasks", task.id) });
    await triage(items.note!.id, { action: "CREATE_NOTE", note: { title: "From inbox", content: { format: "MARKDOWN", version: 1, content: "x" }, folderId: null } });
    await triage(items.journal!.id, { action: "CREATE_JOURNAL", journal: { localDate: today } });
    await triage(items.event!.id, { action: "CREATE_EVENT", event: { title: "Ev", schedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${today}T10:00`, localEnd: `${today}T11:00` } } });
    await triage(items.reminder!.id, { action: "CREATE_REMINDER", reminder: { title: "Rem", rule: { version: 1, kind: "ABSOLUTE", at: "2030-01-01T09:00:00.000Z" } } });
    await triage(items["brain-dump"]!.id, { action: "CREATE_BRAIN_DUMP", day: today, targetRevision: 0 });
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    expect((await a.engine.status()).waiting).toEqual([]);
    const server = (await rest(account, "GET", "capture?limit=50&state=TRIAGED")) as unknown as { items: { id: string; state: string }[] };
    expect(server.items).toHaveLength(6);
    await b.turnOn();
    expect((await upload(b)).state).toBe("synced");
    await upload(b);
    expect(await inbox(b)).toEqual(await inbox(a));

    await b.repos.inbox.archive([items.keep!.id]);
    await b.repos.inbox.convert!(items.later!.id, { action: "LINK_TASK", targetId: task.id, targetRevision: (await b.db.table("tasks").get(task.id)).rev } as never);
    await settle(b, a);
    expect(await inbox(a)).toEqual(await inbox(b));
    expect(await a.engine.listRecovery()).toEqual([]);
    expect(await b.engine.listRecovery()).toEqual([]);
  });
});
