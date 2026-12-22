/*
 * Exact comparisons / differences of the API's decimal strings (BigInt on scaled digits). Money here is never a Number:
 * the server's reserved / pending / available figures are compared and subtracted without rounding.
 */

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

function parts(value: string): { int: string; frac: string } {
  const match = DECIMAL.exec(value.trim());
  if (!match) throw new RangeError(`Not a non-negative decimal: "${value}"`);
  return { int: match[1]!, frac: match[2] ?? "" };
}

function scaled(value: string, places: number): bigint {
  const { int, frac } = parts(value);
  return BigInt(int + frac.padEnd(places, "0"));
}

const places = (...values: string[]) => Math.max(...values.map((value) => parts(value).frac.length));

/** -1 / 0 / 1: a < b, a = b, a > b. */
export function compareDecimal(a: string, b: string): -1 | 0 | 1 {
  const scale = places(a, b);
  const left = scaled(a, scale);
  const right = scaled(b, scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** a − b clamped at 0, keeping the longer of the two scales ("120.50" − "5.5" = "115.00"). */
export function subtractDecimal(a: string, b: string): string {
  const scale = places(a, b);
  const diff = scaled(a, scale) - scaled(b, scale);
  if (diff <= 0n) return scale ? `0.${"0".repeat(scale)}` : "0";
  const digits = diff.toString().padStart(scale + 1, "0");
  return scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
}

export const isPositiveDecimal = (value: string): boolean => /[1-9]/.test(value);

/** a + b, keeping the longer of the two scales. */
export function addDecimal(a: string, b: string): string {
  const scale = places(a, b);
  const sum = scaled(a, scale) + scaled(b, scale);
  const digits = sum.toString().padStart(scale + 1, "0");
  return scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
}
