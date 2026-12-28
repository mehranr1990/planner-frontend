/* Coverage gap: the columns and allowed moves of a Project board (PROJECT_WORKFLOW). */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, rest, type Device } from "./device"; // first: it installs IndexedDB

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

  it("a task cancelled online stays cancelled through a board change made elsewhere and an edit", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "C", key: "CXL", template: "kanban", startDate: "2026-12-01", endDate: "2027-03-01" });
    const pid = project.id;
    const phase = (await a.repos.milestones.listPhases(pid))[0]!;
    const task = await a.repos.projectTasks.create(pid, { title: "T", phaseId: phase.id });
    await a.turnOn();
    await settle(a);
    const b = await createDevice(account);
    await b.turnOn();
    await settle(b);

    const scopeId = (await a.engine.status()).scopes.find((scope) => scope.scopeId)!.scopeId;
    const online = async () => (await rest(account, "GET", `projects/${scopeId}/tasks/${task.id}`)) as unknown as { revision: number; status: string; title: string };
    await rest(account, "PATCH", `projects/${scopeId}/tasks/${task.id}`, { status: "CANCELED" }, { "If-Match": `"${(await online()).revision}"`, "Idempotency-Key": crypto.randomUUID() });
    await settle(a, b);

    const now = await board(b, pid);
    // As the settings screen does: the draft starts from every column shown, the local one included.
    await b.repos.workflowDrafts.saveDraft(pid, {
      statuses: [...now.statuses, { id: "later", name: "Later", category: "todo" }] as never,
      transitions: { ...now.transitions, later: ["todo"] },
    });
    await b.repos.workflowDrafts.publish(pid, {});
    await settle(b);
    await clean(b);
    await settle(a);
    await clean(a);
    expect((await online()).status).toBe("CANCELED");

    const row = async () => (await a.db.table("projectTasks").get(task.id)) as { rev: number; statusId: string };
    await a.repos.projectTasks.update(pid, task.id, { title: "renamed" }, (await row()).rev);
    await settle(a);
    expect(await online()).toMatchObject({ status: "CANCELED", title: "renamed" });
    expect((await board(a, pid)).statuses.find((s) => s.name === "Canceled")!.id).toBe((await row()).statusId);
  });
});
