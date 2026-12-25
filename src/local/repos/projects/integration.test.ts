import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createLocalRepositories } from "../create";
import { createProjectCoreServices } from "./core";
import { assertProjectWritable } from "./shared";

// Coordinator test over the FULLY COMPOSED repositories (create.ts): lanes A+B+C+D together, no network.
let db: LocalDb;
let n = 0;
let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  n += 1;
  db = await openLocalDb(`acct-p16-int-${n}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
});

const NEW = { name: "Website", key: "WEB", startDate: "2026-09-01", endDate: "2026-12-20", template: "kanban" as const };
const ops = async () => (await listOutbox(db)).map((o) => `${o.entityType}:${o.op}`);

describe("composed individual Project journey", () => {
  it("project -> task + Personal projection (one transaction) -> complete from Personal -> delete + restore, no duplicate ops", async () => {
    const repos = createLocalRepositories(db);
    const project = await repos.projectCreate.create({ ...NEW, attemptId: "a1" });
    const list = await repos.projectTasks.list(project.id);
    expect(list.tasks).toHaveLength(0);

    const phases = await repos.milestones.listPhases(project.id);
    const before = (await listOutbox(db)).length;
    const task = await repos.projectTasks.create(project.id, { title: "Draft brief", phaseId: phases[0]?.id ?? "", due: "2026-09-10" });
    const created = (await listOutbox(db)).slice(before).map((o) => `${o.entityType}:${o.op}`);
    expect(created.sort()).toEqual(["projectTask:create", "task:create"]);
    const personal = await db.table("tasks").get(task.id);
    expect(personal).toMatchObject({ id: task.id, projectId: project.id });

    // Complete from Personal: the ProjectTask follows in one go, exactly one extra op per entity.
    const mark = (await listOutbox(db)).length;
    await repos.tasks.setDone(task.id, true);
    const after = (await listOutbox(db)).slice(mark).map((o) => `${o.entityType}:${o.op}`);
    expect(after.filter((x) => x === "task:update")).toHaveLength(1);
    expect(after.filter((x) => x === "projectTask:update")).toHaveLength(1);
    const pt = await repos.projectTasks.get(project.id, task.id);
    expect(pt.completedAt).toBeTruthy();

    // Delete + restore the whole Project: same ids, tasks and projections return.
    const services = createProjectCoreServices(db, { today: () => "2026-09-02", now: () => "2026-09-02T00:00:00Z", clock: () => Date.now(), newId: () => crypto.randomUUID() });
    await repos.projectCreate.discard(project.id);
    await expect(assertProjectWritable(db, project.id)).rejects.toMatchObject({ reason: "deleted" });
    expect(await db.table("tasks").get(task.id)).toBeUndefined();
    await services.restoreProject(project.id);
    expect((await db.table("tasks").get(task.id))?.id).toBe(task.id);
    expect((await repos.projectTasks.get(project.id, task.id)).id).toBe(task.id);
    const all = await ops();
    expect(all.filter((x) => x === "projectTask:create")).toHaveLength(2); // initial + restore, never more
  });

  it("an archived Project refuses task writes", async () => {
    const repos = createLocalRepositories(db);
    const project = await repos.projectCreate.create({ ...NEW, key: "ARC", attemptId: "a2" });
    const phases = await repos.milestones.listPhases(project.id);
    const task = await repos.projectTasks.create(project.id, { title: "x", phaseId: phases[0]?.id ?? "" });
    await db.table("projects").update(project.id, { status: "archived" });
    await expect(repos.projectTasks.create(project.id, { title: "y", phaseId: phases[0]?.id ?? "" })).rejects.toBeTruthy();
  });
});
