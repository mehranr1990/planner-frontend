import { describe, expect, it } from "vitest";
import { createAccount, createDevice, invite, rest, snapshot, type Device } from "./device"; // first: it installs IndexedDB
import { writeAtomic } from "@/local/db";

const rename = async (device: Device, projectId: string, taskId: string, title: string) =>
  device.repos.projectTasks.update(projectId, taskId, { title }, (await device.db.table("projectTasks").get(taskId))!.rev as number);

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 2; round++) for (const device of devices) await device.run();
};
const projectInput = (name: string, key: string) => ({ name, key, template: "kanban" as const, startDate: "", endDate: "" });
const phaseOf = async (device: Device, projectId: string) => (await device.db.table("projectPhases").where("projectId").equals(projectId).first())!.id as string;
const titles = async (device: Device) => (await snapshot(device)).projectTasks.map((t) => t.title).sort();

async function seeded(key: string) {
  const account = await createAccount();
  const a = await createDevice(account);
  const project = await a.repos.projectCreate.create(projectInput("Individual project", key));
  const task = await a.repos.projectTasks.create(project.id, { title: "First task", phaseId: await phaseOf(a, project.id), priority: "high" });
  return { account, a, project, task };
}

/** The server scope id of the only project of a device. */
const scopeOf = async (device: Device) => ((await device.engine.status()).scopes.find((s) => s.scopeId)!).scopeId;

describe("individual Project against the real server", () => {
  it("creates once despite a lost response, round-trips tasks, archives and unarchives", async () => {
    const { account, a, project, task } = await seeded("LOST");
    await a.turnOn();
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    const report = await a.run();
    expect(report).toMatchObject({ state: "synced" });
    const listed = (await rest(account, "GET", "projects")) as unknown as { items: unknown[] };
    expect(listed.items).toHaveLength(1);

    const b = await createDevice(account);
    await b.turnOn();
    await b.run();
    expect(await titles(b)).toEqual(["First task"]);
    expect((await snapshot(b)).projects).toEqual((await snapshot(a)).projects);
    expect((await b.db.table("tasks").get(task.id))?.title).toBe("First task"); // Personal projection
    expect(await b.db.outbox.count()).toBe(0);

    await rename(b, project.id, task.id, "Renamed on B");
    await settle(b, a);
    expect(await titles(a)).toEqual(["Renamed on B"]);
    expect((await a.db.table("tasks").get(task.id))?.title).toBe("Renamed on B");

    await a.repos.settings.archive(project.id);
    await settle(a, b);
    expect((await snapshot(b)).projects[0]).toMatchObject({ status: "archived" });
    await b.repos.projects.restore(project.id);
    await settle(b, a);
    expect((await snapshot(a)).projects[0]).toMatchObject({ status: "active" });
    expect(await a.engine.listRecovery()).toEqual([]);
  });

  it("keeps a project with a taken key on the device and syncs it after the key is changed", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    await b.turnOn();
    await b.run();
    await a.repos.projectCreate.create(projectInput("From A", "SAME"));
    await a.turnOn();
    await a.run();
    const mine = await b.repos.projectCreate.create(projectInput("From B", "SAME"));
    expect((await b.run()).state).toBe("pending");
    expect(await b.engine.listRecovery()).toEqual([expect.objectContaining({ kind: "refused" })]);
    expect((await b.db.table("projects").get(mine.id))!.name).toBe("From B");

    await b.repos.settings.update(mine.id, { key: "OTHER" });
    expect((await b.run()).state).toBe("synced");
    await settle(a, b);
    expect((await snapshot(a)).projects.map((p) => p.key)).toEqual(expect.arrayContaining(["SAME", "OTHER"]));
    expect((await snapshot(a)).projects).toHaveLength(2);
  });

  it("holds the owner's edits when the project stops being individual, and purges a revoked member keeping unsent work", async () => {
    const { account, a, project, task } = await seeded("SHARE");
    await a.turnOn();
    await a.run();
    const memberAccount = await createAccount();
    const scopeId = await scopeOf(a);
    const membership = await invite(account, scopeId, memberAccount);

    // The owner's next edit is refused without a receipt and kept.
    await rename(a, project.id, task.id, "Edited after sharing");
    await a.run();
    expect(await titles(a)).toEqual(["Edited after sharing"]);
    expect((await a.db.table("projects").get(project.id))!.held).toBeTruthy();
    expect((await a.engine.status()).held.length + (await a.db.outbox.where("entityType").equals("projectTask").count())).toBeGreaterThan(0);

    const m = await createDevice(memberAccount);
    await m.turnOn();
    await m.run();
    expect(await titles(m)).toEqual(["First task"]);
    expect((await m.db.table("projects").get(project.id))!.held).toBeTruthy(); // read-only snapshot
    await expect(rename(m, project.id, task.id, "no")).rejects.toThrow();

    // Unsent work on the member's device: an edit (an older tab that had not seen the hold) and a row no adapter syncs.
    const row = (await m.db.table("projectTasks").get(task.id))!;
    await writeAtomic(m.db, [m.db.table("projectTasks")], async (_tx, emit) => {
      await m.db.table("projectTasks").put({ ...row, title: "Unsent edit", rev: row.rev + 1 });
      emit({ entityType: "projectTask", entityId: task.id, op: "update", payload: { id: task.id, projectId: project.id } });
    });
    await m.db.table("projectRisks").put({ id: "local-risk", projectId: project.id, title: "only here", rev: 1, updatedAt: 1 });

    await rest(account, "PATCH", `spaces/${scopeId}/memberships/${membership.id}`, { state: "REVOKED", memberRole: "MEMBER" }, { "If-Match": `"${membership.revision}"` });
    await m.run();
    expect(await m.db.table("projects").get(project.id)).toBeUndefined();
    expect(await m.db.table("projectTasks").count()).toBe(0);
    expect(await m.db.table("tasks").count()).toBe(0);
    const [entry] = await m.engine.listRecovery();
    expect(entry).toMatchObject({ kind: "access-revoked" });
    const kept = entry!.local as Record<string, { title?: string }[]>;
    expect(kept.projectTasks?.map((t) => t.title)).toEqual(["Unsent edit"]);
    expect(kept.projectRisks?.map((t) => t.title)).toEqual(["only here"]);

    // Individual again: the hold is released and the kept edit goes out.
    await a.run();
    expect((await a.db.table("projects").get(project.id))!.held).toBeUndefined();
    await settle(a);
    const b = await createDevice(account);
    await b.turnOn();
    await b.run();
    expect(await titles(b)).toEqual(["Edited after sharing"]);
  });
});
