import type { SubmitRoute } from "./company-domain";

/*
 * P06-B · CO-3 reimbursement requests, payment runs, payment acknowledgements and corrections. Every method is live-only
 * (optional on CompanyRepository) and takes the finance context (null department = company root). Money is the API's
 * exact decimal STRING (never a Number): arithmetic and comparison go through the decimal helpers.
 *
 * What the Backend does (planner-backend company-reimbursements / company-payment-runs services):
 * - A request is created from an APPROVED expense the caller paid (payer = caller); only that person edits (DRAFT),
 *   submits, cancels (DRAFT / SUBMITTED) or closes (APPROVED, nothing pending) it.
 * - A request is approved only through a published REIMBURSEMENT chain (submit-by-policy first, else a chosen chain);
 *   there is no named-reviewer path for reimbursements.
 * - A manager (Owner / Org Admin, or a Dept Manager inside their department) other than the beneficiary records that a
 *   payment was made outside the app ("proposes an acknowledgement"); the beneficiary then Acknowledges or Disputes it.
 *   Nothing here moves money.
 * - A payment run is an internal batch of such records; confirming it (by a manager other than its creator) proposes one
 *   acknowledgement per item. A cancelled run frees its items.
 */

export type ReimbursementState = "draft" | "submitted" | "approved" | "rejected" | "canceled" | "closed" | "invalidated";
export type ReimbursementSettlement = "unacknowledged" | "partial" | "full";

export interface ReimbursementPerson {
  accessId: string;
  name: string;
}

export interface ReimbursementRequest {
  id: string;
  /** The finance context the request lives in (null = company root). */
  departmentId: string | null;
  contextName: string;
  revision: number;
  state: ReimbursementState;
  settlement: ReimbursementSettlement;
  beneficiary: ReimbursementPerson;
  /** The caller is the beneficiary (only they edit, submit, cancel, close and decide acknowledgements). */
  mine: boolean;
  /** Exact decimal strings in `currency`. */
  amount: string;
  reserved: string;
  acknowledged: string;
  pending: string;
  currency: string;
  scale: number;
  expenseVersionId: string;
  createdAt: string;
  updatedAt: string;
}

/** An approved expense the caller paid, in the context the request would live in. */
export interface ReimbursableExpense {
  id: string;
  departmentId: string | null;
  title: string;
  /** Exact decimal string: what the expense entitles to. */
  amount: string;
  currency: string;
  scale: number;
  date: string;
  effectiveVersionId: string;
}

/** Server-authoritative balance of one expense (managers only: the Backend refuses the read to anyone else). */
export interface ReimbursementBalance {
  beneficiaryName: string | null;
  currency: string;
  scale: number;
  entitlement: string;
  reserved: string;
  acknowledged: string;
  pending: string;
  available: string;
  excess: string;
  reconciliationRequired: boolean;
}

export type ReimbursementEffectKind = "initial" | "approval" | "propose" | "acknowledge" | "dispute" | "cancel" | "close" | "correction" | "supersede";

export interface ReimbursementEffect {
  id: string;
  kind: ReimbursementEffectKind;
  createdAt: string;
  by: string | null;
  entitlement: string;
  reserved: string;
  acknowledged: string;
  pending: string;
}

export type PaymentAcknowledgementState = "proposed" | "acknowledged" | "disputed" | "canceled" | "invalidated";

