/*
 * Verification of a cross-currency transfer (Backend domain/money.ts `converted`, HALF_UP). The Backend never derives
 * the rate or the destination amount: the person enters both, and this only checks they agree. Nothing here converts
 * a balance or a total; aggregates stay per currency.
 */
export function rateRatio(value: string): { numerator: bigint; denominator: bigint } {
  if (!/^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,12})?$/.test(value)) throw new RangeError("INVALID_RATE");
  const [whole = "0", fraction = ""] = value.split(".");
  const numerator = BigInt(whole + fraction);
  if (numerator <= 0n) throw new RangeError("INVALID_RATE");
  return { numerator, denominator: 10n ** BigInt(fraction.length) };
}

export function converted(source: bigint, sourceScale: number, destScale: number, rate: string): bigint {
  const ratio = rateRatio(rate);
  const n = source * ratio.numerator * 10n ** BigInt(destScale);
  const d = ratio.denominator * 10n ** BigInt(sourceScale);
  if (n <= 0n) throw new RangeError("INVALID_AMOUNT");
  const q = n / d;
  return q + ((n % d) * 2n >= d ? 1n : 0n);
}
