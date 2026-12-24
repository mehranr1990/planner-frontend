"use client";

import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiHttpError } from "@/api/errors";
import type { ConversationAccess, ConversationDetail, MessagePage } from "../messaging-domain";
import { messagingKeys } from "../messaging-queries";
import { applyToMedia, applyToPage, type FeedApply, type MediaRow } from "./sh1-apply";
import { createPoller, type FeedUpdate, type Visibility } from "./sh1-polling";
import { pageFeedCursors, type FeedMessage } from "./sh1";
import { useShared } from "./use-shared";

/*
 * P08 SH-1 — the open conversation's optimized polling + recovery.
 * One poller per conversation id (reference counted), alive only while the conversation view is mounted
 * AND the tab is visible; no real-time transport exists and nothing is simulated.
 */

const browserVisibility: Visibility = {
  visible: () => typeof document === "undefined" || document.visibilityState === "visible",
  subscribe: (listener) => {
    document.addEventListener("visibilitychange", listener);
    window.addEventListener("online", listener);
    return () => {
      document.removeEventListener("visibilitychange", listener);
      window.removeEventListener("online", listener);
    };
  },
};

const keys = (conversationId: string) => ({
  page: [...messagingKeys.all, "page", conversationId] as const,
  media: [...messagingKeys.all, "media", conversationId] as const,
  conversation: [...messagingKeys.all, "conversation", conversationId] as const,
  pinned: [...messagingKeys.all, "pinned", conversationId] as const,
});

const sameKey = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((part, index) => part === b[index]);

/** Access ended: nothing of the conversation stays on screen or in the cache (never stale content shown as live). */
export function dropConversation(client: QueryClient, conversationId: string, status: number) {
  const k = keys(conversationId);
  const access: Exclude<ConversationAccess, "member"> = status === 404 ? "not-found" : "removed";
  client.setQueryData<ConversationDetail | { access: Exclude<ConversationAccess, "member"> }>(k.conversation, { access });
  for (const key of [k.page, k.media, k.pinned]) client.removeQueries({ queryKey: key });
  // Every other cached read of this conversation (threads, participants, reports, receipts, search/history scoped to it) is dropped too: no content survives revoked access.
  client.removeQueries({
    predicate: (query) => query.queryKey[0] === messagingKeys.all[0] && query.queryKey[1] !== "conversation" && query.queryKey.slice(2).includes(conversationId),
  });
  void client.invalidateQueries({ queryKey: [...messagingKeys.all, "list"] });
}

export function useConversationFeed(conversationId: string, ready: boolean) {
  const shared = useShared();
  const client = useQueryClient();
  const [epoch, setEpoch] = useState(0);
  const sh1 = shared?.sh1;

  useEffect(() => {
    if (!sh1 || !ready) return;
    const k = keys(conversationId);
    const page = client.getQueryData<MessagePage>(k.page);
    if (!page) return;
    let live = true;
    let chain: Promise<void> = Promise.resolve();
    let lastSeen: unknown = page;
    const written = new WeakSet<object>();
    let writing = false;

    const apply = async (update: FeedUpdate<FeedMessage>) => {
      const messages = update.items.length ? await sh1.mapMessages(conversationId, update.items) : [];
      if (!live) return;
      const change: FeedApply = { mode: update.mode, messages, removed: update.removed };
      // What we write is not a screen-side reload: cache notifications may be synchronous or deferred, so mark both ways.
      writing = true;
      try {
        client.setQueryData<MessagePage>(k.page, (old) => (old ? applyToPage(old, change, sh1.sequenceOf) : old));
      } finally {
        writing = false;
      }
      const now = client.getQueryData<MessagePage>(k.page);
      if (now) written.add(now);
      lastSeen = now;
      if (client.getQueryData(k.media)) client.setQueryData<MediaRow[]>(k.media, (old) => (old ? applyToMedia(old, change) : old));
      if (update.kinds.includes("PIN")) {
        void client.invalidateQueries({ queryKey: k.pinned });
        void client.invalidateQueries({ queryKey: k.conversation });
      }
    };

    const { poller, created } = sh1.pollers.acquire(conversationId, () => {
      const instance = createPoller<FeedMessage>({
        source: sh1.source(conversationId),
        visibility: browserVisibility,
        // A direct conversation that cannot be written to (the pair is blocked, either direction) has static history:
        // an empty read backs off toward the ceiling instead of polling every few seconds. Group access never takes this path.
        staticHistory: () => {
          const detail = client.getQueryData<ConversationDetail | { access: string }>(k.conversation);
          return !!detail && "kind" in detail && detail.kind === "direct" && detail.canPost === false;
        },
        onUpdate: (update) => {
          chain = chain
            .then(() => apply(update))
            .catch((error: unknown) => {
              if (error instanceof ApiHttpError && (error.status === 403 || error.status === 404)) {
                instance.stop();
                if (live) dropConversation(client, conversationId, error.status);
                return;
              }
              // The update could not be shown: resync through recovery instead of skipping it.
              if (live) instance.reseed();
            });
        },
        onStop: (reason, status) => {
          if (!live) return;
          if (reason === "revoked") dropConversation(client, conversationId, status);
          else void client.invalidateQueries({ queryKey: k.conversation });
        },
        onReload: () => {
          if (!live) return;
          void client.resetQueries({ queryKey: k.page });
          void client.invalidateQueries({ queryKey: k.conversation });
          void client.invalidateQueries({ queryKey: k.media });
          setEpoch((value) => value + 1);
        },
      });
      return instance;
    });
    if (created) poller.start(pageFeedCursors.get(page));

    // A screen-side reload of the timeline (send, mark read, refresh) replaces what the poller applied: replay from that read.
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success" || !sameKey(event.query.queryKey, k.page)) return;
      const data: unknown = event.query.state.data;
      if (writing && typeof data === "object" && data !== null) written.add(data);
      if (data === lastSeen || (typeof data === "object" && data !== null && written.has(data))) return;
      lastSeen = data;
      poller.reseed(typeof data === "object" && data !== null ? pageFeedCursors.get(data) : undefined);
    });

    return () => {
      live = false;
      unsubscribe();
      sh1.pollers.release(conversationId);
    };
  }, [sh1, client, conversationId, ready, epoch]);
}
