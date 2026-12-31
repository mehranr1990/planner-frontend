/* Review: ways two devices can differ, or lose data, while both say "synced". */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, snapshot, type Device } from "./device";
import { getPlannerToday } from "@/data/clock";
import { createBackup, executeRestore, inspectBackup, planRestore } from "@/local/backup";
import { profileOf } from "@/local/backup/test-fixtures";
import { taskAdapter } from "@/local/sync/adapters/tasks";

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

const rowOn = async (device: Device, id: string) => (await device.db.table("tasks").get(id)) as { title: string; status: string } | undefined;

describe("a change that repeats an earlier command", () => {
  it("ticking again after both devices unticked is kept", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "tick me" });
    await start(a, b);
    await b.repos.tasks.setDone(task.id, true);
    expect((await b.run()).state).toBe("synced");
    await a.run();
    await a.repos.tasks.setDone(task.id, false);
    await a.run();
    await b.repos.tasks.setDone(task.id, false); // the same untick, made before B heard of A's
    await b.run();
    await b.repos.tasks.setDone(task.id, true);
    expect((await b.run()).state).toBe("synced");
    await a.run();
    expect([(await rowOn(a, task.id))!.status, (await rowOn(b, task.id))!.status]).toEqual(["done", "done"]);
  });
});

describe("delete, undo and concurrent edit", () => {
  it("undo of a delete that was already pushed brings the task back on both", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "undo me" });
    await start(a, b);
    const removed = await a.repos.tasks.remove([task.id]);
    await a.run();
    await b.run();
    expect(await rowOn(b, task.id)).toBeUndefined();
    await a.repos.tasks.restore(removed.restore);
    expect((await a.run()).state).toBe("synced");
    await b.run();
    expect((await rowOn(b, task.id))?.title).toBe("undo me");
  });

  it("an edit of a task deleted elsewhere is kept in recovery", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "edited while deleted" });
    await start(a, b);
    await a.repos.tasks.remove([task.id]);
    await a.run();
    await b.repos.tasks.update(task.id, { description: "written on B" });
    await b.run();
    expect(JSON.stringify(await b.engine.listRecovery())).toContain("written on B");
  });

  it("a delete of a task edited elsewhere keeps the other version visible", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "deleted while edited" });
    await start(a, b);
    await a.repos.tasks.update(task.id, { description: "written on A" });
    await a.run();
    await b.repos.tasks.remove([task.id]);
    await b.run();
    expect(JSON.stringify(await b.engine.listRecovery())).toContain("written on A");
  });
});

describe("a crash while a page is applied", () => {
  it("leaves cursor and rows together, and the next cycle finishes", async () => {
    const { a, b } = await pair();
    await a.repos.tasks.create({ title: "before" });
    await start(a, b);
    await a.repos.tasks.create({ title: "one" });
    await a.repos.tasks.create({ title: "two" });
    await a.run();
    let calls = 0;
    const crash = () => {
      if (++calls === 2) throw new Error("crash");
    };
    b.db.table("tasks").hook("creating", crash);
    const cursor = (await b.db.table("syncState").get("scope:")).cursor;
    await expect(b.run()).rejects.toThrow();
    b.db.table("tasks").hook("creating").unsubscribe(crash);
    expect(await b.db.table("tasks").count()).toBe(1);
    expect((await b.db.table("syncState").get("scope:")).cursor).toBe(cursor);
    b.restart();
    expect((await b.run()).state).toBe("synced");
    expect((await snapshot(b)).tasks).toEqual((await snapshot(a)).tasks);
  });
});

describe("restore of an older backup, then Sync again", () => {
  it("asks before replacing newer cloud values and duplicates nothing", async () => {
    const { a, b } = await pair();
    const kept = await a.repos.tasks.create({ title: "old title" });
    const gone = await a.repos.tasks.create({ title: "deleted after the backup" });
    await start(a, b);
    const { blob } = await createBackup(a.db, { id: profileOf(a.db), mode: "no-account" });
    await a.repos.tasks.update(kept.id, { title: "newer title" });
    await a.repos.tasks.remove([gone.id]);
    await a.repos.tasks.create({ title: "made after the backup" });
    await a.run();
    await b.run();
    const plan = await planRestore(a.db, await inspectBackup(blob), "replace");
    await executeRestore(a.db, plan, { confirmDestructive: "REPLACE" });
    a.restart();
    expect((await a.run()).state).toBe("off");
    await a.turnOn();
    await a.run();
    await b.run();
    // Nothing decided yet: the cloud and the other device keep the newer state.
    expect((await rowOn(b, kept.id))!.title).toBe("newer title");
    expect(await rowOn(b, gone.id)).toBeUndefined();
    expect((await a.run()).state).not.toBe("synced");
    const open = await a.engine.listRecovery();
    expect(JSON.stringify(open)).toContain("old title");
    expect(JSON.stringify(open)).toContain("deleted after the backup");
    for (const entry of open) if (entry.kind === "conflict") await a.engine.resolve(entry.id, "theirs");
    expect((await a.run()).state).toBe("synced");
    await b.run();
    expect((await snapshot(a)).tasks).toEqual((await snapshot(b)).tasks);
    expect((await snapshot(a)).tasks.map((t) => t.title).sort()).toEqual(["made after the backup", "newer title"]);
  });
});

