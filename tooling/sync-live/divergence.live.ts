/* Review: ways two devices can differ, or lose data, while both say "synced". */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, snapshot, type Device } from "./device";
import { getPlannerToday } from "@/data/clock";

const daily = () => ({ version: 1 as const, startDate: getPlannerToday(), endDate: null, localTime: "09:00", timezone: "Asia/Tehran", rule: { kind: "DAILY" as const, interval: 1 }, exclusionDates: [] });

async function pair() {
  const account = await createAccount();
  const a = await createDevice(account);
  const b = await createDevice(account);
  return { account, a, b };
}
const start = async (...devices: Device[]) => {
  for (const device of devices) {
    await device.turnOn();
    await device.run();
  }
};

describe("data the server adds to a record while this device has an edit of it", () => {
  it("a task turned into a repeat elsewhere while edited here shows the repeat here too", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "repeats later" });
    await start(a, b);
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    expect((await a.run()).state).toBe("synced");
    await b.repos.tasks.update(task.id, { priority: "urgent" });
    expect((await b.run()).state).toBe("synced");
    expect((await a.run()).state).toBe("synced");
    expect((await snapshot(b)).tasks).toEqual((await snapshot(a)).tasks);
  });

  it("both devices made the same edit, one also made it a repeat", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "same edit" });
    await start(a, b);
    await a.repos.tasks.update(task.id, { title: "same new title" });
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    expect((await a.run()).state).toBe("synced");
    await b.repos.tasks.update(task.id, { title: "same new title" });
    expect((await b.run()).state).toBe("synced");
    expect((await snapshot(b)).tasks).toEqual((await snapshot(a)).tasks);
  });
});

describe("keeping this device's version of a conflict", () => {
  async function conflicted() {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "start" });
    await start(a, b);
    await a.repos.tasks.update(task.id, { title: "title from A", description: "text only A wrote" });
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    expect((await a.run()).state).toBe("synced");
    await b.repos.tasks.update(task.id, { title: "title from B" });
    await b.run();
    const entry = (await b.engine.listRecovery()).find((e) => e.kind === "conflict")!;
    await b.engine.resolve(entry.id, "mine");
    expect((await b.run()).state).toBe("synced");
    expect((await a.run()).state).toBe("synced");
    return { a, b, task };
  }

  it("does not undo what only the other device changed", async () => {
    const { a, task } = await conflicted();
    const row = await a.db.table("tasks").get(task.id);
    expect({ title: row.title, description: row.description }).toEqual({ title: "title from B", description: "text only A wrote" });
  });

  it("still learns that the task repeats", async () => {
    const { a, b } = await conflicted();
    expect((await snapshot(b)).tasks).toEqual((await snapshot(a)).tasks);
  });
});
