import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CURRENCY_CODES } from "@/features/finance/currency-codes";
import { formatMinor, minorToInput, parseMinor } from "@/features/social/format";
import fixture from "./finance-currency-scales.fixture.json";
import { NOT_OFFERED_FOR_LEDGERS, OFFERED_LEDGER_CODES, SOCIAL_CURRENCY_SCALES, socialCurrencyOfCode } from "./social-currencies";
import { CURRENCY_DECIMALS } from "./social-domain";
import { computeBalances, computeSplit, simplifyTransfers } from "./social-money";

/*
 * The Client scale table is the Backend's canonical table (finance-currencies.ts financeCurrencyScales).
 * The fixture is a verbatim copy of it; when the sibling Backend checkout is present the test also
 * reads the Backend file itself, so drift is caught either way.
 */

describe("Social currency scales equal the Backend table", () => {
  it("matches the fixture copy of financeCurrencyScales exactly", () => {
    expect({ ...SOCIAL_CURRENCY_SCALES }).toEqual(fixture.scales);
    expect(Object.keys(fixture.scales)).toHaveLength(165);
  });

  it("covers exactly the Finance currency codes the contract serves", () => {
    expect(Object.keys(SOCIAL_CURRENCY_SCALES).sort()).toEqual([...CURRENCY_CODES].sort());
  });

  const backend = [process.env.PLANEXA_BACKEND_DIR, "D:/New folder/planner-backend-p07", "../planner-backend", "../planner-backend-p07"]
    .filter((d): d is string => !!d)
    .map((d) => resolve(d, "packages/api-contracts/src/finance-currencies.ts"))
    .find((f) => existsSync(f));
  it.skipIf(!backend)("matches the Backend source file when it is checked out next to the Client", () => {
    const text = readFileSync(backend!, "utf8");
    const table = /financeCurrencyScales[^=]*=\s*\{([\s\S]*?)\n\};/.exec(text)![1]!;
    const parsed = Object.fromEntries([...table.matchAll(/([A-Z]{3}):\s*(\d)/g)].map((m) => [m[1]!, Number(m[2])]));
    expect({ ...SOCIAL_CURRENCY_SCALES }).toEqual(parsed);
  });

  it("offers USD, EUR, GBP, AED, TRY and IRR with the Backend scales; funds are decodable but not offered", () => {
    for (const code of ["USD", "EUR", "GBP", "AED", "TRY", "IRR"]) expect(OFFERED_LEDGER_CODES).toContain(code);
    for (const code of NOT_OFFERED_FOR_LEDGERS) {
      expect(OFFERED_LEDGER_CODES).not.toContain(code);
      expect(socialCurrencyOfCode(code)).toBe(code.toLowerCase());
    }
    expect(socialCurrencyOfCode("XYZ")).toBeNull();
    expect(socialCurrencyOfCode(null)).toBeNull();
    expect(CURRENCY_DECIMALS).toMatchObject({ toman: 0, irr: 2, usd: 2, jpy: 0, kwd: 3, bhd: 3 });
  });
});

describe("exact minor-unit maths at scale 0, 2 and 3", () => {
  const cases = [
    { code: "jpy" as const, typed: "1250", minor: 1250, shown: "1,250" },
    { code: "usd" as const, typed: "12.50", minor: 1250, shown: "12.50" },
    { code: "kwd" as const, typed: "1.250", minor: 1250, shown: "1.250" },
  ];
  it.each(cases)("$code: parse, input text and display round-trip", ({ code, typed, minor, shown }) => {
    expect(parseMinor(typed, code)).toBe(minor);
    expect(minorToInput(minor, code)).toBe(typed);
    expect(formatMinor(minor, code, "latn")).toBe(shown);
    expect(parseMinor(formatMinor(minor, code, "latn"), code)).toBe(minor);
  });

  it("Persian digits parse and show exactly", () => {
    expect(parseMinor("۱۲٫۵۰", "usd")).toBe(1250);
    expect(parseMinor("۱٫۲۵۰", "kwd")).toBe(1250);
    expect(formatMinor(1250, "kwd", "fa")).toBe("۱٫۲۵۰");
    expect(formatMinor(5, "kwd", "fa")).toBe("۰٫۰۰۵");
  });

  it("refuses more decimals than the scale, never rounds", () => {
    expect(parseMinor("12.5", "jpy")).toBeNull();
    expect(parseMinor("12.505", "usd")).toBeNull();
    expect(parseMinor("1.2501", "kwd")).toBeNull();
    expect(parseMinor("0.001", "kwd")).toBe(1);
  });

  it("splits hand out the remainder one minor unit at a time at any scale, and balances net to zero", () => {
    // 10 JPY (scale 0) three ways: 4/3/3. 10.000 KWD three ways: 3334/3333/3333 thousandths.
    expect(computeSplit(10, { method: "equal", participants: ["a", "b", "c"] }, "a").shares.map((s) => s.amount)).toEqual([4, 3, 3]);
    const kwd = computeSplit(10_000, { method: "equal", participants: ["a", "b", "c"] }, "b");
    expect(kwd.shares.map((s) => s.amount)).toEqual([3333, 3334, 3333]);
    expect(kwd.shares.reduce((n, s) => n + s.amount, 0)).toBe(10_000);
    const rows = computeBalances([{ payerId: "a", amount: 10_000, shares: kwd.shares }], [], ["a", "b", "c"]);
    expect(rows.reduce((n, r) => n + r.net, 0)).toBe(0);
    expect(simplifyTransfers(rows, ["a", "b", "c"]).reduce((n, t) => n + t.amount, 0)).toBe(6667);
  });
});
