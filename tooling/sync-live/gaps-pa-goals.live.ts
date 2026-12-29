/* A goal's private record, its history and the links the server refuses, against the real server. */
// Keep first: it installs IndexedDB before any module loads Dexie.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { createAccount, createDevice, type Device } from "./device";

const today = getPlannerToday();
const upload = async (device: Device) => {
  let report = await device.run();
  for (let extra = 0; extra < 6 && report.state === "pending"; extra++) report = await device.run();
  return report;
};
const settle = async (from: Device, to: Device) => {
  expect((await upload(from)).state).toBe("synced");
  expect((await upload(to)).state).toBe("synced");
};
type Row = Record<string, unknown>;
const without = (row: Row, keys: string[]) => Object.fromEntries(Object.entries(row).filter(([k, v]) => !keys.includes(k) && v !== null && v !== undefined).sort(([a], [b]) => a.localeCompare(b)));
/** Everything of a goal but bookkeeping and what the server stamps itself (metric and link times and revisions). */
const goals = async (d: Device) =>
  ((await d.db.table("captureGoals").toArray()) as Row[])
    .map((row) => {
      const out = without(row, ["rev", "updatedAt"]);
      if (out.metrics) out.metrics = (out.metrics as Row[]).map((m) => without(m, ["createdAt", "updatedAt"]));
      if (out.taskLinks) out.taskLinks = Object.fromEntries(Object.entries(out.taskLinks as Record<string, Row>).map(([id, m]) => [id, without(m, ["createdAt", "updatedAt", "sourceRevision", "shared"])]));
      return out;
    })
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
/** History as the person reads it: kind, goal and text (an identical server copy is the device's own row). */
const history = async (d: Device) =>
  ((await d.db.table("captureGoalLog").toArray()) as Row[]).map((row) => without(row, ["rev", "updatedAt"])).sort((a, b) => String(a.id).localeCompare(String(b.id)));

describe("goal records", () => {
  it("carries order, days, next actions, history and private task links, both ways", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const first = await a.repos.goals.create({ title: "First", target: "v1", milestones: [{ title: "m1", dueDay: today }, { title: "m2", dueDay: null }] });
    const second = await a.repos.goals.create({ title: "Second" });
    await a.repos.goals.update(first.id, { target: "v2" });
    await a.repos.goals.setMilestoneDone(first.id, first.milestones![0]!.id, true);
    const repeating = await a.repos.tasks.create({ title: "Every day", date: today, goalId: first.id });
    await a.recurrences.create({ taskId: repeating.id, definition: { version: 1, timezone: "Asia/Tehran", startDate: today, localTime: "09:00", endDate: null, rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] } });
    // A screen's edit of the next step (no local writer of its own in the repository).
    await a.db.transaction("rw", [a.db.table("captureGoals")], async () => {
      const row = await a.db.table("captureGoals").get(first.id);
      row.milestones[1].nextAction = "call Sam";
      await a.db.table("captureGoals").put(row);
    });
    await a.repos.goals.setLifecycle(second.id, "completed");
    await a.turnOn();
    const up = await upload(a);
    expect({ state: up.state, status: (await a.engine.status()).refused }).toEqual({ state: "synced", status: [] });
    await b.turnOn();
    expect((await upload(b)).state).toBe("synced");
    await upload(b);
    expect(await goals(b)).toEqual(await goals(a));
    expect(await history(b)).toEqual(await history(a));
    expect((await b.db.table("tasks").get(repeating.id)).goalId).toBe(first.id);

    await b.repos.goals.update(first.id, { target: "v3" });
    await b.repos.goals.setMilestoneDone(first.id, first.milestones![1]!.id, true);
    await settle(b, a);
    expect(await goals(a)).toEqual(await goals(b));
    expect((await history(a)).map((h) => h.targetText).sort()).toEqual((await history(b)).map((h) => h.targetText).sort());
    expect((await history(a)).filter((h) => h.targetText === "v3")).toHaveLength(1);

    await a.repos.tasks.update(repeating.id, { goalId: null });
    await a.repos.goals.setMilestoneDone(first.id, first.milestones![0]!.id, false);
    await settle(a, b);
    expect((await b.db.table("tasks").get(repeating.id)).goalId ?? null).toBeNull();
    expect(await goals(b)).toEqual(await goals(a));
    expect(await a.engine.listRecovery()).toEqual([]);
    expect(await b.engine.listRecovery()).toEqual([]);
  });

  it("keeps the link of a Project task on a device that downloads the goal before the Project", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "P", key: "GOALP", template: "kanban", startDate: "", endDate: "" });
    const phase = (await a.db.table("projectPhases").where("projectId").equals(project.id).first())!.id as string;
    const work = await a.repos.projectTasks.create(project.id, { title: "Project work", phaseId: phase });
    const goal = await a.repos.goals.create({ title: "Ship" });
    // The Personal copy the goal link sits on.
    await a.repos.tasks.update(work.id, { goalId: goal.id });
    await a.turnOn();
    await upload(a);
    await b.turnOn();
    await upload(b);
    await upload(b);
    expect((await b.db.table("tasks").get(work.id))?.goalId).toBe(goal.id);
    await b.repos.goals.update(goal.id, { title: "Ship it" });
    await upload(b);
    await upload(a);
    expect((await a.db.table("captureGoals").get(goal.id)).title).toBe("Ship it");
    expect((await a.db.table("tasks").get(work.id)).goalId).toBe(goal.id);
    expect((await b.db.table("tasks").get(work.id)).goalId).toBe(goal.id);
    expect([...(await a.engine.listRecovery()), ...(await b.engine.listRecovery())]).toEqual([]);
  });
});
