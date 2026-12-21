import { describe, expect, it } from "vitest";
import { bindNewTask, createApiProjectWork } from "./api-project-work";
import { err, fakeApi, json } from "./test-support";

/* P04 · task-depth and project-level operations against in-memory contract fakes. */

const P = "11111111-1111-4111-8111-111111111111";
const T = "22222222-2222-4222-8222-222222222222";
const W = "33333333-3333-4333-8333-333333333333";
const S_OPEN = "44444444-4444-4444-8444-444444444444";
const S_DONE = "55555555-5555-4555-8555-555555555555";
const member = (id: string, actorId: string, name: string) => ({ id, actorId, generation: 1, state: "ACTIVE", role: "MEMBER", displayName: name, revision: 1 });
const roster = { items: [member("m1", "a1", "Ava Owner"), member("m2", "a2", "Ben Member")], nextCursor: null };
const task = { id: T, revision: 5, title: "x", status: "OPEN" };

describe("workflow binding (PRJ-2)", () => {
  const workflows = () =>
    fakeApi((call, parts) => {
      if (parts[2] === "workflows" && parts.length === 3) return json({ items: [{ id: W, name: "Flow", currentVersion: 2, revision: 1 }], nextCursor: null });
      if (parts[2] === "workflows" && parts[4] === "versions") return json({ name: "Flow", workflowId: W, version: 2, states: [{ id: S_DONE, label: "Done", status: "DONE" }, { id: S_OPEN, label: "To do", status: "OPEN" }], edges: [] });
      if (parts[2] === "tasks" && call.method === "GET" && parts.length === 4) return json(task);
      if (parts[4] === "workflow" && call.method === "PUT") return json({ taskId: T, sourceRevision: 6, binding: { workflowId: W, version: 2, stateId: S_OPEN, taskId: T, revision: 1, sourceRevision: 6 } });
      return err(404);
    });

  it("binds a new task to the current published version at its first OPEN state, with the task revision", async () => {
    const fake = workflows();
    expect(await bindNewTask(fake.client, P, T)).toBe(true);
    const put = fake.calls.find((call) => call.method === "PUT")!;
    expect(put.body).toEqual({ workflowId: W, version: 2, stateId: S_OPEN });
    expect(put.ifMatch).toBe('"5"');
  });

  it("is best effort: no published workflow, or a refusal, leaves the task unbound without failing the create", async () => {
    const none = fakeApi((_call, parts) => (parts[2] === "workflows" ? json({ items: [], nextCursor: null }) : err(404)));
    expect(await bindNewTask(none.client, P, T)).toBe(false);
    const refused = fakeApi((call, parts) => {
      if (call.method === "PUT") return err(403);
      return workflows().client ? (parts[2] === "workflows" && parts.length === 3 ? json({ items: [{ id: W, name: "Flow", currentVersion: 2, revision: 1 }], nextCursor: null }) : parts[4] === "versions" ? json({ name: "Flow", workflowId: W, version: 2, states: [{ id: S_OPEN, label: "To do", status: "OPEN" }], edges: [] }) : json(task)) : err(404);
    });
    expect(await bindNewTask(refused.client, P, T)).toBe(false);
  });
});

