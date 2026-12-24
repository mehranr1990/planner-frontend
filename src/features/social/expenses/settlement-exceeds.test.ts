import { describe, expect, it } from "vitest";
import { SocialError } from "@/data/social-repositories";
import { ledgerErrorKey, settlementExceedsBalance } from "./ledger-currency";
import en from "@/messages/en/socialFinanceFlow.json";
import fa from "@/messages/fa/socialFinanceFlow.json";

describe("P11 over-settlement refusal", () => {
  it("recognises the reason on the error, its code or its details", () => {
    expect(settlementExceedsBalance(new SocialError("invalid", "invalid", "SETTLEMENT_EXCEEDS_BALANCE"))).toBe(true);
    expect(settlementExceedsBalance({ details: [{ code: "SETTLEMENT_EXCEEDS_BALANCE" }] })).toBe(true);
    expect(settlementExceedsBalance(new SocialError("invalid"))).toBe(false);
    expect(settlementExceedsBalance(null)).toBe(false);
    expect(ledgerErrorKey(new SocialError("invalid", "invalid", "SETTLEMENT_EXCEEDS_BALANCE"))).toBeNull();
  });
  it("has en and fa copy", () => {
    expect(en.settle.exceedsBalance.length).toBeGreaterThan(10);
    expect(fa.settle.exceedsBalance.length).toBeGreaterThan(10);
    expect(Object.keys(en.settle).sort()).toEqual(Object.keys(fa.settle).sort());
  });
});
