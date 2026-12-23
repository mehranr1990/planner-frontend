import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { ResponseDataIn } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import { MessagingError } from "../messaging-repositories";
import type { MsgSource } from "../messaging-domain";
import type { SharedContext } from "./context";

/*
 * P08 SH-2 · message search, media search and revision history.
 *
 * Everything here is what the server returns for the CALLER'S CURRENT
 * membership: search only covers conversations the caller is an active
 * member of (the server skips the rest without disclosing them), revision
 * history is author-only (403 for anyone else, 404 once the message is not
 * VISIBLE), and nothing is cached or synthesised on the client (no
 * "revision 1" projection, no history for a message the caller cannot read).
 * Server oddities that matter here:
 *  - search cursor is the createdAt of the last hit; the page is the newest
 *    `limit` hits across the caller's conversations (409 SEARCH_SCOPE_TOO_LARGE
 *    over 100 conversations: the caller must pick one conversation);
 *  - revisions are listed oldest first by the server; the history shows the
 *    edits (prior versions) the server stored, never the current text;
 *  - media-search has only `q` (min 1): pinned / mention information is read
 *    from the `pinned` / `mentions` fields of what the server returned.
 */

type Data<P extends keyof paths> = ResponseDataIn<paths, P, "get">;
type ApiSearchHit = Data<"/api/v1/messaging/search">["items"][number];
type ApiMediaItem = Data<"/api/v1/conversations/{id}/media-search">["items"][number];

export const SEARCH_LIMIT = 25;
export const MEDIA_LIMIT = 50;
export const SEARCH_MIN_LENGTH = 2;

export interface SearchQuery {
  q: string;
  conversationId?: string;
  /** Member id inside `conversationId` (needs a conversation). */
  fromMemberId?: string;
  has?: "link";
  /** Inclusive UTC days "YYYY-MM-DD". */
  after?: string;
  before?: string;
  cursor?: string;
  limit?: number;
}

export interface SearchResultItem {
  conversationId: string;
  conversationTitle: string;
  kind: "direct" | "group" | "channel";
  source: MsgSource;
  messageId: string;
  /** The server's state; only VISIBLE hits carry text. */
  state: "VISIBLE" | "DELETED" | "HIDDEN" | "UNAVAILABLE";
  text: string | null;
  createdAt: string;
  authorName: string;
  mine: boolean;
  pinned: boolean;
}

export interface SearchPage {
  items: SearchResultItem[];
  /** Null when the server has no further page. */
  nextCursor: string | null;
}

export interface Revision {
  revision: number;
  text: string;
  editedAt: string;
}

export interface MediaRevision {
  revision: number;
  caption: string | null;
  editedAt: string;
}

