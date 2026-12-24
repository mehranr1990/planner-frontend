import { describe, expect, it } from "vitest";
import { pickOrphan, STALE_MS } from "./tab-drafts";

const BASE = "route:task-create";
const row = (tab: string | null, updatedAt: number) => ({ key: tab === null ? BASE : `${BASE}:${tab}`, updatedAt });

describe("pickOrphan", () => {
  const own = `${BASE}:me`;
  it("never adopts its own draft or one owned by a live tab; newest orphan first", () => {
    const rows = [row("me", 5), row("live", 9), row("gone-old", 1), row("gone-new", 7)];
    expect(pickOrphan(rows, BASE, own, new Set(["me", "live"]), 100)?.key).toBe(`${BASE}:gone-new`);
  });
  it("returns nothing when every other draft belongs to a live tab (two tabs stay independent)", () => {
    expect(pickOrphan([row("me", 5), row("other", 6)], BASE, own, new Set(["me", "other"]), 100)).toBeUndefined();
  });
  it("treats the legacy un-suffixed key as an orphan", () => {
    expect(pickOrphan([row(null, 3)], BASE, own, new Set(["me"]), 100)?.key).toBe(BASE);
  });
  it("ignores unrelated keys", () => {
    expect(pickOrphan([{ key: "route:other:x", updatedAt: 9 }], BASE, own, new Set(), 100)).toBeUndefined();
  });
  it("without Web Locks only drafts idle for a while are orphans", () => {
    const now = 10 * STALE_MS;
    expect(pickOrphan([row("recent", now - 1000)], BASE, own, null, now)).toBeUndefined();
    expect(pickOrphan([row("idle", now - STALE_MS - 1)], BASE, own, null, now)?.key).toBe(`${BASE}:idle`);
  });
});
