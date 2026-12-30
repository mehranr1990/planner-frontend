/* A permanently deleted Project takes its tasks' private records with it; a recoverable one keeps every one. */
import { describe, expect, it } from "vitest";
import { admin, createAccount, createDevice, ORIGIN, PASSWORD, type Account, type Device } from "./device"; // first: it installs IndexedDB
import { createProjectLifecycle } from "@/local/sync/project-lifecycle";
import { createHttpTransport } from "@/local/sync/transport";

type Server = { kind: string; key: string; slot: string; revision: number; value: Record<string, unknown> };
const records = async (account: Account) => JSON.parse(await admin(`/records?email=${encodeURIComponent(account.email)}`)) as Server[];
const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 4; round++) for (const device of devices) await device.run();
};
const state = async (device: Device) => {
  const status = await device.engine.status();
  return { state: (await device.run()).state, held: status.held, refused: status.refused, conflicts: status.conflicts, waiting: status.waiting.map((w) => `${w.record} ${w.reason}`) };
};
const SYNCED = { state: "synced", held: [], refused: [], conflicts: 0, waiting: [] };
const notes = async (device: Device, id: string) => (((await device.db.table("tasks").get(id)) as { notes?: { body: string }[] } | undefined)?.notes ?? []).map((n) => n.body).sort();
const aside = async (device: Device) => JSON.stringify(await device.engine.listRecovery());
const lifecycle = (device: Device, account: Account) =>
  createProjectLifecycle({
    db: device.db,
    engine: device.engine,
    transport: createHttpTransport({
      baseUrl: `http://127.0.0.1:${process.env.SYNC_LIVE_PORT}`,
      fetch: (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), Origin: ORIGIN, Cookie: account.cookie } }),
    }),
    sessionAccountId: async () => account.id,
  });

