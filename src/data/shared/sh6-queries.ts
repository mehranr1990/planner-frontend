"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMessagingRepository } from "../messaging-provider";
import { useMessagingMutation } from "../messaging-queries";
import type { Sh6Repository, Sh6Source } from "./sh6";
import { useShared } from "./use-shared";

/** All SH-6 keys start with "messaging" so every mutation invalidates them (see useMessagingMutation). */
const key = (...parts: readonly unknown[]) => ["messaging", "sh6", ...parts] as const;

export const useSh6 = (): Sh6Repository | undefined => useShared()?.sh6;

/** Workspace roster + create hint. Not retried automatically: a 403/404 is an answer. */
export function useSh6Workspace(source: Sh6Source | undefined) {
  const sh6 = useSh6();
  const user = useMessagingRepository().me.id;
  return useQuery({
    queryKey: key("workspace", user, source?.kind, source?.workspaceId),
    queryFn: () => sh6!.workspace(source!),
    enabled: Boolean(sh6 && source),
    retry: false,
    gcTime: 0,
  });
}

export function useSh6Invitable(conversationId: string, source: Sh6Source | undefined, enabled: boolean) {
  const sh6 = useSh6();
  const user = useMessagingRepository().me.id;
  return useQuery({
    queryKey: key("invitable", user, conversationId),
    queryFn: () => sh6!.invitable(conversationId, source!),
    enabled: Boolean(sh6 && source && enabled),
    retry: false,
    gcTime: 0,
  });
}

export const useSh6CreateChannel = () => useMessagingMutation((repo, vars: Parameters<Sh6Repository["createChannel"]>[0]) => repo.shared!.sh6.createChannel(vars));
export function useSh6Invite(conversationId: string) {
  const client = useQueryClient();
  return useMessagingMutation(async (repo, actorId: string) => {
    const result = await repo.shared!.sh6.invite(conversationId, actorId);
    void client.invalidateQueries({ queryKey: ["conversation-sent-invitations", conversationId] });
    return result;
  });
}
