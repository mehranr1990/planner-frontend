# Parity findings (lane D; Backend 39fe947 read-only)

Fixtures: `fixtures/*.json` (each with a `meta` header: Backend source path + commit). Tests: `rules.parity.test.ts`, `finance-money.parity.test.ts`, `tasks.parity.test.ts`. `date-boundaries.json` Jalali/Iran blocks are Client-authored (the Backend has no Jalali vectors).

## Missing in the Client (vectors committed; `it.todo`)
- **F1 recurrence:** no local expansion, only the `Task.recurring` flag. Backend: `tasks/domain/recurrence.ts` (`matchesDate`, `recurrenceBatch`, `resolveRecurrenceInstant`), `calendar/domain/expansion.ts`. Needs a pure Client module; `recurrence-match.json` is ready.
- **F2 estimate accuracy:** no `estimateAccuracy`. `mock-insights.ts` is canned (buffer `floor(...)/25)*25`, can give 0, unclamped). Backend: `round((ratio-1)*100/5)*5` clamped 5–100, suggestion only at ratio ≥ 1.10. Only the apply step `planningDurationMinutes` (round up to 5 min) exists.
- **F3 FX:** no `converted`, `rateRatio`, `ratioPercent`; finance `money.ts` has HALF_UP text rounding only.

## Differences (tests pin today's Client behaviour)
- **F3a** `parseMinor`/`toUnits` accept "01.00"; Backend rejects (`INVALID_AMOUNT`) and caps integers at 28 digits.
- **F3b** `parseMinor` returns null above 2^53 (Numbers); Backend uses BigInt. Finance BigInt helpers cope.
- **F4 DST gaps/folds:** `dayMinutesToMs` never reports a gap and picks the later fold once.
  New_York 2024-03-10 02:30 (gap): Client 06:30Z, Backend null. Lord_Howe 2024-10-06 02:15 (gap): 2024-10-05T15:45Z vs null. Pacific/Apia 2011-12-30 (skipped day): 2011-12-30T22:00Z vs null. Lord_Howe 2024-04-07 01:45 (fold): Client second occurrence 2024-04-06T15:15Z, Backend first 14:45Z. New_York 2024-11-03 01:30, Asia/Tehran, Pacific/Kiritimati agree. A gap-aware resolver is needed before any local recurrence/reminder engine uses wall times.
- **F5 CSV injection:** Backend `formulaCell` guard `/^[\s﻿]*[=+\-@]/u` rejects on import; Client has no import guard and export `toCsv` (private `csvCell` in `analytics-screen.tsx`) quotes but does not neutralise `=CMD()`.

## Agree
165-code currency scale table (0–4), Gregorian leap/month-end/weekday arithmetic, Iran offsets (+03:30; +04:30 summer 2022), Jalali leap years and month/year edges, BigInt unit round trips, rejection of exponent/sign/NaN/extra precision, HALF_UP tie rule.
