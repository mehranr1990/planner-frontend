import { beforeEach, describe, expect, it } from "vitest";
import { setFocusScope } from "./focus-scope";
import { FOCUS_PENDING_KEY, focusStore, pendingStore, type PendingFocusEntry } from "./focus-store";

const entry = (opId: string): PendingFocusEntry => ({ opId, day: "2026-12-24", endAt: 1, ms: 1500000, timezone: "Asia/Tehran", cycle: 1, attempts: 0, durable: true });

describe("Focus storage is scoped per account (OD-19)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setFocusScope("");
    focusStore.reset();
  });

  it("account B never sees or flushes account A's unsent cycles, and A gets them back", () => {
    setFocusScope("user-a");
    pendingStore.add([entry("op-a")]);
    expect(pendingStore.get().map((e) => e.opId)).toEqual(["op-a"]);
    expect(window.localStorage.getItem(`${FOCUS_PENDING_KEY}:user-a`)).not.toBeNull();

    setFocusScope("user-b");
    expect(pendingStore.get()).toEqual([]);
    pendingStore.add([entry("op-b")]);

    setFocusScope("user-a");
    expect(pendingStore.get().map((e) => e.opId)).toEqual(["op-a"]);
    setFocusScope("user-b");
    expect(pendingStore.get().map((e) => e.opId)).toEqual(["op-b"]);
  });

  it("entries under the legacy bare key are held, not read for an account and not deleted", () => {
    window.localStorage.setItem(FOCUS_PENDING_KEY, JSON.stringify([entry("legacy")]));
    focusStore.reset();
    setFocusScope("user-a");
    expect(pendingStore.get()).toEqual([]);
    expect(JSON.parse(window.localStorage.getItem(FOCUS_PENDING_KEY)!)).toHaveLength(1);
  });
});
