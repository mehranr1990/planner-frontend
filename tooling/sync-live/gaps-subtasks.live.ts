/* Coverage gap: the subtasks of a Project task (server tasks with parentTaskId). */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, type Device } from "./device"; // first: it installs IndexedDB

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 4; round++) for (const device of devices) await device.run();
};
const subtasks = async (device: Device, task: string) =>
  (((await device.db.table("projectTaskDetails").get(task)) as { subtasks: { id: string; title: string; done: boolean }[] } | undefined)?.subtasks ?? []).map(({ id, title, done }) => ({ id, title, done }));
const tasks = async (device: Device) => ((await device.db.table("projectTasks").toArray()) as { title: string }[]).map((t) => t.title).sort();
const clean = async (device: Device) => {
  const status = await device.engine.status();
  expect([status.held, status.refused, status.conflicts, status.waiting]).toEqual([[], [], 0, []]);
};

describe("subtasks", () => {
  it("first upload, edits both ways, delete and a lost response", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "P", key: "SUB", template: "blank", startDate: "2026-12-01", endDate: "2027-03-01" });
    const pid = project.id;
    const phase = (await a.repos.milestones.listPhases(pid))[0]!;
    const task = await a.repos.projectTasks.create(pid, { title: "Parent", phaseId: phase.id });
    await a.repos.taskDetails.addSubtask(pid, task.id, "one");
    let detail = await a.repos.taskDetails.addSubtask(pid, task.id, "two");
    await a.repos.taskDetails.toggleSubtask(pid, task.id, detail.subtasks[1]!.id);
    await a.turnOn();
    await settle(a);
    await clean(a);

    const b = await createDevice(account);
    await b.turnOn();
    await settle(b);
    await clean(b);
    expect(await subtasks(b, task.id)).toEqual(await subtasks(a, task.id));
    expect((await subtasks(b, task.id)).map((s) => [s.title, s.done])).toEqual([["one", false], ["two", true]]);
    // Subtasks never show as tasks of their own.
    expect(await tasks(b)).toEqual(["Parent"]);

    detail = await b.repos.taskDetails.addSubtask(pid, task.id, "three");
    await b.repos.taskDetails.toggleSubtask(pid, task.id, detail.subtasks[0]!.id);
    await b.repos.taskDetails.toggleSubtask(pid, task.id, detail.subtasks[1]!.id);
    b.state.fault = "drop-push-response";
    await b.run();
    await settle(b, a);
    await clean(b);
    await clean(a);
    expect(await subtasks(a, task.id)).toEqual(await subtasks(b, task.id));
    expect((await subtasks(a, task.id)).map((s) => [s.title, s.done])).toEqual([["one", true], ["two", false], ["three", false]]);

    await a.repos.taskDetails.detachSubtask(pid, task.id, detail.subtasks[1]!.id);
    await settle(a, b);
    await clean(a);
    expect((await subtasks(b, task.id)).map((s) => s.title)).toEqual(["one", "three"]);
    expect(await subtasks(b, task.id)).toEqual(await subtasks(a, task.id));
    expect(await tasks(a)).toEqual(["Parent"]);
  });
});
