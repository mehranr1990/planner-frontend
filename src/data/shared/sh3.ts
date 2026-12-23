import { newIdempotencyKey } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import { MessagingError } from "../messaging-repositories";
import { retryOnConflict, revisionTag } from "../api/api-shared";
import type { SharedContext } from "./context";

/*
 * P08 SH-3 — conversation members, receipts, notification settings and delivery records.
 *
 * Everything here is what the server serves: no value is cached across calls, every write is
 * conditional on the CURRENT revision (fresh read first, one retry after a 409) and answers with
 * a READBACK of the saved state, never with the value we sent.
 *
 * Server rules mirrored (messaging.service `changeMember`, message-progress.service):
 * - member role change: PRIVATE_GROUP only, by a group admin, on an ACTIVE member; roles ADMIN | MEMBER.
 * - receipt sharing is MY choice per conversation (`receipt-settings`); counts for a message are
 *   readable only by its sender and only while I share; each counted person must share too.
 * - notification settings are mine per conversation; a quiet interval needs both ends.
 * - messaging push: `enabled` is my consent; the server refuses enabling while push is unavailable.
 * - delivery records belong to my own notices; anyone else's notice answers 404.
 */

export type MemberRole = "admin" | "member";

export interface ManagedMember {
  memberId: string;
  actorId: string;
  name: string;
  role: MemberRole;
  revision: number;
  you: boolean;
}

export interface ReceiptPreference {
  shareReceipts: boolean;
  revision: number;
}

/** Counts exactly as served after the server's privacy rules; null counts mean "not shown". */
export interface ReceiptDetail {
  sharing: boolean;
  deliveredCount: number | null;
  readCount: number | null;
}

export type NoticeMode = "all" | "mentions" | "muted";

export interface ConversationNotifySettings {
  mode: NoticeMode;
  /** "HH:mm" or null (no quiet interval). */
  quietStart: string | null;
  quietEnd: string | null;
  mentionQuiet: boolean;
  revision: number;
}

export type ConversationNotifyInput = Omit<ConversationNotifySettings, "revision">;

export interface GlobalNotifySettings {
  /** My consent to messaging web push. */
  enabled: boolean;
  revision: number;
  /** False while the server has push switched off (PUSH_MODE=disabled): push cannot be turned on. */
  serverAvailable: boolean;
  /** My account-wide web push switch (separate setting). */
  globalWebPush: boolean;
}

export type DeliveryState = "PENDING" | "PROCESSING" | "NETWORK" | "RETRY" | "DELIVERED" | "CANCELED" | "EXPIRED" | "FAILED" | "AMBIGUOUS";

export interface NoticeDelivery {
  id: string;
  state: DeliveryState;
  attempts: number;
  notBefore: string;
  code: string | null;
}

export interface Sh3Repository {
  members: {
    /** ACTIVE members with what a role change needs (member id, revision). */
    list(conversationId: string): Promise<ManagedMember[]>;
    /** PATCH /members/{memberId}: group admins only; answers with the saved member. */
    setRole(conversationId: string, memberId: string, role: MemberRole): Promise<ManagedMember>;
  };
  receipts: {
    preference(conversationId: string): Promise<ReceiptPreference>;
    setSharing(conversationId: string, share: boolean): Promise<ReceiptPreference>;
    detail(conversationId: string, messageId: string): Promise<ReceiptDetail>;
  };
  notifications: {
    conversation(conversationId: string): Promise<ConversationNotifySettings>;
    setConversation(conversationId: string, input: ConversationNotifyInput): Promise<ConversationNotifySettings>;
    global(): Promise<GlobalNotifySettings>;
    setGlobal(enabled: boolean): Promise<GlobalNotifySettings>;
    deliveries(noticeId: string): Promise<NoticeDelivery[]>;
  };
}

const ROLE = { ADMIN: "admin", MEMBER: "member" } as const;
const MODE = { ALL: "all", MENTIONS_ONLY: "mentions", MUTED: "muted" } as const;
const API_MODE = { all: "ALL", mentions: "MENTIONS_ONLY", muted: "MUTED" } as const;
const PAGE = 100;

