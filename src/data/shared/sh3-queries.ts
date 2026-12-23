"use client";

import { MessagingError } from "../messaging-repositories";
import { useMessagingMutation, useMessagingRead } from "../messaging-queries";
import type { MessagingRepository } from "../messaging-repositories";
import type { ConversationNotifyInput, MemberRole, Sh3Repository } from "./sh3";
import { useShared } from "./use-shared";

/*
 * SH-3 hooks. Every read is fresh from the server (staleTime 0); every write refreshes all messaging
 * queries when it settles and answers with the server's readback. Mock Mode has no `shared`
 * repository: the hooks are disabled and the controls that use them are not offered.
 */

const sh3Of = (repo: MessagingRepository): Sh3Repository => {
  const sh3 = repo.shared?.sh3;
  if (!sh3) throw new MessagingError("unavailable", "Messaging API: shared repository is not available");
  return sh3;
};

/** True when the live adapter (and so the SH-3 controls) is available. */
export const useSh3Available = () => useShared() !== undefined;

/** A fresh read of one SH-3 resource (re-read on every mount, no retry loops). */
function useSh3Read<T>(key: readonly unknown[], fn: (sh3: Sh3Repository) => Promise<T>, enabled: boolean) {
  const available = useSh3Available();
  return useMessagingRead(key, (repo) => fn(sh3Of(repo)), enabled && available, true, true);
}

export const useManagedMembers = (conversationId: string, enabled = true) =>
  useSh3Read(["sh3", "members", conversationId], (sh3) => sh3.members.list(conversationId), enabled);

export const useSetMemberRole = (conversationId: string) =>
  useMessagingMutation((repo, vars: { memberId: string; role: MemberRole }) => sh3Of(repo).members.setRole(conversationId, vars.memberId, vars.role));

export const useReceiptPreference = (conversationId: string, enabled = true) =>
  useSh3Read(["sh3", "receipt-preference", conversationId], (sh3) => sh3.receipts.preference(conversationId), enabled);

export const useSetReceiptSharing = (conversationId: string) => useMessagingMutation((repo, share: boolean) => sh3Of(repo).receipts.setSharing(conversationId, share));

/** Receipt counts of one of my messages: read only while the details are open. */
export const useReceiptDetail = (conversationId: string, messageId: string, enabled: boolean) =>
  useSh3Read(["sh3", "receipt", conversationId, messageId], (sh3) => sh3.receipts.detail(conversationId, messageId), enabled);

export const useConversationNotifySettings = (conversationId: string, enabled = true) =>
  useSh3Read(["sh3", "notify", conversationId], (sh3) => sh3.notifications.conversation(conversationId), enabled);

export const useSetConversationNotify = (conversationId: string) =>
  useMessagingMutation((repo, input: ConversationNotifyInput) => sh3Of(repo).notifications.setConversation(conversationId, input));

export const useGlobalNotifySettings = (enabled = true) =>
  useSh3Read(["sh3", "global-notify"], (sh3) => sh3.notifications.global(), enabled);

export const useSetGlobalNotify = () => useMessagingMutation((repo, enabled: boolean) => sh3Of(repo).notifications.setGlobal(enabled));

export const useNoticeDeliveries = (noticeId: string, enabled: boolean) =>
  useSh3Read(["sh3", "deliveries", noticeId], (sh3) => sh3.notifications.deliveries(noticeId), enabled);
