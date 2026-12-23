import { describe, expect, it } from "vitest";
import { typedAs } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import { allPages, mapped } from "../api/api-messaging-repository";
import { err, fakeApi, json, type FakeCall } from "../api/test-support";
import { conversionKey, createApiSh4b, Sh4bError } from "./sh4b";
import type { WorkSources } from "../api/api-meetings-repository";

const M = "11111111-1111-4111-8111-111111111111";
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const A2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const A3 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const E1 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
const page = (items: unknown[]) => json({ items, nextCursor: null, hasMore: false });

interface World {
  kind?: "TEAM" | "PROJECT" | "COMPANY" | "INDEPENDENT";
  role?: string;
  caps?: readonly string[] | null;
  capsFail?: boolean;
  released: Record<string, boolean>;
  links?: Record<string, { id: string; taskId: string }>;
  failPost?: Record<string, number>;
  /** An independent personal-task link already on the action (a different thing from the workspace conversion). */
  personal?: Record<string, string>;
  /** The server answers the conversion POST with a link another client created meanwhile. */
  racing?: Record<string, { id: string; taskId: string }>;
}

function setup(world: World) {
  const links = { ...(world.links ?? {}) };
  const releases = new Map(Object.entries(world.released).map(([id, active]) => [id, { active, revision: 2 }]));
  const created: string[] = [];
  const fake = fakeApi((call: FakeCall, parts) => {
    if (parts[0] !== "meetings") return err(404);
    const tail = parts.slice(2);
    if (tail.length === 0) return json({ id: M, kind: world.kind ?? "TEAM", sourceId: "t1", state: "ACTIVE", revision: 1 });
    if (tail[0] === "access" && tail[1] === "me") return json({ role: world.role ?? "PARTICIPANT", memberId: "mm1" });
    if (tail[0] === "members") return page([{ id: "mm1", displayName: "Mehran" }]);
    if (tail[0] === "agenda-summary") return json({ totalPlannedMinutes: 30, meetingMinutes: 60, exceedsMeetingLength: false });
    if (tail[0] === "agenda" && tail[2] === "history") return json({ items: [{ id: "h1", entryId: E1, meetingId: M, revision: 2, plannedMinutes: 15, completed: false, completedAt: null, notes: "n", updatedByMemberId: "mm1", updatedAt: "2026-01-01T00:00:00.000Z" }], nextCursor: null, hasMore: false });
    if (tail[0] === "actions") {
      const actionId = tail[1]!;
      if (tail[2] === "release") {
        if (call.method === "PATCH") {
          const old = releases.get(actionId)!;
          if (call.ifMatch !== `"${old.revision}"`) return err(409);
          releases.set(actionId, { active: Boolean(call.body.active), revision: old.revision + 1 });
        }
        const row = releases.get(actionId) ?? { active: false, revision: 1 };
        return json({ actionId, ...row });
      }
      if (tail[2] === "tasks") {
        if (call.method === "GET")
          return page([
            ...(world.personal?.[actionId] ? [{ id: `p-${actionId}`, actionId, personal: true, task: { id: world.personal[actionId]!, revision: 1, title: "mine" } }] : []),
            ...(links[actionId] ? [{ id: links[actionId]!.id, actionId, personal: false, task: { id: links[actionId]!.taskId, revision: 1, title: "t" } }] : []),
          ]);
        if (world.racing?.[actionId]) {
          const other = world.racing[actionId]!;
          return json({ id: other.id, actionId, personal: false, task: { id: other.taskId, revision: 1 } }, 201);
        }
        if (world.failPost?.[actionId]) return err(world.failPost[actionId]!);
        const existing = links[actionId];
        if (!existing) {
          links[actionId] = { id: `l-${actionId}`, taskId: `task-${actionId}` };
          created.push(actionId);
        }
        return json({ id: links[actionId]!.id, actionId, personal: false, task: { id: links[actionId]!.taskId, revision: 1 } }, 201);
      }
    }
    return err(404);
  });
  const work: WorkSources = {
    list: async () => ({ sources: [], unavailable: [] }),
    roster: async () => ({ me: "a1", members: [] }),
    capabilities: async () => {
      if (world.capsFail) throw new Error("boom");
      return world.caps === undefined ? ["task.create"] : world.caps;
    },
  };
  const repo = createApiSh4b({ client: fake.client, api: typedAs<paths>(fake.client), me: { id: "u1", name: "Me", initials: "M" }, mapped, allPages, workspaceName: async () => "Design Team", work });
  return { repo, fake, created };
}

describe("sh4b agenda history and summary", () => {
  it("reads the server history with editor names and the summary as served", async () => {
    const { repo, fake } = setup({ released: {} });
    const history = await repo.agendaHistory(M, E1);
    expect(history.items[0]).toMatchObject({ revision: 2, plannedMinutes: 15, updatedBy: "Mehran", updatedByMemberId: "mm1" });
    expect(fake.calls.find((c) => c.path.endsWith("/history"))?.query).toMatchObject({ limit: "50" });
    expect(await repo.agendaSummary(M)).toEqual({ totalPlannedMinutes: 30, meetingMinutes: 60, exceedsMeetingLength: false });
  });
});

