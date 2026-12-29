/* CLIENT_RECORD kinds of a task (order, area, project, stamps, notes, activity, links) against the real server. */
// Keep first: it installs IndexedDB before any module loads Dexie.
import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, rest, type Device } from "./device";

const upload = async (device: Device) => {
  let report = await device.run();
  for (let extra = 0; extra < 4 && report.state === "pending"; extra++) report = await device.run();
  return report;
};
const pair = async () => {
  const account = await createAccount();
  return { account, a: await createDevice(account), b: await createDevice(account) };
};
/** Every field of every task except local bookkeeping. Link order is not carried. */
const tasks = async (device: Device) =>
  ((await device.db.table("tasks").toArray()) as Record<string, unknown>[])
    .map((row) => {
      const out = Object.fromEntries(Object.entries(row).filter(([key, v]) => !["rev", "updatedAt"].includes(key) && v !== null && v !== undefined).sort(([a], [b]) => a.localeCompare(b)));
      if (Array.isArray(out.links)) out.links = [...(out.links as { id: string }[])].sort((a, b) => a.id.localeCompare(b.id));
      return out;
    })
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
const edit = async (device: Device, id: string, change: (row: Record<string, unknown>) => void) => {
  const row = (await device.db.table("tasks").get(id)) as Record<string, unknown> & { rev: number };
  change(row);
  row.rev += 1;
  await device.db.transaction("rw", [device.db.table("tasks"), device.db.table("outbox")], async () => {
    await device.db.table("tasks").put(row);
    await device.db.table("outbox").add({ opId: randomUUID(), entityType: "task", entityId: id, op: "update", baseRev: row.rev - 1, payload: {}, status: "pending", createdAt: Date.now(), attempts: 0 });
  });
};

describe("task records", () => {
  it("carries every field both ways, with edits, deletions and two-sided changes", async () => {
    const { a, b } = await pair();
    const one = await a.repos.tasks.create({ title: "One", area: { id: "health", name: "Health" }, project: "Side" });
    const two = await a.repos.tasks.create({ title: "Two" });
    await a.repos.tasks.addNote(one.id, "first note");
    await a.repos.tasks.setDone(two.id, true);
    // Links have no local writer: written as the app's row shape.
    await edit(a, one.id, (row) => {
      row.links = [
        { id: "l1", kind: "url", label: "Docs", url: "https://example.test/a" },
        { id: "l2", kind: "blockedBy", taskId: two.id, title: "Two", done: true },
        { id: "l3", kind: "file", name: "a.pdf", sizeBytes: 12 },
      ];
    });
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    expect((await b.turnOn()).action).toBe("download");
    await b.run();
    expect(await tasks(b)).toEqual(await tasks(a));
    expect((await upload(b)).state).toBe("synced");
    expect(b.pushes).toHaveLength(0);

    // An edit on each side.
    await b.repos.tasks.addNote(one.id, "note from b");
    await edit(b, one.id, (row) => {
      row.project = "Renamed";
      row.links = (row.links as { id: string }[]).filter((l) => l.id !== "l3");
    });
    expect((await upload(b)).state).toBe("synced");
    await a.run();
    expect(await tasks(a)).toEqual(await tasks(b));
    await edit(a, one.id, (row) => {
      row.order = 42;
      delete row.area;
    });
    await a.repos.tasks.setDone(two.id, false);
    expect((await upload(a)).state).toBe("synced");
    await b.run();
    expect(await tasks(b)).toEqual(await tasks(a));

    // Different fields of one task changed on both sides before either saw the other: merged.
    await edit(a, one.id, (row) => void (row.order = 7));
    await edit(b, one.id, (row) => void (row.project = "Both"));
    expect((await upload(a)).state).toBe("synced");
    expect((await upload(b)).state).toBe("synced");
    await a.run();
    expect(await tasks(a)).toEqual(await tasks(b));
    expect((await a.db.table("tasks").get(one.id)) as object).toMatchObject({ order: 7, project: "Both" });
    expect(await a.engine.listRecovery()).toEqual([]);
    expect(await b.engine.listRecovery()).toEqual([]);
  });

  it("keeps the records of a task deleted and brought back, and takes edits of a series master", async () => {
    const { a, b } = await pair();
    const one = await a.repos.tasks.create({ title: "Kept", project: "P" });
    await a.repos.tasks.addNote(one.id, "stays");
    const master = await a.repos.tasks.create({ title: "Repeat", date: "2030-01-05" });
    await a.recurrences.create({ taskId: master.id, definition: { version: 1, timezone: "Asia/Tehran", startDate: "2030-01-05", localTime: "09:00", endDate: null, rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] } });
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    await b.turnOn();
    await b.run();
    expect(await tasks(b)).toEqual(await tasks(a));

    const removed = await a.repos.tasks.remove([one.id]);
    expect((await upload(a)).state).toBe("synced");
    await b.run();
    expect(await b.db.table("tasks").get(one.id)).toBeUndefined();
    await a.repos.tasks.restore(removed.restore);
    expect((await upload(a)).state).toBe("synced");
    await b.run();
    expect((await upload(b)).state).toBe("synced");
    await a.run();
    expect(await tasks(b)).toEqual(await tasks(a));
    expect(((await a.db.table("tasks").get(one.id)) as { notes: unknown[] }).notes).toHaveLength(1);

    await a.repos.tasks.update(master.id, { title: "Repeat renamed", priority: "high" });
    expect((await upload(a)).state).toBe("synced");
    await b.run();
    expect((await b.db.table("tasks").get(master.id)) as object).toMatchObject({ title: "Repeat renamed", priority: "high" });
    await b.repos.tasks.update(master.id, { energy: "low", labels: ["series"] });
    expect((await upload(b)).state).toBe("synced");
    await a.run();
    expect((await a.db.table("tasks").get(master.id)) as object).toMatchObject({ energy: "low", labels: ["series"] });
    expect(await a.engine.listRecovery()).toEqual([]);
    expect(await b.engine.listRecovery()).toEqual([]);
  });

  it("drops its own completion time once the task was reopened and completed again online", async () => {
    const { account, a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "Again" });
    await a.repos.tasks.setDone(task.id, true);
    await a.turnOn();
    expect((await upload(a)).state).toBe("synced");
    const local = (await a.db.table("tasks").get(task.id)).completedAt as string;
    const online = async (action: "reopen" | "complete") => {
      const current = (await rest(account, "GET", `tasks/${task.id}`)) as unknown as { revision: number; completedAt: string | null };
      await rest(account, "POST", `tasks/${task.id}/${action}`, {}, { "If-Match": `"${current.revision}"` });
    };
    await online("reopen");
    await online("complete");
    const stamp = ((await rest(account, "GET", `tasks/${task.id}`)) as unknown as { completedAt: string }).completedAt;
    expect(stamp).not.toBe(local);
    await upload(a);
    await a.repos.tasks.update(task.id, { title: "Again, renamed" });
    expect((await upload(a)).state).toBe("synced");
    await upload(a);
    await b.turnOn();
    await upload(b);
    for (const device of [a, b]) expect((await device.db.table("tasks").get(task.id)).completedAt).toBe(stamp);
    expect(await a.engine.listRecovery()).toEqual([]);
  });
});
