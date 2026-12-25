import csvFormula from "./fixtures/csv-formula.json";
import currencyScales from "./fixtures/currency-scales.json";
import dateBoundaries from "./fixtures/date-boundaries.json";
import dstResolution from "./fixtures/dst-resolution.json";
import estimateAccuracy from "./fixtures/estimate-accuracy.json";
import moneyExact from "./fixtures/money-exact.json";
import recurrenceMatch from "./fixtures/recurrence-match.json";

/*
 * Shared parity vectors (P14/P15 lane D). Each fixture's `meta` names the
 * Backend file and commit it came from. These are data only: tests run them
 * through the existing Client rule modules; nothing here is a rule engine.
 */

export const FIXTURES = {
  "csv-formula": csvFormula,
  "currency-scales": currencyScales,
  "date-boundaries": dateBoundaries,
  "dst-resolution": dstResolution,
  "estimate-accuracy": estimateAccuracy,
  "money-exact": moneyExact,
  "recurrence-match": recurrenceMatch,
} as const;

export type FixtureName = keyof typeof FIXTURES;
export type Fixture<N extends FixtureName> = (typeof FIXTURES)[N];

export const PARITY_BACKEND_COMMIT = "39fe947";

export function loadFixture<N extends FixtureName>(name: N): Fixture<N> {
  return FIXTURES[name];
}
