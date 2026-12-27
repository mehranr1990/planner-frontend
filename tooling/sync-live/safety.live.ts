/* Regressions found in review: each one lost or diverged data before its fix. */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, snapshot, type Device } from "./device";

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 2; round++) for (const device of devices) await device.run();
};
const taskTitles = async (device: Device) => (await snapshot(device)).tasks.map((t) => t.title);

async function pair(title: string) {
  const account = await createAccount();
  const a = await createDevice(account);
  const b = await createDevice(account);
  const task = await a.repos.tasks.create({ title });
  await a.turnOn();
  await a.run();
  await b.turnOn();
  await b.run();
  return { account, a, b, task };
}

describe("safety", () => {
  it("a replayed result never replaces a newer state pulled before it", async () => {
    const { a, b, task } = await pair("v1");
    await a.repos.tasks.update(task.id, { title: "v2 from A" });
    a.state.fault = "drop-push-response";
    await a.run();
    await b.run();
    await b.repos.tasks.update(task.id, { title: "v3 from B" });
    await b.run();
    await a.run();
    await settle(a, b);
    expect(await taskTitles(a)).toEqual(["v3 from B"]);
    expect(await taskTitles(b)).toEqual(["v3 from B"]);
  });

  it("an edit and a delete made while Sync was off are sent after turning it on again", async () => {
    const { a, b, task } = await pair("to delete");
    const other = await a.repos.tasks.create({ title: "to edit" });
    await a.run();
    await a.engine.disable();
    const before = a.requests.length;
    await a.repos.tasks.remove([task.id]);
    await a.repos.tasks.update(other.id, { title: "edited while off" });
    expect((await a.run()).state).toBe("off");
    expect(a.requests.length).toBe(before);
    await a.turnOn();
    await settle(a, b);
    expect(await taskTitles(b)).toEqual(["edited while off"]);
    expect(await taskTitles(a)).toEqual(["edited while off"]);
  });

  it("the account is checked again before pushing", async () => {
    const { a } = await pair("mine");
    const intruder = await createAccount();
    await a.repos.tasks.create({ title: "must stay with its owner" });
    const owner = a.state.account;
    const transportCalls = a.requests.length;
    // Another tab signs in as someone else right after the cycle started.
    const original = a.requests.push.bind(a.requests);
    a.requests.push = (...urls: string[]) => {
      a.state.account = intruder;
      return original(...urls);
    };
    const report = await a.run();
    a.requests.push = original;
    expect(report).toMatchObject({ state: "paused", reason: "account" });
    expect(a.requests.slice(transportCalls).some((url) => url.includes("/sync/push"))).toBe(false);
    a.state.account = owner;
    expect((await a.run()).state).toBe("synced");
  });

  it("works with ids that are not UUIDs (old local data)", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    await a.db.table("captureGoals").put({ id: "goal-legacy-1", title: "Legacy", progress: 0, status: "on-track", nextStep: null, nextStepDay: null, lifecycle: "active", order: 1, rev: 1, updatedAt: 1 });
    await a.turnOn();
    expect((await a.run()).state).toBe("synced");
    const b = await createDevice(account);
    await b.turnOn();
    await b.run();
    expect((await snapshot(b)).goals.map((g) => g.title)).toEqual(["Legacy"]);
    await b.repos.goals.update((await snapshot(b)).goals[0]!.id as string, { title: "Legacy renamed" });
    await settle(b, a);
    expect((await a.db.table("captureGoals").get("goal-legacy-1"))!.title).toBe("Legacy renamed");
  });
});
