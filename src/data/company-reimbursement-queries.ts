"use client";

import { useQuery } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import { companyKeys, useCompanyMutation } from "./company-queries";
import { useCompanyRepository } from "./company-provider";
import type { CompanyRepository } from "./company-repositories";
import type { ReimbursementFlowRepository } from "./company-reimbursement-repo";
import { afterHydration } from "./queries";
import { RepositoryError } from "./repositories";

/*
 * P06-B · CO-3 hooks. Reads are per finance context (a null department = the company root) and every detail read (history,
 * acknowledgements, corrections) is enabled only when its card is opened, so the screen never fans out one request per row.
 * Writes use `useCompanyMutation`, which refreshes this company's queries once the write settles.
 */

const scopeKey = (departmentId: string | null) => departmentId ?? "root";

/** The live-only flow methods; the demo repository has none, which is reported as "unsupported", never faked. */
export function reimbursementFlow(repo: CompanyRepository): ReimbursementFlowRepository {
  return new Proxy({} as ReimbursementFlowRepository, {
    get: (_target, name: string) => {
      const method = (repo as unknown as Record<string, unknown>)[name];
      if (typeof method !== "function") throw new RepositoryError("unsupported", "reimbursement-flow");
      return (...args: unknown[]) => (method as (...rest: unknown[]) => unknown).apply(repo, args);
    },
  });
}

function useFlowQuery<T>(id: string, key: readonly unknown[], fn: (flow: ReimbursementFlowRepository) => Promise<T>, enabled: boolean, staleTime?: number) {
  const repo = useCompanyRepository();
  const hydrated = useIsClient();
  return afterHydration(
    useQuery({
      queryKey: companyKeys.item(id, "reimbursement-flow", ...key),
      queryFn: () => fn(reimbursementFlow(repo)),
      enabled,
      staleTime,
      // A refusal (not allowed, gone, not served) does not change on retry; network and server errors still do.
      retry: (count, error) => !(error instanceof RepositoryError && ["forbidden", "not-found", "unsupported"].includes(error.code)) && count < 3,
    }),
    hydrated,
  );
}

export function useReimbursementRequests(id: string, departmentId: string | null, enabled = true) {
  return useFlowQuery(id, ["requests", scopeKey(departmentId)], (flow) => flow.reimbursementRequests(id, departmentId), enabled);
}
export function useReimbursableExpenses(id: string, departmentId: string | null, enabled = true) {
  // One list read per context: kept for a minute so opening the picker twice does not read it twice.
  return useFlowQuery(id, ["expenses", scopeKey(departmentId)], (flow) => flow.reimbursableExpenses(id, departmentId), enabled, 60_000);
}
export function useReimbursementBalances(id: string, departmentId: string | null, expenseId: string | null) {
  return useFlowQuery(id, ["balances", scopeKey(departmentId), expenseId], (flow) => flow.reimbursementBalances(id, departmentId, expenseId!), expenseId !== null);
}
export function useReimbursementHistory(id: string, departmentId: string | null, requestId: string, enabled: boolean) {
  return useFlowQuery(id, ["history", scopeKey(departmentId), requestId], (flow) => flow.reimbursementHistory(id, departmentId, requestId), enabled);
}
export function usePaymentAcknowledgements(id: string, departmentId: string | null, requestId: string, enabled: boolean) {
  return useFlowQuery(id, ["payments", scopeKey(departmentId), requestId], (flow) => flow.paymentAcknowledgements(id, departmentId, requestId), enabled);
}
export function useAcknowledgementCorrections(id: string, departmentId: string | null, paymentId: string, enabled: boolean) {
  return useFlowQuery(id, ["corrections", scopeKey(departmentId), paymentId], (flow) => flow.acknowledgementCorrections(id, departmentId, paymentId), enabled);
}
export function useEligiblePaymentItems(id: string, departmentId: string | null, enabled: boolean) {
  return useFlowQuery(id, ["eligible", scopeKey(departmentId)], (flow) => flow.eligiblePaymentItems(id, departmentId), enabled);
}
export function usePaymentRunRecords(id: string, departmentId: string | null, enabled: boolean) {
  return useFlowQuery(id, ["runs", scopeKey(departmentId)], (flow) => flow.listPaymentRuns(id, departmentId), enabled);
}

/** One write through the flow repository, scoped to a finance context. */
export function useFlowMutation<TVars, TResult>(id: string, run: (flow: ReimbursementFlowRepository, vars: TVars) => Promise<TResult>) {
  return useCompanyMutation(id, (repo, _id, vars: TVars) => run(reimbursementFlow(repo), vars));
}