describe("copies set aside", () => {
  it("a second copy of the same item does not replace one the person has not looked at", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "twice deleted" });
    await start(a, b);
    let removed = await a.repos.tasks.remove([task.id]);
    await a.run();
    await b.repos.tasks.update(task.id, { description: "first words on B" });
    await b.run();
    await a.repos.tasks.restore(removed.restore);
    await a.run();
    await b.run();
    removed = await a.repos.tasks.remove([task.id]);
    await a.run();
    await b.repos.tasks.update(task.id, { description: "second words on B" });
    await b.run();
    const copies = JSON.stringify(await b.engine.listRecovery());
    expect(copies).toContain("first words on B");
    expect(copies).toContain("second words on B");
  });
});

describe("a decision made here while the cloud's copy moved on", () => {
  it("skipping an occurrence the other device completed is never silently replaced", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "daily thing" });
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    await start(a, b);
    await a.run();
    await b.run();
    const series = (await a.recurrences.list()).items[0]!;
    const first = (await a.recurrences.listOccurrences(series.id)).items.filter((o) => o.state === "PENDING")[0]!;
    await a.recurrences.act(first.id, "complete");
    await a.run();
    await b.recurrences.act(first.id, "skip");
    const report = await b.run();
    // The server refuses to skip what is already done: the skip stays here and is named, never silently replaced.
    expect((await b.db.table("taskRecurrenceOccurrences").get(first.id))!.state).toBe("SKIPPED");
    expect(report.state).not.toBe("synced");
    expect((await b.engine.listRecovery()).map((e) => `${e.kind} ${e.type}`)).toContain("refused TASK_OCCURRENCE");
  });
});

describe("a decision while the other device edited the same occurrence", () => {
  it("stays a skip on the device that made it, or the person is asked", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "moved and skipped" });
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    await start(a, b);
    await a.run();
    await b.run();
    const series = (await a.recurrences.list()).items[0]!;
    const first = (await a.recurrences.listOccurrences(series.id)).items.filter((o) => o.state === "PENDING")[0]!;
    const own = (await a.db.table("taskRecurrenceOccurrences").get(first.id))!.taskId as string;
    await a.repos.tasks.update(own, { title: "renamed on A", date: "2030-01-05" });
    await a.run();
    await b.recurrences.act(first.id, "skip");
    const report = await b.run();
    const open = await b.engine.listRecovery();
    await a.run();
    const mine = (await b.db.table("taskRecurrenceOccurrences").get(first.id))!.state;
    const theirs = (await a.db.table("taskRecurrenceOccurrences").get(first.id))!.state;
    if (report.state === "synced") expect(mine).toBe(theirs);
    if (!open.length) expect([mine, theirs]).toEqual(["SKIPPED", "SKIPPED"]);
  });
});

describe("an open conflict while the cloud moves on", () => {
  it("shows the newest cloud version before the person decides", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "start" });
    await start(a, b);
    await a.repos.tasks.update(task.id, { title: "first from A" });
    await a.run();
    await b.repos.tasks.update(task.id, { title: "from B" });
    await b.run();
    await a.repos.tasks.update(task.id, { title: "second from A" });
    await a.run();
    await b.run();
    const entry = (await b.engine.listRecovery()).find((e) => e.kind === "conflict")!;
    expect((entry.remote as { title: string }).title).toBe("second from A");
  });
});

describe("\"mine\" when only the contested field differs", () => {
  it("still learns that the task repeats", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "start" });
    await start(a, b);
    await a.repos.tasks.update(task.id, { title: "title from A" });
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    await a.run();
    await b.repos.tasks.update(task.id, { title: "title from B" });
    await b.run();
    await b.engine.resolve((await b.engine.listRecovery()).find((e) => e.kind === "conflict")!.id, "mine");
    expect((await b.run()).state).toBe("synced");
    await a.run();
    expect((await snapshot(b)).tasks).toEqual((await snapshot(a)).tasks);
  });
});