export function createApiSh3(context: SharedContext): Sh3Repository {
  const { api, mapped, allPages } = context;

  /** The roster row of one member plus my own actor id, fresh from the server. */
  const roster = async (conversationId: string) => {
    const [members, me] = await Promise.all([
      allPages(async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/members", { path: { id: conversationId }, query: { cursor, limit: PAGE } })).data),
      api.request("get", "/api/v1/conversations/{id}/access/me", { path: { id: conversationId } }).then((response) => response.data),
    ]);
    return { members, me };
  };
  const managed = (row: Awaited<ReturnType<typeof roster>>["members"][number], myActorId: string): ManagedMember => ({
    memberId: row.id,
    actorId: row.actorId,
    name: row.displayName?.trim() ?? "",
    role: ROLE[row.role],
    revision: row.revision,
    you: row.actorId === myActorId,
  });

  const progress = async (conversationId: string): Promise<ReceiptPreference> => {
    const { data } = await api.request("get", "/api/v1/conversations/{id}/progress", { path: { id: conversationId } });
    return { shareReceipts: data.shareReceipts, revision: data.revision };
  };

  const noticeView = (data: { mode: keyof typeof MODE; quietStart: string | null; quietEnd: string | null; mentionQuiet: boolean; revision: number }): ConversationNotifySettings => ({
    mode: MODE[data.mode],
    quietStart: data.quietStart,
    quietEnd: data.quietEnd,
    mentionQuiet: data.mentionQuiet,
    revision: data.revision,
  });
  const readNotice = async (conversationId: string) => noticeView((await api.request("get", "/api/v1/conversations/{id}/notification-settings", { path: { id: conversationId } })).data);

  const readGlobal = async (): Promise<GlobalNotifySettings> => (await api.request("get", "/api/v1/messaging-notifications/settings", {})).data;

  /** Refusals whose reason matters to the person (the generic mapping would hide it). */
  const reasoned = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ApiHttpError) {
        const codes = apiReasonCodes(error);
        if (codes.includes("PUSH_UNAVAILABLE")) throw new MessagingError("unavailable", "push-unavailable");
        if (codes.includes("CONTACT_UNAVAILABLE")) throw new MessagingError("forbidden", "contact-unavailable");
        if (error.status === 429) throw new MessagingError("unavailable", "rate-limited");
      }
      throw error;
    }
  };

  return {
    members: {
      list: (conversationId) =>
        mapped(async () => {
          const { members, me } = await roster(conversationId);
          return members.filter((row) => row.state === "ACTIVE").map((row) => managed(row, me.actorId));
        }),

      setRole: (conversationId, memberId, role) =>
        mapped(async () => {
          let revision = 0;
          const refresh = async () => {
            const { members } = await roster(conversationId);
            const row = members.find((candidate) => candidate.id === memberId);
            if (!row) throw new MessagingError("not-found");
            if (row.state !== "ACTIVE") throw new MessagingError("invalid", "Changed elsewhere");
            revision = row.revision;
          };
          await refresh();
          const attempt = () =>
            api.request("patch", "/api/v1/conversations/{id}/members/{memberId}", {
              path: { id: conversationId, memberId },
              header: { "If-Match": revisionTag(revision) },
              body: { role: role === "admin" ? "ADMIN" : "MEMBER" },
            });
          await retryOnConflict(attempt, refresh);
          // Readback: the role shown is the one the server now holds.
          const { members, me } = await roster(conversationId);
          const saved = members.find((candidate) => candidate.id === memberId);
          if (!saved) throw new MessagingError("not-found");
          return managed(saved, me.actorId);
        }),
    },

    receipts: {
      preference: (conversationId) => mapped(() => progress(conversationId)),

      setSharing: (conversationId, share) =>
        mapped(() =>
          reasoned(async () => {
            let current = await progress(conversationId);
            const attempt = () =>
              api.request("patch", "/api/v1/conversations/{id}/receipt-settings", {
                path: { id: conversationId },
                header: { "If-Match": revisionTag(current.revision), "Idempotency-Key": newIdempotencyKey() },
                body: { shareReceipts: share },
              });
            await retryOnConflict(attempt, async () => {
              current = await progress(conversationId);
            });
            return progress(conversationId);
          }),
        ),

      // Only the sender may read the counts (403 otherwise); with sharing off the server answers null counts.
      detail: (conversationId, messageId) =>
        mapped(async () => {
          const { data } = await api.request("get", "/api/v1/conversations/{id}/messages/{messageId}/receipts", { path: { id: conversationId, messageId } });
          return { sharing: data.sharing, deliveredCount: data.deliveredCount, readCount: data.readCount };
        }),
    },

    notifications: {
      conversation: (conversationId) => mapped(() => readNotice(conversationId)),

      setConversation: (conversationId, input) =>
        mapped(() =>
          reasoned(async () => {
            let current = await readNotice(conversationId);
            const attempt = () =>
              api.request("patch", "/api/v1/conversations/{id}/notification-settings", {
                path: { id: conversationId },
                header: { "If-Match": revisionTag(current.revision), "Idempotency-Key": newIdempotencyKey() },
                body: { mode: API_MODE[input.mode], quietStart: input.quietStart, quietEnd: input.quietEnd, mentionQuiet: input.mentionQuiet },
              });
            await retryOnConflict(attempt, async () => {
              current = await readNotice(conversationId);
            });
            return readNotice(conversationId);
          }),
        ),

      global: () => mapped(readGlobal),

      setGlobal: (enabled) =>
        mapped(() =>
          reasoned(async () => {
            let current = await readGlobal();
            const attempt = () =>
              api.request("patch", "/api/v1/messaging-notifications/settings", {
                header: { "If-Match": revisionTag(current.revision), "Idempotency-Key": newIdempotencyKey() },
                body: { enabled },
              });
            try {
              await retryOnConflict(attempt, async () => {
                current = await readGlobal();
              });
            } catch (error) {
              // The public API strips the domain reason of a 400: turning push on while the server has it off is that refusal.
              if (enabled && !current.serverAvailable && error instanceof ApiHttpError && error.status === 400) throw new MessagingError("unavailable", "push-unavailable");
              throw error;
            }
            return readGlobal();
          }),
        ),

      // Records are served as-is: the adapter adds no state and never infers "delivered".
      deliveries: (noticeId) =>
        mapped(async () => {
          const { data } = await api.request("get", "/api/v1/messaging-notifications/{noticeId}/deliveries", { path: { noticeId } });
          return data.items.map((row): NoticeDelivery => ({ id: row.id, state: row.state, attempts: row.attempts, notBefore: row.notBefore, code: row.code }));
        }),
    },
  };
}
