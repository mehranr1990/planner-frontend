import { newIdempotencyKey, type ApiClient, type ResponseData } from "@/api/client";
import type { CenterNotification, CenterQuery, NotificationCenterRepository, TeamNotice, TeamNoticesRepository } from "../personal-services";
import { isConflict, mapErrors, pageAll, revisionTag } from "./api-shared";

/*
 * FND-2 · Central notification center over GET /me/notification-center (server aggregation of
 * the existing authorized feeds: de-duplicated, newest first, actor-bound signed cursor).
 * Read state is NOT a new concept: marking read calls each source's own existing operation,
 * chosen from the item's resourceType and source. Items whose source has no read operation
 * (tasks, approvals, goals …) are shown with their server state and a link, never a fake
 * "mark read". `unreadCount` / `truncated` are served as they are: when the window is
 * truncated the count is a lower bound, and the UI says so.
 */

type Page = ResponseData<"/api/v1/me/notification-center", "get">;
type Item = Page["items"][number];

const UNREAD_STATES = new Set(["UNREAD", "PENDING"]);
const INVITATION_KIND = { PROJECT: "PROJECT", TEAM: "TEAM", COMPANY: "COMPANY", SOCIAL: "SOCIAL_GROUP", MEETING: "MEETING", CONVERSATION: "CONVERSATION" } as const;

export function toCenterNotification(item: Item): CenterNotification {
  return {
    key: `${item.resourceType}:${item.id}`,
    id: item.id,
    resourceKind: item.resourceKind,
    resourceType: item.resourceType,
    sourceKind: item.source.kind,
    contextId: item.source.contextId,
    spaceId: item.source.spaceId ?? null,
    sourceName: item.source.displayName?.trim() || null,
    title: item.title?.trim() || null,
    revision: item.revision,
    state: item.state,
    unread: UNREAD_STATES.has(item.state),
    actionRequired: item.actionRequired,
    at: item.startAt ?? item.localDate,
    communication: item.communicationReference ? { conversationId: item.communicationReference.conversationId, messageId: item.communicationReference.messageId } : null,
  };
}

/** Which existing read operation (if any) answers this item. */
export function canMarkRead(item: CenterNotification): boolean {
  if (!item.unread) return false;
  switch (item.resourceType) {
    case "NOTIFICATION":
      return item.revision !== null;
    case "TEAM_NOTIFICATION":
      return item.spaceId !== null;
    case "COMPANY_NOTIFICATION":
      return item.spaceId !== null;
    case "SHARED_ASSIGNMENT_NOTIFICATION":
      return item.spaceId !== null && item.revision !== null;
    case "SOCIAL_NOTICE":
      return true;
    case "MESSAGE_NOTICE":
      return item.revision !== null;
    case "CONTEXT_INVITATION":
    case "MEETING_INVITATION":
    case "CONVERSATION_INVITATION":
      return item.sourceKind in INVITATION_KIND;
    default:
      return false;
  }
}

export function createApiNotificationCenter(client: ApiClient): NotificationCenterRepository {
  return {
    list: (query: CenterQuery, cursor?: string | null) =>
      mapErrors(async () => {
        const { data } = await client.request("get", "/api/v1/me/notification-center", {
          query: {
            limit: 30,
            ...(cursor ? { cursor } : {}),
            ...(query.unread ? { unread: "true" as const } : {}),
            ...(query.sourceKind ? { sourceKind: query.sourceKind } : {}),
          },
        });
        return { items: data.items.map(toCenterNotification), next: data.nextCursor, unreadCount: data.unreadCount, truncated: data.truncated };
      }),

    canMarkRead,

    markRead: (item) =>
      mapErrors(async () => {
        if (!canMarkRead(item)) return;
        const space = item.spaceId!;
        switch (item.resourceType) {
          case "NOTIFICATION": {
            // Owner-private Personal inbox: If-Match is the item's revision; a stale one is re-read once.
            const send = (revision: number) =>
              client.request("patch", "/api/v1/notifications/{id}/read", { path: { id: item.id }, header: { "If-Match": revisionTag(revision), "Idempotency-Key": newIdempotencyKey() }, body: { read: true } });
            try {
              await send(item.revision!);
            } catch (error) {
              if (!isConflict(error)) throw error;
              await send((await client.request("get", "/api/v1/notifications/{id}", { path: { id: item.id } })).data.revision);
            }
            return;
          }
          case "TEAM_NOTIFICATION":
            await client.request("post", "/api/v1/teams/{id}/notifications/{notificationId}/read", { path: { id: space, notificationId: item.id }, body: {} });
            return;
          case "COMPANY_NOTIFICATION":
            await client.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/notifications/{notificationId}/read", { path: { id: space, scopeId: item.contextId, notificationId: item.id }, body: {} });
            return;
          case "SHARED_ASSIGNMENT_NOTIFICATION":
            await client.request("post", "/api/v1/me/work/notifications/{id}/read", { path: { id: item.id }, header: { "If-Match": revisionTag(item.revision!) }, body: { spaceId: space } });
            return;
          case "SOCIAL_NOTICE":
            await client.request("post", "/api/v1/social-notices/{id}/read", { path: { id: item.id }, header: { "Idempotency-Key": newIdempotencyKey() }, body: {} });
            return;
          case "MESSAGE_NOTICE":
            await client.request("post", "/api/v1/messaging-notifications/{noticeId}/read", { path: { noticeId: item.id }, header: { "If-Match": revisionTag(item.revision!) }, body: {} });
            return;
          case "CONTEXT_INVITATION":
          case "MEETING_INVITATION":
          case "CONVERSATION_INVITATION":
            await client.request("post", "/api/v1/invitation-notifications/{kind}/{id}/read", { path: { kind: INVITATION_KIND[item.sourceKind as keyof typeof INVITATION_KIND], id: item.id }, body: {} });
            return;
        }
      }),
  };
}

type ApiTeamNotice = ResponseData<"/api/v1/teams/{id}/notifications", "get">["items"][number];

const TEAM_NOTICE_KIND = {
  ASSIGNMENT: "assignment",
  ASSIGNMENT_REMINDER: "assignment-reminder",
  CHECKIN_REMINDER: "checkin-reminder",
  TIME_OFF_DECIDED: "time-off-decided",
} as const satisfies Record<ApiTeamNotice["kind"], TeamNotice["kind"]>;

const toTeamNotice = (row: ApiTeamNotice): TeamNotice => ({ id: row.id, kind: TEAM_NOTICE_KIND[row.kind], subjectId: row.subjectId, createdAt: row.createdAt, read: row.readAt !== null });

/** The recipient's own notices inside one Team (GET /teams/{id}/notifications, read = POST …/read). Recipient only: the server shows nobody else's. */
export function createApiTeamNotices(client: ApiClient): TeamNoticesRepository {
  return {
    list: (teamId) =>
      mapErrors(async () => {
        const rows = await pageAll<ApiTeamNotice>(async (after) => (await client.request("get", "/api/v1/teams/{id}/notifications", { path: { id: teamId }, query: { limit: 50, after } })).data);
        return rows.map(toTeamNotice).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }),
    read: (teamId, noticeId) =>
      mapErrors(async () => toTeamNotice((await client.request("post", "/api/v1/teams/{id}/notifications/{notificationId}/read", { path: { id: teamId, notificationId: noticeId }, body: {} })).data)),
  };
}
