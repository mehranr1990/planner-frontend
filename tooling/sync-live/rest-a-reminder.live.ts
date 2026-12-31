/*
 * A reminder that already exists in the cloud is moved to a Project task or to a deleted task: the server stops
 * scheduling it in the same command that keeps it privately, so it never fires for the old task and never twice.
 */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { SYNC_PROTOCOL } from "@/local/sync/transport";
import { admin, createAccount, createDevice, rest, sleep, type Account, type Device } from "./device";

type Row = Record<string, unknown>;
const today = getPlannerToday();
const tomorrow = addDaysToDay(today, 1);

const synced = async (device: Device) => {
  let report = await device.run();
  for (let i = 0; i < 3 && report.state === "pending"; i++) report = await device.run();
  expect(report.state, JSON.stringify({ status: await device.engine.status(), recovery: await device.engine.listRecovery() })).toBe("synced");
};
const settleBoth = async (a: Device, b: Device) => {
  await synced(a);
  await synced(b);
  await synced(a);
};
const local = async (device: Device, id: string) => (await device.db.table("habitReminders").get(id)) as Row | undefined;
/** The server's reminder by title (a device may give it another id than its local one). */
const cloud = async (account: Account, title: string) =>
  ((await rest(account, "GET", "reminders?limit=100")) as unknown as { items: Row[] }).items.filter((r) => r.title === title);
const clock = (at: Date) => at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** A device with a Project task, a personal task and a reminder counted from the personal task, all in the cloud. */
async function setup(at: { date: string; time: string }) {
  const account = await createAccount();
  await rest(account, "GET", "me/settings");
  await rest(account, "PATCH", "me/settings", { timezone: "Asia/Tehran" }, { "If-Match": '"1"' });
  const a = await createDevice(account);
  const project = await a.repos.projectCreate.create({ name: "P", key: `R${Math.floor(Math.random() * 1e6)}`.slice(0, 6), template: "kanban", startDate: "", endDate: "" });
  const phase = (await a.repos.milestones.listPhases(project.id))[0]!;
  const projectTask = await a.repos.projectTasks.create(project.id, { title: "in project", phaseId: phase.id });
  const task = await a.repos.tasks.create({ title: "Personal", date: at.date } as never);
  const reminder = await a.repos.reminders.create({ title: "Call", body: "b", taskId: task.id, channels: ["inApp"], urgent: false, schedule: { kind: "task", field: "scheduled", offsetMinutes: 0, time: at.time } });
  await a.turnOn();
  await synced(a);
  const b = await createDevice(account);
  await b.turnOn();
  await synced(b);
  expect((await local(b, reminder.id))?.taskId).toBe(task.id);
  return { account, a, b, task, projectTask, reminder };
}

/** The local editor offers only personal tasks; the row is written as the other local paths leave it, then saved. */
async function moveTo(device: Device, id: string, taskId: string) {
  await device.db.table("habitReminders").update(id, { taskId });
  const mine = (await local(device, id))!;
  await device.db.table("outbox").add({ entityType: "reminder", entityId: id, op: "update", baseRev: mine.rev, payload: { id }, createdAt: new Date().toISOString() } as never);
}

describe("a reminder moved elsewhere to a task whose instant has passed", () => {
  it("is armed anew on the other device, for a personal task and for a Project task", async () => {
    const { a, b, projectTask, reminder } = await setup({ date: tomorrow, time: "09:00" });
    const past = await a.repos.tasks.create({ title: "Past", date: addDaysToDay(today, -1) } as never);
    await synced(a);
    await synced(b);
    for (const target of [past.id, projectTask.id]) {
      const armed = (await local(b, reminder.id))!.armedAt as number;
      await moveTo(a, reminder.id, target);
      await settleBoth(a, b);
      const moved = (await local(b, reminder.id))!;
      expect(moved.taskId).toBe(target);
      expect(moved.armedAt as number).toBeGreaterThan(armed);
    }
  });
});