describe("custom-field values and checklist (PRJ-3)", () => {
  const fields = (revisions: number[]) =>
    fakeApi((call, parts) => {
      if (parts[2] === "custom-fields" && parts.length === 3) return json({ items: [{ id: "f1", currentVersion: 3, kind: "SINGLE_SELECT", deprecatedAt: null }, { id: "f2", currentVersion: 1, kind: "PERSON", deprecatedAt: null }], nextCursor: null });
      if (parts[2] === "custom-fields" && parts[4] === "versions") return json(parts[3] === "f1" ? { name: "Stage", kind: "SINGLE_SELECT", version: 3, options: [{ id: "o1", label: "Alpha" }, { id: "o2", label: "Beta" }] } : { name: "Reviewer", kind: "PERSON", version: 1 });
      if (parts[2] === "members") return json(roster);
      if (parts[4] === "field-values" && call.method === "PUT") {
        if (call.ifMatch === '"1"') return err(409, "CONFLICT");
        return json({ taskId: T, sourceRevision: 3, items: [] });
      }
      if (parts[4] === "field-values") return json({ taskId: T, sourceRevision: revisions.shift() ?? 2, items: [{ fieldId: "f1", version: 3, kind: "SINGLE_SELECT", value: "o2", revision: 1 }] });
      return err(404);
    });

  it("reads values with option labels, writes against the field version and re-reads once on a stale revision", async () => {
    const fake = fields([1, 1, 2]);
    const repo = createApiProjectWork(fake.client);
    const read = await repo.fields(P, T);
    expect(read.fields.find((field) => field.fieldId === "f1")).toMatchObject({ display: "Beta", version: 3 });
    await repo.setFieldValue(P, T, "f1", "o1");
    const puts = fake.calls.filter((call) => call.method === "PUT");
    expect(puts).toHaveLength(2);
    expect(puts[0]!.ifMatch).toBe('"1"');
    expect(puts[1]!.ifMatch).toBe('"2"');
    expect(puts[1]!.body).toEqual({ version: 3, value: "o1" });
  });

  it("writes a person value as access id and generation, and an empty value as null", async () => {
    const fake = fields([2, 2, 2]);
    const repo = createApiProjectWork(fake.client);
    await repo.setFieldValue(P, T, "f2", "m2");
    await repo.setFieldValue(P, T, "f1", "");
    const bodies = fake.calls.filter((call) => call.method === "PUT").map((call) => call.body);
    expect(bodies[0]).toEqual({ version: 1, value: { accessId: "m2", generation: 1 } });
    expect(bodies[1]).toEqual({ version: 3, value: null });
  });

  it("checklist writes carry the served revision and an idempotency key; an empty title is refused locally", async () => {
    const fake = fakeApi((call, parts) => {
      if (parts[4] === "checklist" && call.method === "GET") return json({ taskId: T, revision: 7, items: [], done: 0, total: 0 });
      if (parts[4] === "checklist") return json({ taskId: T, revision: 8, items: [{ id: call.body.id, title: call.body.title, completed: false, position: 0 }], done: 0, total: 1 });
      return err(404);
    });
    const repo = createApiProjectWork(fake.client);
    const state = await repo.addChecklistItem(P, T, "  Write brief ");
    expect(state.items.map((item) => item.title)).toEqual(["Write brief"]);
    const post = fake.calls.find((call) => call.method === "POST")!;
    expect(post.ifMatch).toBe('"7"');
    expect(post.key).toBeTruthy();
    expect(post.body).toMatchObject({ kind: "ADD", title: "Write brief" });
    await expect(repo.addChecklistItem(P, T, "   ")).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("allocations and work logs (PRJ-3 / PRJ-5)", () => {
  it("an allocation needs a live assignment of that member on the task; the day is created, then changed with its revision", async () => {
    const fake = fakeApi((call, parts) => {
      if (parts[4] === "assignments") return json({ items: [{ id: "as1", recipientAccessId: "m2", decision: "ACCEPTED", endedAt: null }, { id: "as2", recipientAccessId: "m1", decision: "PENDING", endedAt: null }], nextCursor: null });
      if (parts[2] === "work-allocations" && call.method === "POST") return json({}, 201);
      if (parts[2] === "work-allocations" && call.method === "GET") return json({ id: "r1", revision: 4 });
      if (parts[2] === "work-allocations" && call.method === "PUT") return json({});
      return err(404);
    });
    const repo = createApiProjectWork(fake.client);
    // no assignment, or one the person has not accepted yet
    await expect(repo.saveAllocation(P, { taskId: T, accessId: "m1", date: "2027-01-05", plannedMinutes: 60 })).rejects.toMatchObject({ code: "invalid" });
    await expect(repo.saveAllocation(P, { taskId: T, accessId: "m9", date: "2027-01-05", plannedMinutes: 60 })).rejects.toMatchObject({ code: "invalid" });
    await repo.saveAllocation(P, { taskId: T, accessId: "m2", date: "2027-01-05", plannedMinutes: 90 });
    await repo.saveAllocation(P, { id: "r1", taskId: T, accessId: "m2", date: "2027-01-05", plannedMinutes: 120 });
    await expect(repo.saveAllocation(P, { taskId: T, accessId: "m2", date: "2027-01-05", plannedMinutes: 2000 })).rejects.toMatchObject({ code: "invalid" });
    const writes = fake.calls.filter((call) => ["POST", "PUT"].includes(call.method));
    expect(writes[0]!.body).toMatchObject({ assignmentId: "as1", plannedMinutes: 90, date: "2027-01-05" });
    expect(writes[1]!.ifMatch).toBe('"4"');
  });

  it("voiding a work log uses the log's own revision", async () => {
    const fake = fakeApi((call, parts) => {
      if (parts[2] === "members") return json(roster);
      if (parts[3] === "me") return json({ accessId: "m1", actorId: "a1", role: "OWNER", state: "ACTIVE", generation: 1, scope: "FULL", projectState: "ACTIVE", capabilities: [] });
      if (parts[4] === "work-logs" && parts[6] === "void") return json({}, 201);
      if (parts[4] === "work-logs") return json({ items: [{ id: "l1", taskId: T, actorId: "a1", accessId: "m1", generation: 1, revision: 3, startedAt: "2027-01-05T09:00:00.000Z", endedAt: "2027-01-05T10:30:00.000Z", createdAt: "x", voidedAt: call.method === "GET" && fake.calls.some((c) => c.method === "POST") ? "2027-01-06T00:00:00.000Z" : null }], nextCursor: null });
      return err(404);
    });
    const repo = createApiProjectWork(fake.client);
    const after = await repo.voidWorkLog(P, T, "l1");
    expect(fake.calls.find((call) => call.method === "POST")!.ifMatch).toBe('"3"');
    expect(after[0]).toMatchObject({ seconds: 5400, voided: true, mine: true });
  });
});
