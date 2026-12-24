import { OFFERED_LEDGER_CODES, type SocialIsoCode } from "@/data/social-currencies";

/*
 * SOC-6 / BE-18: one ledger currency per Group or Activity, chosen from the
 * Backend's finance currency table (the contract's Social ledger enum). The first expense or settlement fixes an unset ledger;
 * a different currency is 422 LEDGER_CURRENCY_MISMATCH; changing it after any
 * financial activity is 409 LEDGER_CURRENCY_LOCKED. No conversion, no per-expense
 * currency, no mixed totals.
 *
 * The Social screens show amounts exactly from integer minor units; each offered
 * code carries the Backend's canonical scale (IRR 2, JPY 0, KWD 3, …), copied
 * from its frozen table, never guessed. No FX, no per-expense currency.
 */

export type LedgerCurrencyCode = SocialIsoCode;

/** ISO codes a person may choose: every code with a verified exact scale (Backend table, src/data/social-currencies.ts), minus fund / unit-of-account codes. */
const FIRST: readonly LedgerCurrencyCode[] = ["IRR", "USD", "EUR", "GBP", "AED", "TRY"];
export const LEDGER_CURRENCIES: readonly LedgerCurrencyCode[] = [...FIRST, ...OFFERED_LEDGER_CODES.filter((c) => !FIRST.includes(c))];

/** The currency a new ledger starts with when nothing was chosen (the platform currency, Rial). */
export const DEFAULT_LEDGER_CURRENCY: LedgerCurrencyCode = "IRR";

/** Localized display name ("Iranian rial" / "ریال ایران"); the ISO code when the runtime has no name. */
export function ledgerCurrencyLabel(code: string, locale: string): string {
  try {
    const name = new Intl.DisplayNames([locale], { type: "currency" }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}

/** P11: 422 SETTLEMENT_EXCEEDS_BALANCE (a new payment above what is still owed, pending payments included). */
export function settlementExceedsBalance(error: unknown): boolean {
  const e = error as { reason?: unknown; code?: unknown; message?: unknown; details?: { code?: unknown }[] } | null | undefined;
  return [e?.reason, e?.code, e?.message, ...(Array.isArray(e?.details) ? e.details.map((d) => d?.code) : [])].includes("SETTLEMENT_EXCEEDS_BALANCE");
}

/** P11B: 422 PARTICIPANT_INELIGIBLE (a payee or person outside the ledger, or a payment not running debtor to creditor). */
export function participantIneligible(error: unknown): boolean {
  const e = error as { reason?: unknown; code?: unknown; message?: unknown; details?: { code?: unknown }[] } | null | undefined;
  return [e?.reason, e?.code, e?.message, ...(Array.isArray(e?.details) ? e.details.map((d) => d?.code) : [])].includes("PARTICIPANT_INELIGIBLE");
}

/** Server reasons (error code or first detail code) for the two ledger refusals. */
export function ledgerErrorKey(error: unknown): "mismatch" | "locked" | "required" | null {
  const e = error as { reason?: unknown; code?: unknown; message?: unknown; details?: { code?: unknown }[] } | null | undefined;
  for (const value of [e?.reason, e?.code, e?.message, ...(Array.isArray(e?.details) ? e.details.map((d) => d?.code) : [])]) {
    if (value === "LEDGER_CURRENCY_MISMATCH") return "mismatch";
    if (value === "LEDGER_CURRENCY_LOCKED") return "locked";
    if (value === "LEDGER_CURRENCY_REQUIRED") return "required";
  }
  return null;
}
