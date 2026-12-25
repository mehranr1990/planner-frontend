import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import scalesTable from "@/data/finance-currency-scales.fixture.json";
import { SOCIAL_CURRENCY_SCALES, type SocialIsoCode } from "@/data/social-currencies";
import type { SocialCurrency } from "@/data/social-domain";
import { computeSplit } from "@/data/social-money";
import { planningDurationMinutes } from "@/features/planner-settings/planner-settings";
import { toCsv } from "@/features/projects/analytics/analytics-screen";
import { formatMinor, minorToInput, parseMinor } from "@/features/social/format";
import {
  addDaysToDay,
  dayMinutesToMs,
  dayOfInstant,
  dayToLocalDate,
  instantToClockTime,
  parseClockTime,
  parseDay,
  weekdayOfDay,
} from "@/lib/dates/clock-time";
import { getJalaliParts } from "@/lib/dates/jalali";
import { createCalendarDate, getDaysInCalendarMonth, isJalaliLeapYear } from "@/lib/dates/month-grid";
import { APP_TIME_ZONE, setPlannerTimeZone } from "@/lib/dates/zone";
import { estimateAccuracy } from "../rules/estimate-accuracy";
import { matchesDate, recurrenceBatch, type RecurrenceDefinition } from "../rules/recurrence";
import { localDateAt, resolveWallTime } from "../rules/wall-time";
import { loadFixture, PARITY_BACKEND_COMMIT } from "./index";

afterEach(() => {
  setPlannerTimeZone(APP_TIME_ZONE);
});

const backendDir = [process.env.PLANEXA_BACKEND_DIR, "D:/New folder/planner-backend", "../planner-backend"].filter((d): d is string => !!d).find((d) => existsSync(d));
const backendFile = (path: string) => (backendDir && existsSync(resolve(backendDir, path)) ? readFileSync(resolve(backendDir, path), "utf8") : null);

describe("fixture headers", () => {
  it.each(["csv-formula", "currency-scales", "date-boundaries", "dst-resolution", "estimate-accuracy", "money-exact", "recurrence-match"] as const)("%s names its Backend source and commit", (name) => {
    const { meta } = loadFixture(name);
    expect(meta.backendCommit).toBe(PARITY_BACKEND_COMMIT);
    expect(meta.backendSource.length).toBeGreaterThan(10);
  });
});

describe("drift guard against the Backend checkout (skipped when absent)", () => {
  const recurrenceSpec = backendFile("apps/api/src/modules/tasks/domain/recurrence.spec.ts");
  const csvSpec = backendFile("apps/api/src/modules/projects/domain/csv-import.spec.ts");
  it.skipIf(!recurrenceSpec)("every DST vector still appears in the Backend recurrence spec", () => {
    for (const c of loadFixture("dst-resolution").resolve) expect(recurrenceSpec, c.local).toContain(`'${c.local}', '${c.zone}'`);
  });
  it.skipIf(!csvSpec)("every formula cell still appears in the Backend CSV spec", () => {
    for (const cell of loadFixture("csv-formula").formula) expect(csvSpec, cell).toContain(cell.replace(/\t/g, "\\t"));
  });
});

describe("DST, fold and gap (Backend resolveRecurrenceInstant vs Client dayMinutesToMs)", () => {
  const clientInstant = (local: string, zone: string) => {
    setPlannerTimeZone(zone);
    const [day, time] = local.split("T") as [string, string];
    return new Date(dayMinutesToMs(day, parseClockTime(time.slice(0, 5))!)).toISOString();
  };
  // Where the Backend resolves a wall time the Client agrees; the rest are pinned divergences (FINDINGS F4).
  const agree = ["fold", "iran", "plus14"];
  it.each(loadFixture("dst-resolution").resolve.filter((c) => agree.includes(c.kind)))("agrees on $kind $local $zone", (c) => {
    expect(clientInstant(c.local, c.zone)).toBe(c.utc);
  });
  it("pins the known divergences: the Client never reports a gap and picks the later fold in a 30-minute zone", () => {
    const byKind = Object.fromEntries(loadFixture("dst-resolution").resolve.map((c) => [c.kind, c]));
    expect(byKind.gap!.utc).toBeNull();
    expect(clientInstant(byKind.gap!.local, byKind.gap!.zone)).toBe("2024-03-10T06:30:00.000Z");
    expect(clientInstant(byKind["gap-30min"]!.local, byKind["gap-30min"]!.zone)).toBe("2024-10-05T15:45:00.000Z");
    expect(clientInstant(byKind["skipped-day"]!.local, byKind["skipped-day"]!.zone)).toBe("2011-12-30T22:00:00.000Z");
    expect(byKind["fold-30min"]!.utc).toBe("2024-04-06T14:45:00.000Z");
    expect(clientInstant(byKind["fold-30min"]!.local, byKind["fold-30min"]!.zone)).toBe("2024-04-06T15:15:00.000Z");
  });
  it.each(loadFixture("dst-resolution").localDateAt)("local date of $instant in $zone is $date", (c) => {
    setPlannerTimeZone(c.zone);
    expect(dayOfInstant(c.instant)).toBe(c.date);
  });
  it.each(loadFixture("dst-resolution").nextDate)("adds $days day to $from", (c) => {
    expect(addDaysToDay(c.from, c.days)).toBe(c.to);
  });
});

