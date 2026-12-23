import { describe, expect, it } from "vitest";
import { createApiMessaging } from "../api/api-messaging-repository";
import { err, fakeApi, json, type FakeCall } from "../api/test-support";

/*
 * SH-3 contract fakes for the two message flows it completes: threads (text feed + media feed, cursor paging,
 * refusals) and the composer's attachment creation (create → complete; a refused completion is cancelled and
 * reported, never shown as sent). Not live evidence.
 */

const CV = "c1";
const USER = { id: "u1", name: "Mehran Raeeszade" };
const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
const ROW = { id: CV, kind: "PRIVATE_GROUP", sourceId: null, title: "Group", revision: 3, writable: true, createdAt: iso(100), lastMessage: null, unreadCount: 0, muted: false, lastActivityAt: iso(1), updatedAt: iso(1) };
const MEMBERS = [
  { displayName: "Mehran", id: "mb1", conversationId: CV, actorId: "a1", role: "ADMIN", state: "ACTIVE", generation: 1, revision: 4, historyAfter: null, joinedAt: iso(100) },
  { displayName: "Sara Karimi", id: "mb2", conversationId: CV, actorId: "a2", role: "MEMBER", state: "ACTIVE", generation: 1, revision: 2, historyAfter: null, joinedAt: iso(90) },
];
const ME = { accessId: "mb1", actorId: "a1", role: "ADMIN", generation: 1, capabilities: ["message.read", "message.send"] };
const base = (id: string, sequence: string, memberId: string, over: Record<string, unknown> = {}) => ({
  id,
  conversationId: CV,
  sequence,
  kind: "TEXT",
  state: "VISIBLE",
  revision: 1,
  memberId,
  createdAt: iso(2),
  replyToId: null,
  threadId: null,
  reactions: [],
  mentions: [],
  pinned: false,
  ...over,
});
const text = (id: string, sequence: string, memberId: string, over: Record<string, unknown> = {}) => ({ ...base(id, sequence, memberId, over), content: { text: `text ${id}`, sourceId: null, sourceConversationId: null, sourceMemberId: null } });
const media = (id: string, sequence: string, memberId: string, over: Record<string, unknown> = {}) => ({ ...base(id, sequence, memberId, over), text: `text ${id}`, attachments: [], sourceId: null, sourceConversationId: null });
const FILE = { id: "f1", conversationId: CV, messageId: "r2", kind: "FILE", filename: "plan.pdf", mimeType: "application/pdf", status: "READY", expectedSize: 3, actualSize: 3, sha256: "h", durationMs: null, revision: 1, createdAt: iso(1), uploadExpiresAt: iso(0) };

function conversationApi(extra: (call: FakeCall, parts: string[]) => Response | null) {
  return fakeApi((call, parts) => {
    const answer = extra(call, parts);
    if (answer) return answer;
    if (call.method !== "GET") return json({ resourceId: "x9", revision: 1 }, 201);
    if (parts[0] !== "conversations") return json({ items: [], nextCursor: null, hasMore: false });
    const tail = parts.slice(2).join("/");
    if (tail === "") return json(ROW, 200, '"cv-3"');
    if (tail === "access/me") return json(ME);
    if (tail === "members") return json({ items: MEMBERS, nextCursor: null });
    if (tail === "message-policy") return json({ revision: 1, authorDelete: false });
    if (tail.startsWith("media-messages/") && tail.endsWith("/download")) return new Response(new Blob(["PDF"]), { status: 200 });
    return err(404);
  });
}