describe("data still owed to a row when the write could not happen", () => {
  it("is written by a later cycle, and is not called synced before that", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "owed" });
    await start(a, b);
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    await a.run();
    await b.repos.tasks.update(task.id, { priority: "urgent" });
    const real = taskAdapter.write;
    let refused = 0;
    taskAdapter.write = async (ctx, input) => (input.localId === task.id && !refused++ ? false : real.call(taskAdapter, ctx, input));
    try {
      const report = await b.run();
      expect(refused).toBeGreaterThan(0);
      if (report.state === "synced") expect((await rowOn(b, task.id))!).toHaveProperty("recurrenceSeriesId");
      await b.run();
    } finally {
      taskAdapter.write = real;
    }
    await a.run();
    expect((await snapshot(b)).tasks).toEqual((await snapshot(a)).tasks);
  });
});

describe("a repeat the person keeps on this device", () => {
  it("does not leave its occurrences pending for ever, names them, and shares them together again", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "kept repeat" });
    await start(a, b);
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    const id = (await a.recurrences.list()).items[0]!.id;
    const key = `RECURRENCE|${id}`;
    // The state `resolve(..., "theirs")` leaves a refused new repeat in.
    await a.db.table("syncRecords").put({ key, localKey: key, type: "RECURRENCE", id, localId: id, scope: "", rev: 0, base: null, baseData: null, deleted: false, gen: 0, planned: 0, keptLocal: true });
    let report = await a.run();
    for (let i = 0; i < 3 && report.state !== "synced"; i++) report = await a.run();
    expect(report.state).toBe("synced");
    expect((await a.engine.status()).keptLocal.filter((k) => k.startsWith("TASK_OCCURRENCE|")).length).toBeGreaterThan(0);
    await a.engine.shareAgain(key);
    for (let i = 0; i < 4; i++) await a.run(), await b.run();
    expect((await a.engine.status()).keptLocal).toEqual([]);
    expect((await snapshot(b)).tasks).toEqual((await snapshot(a)).tasks);
    expect((await snapshot(b)).series).toEqual((await snapshot(a)).series);
  });
});

describe("a repeat made while its task has an open question", () => {
  it("waits for the answer instead of being refused and staying on one device", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "asked about" });
    await start(a, b);
    await b.repos.tasks.update(task.id, { description: "theirs" });
    expect((await b.run()).state).toBe("synced");
    await a.repos.tasks.update(task.id, { description: "mine" });
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    await a.run();
    const entries = await a.engine.listRecovery();
    expect(entries.map((e) => `${e.kind} ${e.type}`)).toEqual(["conflict TASK"]);
    await a.engine.resolve(entries[0]!.id, "mine");
    expect((await a.run()).state).toBe("synced");
    expect((await b.run()).state).toBe("synced");
    expect((await a.run()).state).toBe("synced");
    expect((await snapshot(b)).series).toHaveLength(1);
    expect(await snapshot(b)).toEqual(await snapshot(a));
  });
});

describe("an occurrence deleted before its repeat was ever sent", () => {
  it("stays deleted everywhere, without asking about the copy this device's own request made", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "daily, one day dropped" });
    await start(a, b);
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    const dropped = (await a.db.table("tasks").toArray()).find((t) => t.recurrenceOccurrenceId && t.date! > getPlannerToday())!;
    await a.repos.tasks.remove([dropped.id as string]);
    expect((await a.run()).state).toBe("synced");
    expect((await b.run()).state).toBe("synced");
    expect((await a.run()).state).toBe("synced");
    expect(await a.engine.listRecovery()).toEqual([]);
    expect((await snapshot(b)).tasks.map((t) => t.id)).not.toContain(dropped.id);
    expect(await snapshot(b)).toEqual(await snapshot(a));
  });
});

describe("a repeat whose task was completed elsewhere before it was sent", () => {
  it("is taken by the cloud, so every device holds the done task and its series", async () => {
    const { a, b } = await pair();
    const task = await a.repos.tasks.create({ title: "done elsewhere first" });
    await start(a, b);
    await a.recurrences.create({ taskId: task.id, definition: daily() });
    await b.repos.tasks.setDone(task.id, true);
    expect((await b.run()).state).toBe("synced");
    expect((await a.run()).state).toBe("synced");
    expect((await b.run()).state).toBe("synced");
    expect(await a.engine.listRecovery()).toEqual([]);
    const seen = await snapshot(b);
    expect(seen.series).toHaveLength(1);
    expect(seen.tasks.find((t) => t.id === task.id)).toMatchObject({ status: "done" });
    expect(seen).toEqual(await snapshot(a));
  });
});
