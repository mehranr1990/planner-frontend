import { describe, expect, it, vi } from "vitest";
import { createApiProjectMilestoneRepository } from "./api-project-milestones-repository";
import { err, fakeApi, json } from "./test-support";

/* PRJ-1 · phase and milestone writes against in-memory contract fakes. */

// The visible task list (which tasks sit in which phase / milestone) is the reference check; fixed here.
let visibleTasks: { id: string; phaseId: string | null; milestoneId: string | null }[] = [];
vi.mock("./api-project-tasks-repository", () => ({ loadProjectTasks: async () => ({ tasks: visibleTasks }) }));

const P = "11111111-1111-4111-8111-111111111111";
const component = (over: Record<string, unknown>) => ({ id: "c1", projectId: P, kind: "phases", title: "Build", position: 0, revision: 2, phaseId: null, targetDate: null, completed: null, startDate: null, endDate: null, ...over });
const repo = (fake: ReturnType<typeof fakeApi>) => createApiProjectMilestoneRepository(fake.client, { today: () => "2026-12-21" });

describe("project structure writes (PRJ-1)", () => {
  it("creates a phase last, then its default section so a task can be added at once", async () => {
    const fake = fakeApi((call, parts) => {
      if (parts[3] === "progress" || parts[2] === "structure") return json({ items: [] });
      if (call.method === "GET") return json({ items: [component({ id: "old", position: 4 })], nextCursor: null });
      return json(component({ id: call.body.id, kind: parts[3], title: call.body.title, revision: 1, position: call.body.position }), 201);
    });
    const phase = await repo(fake).createPhase(P, { name: "  Design  ", start: "2026-12-22", end: "2027-01-10" });
    const writes = fake.calls.filter((call) => call.method === "POST");
    expect(writes.map((call) => call.path)).toEqual([`/projects/${P}/components/phases`, `/projects/${P}/components/sections`]);
    expect(writes[0]!.body).toMatchObject({ title: "Design", position: 5, startDate: "2026-12-22", endDate: "2027-01-10" });
    expect(writes[1]!.body).toMatchObject({ title: "Design", phaseId: writes[0]!.body.id });
    expect(writes.every((call) => Boolean(call.key))).toBe(true);
    expect(phase.name).toBe("Design");
  });

  it("removes the phase again when its default section cannot be created (no empty phase left)", async () => {
    const fake = fakeApi((call, parts) => {
      if (parts[2] === "structure") return json({ items: [] });
      if (call.method === "GET") return json({ items: [], nextCursor: null });
      if (call.method === "POST" && parts[3] === "sections") return err(500);
      if (call.method === "DELETE") return json({ id: "x", projectId: P, revision: 2 });
      return json(component({ id: call.body.id, title: call.body.title, revision: 1 }), 201);
    });
    await expect(repo(fake).createPhase(P, { name: "Design", start: null, end: null })).rejects.toBeTruthy();
    const deletes = fake.calls.filter((call) => call.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.path).toContain("/components/phases/");
    expect(deletes[0]!.ifMatch).toBe('"1"');
  });

  it("refuses an end date before the start and an empty name without calling the server", async () => {
    const fake = fakeApi(() => err(500));
    await expect(repo(fake).createPhase(P, { name: "A", start: "2026-12-30", end: "2026-12-01" })).rejects.toMatchObject({ code: "invalid" });
    await expect(repo(fake).createPhase(P, { name: "   ", start: null, end: null })).rejects.toMatchObject({ code: "invalid" });
    expect(fake.calls).toHaveLength(0);
  });

  it("will not delete a phase or milestone that tasks or milestones still reference, and changes nothing", async () => {
    visibleTasks = [{ id: "t1", phaseId: "ph1", milestoneId: "m1" }];
    const fake = fakeApi((call, parts) => {
      if (call.method === "DELETE") return json({}, 200);
      if (parts[2] === "components" && parts[3] === "phases") return json({ items: [component({ id: "ph1" })], nextCursor: null });
      if (parts[2] === "components" && parts[3] === "sections") return json({ items: [component({ id: "s1", kind: "sections", phaseId: "ph1" })], nextCursor: null });
      if (parts[2] === "components" && parts[3] === "milestones") return json({ items: [component({ id: "m1", kind: "milestones", phaseId: "ph1" })], nextCursor: null });
      return json({ items: [], nextCursor: null });
    });
    await expect(repo(fake).deletePhase(P, "ph1")).rejects.toMatchObject({ code: "conflict", message: "in-use" });
    await expect(repo(fake).deleteMilestone(P, "m1")).rejects.toMatchObject({ code: "conflict", message: "in-use" });
    expect(fake.calls.some((call) => call.method === "DELETE")).toBe(false);
    // Unreferenced: the phase's own empty section goes first, then the phase.
    visibleTasks = [];
    const free = fakeApi((call, parts) => {
      if (call.method === "DELETE") return json({}, 200);
      if (parts[3] === "phases") return json({ items: [component({ id: "ph1" })], nextCursor: null });
      if (parts[3] === "sections") return json({ items: [component({ id: "s1", kind: "sections", phaseId: "ph1", revision: 7 })], nextCursor: null });
      return json({ items: [], nextCursor: null });
    });
    await repo(free).deletePhase(P, "ph1");
    expect(free.calls.filter((call) => call.method === "DELETE").map((call) => [call.path, call.ifMatch])).toEqual([
      [`/projects/${P}/components/sections/s1`, '"7"'],
      [`/projects/${P}/components/phases/ph1`, '"2"'],
    ]);
  });

  it("marks a milestone reached with its component revision", async () => {
    const fake = fakeApi((call, parts) => {
      if (parts[2] === "structure") return json({ items: [] });
      if (call.method === "PATCH") return json(component({ id: "m1", kind: "milestones", title: "Beta", completed: call.body.completed, revision: 3 }));
      return json({ items: [component({ id: "m1", kind: "milestones", title: "Beta", revision: 2 })], nextCursor: null });
    });
    const milestone = await repo(fake).updateMilestone(P, "m1", { done: true }, 2);
    const patch = fake.calls.find((call) => call.method === "PATCH")!;
    expect(patch.ifMatch).toBe('"2"');
    expect(patch.body).toEqual({ completed: true });
    expect(milestone.done).toBe(true);
  });
});
