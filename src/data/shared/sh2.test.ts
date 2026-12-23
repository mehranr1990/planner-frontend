import { describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import type { SharedContext } from "./context";
import { mapped } from "../api/api-messaging-repository";
import { createApiSh2 } from "./sh2";

type Call = { method: string; path: string; init: { query?: Record<string, unknown>; path?: Record<string, string> } };

const C1 = "11111111-1111-4111-8111-111111111111";
const M1 = "22222222-2222-4222-8222-222222222222";
const MINE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function harness(handler: (call: Call) => unknown) {
  const calls: Call[] = [];
  const request = vi.fn(async (method: string, path: string, init: Call["init"] = {}) => {
    const call = { method, path, init };
    calls.push(call);
    const reply = handler(call);
    if (reply instanceof Error) throw reply;
    return { data: reply };
  });
  const context = {
    client: { request } as unknown as SharedContext["client"],
    api: { request } as unknown as SharedContext["api"],
    me: { id: "act-me", name: "Me", initials: "M" },
    mapped,
    allPages: (async () => []) as unknown as SharedContext["allPages"],
    workspaceName: async () => "Alpha",
    work: {} as SharedContext["work"],
  } satisfies SharedContext;
  return { calls, repo: createApiSh2(context) };
}

const base = (call: Call): unknown => {
  if (call.path === "/api/v1/conversations/{id}/members")
    return {
      items: [
        { id: MINE, actorId: "act-me", displayName: "Me", state: "ACTIVE" },
        { id: OTHER, actorId: "act-o", displayName: "Omid", state: "ACTIVE" },
        { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", actorId: "act-x", displayName: "Gone", state: "LEFT" },
      ],
      nextCursor: null,
      hasMore: false,
    };
  if (call.path === "/api/v1/conversations/{id}/access/me") return { accessId: MINE, actorId: "act-me" };
  if (call.path === "/api/v1/conversations/{id}") return { kind: "PRIVATE_GROUP", title: "Crew", sourceId: null };
  return undefined;
};

const message = (id: string, memberId: string, text: string, state = "VISIBLE") => ({
  id,
  conversationId: C1,
  sequence: "1",
  kind: "TEXT",
  state,
  revision: 1,
  memberId,
  createdAt: "2026-12-01T10:00:00.000Z",
  replyToId: null,
  threadId: null,
  content: state === "VISIBLE" ? { text, sourceId: null, sourceConversationId: null, sourceMemberId: null } : null,
  reactions: [],
  mentions: [],
  pinned: false,
});

describe("SH-2 adapter", () => {
  it("search sends only the filters that are set, with the cursor, and resolves authors per conversation", async () => {
    const { calls, repo } = harness((call) => {
      if (call.path === "/api/v1/messaging/search") return { items: [{ conversationId: C1, conversationTitle: null, kind: "PRIVATE_GROUP", message: message(M1, OTHER, "hello omid") }], nextCursor: "abc" };
      return base(call);
    });
    const page = await repo.searchPage({ q: "hello", conversationId: C1, fromMemberId: OTHER, has: "link", after: "2026-12-01", before: "2026-12-05", cursor: "prev" });
    const search = calls.find((call) => call.path === "/api/v1/messaging/search")!;
    expect(search.method).toBe("get");
    expect(search.init.query).toEqual({ q: "hello", limit: 25, cursor: "prev", conversationId: C1, fromMemberId: OTHER, has: "link", after: "2026-12-01", before: "2026-12-05" });
    expect(page.nextCursor).toBe("abc");
    expect(page.items[0]).toMatchObject({ messageId: M1, text: "hello omid", authorName: "Omid", mine: false, conversationTitle: "Crew", kind: "group" });

    await repo.searchPage({ q: "hello" });
    expect(calls.filter((call) => call.path === "/api/v1/messaging/search").at(-1)!.init.query).toEqual({ q: "hello", limit: 25 });
  });

  it("a hit that is not VISIBLE carries no text", async () => {
    const { repo } = harness((call) => {
      if (call.path === "/api/v1/messaging/search") return { items: [{ conversationId: C1, conversationTitle: "Crew", kind: "PRIVATE_GROUP", message: message(M1, MINE, "secret", "DELETED") }], nextCursor: null };
      return base(call);
    });
    const page = await repo.searchPage({ q: "secret" });
    expect(page.items[0]).toMatchObject({ state: "DELETED", text: null, mine: true });
    expect(page.nextCursor).toBeNull();
  });

  it("maps SEARCH_SCOPE_TOO_LARGE, 429, 403 and 404 distinctly", async () => {
    const detail = (status: number, code: string) => new ApiHttpError(status, { error: { code, message: "x", requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4" } } as never, undefined);
    const run = (error: Error) => harness(() => error).repo.searchPage({ q: "ab" });
    await expect(run(detail(409, "SEARCH_SCOPE_TOO_LARGE"))).rejects.toMatchObject({ code: "too-large", message: "search-scope" });
    await expect(run(detail(429, "RATE_LIMITED"))).rejects.toMatchObject({ code: "unavailable", message: "rate-limited" });
    await expect(run(detail(403, "X"))).rejects.toMatchObject({ code: "forbidden" });
    await expect(run(detail(404, "X"))).rejects.toMatchObject({ code: "not-found" });
  });

  it("revisions read the exact paths and keep the server order", async () => {
    const { calls, repo } = harness((call) => {
      if (call.path.endsWith("/message-details/{messageId}/revisions")) return { items: [{ revision: 1, text: "v1", editedAt: "2026-12-01T10:01:00.000Z" }, { revision: 2, text: "v2", editedAt: "2026-12-01T10:02:00.000Z" }], nextCursor: null, hasMore: false };
      return { items: [{ revision: 1, caption: null, editedAt: "2026-12-01T10:01:00.000Z" }], nextCursor: "n", hasMore: true };
    });
    const text = await repo.messageRevisions(C1, M1);
    expect(calls[0]).toMatchObject({ method: "get", path: "/api/v1/conversations/{id}/message-details/{messageId}/revisions", init: { path: { id: C1, messageId: M1 } } });
    expect(text.items.map((r) => r.text)).toEqual(["v1", "v2"]);
    const media = await repo.mediaRevisions(C1, M1, "cur");
    expect(calls[1]).toMatchObject({ path: "/api/v1/conversations/{id}/media-messages/{messageId}/revisions", init: { path: { id: C1, messageId: M1 }, query: { cursor: "cur" } } });
    expect(media).toMatchObject({ items: [{ caption: null }], nextCursor: "n", hasMore: true });
  });

  it("media-search sends q and marks pinned and mentions-me from the server fields", async () => {
    const media = (id: string, patch: Record<string, unknown>) => ({
      id,
      conversationId: C1,
      sequence: "3",
      kind: "MEDIA",
      state: "VISIBLE",
      revision: 1,
      memberId: OTHER,
      createdAt: "2026-12-01T10:00:00.000Z",
      text: "report cap",
      attachments: [{ id: "att", conversationId: C1, messageId: id, kind: "FILE", filename: "report.pdf", mimeType: "application/pdf", status: "READY", expectedSize: 1, actualSize: 1, sha256: null, durationMs: null, revision: 1, createdAt: "2026-12-01T10:00:00.000Z", uploadExpiresAt: "2026-12-01T11:00:00.000Z" }],
      replyToId: null,
      threadId: null,
      sourceId: null,
      sourceConversationId: null,
      reactions: [],
      mentions: [],
      pinned: false,
      ...patch,
    });
    const { calls, repo } = harness((call) => {
      if (call.path.endsWith("/media-search")) return { items: [media("m1", { pinned: true }), media("m2", { mentions: [MINE] }), media("m3", { state: "DELETED", text: null })], nextCursor: "x", hasMore: false, changeCursor: "c" };
      return base(call);
    });
    const page = await repo.mediaSearch(C1, { q: "report" });
    expect(calls[0]).toMatchObject({ path: "/api/v1/conversations/{id}/media-search", init: { path: { id: C1 }, query: { q: "report", limit: 50 } } });
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((e) => [e.id, e.pinned, e.mentionsMe, e.authorName])).toEqual([
      ["m1", true, false, "Omid"],
      ["m2", false, true, "Omid"],
      ["m3", false, false, "Omid"],
    ]);
    expect(page.items[2]).toMatchObject({ text: null, attachments: [] });
  });

  it("the sender roster lists active members only, with mine marked", async () => {
    const { repo } = harness(base);
    expect(await repo.roster(C1)).toEqual([
      { memberId: MINE, name: "Me", you: true },
      { memberId: OTHER, name: "Omid", you: false },
    ]);
  });
});