describe("sh4b release", () => {
  it("reads, then PATCHes with If-Match from the read revision and an Idempotency-Key", async () => {
    const { repo, fake } = setup({ released: { [A1]: false } });
    const before = await repo.releaseState(M, A1);
    expect(before).toEqual({ actionId: A1, active: false, revision: 2 });
    const after = await repo.setRelease(M, A1, true, before.revision);
    expect(after).toEqual({ actionId: A1, active: true, revision: 3 });
    const patch = fake.calls.find((c) => c.method === "PATCH")!;
    expect(patch.ifMatch).toBe('"2"');
    expect(patch.key).toBeTruthy();
    expect(patch.body).toEqual({ active: true });
  });
  it("a stale revision surfaces a conflict (no silent retry onto newer state)", async () => {
    const { repo, fake } = setup({ released: { [A1]: false } });
    await expect(repo.setRelease(M, A1, true, 1)).rejects.toMatchObject({ kind: "conflict" });
    expect(fake.calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
  });
});

describe("sh4b conversion", () => {
  it("destination without task.create: refused for every item BEFORE any create request", async () => {
    const { repo, fake } = setup({ released: { [A1]: true }, caps: ["meeting.create"] });
    const results = await repo.convert(M, [A1]);
    expect(results[0]).toMatchObject({ status: "failed", error: { kind: "forbidden", reason: "destination-no-create" } });
    expect(fake.writes()).toEqual([]);
  });
  it("unreadable destination capabilities: nothing is created", async () => {
    const { repo, fake } = setup({ released: { [A1]: true }, capsFail: true });
    expect((await repo.convert(M, [A1]))[0]).toMatchObject({ status: "failed", error: { kind: "unavailable" } });
    expect(fake.writes()).toEqual([]);
  });
  it("not admitted to the workspace, a viewer without task.create, and company: refused, no create", async () => {
    for (const world of [{ caps: null }, { caps: ["task.read"] }, { kind: "COMPANY" as const }]) {
      const { repo, fake } = setup({ released: { [A1]: true }, ...world });
      expect((await repo.convert(M, [A1]))[0]!.status).toBe("failed");
      expect(fake.writes()).toEqual([]);
    }
  });
  it("converts with a stable Idempotency-Key and an empty body; a retried call creates exactly one task", async () => {
    const { repo, fake, created } = setup({ released: { [A1]: true } });
    const first = await repo.convert(M, [A1]);
    expect(first[0]).toMatchObject({ status: "converted", link: { task: { id: `task-${A1}` } } });
    const second = await repo.convert(M, [A1]);
    expect(second[0]!.status).toBe("already");
    expect(created).toEqual([A1]);
    const posts = fake.calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.key).toBe(conversionKey(M, A1));
    expect(posts[0]!.body).toEqual({});
  });
  it("8c: an independent personal-task link neither blocks nor is replaced by the workspace conversion", async () => {
    const { repo, fake, created } = setup({ released: { [A1]: true }, personal: { [A1]: "my-task" } });
    expect((await repo.taskLinks(M, A1)).map((link) => [link.personal, link.task?.id])).toEqual([[true, "my-task"]]);
    const result = await repo.convert(M, [A1]);
    expect(result[0]).toMatchObject({ status: "converted", link: { personal: false, task: { id: `task-${A1}` } } });
    expect(created).toEqual([A1]);
    expect(fake.calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/tasks"))).toEqual([]);
    expect((await repo.taskLinks(M, A1)).map((link) => link.personal)).toEqual([true, false]);
    expect((await repo.convert(M, [A1]))[0]!.status).toBe("already");
  });

  it("8c: when the server answers with a link another client created meanwhile, that link is returned and nothing is created here", async () => {
    const { repo, created } = setup({ released: { [A1]: true }, racing: { [A1]: { id: "l-other", taskId: "task-other" } } });
    const result = await repo.convert(M, [A1]);
    expect(result[0]).toMatchObject({ status: "converted", link: { linkId: "l-other", task: { id: "task-other" } } });
    expect(created).toEqual([]);
  });

  it("an unreleased item is reported not-released without a POST", async () => {
    const { repo, fake } = setup({ released: { [A1]: false } });
    const [result] = await repo.convert(M, [A1]);
    expect(result).toMatchObject({ status: "failed", error: { reason: "not-released" } });
    expect(result!.error).toBeInstanceOf(Sh4bError);
    expect(fake.writes()).toEqual([]);
  });
  it("partial failure gives per-item results; retrying only the failed ones never re-creates the succeeded", async () => {
    const world: World = { released: { [A1]: true, [A2]: true, [A3]: false }, failPost: { [A2]: 403 } };
    const { repo, fake, created } = setup(world);
    const first = await repo.convert(M, [A1, A2, A3]);
    expect(first.map((r) => [r.actionId, r.status])).toEqual([
      [A1, "converted"],
      [A2, "failed"],
      [A3, "failed"],
    ]);
    expect(first[1]!.error).toMatchObject({ kind: "forbidden" });
    delete world.failPost![A2];
    const retry = await repo.convert(M, [A2, A3]);
    expect(retry.map((r) => [r.actionId, r.status])).toEqual([
      [A2, "converted"],
      [A3, "failed"],
    ]);
    expect(created).toEqual([A1, A2]);
    expect(fake.calls.filter((c) => c.method === "POST" && c.path.includes(A1))).toHaveLength(1);
  });
  it("a 429 stops the batch: the rest is reported not-attempted", async () => {
    const { repo } = setup({ released: { [A1]: true, [A2]: true }, failPost: { [A1]: 429 } });
    const results = await repo.convert(M, [A1, A2]);
    expect(results.map((r) => r.status)).toEqual(["failed", "not-attempted"]);
    expect(results[0]!.error).toMatchObject({ kind: "rate-limited" });
  });
  it("a repeated action id in one batch is sent once", async () => {
    const { repo, created } = setup({ released: { [A1]: true } });
    const results = await repo.convert(M, [A1, A1]);
    expect(results).toHaveLength(1);
    expect(created).toEqual([A1]);
  });
});
