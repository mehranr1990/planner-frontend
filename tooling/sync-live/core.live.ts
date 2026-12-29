import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { createAccount, createDevice, snapshot, admin, type Device } from "./device";

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 2; round++) for (const device of devices) await device.run();
};

describe("GOAL against the real server", () => {
  it("makes no /sync request while off, uploads on enable, downloads on a second device, merges edits", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const goal = await a.repos.goals.create({ title: "Run 5k", area: "Health", notes: "start slowly", milestones: [{ title: "2k", dueDay: null }] });
    expect((await a.engine.runOnce()).state).toBe("off");
    expect(a.requests).toEqual([]);
    const preview = await a.turnOn();
    expect(preview.action).toBe("upload");
    const first = await a.run();
    expect(first.state).toBe("synced");
    // Rows written while Sync was off are kept untouched (and never replayed); nothing after consent is left queued.
    expect((await a.db.outbox.toArray()).map((r) => r.entityType)).toEqual(["goal", "lifeArea"]);

    expect((await b.turnOn()).action).toBe("download");
    await b.run();
    expect((await snapshot(b)).goals).toEqual((await snapshot(a)).goals);
    expect((await snapshot(b)).areas).toEqual((await snapshot(a)).areas);
    expect((await b.db.outbox.count())).toBe(0); // applying a pull writes no outbox rows

    // Independent fields, both offline: both survive.
    await a.repos.goals.update(goal.id, { title: "Run 10k" });
    await b.repos.goals.update(goal.id, { notes: "with a friend" });
    await b.repos.goals.addMilestone(goal.id, { title: "5k", dueDay: null });
    await settle(a, b);
    const left = (await snapshot(a)).goals;
    expect(left).toEqual((await snapshot(b)).goals);
    expect(left[0]).toMatchObject({ title: "Run 10k", notes: "with a friend" });
    expect(left[0]!.milestones).toHaveLength(2);
  });

  it("keeps both values when the same important field changed on two devices until the person decides", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const goal = await a.repos.goals.create({ title: "Original" });
    await a.turnOn();
    await a.run();
    await b.turnOn();
    await b.run();
    await a.repos.goals.update(goal.id, { title: "From A" });
    await b.repos.goals.update(goal.id, { title: "From B" });
    await a.run();
    const report = await b.run();
    expect(report.state).toBe("pending");
    expect((await b.repos.goals.get(goal.id))!.title).toBe("From B"); // never overwritten
    const [entry] = await b.engine.listRecovery();
    expect(entry).toMatchObject({ kind: "conflict", local: { title: "From B" }, remote: { title: "From A" } });
    await b.engine.resolve(entry!.id, "mine");
    await settle(b, a);
    expect((await a.repos.goals.get(goal.id))!.title).toBe("From B");
    expect(await a.engine.listRecovery()).toEqual([]);
  });
});

describe("TASK with recurrence against the real server", () => {
  it("uploads a series with its occurrences, downloads it, and converges completion and skip", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const today = getPlannerToday();
    const plain = await a.repos.tasks.create({ title: "Plain", date: today, time: "10:30", priority: "high" });
    const master = await a.repos.tasks.create({ title: "Stretch", date: today });
    const series = await a.recurrences.create({
      taskId: master.id,
      definition: { version: 1, startDate: today, endDate: null, localTime: "09:00", timezone: "Asia/Tehran", rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] },
    });
    await a.repos.tasks.setDone(plain.id, true);
    await a.turnOn();
    const report = await a.run();
    expect(report.state).toBe("synced");
    await b.turnOn();
    await b.run();
    const [left, right] = [await snapshot(a), await snapshot(b)];
    expect(right.tasks).toEqual(left.tasks);
    expect(right.series).toEqual(left.series);
    expect(right.occurrences).toEqual(left.occurrences);
    expect(left.occurrences.length).toBe(8);
    // A second materialisation on the other device creates nothing new.
    await b.recurrences.materialiseAll();
    expect((await snapshot(b)).tasks).toEqual(left.tasks);

    const occurrences = (await b.recurrences.listOccurrences(series.id)).items;
    await b.recurrences.act(occurrences[0]!.id, "complete");
    await b.recurrences.act(occurrences[1]!.id, "skip");
    await a.repos.tasks.update(plain.id, { title: "Plain renamed" });
    await settle(b, a, b);
    const [x, y] = [await snapshot(a), await snapshot(b)];
    expect(x.tasks).toEqual(y.tasks);
    expect(x.occurrences).toEqual(y.occurrences);
    expect(x.tasks.some((t) => t.title === "Plain renamed")).toBe(true);
    expect(x.occurrences.filter((o) => o.state === "DONE")).toHaveLength(1);
    expect(x.occurrences.filter((o) => o.state === "SKIPPED")).toHaveLength(1);
    expect((await a.engine.status()).refused).toEqual([]);
    expect((await b.engine.status()).refused).toEqual([]);
  });
});