describe("date boundaries", () => {
  const fx = loadFixture("date-boundaries");
  it.each(fx.gregorian.valid)("accepts %s", (day) => expect(parseDay(day)).not.toBeNull());
  it.each(fx.gregorian.invalid)("rejects %s", (day) => expect(parseDay(day)).toBeNull());
  it.each(fx.gregorian.addDays)("$from + $days = $to", (c) => expect(addDaysToDay(c.from, c.days)).toBe(c.to));
  it.each(fx.gregorian.weekday)("weekday of $day is $dow", (c) => expect(weekdayOfDay(c.day)).toBe(c.dow));

  it.each(fx.jalali.edges)("Jalali edge $gregorian is $jalali", (c) => {
    const parts = getJalaliParts(dayToLocalDate(c.gregorian));
    expect([parts.year, parts.month, parts.day]).toEqual(c.jalali);
  });
  it("applies the Solar Hijri leap rule and month lengths", () => {
    for (const y of fx.jalali.leapYears) expect(isJalaliLeapYear(y), String(y)).toBe(true);
    for (const y of fx.jalali.commonYears) expect(isJalaliLeapYear(y), String(y)).toBe(false);
    for (const [year, lengths] of Object.entries(fx.jalali.monthLengths)) {
      lengths.forEach((length, i) => expect(getDaysInCalendarMonth(createCalendarDate("jalali", Number(year), i + 1, 1), "jalali"), `${year}/${i + 1}`).toBe(length));
    }
  });
  it.each(fx.iran.offsets)("Asia/Tehran wall time of $utc is $wall", (c) => {
    setPlannerTimeZone(fx.iran.zone);
    expect(`${dayOfInstant(c.utc)}T${instantToClockTime(c.utc)}`).toBe(c.wall);
  });
});

describe("estimate buffers", () => {
  const fx = loadFixture("estimate-accuracy");
  it.each(fx.bufferApplication.cases)("$raw min at +$percent% plans $minutes min", (c) => {
    expect(planningDurationMinutes(c.raw, ["design"], { design: c.percent })).toBe(c.minutes);
  });
  it("the Backend suggestion fixture feeds the apply step (60% on a 60 min design task)", () => {
    const ready = fx.cases[1]!.expected as { pattern: { suggestion: { category: string; bufferPercent: number } } };
    const { category, bufferPercent } = ready.pattern.suggestion;
    expect(planningDurationMinutes(60, [category], { [category]: bufferPercent })).toBe(100);
  });
});

describe("currency scales 0-4", () => {
  const fx = loadFixture("currency-scales");
  it("the committed full table has 165 codes, all within 0..4 (no scale 1 in ISO)", () => {
    const values = Object.values(scalesTable.scales);
    expect(values).toHaveLength(fx.count);
    expect(Math.min(...values)).toBe(fx.scaleRange[0]);
    expect(Math.max(...values)).toBe(fx.scaleRange[1]);
    for (const scale of [0, 2, 3, 4]) expect(values).toContain(scale);
  });
  it.each(fx.spot)("$code has scale $scale in the Backend table and the Client", (c) => {
    expect((scalesTable.scales as Record<string, number>)[c.code]).toBe(c.scale);
    expect(SOCIAL_CURRENCY_SCALES[c.code as SocialIsoCode]).toBe(c.scale);
  });
});

describe("exact money (Client minor-unit rules vs Backend decimal strings)", () => {
  const fx = loadFixture("money-exact");
  it.each(fx.roundTrip)("$code $text <-> $minor minor units", (c) => {
    const code = c.code as SocialCurrency;
    expect(parseMinor(c.text, code)).toBe(c.minor);
    expect(minorToInput(c.minor, code)).toBe(c.text);
    expect(formatMinor(c.minor, code, "latn").replace(/,/g, "")).toBe(c.text);
  });
  it.each(fx.rejectText)("rejects $text ($why) like the Backend", (c) => {
    expect(parseMinor(c.text, c.code as SocialCurrency)).toBeNull();
  });
  it("pins the divergences: leading zeros are accepted, amounts beyond 2^53 are refused (FINDINGS F3)", () => {
    for (const c of fx.clientLenient) expect(parseMinor(c.text, c.code as SocialCurrency)).toBe(c.clientMinor);
    expect(parseMinor(fx.beyondSafeInteger.text, fx.beyondSafeInteger.code as SocialCurrency)).toBeNull();
  });
  it("splits never round: shares always sum to the total", () => {
    for (const total of [1, 2, 5, 100, 101]) {
      const result = computeSplit(total, { method: "equal", participants: ["a", "b", "c"] }, "a");
      expect(result.shares.reduce((sum, s) => sum + s.amount, 0)).toBe(total);
    }
  });
});

