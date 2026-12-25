import { SOCIAL_CURRENCY_SCALES } from "@/data/social-currencies";
import { shiftDecimal } from "@/lib/locale/decimal";

/*
 * Exact money for the local Finance repository. Only thin glue over what already exists: the Backend's
 * currency scale table (src/data/social-currencies.ts, 0-4 digits) and shiftDecimal (Toman <-> Rial).
 * No float arithmetic on amounts: an amount is a scaled bigint ("units") or a decimal string. The one rule
 * added here is HALF_UP (the Backend's rounding: a first dropped digit >= 5 rounds the magnitude up, so
 * 2.5 -> 3 and -2.5 -> -3); nothing existing rounds. There is no currency conversion.
 */

/** Minor-unit digits of an ISO code by the Backend table (0-4). Unknown codes throw: never guess a scale. */
export function currencyScale(code: string): number {
  if (!Object.prototype.hasOwnProperty.call(SOCIAL_CURRENCY_SCALES, code)) throw new RangeError(`Unknown currency "${code}"`);
  return SOCIAL_CURRENCY_SCALES[code as keyof typeof SOCIAL_CURRENCY_SCALES];
}

export const IRR_SCALE = currencyScale("IRR");

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * Decimal text -> integer units at `scale`. "exact" refuses extra fraction digits (what the server does);
 * "half-up" rounds them away (used only where a JS number is converted, e.g. Toman -> Rial).
 */
export function toUnits(value: string, scale: number, rounding: "exact" | "half-up" = "exact"): bigint {
  if (!Number.isInteger(scale) || scale < 0 || scale > 4) throw new RangeError(`Bad scale ${scale}`);
  const match = DECIMAL.exec(value.trim());
  if (!match) throw new RangeError(`Not a decimal: "${value}"`);
  const [, sign, int, frac = ""] = match;
  let magnitude = BigInt(int! + frac.slice(0, scale).padEnd(scale, "0"));
  if (frac.length > scale) {
    if (rounding === "exact") throw new RangeError(`More than ${scale} decimals: "${value}"`);
    if (frac.charCodeAt(scale) >= 53) magnitude += 1n; // "5"
  }
  return sign ? -magnitude : magnitude;
}

/** Units -> a decimal string with exactly `scale` digits ("-12.50"). */
export function fromUnits(units: bigint, scale: number): string {
  const negative = units < 0n;
  const raw = (negative ? -units : units).toString().padStart(scale + 1, "0");
  const text = scale ? `${raw.slice(0, -scale)}.${raw.slice(-scale)}` : raw;
  return negative ? `-${text}` : text;
}

/** Units -> the shortest exact decimal ("1250", "12.5", "-0.05"): the form the reports show. */
export function unitsToText(units: bigint, scale: number): string {
  return shiftDecimal(units.toString(), -scale);
}

function numberText(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError("Not a finite number");
  // String(n) is the shortest text that round-trips: the digits the person typed, not binary noise.
  const text = String(value);
  if (!/e/i.test(text)) return text;
  if (Math.abs(value) >= 1e21) throw new RangeError("The amount is too large");
  return value.toFixed(20);
}

const SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** Toman (the UI's number) -> IRR units at the IRR scale, HALF_UP. Refuses what a JS number cannot give back exactly. */
export function tomanToUnits(toman: number): bigint {
  const units = toUnits(shiftDecimal(numberText(toman), 1), IRR_SCALE, "half-up");
  if (units > SAFE || units < -SAFE) throw new RangeError("The amount is too large");
  return units;
}

/** IRR units -> Toman as the single correctly rounded division (exact whenever the units are a safe integer). */
export function unitsToToman(units: bigint): number {
  return Number(units) / 10 ** (IRR_SCALE + 1);
}
