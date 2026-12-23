import { describe, expect, it } from "vitest";
import { createApiMessaging } from "./api-messaging-repository";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* Contract fakes for the Messaging subset of the 860-op contract: no mock data, no simulated events. */

const CV = "c1";
const USER = { id: "u1", name: "Mehran Raeeszade" };
const NOW = Date.now();
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();
const row = (over: Record<string, unknown> = {}) => ({
  id: CV,
  kind: "TEAM",
  sourceId: "t1",
  title: "general",
  revision: 3,
  writable: true,
  createdAt: iso(100),
  lastMessage: { id: "x2", memberId: "mb2", kind: "TEXT", text: "Hi", createdAt: iso(1) },
  unreadCount: 2,
  muted: false,
  lastActivityAt: iso(1),
  updatedAt: iso(1),
  ...over,
});
const MEMBERS = [
  { displayName: "Mehran", id: "mb1", conversationId: CV, actorId: "a1", role: "ADMIN", state: "ACTIVE", generation: 1, revision: 4, historyAfter: null, joinedAt: iso(100) },
  { displayName: "Sara Karimi", id: "mb2", conversationId: CV, actorId: "a2", role: "MEMBER", state: "ACTIVE", generation: 1, revision: 2, historyAfter: null, joinedAt: iso(90) },
];
const ME = { accessId: "mb1", actorId: "a1", role: "ADMIN", generation: 1, capabilities: ["message.read", "message.send", "membership.manage", "conversation.rename"] };
const item = (id: string, sequence: string, memberId: string, hoursAgo: number, over: Record<string, unknown> = {}) => ({
  id,
  conversationId: CV,
  sequence,
  kind: "TEXT",
  state: "VISIBLE",
  revision: 1,
  memberId,
  createdAt: iso(hoursAgo),
  replyToId: null,
  threadId: null,
  content: { text: `text ${id}`, sourceId: null, sourceConversationId: null, sourceMemberId: null },
  reactions: [],
  mentions: [],
  pinned: false,
  ...over,
});
const TIMELINE = [item("x1", "1", "mb1", 50), item("x3", "3", "mb1", 2), item("x2", "2", "mb2", 1, { mentions: ["mb1"] }), item("x4", "4", "mb2", 1, { state: "HIDDEN" })];

const ATTACHMENT = { id: "f1", conversationId: CV, messageId: "x5", kind: "IMAGE", filename: "plan.png", mimeType: "image/png", status: "READY", expectedSize: 3, actualSize: 3, sha256: "h", durationMs: null, revision: 1, createdAt: iso(1), uploadExpiresAt: iso(0) };
const MEDIA_TIMELINE = [
  ...TIMELINE.map(({ content, ...rest }) => ({ ...rest, text: content.text, attachments: [], sourceId: null, sourceConversationId: null })),
  { ...item("x5", "5", "mb2", 1), kind: "MEDIA", text: null, attachments: [ATTACHMENT], sourceId: null, sourceConversationId: null },
];

