"use client";

import { useQueries } from "@tanstack/react-query";
import { messagingKeys, useMessagingMutation, useMessagingRead } from "../messaging-queries";
import { useMessagingAvailable } from "../messaging-provider";
import { useShared } from "./use-shared";
import type { ActionRelease, ActionTaskLink, ConvertResult } from "./sh4b";

/* P08 SH-4b hooks. Absent repository (Mock Mode) → every read stays disabled and `available` is false. */

export function useSh4b() {
  return useShared()?.sh4b;
}

export function useAgendaSummary(meetingId: string) {
  const sh = useSh4b();
  return useMessagingRead(["sh4b", "agenda-summary", meetingId], () => sh!.agendaSummary(meetingId), sh !== undefined, true, true);
}

export function useAgendaHistory(meetingId: string, entryId: string, cursor: string | undefined, enabled: boolean) {
  const sh = useSh4b();
  return useMessagingRead(["sh4b", "agenda-history", meetingId, entryId, cursor ?? ""], () => sh!.agendaHistory(meetingId, entryId, cursor), sh !== undefined && enabled, true, true);
}

export interface ActionState {
  actionId: string;
  release: { data?: ActionRelease; error?: unknown };
  links: { data?: ActionTaskLink[]; error?: unknown };
  pending: boolean;
}

/** Release state and task links of each action, read from the server (never cached into the item). */
export function useActionStates(meetingId: string, actionIds: readonly string[], enabled = true): ActionState[] {
  const sh = useSh4b();
  const available = useMessagingAvailable();
  const queries = useQueries({
    queries: actionIds.map((actionId) => ({
      queryKey: [...messagingKeys.all, "sh4b", "action-state", meetingId, actionId],
      enabled: enabled && available && sh !== undefined,
      staleTime: 0,
      retry: false,
      queryFn: async () => {
        const [release, links] = await Promise.allSettled([sh!.releaseState(meetingId, actionId), sh!.taskLinks(meetingId, actionId)]);
        return { release, links };
      },
    })),
  });
  return queries.map((query, index) => ({
    actionId: actionIds[index]!,
    pending: query.isPending,
    release: query.data?.release.status === "fulfilled" ? { data: query.data.release.value } : { error: query.data?.release.status === "rejected" ? query.data.release.reason : query.error },
    links: query.data?.links.status === "fulfilled" ? { data: query.data.links.value } : { error: query.data?.links.status === "rejected" ? query.data.links.reason : query.error },
  }));
}

export function useConversionDestination(meetingId: string, enabled = true) {
  const sh = useSh4b();
  return useMessagingRead(["sh4b", "destination", meetingId], () => sh!.destination(meetingId), sh !== undefined && enabled, true, true);
}

export function useSetRelease(meetingId: string, actionId: string) {
  const sh = useSh4b();
  return useMessagingMutation((_repo, vars: { active: boolean; revision: number }) => sh!.setRelease(meetingId, actionId, vars.active, vars.revision));
}

export function useConvertActions(meetingId: string) {
  const sh = useSh4b();
  return useMessagingMutation((_repo, actionIds: readonly string[]): Promise<ConvertResult[]> => sh!.convert(meetingId, actionIds));
}
