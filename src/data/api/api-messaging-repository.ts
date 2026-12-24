import { boundedMap } from "./bounded-map";
import { toEmailOffer } from "./api-email-offers";
import { IMAGE_MIME_TYPES, UPLOAD_MIME_TYPES, VOICE_MIME_TYPE, checkUpload, checkVoiceUpload } from "../file-limits";
import { newIdempotencyKey, typedAs, type ApiClient, type ApiClientFor, type RequestBodyIn, type ResponseDataIn } from "@/api/client";
import { ApiHttpError, apiReasonCodes, SHARED_NOT_ENABLED_CODES } from "@/api/errors";
import type { paths as CompanyPaths } from "@/api/generated/openapi-p6-companies";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import type { paths as ProjectPaths } from "@/api/generated/openapi-p6-projects";
import type { paths as TeamPaths } from "@/api/generated/openapi-p6-teams";
import type {
  Attachment,
  ConversationDetail,
  ConversationKind,
  ConversationSummary,
  ConversationTab,
  Message,
  MessagePage,
  MessagingNotice,
  ModerationReport,
  MsgPerson,
  MsgSource,
  Participant,
  SearchHit,
} from "../messaging-domain";
import {
  MessagingError,
  type ChannelRepository,
  type ConversationRepository,
  type MessagingSettingsRepository,
  type MessageRepository,
  type MessagingRepository,
} from "../messaging-repositories";
import { createWorkSources } from "./api-meeting-sources";
import { createApiAnnouncements } from "./api-announcements-repository";
import { createApiMeetings } from "./api-meetings-repository";
import { createApiShared } from "../shared/shared-repository";
import { pageFeedCursors } from "../shared/sh1";
import { retryOnConflict, revisionTag } from "./api-shared";
import { catalogVersion } from "./api-retention";
import { initialsOf } from "./api-project-shared";

/*
 * Messages & Meetings (Phase 5) in live mode, over the 864-op subset in
 * `src/api/generated/openapi-p6-messaging.d.ts`. Never mock data, never
 * simulated events.
 * - People: a person's id is the server actor id (stable across
 *   conversations); my own actor becomes the seam's `me` ("me"). Names are
 *   member `displayName` (null → blank). Member (access) ids stay internal.
 * - Rights: `GET /conversations/{id}/access/me` capabilities (`message.send`,
 *   `membership.manage`, `conversation.rename`); the 48 h author window and
 *   the author-delete policy mirror the server, which re-checks every command.
 * - Not served, so never shown as facts: presence (hidden),
 *   edited time, thread counts, link previews. Receipts: server counts for my
 *   latest messages only; unread mentions: `/mentions` after my read-through.
 * - Message commands carry only a message id: the adapter remembers which
 *   conversation each loaded message belongs to.
 * - No realtime transport: `subscribe` never emits.
 * `API_COVERAGE_MATRIX.md` → "Messages & Meetings".
 */

export type MsgClient = ApiClientFor<paths>;
type Data<P extends keyof paths, M extends "get" | "post" | "patch" | "put" | "delete"> = ResponseDataIn<paths, P, M>;
type ApiConversation = Data<"/api/v1/conversations", "get">["items"][number];
type ApiMember = Data<"/api/v1/conversations/{id}/members", "get">["items"][number];
type ApiMe = Data<"/api/v1/conversations/{id}/access/me", "get">;
type ApiItem = Data<"/api/v1/conversations/{id}/timeline", "get">["items"][number];
type ApiMediaItem = Data<"/api/v1/conversations/{id}/media-timeline", "get">["items"][number];
type ApiAttachment = ApiMediaItem["attachments"][number];
type ApiInvitation = Data<"/api/v1/conversation-invitations", "get">["items"][number];
type SentApi = Data<"/api/v1/conversations/{id}/invitations", "get">["items"][number];
type ApiNotice = Data<"/api/v1/messaging-notifications", "get">["items"][number];

const toNotice = (dto: ApiNotice): MessagingNotice => ({
  id: dto.id,
  revision: dto.revision,
  conversationId: dto.conversationId,
  kind: dto.kind === "INVITATION" ? "invitation" : "message",
  messageId: dto.messageId,
  invitationId: dto.invitationId,
  read: dto.read,
  at: dto.createdAt,
});
/** One message as both timelines serve it (text timeline items have no attachments). */
const MESSAGE_CONDITIONAL: ReadonlySet<string> = new Set(["edit", "delete", "pin", "moderate"]);
type Item = Omit<ApiItem, "content" | "kind"> & { kind: ApiMediaItem["kind"]; text: string | null; attachments: ApiAttachment[]; sourceId?: string | null };
const fromTimeline = ({ content, ...item }: ApiItem): Item => ({ ...item, text: content?.text ?? null, attachments: [] });
const fromMedia = (item: ApiMediaItem): Item => ({ ...item });

/** Accepted upload types per kind (contract enums); anything else is refused before upload. */
const ACCEPTED: Record<Attachment["kind"], readonly string[]> = {
  image: IMAGE_MIME_TYPES,
  voice: [VOICE_MIME_TYPE],
  file: UPLOAD_MIME_TYPES,
};
const API_KIND = { image: "IMAGE", voice: "VOICE", file: "FILE" } as const;
const SEAM_KIND = { IMAGE: "image", VOICE: "voice", FILE: "file" } as const;

/** The signed-in user (from the session): the seam's `me`. */
export interface MessagingUser {
  id: string;
  name: string;
}

const PAGE = 100;
/** How many of my latest messages per page get a receipt read (one request each). */
const RECEIPTS = 20;
/** Receipt reads in flight at once for one conversation page. */
const RECEIPT_CONCURRENCY = 4;
const AUTHOR_WINDOW_MS = 48 * 3_600_000;


const unavailable = (requirement: string) => () => Promise.reject(new MessagingError("unavailable", `Messaging API: ${requirement}`));

/** Live-mode refusals for whole repositories: every method answers "unavailable" with the reason. */
function refused<T extends object>(requirement: string, supported: Partial<T> = {}): T {
  return new Proxy(supported as T, {
    get: (target, name) => (name in target ? target[name as keyof T] : typeof name === "string" && name !== "then" ? unavailable(requirement) : undefined),
  });
}

/** HTTP statuses → the messaging seam's codes. */
export async function mapped<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ApiHttpError) {
      const gate = apiReasonCodes(error).find((code) => SHARED_NOT_ENABLED_CODES.includes(code));
      if (gate) throw new MessagingError("unavailable", gate);
      if (error.status === 404) throw new MessagingError("not-found");
      // The public API strips domain 403 reasons: edit derives "window-expired" from the message itself (SH-C2).
      if (error.status === 403) throw new MessagingError("forbidden");
      if (error.status === 400 || error.status === 422) throw new MessagingError("invalid");
      if (error.status === 409) throw new MessagingError("invalid", "Changed elsewhere");
    }
    throw error;
  }
}

const KIND: Record<ApiConversation["kind"], ConversationKind> = { DM: "direct", PRIVATE_GROUP: "group", PROJECT: "channel", TEAM: "channel", COMPANY: "channel" };
const TAB: Record<ConversationTab, (kind: ConversationKind) => boolean> = {
  all: () => true,
  direct: (kind) => kind === "direct",
  groups: (kind) => kind === "group",
  channels: (kind) => kind === "channel",
};

/** Cursor pages ({items, nextCursor, hasMore?}) until the end. */
export async function allPages<T>(fetchPage: (cursor: string | undefined) => Promise<{ items: T[]; nextCursor?: string | null; hasMore?: boolean }>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await fetchPage(cursor);
    items.push(...page.items);
    if (!page.nextCursor || page.hasMore === false) return items;
    cursor = page.nextCursor;
  }
}

