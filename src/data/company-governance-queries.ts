"use client";

import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import type {
  AccessInventory,
  ContextPolicy,
  EffectiveReadPermissions,
  NewAccessReviewInput,
  OrgChartNode,
  PolicyRule,
  TransferHistoryRow,
} from "./company-governance-repo";
import { companyKeys, useCompanyMutation } from "./company-queries";
import { useCompanyRepository } from "./company-provider";
import type { CompanyRepository } from "./company-repositories";
import { afterHydration } from "./queries";
import { RepositoryError } from "./repositories";

/*
 * P06-D · governance hooks. Nothing refetches on focus (the Backend throttles reads). The access inventory is kept
 * outside the company scope key on purpose: every read of it is an audited event on the server, so a write elsewhere
 * in the company must not re-read it; only a review (or the explicit refresh) does. The audit trail and the review
 * list are cursor pages ("Load more"); a stale cursor surfaces as an error and Retry restarts from the first page.
 */

const refusal = (error: unknown) => error instanceof RepositoryError && ["forbidden", "not-found", "unsupported", "invalid"].includes(error.code);

function need<K extends keyof CompanyRepository>(repo: CompanyRepository, name: K): NonNullable<CompanyRepository[K]> {
  const method = repo[name];
  if (!method) throw new RepositoryError("unsupported", "not-available");
  return method as NonNullable<CompanyRepository[K]>;
}

const options = {
  refetchOnWindowFocus: false,
  retry: (count: number, error: unknown) => !refusal(error) && count < 2,
} as const;

const inventoryKey = (id: string, scopeId: string | undefined) => [...companyKeys.all, "gov-inventory", id, scopeId] as const;

/** True when this data source serves the governance operations (live mode; the demo store does not). */
export function useGovernanceAvailable(): boolean {
  return Boolean(useCompanyRepository().organizationChart);
}

export function useOrganizationChart(id: string, enabled = true) {
  const repo = useCompanyRepository();
  const hydrated = useIsClient();
  return afterHydration(
    useQuery<OrgChartNode[]>({ queryKey: companyKeys.item(id, "gov", "chart"), queryFn: () => need(repo, "organizationChart")(id), ...options, enabled: enabled && hydrated }),
    hydrated,
  );
}

export function useTransferHistory(id: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery<TransferHistoryRow[]>({ queryKey: companyKeys.item(id, "gov", "transfers"), queryFn: () => need(repo, "departmentTransferHistory")(id), ...options, enabled });
}

export function useContextPolicy(id: string, scopeId: string | undefined) {
  const repo = useCompanyRepository();
  return useQuery<ContextPolicy>({
    queryKey: companyKeys.item(id, "gov", "policy", scopeId),
    queryFn: () => need(repo, "contextPolicy")(id, scopeId!),
    ...options,
    enabled: scopeId !== undefined,
  });
}

export function useEffectiveReadPermissions(id: string, scopeId: string | undefined) {
  const repo = useCompanyRepository();
  return useQuery<EffectiveReadPermissions>({
    queryKey: companyKeys.item(id, "gov", "read-permissions", scopeId),
    queryFn: () => need(repo, "effectiveReadPermissions")(id, scopeId!),
    ...options,
    enabled: scopeId !== undefined,
  });
}

export function useAccessInventory(id: string, scopeId: string | undefined, enabled: boolean) {
  const repo = useCompanyRepository();
  return useQuery<AccessInventory>({
    queryKey: inventoryKey(id, scopeId),
    queryFn: () => need(repo, "accessInventory")(id, scopeId!),
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    retry: false,
    staleTime: 5 * 60_000,
    gcTime: 60_000,
    enabled: enabled && scopeId !== undefined,
  });
}

export function useAccessReviews(id: string, scopeId: string | undefined, enabled: boolean) {
  const repo = useCompanyRepository();
  return useInfiniteQuery({
    queryKey: companyKeys.item(id, "gov", "reviews", scopeId),
    queryFn: ({ pageParam }) => need(repo, "accessReviews")(id, scopeId!, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    ...options,
    enabled: enabled && scopeId !== undefined,
  });
}

export function useSecurityAudit(id: string, enabled: boolean) {
  const repo = useCompanyRepository();
  return useInfiniteQuery({
    queryKey: companyKeys.item(id, "gov", "audit"),
    queryFn: ({ pageParam }) => need(repo, "securityAudit")(id, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    ...options,
    enabled,
  });
}

/* ── writes (each refreshes the company's queries when it settles) ── */

export function useSetContextPolicy(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { scopeId: string; expectedVersion: number; rules: PolicyRule[] }) =>
    need(repo, "setContextPolicy")(cid, vars.scopeId, vars.expectedVersion, vars.rules),
  );
}

export function useCreateAccessReview(id: string) {
  const client = useQueryClient();
  return useCompanyMutation(id, async (repo, cid, vars: { scopeId: string; input: NewAccessReviewInput }) => {
    const row = await need(repo, "createAccessReview")(cid, vars.scopeId, vars.input);
    // A revoke changes the inventory the reviewer is looking at: read it again (one audited read), once.
    await client.invalidateQueries({ queryKey: inventoryKey(cid, vars.scopeId) });
    return row;
  });
}

/** Forgets the cached inventory so the next open reads it again (the explicit refresh). */
export function useRefreshInventory(id: string) {
  const client = useQueryClient();
  return (scopeId: string | undefined) => client.invalidateQueries({ queryKey: inventoryKey(id, scopeId) });
}
