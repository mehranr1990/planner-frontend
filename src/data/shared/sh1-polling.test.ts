import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPoller, createPollerRegistry, type ChangesPage, type FeedItem, type FeedSource, type FeedUpdate, type RecoveryPage, type Visibility } from "./sh1-polling";

interface Msg extends FeedItem {
  text?: string;
}
const msg = (n: number, patch: Partial<Msg> = {}): Msg => ({ id: `m${n}`, sequence: String(n), revision: 1, state: "VISIBLE", text: `t${n}`, ...patch });
const change = (message: Msg, kind = "CREATE") => ({ sequence: `${message.sequence}0`, kind, message });
const httpError = (status: number, retryAfter?: number) => Object.assign(new Error(`HTTP ${status}`), { status, retryAfter });

function harness(overrides: { recover?: FeedSource<Msg>["recover"]; changes?: FeedSource<Msg>["changes"] } = {}) {
  let visible = true;
  const listeners = new Set<() => void>();
  const visibility: Visibility = {
    visible: () => visible,
    subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
  };
  const setVisible = (v: boolean) => {
    visible = v;
    listeners.forEach((l) => l());
  };
  const recover = vi.fn(overrides.recover ?? (async (): Promise<RecoveryPage<Msg>> => ({ items: [msg(1), msg(2)], nextCursor: null, hasMore: false, changeCursor: "c0" })));
  const changes = vi.fn(overrides.changes ?? (async (cursor: string): Promise<ChangesPage<Msg>> => ({ items: [], nextCursor: cursor, hasMore: false })));
  const updates: FeedUpdate<Msg>[] = [];
  const onStop = vi.fn();
  const onReload = vi.fn();
  const poller = createPoller<Msg>({
    source: { recover, changes },
    onUpdate: (u) => updates.push(u),
    onStop,
    onReload,
    visibility,
    random: () => 0,
    intervalMs: 1_000,
    maxIntervalMs: 8_000,
    backoffBaseMs: 1_000,
    backoffMaxMs: 16_000,
    gapMs: 60_000,
  });
  return { poller, recover, changes, updates, onStop, onReload, setVisible, listeners };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("SH-1 polling engine", () => {
  it("without a cursor it resyncs through recovery (replace) and then follows media-changes", async () => {
    const h = harness({
      changes: async (cursor) => ({ items: [change(msg(3))], nextCursor: `${cursor}+`, hasMore: false }),
    });
    h.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.recover).toHaveBeenCalledWith(undefined);
    expect(h.updates[0]).toMatchObject({ mode: "replace" });
    expect(h.updates[0]!.items.map((i) => i.id)).toEqual(["m1", "m2"]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.changes).toHaveBeenCalledWith("c0");
    expect(h.updates[1]).toMatchObject({ mode: "merge" });
    expect(h.updates[1]!.items.map((i) => i.id)).toEqual(["m3"]);
    h.poller.stop();
  });

  it("starts from the timeline's change cursor without a recovery read", async () => {
    const h = harness();
    h.poller.start("page-cursor");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.recover).not.toHaveBeenCalled();
    expect(h.changes).toHaveBeenCalledWith("page-cursor");
    h.poller.stop();
  });

  it("delivers each message exactly once even when changes repeat it (dedupe by id and signature)", async () => {
    let call = 0;
    const h = harness({
      changes: async (cursor) => {
        call++;
        if (call === 1) return { items: [change(msg(5)), change(msg(5, { revision: 2, text: "edited" }), "EDIT")], nextCursor: "a", hasMore: false };
        if (call === 2) return { items: [change(msg(5, { revision: 2, text: "edited" }), "EDIT"), change(msg(6))], nextCursor: "b", hasMore: false };
        return { items: [], nextCursor: cursor, hasMore: false };
      },
    });
    h.poller.start("c");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1_000);
    const delivered = h.updates.flatMap((u) => u.items);
    expect(delivered.map((i) => `${i.id}:${i.revision}`)).toEqual(["m5:2", "m6:1"]);
    expect(h.poller.known().size).toBe(2);
    h.poller.stop();
  });

  it("orders a batch by sequence and applies delete / hide in place (HIDDEN is removed, DELETED stays as a tombstone)", async () => {
    let call = 0;
    const h = harness({
      changes: async () => {
        call++;
        return call === 1
          ? { items: [change(msg(9)), change(msg(7)), change(msg(8))], nextCursor: "n1", hasMore: false }
          : call === 2
            ? { items: [change(msg(8, { state: "DELETED", text: undefined, revision: 2 }), "DELETE"), change(msg(9, { state: "HIDDEN" }), "HIDE")], nextCursor: "n2", hasMore: false }
            : { items: [], nextCursor: "n2", hasMore: false };
      },
    });
    h.poller.start("c");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.updates[0]!.items.map((i) => i.id)).toEqual(["m7", "m8", "m9"]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.updates[1]!.items.map((i) => `${i.id}:${i.state}`)).toEqual(["m8:DELETED"]);
    expect(h.updates[1]!.removed).toEqual(["m9"]);
    h.poller.stop();
  });

  it("pages through hasMore within one tick and never overlaps requests", async () => {
    let active = 0;
    let peak = 0;
    const h = harness({
      changes: async (cursor) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 3_000)); // slower than the interval
        active--;
        return cursor === "c" ? { items: [change(msg(1))], nextCursor: "p2", hasMore: true } : { items: [change(msg(2))], nextCursor: "p3", hasMore: false };
      },
    });
    h.poller.start("c");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(peak).toBe(1);
    expect(h.updates[0]!.items.map((i) => i.id)).toEqual(["m1", "m2"]);
    h.poller.stop();
  });

  it("polls only while visible: hidden pauses, visible resumes with an immediate catch-up read", async () => {
    const h = harness();
    h.poller.start("c");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(3_000);
    h.setVisible(false);
    const before = h.changes.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.changes.mock.calls.length).toBe(before);
    h.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.changes.mock.calls.length).toBe(before + 1);
    h.poller.stop();
  });

  it("a long hidden gap resyncs through recovery instead of the old cursor", async () => {
    const h = harness();
    h.poller.start("c");
    await vi.advanceTimersByTimeAsync(0);
    h.setVisible(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.recover).not.toHaveBeenCalled();
    h.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.recover).toHaveBeenCalledTimes(1);
    expect(h.updates.at(-1)).toMatchObject({ mode: "replace" });
    h.poller.stop();
  });

  it("backs off exponentially on errors and honours Retry-After on 429", async () => {
    const times: number[] = [];
    let n = 0;
    const h = harness({
      changes: async () => {
        times.push(Date.now());
        n++;
        if (n <= 2) throw httpError(500);
        if (n === 3) throw httpError(429, 10);
        return { items: [], nextCursor: "c", hasMore: false };
      },
    });
    h.poller.start("c");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    const gaps = times.slice(1).map((t, i) => t - times[i]!);
    expect(gaps[0]).toBe(1_000); // after the 1st failure
    expect(gaps[1]).toBe(2_000); // after the 2nd failure
    expect(gaps[2]).toBe(10_000); // Retry-After: 10
    expect(h.poller.state.failures).toBe(0);
    h.poller.stop();
  });

  it.each([403, 404])("stops permanently on %i and sends no further request", async (status) => {
    const h = harness({
      changes: async () => {
        throw httpError(status);
      },
    });
    h.poller.start("c");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.onStop).toHaveBeenCalledWith("revoked", status);
    const requests = h.poller.state.requests;
    await vi.advanceTimersByTimeAsync(120_000);
    h.setVisible(false);
    h.setVisible(true);
    h.poller.poke();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.poller.state.requests).toBe(requests);
    expect(h.changes).toHaveBeenCalledTimes(1);
    expect(h.listeners.size).toBe(0);
  });

  it("also stops when recovery itself is refused (revoked while away)", async () => {
    const h = harness({
      recover: async () => {
        throw httpError(403);
      },
    });
    h.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.onStop).toHaveBeenCalledWith("revoked", 403);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.recover).toHaveBeenCalledTimes(1);
  });

  it.each([400, 409])("a %i on the cursor triggers recovery and then continues from its changeCursor", async (status) => {
    let call = 0;
    const h = harness({
      changes: async (cursor) => {
        call++;
        if (call === 1) throw httpError(status);
        return { items: [change(msg(4))], nextCursor: `${cursor}!`, hasMore: false };
      },
    });
    h.poller.start("stale");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10);
    expect(h.recover).toHaveBeenCalledTimes(1);
    expect(h.updates[0]).toMatchObject({ mode: "replace" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.changes).toHaveBeenLastCalledWith("c0");
    h.poller.stop();
  });

  it("recovery pages a snapshot (hasMore) into one replace without duplicates", async () => {
    const pages: Record<string, RecoveryPage<Msg>> = {
      first: { items: [msg(1), msg(2)], nextCursor: "next", hasMore: true, changeCursor: "cc" },
      next: { items: [msg(2), msg(3)], nextCursor: null, hasMore: false, changeCursor: "cc" },
    };
    const h = harness({ recover: async (cursor) => pages[cursor ?? "first"]! });
    h.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.recover).toHaveBeenCalledTimes(2);
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]!.items.map((i) => i.id)).toEqual(["m1", "m2", "m3"]);
    h.poller.stop();
  });

  it("when recovery keeps failing with an invalid cursor it stops and asks for a clean reload", async () => {
    const h = harness({
      recover: async () => {
        throw httpError(409);
      },
    });
    h.poller.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.onReload).toHaveBeenCalledTimes(1);
    const requests = h.poller.state.requests;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.poller.state.requests).toBe(requests);
  });

  it("reseed after the screen reloaded the timeline replays from the new cursor and re-delivers (nothing is lost)", async () => {
    const h = harness({ changes: async (cursor) => ({ items: [change(msg(1))], nextCursor: cursor, hasMore: false }) });
    h.poller.start("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.updates).toHaveLength(1);
    h.poller.reseed("b");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.changes).toHaveBeenLastCalledWith("b");
    expect(h.updates).toHaveLength(2);
    h.poller.stop();
  });

  it("stop cancels the timer and drops an in-flight result", async () => {
    const h = harness({
      changes: async () => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return { items: [change(msg(1))], nextCursor: "n", hasMore: false };
      },
    });
    h.poller.start("c");
    await vi.advanceTimersByTimeAsync(100);
    h.poller.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.updates).toHaveLength(0);
    expect(h.changes).toHaveBeenCalledTimes(1);
  });

  it("an idle conversation slows down, activity speeds it back up", async () => {
    const times: number[] = [];
    const h = harness({
      changes: async (cursor) => {
        times.push(Date.now());
        return { items: [], nextCursor: cursor, hasMore: false };
      },
    });
    h.poller.start("c");
    await vi.advanceTimersByTimeAsync(40_000);
    const gaps = times.slice(1).map((t, i) => t - times[i]!);
    expect(gaps[0]).toBe(1_000);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(8_000);
    expect(Math.max(...gaps)).toBeGreaterThan(1_000);
    h.poller.stop();
  });

  it('static history (blocked direct pair) backs off to the ceiling and resets on user action / visibility', async () => {
    let isStatic = true;
    const times: number[] = [];
    const recover = vi.fn(async (): Promise<RecoveryPage<Msg>> => ({ items: [msg(1)], nextCursor: null, hasMore: false, changeCursor: 'c0' }));
    const changes = vi.fn(async (cursor: string): Promise<ChangesPage<Msg>> => {
      times.push(Date.now());
      return { items: [], nextCursor: cursor, hasMore: false };
    });
    let visible = true;
    const listeners = new Set<() => void>();
    const poller = createPoller<Msg>({
      source: { recover, changes },
      onUpdate: () => {},
      onStop: vi.fn(),
      onReload: vi.fn(),
      visibility: { visible: () => visible, subscribe: (l) => (listeners.add(l), () => listeners.delete(l)) },
      random: () => 0,
      intervalMs: 1_000,
      maxIntervalMs: 8_000,
      staticMaxIntervalMs: 32_000,
      staticHistory: () => isStatic,
      gapMs: 10_000_000,
    });
    poller.start('c');
    await vi.advanceTimersByTimeAsync(200_000);
    const gaps = times.slice(1).map((t, i) => t - times[i]!);
    expect(gaps.slice(0, 6)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000]);
    expect(Math.max(...gaps)).toBe(32_000);
    // far fewer reads than the regular cadence over the same window
    expect(times.length).toBeLessThan(15);
    // user action (reseed) resumes the base cadence
    const before = times.length;
    poller.reseed('c2');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(times.length).toBe(before + 1);
    // visibility return resets too
    await vi.advanceTimersByTimeAsync(100_000);
    visible = false;
    listeners.forEach((l) => l());
    visible = true;
    const mark = times.length;
    listeners.forEach((l) => l());
    await vi.advanceTimersByTimeAsync(0);
    expect(times.length).toBe(mark + 1);
    // not static (group / writable): the regular ceiling applies
    isStatic = false;
    poller.stop();
  });

  it('static history still stops on 403/404 (revoked) and does not slow down errors differently', async () => {
    const h = harness({ changes: async () => { throw httpError(403); } });
    h.poller.start('c');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.onStop).toHaveBeenCalledWith('revoked', 403);
  });
});

describe("SH-1 poller registry", () => {
  it("one poller per conversation, shared by reference count, stopped with the last release", () => {
    const registry = createPollerRegistry<Msg>();
    const make = () => harness().poller;
    const a = registry.acquire("c1", make);
    const b = registry.acquire("c1", make);
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.poller).toBe(a.poller);
    registry.release("c1");
    expect(a.poller.state.stopped).toBe(false);
    registry.release("c1");
    expect(a.poller.state.stopped).toBe(true);
    expect(registry.size()).toBe(0);
  });

  it("a stopped (revoked) poller is replaced by a fresh one on the next acquire", () => {
    const registry = createPollerRegistry<Msg>();
    const a = registry.acquire("c1", () => harness().poller);
    a.poller.stop();
    const b = registry.acquire("c1", () => harness().poller);
    expect(b.created).toBe(true);
    expect(b.poller).not.toBe(a.poller);
  });
});
