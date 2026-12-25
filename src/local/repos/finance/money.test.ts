import { describe, expect, it } from "vitest";
import { currencyScale, fromUnits, IRR_SCALE, toUnits, tomanToUnits, unitsToText, unitsToToman } from "./money";

describe("currency scales (Backend table, 0-4)", () => {
  it("reads the table and refuses unknown codes", () => {
    expect(IRR_SCALE).toBe(2);
    expect(currencyScale("JPY")).toBe(0);
    expect(currencyScale("KWD")).toBe(3);
    expect(currencyScale("CLF")).toBe(4);
    expect(() => currencyScale("XXX")).toThrow(RangeError);
    expect(() => currencyScale("toString")).toThrow(RangeError);
  });
});

describe("toUnits / fromUnits", () => {
  it("is exact at scale 0 and 4", () => {
    expect(toUnits("1234", 0)).toBe(1234n);
    expect(toUnits("0.1234", 4)).toBe(1234n);
    expect(toUnits("12.5", 4)).toBe(125000n);
    expect(fromUnits(1234n, 0)).toBe("1234");
    expect(fromUnits(5n, 4)).toBe("0.0005");
    expect(fromUnits(-125000n, 4)).toBe("-12.5000");
  });

  it("refuses extra digits when exact (the server never rounds)", () => {
    expect(() => toUnits("1.5", 0)).toThrow(RangeError);
    expect(() => toUnits("0.12345", 4)).toThrow(RangeError);
    expect(() => toUnits("1e3", 2)).toThrow(RangeError);
    expect(() => toUnits("", 2)).toThrow(RangeError);
    expect(() => toUnits("1", 5)).toThrow(RangeError);
  });

  it("rounds HALF_UP: ties away from zero, at +-.5 and either side of it", () => {
    expect(toUnits("0.5", 0, "half-up")).toBe(1n);
    expect(toUnits("0.49", 0, "half-up")).toBe(0n);
    expect(toUnits("2.5", 0, "half-up")).toBe(3n);
    expect(toUnits("-0.5", 0, "half-up")).toBe(-1n);
    expect(toUnits("-2.5", 0, "half-up")).toBe(-3n);
    expect(toUnits("-2.49", 0, "half-up")).toBe(-2n);
    expect(toUnits("-0.4", 0, "half-up")).toBe(0n);
    expect(toUnits("0.00005", 4, "half-up")).toBe(1n);
    expect(toUnits("0.00004999", 4, "half-up")).toBe(0n);
    expect(toUnits("1.005", 2, "half-up")).toBe(101n);
    expect(toUnits("9.995", 2, "half-up")).toBe(1000n);
    expect(toUnits("-9.995", 2, "half-up")).toBe(-1000n);
  });

  it("is exact beyond the safe integer range", () => {
    const big = "123456789012345678901234567.89";
    expect(fromUnits(toUnits(big, 2), 2)).toBe(big);
    expect(unitsToText(toUnits(big, 2), 2)).toBe(big);
  });
});

describe("unitsToText", () => {
  it("shows the shortest exact decimal, negatives included", () => {
    expect(unitsToText(125000n, 2)).toBe("1250");
    expect(unitsToText(1250n, 2)).toBe("12.5");
    expect(unitsToText(-5n, 2)).toBe("-0.05");
    expect(unitsToText(0n, 2)).toBe("0");
  });
});

describe("Toman -> IRR units (HALF_UP at the IRR scale)", () => {
  it("is exact for whole Toman and typed decimals", () => {
    expect(tomanToUnits(250000)).toBe(250000000n);
    expect(tomanToUnits(12.5)).toBe(12500n);
    // 0.1 + 0.2 is a float artefact; the typed text is what counts.
    expect(tomanToUnits(0.3)).toBe(300n);
    expect(tomanToUnits(0.1 + 0.2)).toBe(300n);
  });

  it("rounds half up at the Rial scale boundary (0.0005 Toman = 0.005 Rial -> 0.01)", () => {
    expect(tomanToUnits(0.0005)).toBe(1n);
    expect(tomanToUnits(1.0005)).toBe(1001n);
    expect(tomanToUnits(0.00049)).toBe(0n);
    expect(tomanToUnits(-0.0005)).toBe(-1n);
    expect(tomanToUnits(-1.0005)).toBe(-1001n);
  });

  it("handles exponent notation and refuses what a number cannot give back", () => {
    expect(tomanToUnits(1e-7)).toBe(0n);
    expect(() => tomanToUnits(1e21)).toThrow(RangeError);
    expect(() => tomanToUnits(Number.NaN)).toThrow(RangeError);
    expect(() => tomanToUnits(Infinity)).toThrow(RangeError);
    expect(() => tomanToUnits(9_100_000_000_000)).toThrow(RangeError);
  });

  it("round-trips large safe values and negatives", () => {
    for (const value of [9_000_000_000_000, 123456789012.345, 1, 0.001, -4500.25]) expect(unitsToToman(tomanToUnits(value))).toBe(value);
  });
});
