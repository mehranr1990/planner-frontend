import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePlannerNow } from "@/features/my-day/my-day-context";
import { APP_TIME_ZONE, setPlannerTimeZone } from "@/lib/dates/zone";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  setPlannerTimeZone(APP_TIME_ZONE);
});

describe("live planner clock", () => {
  it("advances mounted now/day values across midnight in the account timezone", () => {
    vi.useFakeTimers();
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
    vi.setSystemTime(new Date("2026-12-01T20:29:55.000Z"));
    setPlannerTimeZone("Asia/Tehran");
    const { result, unmount } = renderHook(() => usePlannerNow());
    expect(result.current).toMatchObject({ day: "2026-12-01", minutes: 1439 });
    act(() => vi.advanceTimersByTime(6000));
    expect(result.current).toMatchObject({ day: "2026-12-02", minutes: 0 });
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("recalculates the account timezone without retaining the previous memoized wall clock", () => {
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T20:29:55.000Z"));
    const { result, rerender, unmount } = renderHook(() => usePlannerNow());
    setPlannerTimeZone("America/New_York");
    rerender();
    expect(result.current).toMatchObject({ day: "2026-12-01", minutes: 15 * 60 + 29 });
    unmount();
  });

  it("keeps the explicit mock clock stable and schedules no live timer", () => {
    vi.useFakeTimers();
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "mock");
    const { result, unmount } = renderHook(() => usePlannerNow());
    const before = result.current;
    act(() => vi.advanceTimersByTime(120_000));
    expect(result.current).toEqual(before);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });
});
