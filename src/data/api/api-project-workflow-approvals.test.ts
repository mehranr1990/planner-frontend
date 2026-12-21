import { describe, expect, it } from "vitest";
import { createApiProjectWorkflowDraftRepository } from "./api-project-workflow-drafts";
import { err, fakeApi, json } from "./test-support";

/* PRJ-2 · approval gates in the Workflow draft: approvers travel with their generation; the server's rule is gate ⇔ approvers. */

const P = "11111111-1111-4111-8111-111111111111";
const member = (id: string, generation: number) => ({ id, actorId: "a-" + id, generation, state: "ACTIVE", role: "MEMBER", displayName: id, revision: 1 });
const statuses = [{ id: "s-todo", name: "To do", category: "todo" as const }, { id: "s-done", name: "Done", category: "done" as const }];

const api = () =>
  fakeApi((call, parts) => {
    if (parts[2] === "workflows") return json({ items: [], nextCursor: null });
    if (parts[2] === "members") return json({ items: [member("m1", 1), member("m2", 4)], nextCursor: null });
    if (parts[2] === "workflow-drafts" && call.method === "GET") return json({ items: [], nextCursor: null });
    if (parts[2] === "workflow-drafts" && call.method === "POST")
      return json({ id: call.body.id, definition: call.body.definition, state: "DRAFT", revision: 1, publishedVersion: null, createdByActorId: "x", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z" }, 201);
    return err(404);
  });

describe("workflow draft approvals", () => {
  it("sends the chosen approvers with their generation, gates exactly the listed transition, and reads it back", async () => {
    const fake = api();
    const repo = createApiProjectWorkflowDraftRepository(fake.client);
    const saved = await repo.saveDraft(P, { statuses, transitions: { "s-todo": ["s-done"], "s-done": ["s-todo"] }, approvals: { "s-todo>s-done": ["m2", "m1"] } });
    const sent = fake.calls.find((call) => call.method === "POST")!.body.definition as { edges: { fromStateId: string; toStateId: string; requiresApproval: boolean; approvers: { accessId: string; generation: number }[] }[] };
    const gated = sent.edges.filter((edge) => edge.requiresApproval);
    expect(gated).toHaveLength(1);
    expect(gated[0]!.approvers).toEqual([{ accessId: "m2", generation: 4 }, { accessId: "m1", generation: 1 }]);
    expect(sent.edges.find((edge) => !edge.requiresApproval)!.approvers).toEqual([]);
    expect(Object.values(saved.approvals ?? {})).toEqual([["m2", "m1"]]);
  });

  it("an empty list removes the gate; an unknown or duplicated approver is refused before any request", async () => {
    const fake = api();
    const repo = createApiProjectWorkflowDraftRepository(fake.client);
    await repo.saveDraft(P, { statuses, transitions: { "s-todo": ["s-done"] }, approvals: { "s-todo>s-done": [] } });
    const edge = (fake.calls.find((call) => call.method === "POST")!.body.definition as { edges: { requiresApproval: boolean; approvers: unknown[] }[] }).edges[0]!;
    expect(edge).toMatchObject({ requiresApproval: false, approvers: [] });
    const refusing = api();
    const bad = createApiProjectWorkflowDraftRepository(refusing.client);
    await expect(bad.saveDraft(P, { statuses, transitions: { "s-todo": ["s-done"] }, approvals: { "s-todo>s-done": ["nobody"] } })).rejects.toMatchObject({ code: "invalid" });
    await expect(bad.saveDraft(P, { statuses, transitions: { "s-todo": ["s-done"] }, approvals: { "s-todo>s-done": ["m1", "m1"] } })).rejects.toMatchObject({ code: "invalid" });
    expect(refusing.calls.some((call) => call.method === "POST")).toBe(false);
  });
});