export interface PaymentAcknowledgement {
  id: string;
  requestId: string;
  revision: number;
  state: PaymentAcknowledgementState;
  amount: string;
  reference: string | null;
  author: ReimbursementPerson;
  authorIsMe: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AcknowledgementCorrectionState = "proposed" | "acknowledged" | "declined" | "canceled";

export interface AcknowledgementCorrection {
  id: string;
  paymentId: string;
  revision: number;
  state: AcknowledgementCorrectionState;
  amount: string;
  reason: string;
  author: ReimbursementPerson;
  authorIsMe: boolean;
  createdAt: string;
  updatedAt: string;
}

export type PaymentRunState = "open" | "confirmed" | "canceled";

export interface PaymentRunRecord {
  id: string;
  departmentId: string | null;
  label: string;
  state: PaymentRunState;
  currency: string;
  total: string;
  reference: string | null;
  items: { reimbursementId: string; amount: string; acknowledgementId: string | null }[];
  closedAt: string | null;
  revision: number;
  createdAt: string;
  /** Server flags: the creator may not confirm their own run. */
  can: { confirm: boolean; cancel: boolean };
}

export interface EligiblePaymentItem {
  reimbursementId: string;
  beneficiaryName: string;
  amount: string;
  currency: string;
}

export type PaymentDecision = "acknowledge" | "dispute";
export type CorrectionDecision = "acknowledge" | "decline";

export interface ReimbursementFlowRepository {
  reimbursementRequests(id: string, departmentId: string | null): Promise<ReimbursementRequest[]>;
  reimbursementRequest(id: string, departmentId: string | null, requestId: string): Promise<ReimbursementRequest>;
  /** Approved expenses the caller paid and may claim (one list read per context). */
  reimbursableExpenses(id: string, departmentId: string | null): Promise<ReimbursableExpense[]>;
  /** `null` when the caller may not read balances (the Backend allows managers only). */
  reimbursementBalances(id: string, departmentId: string | null, expenseId: string): Promise<ReimbursementBalance[] | null>;
  /** `actionKey` (a UUID) is stable per user action: it is both the new request's id and its Idempotency-Key, so a retry replays. */
  createReimbursement(id: string, departmentId: string | null, input: { expenseId: string; amount: string; actionKey: string }): Promise<ReimbursementRequest>;
  updateReimbursementAmount(id: string, departmentId: string | null, requestId: string, amount: string): Promise<ReimbursementRequest>;
  /** `policy` first; `chain` when the server says no policy applies. A `reviewer` route is refused: reimbursements have none. */
  submitReimbursement(id: string, departmentId: string | null, requestId: string, route: SubmitRoute): Promise<ReimbursementRequest>;
  cancelReimbursement(id: string, departmentId: string | null, requestId: string): Promise<ReimbursementRequest>;
  closeReimbursement(id: string, departmentId: string | null, requestId: string): Promise<ReimbursementRequest>;
  reimbursementHistory(id: string, departmentId: string | null, requestId: string): Promise<ReimbursementEffect[]>;

  paymentAcknowledgements(id: string, departmentId: string | null, requestId: string): Promise<PaymentAcknowledgement[]>;
  proposePaymentAcknowledgement(id: string, departmentId: string | null, requestId: string, input: { amount: string; reference: string; actionKey: string }): Promise<PaymentAcknowledgement>;
  decidePaymentAcknowledgement(id: string, departmentId: string | null, paymentId: string, decision: PaymentDecision): Promise<PaymentAcknowledgement>;
  cancelPaymentAcknowledgement(id: string, departmentId: string | null, paymentId: string): Promise<PaymentAcknowledgement>;
  acknowledgementCorrections(id: string, departmentId: string | null, paymentId: string): Promise<AcknowledgementCorrection[]>;
  proposeAcknowledgementCorrection(id: string, departmentId: string | null, paymentId: string, input: { amount: string; reason: string; actionKey: string }): Promise<AcknowledgementCorrection>;
  decideAcknowledgementCorrection(id: string, departmentId: string | null, paymentId: string, correctionId: string, decision: CorrectionDecision): Promise<AcknowledgementCorrection>;
  cancelAcknowledgementCorrection(id: string, departmentId: string | null, paymentId: string, correctionId: string): Promise<AcknowledgementCorrection>;

  eligiblePaymentItems(id: string, departmentId: string | null): Promise<EligiblePaymentItem[]>;
  listPaymentRuns(id: string, departmentId: string | null): Promise<PaymentRunRecord[]>;
  paymentRunRecord(id: string, departmentId: string | null, runId: string): Promise<PaymentRunRecord>;
  createPaymentRun(id: string, departmentId: string | null, input: { label: string; reimbursementIds: string[]; actionKey: string }): Promise<PaymentRunRecord>;
  confirmPaymentRun(id: string, departmentId: string | null, runId: string, reference: string): Promise<PaymentRunRecord>;
  cancelPaymentRun(id: string, departmentId: string | null, runId: string): Promise<PaymentRunRecord>;
}
