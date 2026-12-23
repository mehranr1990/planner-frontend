import type { ApiClient } from "@/api/client";
import type { Message, MsgPerson } from "../messaging-domain";
import type { FeedMessage } from "./sh1";
import type { allPages, mapped, MsgClient } from "../api/api-messaging-repository";
import type { WorkSources } from "../api/api-meetings-repository";

/**
 * What every P08 shared adapter (SH-1…SH-6) receives from `createApiMessaging`:
 * the typed messaging client, the signed-in person and the existing helpers
 * (HTTP status → MessagingError mapping, cursor paging). Adapters never keep
 * data across users and never fabricate server state.
 */
export interface SharedContext {
  client: ApiClient;
  api: MsgClient;
  me: MsgPerson;
  mapped: typeof mapped;
  allPages: typeof allPages;
  workspaceName: (kind: "DM" | "PRIVATE_GROUP" | "PROJECT" | "TEAM" | "COMPANY", id: string) => Promise<string>;
  work: WorkSources;
  /** SH-1: maps raw media-timeline / recovery / media-changes messages with the page read's mapper (receipts included). */
  mapFeedMessages?: (conversationId: string, items: readonly FeedMessage[]) => Promise<Message[]>;
  /** SH-1: server sequence of a message the page read has mapped. */
  sequenceOf?: (messageId: string) => string | undefined;
}