export function createApiMessaging(client: ApiClient, user: MessagingUser): MessagingRepository {
  // My own member row in any conversation (found through that conversation's access/me) is this person.
  const ME: MsgPerson = { id: user.id, name: user.name, initials: initialsOf(user.name) };
  const api: MsgClient = typedAs<paths>(client);
  /** messageId → conversationId, filled by every read. */
  const where = new Map<string, { conversationId: string; media: boolean }>();
  /** messageId → server sequence (SH-1 orders polled updates by it). */
  const sequences = new Map<string, string>();
  /** Attachment id → object URL of its downloaded bytes. */
  const urls = new Map<string, string>();
  /** Uploads staged by `upload` until `send` posts them into a conversation. */
  /**
   * `opId` is the server attachment id AND the Idempotency-Key seed of its create (one per attempt, rotated only after the row was
   * cancelled), `row` the server row once created and `readyId` set once it is READY: a retry of a failed send reuses them.
   */
  type StagedUpload = { blob: Blob; sha256: string; kind: Attachment["kind"]; name: string; mime: string; opId: string; row?: { id: string; revision: number }; readyId?: string };
  const staged = new Map<string, StagedUpload>();
  /** clientOpId → the message the server already accepted (a retry after a failed read-back never posts again). */
  const sentMessages = new Map<string, string>();
  const workspaceNames = new Map<string, Promise<string>>();
  /** clientOpId → the resource id and key of one conversation create (replayed on retry). */
  const creating = new Map<string, { id: string; key: string }>();

  // The default list leaves out archived and hidden conversations; `archived` lists only archived, non-hidden ones.
  const conversations = (archived = false) =>
    allPages<ApiConversation>(async (cursor) => (await api.request("get", "/api/v1/conversations", { query: { cursor, limit: PAGE, ...(archived ? { archived: "true" as const } : {}) } })).data);
  const roster = (id: string) => allPages<ApiMember>(async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/members", { path: { id }, query: { cursor, limit: PAGE } })).data);
  /** PATCH my private preferences with my preference revision; one re-read on a stale revision. */
  const patchMyPreferences = async (id: string, body: { archived: boolean } | { deleteForMe: true }) => {
    const myRevision = async () => revisionTag((await api.request("get", "/api/v1/conversations/{id}/settings", { path: { id } })).data.me.revision);
    let ifMatch = await myRevision();
    return retryOnConflict(
      () => api.request("patch", "/api/v1/conversations/{id}/preferences", { path: { id }, header: { "If-Match": ifMatch }, body }),
      async () => {
        ifMatch = await myRevision();
      },
    );
  };
  const accessMe = async (id: string): Promise<ApiMe> => (await api.request("get", "/api/v1/conversations/{id}/access/me", { path: { id } })).data;
  const readConversation = async (id: string) => {
    const { data, etag } = await api.request("get", "/api/v1/conversations/{id}", { path: { id } });
    return { conversation: data, tag: etag ?? revisionTag(data.revision) };
  };

  /** The workspace title of a channel (blank when the caller cannot read it). */
  const workspaceName = (kind: ApiConversation["kind"], id: string): Promise<string> => {
    const key = `${kind}:${id}`;
    let name = workspaceNames.get(key);
    if (!name) {
      const read =
        kind === "PROJECT"
          ? typedAs<ProjectPaths>(client).request("get", "/api/v1/projects/{id}", { path: { id } })
          : kind === "TEAM"
            ? typedAs<TeamPaths>(client).request("get", "/api/v1/teams/{id}", { path: { id } })
            : typedAs<CompanyPaths>(client).request("get", "/api/v1/companies/{id}", { path: { id } });
      name = read.then(
        ({ data }) => data.title,
        () => "",
      );
      workspaceNames.set(key, name);
    }
    return name;
  };
  const sourceOf = async (conversation: Pick<ApiConversation, "kind" | "sourceId">): Promise<MsgSource> => {
    if (conversation.kind === "DM" || conversation.kind === "PRIVATE_GROUP" || !conversation.sourceId) return { kind: "personal", workspaceId: null, name: "" };
    const kind = conversation.kind === "PROJECT" ? "project" : conversation.kind === "TEAM" ? "team" : "company";
    return { kind, workspaceId: conversation.sourceId, name: await workspaceName(conversation.kind, conversation.sourceId) };
  };

  const personOf = (member: ApiMember | undefined, me: ApiMe | null): MsgPerson => {
    if (!member) return { id: "", name: "", initials: "" };
    if (me && member.actorId === me.actorId) return ME;
    const name = member.displayName ?? "";
    return { id: member.actorId, name, initials: initialsOf(name), ...(member.state === "ACTIVE" || member.displayName ? {} : { deleted: true }) };
  };

  /** Visible messages that mention my membership after my read-through (only asked when something is unread). */
  const unreadMentions = async (row: ApiConversation) => {
    if (row.unreadCount === 0) return 0;
    const [progress, items] = await Promise.all([
      api.request("get", "/api/v1/conversations/{id}/progress", { path: { id: row.id } }).then(({ data }) => BigInt(data.readThrough)),
      allPages(async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/mentions", { path: { id: row.id }, query: { cursor, limit: PAGE } })).data),
    ]);
    return items.filter((item) => item.state === "VISIBLE" && BigInt(item.sequence) > progress).length;
  };

  const summaryOf = async (row: ApiConversation, blocks: ReadonlySet<string>, archived = false): Promise<ConversationSummary> => {
    const kind = KIND[row.kind];
    // Names: direct titles and the last author come from the roster (only read when needed).
    const needRoster = (kind === "direct" && !row.title) || row.lastMessage !== null;
    const [members, me, source, mentions] = await Promise.all([
      needRoster ? roster(row.id) : Promise.resolve([]),
      needRoster ? accessMe(row.id) : Promise.resolve(null),
      sourceOf(row),
      unreadMentions(row),
    ]);
    const other = kind === "direct" ? members.find((member) => me && member.actorId !== me.actorId) : undefined;
    const title = row.title ?? other?.displayName ?? "";
    const last = row.lastMessage;
    const author = last ? members.find((member) => member.id === last.memberId) : undefined;
    return {
      id: row.id,
      kind,
      title,
      initials: initialsOf(title),
      source,
      lastMessage: last
        ? {
            author: author?.displayName ?? "",
            mine: !!me && last.memberId === me.accessId,
            preview: last.text ?? "",
            kind: last.kind === "MEDIA" ? "file" : "text",
            at: last.createdAt,
          }
        : null,
      unread: row.unreadCount,
      mentions,
      muted: row.muted,
      blocked: kind === "direct" && blocks.has(row.id),
      archived,
    };
  };

  const activeBlocks = async () =>
    new Set(
      (await allPages<Data<"/api/v1/messaging/blocks", "get">["items"][number]>(async (cursor) => (await api.request("get", "/api/v1/messaging/blocks", { query: { cursor, limit: PAGE } })).data))
        .filter((block) => block.active)
        .map((block) => block.conversationId)
        .filter((id): id is string => id !== null),
    );

  const messageOf = (item: Item, members: readonly ApiMember[], me: ApiMe, context: { authorDelete: boolean; kind: ConversationKind; manage: boolean; byId: ReadonlyMap<string, Item> }): Message | null => {
    if (item.state === "HIDDEN") return null;
    where.set(item.id, { conversationId: item.conversationId, media: item.kind === "MEDIA" });
    sequences.set(item.id, item.sequence);
    const mine = item.memberId === me.accessId;
    const visible = item.state === "VISIBLE";
    const left = Date.parse(item.createdAt) + AUTHOR_WINDOW_MS - Date.now();
    const inWindow = left > 0;
    const hoursLeft = Math.ceil(left / 3_600_000);
    const replied = item.replyToId ? context.byId.get(item.replyToId) : undefined;
    const repliedAuthor = replied ? members.find((member) => member.id === replied.memberId) : undefined;
    return {
      id: item.id,
      conversationId: item.conversationId,
      author: personOf(
        members.find((member) => member.id === item.memberId),
        me,
      ),
      mine,
      createdAt: item.createdAt,
      editedAt: null,
      state: visible ? "visible" : item.state === "DELETED" ? "deleted" : "removed",
      body: visible ? (item.text ?? "") : "",
      replyTo: item.replyToId
        ? { id: item.replyToId, author: repliedAuthor?.displayName ?? "", excerpt: replied?.text?.slice(0, 120) ?? "", deleted: !!replied && replied.state !== "VISIBLE" }
        : null,
      attachments: item.attachments.filter((attachment) => attachment.status === "READY").map(attachmentOf),
      reactions: item.reactions,
      forwarded: item.kind === "FORWARD" || !!item.sourceId,
      pinned: item.pinned,
      mentionsMe: item.mentions.includes(me.accessId),
      taskLink: null,
      thread: null,
      parentId: item.threadId && item.threadId !== item.id ? item.threadId : null,
      alsoInConversation: false,
      receipt: null,
      clientOpId: null,
      fromBlocked: false,
      can: {
        editHoursLeft: mine && visible && inWindow ? hoursLeft : null,
        deleteForEveryone: !mine
          ? { allowed: false, reason: "not-author" }
          : !inWindow
            ? { allowed: false, reason: "window" }
            : context.kind === "channel" && !context.authorDelete
              ? { allowed: false, reason: "policy" }
              : { allowed: true, hoursLeft },
        pin: context.manage || context.kind !== "channel",
        moderate: context.manage && context.kind === "channel",
      },
    };
  };

  /** Everything a message mapping needs for one conversation. */
  const contextOf = async (id: string) => {
    const [members, me, { conversation }, policy] = await Promise.all([
      roster(id),
      accessMe(id),
      readConversation(id),
      api.request("get", "/api/v1/conversations/{id}/message-policy", { path: { id } }).then(
        ({ data }) => data.authorDelete,
        () => true,
      ),
    ]);
    return { members, me, kind: KIND[conversation.kind], authorDelete: policy, manage: me.capabilities.includes("membership.manage") };
  };
  const mapItems = (items: readonly Item[], context: Awaited<ReturnType<typeof contextOf>>) => {
    const byId = new Map(items.map((item) => [item.id, item]));
    return items.map((item) => messageOf(item, context.members, context.me, { ...context, byId })).filter((message): message is Message => message !== null);
  };

  /** Downloads each READY attachment once (bytes stay in the browser as an object URL). */
  const prefetch = async (items: readonly Item[]) => {
    const missing = items.flatMap((item) => item.attachments.filter((attachment) => attachment.status === "READY" && !urls.has(attachment.id)).map((attachment) => ({ item, attachment })));
    await Promise.all(
      missing.map(async ({ item, attachment }) => {
        const { data } = await api.request("get", "/api/v1/conversations/{id}/media-messages/{messageId}/attachments/{attachmentId}/download", {
          path: { id: item.conversationId, messageId: item.id, attachmentId: attachment.id },
        });
        const raw: unknown = data;
        if (raw instanceof Blob) urls.set(attachment.id, URL.createObjectURL(raw));
      }),
    );
  };
  function attachmentOf(attachment: ApiAttachment): Attachment {
    return {
      id: attachment.id,
      kind: SEAM_KIND[attachment.kind],
      name: attachment.filename,
      bytes: attachment.actualSize ?? attachment.expectedSize,
      ...(attachment.durationMs !== null ? { durationSec: Math.round(attachment.durationMs / 1000) } : {}),
      mime: attachment.mimeType,
      ...(urls.has(attachment.id) ? { url: urls.get(attachment.id) } : {}),
      shareable: true,
    };
  }
  /**
   * Receipts of my latest visible messages, as the server counts them after its
   * privacy rules (share flag, consent, blocks). Not sharing, unreadable or older
   * than the last RECEIPTS of mine → left null (nothing shown). Direct
   * conversations may show "seen"; groups and channels stop at "delivered".
   */
  const receiptsOf = async (conversationId: string, ordered: readonly Item[], context: Awaited<ReturnType<typeof contextOf>>) => {
    const mine = ordered.filter((item) => item.state === "VISIBLE" && item.memberId === context.me.accessId).slice(-RECEIPTS);
    // At most RECEIPT_CONCURRENCY requests at once: one open conversation must not take the server pool for itself (P11 capacity finding).
    const rows = await boundedMap(
      mine,
      RECEIPT_CONCURRENCY,
      async (item) => {
        try {
          const { data } = await api.request("get", "/api/v1/conversations/{id}/messages/{messageId}/receipts", { path: { id: conversationId, messageId: item.id } });
          if (!data.sharing || data.deliveredCount === null || data.readCount === null) return null;
          const receipt: NonNullable<Message["receipt"]> = context.kind === "direct" && data.readCount > 0 ? "seen" : data.deliveredCount > 0 ? "delivered" : "sent";
          return [item.id, receipt] as const;
        } catch (error) {
          if (error instanceof ApiHttpError && (error.status === 403 || error.status === 404)) return null;
          throw error;
        }
      },
    );
    return new Map(rows.filter((row) => row !== null));
  };

  const mapLoaded = async (items: readonly Item[], context: Awaited<ReturnType<typeof contextOf>>) => {
    await prefetch(items);
    return mapItems(items, context);
  };

  const located = (messageId: string) => {
    const at = where.get(messageId);
    if (!at) throw new MessagingError("not-found", "Message not loaded");
    return at;
  };
  const conversationOfMessage = (messageId: string) => located(messageId).conversationId;
  /** Edit / delete / pin / moderate are conditional on the message's current revision (contract: If-Match required). */
  const act = async (conversationId: string, body: RequestBodyIn<paths, "/api/v1/conversations/{id}/advanced-actions", "post">) => {
    let ifMatch: string | undefined;
    if ("messageId" in body && MESSAGE_CONDITIONAL.has(body.action)) {
      const current = where.get(body.messageId)?.media ? await mediaDetails(conversationId, body.messageId) : await details(conversationId, body.messageId);
      ifMatch = revisionTag(current.revision);
    }
    return api.request("post", "/api/v1/conversations/{id}/advanced-actions", {
      path: { id: conversationId },
      header: { "Idempotency-Key": newIdempotencyKey(), ...(ifMatch ? { "If-Match": ifMatch } : {}) },
      body,
    });
  };
  const details = async (conversationId: string, messageId: string): Promise<Item> =>
    fromTimeline((await api.request("get", "/api/v1/conversations/{id}/message-details/{messageId}", { path: { id: conversationId, messageId } })).data);
  /** A media message by id (text detail when it is not a media message). */
  const mediaDetails = async (conversationId: string, messageId: string): Promise<Item> =>
    fromMedia((await api.request("get", "/api/v1/conversations/{id}/media-messages/{messageId}", { path: { id: conversationId, messageId } })).data);
  /** The edit command itself (media caption or text); refusals are interpreted by `edit`. */
  const editMessage = async (conversationId: string, messageId: string, media: boolean, text: string) => {
    if (media) {
      const current = await mediaDetails(conversationId, messageId);
      await api.request("patch", "/api/v1/conversations/{id}/media-messages/{messageId}", {
        path: { id: conversationId, messageId },
        header: { "If-Match": revisionTag(current.revision), "Idempotency-Key": newIdempotencyKey() },
        body: { caption: text || null },
      });
      return oneMessage(conversationId, messageId, true);
    }
    if (!text) throw new MessagingError("invalid");
    await act(conversationId, { action: "edit", messageId, text });
    return oneMessage(conversationId, messageId);
  };
  const oneMessage = async (conversationId: string, messageId: string, media = false): Promise<Message> => {
    const [item, context] = await Promise.all([media ? mediaDetails(conversationId, messageId) : details(conversationId, messageId), contextOf(conversationId)]);
    const message = (await mapLoaded([item], context))[0];
    if (!message) throw new MessagingError("not-found");
    return message;
  };
  /**
   * The media timeline (GET /media-timeline): every page, plus the change cursor of the FIRST page. Changes made while the
   * later pages are read replay from that cursor (idempotent), so nothing falls between the history read and polling.
   */
  const mediaTimelineFeed = async (conversationId: string) => {
    const items: ApiMediaItem[] = [];
    let changeCursor: string | undefined;
    let cursor: string | undefined;
    for (;;) {
      const { data } = await api.request("get", "/api/v1/conversations/{id}/media-timeline", { path: { id: conversationId }, query: { cursor, limit: PAGE } });
      changeCursor ??= data.changeCursor;
      items.push(...data.items);
      if (!data.nextCursor || data.hasMore === false) return { items: items.map(fromMedia), changeCursor };
      cursor = data.nextCursor;
    }
  };
  const mediaTimeline = (conversationId: string) => mediaTimelineFeed(conversationId).then((feed) => feed.items);
  /** The other participant's member row in a direct conversation. */
  const otherOf = async (conversationId: string) => {
    const [members, me] = await Promise.all([roster(conversationId), accessMe(conversationId)]);
    return { other: members.find((member) => member.actorId !== me.actorId), me };
  };

  const conversationRepo: ConversationRepository = refused<ConversationRepository>(
    "every conversation call is mapped",
    {
      list: (tab, options = {}) =>
        mapped(async () => {
          const archived = options.archived === true;
          const [rows, blocks] = await Promise.all([conversations(archived), activeBlocks()]);
          const shown = rows.filter((row) => TAB[tab](KIND[row.kind]));
          const summaries = await Promise.all(shown.map((row) => summaryOf(row, blocks, archived)));
          // The API keeps id cursor order; newest activity first is the screen's order.
          const at = new Map(shown.map((row) => [row.id, row.lastActivityAt]));
          return summaries.sort((a, b) => Date.parse(at.get(b.id)!) - Date.parse(at.get(a.id)!));
        }),

      get: (id) =>
        mapped(async () => {
          let me: ApiMe;
          try {
            me = await accessMe(id);
          } catch (error) {
            if (error instanceof ApiHttpError && (error.status === 403 || error.status === 404)) return { access: "not-found" as const };
            throw error;
          }
          const [rows, blocks, members, pins, settings] = await Promise.all([
            conversations(),
            activeBlocks(),
            roster(id),
            allPages<ApiItem>(async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/pins", { path: { id }, query: { cursor, limit: PAGE } })).data),
            api.request("get", "/api/v1/conversations/{id}/settings", { path: { id } }).then((response) => response.data),
          ]);
          // An archived conversation is only in the archived list.
          let row = rows.find((candidate) => candidate.id === id);
          const archived = !row;
          if (!row) row = (await conversations(true)).find((candidate) => candidate.id === id);
          if (!row) return { access: "not-found" as const };
          const summary = await summaryOf(row, blocks, archived);
          const mine = members.find((member) => member.id === me.accessId);
          const active = members.filter((member) => member.state === "ACTIVE");
          const other = summary.kind === "direct" ? active.find((member) => member.actorId !== me.actorId) : undefined;
          const has = (capability: string) => me.capabilities.includes(capability);
          const detail: ConversationDetail = {
            ...summary,
            access: "member",
            memberCount: active.length,
            myRole: mine?.role === "ADMIN" ? "admin" : "member",
            workspaceAdmin: summary.kind === "channel" && has("membership.manage"),
            joinedAt: mine?.joinedAt ?? row.createdAt,
            joinedLater: !!mine?.historyAfter,
            other: other ? { ...personOf(other, me), presence: { kind: "hidden" } } : null,
            blockedBy: summary.blocked ? "me" : null,
            policy: null,
            // SEC-3 / OD-10: every value below is the server's (no hard-coded readback). Unset values fall back to the
            // server defaults: previews off, history from join, members may pin.
            linkPreviews: settings.me.linkPreviews ?? settings.linkPreviews ?? false,
            managedSettings: summary.kind === "direct" ? null : { linkPreviews: settings.linkPreviews ?? false, membersCanPin: settings.membersCanPin !== false },
            newcomerHistory: settings.newcomerHistory === "FULL" ? "full" : "from-join",
            canPost: has("message.send"),
            canPin: settings.membersCanPin === false ? has("membership.manage") : true,
            canManage: has("membership.manage"),
            threadUnread: 0,
            pinnedCount: pins.filter((item) => item.state === "VISIBLE").length,
            collapseBlocked: settings.me.collapseBlocked,
          };
          return detail;
        }),

      participants: (id) =>
        mapped(async () => {
          const [members, me] = await Promise.all([roster(id), accessMe(id)]);
          return members
            .filter((member) => member.state === "ACTIVE")
            .map((member): Participant => ({ ...personOf(member, me), role: member.role === "ADMIN" ? "admin" : "member", you: member.actorId === me.actorId }));
        }),

      // Exact-email discovery only; the answer never says whether an account exists.
      // OD-1: direct / private group conversations take the single approved CONVERSATION policy of the operator catalog.
      create: (input) =>
        mapped(async () => {
          if (input.personIds.length === 0) throw new MessagingError("invalid", "Choose at least one person");
          const retentionPolicyVersion = await catalogVersion(client, "CONVERSATION").catch((error: unknown) => {
            throw new MessagingError("unavailable", error instanceof Error ? error.message : "No approved retention policy");
          });
          // A retry of the same intent (clientOpId) replays the same id, key and body.
          const run = creating.get(input.clientOpId) ?? { id: newIdempotencyKey(), key: /^[0-9a-f-]{36}$/i.test(input.clientOpId) ? input.clientOpId : newIdempotencyKey() };
          creating.set(input.clientOpId, run);
          const { id } = run;
          const header = { "Idempotency-Key": run.key };
          const body =
            input.personIds.length === 1 && !input.name?.trim()
              ? { id, kind: "DM" as const, participants: [input.personIds[0]!] as [string], retentionPolicyVersion }
              : { id, kind: "PRIVATE_GROUP" as const, title: (input.name?.trim() || "").slice(0, 200), participants: input.personIds, retentionPolicyVersion };
          const { data } = await api.request("post", "/api/v1/conversations", { header, body });
          return data.id;
        }),

      // OD-10: my own view (link previews, collapse blocked) is a preference; newcomer history is the conversation's setting.
      updateSettings: (id, patch) =>
        mapped(async () => {
          const read = async () => (await api.request("get", "/api/v1/conversations/{id}/settings", { path: { id } })).data;
          let current = await read();
          if (patch.linkPreviews !== undefined || patch.collapseBlocked !== undefined) {
            current = (
              await api.request("patch", "/api/v1/conversations/{id}/preferences", {
                path: { id },
                header: { "If-Match": revisionTag(current.me.revision) },
                body: { ...(patch.linkPreviews !== undefined ? { linkPreviews: patch.linkPreviews } : {}), ...(patch.collapseBlocked !== undefined ? { collapseBlocked: patch.collapseBlocked } : {}) },
              })
            ).data;
          }
          if (patch.newcomerHistory !== undefined) {
            await api.request("patch", "/api/v1/conversations/{id}/settings", {
              path: { id },
              header: { "If-Match": revisionTag(current.revision) },
              body: { newcomerHistory: patch.newcomerHistory === "full" ? "FULL" : "FROM_JOIN" },
            });
          }
        }),

      updatePolicy: (id, patch) =>
        mapped(async () => {
          if (patch.authorDeleteForEveryone !== undefined) throw new MessagingError("unavailable", "Messaging API: the author-delete policy is read-only");
          const { data: current } = await api.request("get", "/api/v1/conversations/{id}/settings", { path: { id } });
          await api.request("patch", "/api/v1/conversations/{id}/settings", {
            path: { id },
            header: { "If-Match": revisionTag(current.revision) },
            body: {
              ...(patch.newcomerHistory !== undefined ? { newcomerHistory: patch.newcomerHistory === "full" ? ("FULL" as const) : ("FROM_JOIN" as const) } : {}),
              ...(patch.membersCanPin !== undefined ? { membersCanPin: patch.membersCanPin } : {}),
              ...(patch.linkPreviews !== undefined ? { linkPreviews: patch.linkPreviews } : {}),
            },
          });
        }),

      // OD-10: a conversation-level report goes to the conversation's moderators.
      report: (id, reason) => mapped(async () => void (await api.request("post", "/api/v1/conversations/{id}/reports", { path: { id }, body: { id: newIdempotencyKey(), reason: String(reason).slice(0, 2000) } }))),

      // SEC-6 (ADR 0046): moderators review conversation reports and message reports (the latter only inside
      // their own history window, as served). Non-moderators are refused by the server (403 → forbidden).
      reports: (id) =>
        mapped(async () => {
          const [conversationReports, messageReports] = await Promise.all([
            api.request("get", "/api/v1/conversations/{id}/reports", { path: { id } }).then((response) => response.data.items),
            allPages(async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/message-reports", { path: { id }, query: { cursor, limit: PAGE } })).data),
          ]);
          // The reporter's member id is served but never shown: the report dialog promises reporters privacy.
          const rows: ModerationReport[] = [
            ...conversationReports.map((r): ModerationReport => ({ id: r.id, kind: "conversation", messageId: null, reason: r.reason, state: r.state === "OPEN" ? "open" : "resolved", resolution: r.resolution, revision: r.revision, at: r.createdAt })),
            ...messageReports.map((r): ModerationReport => ({ id: r.id, kind: "message", messageId: r.messageId, reason: r.reason, state: r.state === "OPEN" ? "open" : "resolved", resolution: r.resolution, revision: r.revision, at: r.createdAt })),
          ];
          return rows.sort((a, b) => Number(b.state === "open") - Number(a.state === "open") || Date.parse(b.at) - Date.parse(a.at));
        }),

      resolveReport: (id, report, resolution) =>
        mapped(async () => {
          const note = resolution.trim().slice(0, 2000);
          if (report.kind === "message") {
            if (!note) throw new MessagingError("invalid", "A message report needs a resolution note");
            await api.request("post", "/api/v1/conversations/{id}/advanced-actions", {
              path: { id },
              header: { "Idempotency-Key": newIdempotencyKey(), "If-Match": revisionTag(report.revision) },
              body: { action: "resolve-report", reportId: report.id, reason: note },
            });
            return;
          }
          await api.request("post", "/api/v1/conversations/{id}/reports/{reportId}/resolve", {
            path: { id, reportId: report.id },
            header: { "If-Match": revisionTag(report.revision) },
            body: { resolution: note || null },
          });
        }),

      lookup: (query) =>
        mapped(async () => {
          const email = query.trim();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { people: [] };
          const { data } = await api.request("post", "/api/v1/social/discovery", { body: { email } });
          return { people: data.items.map((person) => ({ id: person.id, name: person.name, initials: initialsOf(person.name) })) };
        }),

      markRead: (id) =>
        mapped(async () => {
          const row = (await conversations()).find((candidate) => candidate.id === id);
          if (!row?.lastMessage) return;
          await api.request("post", "/api/v1/conversations/{id}/acknowledgements", {
            path: { id },
            header: { "Idempotency-Key": newIdempotencyKey() },
            body: { messageId: row.lastMessage.id, state: "READ" },
          });
        }),

      mute: (id, muted) =>
        mapped(async () => {
          const { data: current } = await api.request("get", "/api/v1/conversations/{id}/notification-settings", { path: { id } });
          await api.request("patch", "/api/v1/conversations/{id}/notification-settings", {
            path: { id },
            header: { "If-Match": revisionTag(current.revision), "Idempotency-Key": newIdempotencyKey() },
            body: { mode: muted ? "MUTED" : "ALL", quietStart: current.quietStart, quietEnd: current.quietEnd, mentionQuiet: current.mentionQuiet },
          });
        }),

      // Private member preferences: If-Match is my own preference revision (me.revision), not the settings revision.
      archive: (id, archived) => mapped(async () => void (await patchMyPreferences(id, { archived }))),
      // Hides the conversation and its history for me only; nothing changes for other members.
      deleteForMe: (id) => mapped(async () => void (await patchMyPreferences(id, { deleteForMe: true }))),

      leave: (id) =>
        mapped(async () => {
          const [members, me] = await Promise.all([roster(id), accessMe(id)]);
          const mine = members.find((member) => member.id === me.accessId);
          if (!mine) throw new MessagingError("not-found");
          await api.request("post", "/api/v1/conversations/{id}/leave", { path: { id }, header: { "If-Match": revisionTag(mine.revision) }, body: {} });
        }),

      rename: (id, name) =>
        mapped(async () => {
          const title = name.trim();
          if (!title || title.length > 200) throw new MessagingError("invalid");
          const { tag } = await readConversation(id);
          await api.request("patch", "/api/v1/conversations/{id}", { path: { id }, header: { "If-Match": tag }, body: { title } });
        }),

      // Invitations: each person joins after accepting.
      addPeople: (id, personIds) =>
        mapped(async () => {
          for (const userId of personIds) {
            const { tag } = await readConversation(id);
            await api.request("post", "/api/v1/conversations/{id}/invitations", {
              path: { id },
              header: { "If-Match": tag, "Idempotency-Key": newIdempotencyKey() },
              body: { id: crypto.randomUUID(), userId },
            });
          }
        }),

      removePerson: (id, personId) =>
        mapped(async () => {
          const member = (await roster(id)).find((candidate) => candidate.actorId === personId && candidate.state === "ACTIVE");
          if (!member) throw new MessagingError("not-found");
          await api.request("post", "/api/v1/conversations/{id}/members/{memberId}/remove", {
            path: { id, memberId: member.id },
            header: { "If-Match": revisionTag(member.revision) },
            body: {},
          });
        }),

      unreadCount: () => mapped(async () => (await conversations()).reduce((total, row) => total + row.unreadCount, 0)),

      // Rail badge: unread mentions across the workspace's channels I am admitted to.
      workspaceMentions: (workspaceId) =>
        mapped(async () => {
          const channels = (await conversations()).filter((row) => KIND[row.kind] === "channel" && row.sourceId === workspaceId);
          return (await Promise.all(channels.map(unreadMentions))).reduce((total, count) => total + count, 0);
        }),

      // Recipient-only: the server lists PENDING, unexpired invitations it still authorises (no conversation title is served).
      invitations: () =>
        mapped(async () =>
          (await allPages<ApiInvitation>(async (cursor) => (await api.request("get", "/api/v1/conversation-invitations", { query: { cursor, limit: PAGE } })).data))
            .filter((row) => row.state === "PENDING" && Date.parse(row.expiresAt) > Date.now())
            .map((row) => ({ id: row.id, revision: row.revision, conversationId: row.conversationId, kind: KIND[row.kind], inviterName: row.inviterDisplayName ?? null, expiresAt: row.expiresAt })),
        ),

      // If-Match = the invitation revision; a revoked / expired / already-answered one comes back 409 / 404 (shown, never retried).
      respondInvitation: (invitation, accept) =>
        mapped(async () => {
          const call = { path: { invitationId: invitation.id }, header: { "If-Match": revisionTag(invitation.revision) }, body: {} };
          const { data } = accept
            ? await api.request("post", "/api/v1/conversation-invitations/{invitationId}/accept", call)
            : await api.request("post", "/api/v1/conversation-invitations/{invitationId}/decline", call);
          return data.conversationId;
        }),

      // Email offers: If-Match = the conversation revision, a fresh offer id + Idempotency-Key per attempt (no automatic resend).
      inviteByEmail: (id, email) =>
        mapped(async () => {
          const { tag } = await readConversation(id);
          const { data } = await api.request("post", "/api/v1/conversations/{id}/email-invitations", {
            path: { id },
            header: { "If-Match": tag, "Idempotency-Key": newIdempotencyKey() },
            body: { id: crypto.randomUUID(), email: email.trim() },
          });
          return toEmailOffer(data, email.trim());
        }),

      revokeEmailOffer: (id, offer) =>
        mapped(async () => {
          const { data } = await api.request("post", "/api/v1/conversations/{id}/email-invitations/{invitationId}/revoke", {
            path: { id, invitationId: offer.id },
            header: { "If-Match": revisionTag(offer.revision) },
            body: {},
          });
          return toEmailOffer(data, offer.email);
        }),

      emailOfferStatus: (id, offer) =>
        mapped(async () => toEmailOffer((await api.request("get", "/api/v1/conversations/{id}/email-invitations/{invitationId}", { path: { id, invitationId: offer.id } })).data, offer.email)),

      sentInvitations: (id) =>
        mapped(async () =>
          (await allPages<SentApi>(async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/invitations", { path: { id }, query: { cursor, limit: PAGE } })).data))
            .filter((row) => row.state === "PENDING" && Date.parse(row.expiresAt) > Date.now())
            .map((row) => ({ id: row.id, revision: row.revision, inviterName: row.inviterDisplayName?.trim() || null, expiresAt: row.expiresAt })),
        ),

      revokeInvitation: (id, invitation) =>
        mapped(async () => {
          await api.request("post", "/api/v1/conversations/{id}/invitations/{invitationId}/revoke", { path: { id, invitationId: invitation.id }, header: { "If-Match": revisionTag(invitation.revision) }, body: {} });
        }),

      // The proof goes only in the header; a malformed / wrong-account / expired / used proof is the same 404.
      claimEmailInvitation: (invitationId, proof) =>
        mapped(async () => {
          const { data: row } = await api.request("post", "/api/v1/conversation-invitations/{invitationId}/claim-email", {
            path: { invitationId },
            header: { "If-Match": revisionTag(1), "X-Invitation-Proof": proof },
            body: {},
          });
          return { id: row.id, revision: row.revision, conversationId: row.conversationId, kind: KIND[row.kind], inviterName: row.inviterDisplayName ?? null, expiresAt: row.expiresAt };
        }),

      notices: () =>
        mapped(async () =>
          (await allPages<ApiNotice>(async (cursor) => (await api.request("get", "/api/v1/messaging-notifications", { query: { cursor, limit: PAGE } })).data))
            .map(toNotice)
            .sort((a, b) => b.at.localeCompare(a.at)),
        ),

      readNotice: (notice) =>
        mapped(async () => {
          if (notice.read) return;
          await api.request("post", "/api/v1/messaging-notifications/{noticeId}/read", { path: { noticeId: notice.id }, header: { "If-Match": revisionTag(notice.revision) }, body: {} });
        }),
    },
  );

  /** Mentions are written as @[Name](actorId); the API takes member ids. */
  const mentionIds = (text: string, members: readonly ApiMember[]) =>
    [
      ...new Set(
        [...text.matchAll(/@\[[^\]]*\]\(([^)]+)\)/g)]
          .map((match) => members.find((member) => member.actorId === match[1] && member.state === "ACTIVE")?.id)
          .filter((id): id is string => !!id),
      ),
    ];

  /**
   * Posts each staged upload into the conversation: create (INITIATED) → bytes (complete) → READY attachment ids.
   * Nothing is ever shown as sent unless the server says READY. If completion is refused (the scanner / file
   * policy answers 403, or the file is REJECTED), the half-made upload and any earlier ones of this send are
   * cancelled (best effort) and the send fails with a policy error that the composer shows.
   */
  const cancelRow = (conversationId: string, upload: StagedUpload) => {
    const row = upload.row;
    // The row is gone (or going): the next attempt is a NEW operation with a new id and key.
    upload.row = undefined;
    upload.readyId = undefined;
    upload.opId = crypto.randomUUID();
    if (!row) return Promise.resolve();
    return api
      .request("post", "/api/v1/conversations/{id}/attachments/{attachmentId}/cancel", {
        path: { id: conversationId, attachmentId: row.id },
        header: { "If-Match": revisionTag(row.revision) },
        body: {},
      })
      .then(() => undefined, () => undefined);
  };

  /**
   * Posts each staged upload into the conversation: create (INITIATED) → bytes (complete) → READY attachment ids.
   * Nothing is ever shown as sent unless the server says READY. The staged upload is KEPT (with its server row and READY id)
   * until the message itself is accepted, so a retry of the same send (same clientOpId) reuses what already exists: the
   * create replays by its stable id/key, a READY attachment is not uploaded again. If completion is refused (the scanner /
   * file policy answers 403, or the file is REJECTED), the half-made upload and the earlier ones of this send are cancelled
   * (best effort), the next attempt starts them afresh, and the send fails with a policy error that the composer shows.
   */
  const postAttachments = async (conversationId: string, attachments: readonly Attachment[]) => {
    const ids: string[] = [];
    const uploads = attachments.map((attachment) => {
      const upload = staged.get(attachment.id);
      if (!upload) throw new MessagingError("invalid", "Messaging API: attachment was not staged by upload");
      return upload;
    });
    const cleanUp = () => Promise.all(uploads.map((upload) => cancelRow(conversationId, upload)));
    for (const upload of uploads) {
      if (upload.readyId) {
        ids.push(upload.readyId);
        continue;
      }
      // With no malware scanner the server refuses the create itself (403, ADR 0068): nothing was made, say so.
      const { data: created } = await api
        .request("post", "/api/v1/conversations/{id}/attachments", {
          path: { id: conversationId },
          header: { "Idempotency-Key": `attachment:${upload.opId}` },
          body: { id: upload.opId, filename: upload.name, expectedSize: upload.blob.size, sha256: upload.sha256, kind: API_KIND[upload.kind], mimeType: upload.mime } as RequestBodyIn<
            paths,
            "/api/v1/conversations/{id}/attachments",
            "post"
          >,
        })
        .catch(async (error: unknown) => {
          if (error instanceof ApiHttpError && error.status === 403) {
            await cleanUp();
            throw new MessagingError("policy", "attachment-blocked");
          }
          throw error;
        });
      upload.row = { id: created.id, revision: created.revision };
      let done: Data<"/api/v1/conversations/{id}/attachments/{attachmentId}/complete", "post">;
      try {
        // A replayed create of an attachment that already became READY (the earlier complete answer was lost): nothing to upload.
        done = created.status === "READY" ? created : (
          await api.request("post", "/api/v1/conversations/{id}/attachments/{attachmentId}/complete", {
            path: { id: conversationId, attachmentId: created.id },
            body: upload.blob,
          })
        ).data;
      } catch (error) {
        // A policy refusal is final for this attempt; a transient failure keeps the row so the retry reuses it.
        if (error instanceof ApiHttpError && error.status === 403) {
          await cleanUp();
          throw new MessagingError("policy", "attachment-blocked");
        }
        throw error;
      }
      if (done.status !== "READY") {
        await cleanUp();
        throw new MessagingError("policy", "attachment-blocked");
      }
      upload.row = { id: done.id, revision: done.revision };
      upload.readyId = done.id;
      urls.set(done.id, URL.createObjectURL(upload.blob));
      ids.push(done.id);
    }
    return ids;
  };

  const sha256 = async (blob: Blob) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

  const messageRepo: MessageRepository = refused<MessageRepository>("not in the API", {
    page: (conversationId) =>
      mapped(async (): Promise<MessagePage> => {
        const [feed, context, progress] = await Promise.all([
          mediaTimelineFeed(conversationId),
          contextOf(conversationId),
          api.request("get", "/api/v1/conversations/{id}/progress", { path: { id: conversationId } }).then(({ data }) => data),
        ]);
        const items = feed.items;
        const ordered = [...items].sort((a, b) => (BigInt(a.sequence) < BigInt(b.sequence) ? -1 : 1));
        const [mappedMessages, receipts] = await Promise.all([mapLoaded(ordered, context), receiptsOf(conversationId, ordered, context)]);
        const messages = mappedMessages.map((message) => (receipts.has(message.id) ? { ...message, receipt: receipts.get(message.id)! } : message));
        const readThrough = BigInt(progress.readThrough);
        const unread = ordered.filter((item) => item.state === "VISIBLE" && item.memberId !== context.me.accessId && BigInt(item.sequence) > readThrough);
        const mine = context.members.find((member) => member.id === context.me.accessId);
        const result: MessagePage = {
          items: messages,
          firstUnreadId: unread[0]?.id ?? null,
          unreadCount: unread.length,
          joinedLater: !!mine?.historyAfter,
          joinedAt: mine?.joinedAt ?? "",
        };
        if (feed.changeCursor) pageFeedCursors.set(result, feed.changeCursor);
        return result;
      }),

    /*
     * One thread is two server feeds: `threads` (text and forwards) and `media-threads` (every kind, with attachments).
     * Both are read to the end (cursor paging), merged by id (the media feed's richer row wins) and ordered by sequence,
     * so a media reply is never missing and nothing is cached across calls.
     */
    thread: (conversationId, parentId) =>
      mapped(async () => {
        const [textItems, mediaItems, context] = await Promise.all([
          allPages<ApiItem>(
            async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/threads/{messageId}", { path: { id: conversationId, messageId: parentId }, query: { cursor, limit: PAGE } })).data,
          ),
          allPages<ApiMediaItem>(
            async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/media-threads/{messageId}", { path: { id: conversationId, messageId: parentId }, query: { cursor, limit: PAGE } })).data,
          ),
          contextOf(conversationId),
        ]);
        const merged = new Map<string, Item>();
        for (const item of textItems) merged.set(item.id, fromTimeline(item));
        for (const item of mediaItems) merged.set(item.id, fromMedia(item));
        const parent = merged.get(parentId) ?? (await details(conversationId, parentId));
        const replies = [...merged.values()].filter((item) => item.id !== parentId).sort((a, b) => (BigInt(a.sequence) < BigInt(b.sequence) ? -1 : 1));
        const [mappedParent, ...mappedReplies] = await mapLoaded([parent, ...replies], context);
        if (!mappedParent) throw new MessagingError("not-found");
        return { parent: mappedParent, replies: mappedReplies };
      }),

    send: (conversationId, input) =>
      mapped(async () => {
        const text = input.body.trim();
        const attachments = input.attachments ?? [];
        if (!text && !attachments.length) throw new MessagingError("invalid");
        if (text.length > 8000) throw new MessagingError("too-long");
        const members = await roster(conversationId);
        const mentions = mentionIds(text, members);
        const replyToId = input.parentId ?? input.replyToId;
        if (attachments.length) {
          const accepted = sentMessages.get(input.clientOpId);
          if (accepted) return oneMessage(conversationId, accepted, true);
          const ids = await postAttachments(conversationId, attachments);
          const { data } = await api.request("post", "/api/v1/conversations/{id}/media-messages", {
            path: { id: conversationId },
            header: { "Idempotency-Key": input.clientOpId },
            body: { id: crypto.randomUUID(), caption: text || null, attachments: ids, ...(replyToId ? { replyToId } : {}), mentions } as RequestBodyIn<
              paths,
              "/api/v1/conversations/{id}/media-messages",
              "post"
            >,
          });
          // The server has the message: the staged uploads are spent, and a retry of this send must not post again.
          sentMessages.set(input.clientOpId, data.id);
          for (const attachment of attachments) staged.delete(attachment.id);
          return oneMessage(conversationId, data.id, true);
        }
        const { data } = await api.request("post", "/api/v1/conversations/{id}/advanced-actions", {
          path: { id: conversationId },
          header: { "Idempotency-Key": input.clientOpId },
          body: { action: "compose", id: crypto.randomUUID(), text, ...(replyToId ? { replyToId } : {}), mentions },
        });
        return oneMessage(conversationId, data.resourceId);
      }),

    // Text messages edit their text; media messages edit their caption.
    edit: (messageId, body) =>
      mapped(async () => {
        const { conversationId, media } = located(messageId);
        const text = body.trim();
        try {
          return await editMessage(conversationId, messageId, media, text);
        } catch (error) {
          // SH-C2: a refusal is "edit window closed" only when the server's own createdAt shows the 48 h author
          // window (messaging-policy authorWindowOpen) has passed; otherwise the generic refusal stands.
          if (error instanceof ApiHttpError && error.status === 403) {
            const current = await (media ? mediaDetails : details)(conversationId, messageId).catch(() => null);
            if (current && Date.now() > Date.parse(current.createdAt) + AUTHOR_WINDOW_MS) throw new MessagingError("window-expired");
          }
          throw error;
        }
      }),

    deleteForEveryone: (messageId) => mapped(async () => void (await act(conversationOfMessage(messageId), { action: "delete", messageId }))),
    deleteForMe: (messageId) => mapped(async () => void (await act(conversationOfMessage(messageId), { action: "hide", messageId }))),
    moderate: (messageId) => mapped(async () => void (await act(conversationOfMessage(messageId), { action: "moderate", messageId, reason: "moderation" }))),

    react: (messageId, emoji) =>
      mapped(async () => {
        const { conversationId, media } = located(messageId);
        const current = media ? await mediaDetails(conversationId, messageId) : await details(conversationId, messageId);
        const active = !current.reactions.some((reaction) => reaction.emoji === emoji && reaction.mine);
        await act(conversationId, { action: "reaction", messageId, emoji, active });
      }),

    pin: (messageId, pinned) => mapped(async () => void (await act(conversationOfMessage(messageId), { action: "pin", messageId, active: pinned }))),

    pinned: (conversationId) =>
      mapped(async () => {
        const [items, context] = await Promise.all([
          allPages<ApiItem>(async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/pins", { path: { id: conversationId }, query: { cursor, limit: PAGE } })).data),
          contextOf(conversationId),
        ]);
        return mapLoaded(items.map(fromTimeline), context);
      }),

    // Every READY attachment of the conversation, newest first.
    media: (conversationId) =>
      mapped(async () => {
        const [items, context] = await Promise.all([mediaTimeline(conversationId), contextOf(conversationId)]);
        const withFiles = items.filter((item) => item.state === "VISIBLE" && item.attachments.some((attachment) => attachment.status === "READY"));
        const messages = await mapLoaded(withFiles, context);
        return messages
          .flatMap((message) => message.attachments.map((attachment) => ({ message, attachment })))
          .sort((a, b) => Date.parse(b.message.createdAt) - Date.parse(a.message.createdAt));
      }),

    // Conversations I may post in; the source conversation itself is left out.
    forwardTargets: (messageId) =>
      mapped(async () => {
        const source = conversationOfMessage(messageId);
        const [rows, blocks] = await Promise.all([conversations(), activeBlocks()]);
        const targets = rows.filter((row) => row.id !== source && row.writable);
        const summaries = await Promise.all(targets.map((row) => summaryOf(row, blocks)));
        return summaries.filter((summary) => !summary.blocked).map((summary) => ({ conversationId: summary.id, title: summary.title, kind: summary.kind, source: summary.source, canPost: true }));
      }),

    forward: (messageId, targetId, clientOpId) =>
      mapped(async () => {
        const { conversationId, media } = located(messageId);
        if (media) {
          await api.request("post", "/api/v1/conversations/{id}/media-forwards", {
            path: { id: targetId },
            header: { "Idempotency-Key": clientOpId },
            body: { id: crypto.randomUUID(), sourceConversationId: conversationId, sourceId: messageId },
          });
          return;
        }
        await api.request("post", "/api/v1/conversations/{id}/advanced-actions", {
          path: { id: targetId },
          header: { "Idempotency-Key": clientOpId },
          body: { action: "forward", id: crypto.randomUUID(), sourceConversationId: conversationId, sourceId: messageId },
        });
      }),

    report: (messageId, reason) => mapped(async () => void (await act(conversationOfMessage(messageId), { action: "report", id: crypto.randomUUID(), messageId, reason }))),

    // OD-11: text search over the caller's current conversations (one or all); `has` supports only links; no media / OCR search.
    search: (query, filters) =>
      mapped(async () => {
        if (filters.has && filters.has !== "link") throw new MessagingError("unavailable", "Messaging API: search finds text and links only (no file, image or voice search)");
        let fromMemberId: string | undefined;
        if (filters.from) {
          if (!filters.in) throw new MessagingError("unavailable", "Messaging API: filtering by person needs a conversation");
          const member = (await contextOf(filters.in)).members.find((entry) => entry.actorId === filters.from || entry.id === filters.from);
          if (!member) return [];
          fromMemberId = member.id;
        }
        const hits = await allPages<{ conversationId: string; conversationTitle: string | null; message: ApiItem }>(
          async (cursor) =>
            (
              await api.request("get", "/api/v1/messaging/search", {
                query: {
                  q: query,
                  cursor,
                  limit: 50,
                  ...(filters.in ? { conversationId: filters.in } : {}),
                  ...(fromMemberId ? { fromMemberId } : {}),
                  ...(filters.has ? { has: "link" as const } : {}),
                  ...(filters.after ? { after: filters.after } : {}),
                  ...(filters.before ? { before: filters.before } : {}),
                },
              })
            ).data,
        );
        const results: SearchHit[] = [];
        for (const conversationId of [...new Set(hits.map((hit) => hit.conversationId))]) {
          const [context, row] = await Promise.all([contextOf(conversationId), readConversation(conversationId)]);
          const source = await sourceOf(row.conversation);
          const own = hits.filter((hit) => hit.conversationId === conversationId);
          for (const message of await mapLoaded(own.map((hit) => fromTimeline(hit.message)), context)) {
            results.push({ message, conversationId, conversationTitle: own[0]!.conversationTitle ?? row.conversation.title ?? "", kind: context.kind, source });
          }
        }
        return results;
      }),

    /** A send was discarded (or its entry removed): cancel what the server already holds for its staged uploads, then forget them. */
    releaseAttachments: (conversationId, attachments) =>
      mapped(async () => {
        for (const attachment of attachments) {
          const upload = staged.get(attachment.id);
          if (!upload) continue;
          await cancelRow(conversationId, upload);
          staged.delete(attachment.id);
        }
      }),

    /**
     * Stages a file or a voice clip (the seam has no conversation here): reads the
     * picked / recorded bytes from their object URL and checks them against the
     * contract's accepted types. `send` uploads them into the conversation.
     */
    upload: (file, onProgress) =>
      mapped(async (): Promise<Attachment> => {
        if (!ACCEPTED[file.kind].includes(file.mime)) throw new MessagingError("invalid", `Messaging API: ${file.mime || "this type"} is not accepted for ${file.kind}`);
        if (!file.url) throw new MessagingError("invalid", "Messaging API: no file content");
        const blob = await (await fetch(file.url)).blob();
        // Server file policy mirrored before anything is staged (shared limits: 10 MiB, 46 B..10 MiB for voice WAV).
        const problem = file.kind === "voice" ? checkVoiceUpload({ type: file.mime, size: blob.size }) : (() => { const checked = checkUpload({ name: file.name, type: file.mime, size: blob.size }); return checked.ok ? null : checked.problem; })();
        if (problem === "too-large") throw new MessagingError("too-large");
        if (problem) throw new MessagingError("invalid", `Messaging API: ${problem === "empty" ? "the file is empty" : `${file.mime} is not accepted for ${file.kind}`}`);
        const id = crypto.randomUUID();
        staged.set(id, { blob, sha256: await sha256(blob), kind: file.kind, name: file.name, mime: file.mime, opId: id });
        onProgress?.(1);
        return {
          id,
          kind: file.kind,
          name: file.name,
          bytes: blob.size,
          ...(file.durationSec !== undefined ? { durationSec: file.durationSec } : {}),
          mime: file.mime,
          url: file.url,
          shareable: true,
        };
      }),
  });

  const channelRepo: ChannelRepository = refused<ChannelRepository>(
    "creating a channel and the workspace channel defaults (newcomer history, members-can-pin) are not mapped: the API takes participants and has only the author-delete policy",
    {
      list: (workspaceId) =>
        mapped(async () => {
          const [rows, blocks] = await Promise.all([conversations(), activeBlocks()]);
          return Promise.all(rows.filter((row) => KIND[row.kind] === "channel" && row.sourceId === workspaceId).map((row) => summaryOf(row, blocks)));
        }),
    },
  );

  // Blocks are per direct conversation: a person is blocked through our direct conversation with them.
  type ApiBlock = Data<"/api/v1/messaging/blocks", "get">["items"][number];
  const blockRows = () =>
    allPages<ApiBlock>(async (cursor) => (await api.request("get", "/api/v1/messaging/blocks", { query: { cursor, limit: PAGE } })).data).then((rows) => rows.filter((row) => row.active));
  /** The contact-block state of a direct conversation (its ETag guards the change). */
  const contactBlock = async (conversationId: string) => {
    const { data, etag } = await api.request("get", "/api/v1/conversations/{id}/contact-block", { path: { id: conversationId } });
    return { block: data, tag: etag ?? revisionTag(data.revision) };
  };
  const directWith = async (personId: string) => {
    for (const row of (await conversations()).filter((candidate) => candidate.kind === "DM")) {
      const { other } = await otherOf(row.id);
      if (other?.actorId === personId) return row.id;
    }
    throw new MessagingError("not-found", "No direct conversation with this person");
  };

  const settingsRepo: MessagingSettingsRepository = refused<MessagingSettingsRepository>(
    "global receipt / last-seen / online / typing / who-can-message / quiet-hours settings are not in the API (only notifications on/off and web push)",
    {
      blocked: () =>
        mapped(async () => {
          const people: MsgPerson[] = [];
          for (const block of await blockRows()) {
            if (!block.conversationId) continue;
            const { other, me } = await otherOf(block.conversationId);
            if (other) people.push(personOf(other, me));
          }
          return people;
        }),

      block: (personId) =>
        mapped(async () => {
          const conversationId = await directWith(personId);
          const { block, tag } = await contactBlock(conversationId);
          if (block.active) return;
          await api.request("post", "/api/v1/messaging/blocks", { header: { "If-Match": tag, "Idempotency-Key": newIdempotencyKey() }, body: { conversationId, active: true } });
        }),

      unblock: (personId) =>
        mapped(async () => {
          const conversationId = await directWith(personId);
          const { block, tag } = await contactBlock(conversationId);
          if (!block.active || !block.id) return;
          await api.request("post", "/api/v1/messaging/blocks", { header: { "If-Match": tag, "Idempotency-Key": newIdempotencyKey() }, body: { blockId: block.id, active: false } });
        }),
    },
  );

  const work = createWorkSources(client);
  return {
    me: ME,
    conversations: conversationRepo,
    messages: messageRepo,
    channels: channelRepo,
    settings: settingsRepo,
    ...createApiMeetings(api, { me: ME, mapped, allPages, workspaceName, work, retention: () => catalogVersion(client, "MEETING") }),
    announcements: createApiAnnouncements(api, { mapped, allPages, workspaceName, work }),
    // P08 shared completion (SH-1…SH-6): one adapter per workstream, composed here only.
    shared: createApiShared({
      client,
      api,
      me: ME,
      mapped,
      allPages,
      workspaceName,
      work,
      // SH-1: polled / recovered messages go through the page read's own mapper (authors, rights, attachments, receipts).
      mapFeedMessages: async (conversationId, items) => {
        const context = await contextOf(conversationId);
        const ordered = items.map(fromMedia).sort((a, b) => (BigInt(a.sequence) < BigInt(b.sequence) ? -1 : 1));
        const [mappedMessages, receipts] = await Promise.all([mapLoaded(ordered, context), receiptsOf(conversationId, ordered, context)]);
        return mappedMessages.map((message) => (receipts.has(message.id) ? { ...message, receipt: receipts.get(message.id)! } : message));
      },
      sequenceOf: (messageId) => sequences.get(messageId),
    }),
    // No realtime transport in the contract: nothing is emitted (never simulated).
    subscribe: () => () => undefined,
  };
}

/**
 * Live mode without a signed-in session: the caller's identity is unknown, so
 * every messaging call fails explicitly (never mock data, never a guessed "me").
 */
export function createUnavailableMessaging(): MessagingRepository {
  const reason = "Messaging API: no signed-in session — the caller's identity is unknown";
  const none = refused<object>(reason);
  return {
    me: { id: "", name: "", initials: "" },
    conversations: none as ConversationRepository,
    messages: none as MessageRepository,
    channels: none as ChannelRepository,
    settings: none as MessagingSettingsRepository,
    meetings: none as MessagingRepository["meetings"],
    minutes: none as MessagingRepository["minutes"],
    announcements: none as MessagingRepository["announcements"],
    subscribe: () => () => undefined,
  };
}