describe("faults", () => {
  it("resends the identical bytes after a lost response and after a kill before send, exactly once", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    await a.turnOn();
    await a.run();

    const one = await a.repos.tasks.create({ title: "Lost response" });
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    expect(await a.db.table("syncOps").count()).toBe(1); // applied on the server, unknown here
    a.restart();
    expect((await a.run()).state).toBe("synced");
    // The resend is byte for byte; what depends on the task (its private record) follows in a later push.
    const lost = a.pushes.findIndex((body) => body.includes("TASK_CREATE"));
    expect(a.pushes[lost + 1]).toBe(a.pushes[lost]);
    expect(a.pushes.filter((body) => body.includes("TASK_CREATE"))).toHaveLength(2);

    await a.repos.tasks.update(one.id, { title: "Killed before send" });
    a.state.fault = "fail-before-push";
    await a.run();
    await a.repos.tasks.update(one.id, { title: "Edited after the kill" });
    a.restart();
    expect((await a.run()).state).toBe("synced");

    await b.turnOn();
    await b.run();
    expect((await snapshot(b)).tasks.map((t) => t.title)).toEqual(["Edited after the kill"]);
  });

  it("lets another tab take over an abandoned lease only after it expires", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    await a.repos.tasks.create({ title: "Held by a dead tab" });
    await a.turnOn();
    await a.db.table("syncState").put({ key: "lease", owner: "dead-tab", until: Date.now() + 60_000 });
    expect((await a.run()).state).toBe("busy");
    a.state.clockSkew = 61_000;
    expect((await a.run()).state).toBe("synced");
  });

  it("survives a feed reset with an unsent edit, and never resurrects a record deleted elsewhere", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const kept = await a.repos.tasks.create({ title: "Kept" });
    const doomed = await a.repos.tasks.create({ title: "Doomed" });
    await a.turnOn();
    await a.run();
    await b.turnOn();
    await b.run();

    a.state.fault = "offline";
    await a.repos.tasks.update(kept.id, { title: "Edited offline" });
    await a.repos.tasks.update(doomed.id, { title: "Edited while deleted elsewhere" });
    expect((await a.run()).state).toBe("offline");
    await b.repos.tasks.remove([doomed.id]);
    await b.run();
    await admin(`/new-epoch?email=${encodeURIComponent(account.email)}`);
    a.state.fault = "none";
    await a.run();
    await settle(a, b);
    for (const device of [a, b]) expect((await snapshot(device)).tasks.map((t) => t.title)).toEqual(["Edited offline"]);
    const recovery = await a.engine.listRecovery();
    expect(recovery).toEqual([expect.objectContaining({ kind: "deleted-elsewhere", local: expect.objectContaining({ title: "Edited while deleted elsewhere" }) })]);
  });

  it("never sends one account's data to another", async () => {
    const owner = await createAccount();
    const other = await createAccount();
    const a = await createDevice(owner);
    await a.repos.tasks.create({ title: "Owner only" });
    await a.turnOn();
    await a.run();
    await a.repos.tasks.create({ title: "Queued while signed out" });
    a.state.account = other;
    const before = a.requests.length;
    expect(await a.run()).toMatchObject({ state: "paused", reason: "account" });
    expect(a.requests.length).toBe(before);
    await expect(a.engine.preview(other.id)).rejects.toThrow("SYNC_ACCOUNT_MISMATCH");
    await a.engine.disable();
    await expect(a.engine.enable({ accountId: other.id, confirm: "upload" })).rejects.toThrow("SYNC_ACCOUNT_MISMATCH");
    expect(a.requests.length).toBe(before);
    a.state.account = owner;
    await a.turnOn();
    expect((await a.run()).state).toBe("synced");
  });

  it("previews two sides with data and never merges silently", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    await a.repos.tasks.create({ title: "In the cloud" });
    await a.turnOn();
    await a.run();
    await b.repos.tasks.create({ title: "Only on B" });
    await expect(b.engine.enable({ accountId: account.id, confirm: "upload" })).rejects.toThrow("SYNC_PREVIEW_CHANGED:merge");
    const preview = await b.turnOn();
    expect(preview).toMatchObject({ action: "merge", localOnly: { TASK: 1 }, cloudOnly: { TASK: 1 } });
    await settle(b, a);
    expect((await snapshot(a)).tasks.map((t) => t.title).sort()).toEqual(["In the cloud", "Only on B"]);
    expect((await snapshot(b)).tasks).toEqual((await snapshot(a)).tasks);
  });
});
