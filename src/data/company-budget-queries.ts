"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import type { BudgetAlertBasis, BudgetAlertRule, BudgetChange, BudgetCommitment, NewBudgetChangeInput, NewBudgetInput } from "./company-budget-repo";
import { companyKeys, useCompanyMutation } from "./company-queries";
import { useCompanyRepository } from "./company-provider";
import type { CompanyRepository } from "./company-repositories";
import { afterHydration } from "./queries";
import { RepositoryError } from "./repositories";

/*
 * P06-B · CO-4 hooks. Reads are keyed per finance context and, for the heavy ones (commitments, change requests),
 * per budget, and are enabled only while that part of the screen is open, so one screen costs one list per context
 * plus the opened budget's own reads. Nothing refetches on focus: the Backend throttles reads.
 */

const scopeKey = (departmentId: string | null) => departmentId ?? "root";
const refusal = (error: unknown) => error instanceof RepositoryError && ["forbidden", "not-found", "unsupported"].includes(error.code);

function need<K extends keyof CompanyRepository>(repo: CompanyRepository, name: K): NonNullable<CompanyRepository[K]> {
  const method = repo[name];
  if (!method) throw new RepositoryError("unsupported", "not-available");
  return method as NonNullable<CompanyRepository[K]>;
}

const options = (hydrated: boolean) => ({
  refetchOnWindowFocus: false,
  retry: (count: number, error: unknown) => !refusal(error) && count < 2,
  enabled: hydrated,
});

/** True when this data source serves the CO-4 budget flow (live mode; the demo store does not). */
export function useBudgetFlowAvailable(): boolean {
  return Boolean(useCompanyRepository().budgetRows);
}

export function useBudgetRows(id: string, enabled = true) {
  const repo = useCompanyRepository();
  const hydrated = useIsClient();
  return afterHydration(
    useQuery({
      queryKey: companyKeys.item(id, "budget-flow", "rows"),
      queryFn: () => need(repo, "budgetRows")(id),
      ...options(true),
      enabled: enabled && hydrated,
    }),
    hydrated,
  );
}

export function useBudgetCurrency(id: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: companyKeys.item(id, "budget-flow", "currency"), queryFn: () => need(repo, "budgetCurrency")(id), ...options(true), enabled });
}

export function useBudgetCommitments(id: string, departmentId: string | null, budgetId: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery<BudgetCommitment[]>({
    queryKey: companyKeys.item(id, "budget-flow", "commitments", scopeKey(departmentId), budgetId),
    queryFn: () => need(repo, "budgetCommitments")(id, departmentId, budgetId),
    ...options(true),
    enabled,
  });
}

export function useBudgetChanges(id: string, departmentId: string | null, budgetId: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery<BudgetChange[]>({
    queryKey: companyKeys.item(id, "budget-flow", "changes", scopeKey(departmentId), budgetId),
    queryFn: () => need(repo, "budgetChanges")(id, departmentId, budgetId),
    ...options(true),
    enabled,
  });
}

/** Alert rules of every listed finance context, one read per context (shared by the list badges and the opened budget). */
export function useBudgetAlerts(id: string, departmentIds: readonly (string | null)[], enabled = true) {
  const repo = useCompanyRepository();
  const unique = [...new Set(departmentIds)];
  const results = useQueries({
    queries: unique.map((departmentId) => ({
      queryKey: companyKeys.item(id, "budget-flow", "alerts", scopeKey(departmentId)),
      queryFn: () => need(repo, "budgetAlerts")(id, departmentId),
      ...options(true),
      enabled,
    })),
  });
  const byDepartment = new Map<string | null, (typeof results)[number]>(unique.map((departmentId, index) => [departmentId, results[index]!]));
  return {
    /** Rules of one context, or undefined while it loads. */
    of: (departmentId: string | null): BudgetAlertRule[] | undefined => byDepartment.get(departmentId)?.data,
    isError: (departmentId: string | null) => byDepartment.get(departmentId)?.isError ?? false,
    refetch: (departmentId: string | null) => void byDepartment.get(departmentId)?.refetch(),
  };
}

/* ── writes (each refreshes the company's queries when it settles) ── */

export function useCreateBudget(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; input: NewBudgetInput }) => need(repo, "createBudget")(cid, vars.departmentId, vars.input));
}
export function useSetBudgetArchived(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; budgetId: string; archived: boolean }) => need(repo, "setBudgetArchived")(cid, vars.departmentId, vars.budgetId, vars.archived));
}
export function useCreateCommitment(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; budgetId: string; actionId: string; amount: string }) =>
    need(repo, "createBudgetCommitment")(cid, vars.departmentId, vars.budgetId, { actionId: vars.actionId, amount: vars.amount }),
  );
}
export function useReleaseCommitment(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; commitment: BudgetCommitment }) => need(repo, "releaseBudgetCommitment")(cid, vars.departmentId, vars.commitment));
}
export function useCreateBudgetChange(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; budgetId: string; input: NewBudgetChangeInput }) => need(repo, "createBudgetChange")(cid, vars.departmentId, vars.budgetId, vars.input));
}
export function useDecideBudgetChange(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; requestId: string; decision: "approve" | "reject"; reason: string | null }) =>
    need(repo, "decideBudgetChange")(cid, vars.departmentId, vars.requestId, vars.decision, vars.reason),
  );
}
export function useWithdrawBudgetChange(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; requestId: string }) => need(repo, "withdrawBudgetChange")(cid, vars.departmentId, vars.requestId));
}
export function useCreateBudgetAlert(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; budgetId: string; actionId: string; threshold: string; basis: BudgetAlertBasis }) =>
    need(repo, "createBudgetAlert")(cid, vars.departmentId, { actionId: vars.actionId, budgetId: vars.budgetId, threshold: vars.threshold, basis: vars.basis }),
  );
}
export function useRevokeBudgetAlert(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; rule: BudgetAlertRule }) => need(repo, "revokeBudgetAlert")(cid, vars.departmentId, vars.rule));
}
