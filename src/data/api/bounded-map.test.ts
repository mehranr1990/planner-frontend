import { describe, expect, it } from "vitest";
import { boundedMap } from "./bounded-map";

describe("boundedMap", () => {
  it("never has more than `limit` calls in flight and keeps the input order", async () => {
    let inflight = 0;
    let peak = 0;
    const out = await boundedMap([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3, async (n) => {
      inflight += 1;
      peak = Math.max(peak, inflight);
      await new Promise((resolve) => setTimeout(resolve, 5 + (n % 3)));
      inflight -= 1;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
    expect(peak).toBeLessThanOrEqual(3);
  });
  it("handles empty input and a limit above the item count", async () => {
    expect(await boundedMap([], 4, async () => 1)).toEqual([]);
    expect(await boundedMap([1, 2], 10, async (n) => n + 1)).toEqual([2, 3]);
  });
  it("propagates the first rejection", async () => {
    await expect(boundedMap([1, 2, 3], 2, async (n) => (n === 2 ? Promise.reject(new Error("boom")) : n))).rejects.toThrow("boom");
  });
});