describe("a cloud reminder moved to a task the cloud cannot name", () => {
  it("Project task: cancelled and kept privately in one command; a lost response; edits on both sides; never fires; and back", async () => {
    // Due about a minute from now, so a schedule left behind would really fire during this test.
    const due = new Date(Date.now() + 100_000);
    const { account, a, b, task, projectTask, reminder } = await setup({ date: today, time: clock(due) });
    // Control: an untouched reminder due at the same instant proves the worker does send here.
    const control = await a.repos.reminders.create({ title: "Control", body: null, taskId: null, channels: ["inApp"], urgent: false, schedule: { kind: "at", at: due.toISOString() } });
    await synced(a);
    await synced(b);
    const [before] = await cloud(account, "Call");
    expect(before).toMatchObject({ state: "ACTIVE" });

    await moveTo(a, reminder.id, projectTask.id);
    a.state.fault = "drop-push-response";
    await a.run().catch(() => undefined);
    await synced(a);
    await synced(b);
    const [after] = await cloud(account, "Call");
    expect(after).toMatchObject({ id: before!.id, state: "CANCELED", reason: "MOVED" });
    expect(await cloud(account, "Call")).toHaveLength(1);
    expect((await local(a, reminder.id))!.taskId).toBe(projectTask.id);
    expect((await local(b, reminder.id))!).toMatchObject({ taskId: projectTask.id, state: "active", title: "Call" });
    expect(await a.db.table("habitReminders").count()).toBe(2);
    expect(await b.db.table("habitReminders").count()).toBe(2);
    expect((await a.engine.status()).conflicts).toBe(0);
    expect((await b.engine.status()).conflicts).toBe(0);

    // An online edit must not schedule the old task again.
    await expect(rest(account, "POST", `reminders/${after!.id}/resume`, {}, { "If-Match": `"${after!.revision}"`, "Idempotency-Key": crypto.randomUUID() })).rejects.toThrow(/409|400/);

    // Past the due time, and again after the old task's date changes.
    await sleep(Math.max(0, due.getTime() + 5_000 - Date.now()));
    await admin("/work");
    const fired = async (title: string) => {
      const [row] = await cloud(account, title);
      return ((await rest(account, "GET", `notifications?history=true&reminderId=${row!.id}`)) as unknown as { items: Row[] }).items.length;
    };
    expect(await fired("Control")).toBeGreaterThan(0);
    expect(await fired("Call")).toBe(0);
    await a.repos.tasks.update(task.id, { date: tomorrow } as never);
    await synced(a);
    await admin("/work");
    expect(await fired("Call")).toBe(0);
    expect((await cloud(account, "Call"))[0]).toMatchObject({ state: "CANCELED", reason: "MOVED" });

    // Edits of the moved reminder travel both ways.
    const edit = async (device: Device, patch: Row) => {
      const row = (await local(device, reminder.id))!;
      await device.db.table("habitReminders").update(reminder.id, { ...patch, rev: (row.rev as number) + 1 });
      await device.db.table("outbox").add({ entityType: "reminder", entityId: reminder.id, op: "update", baseRev: row.rev, payload: { id: reminder.id }, createdAt: new Date().toISOString() } as never);
    };
    await edit(b, { title: "Call B" });
    await edit(a, { body: "from a" });
    await settleBoth(a, b);
    await settleBoth(b, a);
    for (const device of [a, b]) expect((await local(device, reminder.id))!).toMatchObject({ title: "Call B", body: "from a", taskId: projectTask.id });

    // A third device starting now gets it once, on the Project task.
    const c = await createDevice(account);
    await c.turnOn();
    await synced(c);
    expect((await local(c, reminder.id))!).toMatchObject({ title: "Call B", taskId: projectTask.id });
    expect(c.pushes).toEqual([]);
    expect(await c.db.table("habitReminders").count()).toBe(2);

    // Back to the personal task: scheduled again, the private record gone, on every device.
    await moveTo(b, reminder.id, task.id);
    await settleBoth(b, a);
    await synced(c);
    const [back] = await cloud(account, "Call B");
    expect(back).toMatchObject({ id: before!.id, state: "ACTIVE", taskId: expect.any(String), reason: null });
    for (const device of [a, b, c]) expect((await local(device, reminder.id))!).toMatchObject({ title: "Call B", taskId: task.id, state: "active" });

    // Moved again (a new private record), then deleted on the other device.
    await moveTo(a, reminder.id, projectTask.id);
    await settleBoth(a, b);
    expect((await local(b, reminder.id))!.taskId).toBe(projectTask.id);
    const row = (await local(b, reminder.id))!;
    await b.repos.reminders.remove({ ...row, revision: row.rev } as never);
    await settleBoth(b, a);
    await synced(c);
    for (const device of [a, b, c]) expect(await local(device, reminder.id)).toBeUndefined();
    expect(await local(a, control.id)).toBeDefined();
    // Nothing was set aside along the way: no noise for the person.
    for (const device of [a, b, c]) expect(await device.engine.listRecovery()).toEqual([]);
  });

  it("a deleted task; and a change made meanwhile on the other device is a question, never lost", async () => {
    const { account, a, b, task, reminder } = await setup({ date: tomorrow, time: "09:00" });
    const gone = await a.repos.tasks.create({ title: "Gone", date: tomorrow } as never);
    await a.repos.tasks.remove([gone.id]);
    await synced(a);
    await synced(b);
    await moveTo(a, reminder.id, gone.id);
    // Made on B before it hears of the move.
    const row = (await local(b, reminder.id))!;
    await b.repos.reminders.update({ ...row, revision: row.rev } as never, { title: "Call from B" } as never);
    await synced(a);
    expect((await cloud(account, "Call"))[0]).toMatchObject({ state: "CANCELED", reason: "MOVED" });
    await b.run();
    expect((await b.engine.status()).conflicts).toBe(1);
    expect((await local(b, reminder.id))!.title).toBe("Call from B");
    const [question] = await b.engine.listRecovery();
    expect(question).toMatchObject({ kind: "conflict" });
    await b.engine.resolve(question!.id, "mine");
    await settleBoth(b, a);
    // B's version wins by the person's choice: it counts from the personal task again, once.
    expect((await cloud(account, "Call from B"))[0]).toMatchObject({ state: "ACTIVE" });
    for (const device of [a, b]) expect((await local(device, reminder.id))!).toMatchObject({ title: "Call from B", taskId: task.id });

    // And "keep the cloud's" after another move.
    await moveTo(a, reminder.id, gone.id);
    const again = (await local(b, reminder.id))!;
    await b.repos.reminders.update({ ...again, revision: again.rev } as never, { title: "Third" } as never);
    await synced(a);
    await b.run();
    const [second] = (await b.engine.listRecovery()).filter((entry) => entry.kind === "conflict");
    await b.engine.resolve(second!.id, "theirs");
    await settleBoth(b, a);
    for (const device of [a, b]) expect((await local(device, reminder.id))!).toMatchObject({ title: "Call from B", taskId: gone.id });
    expect((await cloud(account, "Call from B"))[0]).toMatchObject({ state: "CANCELED", reason: "MOVED" });
  });
});

