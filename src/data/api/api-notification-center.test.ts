import { describe, expect, it } from "vitest";
import { createApiNotificationCenter, createApiTeamNotices, toCenterNotification } from "./api-notification-center";
import { err, fakeApi, json } from "./test-support";

/* FND-2 contract fake: GET /me/notification-center and the existing per-source read operations. */

const A = "11111111-1111-4111-8111-111111111111";
const SPACE = "22222222-2222-4222-8222-222222222222";
const SCOPE = "33333333-3333-4333-8333-333333333333";
const api = (over: Record<string, unknown> = {}) => ({
  id: A, resourceKind: "NOTIFICATION", resourceType: "TEAM_NOTIFICATION", communicationReference: null,
  source: { kind: "TEAM", contextId: SCOPE, spaceId: SPACE, displayName: "Platform", parentContextId: null },
  title: "Reminder", revision: 3, state: "UNREAD", actionRequired: false, localDate: null, startAt: "2026-12-20T08:00:00.000Z", endAt: null,
  timezone: null, taskDates: null, estimatedMinutes: null, dateKind: null, progress: null,
  navigation: { method: "GET", path: "/api/v1/teams/x" }, permissions: { read: true, mutation: "REVALIDATE_AT_SOURCE" }, ...over,
});
const page = (items: unknown[], over: Record<string, unknown> = {}) => json({ items, nextCursor: null, unreadCount: 1, truncated: false, sourceState: "CURRENT_AUTHORIZED_SOURCES", ...over });

describe("notification center adapter (FND-2)", () => {
  it("sends the server filters and cursor; keeps unreadCount and truncated exactly as served", async () => {
    const fake = fakeApi(() => page([api()], { nextCursor: "next-1", unreadCount: 100, truncated: true }));
    const repo = createApiNotificationCenter(fake.client);
    const first = await repo.list({ unread: true, sourceKind: "TEAM" });
    expect(fake.calls[0]!.query).toMatchObject({ unread: "true", sourceKind: "TEAM", limit: "30" });
    expect(first).toMatchObject({ next: "next-1", unreadCount: 100, truncated: true });
    await repo.list({}, "next-1");
    expect(fake.calls[1]!.query).toMatchObject({ cursor: "next-1" });
    expect(fake.calls[1]!.query.unread).toBeUndefined();
    expect(first.items[0]).toMatchObject({ key: `TEAM_NOTIFICATION:${A}`, unread: true, sourceName: "Platform", spaceId: SPACE });
  });

  it("a pending invitation counts as unread and needs an answer; a read notification does not", () => {
    expect(toCenterNotification(api({ resourceKind: "INVITATION", resourceType: "CONTEXT_INVITATION", state: "PENDING", actionRequired: true }) as never)).toMatchObject({ unread: true, actionRequired: true });
    expect(toCenterNotification(api({ state: "READ" }) as never).unread).toBe(false);
  });

  it("marks read through each source's own existing operation (never a new one)", async () => {
    const fake = fakeApi((call) => (call.path.includes("invitation-notifications") ? json({ readAt: "x" }, 201) : json({ id: A, readAt: "x" }, 200)));
    const repo = createApiNotificationCenter(fake.client);
    const item = (resourceType: string, sourceKind: string, extra: Record<string, unknown> = {}) => toCenterNotification(api({ resourceType, source: { kind: sourceKind, contextId: SCOPE, spaceId: SPACE, displayName: null, parentContextId: null }, ...extra }) as never);
    await repo.markRead(item("TEAM_NOTIFICATION", "TEAM"));
    await repo.markRead(item("COMPANY_NOTIFICATION", "COMPANY"));
    await repo.markRead(item("SOCIAL_NOTICE", "SOCIAL"));
    await repo.markRead(item("MESSAGE_NOTICE", "CONVERSATION", { revision: 5 }));
    await repo.markRead(item("SHARED_ASSIGNMENT_NOTIFICATION", "PROJECT", { revision: 4 }));
    await repo.markRead(item("CONTEXT_INVITATION", "SOCIAL", { resourceKind: "INVITATION", state: "PENDING" }));
    expect(fake.calls.map((call) => [call.method, call.path, call.ifMatch])).toEqual([
      ["POST", `/teams/${SPACE}/notifications/${A}/read`, null],
      ["POST", `/companies/${SPACE}/contexts/${SCOPE}/notifications/${A}/read`, null],
      ["POST", `/social-notices/${A}/read`, null],
      ["POST", `/messaging-notifications/${A}/read`, '"5"'],
      ["POST", `/me/work/notifications/${A}/read`, '"4"'],
      ["POST", `/invitation-notifications/SOCIAL_GROUP/${A}/read`, null],
    ]);
  });

  it("items without a read operation (tasks, approvals) and already-read items send nothing", async () => {
    const fake = fakeApi(() => err(500));
    const repo = createApiNotificationCenter(fake.client);
    const task = toCenterNotification(api({ resourceKind: "TASK", resourceType: "TASK", state: "OPEN" }) as never);
    const read = toCenterNotification(api({ state: "READ" }) as never);
    expect([repo.canMarkRead(task), repo.canMarkRead(read)]).toEqual([false, false]);
    await repo.markRead(task);
    await repo.markRead(read);
    expect(fake.calls).toHaveLength(0);
  });

  it("a stale Personal notification revision is re-read once, then marked read", async () => {
    let first = true;
    const fake = fakeApi((call) => {
      if (call.method === "PATCH") return first ? ((first = false), err(409, "STALE_REVISION")) : json({ id: A }, 200);
      return json({ id: A, revision: 9 });
    });
    const item = toCenterNotification(api({ resourceType: "NOTIFICATION", source: { kind: "PERSONAL", contextId: SCOPE, spaceId: null, displayName: null, parentContextId: null } }) as never);
    await createApiNotificationCenter(fake.client).markRead(item);
    expect(fake.calls.map((call) => [call.method, call.ifMatch])).toEqual([["PATCH", '"3"'], ["GET", null], ["PATCH", '"9"']]);
  });
});

describe("team notices adapter (GET /teams/{id}/notifications, read)", () => {
  it("lists every page newest first and marks one read (recipient only)", async () => {
    const row = (id: string, createdAt: string, readAt: string | null) => ({ id, kind: "ASSIGNMENT_REMINDER", subjectId: A, createdAt, readAt });
    const fake = fakeApi((call) => {
      if (call.method === "POST") return json(row("n1", "2026-12-20T08:00:00.000Z", "2026-12-20T09:00:00.000Z"));
      return call.query.after ? json({ items: [row("n2", "2026-12-21T08:00:00.000Z", null)], nextCursor: null }) : json({ items: [row("n1", "2026-12-20T08:00:00.000Z", null)], nextCursor: "c" });
    });
    const repo = createApiTeamNotices(fake.client);
    const list = await repo.list(SPACE);
    expect(list.map((item) => [item.id, item.kind, item.read])).toEqual([["n2", "assignment-reminder", false], ["n1", "assignment-reminder", false]]);
    expect((await repo.read(SPACE, "n1")).read).toBe(true);
    expect(fake.calls.at(-1)).toMatchObject({ method: "POST", path: `/teams/${SPACE}/notifications/n1/read` });
  });
});
