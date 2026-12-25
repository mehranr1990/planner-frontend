"use client";
import { useQuery } from "@tanstack/react-query";
import { isLocalTree } from "@/api/local-tree";
import { getApiClient, isLiveApi } from "@/api/runtime";
import { useAccount } from "@/features/auth/account-provider";
import { configurationCapabilities, configurationRefreshMs } from "./effective-configuration";

export function useEffectiveConfiguration() {
  const account = useAccount();
  // The local tree never requests the configuration: it behaves like the mock mode (documented local defaults).
  const live = isLiveApi() && !isLocalTree();
  const actor = account?.session.user.id ?? "session";
  const workspaceId = account?.space?.id;
  const query = useQuery({
    queryKey: ["effective-platform-configuration", actor, workspaceId],
    queryFn: async ({ signal }) => (await getApiClient().request("get", "/api/v1/platform/configuration", { query: { clientVersion: 1, workspaceId }, signal })).data,
    enabled: live, retry: false, staleTime: 0, gcTime: 0,
    refetchInterval: q => configurationRefreshMs(q.state.data),
    refetchOnWindowFocus: "always",
  });
  return { ...query, ...configurationCapabilities(query.data, live, query.isError), live };
}
