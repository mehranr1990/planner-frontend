/* Coverage gap: the columns and allowed moves of a Project board (PROJECT_WORKFLOW). */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, type Device } from "./device"; // first: it installs IndexedDB

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 4; round++) for (const device of devices) await device.run();
};
type Status = { id: string; name: string; key?: string; category: string };
const board = async (device: Device, pid: string) => {
  const row = (await device.db.table("projectWorkflows").get(pid)) as { workflow: { statuses: Status[]; transitions: Record<string, string[]> } };
  return {
    statuses: row.workflow.statuses.map(({ id, name, key, category }) => ({ id, name, key, category })),
    transitions: Object.fromEntries(Object.entries(row.workflow.transitions).map(([from, to]) => [from, [...to].sort()])),
  };
};
const clean = async (device: Device) => {
  const status = await device.engine.status();
  expect([status.held, status.refused, status.conflicts]).toEqual([[], [], 0]);
  return status.waiting.map((w) => w.reason);
};

describe("project board", () => {
  it("a board reaches a second device and its published changes go both ways", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "P", key: "BRD", template: "kanban", startDate: "2026-12-01", endDate: "2027-03-01" });
    const pid = project.id;
    await a.turnOn();
    await settle(a);
    await clean(a);

    const b = await createDevice(account);
    await b.turnOn();
    await settle(b, a);
    await clean(b);
    const names = async (device: Device) => (await board(device, pid)).statuses.map((s) => s.name);
    expect(await names(b)).toEqual(await names(a));
    // Ids and translation keys of the seeded columns are the same on both.
    expect((await board(b, pid)).transitions).toEqual((await board(a, pid)).transitions);
    expect((await board(b, pid)).statuses.map((s) => [s.id, s.key])).toEqual((await board(a, pid)).statuses.map((s) => [s.id, s.key]));

    const draft = await b.repos.workflowDrafts.saveDraft(pid, await (async () => {
      const now = await board(b, pid);
      return {
        statuses: [...now.statuses, { id: "waiting", name: "Waiting on client", category: "todo" as const }] as never,
        transitions: { ...now.transitions, waiting: ["todo"], todo: [...now.transitions.todo!, "waiting"] },
      };
    })());
    expect(draft.statuses).toHaveLength(6);
    await b.repos.workflowDrafts.publish(pid, {});
    await settle(b, a);
    await clean(b);
    await clean(a);
    expect(await names(a)).toContain("Waiting on client");
    // Which columns, not their order: the server keeps none.
    expect((await names(a)).sort()).toEqual((await names(b)).sort());
    const moves = async (device: Device) => {
      const now = await board(device, pid);
      const name = (id: string) => now.statuses.find((s) => s.id === id)!.name;
      return Object.entries(now.transitions).flatMap(([from, to]) => to.map((t) => `${name(from)}>${name(t)}`)).sort();
    };
    expect(await moves(a)).toEqual(await moves(b));
  });
});