describe("private records of a deleted Project", () => {
  it("keeps them through deletion and restore, removes them at the purge, and no device brings one back", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "Purged", key: "PRG", template: "kanban", startDate: "2026-12-01", endDate: "2027-03-01" });
    const pid = project.id;
    const phase = (await a.repos.milestones.listPhases(pid))[0]!;
    const one = await a.repos.projectTasks.create(pid, { title: "one", phaseId: phase.id });
    const two = await a.repos.projectTasks.create(pid, { title: "two", phaseId: phase.id });
    const own = await a.repos.tasks.create({ title: "Own" });
    await a.repos.tasks.addNote(one.id, "private one");
    await a.repos.tasks.addNote(two.id, "private two");
    await a.repos.tasks.addNote(own.id, "personal note");
    await a.repos.projects.setStatus(pid, { health: "on-track", note: "status words" });
    await a.turnOn();
    await settle(a);
    const b = await createDevice(account);
    await b.turnOn();
    await settle(a, b);
    for (const device of [a, b]) expect(await notes(device, one.id)).toEqual(["private one"]);
    const before = await records(account);
    expect(before.some((r) => r.kind === "TASK_NOTE" && r.value.body === "private one")).toBe(true);

    // A single task deleted and undone keeps its notes too.
    const removed = await a.repos.tasks.remove([own.id]);
    await settle(a, b);
    expect((await records(account)).filter((r) => r.kind === "TASK_NOTE")).toEqual(before.filter((r) => r.kind === "TASK_NOTE"));
    await a.repos.tasks.restore(removed.restore);
    await settle(a, b);
    for (const device of [a, b]) expect(await notes(device, own.id)).toEqual(["personal note"]);
    const kept = (await records(account)).filter((r) => r.kind === "TASK_NOTE");

    // Deleted, recoverable: nothing is removed. Restored: every note is where it was.
    await lifecycle(a, account).remove(pid, PASSWORD);
    await settle(a, b);
    expect((await records(account)).filter((r) => r.kind === "TASK_NOTE")).toEqual(kept);
    await lifecycle(a, account).restore(pid, PASSWORD);
    await settle(a, b);
    await settle(a, b);
    expect((await records(account)).filter((r) => r.kind === "TASK_NOTE")).toEqual(kept);
    for (const device of [a, b]) {
      expect(await notes(device, one.id)).toEqual(["private one"]);
      expect(await notes(device, two.id)).toEqual(["private two"]);
      expect(await state(device)).toEqual(SYNCED);
    }

    // b is away with a new note while the Project is deleted for good.
    b.state.fault = "offline";
    await b.repos.tasks.addNote(one.id, "written offline on b");
    await lifecycle(a, account).remove(pid, PASSWORD);
    await settle(a);
    await admin(`/purge-project?id=${pid}`);
    await settle(a);
    const ofProject = (list: Server[]) => list.filter((r) => [one.id, two.id, pid].includes(r.key));
    expect(ofProject(await records(account))).toEqual([]);
    expect((await records(account)).filter((r) => r.kind === "TASK_NOTE").map((r) => r.value.body)).toEqual(["personal note"]);
    b.state.fault = "none";
    await settle(a, b);
    await settle(a, b);
    expect(ofProject(await records(account))).toEqual([]);
    for (const device of [a, b]) expect(await notes(device, own.id)).toEqual(["personal note"]);
    expect(await state(a)).toEqual(SYNCED);
    console.log("b", await state(b));
    // The words written while away never reach the server, and b is told: they are set aside for the person.
    expect(await aside(b)).toContain("written offline on b");
    expect((await b.engine.listRecovery()).map((e) => `${e.kind}:${e.code}`)).toEqual(["refused:TARGET_DELETED"]);
  });

  it("keeps a note written while the Project was deleted and restored", async () => {
    const { account, a, b, pid, one } = await seeded("RST");
    b.state.fault = "offline";
    await b.repos.tasks.addNote(one, "written offline on b");
    await lifecycle(a, account).remove(pid, PASSWORD);
    await settle(a);
    b.state.fault = "none";
    await settle(b);
    await lifecycle(a, account).restore(pid, PASSWORD);
    await settle(a, b);
    await settle(a, b);
    for (const device of [a, b]) {
      expect(await notes(device, one)).toEqual(["private one", "written offline on b"]);
      expect(await state(device)).toEqual(SYNCED);
    }
    expect((await records(account)).filter((r) => r.kind === "TASK_NOTE")).toHaveLength(2);
  });

  it("stops offering a cloud restore once the Project is deleted for good, on every device", async () => {
    const { account, a, b, pid } = await seeded("OFF");
    // c is away through both the deletion and the purge.
    const c = await createDevice(account);
    await c.turnOn();
    await settle(a, b, c);
    c.state.fault = "offline";
    const offered = async (device: Device) => (await lifecycle(device, account).pending()).map((p) => `${p.action} ${p.projectId}`);
    await lifecycle(a, account).remove(pid, PASSWORD);
    await settle(a, b);
    for (const device of [a, b]) expect(await offered(device)).toEqual([`restore ${pid}`]);
    await admin(`/purge-project?id=${pid}`);
    await settle(a, b);
    for (const device of [a, b]) expect(await offered(device)).toEqual([]);
    c.state.fault = "none";
    await settle(c);
    expect(await offered(c)).toEqual([]);
    expect(await c.db.table("projects").get(pid)).toMatchObject({ serverDeleted: true });
    // Also after Sync off and on, when the deleted feed is not asked for again.
    await b.engine.disable();
    await b.turnOn();
    await settle(b);
    expect(await offered(b)).toEqual([]);
  });

  it("refuses a record built before the purge and sent after it", async () => {
    const { account, a, b, pid, one } = await seeded("LATE");
    await b.repos.tasks.addNote(one, "built before the purge");
    b.state.fault = "fail-before-push";
    await b.run();
    expect(b.state.fault).toBe("none");
    await lifecycle(a, account).remove(pid, PASSWORD);
    await settle(a);
    await admin(`/purge-project?id=${pid}`);
    await settle(a, b);
    await settle(a, b);
    expect((await records(account)).filter((r) => r.key === one)).toEqual([]);
    expect(await aside(b)).toContain("built before the purge");
    expect((await b.engine.listRecovery()).map((e) => `${e.kind}:${e.code}`)).toEqual(["refused:TARGET_DELETED"]);
  });
});

async function seeded(key: string) {
  const account = await createAccount();
  const a = await createDevice(account);
  const project = await a.repos.projectCreate.create({ name: key, key, template: "kanban", startDate: "2026-12-01", endDate: "2027-03-01" });
  const phase = (await a.repos.milestones.listPhases(project.id))[0]!;
  const one = (await a.repos.projectTasks.create(project.id, { title: "one", phaseId: phase.id })).id;
  await a.repos.tasks.addNote(one, "private one");
  await a.turnOn();
  await settle(a);
  const b = await createDevice(account);
  await b.turnOn();
  await settle(a, b);
  return { account, a, b, pid: project.id, one };
}
