import { describe, expect, it } from "vitest";
import type { SharedExpense } from "@/data/social-domain";
import { LEDGER_CURRENCIES, ledgerCurrencyLabel, ledgerErrorKey } from "./ledger-currency";
import { financeRecordOffer } from "./record-in-personal-finance";
import { canWithdrawProposal } from "./withdraw-proposal";

const settlement = (over: object = {}) => ({ status: "confirmed" as const, currency: "irr" as const, amount: 1_200_000, from: { id: "me", name: "", initials: "" }, scopeName: "Trip", ...over });

describe("ledger currency helper", () => {
  it("offers every currency with a verified exact scale, each once, common ones first", () => {
    expect(LEDGER_CURRENCIES.slice(0, 6)).toEqual(["IRR", "USD", "EUR", "GBP", "AED", "TRY"]);
    expect(new Set(LEDGER_CURRENCIES).size).toBe(LEDGER_CURRENCIES.length);
    for (const code of ["JPY", "KWD", "CHF", "CAD"]) expect(LEDGER_CURRENCIES).toContain(code);
    expect(ledgerCurrencyLabel("IRR", "en")).toContain("IRR");
    expect(ledgerErrorKey({ reason: "LEDGER_CURRENCY_MISMATCH" })).toBe("mismatch");
    expect(ledgerErrorKey({ reason: "LEDGER_CURRENCY_LOCKED" })).toBe("locked");
    expect(ledgerErrorKey(null)).toBeNull();
  });
});

describe("Record in Personal Finance (BL-06): prefilled, exact, never invented", () => {
  it("builds the quick-add line in the person's display unit", () => {
    expect(financeRecordOffer(settlement(), "rial", "Settle up Trip")).toEqual({ kind: "offer", line: "12000 Settle up Trip #other" });
    expect(financeRecordOffer(settlement(), "toman", "Settle up Trip")).toEqual({ kind: "offer", line: "1200 Settle up Trip #other" });
  });
  it("refuses amounts that are not exact, other currencies, received payments and unconfirmed ones", () => {
    expect(financeRecordOffer(settlement({ amount: 1_200_050 }), "rial", "x")).toEqual({ kind: "none", reason: "inexact" });
    expect(financeRecordOffer(settlement({ amount: 1_200_500 }), "toman", "x")).toEqual({ kind: "none", reason: "inexact" });
    for (const currency of ["eur", "usd", "jpy", "kwd"] as const) expect(financeRecordOffer(settlement({ currency }), "rial", "x")).toEqual({ kind: "none", reason: "currency" });
    expect(financeRecordOffer(settlement({ from: { id: "p", name: "", initials: "" } }), "rial", "x")).toEqual({ kind: "none", reason: "received" });
    expect(financeRecordOffer(settlement({ status: "recorded" }), "rial", "x")).toEqual({ kind: "none", reason: "unconfirmed" });
  });
});

describe("Withdraw proposal gating", () => {
  const person = (id: string) => ({ id, name: id, initials: id });
  const expense = (over: object) => ({ status: "proposed", proposer: person("me"), pendingEdit: null, ...over }) as unknown as SharedExpense;
  it("only the proposer of the pending revision", () => {
    expect(canWithdrawProposal(expense({}))).toBe(true);
    expect(canWithdrawProposal(expense({ proposer: person("ana") }))).toBe(false);
    expect(canWithdrawProposal(expense({ status: "edit-pending", pendingEdit: { by: person("me") } }))).toBe(true);
    expect(canWithdrawProposal(expense({ status: "edit-pending", proposer: person("me"), pendingEdit: { by: person("ana") } }))).toBe(false);
    expect(canWithdrawProposal(expense({ status: "approved" }))).toBe(false);
  });
});
