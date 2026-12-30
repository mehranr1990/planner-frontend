/* Checklist, dates, parent and status of a repeating task's series master, against the real server. */
// Keep first: it installs IndexedDB before any module loads Dexie.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { createAccount, createDevice, type Account, type Device } from "./device";

const DEF = { version: 1 as const, timezone: "Asia/Tehran", startDate: "2030-01-05", localTime: "09:00", endDate: null, rule: { kind: "DAILY" as const, interval: 1 }, exclusionDates: [] };

const upload = async (device: Device) => {
  let report = await device.run();
  for (let extra = 0; extra < 4 && report.state === "pending"; extra++) report = await device.run();
  return report;
};
const synced = async (device: Device) => {
  const report = await upload(device);
  expect({ state: report.state, waiting: report.waiting ?? 0, recovery: await device.engine.listRecovery() }).toEqual({ state: "synced", waiting: 0, recovery: [] });
};
const pair = async () => {
  const account = await createAccount();
  return { account, a: await createDevice(account), b: await createDevice(account) };
};
/** No screen changes a task's parent: written as the app's row shape with its outbox row. */
const setParent = async (device: Device, id: string, parent: string) => {
  const value = (await device.db.table("tasks").get(id)) as Record<string, unknown> & { rev: number };
  await device.db.transaction("rw", [device.db.table("tasks"), device.db.table("outbox")], async () => {
    await device.db.table("tasks").put({ ...value, parentTaskId: parent, rev: value.rev + 1 });
    await device.db.table("outbox").add({ opId: crypto.randomUUID(), entityType: "task", entityId: id, op: "update", baseRev: value.rev, payload: {}, status: "pending", createdAt: Date.now(), attempts: 0 });
  });
};
type Row = Record<string, unknown> & { checklist?: { id: string; title: string; done: boolean }[] };
const row = async (device: Device, id: string) => (await device.db.table("tasks").get(id)) as Row;
const list = async (device: Device, id: string) => ((await row(device, id)).checklist ?? []).map((item) => `${item.title}:${item.done}`);
const facts = async (device: Device, id: string) => {
  const t = await row(device, id);
  return { title: t.title, status: t.status, date: t.date ?? null, time: t.time ?? null, deadline: t.deadline ?? null, parent: t.parentTaskId ?? null, list: await list(device, id) };
};
/** What the cloud holds (REST hides masters): a device that only now downloads the account. */
const cloud = async (account: Account, id: string) => {
  const c = await createDevice(account);
  await c.turnOn();
  await synced(c);
  return facts(c, id);
};
const item = (id: string, title: string, done = false) => ({ id, title, done });

describe("series master", () => {
  it("syncs checklist, dates, parent and status both ways, and a new occurrence copies the checklist", async () => {
    const { account, a, b } = await pair();
    const parent = await a.repos.tasks.create({ title: "Parent" });
    const master = await a.repos.tasks.create({ title: "Repeat" });
    await a.repos.tasks.update(master.id, { checklist: [item(crypto.randomUUID(), "one")] });
    await a.recurrences.create({ taskId: master.id, definition: DEF });
    await a.turnOn();
    await synced(a);
    await b.turnOn();
    await synced(b);
    expect(await list(b, master.id)).toEqual(["one:false"]);

    // Device A: add, tick, rename.
    const first = (await row(a, master.id)).checklist![0]!;
    await a.repos.tasks.update(master.id, { checklist: [{ ...first, done: true }, item(crypto.randomUUID(), "two")] });
    await synced(a);
    await synced(b);
    expect(await facts(b, master.id)).toEqual(await facts(a, master.id));
    expect((await cloud(account, master.id)).list).toEqual(["one:true", "two:false"]);

    // Device B: remove and add; lost response on the way.
    const second = (await row(b, master.id)).checklist![1]!;
    await b.repos.tasks.update(master.id, { checklist: [{ ...second, title: "two renamed" }, item(crypto.randomUUID(), "three")] });
    b.state.fault = "drop-push-response";
    await b.run();
    await synced(b);
    await synced(a);
    expect((await cloud(account, master.id)).list).toEqual(["two renamed:false", "three:false"]);
    expect(await facts(a, master.id)).toEqual(await facts(b, master.id));

    // Dates and parent.
    await a.repos.tasks.update(master.id, { date: "2030-02-01", time: "10:30", deadline: "2030-02-03" });
    await setParent(a, master.id, parent.id);
    await synced(a);
    await synced(b);
    expect(await facts(b, master.id)).toEqual(await facts(a, master.id));
    expect(await cloud(account, master.id)).toMatchObject({ date: "2030-02-01", time: "10:30", deadline: "2030-02-03", parent: parent.id });

    // Status, both ways.
    await b.repos.tasks.setDone(master.id, true);
    await synced(b);
    await synced(a);
    expect((await row(a, master.id)).status).toBe("done");
    expect((await cloud(account, master.id)).status).toBe("done");
    await a.repos.tasks.setDone(master.id, false);
    await synced(a);
    await synced(b);
    expect((await row(b, master.id)).status).toBe("open");
    expect((await cloud(account, master.id)).status).toBe("open");

    // A concurrent change of different things on the two sides is merged.
    await a.repos.tasks.update(master.id, { date: "2030-03-01" });
    await b.repos.tasks.update(master.id, { checklist: [...(await row(b, master.id)).checklist!, item(crypto.randomUUID(), "four")] });
    await synced(a);
    await synced(b);
    await synced(a);
    expect(await facts(a, master.id)).toEqual(await facts(b, master.id));
    expect((await row(a, master.id)).date).toBe("2030-03-01");

    // An occurrence made after an unsent checklist change copies that change on the server.
    await a.repos.tasks.update(master.id, { checklist: [...(await row(a, master.id)).checklist!, item(crypto.randomUUID(), "five")] });
    const series = (await a.db.table("taskRecurrences").toArray())[0].id as string;
    const before = new Set(((await a.db.table("taskRecurrenceOccurrences").toArray()) as { id: string }[]).map((o) => o.id));
    await a.recurrences.updateDefinition(series, { ...DEF, startDate: getPlannerToday() });
    await synced(a);
    const made = ((await a.db.table("taskRecurrenceOccurrences").toArray()) as { id: string; taskId: string | null }[]).filter((o) => !before.has(o.id) && o.taskId);
    expect(made.length).toBeGreaterThan(0);
    await synced(b);
    for (const occurrence of made.slice(0, 2)) {
      expect((await list(b, occurrence.taskId!)).sort()).toEqual(["five:false", "four:false", "three:false", "two renamed:false"]);
    }
  });

  it("an edit made before this device learnt the task repeats still arrives", async () => {
    const { account, a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "Plain" });
    await a.turnOn();
    await synced(a);
    await b.turnOn();
    await synced(b);
    await a.recurrences.create({ taskId: task.id, definition: DEF });
    await synced(a);
    await b.repos.tasks.update(task.id, { title: "From B", date: "2030-04-01", checklist: [item(crypto.randomUUID(), "late")] });
    await b.repos.tasks.setDone(task.id, true);
    await synced(b);
    await synced(a);
    expect(await cloud(account, task.id)).toMatchObject({ status: "done", date: "2030-04-01", list: ["late:false"] });
    expect(await facts(a, task.id)).toEqual(await facts(b, task.id));
  });
});