function messagingApi(extra: (call: FakeCall, parts: string[]) => Response | null = () => null) {
  return fakeApi((call, parts) => {
    const answer = extra(call, parts);
    if (answer) return answer;
    if (call.method !== "GET") return json({ resourceId: "x9", revision: 1 }, 201);
    if (parts[0] === "teams") return json({ id: "t1", title: "Design Team" });
    if (parts[0] === "messaging") return json({ items: [], nextCursor: null, hasMore: false });
    if (parts[0] !== "conversations") return err(404);
    if (parts.length === 1) return json({ items: [row(), row({ id: "c2", kind: "DM", sourceId: null, title: null, lastMessage: null, unreadCount: 1, lastActivityAt: iso(5) })], nextCursor: null });
    if (parts[1] === "zz") return err(404);
    const tail = parts.slice(2).join("/");
    if (tail === "") return json(row(), 200, '"cv-3"');
    if (tail === "access/me") return json(parts[1] === "c2" ? { ...ME, accessId: "dm1" } : ME);
    if (tail === "members") return json({ items: parts[1] === "c2" ? [{ ...MEMBERS[0], id: "dm1" }, { ...MEMBERS[1], id: "dm2", displayName: "Ali" }] : MEMBERS, nextCursor: null });
    if (tail === "message-policy") return json({ revision: 1, authorDelete: false });
    if (tail === "media-timeline") return json({ items: MEDIA_TIMELINE, nextCursor: null, hasMore: false, changeCursor: "c" });
    if (tail.startsWith("media-messages/") && tail.endsWith("/download")) return new Response(new Blob(["PNG"], { type: "image/png" }), { status: 200, headers: { "Content-Type": "application/octet-stream" } });
    if (tail.startsWith("media-messages/")) return json(MEDIA_TIMELINE.find((entry) => entry.id === parts[3]));
    if (tail === "contact-block") return json({ id: parts[1] === "c2" ? "b1" : null, conversationId: parts[1], active: parts[1] === "c2", revision: 3 }, 200, '"blk-3"');
    if (tail === "timeline" || tail === "pins") return json({ items: tail === "pins" ? [] : TIMELINE, nextCursor: null, hasMore: false, changeCursor: "c" });
    if (tail === "progress") return json({ deliveredThrough: "2", readThrough: "1", shareReceipts: false, revision: 1 });
    if (tail === "mentions") return json({ items: parts[1] === CV ? TIMELINE.filter((entry) => (entry.mentions as string[]).includes("mb1")) : [], nextCursor: null, hasMore: false, changeCursor: "c" });
    if (tail === "messages/x1/receipts") return json({ messageId: "x1", sharing: false, deliveredCount: null, readCount: null });
    if (tail === "messages/x3/receipts") return json({ messageId: "x3", sharing: true, deliveredCount: 1, readCount: 1 });
    if (tail.startsWith("message-details/")) return json(TIMELINE.find((entry) => entry.id === parts[3]) ?? item("x9", "9", "mb1", 0));
    if (tail === "notification-settings") return json({ mode: "ALL", quietStart: null, quietEnd: null, mentionQuiet: false, revision: 7 });
    if (tail === "settings") return json(SETTINGS);
    return err(404);
  });
}

/** Conversation settings as served: nothing set yet (server defaults apply). */
const SETTINGS = { conversationId: CV, linkPreviews: null, newcomerHistory: null, membersCanPin: null, revision: 1, canManage: true, me: { archived: false, hidden: false, linkPreviews: null, collapseBlocked: false, revision: 1 } };

