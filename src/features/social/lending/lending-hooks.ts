"use client";

import { useQuery } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import { useSocialAvailable, useSocialRepository } from "@/data/social-provider";
import { socialKeys } from "@/data/social-queries";

/* Lending-only reads (SOC-3). Same private ["social"] cache as every Social query, so any Social command refreshes them. */

function useLendingRead<T>(key: readonly unknown[], fn: () => Promise<T>, enabled: boolean) {
  const available = useSocialAvailable();
  const hydrated = useIsClient();
  return useQuery({ queryKey: [...socialKeys.all, ...key], queryFn: fn, enabled: enabled && available && hydrated, retry: false });
}

export function useLoanHistory(loanId: string, enabled: boolean) {
  const repo = useSocialRepository();
  return useLendingRead(["loan-history", loanId], () => repo.lendingServer.loanHistory(loanId), enabled);
}

export function usePostMatches(postId: string, enabled: boolean) {
  const repo = useSocialRepository();
  return useLendingRead(["post-matches", postId], () => repo.lendingServer.matches(postId), enabled);
}

export function useConnectionThings(enabled: boolean) {
  const repo = useSocialRepository();
  return useLendingRead(["things-connections"], () => repo.lendingServer.connectionThings(), enabled);
}
