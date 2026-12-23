import type { ResponseDataIn } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import type { Message } from "../messaging-domain";
import type { SharedContext } from "./context";
import { createPollerRegistry, type ChangesPage, type FeedItem, type FeedSource, type RecoveryPage } from "./sh1-polling";

/*
 * P08 SH-1 — conversation recovery, media timeline and media changes.
 *  GET /conversations/{id}/recovery        resync snapshot + the change cursor to continue from
 *  GET /conversations/{id}/media-timeline  the history read (also in api-messaging-repository.ts: `mediaTimeline`)
 *  GET /conversations/{id}/media-changes   changes since a cursor (edit / delete / hide / reaction / pin / mention / create)
 * The engine (`sh1-polling.ts`) is pure; this adapter feeds it from the typed client and maps its output to
 * the messaging seam's `Message` through the same mapper the page read uses.
 */

type Timeline = ResponseDataIn<paths, "/api/v1/conversations/{id}/media-timeline", "get">;
export type FeedMessage = Timeline["items"][number] & FeedItem;

export const FEED_PAGE = 100;

/** The change cursor of the media-timeline read behind a `MessagePage` (WeakMap: the page object is the key). */
export const pageFeedCursors = new WeakMap<object, string>();

export interface Sh1Repository {
  /** Raw, typed reads of the three operations (errors keep their HTTP status for the engine). */
  recovery(conversationId: string, cursor?: string): Promise<RecoveryPage<FeedMessage>>;
  mediaTimeline(conversationId: string, cursor?: string): Promise<Timeline>;
  mediaChanges(conversationId: string, cursor: string): Promise<ChangesPage<FeedMessage>>;
  /** The engine's source for one conversation. */
  source(conversationId: string): FeedSource<FeedMessage>;
  /** Maps raw feed messages to seam messages (hidden ones are dropped). */
  mapMessages(conversationId: string, items: readonly FeedMessage[]): Promise<Message[]>;
  /** The server sequence of a message the adapter has mapped (undefined when never seen). */
  sequenceOf(messageId: string): string | undefined;
  /** One poller per conversation (reference counted). */
  readonly pollers: ReturnType<typeof createPollerRegistry<FeedMessage>>;
}

export function createApiSh1(context: SharedContext): Sh1Repository {
  const { api } = context;
  const recovery: Sh1Repository["recovery"] = async (conversationId, cursor) =>
    (await api.request("get", "/api/v1/conversations/{id}/recovery", { path: { id: conversationId }, query: { ...(cursor ? { cursor } : {}), limit: FEED_PAGE } })).data as RecoveryPage<FeedMessage>;
  const mediaTimeline: Sh1Repository["mediaTimeline"] = async (conversationId, cursor) =>
    (await api.request("get", "/api/v1/conversations/{id}/media-timeline", { path: { id: conversationId }, query: { ...(cursor ? { cursor } : {}), limit: FEED_PAGE } })).data;
  const mediaChanges: Sh1Repository["mediaChanges"] = async (conversationId, cursor) =>
    (await api.request("get", "/api/v1/conversations/{id}/media-changes", { path: { id: conversationId }, query: { cursor, limit: FEED_PAGE } })).data as ChangesPage<FeedMessage>;
  return {
    recovery,
    mediaTimeline,
    mediaChanges,
    source: (conversationId) => ({
      recover: (cursor) => recovery(conversationId, cursor),
      changes: (cursor) => mediaChanges(conversationId, cursor),
    }),
    mapMessages: async (conversationId, items) => (context.mapFeedMessages ? context.mapFeedMessages(conversationId, items) : []),
    sequenceOf: (messageId) => context.sequenceOf?.(messageId),
    pollers: createPollerRegistry<FeedMessage>(),
  };
}
