import { describe, expect, it } from "vitest";
import { sliceSpan } from "./zoned";

const sum = (slices: { minutes: number }[]) => slices.reduce((total, slice) => total + slice.minutes, 0);

describe("sliceSpan (local-hour slices)", () => {
  it("splits at local hour boundaries, including half-hour zones (Tehran +03:30)", () => {
    // 06:45Z = 10:15 Tehran
    const slices = sliceSpan(Date.UTC(2026, 9, 13, 6, 45), Date.UTC(2026, 9, 13, 7, 45), "Asia/Tehran");
    expect(slices.map((s) => [s.hour, s.minutes])).toEqual([[10, 45], [11, 15]]);
    expect(slices[0]).toMatchObject({ day: "2026-10-13", weekday: 2 });
  });

  it("splits across local midnight into two days and two weekdays", () => {
    // Friday 23:30 Tehran -> Saturday 00:30 Tehran
    const slices = sliceSpan(Date.UTC(2026, 9, 16, 20, 0), Date.UTC(2026, 9, 16, 21, 0), "Asia/Tehran");
    expect(slices.map((s) => [s.day, s.weekday, s.hour, s.minutes])).toEqual([["2026-10-16", 5, 23, 30], ["2026-10-17", 6, 0, 30]]);
  });

  it("a fall-back day (London 2026-10-25) is 25 hours: nothing lost, the repeated hour counts twice", () => {
    const day = sliceSpan(Date.UTC(2026, 9, 24, 23, 0), Date.UTC(2026, 9, 26, 0, 0), "Europe/London").filter((s) => s.day === "2026-10-25");
    expect(sum(day)).toBe(25 * 60);
    expect(day.filter((s) => s.hour === 1).reduce((t, s) => t + s.minutes, 0)).toBe(120);
  });

  it("a spring-forward day (London 2026-03-29) is 23 hours and has no 01:00 hour", () => {
    const day = sliceSpan(Date.UTC(2026, 2, 29, 0, 0), Date.UTC(2026, 2, 29, 23, 0), "Europe/London").filter((s) => s.day === "2026-03-29");
    expect(sum(day)).toBe(23 * 60);
    expect(day.some((s) => s.hour === 1)).toBe(false);
  });

  it("an empty or inverted span has no slices", () => {
    expect(sliceSpan(1000, 1000, "Asia/Tehran")).toEqual([]);
    expect(sliceSpan(2000, 1000, "Asia/Tehran")).toEqual([]);
  });
});