export interface RevisionPage<T> {
  /** Oldest first, exactly as the server lists them. */
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface MediaAttachmentInfo {
  id: string;
  kind: "FILE" | "IMAGE" | "VOICE";
  filename: string;
  mimeType: string;
  status: "INITIATED" | "READY" | "REJECTED" | "DELETED";
}

export interface MediaEntry {
  id: string;
  sequence: string;
  kind: "TEXT" | "FORWARD" | "MEDIA";
  state: "VISIBLE" | "DELETED" | "HIDDEN" | "UNAVAILABLE";
  memberId: string;
  authorName: string;
  mine: boolean;
  createdAt: string;
  /** Caption / text; null unless VISIBLE. */
  text: string | null;
  attachments: MediaAttachmentInfo[];
  pinned: boolean;
  /** True when the server lists the caller's membership among the mentions. */
  mentionsMe: boolean;
}

export interface MediaPage {
  items: MediaEntry[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface RosterEntry {
  /** Member id (the value `fromMemberId` takes). */
  memberId: string;
  name: string;
  you: boolean;
}

export interface Sh2Repository {
  /** One server page of global search (cursor paging; filters are applied by the server). */
  searchPage(query: SearchQuery): Promise<SearchPage>;
  /** The conversation's roster (for the sender filter); a refusal when the caller is no longer a member. */
  roster(conversationId: string): Promise<RosterEntry[]>;
  /** Edit history of one of my text messages (author-only on the server). */
  messageRevisions(conversationId: string, messageId: string, cursor?: string): Promise<RevisionPage<Revision>>;
  /** Edit history of one of my media-message captions (author-only on the server). */
  mediaRevisions(conversationId: string, messageId: string, cursor?: string): Promise<RevisionPage<MediaRevision>>;
  /** Media-search (`q` min 1) in one conversation. */
  mediaSearch(conversationId: string, query: { q: string; cursor?: string; limit?: number }): Promise<MediaPage>;
  /** The conversation's media timeline page (no text needed): used for the pinned / mentioning-me views. */
  mediaBrowse(conversationId: string, query?: { cursor?: string; limit?: number }): Promise<MediaPage>;
}

const KIND = { DM: "direct", PRIVATE_GROUP: "group", PROJECT: "channel", TEAM: "channel", COMPANY: "channel" } as const;
const PAGE = 100;

export function createApiSh2(context: SharedContext): Sh2Repository {
  const { api, me, mapped } = context;

  /** `mapped` plus the statuses this workstream shows precisely. */
  const guard = <T>(call: () => Promise<T>): Promise<T> =>
    mapped(async () => {
      try {
        return await call();
      } catch (error) {
        if (error instanceof ApiHttpError) {
          if (error.status === 409 && apiReasonCodes(error).includes("SEARCH_SCOPE_TOO_LARGE")) throw new MessagingError("too-large", "search-scope");
          if (error.status === 429) throw new MessagingError("unavailable", "rate-limited");
        }
        throw error;
      }
    });

  const members = async (id: string) => {
    const items: Data<"/api/v1/conversations/{id}/members">["items"] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = (await api.request("get", "/api/v1/conversations/{id}/members", { path: { id }, query: { cursor, limit: PAGE } })).data;
      items.push(...page.items);
      if (!page.nextCursor) return items;
      cursor = page.nextCursor;
    }
  };

  /** Per-call lookup of who wrote what in one conversation (never kept between calls). */
  const rosterOf = async (id: string) => {
    const [list, access] = await Promise.all([members(id), api.request("get", "/api/v1/conversations/{id}/access/me", { path: { id } })]);
    const myMemberId = access.data.accessId;
    return {
      myMemberId,
      nameOf: (memberId: string) => list.find((member) => member.id === memberId)?.displayName ?? "",
      entries: list
        .filter((member) => member.state === "ACTIVE")
        .map((member): RosterEntry => ({ memberId: member.id, name: member.id === myMemberId || member.actorId === me.id ? me.name : (member.displayName ?? ""), you: member.id === myMemberId })),
    };
  };

  const entryOf = (item: ApiMediaItem, roster: Awaited<ReturnType<typeof rosterOf>>): MediaEntry => ({
    id: item.id,
    sequence: item.sequence,
    kind: item.kind,
    state: item.state,
    memberId: item.memberId,
    authorName: item.memberId === roster.myMemberId ? me.name : roster.nameOf(item.memberId),
    mine: item.memberId === roster.myMemberId,
    createdAt: item.createdAt,
    text: item.state === "VISIBLE" ? item.text : null,
    attachments: item.state === "VISIBLE" ? item.attachments.map((a) => ({ id: a.id, kind: a.kind, filename: a.filename, mimeType: a.mimeType, status: a.status })) : [],
    pinned: item.pinned,
    mentionsMe: item.mentions.includes(roster.myMemberId),
  });

  const mediaPage = async (id: string, page: { items: ApiMediaItem[]; nextCursor?: string; hasMore: boolean }): Promise<MediaPage> => {
    const roster = await rosterOf(id);
    return { items: page.items.map((item) => entryOf(item, roster)), nextCursor: page.hasMore ? (page.nextCursor ?? null) : null, hasMore: page.hasMore };
  };

  return {
    searchPage: (query) =>
      guard(async () => {
        const page = (
          await api.request("get", "/api/v1/messaging/search", {
            query: {
              q: query.q,
              limit: query.limit ?? SEARCH_LIMIT,
              ...(query.cursor ? { cursor: query.cursor } : {}),
              ...(query.conversationId ? { conversationId: query.conversationId } : {}),
              ...(query.fromMemberId ? { fromMemberId: query.fromMemberId } : {}),
              ...(query.has ? { has: query.has } : {}),
              ...(query.after ? { after: query.after } : {}),
              ...(query.before ? { before: query.before } : {}),
            },
          })
        ).data;
        const hits: ApiSearchHit[] = page.items;
        const ids = [...new Set(hits.map((hit) => hit.conversationId))];
        const resolved = new Map<string, { roster: Awaited<ReturnType<typeof rosterOf>>; kind: SearchResultItem["kind"]; source: MsgSource; title: string }>();
        await Promise.all(
          ids.map(async (id) => {
            const [roster, conversation] = await Promise.all([rosterOf(id), api.request("get", "/api/v1/conversations/{id}", { path: { id } })]);
            const row = conversation.data;
            const sourceId = row.sourceId;
            const source: MsgSource =
              row.kind === "DM" || row.kind === "PRIVATE_GROUP" || !sourceId
                ? { kind: "personal", workspaceId: null, name: "" }
                : { kind: row.kind === "PROJECT" ? "project" : row.kind === "TEAM" ? "team" : "company", workspaceId: sourceId, name: await context.workspaceName(row.kind, sourceId) };
            const other = row.kind === "DM" ? roster.entries.find((entry) => !entry.you)?.name : undefined;
            resolved.set(id, { roster, kind: KIND[row.kind], source, title: row.title ?? other ?? "" });
          }),
        );
        const items: SearchResultItem[] = [];
        for (const hit of hits) {
          const known = resolved.get(hit.conversationId);
          if (!known) continue;
          const visible = hit.message.state === "VISIBLE";
          items.push({
            conversationId: hit.conversationId,
            conversationTitle: hit.conversationTitle ?? known.title,
            kind: known.kind,
            source: known.source,
            messageId: hit.message.id,
            state: hit.message.state,
            text: visible ? (hit.message.content?.text ?? null) : null,
            createdAt: hit.message.createdAt,
            authorName: hit.message.memberId === known.roster.myMemberId ? me.name : known.roster.nameOf(hit.message.memberId),
            mine: hit.message.memberId === known.roster.myMemberId,
            pinned: hit.message.pinned,
          });
        }
        return { items, nextCursor: page.nextCursor ?? null };
      }),

    roster: (conversationId) => guard(async () => (await rosterOf(conversationId)).entries),

    messageRevisions: (conversationId, messageId, cursor) =>
      guard(async () => {
        const page = (
          await api.request("get", "/api/v1/conversations/{id}/message-details/{messageId}/revisions", {
            path: { id: conversationId, messageId },
            query: { limit: PAGE, ...(cursor ? { cursor } : {}) },
          })
        ).data;
        return { items: page.items.map((item) => ({ revision: item.revision, text: item.text, editedAt: item.editedAt })), nextCursor: page.nextCursor ?? null, hasMore: page.hasMore };
      }),

    mediaRevisions: (conversationId, messageId, cursor) =>
      guard(async () => {
        const page = (
          await api.request("get", "/api/v1/conversations/{id}/media-messages/{messageId}/revisions", {
            path: { id: conversationId, messageId },
            query: { limit: PAGE, ...(cursor ? { cursor } : {}) },
          })
        ).data;
        return { items: page.items.map((item) => ({ revision: item.revision, caption: item.caption ?? null, editedAt: item.editedAt })), nextCursor: page.nextCursor ?? null, hasMore: page.hasMore };
      }),

    mediaSearch: (conversationId, query) =>
      guard(async () => {
        const page = (
          await api.request("get", "/api/v1/conversations/{id}/media-search", {
            path: { id: conversationId },
            query: { q: query.q, limit: query.limit ?? MEDIA_LIMIT, ...(query.cursor ? { cursor: query.cursor } : {}) },
          })
        ).data;
        return mediaPage(conversationId, page);
      }),

    mediaBrowse: (conversationId, query = {}) =>
      guard(async () => {
        const page = (
          await api.request("get", "/api/v1/conversations/{id}/media-timeline", {
            path: { id: conversationId },
            query: { limit: query.limit ?? MEDIA_LIMIT, ...(query.cursor ? { cursor: query.cursor } : {}) },
          })
        ).data;
        return mediaPage(conversationId, page);
      }),
  };
}
