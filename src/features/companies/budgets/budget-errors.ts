import { ApiHttpError } from "@/api/errors";
import { RepositoryError } from "@/data/repositories";

/*
 * P06-B · The key (`CompanyBudgetFlow.errors.<key>`) that explains a refused budget call. The server's own reason
 * travels as the RepositoryError message; anything unknown falls back to the generic key of its kind, so a refusal
 * is always said as a refusal.
 */
export const BUDGET_REASONS = [
  "invalid-money",
  "budget-limit",
  "change-pending",
  "budget-changed",
  "change-closed",
  "chain-controlled",
  "policy-applies",
  "self-approval",
  "currency-required",
  "commitment-exhausted",
  "currency-mismatch",
  "reason-required",
  "title-required",
  "window",
  "stale",
  "not-available",
] as const;

export type BudgetErrorKey = (typeof BUDGET_REASONS)[number] | "forbidden" | "invalid" | "unsupported" | "notFound" | "busy" | "failed";

export function budgetErrorKey(error: unknown): BudgetErrorKey {
  if (error instanceof ApiHttpError && error.status === 429) return "busy";
  if (!(error instanceof RepositoryError)) return "failed";
  if ((BUDGET_REASONS as readonly string[]).includes(error.message)) return error.message as BudgetErrorKey;
  if (error.code === "forbidden") return "forbidden";
  if (error.code === "conflict") return "stale";
  if (error.code === "invalid") return "invalid";
  if (error.code === "unsupported") return "unsupported";
  if (error.code === "not-found") return "notFound";
  return "failed";
}
