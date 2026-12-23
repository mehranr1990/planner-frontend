import { describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import type { SharedContext } from "./context";
import { createApiSh6, Sh6Error } from "./sh6";

type Call = { method: string; path: string; init: Record<string, unknown> };
type Reply = { data: unknown; etag?: string } | Error;

const A1 = "11111111-1111-4111-8111-111111111111";
const A2 = "22222222-2222-4222-8222-222222222222";
const err = (status: number) => new ApiHttpError(status, undefined, undefined);

function harness(handler: (call: Call) => Reply, work: Partial<SharedContext["work"]> = {}) {
  const calls: Call[] = [];
  const request = vi.fn(async (method: string, path: string, init: Record<string, unknown> = {}) => {
    const call = { method, path, init };
    calls.push(call);
    const reply = handler(call);
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const context = {
    client: { request } as unknown as SharedContext["client"],
    api: { request } as unknown as SharedContext["api"],
    me: { id: "u1", name: "Me", initials: "M" },
    mapped: (async (call: () => Promise<unknown>) => call()) as SharedContext["mapped"],
    allPages: (async (page: (cursor: string | undefined) => Promise<{ items: unknown[] }>) => (await page(undefined)).items) as SharedContext["allPages"],
    workspaceName: async () => "",
    work: {
      list: async () => ({ sources: [], unavailable: [] }),
      roster: async () => ({
        me: "act-me",
        members: [
          { actorId: "act-me", displayName: "Me", state: "ACTIVE" },
          { actorId: A1, displayName: "Ada", state: "ACTIVE" },
          { actorId: A2, displayName: "Gone", state: "LEFT" },
        ],
      }),
      capabilities: async () => ["conversation.create"],
      ...work,
    },
  } satisfies SharedContext;
  return { calls, repo: createApiSh6(context) };
}

describe("SH-6 adapter", () => {
  it("lists only active roster members other than me and takes the create hint from the workspace", async () => {
    const { repo } = harness(() => ({ data: {} }));
    const team = await repo.workspace({ kind: "team", workspaceId: "t1" });
    expect(team.canCreate).toBe(true);
    expect(team.roster).toEqual([{ actorId: A1, name: "Ada" }]);
  });

  it("project create hint follows the Owner/Admin role", async () => {
    const asRole = (role: string | null) => harness(() => ({ data: { role, actorId: "act-me", capabilities: [] } })).repo.workspace({ kind: "project", workspaceId: "p1" });
    expect((await asRole("ADMIN")).canCreate).toBe(true);
    expect((await asRole("MANAGER")).canCreate).toBe(false);
    expect((await asRole(null)).canCreate).toBe(false);
  });

  it("creates a channel with roster actor ids, an Idempotency-Key and one stable id per operation", async () => {
    let attempt = 0;
    const { repo, calls } = harness(() => {
      attempt++;
      return attempt === 1 ? err(503) : { data: { id: "c1" } };
    });
    const input = { source: { kind: "project" as const, workspaceId: "p1" }, title: "  Launch  ", actorIds: [A1], clientOpId: "op-1" };
    await expect(repo.createChannel(input)).rejects.toMatchObject({ reason: "unavailable" });
    expect(await repo.createChannel(input)).toEqual({ id: "c1", invited: 1 });
    const [first, retry] = calls;
    expect(first).toMatchObject({ method: "post", path: "/api/v1/conversations" });
    expect(retry?.init.body).toEqual(first?.init.body);
    expect(retry?.init.header).toEqual(first?.init.header);
    expect(first?.init.body).toMatchObject({ kind: "PROJECT", title: "Launch", sourceId: "p1", participants: [], participantActorIds: [A1] });
    expect(typeof (first?.init.header as { "Idempotency-Key": string })["Idempotency-Key"]).toBe("string");
    // A new operation is a new channel.
    await repo.createChannel({ ...input, clientOpId: "op-2" });
    expect((calls[2]?.init.body as { id: string }).id).not.toBe((first?.init.body as { id: string }).id);
  });

  it("refuses an empty title or duplicate roster ids locally", async () => {
    const { repo, calls } = harness(() => ({ data: {} }));
    const base = { source: { kind: "team" as const, workspaceId: "t1" }, actorIds: [], clientOpId: "x" };
    await expect(repo.createChannel({ ...base, title: " " })).rejects.toMatchObject({ reason: "invalid" });
    await expect(repo.createChannel({ ...base, title: "a", actorIds: [A1, A1] })).rejects.toBeInstanceOf(Sh6Error);
    expect(calls).toHaveLength(0);
  });

  it.each([
    [403, "forbidden"],
    [404, "not-found"],
    [409, "conflict"],
    [422, "invalid"],
    [429, "rate-limited"],
  ])("maps a %i create refusal to %s", async (status, reason) => {
    const { repo } = harness(() => err(status));
    await expect(repo.createChannel({ source: { kind: "company", workspaceId: "c" }, title: "a", actorIds: [], clientOpId: "k" })).rejects.toMatchObject({ reason });
  });

  it("invites by actorId (never userId) with If-Match from the conversation ETag and an Idempotency-Key", async () => {
    const { repo, calls } = harness(({ method, path }) =>
      method === "get" ? { data: { revision: 4 }, etag: '"4"' } : path.endsWith("/invitations") ? { data: { id: "inv1", state: "PENDING" } } : err(500),
    );
    expect(await repo.invite("c1", A1)).toEqual({ id: "inv1", state: "PENDING" });
    const post = calls.find((call) => call.method === "post");
    expect(post?.path).toBe("/api/v1/conversations/{id}/invitations");
    expect(post?.init.header).toMatchObject({ "If-Match": '"4"' });
    expect(post?.init.body).toMatchObject({ actorId: A1 });
    expect(post?.init.body).not.toHaveProperty("userId");
  });

  it("re-reads once on a stale revision and replays the same invitation id and key", async () => {
    let tag = 3;
    let posts = 0;
    const { repo, calls } = harness(({ method }) => {
      if (method === "get") return { data: { revision: tag }, etag: `"${tag}"` };
      posts++;
      if (posts === 1) {
        tag = 4;
        return err(409);
      }
      return { data: { id: "inv1", state: "PENDING" } };
    });
    await repo.invite("c1", A1);
    const [a, b] = calls.filter((call) => call.method === "post");
    expect(a?.init.body).toEqual(b?.init.body);
    expect((a?.init.header as Record<string, string>)["Idempotency-Key"]).toBe((b?.init.header as Record<string, string>)["Idempotency-Key"]);
    expect((b?.init.header as Record<string, string>)["If-Match"]).toBe('"4"');
  });

  it("offers only roster people who are not in the channel and counts pending invitations", async () => {
    const { repo } = harness(({ path }) => {
      if (path.endsWith("/members")) return { data: { items: [{ actorId: A1, state: "ACTIVE" }] } };
      return { data: { items: [{ id: "i1" }, { id: "i2" }] } };
    });
    expect(await repo.invitable("c1", { kind: "team", workspaceId: "t1" })).toEqual({ candidates: [], pending: 2 });
  });

  it("shows a refused invite (not admin, blocked, not on the roster) as a refusal, not as sent", async () => {
    const { repo } = harness(({ method }) => (method === "get" ? { data: { revision: 1 }, etag: '"1"' } : err(403)));
    await expect(repo.invite("c1", A1)).rejects.toMatchObject({ reason: "forbidden" });
  });

  it("maps a duplicate pending invitation (409 INVITATION_ALREADY_PENDING) to its own refusal", async () => {
    const { toSh6Error } = await import("./sh6");
    const dup = new ApiHttpError(409, { error: { code: "CONFLICT", message: "x", details: [{ path: "", code: "INVITATION_ALREADY_PENDING" }], requestId: "r" } } as never, "r");
    expect(toSh6Error(dup)).toMatchObject({ reason: "already-pending" });
    expect(toSh6Error(new ApiHttpError(409, undefined, undefined))).toMatchObject({ reason: "conflict" });
  });
});
