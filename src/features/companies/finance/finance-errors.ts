import { RepositoryError } from "@/data/repositories";

/*
 * P06-A · One place that turns a refused finance call into the key of its explanation (`CompanyFinance.errors.<key>`).
 * The server's own reason travels as the RepositoryError message; anything unknown falls back to a generic key so a
 * refusal is always said as a refusal, never as a success or a saved draft.
 */
export const FINANCE_REASONS = [
  "distinct-reviewers",
  "distinct-stage-actors",
  "kind-mismatch",
  "policy-overlap",
  "chain-not-published",
  "escalation-needs-alternate",
  "invalid-money",
  "policy-criteria",
  "chain-controlled",
  "source-changed",
  "no-policy",
  "not-routed",
  "route-refused",
  "policy-applies",
  "policy-ambiguous",
  "policy-chain-mismatch",
  "already-submitted",
  "receipt-not-ready",
  "currency-required",
  "currency-not-set",
  "self-approval",
  "not-allowed",
  "stale",
  "category-unavailable",
  "project-unavailable",
  "receipt-type",
  "reason-required",
  "steps-range",
  "step-label",
  "title-required",
  "tiers-required",
  "tier-range",
  "window",
  "route-unsupported",
] as const;

export type FinanceErrorKey = (typeof FINANCE_REASONS)[number] | "forbidden" | "conflict" | "invalid" | "unsupported" | "notFound" | "failed";

export function financeErrorKey(error: unknown): FinanceErrorKey {
  if (!(error instanceof RepositoryError)) return "failed";
  const known = (FINANCE_REASONS as readonly string[]).includes(error.message) ? (error.message as FinanceErrorKey) : null;
  if (known) return known;
  if (error.code === "forbidden") return "forbidden";
  if (error.code === "conflict") return "conflict";
  if (error.code === "invalid") return "invalid";
  if (error.code === "unsupported") return "unsupported";
  if (error.code === "not-found") return "notFound";
  return "failed";
}
