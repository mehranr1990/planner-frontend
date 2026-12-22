/*
 * P06-B · CO-4 budgets, commitments, change requests and alert rules. Interface owned by the CO-4 work; every method
 * is live-only (optional on CompanyRepository) and takes the finance context (null department = company root).
 *
 * Money is always an exact decimal STRING exactly as the server sends it ("1500000.00"); nothing here converts it to
 * a Number. `spent`, `reserved` and `available` are the server's own figures; the Client never derives a variance.
 */

export type BudgetChangeState = "pending" | "approved" | "rejected" | "withdrawn";
export type BudgetAlertBasis = "spent" | "committed";

export interface BudgetRow {
  id: string;
  /** The finance context that holds it: a department / unit id, or null for the company root. */
  departmentId: string | null;
  departmentName: string;
  title: string;
  /** ISO 4217 code, the company's fixed currency. */
  currency: string;
  /** Decimal places of the currency. */
  scale: number;
  limit: string;
  spent: string;
  reserved: string;
  available: string;
  startDate: string;
  endDate: string;
  timezone: string;
  projectReferenceId: string | null;
  archived: boolean;
  revision: number;
}

export interface NewBudgetInput {
  /** One id per user action: it is the resource id and the Idempotency-Key, so a retry replays the same request. */
  actionId: string;
  title: string;
  /** Exact decimal in the company currency. */
  amount: string;
  startDate: string;
  endDate: string;
  projectReferenceId: string | null;
}

export interface BudgetCommitment {
  id: string;
  budgetId: string;
  amount: string;
  remaining: string;
  state: "active" | "released";
  revision: number;
  createdAt: string;
}

export interface BudgetChange {
  id: string;
  budgetId: string;
  direction: "increase" | "decrease";
  /** The size of the change (never the new total). */
  amount: string;
  currency: string;
  requesterId: string;
  requesterName: string;
  /** The caller raised it. */
  mine: boolean;
  reason: string | null;
  state: BudgetChangeState;
  decidedAt: string | null;
  decisionReason: string | null;
  revision: number;
  createdAt: string;
  /** The server's own flags: `canDecide` is false whenever the request is, or must be, in an approval chain. */
  canDecide: boolean;
  canWithdraw: boolean;
}

export interface NewBudgetChangeInput {
  actionId: string;
  direction: "increase" | "decrease";
  amount: string;
  reason: string;
}

export interface BudgetAlertRule {
  id: string;
  budgetId: string;
  /** An AMOUNT in the budget currency (not a percentage). */
  threshold: string;
  /** spent = what is spent; committed = spent + reserved. */
  basis: BudgetAlertBasis;
  /** Once an alert has fired it stays triggered; it is evaluated when budget figures change. */
  triggered: boolean;
  revoked: boolean;
  revision: number;
  createdAt: string;
}

export interface BudgetFlowRepository {
  /** Every budget the caller may manage, one list per finance context (archived included). */
  budgetRows(id: string): Promise<BudgetRow[]>;
  /** One budget, read fresh. */
  budgetRow(id: string, departmentId: string | null, budgetId: string): Promise<BudgetRow>;
  /** The company's fixed currency (ISO code), or null while it is not chosen. */
  budgetCurrency(id: string): Promise<string | null>;
  createBudget(id: string, departmentId: string | null, input: NewBudgetInput): Promise<BudgetRow>;
  setBudgetArchived(id: string, departmentId: string | null, budgetId: string, archived: boolean): Promise<BudgetRow>;

  budgetCommitments(id: string, departmentId: string | null, budgetId: string): Promise<BudgetCommitment[]>;
  createBudgetCommitment(id: string, departmentId: string | null, budgetId: string, input: { actionId: string; amount: string }): Promise<BudgetCommitment>;
  releaseBudgetCommitment(id: string, departmentId: string | null, commitment: BudgetCommitment): Promise<BudgetCommitment>;

  budgetChanges(id: string, departmentId: string | null, budgetId: string): Promise<BudgetChange[]>;
  budgetChange(id: string, departmentId: string | null, requestId: string): Promise<BudgetChange>;
  createBudgetChange(id: string, departmentId: string | null, budgetId: string, input: NewBudgetChangeInput): Promise<BudgetChange>;
  /** A direct decision: refused by the server whenever the request is, or must be, in an approval chain. */
  decideBudgetChange(id: string, departmentId: string | null, requestId: string, decision: "approve" | "reject", reason: string | null): Promise<BudgetChange>;
  withdrawBudgetChange(id: string, departmentId: string | null, requestId: string): Promise<BudgetChange>;

  /** All rules of one finance context (revoked ones included); the screen filters by budget. */
  budgetAlerts(id: string, departmentId: string | null): Promise<BudgetAlertRule[]>;
  createBudgetAlert(id: string, departmentId: string | null, input: { actionId: string; budgetId: string; threshold: string; basis: BudgetAlertBasis }): Promise<BudgetAlertRule>;
  revokeBudgetAlert(id: string, departmentId: string | null, rule: BudgetAlertRule): Promise<BudgetAlertRule>;
}

/* ── exact decimal helpers (no floats): API money has at most 4 decimals ── */

const MONEY = /^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,4})?$/;
const PLACES = 4;

export const isMoney = (value: string): boolean => MONEY.test(value);

/** "12.5" → 125000n (4 implied decimals). */
export function moneyUnits(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) throw new RangeError(`Not a decimal: "${value}"`);
  const fraction = (match[3] ?? "").padEnd(PLACES, "0").slice(0, PLACES);
  const units = BigInt(match[2]! + fraction);
  return match[1] ? -units : units;
}

/** 125000n with `scale` decimals → "12.5000" cut to scale: fromUnits(125000n, 1) = "12.5". */
export function unitsToMoney(units: bigint, scale: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(PLACES + 1, "0");
  const whole = digits.slice(0, digits.length - PLACES);
  const fraction = digits.slice(digits.length - PLACES).slice(0, Math.max(0, Math.min(PLACES, scale)));
  return `${negative && /[1-9]/.test(whole + fraction) ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** -1 / 0 / 1 */
export const compareMoney = (a: string, b: string): number => {
  const x = moneyUnits(a);
  const y = moneyUnits(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** Whole percent (0–100, floor) of `part` in `whole`, for a bar only; never shown as a figure. */
export function barPercent(part: string, whole: string): number {
  const total = moneyUnits(whole);
  if (total <= 0n) return 0;
  const value = (moneyUnits(part) * 100n) / total;
  return Number(value < 0n ? 0n : value > 100n ? 100n : value);
}