describe("live Messaging repository", () => {
  it("lists conversations from the summary API: names, workspace, unread, unread mentions after my read-through, newest first", async () => {
    const api = messagingApi();
    const repo = createApiMessaging(api.client, USER);
    const list = await repo.conversations.list("all");
    expect(list.map((entry) => [entry.id, entry.kind, entry.title, entry.unread, entry.mentions])).toEqual([
      [CV, "channel", "general", 2, 1],
      ["c2", "direct", "Ali", 1, 0],
    ]);
    expect(list[0].source).toEqual({ kind: "team", workspaceId: "t1", name: "Design Team" });
    expect(list[0].lastMessage).toMatchObject({ author: "Sara Karimi", mine: false, preview: "Hi", kind: "text" });
    expect(await repo.conversations.unreadCount()).toBe(3);
    expect((await repo.channels.list("t1")).map((entry) => entry.id)).toEqual([CV]);
    expect(await repo.conversations.workspaceMentions("t1")).toBe(1);
    expect(await repo.conversations.workspaceMentions("t9")).toBe(0);
    expect(api.writes()).toEqual([]);
  });

  it("detail: rights from access/me, presence hidden, no receipts; not-found for hidden conversations", async () => {
    const repo = createApiMessaging(messagingApi().client, USER);
    const detail = await repo.conversations.get(CV);
    expect(detail).toMatchObject({ access: "member", myRole: "admin", canPost: true, canManage: true, memberCount: 2, threadUnread: 0, policy: null });
    await expect(repo.conversations.get("zz")).resolves.toEqual({ access: "not-found" });
    // SEC-3: unset settings read back as the server defaults, never as invented values.
    expect(detail).toMatchObject({ linkPreviews: false, newcomerHistory: "from-join", collapseBlocked: false, canPin: true, managedSettings: { linkPreviews: false, membersCanPin: true } });
    const people = await repo.conversations.participants(CV);
    expect(people.map((person) => [person.id, person.you])).toEqual([
      ["u1", true],
      ["a2", false],
    ]);
  });

  it("page: sequence order, hidden items left out, unread from readThrough, 48 h window, author-delete policy, server receipts on my messages", async () => {
    const repo = createApiMessaging(messagingApi().client, USER);
    const page = await repo.messages.page(CV);
    expect(page.items.map((message) => message.id)).toEqual(["x1", "x2", "x3", "x5"]);
    expect(page.firstUnreadId).toBe("x2");
    expect(page.unreadCount).toBe(2);
    const [old, theirs, recent] = page.items;
    expect(old.can.editHoursLeft).toBeNull();
    expect(old.can.deleteForEveryone).toEqual({ allowed: false, reason: "window" });
    expect(recent.can.editHoursLeft).toBe(46);
    expect(recent.can.deleteForEveryone).toEqual({ allowed: false, reason: "policy" });
    expect(theirs).toMatchObject({ mine: false, mentionsMe: true, author: { id: "a2", name: "Sara Karimi" }, receipt: null });
    expect(recent.author).toEqual({ id: "u1", name: "Mehran Raeeszade", initials: "MR" });
    // x1: receipts not shared → none; x3 in a channel: delivered (no "seen" outside direct conversations).
    expect([old.receipt, recent.receipt]).toEqual([null, "delivered"]);
  });

  it("commands: compose with mentions as member ids, edit / react / pin by remembered conversation, mute, rename, leave", async () => {
    const api = messagingApi();
    const repo = createApiMessaging(api.client, USER);
    await repo.messages.page(CV);
    const sent = await repo.messages.send(CV, { clientOpId: "op-1", body: "Hi @[Sara](a2)", replyToId: "x2" });
    expect(sent.id).toBe("x9");
    await repo.messages.edit("x3", "fixed");
    await repo.messages.react("x2", "👍");
    await repo.messages.pin("x2", true);
    await repo.conversations.mute(CV, true);
    await repo.conversations.rename(CV, " Renamed ");
    await repo.conversations.leave(CV);
    const writes = api.calls.filter((call) => call.method !== "GET");
    expect(writes.map((call) => [call.method, call.path, call.ifMatch])).toEqual([
      ["POST", `/conversations/${CV}/advanced-actions`, null],
      // edit / pin are conditional on the message revision (contract If-Match); compose / reaction are not.
      ["POST", `/conversations/${CV}/advanced-actions`, '"1"'],
      ["POST", `/conversations/${CV}/advanced-actions`, null],
      ["POST", `/conversations/${CV}/advanced-actions`, '"1"'],
      ["PATCH", `/conversations/${CV}/notification-settings`, '"7"'],
      ["PATCH", `/conversations/${CV}`, '"cv-3"'],
      ["POST", `/conversations/${CV}/leave`, '"4"'],
    ]);
    expect(writes[0].key).toBe("op-1");
    expect(writes[0].body).toMatchObject({ action: "compose", text: "Hi @[Sara](a2)", replyToId: "x2", mentions: ["mb2"] });
    expect(writes.slice(1, 4).map((call) => call.body)).toEqual([
      { action: "edit", messageId: "x3", text: "fixed" },
      { action: "reaction", messageId: "x2", emoji: "👍", active: true },
      { action: "pin", messageId: "x2", active: true },
    ]);
    expect(writes[4].body).toEqual({ mode: "MUTED", quietStart: null, quietEnd: null, mentionQuiet: false });
    expect(writes[5].body).toEqual({ title: "Renamed" });
    await expect(repo.messages.edit("unknown", "x")).rejects.toMatchObject({ code: "not-found" });
  });

  it("SH-C2: a stripped 403 on edit is 'window closed' only when the server's createdAt is past the 48 h window", async () => {
    const api = messagingApi((call) => (call.method === "POST" && call.body.action === "edit" ? err(403, "FORBIDDEN") : null));
    const repo = createApiMessaging(api.client, USER);
    await repo.messages.page(CV);
    await expect(repo.messages.edit("x1", "late")).rejects.toMatchObject({ code: "window-expired" });
    await expect(repo.messages.edit("x3", "recent")).rejects.toMatchObject({ code: "forbidden" });
    expect(api.calls.filter((call) => call.path.includes("message-details/")).length).toBeGreaterThanOrEqual(2);
  });

  it("media: READY attachments downloaded once; upload stages bytes and send posts create → complete → media message; forward and block", async () => {
    const api = messagingApi((call, parts) => {
      if (call.method === "POST" && parts[2] === "attachments" && parts.length === 3) return json({ ...ATTACHMENT, id: "f9", status: "INITIATED", messageId: null }, 201);
      if (call.method === "POST" && parts[4] === "complete") return json({ ...ATTACHMENT, id: "f9", messageId: null }, 201);
      if (call.method === "POST" && parts[2] === "media-messages") return json({ ...MEDIA_TIMELINE[4], id: "x5" }, 201);
      return null;
    });
    const repo = createApiMessaging(api.client, USER);
    const page = await repo.messages.page(CV);
    const media = page.items.find((message) => message.id === "x5")!;
    expect(media.attachments).toMatchObject([{ id: "f1", kind: "image", name: "plan.png", bytes: 3, mime: "image/png" }]);
    expect(media.attachments[0].url).toMatch(/^blob:/);
    expect((await repo.messages.media(CV)).map((entry) => entry.attachment.id)).toEqual(["f1"]);
    await expect(repo.messages.upload({ name: "a.webm", bytes: 3, mime: "audio/webm", kind: "voice", url: "blob:x" })).rejects.toMatchObject({ code: "invalid" });
    const source = URL.createObjectURL(new Blob(["PNG"], { type: "image/png" }));
    const staged = await repo.messages.upload({ name: "plan.png", bytes: 3, mime: "image/png", kind: "image", url: source });
    await repo.messages.send(CV, { clientOpId: "op-2", body: "look", attachments: [staged] });
    await repo.messages.forward("x5", "c2", "op-3");
    await repo.messages.forward("x2", "c2", "op-4");
    await repo.settings.block("a2").catch((error: unknown) => error);
    await repo.settings.unblock("a2");
    const writes = api.calls.filter((call) => call.method !== "GET");
    expect(writes.map((call) => [call.path, call.key])).toEqual([
      ["/conversations/c1/attachments", expect.any(String)],
      ["/conversations/c1/attachments/f9/complete", null],
      ["/conversations/c1/media-messages", "op-2"],
      ["/conversations/c2/media-forwards", "op-3"],
      ["/conversations/c2/advanced-actions", "op-4"],
      ["/messaging/blocks", expect.any(String)],
    ]);
    expect(writes[0].body).toMatchObject({ filename: "plan.png", expectedSize: 3, kind: "IMAGE", mimeType: "image/png", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(writes[2].body).toMatchObject({ caption: "look", attachments: ["f9"] });
    expect(writes[3].body).toMatchObject({ sourceConversationId: CV, sourceId: "x5" });
    expect(writes[4].body).toMatchObject({ action: "forward", sourceConversationId: CV, sourceId: "x2" });
    expect([writes[5].body, writes[5].ifMatch]).toEqual([{ blockId: "b1", active: false }, '"blk-3"']);
  });

  it("refuses what the API or owner policy does not support, without a request; never emits events", async () => {
    const api = fakeApi(() => err(500));
    const repo = createApiMessaging(api.client, USER);
    // No media search (OD-11 is text + links only); the author-delete policy is read-only.
    await expect(repo.messages.search("hi", { has: "image" })).rejects.toMatchObject({ code: "unavailable" });
    await expect(repo.conversations.updatePolicy("c1", { authorDeleteForEveryone: false })).rejects.toMatchObject({ code: "unavailable" });
    await expect(repo.meetings.create({ title: "x", source: { kind: "personal", workspaceId: null, name: "" }, start: "2026-01-01T00:00:00Z", end: "2026-01-01T01:00:00Z", inviteeIds: ["u2"], link: null, clientOpId: "op" })).rejects.toMatchObject({ code: "unavailable" });
    await expect(repo.announcements.list("t1")).rejects.toMatchObject({ code: "unavailable" });
    await expect(repo.settings.get()).rejects.toMatchObject({ code: "unavailable" });
    let events = 0;
    repo.subscribe(() => events++)();
    expect(events).toBe(0);
    expect(api.calls).toEqual([]);
  });

  it("creates a direct conversation with the catalog's CONVERSATION policy; an empty catalog is refused truthfully", async () => {
    const policy = { version: "mp-rpc-v2.0-conversation", applicableContexts: ["CONVERSATION"], marketScope: "IR", classRules: {}, createdAt: "x" };
    const v1 = { ...policy, version: "mp-rpc-v1.0-conversation" };
    const api = fakeApi((call) => (call.path === "/retention-policies" ? json({ items: [v1, policy] }) : json({ id: "c9", kind: "DM", sourceId: null, title: null, revision: 1, writable: true, createdAt: "x" }, 201)));
    expect(await createApiMessaging(api.client, USER).conversations.create({ personIds: ["u2"], clientOpId: "op" })).toBe("c9");
    expect(api.calls.at(-1)!.body).toMatchObject({ kind: "DM", participants: ["u2"], retentionPolicyVersion: "mp-rpc-v2.0-conversation" });
    const empty = fakeApi(() => json({ items: [] }));
    await expect(createApiMessaging(empty.client, USER).conversations.create({ personIds: ["u2"], clientOpId: "op" })).rejects.toMatchObject({ code: "unavailable", message: "SHARED_RETENTION_UNAVAILABLE" });
    expect(empty.calls.map((call) => call.path)).toEqual(["/retention-policies"]);
  });

  it("live finding: a retry of the same clientOpId replays the same conversation id, key and body", async () => {
    const policy = { version: "mp-rpc-v1.0-conversation", applicableContexts: ["CONVERSATION"], marketScope: "IR", classRules: {}, createdAt: "x" };
    const api = fakeApi((call) => (call.path === "/retention-policies" ? json({ items: [policy] }) : json({ id: call.body.id, kind: "DM", sourceId: null, title: null, revision: 1, writable: true, createdAt: "x" }, 201)));
    const repo = createApiMessaging(api.client, USER);
    const op = "0b5a3c1e-1111-4111-8111-111111111111";
    const first = await repo.conversations.create({ personIds: ["u2"], clientOpId: op });
    expect(await repo.conversations.create({ personIds: ["u2"], clientOpId: op })).toBe(first);
    const posts = api.calls.filter((call) => call.method === "POST");
    expect(posts.map((call) => [call.key, call.body.id])).toEqual([
      [op, first],
      [op, first],
    ]);
  });

  it("live finding: delete for everyone sends If-Match = the message's current revision", async () => {
    const api = messagingApi();
    const repo = createApiMessaging(api.client, USER);
    await repo.messages.page(CV);
    await repo.messages.deleteForEveryone("x3");
    const post = api.calls.find((call) => call.method === "POST")!;
    expect(post).toMatchObject({ path: `/conversations/${CV}/advanced-actions`, ifMatch: '"1"', body: { action: "delete", messageId: "x3" } });
  });
});

describe("SEC-3 conversation settings readback (OD-10)", () => {
  const served = (over: Record<string, unknown>, me: Record<string, unknown> = {}) => ({ ...SETTINGS, ...over, me: { ...SETTINGS.me, ...me } });
  const withSettings = (body: unknown, extra: (call: FakeCall, parts: string[]) => Response | null = () => null) =>
    messagingApi((call, parts) => extra(call, parts) ?? (call.method === "GET" && parts[2] === "settings" ? json(body) : null));

  it("maps link previews, collapse, newcomer history and member pinning from GET settings", async () => {
    const on = await createApiMessaging(withSettings(served({ linkPreviews: true, newcomerHistory: "FULL", membersCanPin: false, revision: 5 }, { collapseBlocked: true })).client, USER).conversations.get(CV);
    expect(on).toMatchObject({ linkPreviews: true, newcomerHistory: "full", collapseBlocked: true, canPin: true, managedSettings: { linkPreviews: true, membersCanPin: false } });
    // My own preference wins over the conversation default.
    const mine = await createApiMessaging(withSettings(served({ linkPreviews: true }, { linkPreviews: false })).client, USER).conversations.get(CV);
    expect(mine).toMatchObject({ linkPreviews: false, managedSettings: { linkPreviews: true } });
  });

  it("a member who is not a manager cannot pin once members' pinning is off", async () => {
    const api = withSettings(served({ membersCanPin: false, canManage: false }), (call, parts) =>
      call.method === "GET" && parts[2] === "access" ? json({ ...ME, role: "MEMBER", capabilities: ["message.read", "message.send"] }) : null,
    );
    expect(await createApiMessaging(api.client, USER).conversations.get(CV)).toMatchObject({ canManage: false, canPin: false });
  });

  it("direct conversations have no managed settings; previews are my preference", async () => {
    const detail = await createApiMessaging(withSettings(served({}, { linkPreviews: true })).client, USER).conversations.get("c2");
    expect(detail).toMatchObject({ kind: "direct", linkPreviews: true, managedSettings: null });
  });

  it("toggling writes my preferences with my revision; the default and pinning go to settings with the settings revision", async () => {
    const api = withSettings(served({ revision: 5 }, { revision: 3 }));
    const repo = createApiMessaging(api.client, USER);
    await repo.conversations.updateSettings(CV, { linkPreviews: true });
    expect(api.calls.at(-1)).toMatchObject({ method: "PATCH", path: `/conversations/${CV}/preferences`, ifMatch: '"3"', body: { linkPreviews: true } });
    await repo.conversations.updateSettings(CV, { collapseBlocked: true });
    expect(api.calls.at(-1)).toMatchObject({ method: "PATCH", path: `/conversations/${CV}/preferences`, body: { collapseBlocked: true } });
    await repo.conversations.updatePolicy(CV, { linkPreviews: false, membersCanPin: false });
    expect(api.calls.at(-1)).toMatchObject({ method: "PATCH", path: `/conversations/${CV}/settings`, ifMatch: '"5"', body: { linkPreviews: false, membersCanPin: false } });
    await repo.conversations.updateSettings(CV, { newcomerHistory: "full" });
    expect(api.calls.at(-1)).toMatchObject({ method: "PATCH", path: `/conversations/${CV}/settings`, ifMatch: '"5"', body: { newcomerHistory: "FULL" } });
  });

  it("a stale revision (409) is reported as changed elsewhere, never retried blindly", async () => {
    const api = withSettings(served({ revision: 5 }), (call) => (call.method === "PATCH" ? err(409) : null));
    await expect(createApiMessaging(api.client, USER).conversations.updatePolicy(CV, { membersCanPin: false })).rejects.toMatchObject({ code: "invalid", message: "Changed elsewhere" });
    expect(api.calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  });
});

describe("SEC-6 report review (ADR 0046)", () => {
  const conversationReport = (over: Record<string, unknown> = {}) => ({ id: "r1", conversationId: CV, memberId: "mb2", reason: "spam", state: "OPEN", resolution: null, revision: 2, createdAt: iso(3), resolvedAt: null, ...over });
  const messageReport = (over: Record<string, unknown> = {}) => ({ id: "mr1", conversationId: CV, messageId: "x2", memberId: "mb2", reason: "harassment", state: "OPEN", resolution: null, revision: 1, createdAt: iso(1), ...over });
  const reportsApi = (extra: (call: FakeCall, parts: string[]) => Response | null = () => null) =>
    messagingApi((call, parts) => {
      const answer = extra(call, parts);
      if (answer) return answer;
      if (call.method === "GET" && parts[2] === "reports") return json({ items: [conversationReport({ id: "r0", state: "RESOLVED", resolution: "Handled", createdAt: iso(10) }), conversationReport()] });
      if (call.method === "GET" && parts[2] === "message-reports") return json({ items: [messageReport()], nextCursor: null, hasMore: false });
      return null;
    });

  it("lists conversation and message reports together, open first then newest, without the reporter's identity", async () => {
    const reports = await createApiMessaging(reportsApi().client, USER).conversations.reports(CV);
    expect(reports.map((r) => [r.id, r.kind, r.state, r.messageId])).toEqual([
      ["mr1", "message", "open", "x2"],
      ["r1", "conversation", "open", null],
      ["r0", "conversation", "resolved", null],
    ]);
    expect(reports[2]).toMatchObject({ resolution: "Handled", reason: "spam" });
    for (const report of reports) expect(JSON.stringify(report)).not.toContain("mb2");
  });

  it("a conversation report resolves with its revision and an optional note", async () => {
    const api = reportsApi();
    const repo = createApiMessaging(api.client, USER);
    const [, open] = await repo.conversations.reports(CV);
    await repo.conversations.resolveReport(CV, open!, "  ");
    expect(api.calls.at(-1)).toMatchObject({ method: "POST", path: `/conversations/${CV}/reports/r1/resolve`, ifMatch: '"2"', body: { resolution: null } });
    await repo.conversations.resolveReport(CV, open!, " Warned the sender ");
    expect(api.calls.at(-1)!.body).toEqual({ resolution: "Warned the sender" });
  });

  it("a message report resolves through resolve-report with its revision; a missing note sends nothing", async () => {
    const api = reportsApi();
    const repo = createApiMessaging(api.client, USER);
    const [message] = await repo.conversations.reports(CV);
    const before = api.writes().length;
    await expect(repo.conversations.resolveReport(CV, message!, " ")).rejects.toMatchObject({ code: "invalid" });
    expect(api.writes().length).toBe(before);
    await repo.conversations.resolveReport(CV, message!, "Removed the message");
    expect(api.calls.at(-1)).toMatchObject({ method: "POST", path: `/conversations/${CV}/advanced-actions`, ifMatch: '"1"', key: expect.any(String), body: { action: "resolve-report", reportId: "mr1", reason: "Removed the message" } });
  });

  it("non-moderators are refused by the server (403 → forbidden), never shown an empty list", async () => {
    const api = reportsApi((call, parts) => (call.method === "GET" && parts[2] === "reports" ? err(403) : null));
    await expect(createApiMessaging(api.client, USER).conversations.reports(CV)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("an already-resolved or changed report (409) is reported as changed elsewhere", async () => {
    const api = reportsApi((call) => (call.method === "POST" ? err(409) : null));
    const repo = createApiMessaging(api.client, USER);
    const [, open] = await repo.conversations.reports(CV);
    await expect(repo.conversations.resolveReport(CV, open!, "x")).rejects.toMatchObject({ code: "invalid", message: "Changed elsewhere" });
  });
});

/* P08 correction 8a/8d: a failed send keeps its staged attachments; the retry reuses the same ids / keys and never makes a second message. */
describe("live Messaging repository: attachment send retries", () => {
  const READY = { ...ATTACHMENT, id: "f9", messageId: null };
  const stage = async (repo: ReturnType<typeof createApiMessaging>) => repo.messages.upload({ name: "plan.png", bytes: 3, mime: "image/png", kind: "image", url: URL.createObjectURL(new Blob(["PNG"], { type: "image/png" })) });
  const fake = (script: { completeFails?: number; messageFails?: number; policy?: boolean }) => {
    let completeFails = script.completeFails ?? 0;
    let messageFails = script.messageFails ?? 0;
    return messagingApi((call, parts) => {
      if (call.method === "POST" && parts[2] === "attachments" && parts.length === 3) return json({ ...READY, status: "INITIATED", id: String(call.body.id) }, 201);
      if (call.method === "POST" && parts[4] === "complete") {
        if (script.policy) return err(403, "UNSCANNED_FILES_BLOCKED");
        if (completeFails-- > 0) return err(503);
        return json({ ...READY, id: parts[3] }, 201);
      }
      if (call.method === "POST" && parts[4] === "cancel") return json({ ...READY, status: "DELETED" });
      if (call.method === "POST" && parts[2] === "media-messages") return messageFails-- > 0 ? err(503) : json({ ...MEDIA_TIMELINE[4], id: "x5" }, 201);
      return null;
    });
  };
  const posts = (api: ReturnType<typeof fake>) => api.calls.filter((call) => call.method === "POST").map((call) => `${call.path.split("/").slice(3).join("/")}`);

  it("message POST fails once: the retry reuses the READY attachment (no second upload) with the same message key, one message", async () => {
    const api = fake({ messageFails: 1 });
    const repo = createApiMessaging(api.client, USER);
    const staged = await stage(repo);
    await expect(repo.messages.send(CV, { clientOpId: "op-r1", body: "look", attachments: [staged] })).rejects.toBeTruthy();
    await expect(repo.messages.send(CV, { clientOpId: "op-r1", body: "look", attachments: [staged] })).resolves.toMatchObject({ id: "x5" });
    const writes = api.calls.filter((call) => call.method === "POST");
    expect(writes.filter((call) => call.path.endsWith("/attachments"))).toHaveLength(1);
    expect(writes.filter((call) => call.path.endsWith("/complete"))).toHaveLength(1);
    const messages = writes.filter((call) => call.path.endsWith("/media-messages"));
    expect(messages.map((call) => call.key)).toEqual(["op-r1", "op-r1"]);
    expect(messages[1]!.body.attachments).toEqual(messages[0]!.body.attachments);
    expect(posts(api).some((path) => path.endsWith("cancel"))).toBe(false);
  });

  it("upload fails transiently (503 on complete): the retry replays the create with the SAME id and Idempotency-Key", async () => {
    const api = fake({ completeFails: 1 });
    const repo = createApiMessaging(api.client, USER);
    const staged = await stage(repo);
    await expect(repo.messages.send(CV, { clientOpId: "op-r2", body: "", attachments: [staged] })).rejects.toBeTruthy();
    await repo.messages.send(CV, { clientOpId: "op-r2", body: "", attachments: [staged] });
    const creates = api.calls.filter((call) => call.method === "POST" && call.path.endsWith("/attachments"));
    expect(creates).toHaveLength(2);
    expect(creates[1]!.key).toBe(creates[0]!.key);
    expect(creates[1]!.body.id).toBe(creates[0]!.body.id);
    expect(api.calls.filter((call) => call.path.endsWith("/media-messages"))).toHaveLength(1);
  });

  it("policy refusal cancels the row; the next attempt is a NEW operation (new id and key)", async () => {
    const api = fake({ policy: true });
    const repo = createApiMessaging(api.client, USER);
    const staged = await stage(repo);
    await expect(repo.messages.send(CV, { clientOpId: "op-r3", body: "x", attachments: [staged] })).rejects.toMatchObject({ code: "policy" });
    await expect(repo.messages.send(CV, { clientOpId: "op-r3", body: "x", attachments: [staged] })).rejects.toMatchObject({ code: "policy" });
    const creates = api.calls.filter((call) => call.method === "POST" && call.path.endsWith("/attachments"));
    expect(creates[1]!.key).not.toBe(creates[0]!.key);
    expect(creates[1]!.body.id).not.toBe(creates[0]!.body.id);
    expect(posts(api).filter((path) => path.endsWith("cancel"))).toHaveLength(2);
    expect(api.calls.some((call) => call.path.endsWith("/media-messages"))).toBe(false);
  });

  it("an accepted message is never posted twice, and a discarded send cancels the rows it made", async () => {
    const api = fake({});
    const repo = createApiMessaging(api.client, USER);
    const staged = await stage(repo);
    await repo.messages.send(CV, { clientOpId: "op-r4", body: "once", attachments: [staged] });
    await repo.messages.send(CV, { clientOpId: "op-r4", body: "once", attachments: [staged] });
    expect(api.calls.filter((call) => call.path.endsWith("/media-messages") && call.method === "POST")).toHaveLength(1);

    const second = fake({ messageFails: 1 });
    const other = createApiMessaging(second.client, USER);
    const again = await stage(other);
    await expect(other.messages.send(CV, { clientOpId: "op-r5", body: "x", attachments: [again] })).rejects.toBeTruthy();
    await other.messages.releaseAttachments!(CV, [again]);
    expect(second.calls.filter((call) => call.path.endsWith("/cancel"))).toHaveLength(1);
    await expect(other.messages.send(CV, { clientOpId: "op-r5", body: "x", attachments: [again] })).rejects.toMatchObject({ code: "invalid" });
  });

  it("rejects files the server would refuse before staging: too large, wrong type, empty, voice not WAV", async () => {
    const repo = createApiMessaging(fake({}).client, USER);
    const big = URL.createObjectURL(new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: "application/pdf" }));
    await expect(repo.messages.upload({ name: "big.pdf", bytes: 10 * 1024 * 1024 + 1, mime: "application/pdf", kind: "file", url: big })).rejects.toMatchObject({ code: "too-large" });
    await expect(repo.messages.upload({ name: "a.zip", bytes: 3, mime: "application/zip", kind: "file", url: URL.createObjectURL(new Blob(["x"])) })).rejects.toMatchObject({ code: "invalid" });
    await expect(repo.messages.upload({ name: "e.pdf", bytes: 0, mime: "application/pdf", kind: "file", url: URL.createObjectURL(new Blob([])) })).rejects.toMatchObject({ code: "invalid" });
    await expect(repo.messages.upload({ name: "v.wav", bytes: 10, mime: "audio/wav", kind: "voice", url: URL.createObjectURL(new Blob(["tiny"], { type: "audio/wav" })) })).rejects.toMatchObject({ code: "invalid" });
  });
});
