import { afterEach, describe, expect, it, vi } from "vitest";

/* FND-8 / GD-21: photo albums are deferred — no Album entry point in a live Social group (Mock Mode keeps the fixture board). */

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("FND-8 · Social group navigation", () => {
  it("live: the group rail and More menu have no Album item", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
    vi.resetModules();
    const { getSocialGroupContext } = await import("./contexts");
    const ids = getSocialGroupContext("g1").nav.map((item) => item.id);
    expect(ids).not.toContain("album");
    expect(ids).toEqual(expect.arrayContaining(["overview", "activities", "chat", "expenses", "lending", "members", "settings"]));
  });

  it("mock mode keeps the Album board", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "mock");
    vi.resetModules();
    const { getSocialGroupContext } = await import("./contexts");
    expect(getSocialGroupContext("g1").nav.map((item) => item.id)).toContain("album");
  });
});