describe("CSV formula guard", () => {
  const fx = loadFixture("csv-formula");
  it("pins that the Client export quotes cells but does not neutralise formulas (FINDINGS F5)", () => {
    for (const cell of fx.formula) expect(toCsv([[cell]])).toBe(cell);
    for (const cell of fx.plain) expect(toCsv([[cell]])).toBe(`"${cell.replace(/"/g, '""')}"`);
  });
});

describe("F4 gap/fold-aware wall time (src/local/rules/wall-time.ts)", () => {
  it.each(loadFixture("dst-resolution").resolve)("resolves $kind $local $zone like the Backend", (c) => {
    const ms = resolveWallTime(c.local, c.zone);
    expect(ms === null ? null : new Date(ms).toISOString()).toBe(c.utc);
  });
  it.each(loadFixture("dst-resolution").localDateAt)("local date of $instant in $zone is $date", (c) => {
    expect(localDateAt(Date.parse(c.instant), c.zone)).toBe(c.date);
  });
});

describe("F1 recurrence (src/local/rules/recurrence.ts)", () => {
  const fx = loadFixture("recurrence-match");
  const def = (patch: Partial<RecurrenceDefinition>) => ({ ...fx.defaults, ...patch }) as RecurrenceDefinition;
  it.each(fx.patterns.map((p) => [JSON.stringify(p.rule), p] as const))("matchesDate %s", (_name, p) => {
    const d = def({ rule: p.rule as RecurrenceDefinition["rule"] });
    for (const day of p.yes) expect(matchesDate(d, day), `yes ${day}`).toBe(true);
    for (const day of p.no) expect(matchesDate(d, day), `no ${day}`).toBe(false);
  });
  it.each(fx.anchors)("anchor $startDate -> $day", (c) => {
    expect(matchesDate(def({ rule: c.rule as RecurrenceDefinition["rule"], startDate: c.startDate }), c.day)).toBe(c.matches);
  });
  it("end date and exclusions stop a match", () => {
    const d = def({ rule: { kind: "DAILY", interval: 1 }, endDate: "2024-01-05", exclusionDates: ["2024-01-03"] });
    expect([matchesDate(d, "2024-01-02"), matchesDate(d, "2024-01-03"), matchesDate(d, "2024-01-06"), matchesDate(d, "2023-12-31")]).toEqual([true, false, false, false]);
  });
  it("recurrenceBatch skips excluded dates and reports the DST gap candidate with a null instant", () => {
    const batch = recurrenceBatch(fx.dstBatch.definition as RecurrenceDefinition & { version?: 1 }, "2024-03-08", "2024-03-11", 10);
    expect(batch.candidates.map((c) => c.localDate)).toEqual(fx.dstBatch.expectedLocalDates);
    const gap = batch.candidates.find((c) => c.localDate === fx.dstBatch.gapDate)!;
    expect(gap.instant).toBeNull();
    expect(batch.candidates.filter((c) => c.instant !== null)).toHaveLength(2);
  });
});

describe("F2 estimateAccuracy (src/local/rules/estimate-accuracy.ts)", () => {
  const samples = (rows: (readonly [string | null, number | null, number])[]) => rows.map(([category, estimatedMinutes, actualMinutes]) => ({ category, estimatedMinutes, actualMinutes }));
  it.each(loadFixture("estimate-accuracy").cases)("$name", (c) => {
    const result = estimateAccuracy(samples(c.samples as never));
    if ("expected" in c) expect(result).toEqual(c.expected);
    else expect(result.status === "ready" ? result.pattern.suggestion : "collecting").toBe(c.expectedSuggestion);
  });
  it("clamps the buffer to 5..100 and rounds to 5", () => {
    const run = (actual: number) => {
      const r = estimateAccuracy(samples(Array.from({ length: 5 }, () => ["admin", 60, actual] as const)));
      return r.status === "ready" ? r.pattern.suggestion?.bufferPercent : undefined;
    };
    expect(run(66)).toBe(10);
    expect(run(200)).toBe(100);
    expect(run(600)).toBe(100);
  });
});

describe("rules the Client does not have yet (see FINDINGS.md)", () => {
  it.todo("F3 HALF_UP FX conversion and ratioPercent (money-exact.json halfUp, ratioPercent)");
});
