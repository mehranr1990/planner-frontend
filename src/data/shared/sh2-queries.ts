"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import { messagingKeys } from "../messaging-queries";
import { useShared } from "./use-shared";
import { MessagingError } from "../messaging-repositories";
import type { MediaRevision, Revision, SearchQuery, Sh2Repository } from "./sh2";

/*
 * SH-2 hooks. Searches and history are read per use and never kept
 * (gcTime 0, staleTime 0): membership or authorship can change at any moment,
 * so a cached page must never answer for the server. Keys start with
 * ["messaging"] like every other messaging query.
 */

const NO_KEEP = { staleTime: 0, gcTime: 0, retry: false } as const;
const MAX_REVISION_PAGES = 20;

export type SearchFilterState = Omit<SearchQuery, "cursor" | "limit">;

export function useSh2Search(filters: SearchFilterState, enabled: boolean) {
  const sh2 = useShared()?.sh2;
  const hydrated = useIsClient();
  return useInfiniteQuery({
    queryKey: [...messagingKeys.all, "sh2", "search", filters],
    queryFn: ({ pageParam }) => sh2!.searchPage({ ...filters, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: enabled && hydrated && sh2 !== undefined,
    ...NO_KEEP,
  });
}

export function useSh2Roster(conversationId: string | undefined) {
  const sh2 = useShared()?.sh2;
  return useQuery({
    queryKey: [...messagingKeys.all, "sh2", "roster", conversationId],
    queryFn: () => sh2!.roster(conversationId!),
    enabled: conversationId !== undefined && sh2 !== undefined,
    ...NO_KEEP,
  });
}

/** Whether the live repository offers history at all (Mock Mode: no). */
export const useSh2Available = (): boolean => useShared()?.sh2 !== undefined;

/**
 * A message with no READY attachment renders like text, so a refusal from the text endpoint is
 * retried once on the media endpoint (the server still decides; the original refusal is reported).
 */
async function textOrMedia(sh2: Sh2Repository, conversationId: string, messageId: string, cursor: string | undefined) {
  try {
    return await sh2.messageRevisions(conversationId, messageId, cursor);
  } catch (error) {
    if (!(error instanceof MessagingError) || error.code !== "forbidden") throw error;
    try {
      return await sh2.mediaRevisions(conversationId, messageId, cursor);
    } catch {
      throw error;
    }
  }
}

export type HistoryEntry = { revision: number; text: string | null; editedAt: string };

/**
 * Every revision the server lists for one of my messages, newest first.
 * Text and media messages use their own endpoints. Paged to the end (bounded);
 * `truncated` is true when the bound was hit and more exist on the server.
 */
export function useSh2History(conversationId: string, messageId: string, media: boolean, enabled: boolean) {
  const sh2 = useShared()?.sh2;
  return useQuery({
    queryKey: [...messagingKeys.all, "sh2", "history", conversationId, messageId, media],
    queryFn: async () => {
      const collected: HistoryEntry[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_REVISION_PAGES; page++) {
        const result = media ? await sh2!.mediaRevisions(conversationId, messageId, cursor) : await textOrMedia(sh2!, conversationId, messageId, cursor);
        collected.push(
          ...result.items.map((item) => ({ revision: item.revision, text: media ? (item as MediaRevision).caption : (item as Revision).text, editedAt: item.editedAt })),
        );
        if (!result.hasMore || !result.nextCursor) return { entries: collected.sort((a, b) => b.revision - a.revision), truncated: false };
        cursor = result.nextCursor;
      }
      return { entries: collected.sort((a, b) => b.revision - a.revision), truncated: true };
    },
    enabled: enabled && sh2 !== undefined,
    ...NO_KEEP,
  });
}

/** Media of one conversation: media-search when there is text, otherwise the media timeline pages. */
export function useSh2Media(conversationId: string, q: string, enabled: boolean) {
  const sh2 = useShared()?.sh2;
  const hydrated = useIsClient();
  return useInfiniteQuery({
    queryKey: [...messagingKeys.all, "sh2", "media", conversationId, q],
    queryFn: ({ pageParam }) => {
      const cursor = pageParam ? { cursor: pageParam } : {};
      return q ? sh2!.mediaSearch(conversationId, { q, ...cursor }) : sh2!.mediaBrowse(conversationId, cursor);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: enabled && hydrated && sh2 !== undefined,
    ...NO_KEEP,
  });
}
