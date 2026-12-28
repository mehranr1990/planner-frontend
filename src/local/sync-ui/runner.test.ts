import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CycleReport } from "../sync/engine";
import { createSyncRunner, DEBOUNCE_MS, INTERVAL_MS } from "./runner";

const report = (state: CycleReport["state"], extra: Partial<CycleReport> = {}): CycleReport => ({ state, applied: 0, pushed: 0, ...extra });

function setup() {
  let setting: () => void = () => undefined;
  const world = { on: true, seq: 0, next: () => report("synced") as CycleReport | Promise<CycleReport> };
  const events = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  let change: (tables: string[]) => void = () => undefined;
  const cycle = vi.fn(async () => world.next());
  const runner = createSyncRunner({
    isOn: async () => world.on,
    cycle,
    lastSeq: async () => world.seq,
    subscribeChanges: (listener) => {
      change = listener;
      return () => (change = () => undefined);
    },
    subscribeSettings: (listener) => {
      setting = listener;
      return () => (setting = () => undefined);
    },
    random: () => 1,
    window: events as unknown as Window,
    document: doc as unknown as Document,
  });
  const edit = async (tables = ["tasks", "outbox"]) => {
    world.seq += 1;
    change(tables);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { world, cycle, runner, settingChanged: async () => { setting(); await vi.advanceTimersByTimeAsync(0); }, events, doc, edit, engineWrite: () => change(["syncState", "outbox", "tasks"]), pass: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}

describe("sync runner", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("a settings edit, which writes no outbox row, is a change until the next cycle has run", async () => {
    const s = setup();
    s.runner.start();
    await s.pass(0);
    await s.settingChanged();
    expect(s.runner.getState().changed).toBe(true);
    await s.pass(DEBOUNCE_MS);
    expect(s.cycle).toHaveBeenCalledTimes(2);
    expect(s.runner.getState().changed).toBe(false);
    s.runner.stop();
  });

  it("asks nothing of the engine while Sync is off, whatever happens", async () => {
    const s = setup();
    s.world.on = false;
    s.runner.start();
    await s.edit();
    s.events.dispatchEvent(new Event("online"));
    s.doc.dispatchEvent(new Event("visibilitychange"));
    await s.runner.syncNow();
    await s.pass(INTERVAL_MS * 3);
    expect(s.cycle).not.toHaveBeenCalled();
    expect(s.runner.getState()).toMatchObject({ on: false, report: null });
    s.runner.stop();
  });

  it("runs on start, on the interval, on online and on return to a visible tab; a hidden tab waits", async () => {
    const s = setup();
    s.runner.start();
    await s.pass(0);
    expect(s.cycle).toHaveBeenCalledTimes(1);
    await s.pass(INTERVAL_MS);
    expect(s.cycle).toHaveBeenCalledTimes(2);
    s.doc.visibilityState = "hidden";
    await s.pass(INTERVAL_MS * 3);
    expect(s.cycle).toHaveBeenCalledTimes(2);
    s.doc.visibilityState = "visible";
    s.doc.dispatchEvent(new Event("visibilitychange"));
    await s.pass(0);
    expect(s.cycle).toHaveBeenCalledTimes(3);
    s.events.dispatchEvent(new Event("online"));
    await s.pass(0);
    expect(s.cycle).toHaveBeenCalledTimes(4);
    s.runner.stop();
    await s.pass(INTERVAL_MS * 3);
    expect(s.cycle).toHaveBeenCalledTimes(4);
  });

  it("debounces edits into one cycle and ignores the engine's own writes", async () => {
    const s = setup();
    s.runner.start();
    await s.pass(0);
    await s.edit();
    expect(s.runner.getState().changed).toBe(true);
    await s.pass(DEBOUNCE_MS - 1);
    await s.edit();
    await s.pass(DEBOUNCE_MS - 1);
    expect(s.cycle).toHaveBeenCalledTimes(1);
    await s.pass(1);
    expect(s.cycle).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 5; i++) s.engineWrite();
    // A write without a new outbox row (a device setting) is not a change either.
    await s.pass(DEBOUNCE_MS * 3);
    expect(s.cycle).toHaveBeenCalledTimes(2);
    s.runner.stop();
  });

  it("runs once more for an edit made during a cycle, never two at a time", async () => {
    const s = setup();
    let finish!: (value: CycleReport) => void;
    s.world.next = () => new Promise<CycleReport>((resolve) => (finish = resolve));
    s.runner.start();
    await s.pass(0);
    await s.edit();
    void s.runner.syncNow();
    await s.pass(DEBOUNCE_MS * 2);
    expect(s.cycle).toHaveBeenCalledTimes(1);
    s.world.next = () => report("synced");
    finish(report("synced"));
    await s.pass(DEBOUNCE_MS);
    // One for "Sync now" after the running one; the edit is covered by it.
    expect(s.cycle).toHaveBeenCalledTimes(2);
    s.runner.stop();
  });

  it("obeys retryAfterSeconds, also for Sync now and online", async () => {
    const s = setup();
    s.world.next = () => report("backoff", { reason: "rate-limited", retryAfterSeconds: 120 });
    s.runner.start();
    await s.pass(0);
    s.world.next = () => report("synced");
    await s.runner.syncNow();
    s.events.dispatchEvent(new Event("online"));
    await s.edit();
    expect(s.runner.getState().serverUntil).not.toBeNull();
    await s.pass(119_000);
    expect(s.cycle).toHaveBeenCalledTimes(1);
    await s.pass(1_000);
    expect(s.cycle).toHaveBeenCalledTimes(2);
    expect(s.runner.getState()).toMatchObject({ retryAt: null, serverUntil: null, report: { state: "synced" } });
    s.runner.stop();
  });

  it("backs off exponentially while offline or throwing, and starts over when back online", async () => {
    const s = setup();
    s.world.next = () => report("offline");
    s.runner.start();
    await s.pass(0);
    await s.pass(2_000);
    await s.pass(4_000);
    await s.pass(8_000);
    expect(s.cycle).toHaveBeenCalledTimes(4);
    await s.pass(15_999);
    expect(s.cycle).toHaveBeenCalledTimes(4);
    s.events.dispatchEvent(new Event("online"));
    await s.pass(0);
    expect(s.cycle).toHaveBeenCalledTimes(5);
    await s.pass(2_000);
    expect(s.cycle).toHaveBeenCalledTimes(6);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    s.world.next = () => Promise.reject(new Error("boom"));
    await s.runner.syncNow();
    expect(s.runner.getState()).toMatchObject({ failed: true, report: null });
    error.mockRestore();
    s.runner.stop();
  });

  it("stops asking after 'update the app', retries a busy tab, and lets turning off win", async () => {
    const s = setup();
    s.world.next = () => report("busy");
    s.runner.start();
    await s.pass(0);
    s.world.next = () => report("paused", { reason: "upgrade" });
    await s.pass(5_000);
    expect(s.cycle).toHaveBeenCalledTimes(2);
    await s.pass(INTERVAL_MS * 3);
    expect(s.cycle).toHaveBeenCalledTimes(2);
    s.world.next = () => {
      s.world.on = false;
      return report("paused", { reason: "account" });
    };
    await s.runner.syncNow();
    expect(s.runner.getState()).toMatchObject({ on: false, report: null });
    s.runner.stop();
  });
});
