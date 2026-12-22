import { ApiHttpError } from "@/api/errors";
import { newIdempotencyKey, type ApiClientFor } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-companies";
import type { Expense, SubmitRoute } from "../company-domain";
import { RepositoryError } from "../repositories";
import { conflictReason } from "./api-project-shared";
import { revisionTag } from "./api-shared";

/*
 * P06-A · How an expense is sent for approval. The SERVER decides what is allowed; the Client never works out
 * which policy tier applies:
 *   policy   → `submit-by-policy` (the chain the matching published tier names)
 *   chain    → `workflow-submit` with a chosen published chain (refused when a tier applies and names another chain)
 *   reviewer → legacy `submit` with one named reviewer (refused when a policy tier applies)
 * Every refusal keeps its server reason as the error message, so the UI can say exactly why — a refusal is never
 * shown as a saved draft or a success.
 */

type Client = ApiClientFor<paths>;

/** Server reasons the UI explains. `no-policy` = the server found no applicable published tier. */
export const SUBMIT_REASONS = {
  APPROVAL_POLICY_AMBIGUOUS: "policy-ambiguous",
  APPROVAL_POLICY_WORKFLOW_MISMATCH: "policy-chain-mismatch",
  APPROVAL_ALREADY_BOUND: "already-submitted",
  RECEIPT_NOT_READY: "receipt-not-ready",
  CONTROLLED_FINANCIAL_APPROVAL_REQUIRED: "chain-controlled",
  COMPANY_CURRENCY_REQUIRED: "currency-required",
} as const;

/**
 * `no-policy`: by-policy found no applicable published tier. `policy-applies`: a tier applies, so a chain or reviewer chosen by hand is refused.
 * The Backend only exposes a short allowlist of 409 reasons, so today most refusals arrive WITHOUT a reason: by-policy then reads
 * `not-routed` (no policy applies, or something else blocks it, e.g. a receipt still uploading) and a hand-picked route reads `route-refused`.
 */
export type SubmitReason = (typeof SUBMIT_REASONS)[keyof typeof SUBMIT_REASONS] | "no-policy" | "policy-applies" | "not-routed" | "route-refused" | "self-approval" | "not-allowed" | "stale";

/** A refused submission. The draft exists (`expense`); `reason` says why it was not submitted. */
export class ExpenseSubmitError extends RepositoryError {
  readonly reason: SubmitReason;
  readonly expense: Expense | null;
  constructor(code: ConstructorParameters<typeof RepositoryError>[0], reason: SubmitReason, expense: Expense | null) {
    super(code, reason);
    this.name = "ExpenseSubmitError";
    this.reason = reason;
    this.expense = expense;
  }
}

/** Maps a failed submission to its reason. `by-policy` refusals that mean "no policy applies" are told apart from other conflicts by the route. */
export function submitReasonOf(error: unknown, route: SubmitRoute): { code: "conflict" | "forbidden" | "invalid"; reason: SubmitReason } | null {
  if (!(error instanceof ApiHttpError)) return null;
  // A refused submission on any route: the requester or payer is among the approvers, or a named approver may not decide here.
  if (error.status === 403) return { code: "forbidden", reason: "self-approval" };
  const reason = conflictReason(error);
  // The server reuses one code: by-policy = "nothing applies"; a hand-picked route = "a policy applies".
  if (reason === "APPROVAL_POLICY_REQUIRED") return { code: "conflict", reason: route.kind === "policy" ? "no-policy" : "policy-applies" };
  if (reason && reason in SUBMIT_REASONS) return { code: "conflict", reason: SUBMIT_REASONS[reason as keyof typeof SUBMIT_REASONS] };
  // A conflict right after a fresh read of the revision is a business refusal, not a stale write.
  if (error.status === 409) return { code: "conflict", reason: route.kind === "policy" ? "not-routed" : "route-refused" };
  return null;
}

/** Sends one expense for approval by the chosen route. `tag` is the expense's current revision tag. */
export async function submitExpenseRoute(api: Client, id: string, scopeId: string, expenseId: string, tag: string, route: SubmitRoute): Promise<void> {
  const path = { id, scopeId };
  if (route.kind === "policy") {
    await api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/expenses/{expenseId}/submit-by-policy`, { path: { ...path, expenseId }, header: { "If-Match": tag } });
  } else if (route.kind === "chain") {
    await api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{target}/workflow-submit`, {
      path: { ...path, target: expenseId },
      header: { "If-Match": tag },
      body: { workflowVersionId: route.workflowVersionId },
    });
  } else {
    await api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{target}/submit`, {
      path: { ...path, target: expenseId },
      header: { "If-Match": tag },
      body: { reviewer: { accessId: route.accessId, generation: route.generation } },
    });
  }
}

export { newIdempotencyKey, revisionTag };
