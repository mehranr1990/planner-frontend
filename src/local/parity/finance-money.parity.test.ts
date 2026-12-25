import { describe, expect, it } from "vitest";
import { fromUnits, toUnits } from "../repos/finance/money";
import { loadFixture } from "./index";

/*
 * The Finance lane's exact-money helpers (src/local/repos/finance/money.ts, pure) against the Backend
 * money vectors. The finance REPOSITORY slots still refuse, so no repository-level parity test exists yet.
 */

const fx = loadFixture("money-exact");
const SCALE = { jpy: 0, usd: 2, kwd: 3, clf: 4 } as const;

describe("local finance money vs Backend units/amount", () => {
  it.each(fx.roundTrip)("$code $text <-> $minor units, no float", (c) => {
    const scale = SCALE[c.code as keyof typeof SCALE];
    expect(toUnits(c.text, scale)).toBe(BigInt(c.minor));
    expect(fromUnits(BigInt(c.minor), scale)).toBe(c.text);
  });

  it("adds amounts beyond binary-number precision without loss", () => {
    const sum = toUnits(fx.beyondSafeInteger.text, 2) + toUnits("0.01", 2);
    expect(fromUnits(sum, 2)).toBe(fx.beyondSafeInteger.backendPlusOneMinor);
  });

  it("negative zero-scale and zero three-scale amounts keep their shape", () => {
    expect(fromUnits(toUnits("-12", 0), 0)).toBe("-12");
    expect(fromUnits(toUnits("0", 3), 3)).toBe("0.000");
  });

  it.each(fx.rejectText.filter((c) => c.why !== "nan"))("exact mode rejects $text ($why)", (c) => {
    const scale = SCALE[c.code as keyof typeof SCALE];
    expect(() => toUnits(c.text, scale)).toThrow();
  });

  it("rejects NaN text and scales outside 0..4 like the Backend", () => {
    expect(() => toUnits("NaN", 2)).toThrow();
    expect(() => toUnits("1", 5)).toThrow();
    expect(() => toUnits("1", -1)).toThrow();
  });

  it("pins the divergence: leading zeros are accepted (Backend INVALID_AMOUNT)", () => {
    for (const c of fx.clientLenient) expect(toUnits(c.text, SCALE[c.code as keyof typeof SCALE])).toBe(BigInt(c.clientMinor));
  });

  it("rounds HALF_UP once (the Backend tie rule: dropped digit >= 5 rounds the magnitude up)", () => {
    expect(toUnits("0.005", 2, "half-up")).toBe(1n);
    expect(toUnits("0.0049999", 2, "half-up")).toBe(0n);
    expect(toUnits("12.345", 2, "half-up")).toBe(1235n);
    expect(toUnits("2.5", 0, "half-up")).toBe(3n);
  });
});