describe("SH-3 threads and media threads", () => {
  const textFeed = [text("p1", "1", "mb2"), text("r1", "2", "mb1", { threadId: "p1", replyToId: "p1" })];
  const mediaPageOne = [media("p1", "1", "mb2"), media("r1", "2", "mb1", { threadId: "p1", replyToId: "p1" })];
  const mediaPageTwo = [{ ...media("r2", "3", "mb2", { kind: "MEDIA", threadId: "p1", replyToId: "p1", text: null }), attachments: [FILE] }];

  it("reads both feeds to the end (cursor paging), merges by id, keeps media replies with their files, in sequence order", async () => {
    const api = conversationApi((call, parts) => {
      const tail = parts.slice(2).join("/");
      if (tail === "threads/p1") return json({ items: textFeed, nextCursor: "t", hasMore: false, changeCursor: "c" });
      if (tail === "media-threads/p1") return call.query.cursor ? json({ items: mediaPageTwo, nextCursor: "m2", hasMore: false, changeCursor: "c" }) : json({ items: mediaPageOne, nextCursor: "m1", hasMore: true, changeCursor: "c" });
      return null;
    });
    const thread = await createApiMessaging(api.client, USER).messages.thread(CV, "p1");
    expect(thread.parent).toMatchObject({ id: "p1", author: { name: "Sara Karimi" } });
    expect(thread.replies.map((reply) => reply.id)).toEqual(["r1", "r2"]);
    expect(thread.replies[1]?.attachments).toMatchObject([{ id: "f1", kind: "file", name: "plan.pdf" }]);
    const feeds = api.calls.filter((call) => /threads\//.test(call.path)).map((call) => `${call.path}${call.query.cursor ? "?cursor=" + call.query.cursor : ""}`);
    expect(feeds).toEqual(expect.arrayContaining([`/conversations/${CV}/threads/p1`, `/conversations/${CV}/media-threads/p1`, `/conversations/${CV}/media-threads/p1?cursor=m1`]));
    expect(api.writes()).toEqual([]);
  });

  it("a parent the caller cannot read is refused (404/403 mapped), never filled from cache", async () => {
    const denied = conversationApi((_call, parts) => (/threads\//.test(parts.join("/")) ? err(404) : null));
    await expect(createApiMessaging(denied.client, USER).messages.thread(CV, "p1")).rejects.toMatchObject({ code: "not-found" });
    const forbidden = conversationApi((_call, parts) => (/threads\//.test(parts.join("/")) ? err(403) : null));
    await expect(createApiMessaging(forbidden.client, USER).messages.thread(CV, "p1")).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("SH-3 attachment creation (composer: create → complete)", () => {
  const stage = async (repo: ReturnType<typeof createApiMessaging>) =>
    repo.messages.upload({ name: "notes.txt", bytes: 3, mime: "text/plain", kind: "file", url: URL.createObjectURL(new Blob(["abc"], { type: "text/plain" })) });
  const created = { ...FILE, id: "f9", status: "INITIATED", messageId: null, revision: 5, filename: "notes.txt", mimeType: "text/plain" };

  it("create sends id, filename, expectedSize, sha256, kind and mime with an Idempotency-Key; READY completion posts the media message", async () => {
    const api = conversationApi((call, parts) => {
      if (call.method === "POST" && parts[2] === "attachments" && parts.length === 3) return json(created, 201);
      if (call.method === "POST" && parts[4] === "complete") return json({ ...created, status: "READY" }, 201);
      if (call.method === "POST" && parts[2] === "media-messages") return json({ ...media("r9", "9", "mb1"), kind: "MEDIA", attachments: [{ ...created, status: "READY" }] }, 201);
      if (call.method === "GET" && parts[2] === "media-messages" && parts[3] === "r9") return json({ ...media("r9", "9", "mb1"), kind: "MEDIA", attachments: [{ ...created, status: "READY" }] });
      return null;
    });
    const repo = createApiMessaging(api.client, USER);
    await repo.messages.send(CV, { clientOpId: "op-1", body: "see", attachments: [await stage(repo)] });
    const writes = api.calls.filter((call) => call.method === "POST");
    expect(writes.map((call) => call.path)).toEqual([`/conversations/${CV}/attachments`, `/conversations/${CV}/attachments/f9/complete`, `/conversations/${CV}/media-messages`]);
    expect(writes[0]?.key).toMatch(/\S/);
    expect(writes[0]?.body).toMatchObject({ filename: "notes.txt", expectedSize: 3, kind: "FILE", mimeType: "text/plain", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it("scanner / policy refusal of the completion (403): the upload is cancelled with If-Match, no message is posted, the error is a policy error", async () => {
    const api = conversationApi((call, parts) => {
      if (call.method === "POST" && parts[2] === "attachments" && parts.length === 3) return json(created, 201);
      if (call.method === "POST" && parts[4] === "complete") return err(403, "FORBIDDEN");
      if (call.method === "POST" && parts[4] === "cancel") return json({ ...created, status: "DELETED", revision: 6 }, 200);
      return null;
    });
    const repo = createApiMessaging(api.client, USER);
    await expect(repo.messages.send(CV, { clientOpId: "op-2", body: "see", attachments: [await stage(repo)] })).rejects.toMatchObject({ code: "policy", message: "attachment-blocked" });
    const writes = api.calls.filter((call) => call.method === "POST").map((call) => [call.path, call.ifMatch]);
    expect(writes).toEqual([
      [`/conversations/${CV}/attachments`, null],
      [`/conversations/${CV}/attachments/f9/complete`, null],
      [`/conversations/${CV}/attachments/f9/cancel`, '"5"'],
    ]);
  });

  it("the create itself refused 403 (scanner disabled, ADR 0068): nothing to cancel, policy error, no message", async () => {
    const api = conversationApi((call, parts) => (call.method === "POST" && parts[2] === "attachments" && parts.length === 3 ? err(403, "FORBIDDEN") : null));
    const repo = createApiMessaging(api.client, USER);
    await expect(repo.messages.send(CV, { clientOpId: "op-4", body: "see", attachments: [await stage(repo)] })).rejects.toMatchObject({ code: "policy", message: "attachment-blocked" });
    expect(api.calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual([`/conversations/${CV}/attachments`]);
  });

  it("a completion that answers REJECTED is also cancelled and never READY; a failing cancel does not hide the refusal", async () => {
    const api = conversationApi((call, parts) => {
      if (call.method === "POST" && parts[2] === "attachments" && parts.length === 3) return json(created, 201);
      if (call.method === "POST" && parts[4] === "complete") return json({ ...created, status: "REJECTED" }, 201);
      if (call.method === "POST" && parts[4] === "cancel") return err(500);
      return null;
    });
    const repo = createApiMessaging(api.client, USER);
    await expect(repo.messages.send(CV, { clientOpId: "op-3", body: "", attachments: [await stage(repo)] })).rejects.toMatchObject({ code: "policy", message: "attachment-blocked" });
    expect(api.calls.some((call) => call.path.endsWith("/media-messages"))).toBe(false);
  });

  it("existing limits are untouched: an unaccepted type is refused before any request", async () => {
    const api = conversationApi(() => null);
    const repo = createApiMessaging(api.client, USER);
    await expect(repo.messages.upload({ name: "a.exe", bytes: 3, mime: "application/x-msdownload", kind: "file", url: "blob:x" })).rejects.toMatchObject({ code: "invalid" });
    await expect(repo.messages.upload({ name: "a.webm", bytes: 3, mime: "audio/webm", kind: "voice", url: "blob:x" })).rejects.toMatchObject({ code: "invalid" });
    expect(api.calls).toEqual([]);
  });
});