describe("a private reminder copy left in the cloud beside the live reminder", () => {
  it("does not overwrite it on a fresh device, and is removed", async () => {
    const { account, a, task, projectTask, reminder } = await setup({ date: tomorrow, time: "09:00" });
    const records = async () => (JSON.parse(await admin(`/records?email=${encodeURIComponent(account.email)}`)) as Row[]).filter((r) => r.kind === "REMINDER_LOCAL");
    // A genuine copy, as a device sends it.
    await moveTo(a, reminder.id, projectTask.id);
    await synced(a);
    const sent = a.pushes
      .flatMap((body) => (JSON.parse(body) as { operations: { operation: string; resourceId: string; body: Row }[] }).operations.map((op) => ({ envelope: JSON.parse(body) as Row, op })))
      .find(({ op }) => op.operation === "REMINDER_MOVE")!;
    expect(await records()).toHaveLength(1);
    await moveTo(a, reminder.id, task.id);
    await synced(a);
    expect(await records()).toEqual([]);
    const [live] = await cloud(account, "Call");

    // The same copy again with old content, as an earlier version could leave it.
    const stale = {
      clientMutationId: crypto.randomUUID(),
      operation: "CLIENT_RECORD_PUT",
      resourceId: crypto.randomUUID(),
      baseRevision: 0,
      body: { kind: "REMINDER_LOCAL", key: sent.op.resourceId, value: { ...(sent.op.body.value as Row), title: "Stale" } },
    };
    const answer = (await rest(account, "POST", "sync/push", { ...sent.envelope, operations: [stale] }, { "X-Planexa-Sync-Protocol": String(SYNC_PROTOCOL) })) as unknown as { results: Row[] };
    expect(answer.results[0], JSON.stringify(answer)).toMatchObject({ status: "APPLIED" });
    expect((await records()).map((r) => (r.value as Row).title)).toEqual(["Stale"]);

    const c = await createDevice(account);
    await c.turnOn();
    await synced(c);
    expect((await c.db.table("habitReminders").toArray()).map((r: Row) => [r.title, r.taskId])).toEqual([["Call", task.id]]);
    await synced(c);
    expect(await records()).toEqual([]);
    await synced(a);
    expect((await local(a, reminder.id))!).toMatchObject({ title: "Call", taskId: task.id });
    expect((await cloud(account, "Call"))[0]).toEqual(live);
    expect(await cloud(account, "Stale")).toEqual([]);
    for (const device of [a, c]) expect(await device.engine.listRecovery()).toEqual([]);
  });
});
