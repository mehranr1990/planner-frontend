import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Providers } from "@/app/(online)/providers";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import { DEFAULT_PLANNER_SETTINGS } from "@/features/planner-settings/planner-settings";
import { testPreferences } from "@/test/render";
import { advance, startSession, type FocusConfig, type FocusSession } from "./domain/timer";
import { FocusPendingBanner } from "./focus-pending-banner";
import { flushPending, useFocusPending } from "./focus-pending";
import { FOCUS_PENDING_KEY, focusStore, pendingStore } from "./focus-store";
import { useFocusSync } from "./use-focus-sync";

/* P09: a failed POST /time-entries keeps the finished cycle, offers an explicit Retry, and never duplicates. */

const config: FocusConfig = { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, cyclesBeforeLongBreak: 4, autoStartNext: false };
const T0 = Date.parse("2026-11-17T08:00:00.000Z");

beforeEach(() => {
  window.localStorage.clear();
  focusStore.reset();
});
afterEach(() => {
  focusStore.clear();
  pendingStore.reset();
});

function setup(record: ReturnType<typeof vi.fn>, locale?: string) {
  const repositories = createMockRepositories();
  repositories.plan = { ...repositories.plan, recordFocusSessions: record as never };
  const preferences = locale ? { ...testPreferences, locale: locale as never } : testPreferences;
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <Providers preferences={preferences} plannerSettings={DEFAULT_PLANNER_SETTINGS}>
        <DataProvider repositories={repositories}>{children}</DataProvider>
      </Providers>
    );
  }
  return Wrapper;
}

const finishedSession = (): FocusSession => {
  const finished = advance(startSession(config, null, T0), T0 + 25 * 60_000);
  expect(finished.unrecorded).toBe(1);
  return finished;
};

const queued = () => pendingStore.get();
const opIdOf = (call: unknown[]) => (call[1] as { spans: { opId: string }[] }).spans[0].opId;
const entry = (opId: string, attempts: number, endAt = T0) => ({ opId, day: "2026-11-17", endAt, ms: 60_000, timezone: "UTC", cycle: 1, attempts });

describe("duplicate protection beyond the 24 h key window", () => {
  const HOUR = 3_600_000;
  const reconcileOf = (call: unknown[]) => (call[1] as { spans: { reconcile?: boolean }[] }).spans[0].reconcile;

  it("legacy persisted entries (no firstAttemptAt) still load", () => {
    window.localStorage.setItem(FOCUS_PENDING_KEY, JSON.stringify([entry("legacy-op", 1)]));
    pendingStore.reset();
    expect(queued()).toHaveLength(1);
    expect(queued()[0]).toMatchObject({ opId: "legacy-op", attempts: 1 });
    expect(queued()[0].firstAttemptAt).toBeUndefined();
  });

  it("records the first attempt time once, before the request, and keeps it across failures", async () => {
    const record = vi.fn().mockRejectedValue(new Error("down"));
    const now = Date.now();
    pendingStore.add([entry("op-a", 0, now - 60_000)]);
    const view = renderHook(() => useFocusSync(null), { wrapper: setup(record) });
    await waitFor(() => expect(queued()[0]?.attempts).toBe(1));
    const first = queued()[0].firstAttemptAt!;
    expect(first).toBeGreaterThanOrEqual(now);
    view.unmount();
    await act(async () => {
      await flushPending(async () => Promise.reject(new Error("still down")), { force: true });
    });
    expect(queued()[0]).toMatchObject({ attempts: 2, firstAttemptAt: first });
    expect(JSON.parse(window.localStorage.getItem(FOCUS_PENDING_KEY)!)[0].firstAttemptAt).toBe(first);
  });

  it("asks the server first for an attempted or old entry, and never for a fresh one", async () => {
    const seen: Record<string, boolean | undefined> = {};
    const send = vi.fn(async (e: { opId: string }, options?: { reconcile: boolean }) => void (seen[e.opId] = options?.reconcile));
    const now = Date.now();
    pendingStore.add([
      entry("fresh", 0, now - HOUR),
      { ...entry("old-cycle-legacy", 0, now - 30 * HOUR) },
      { ...entry("old-first-attempt", 0, now - HOUR), firstAttemptAt: now - 21 * HOUR },
      { ...entry("young-first-attempt", 0, now - HOUR), firstAttemptAt: now - 5 * HOUR },
      entry("failed", 1, now - HOUR),
    ]);
    await flushPending(send, { force: true });
    expect(seen).toEqual({ fresh: false, "old-cycle-legacy": true, "old-first-attempt": true, "young-first-attempt": false, failed: true });
    expect(queued()).toHaveLength(0);
  });

  it("a retry more than 24 h later carries reconcile through the hook to the repository", async () => {
    const record = vi.fn().mockResolvedValue({ sessionsCompleted: 1, cycle: 2 });
    const now = Date.now();
    pendingStore.add([{ ...entry("op-late", 1, now - 30 * HOUR), firstAttemptAt: now - 26 * HOUR }]);
    const { result } = renderHook(() => useFocusPending(), { wrapper: setup(record) });
    await act(async () => {
      await result.current.retry();
    });
    expect(record).toHaveBeenCalledTimes(1);
    expect(reconcileOf(record.mock.calls[0])).toBe(true);
    expect(queued()).toHaveLength(0);
  });
});

describe("durable client operation identity in the queue", () => {
  const durableOf = (call: unknown[]) => (call[1] as { spans: { durable?: boolean }[] }).spans[0].durable;

  it("a new finished cycle is queued as durable, persisted, and survives a reload", async () => {
    const record = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const finished = finishedSession();
    focusStore.update(() => finished);
    renderHook(() => useFocusSync(finished), { wrapper: setup(record) });
    await waitFor(() => expect(record).toHaveBeenCalledTimes(1));
    expect(durableOf(record.mock.calls[0])).toBe(true);
    const opId = queued()[0].opId;
    // App reload: the in-memory cache is gone, the persisted queue keeps the same identity and marker.
    pendingStore.reset();
    expect(queued()[0]).toMatchObject({ opId, durable: true });
  });

  it("legacy persisted entries (no durable marker) stay legacy through the queue", async () => {
    const record = vi.fn().mockResolvedValue({ sessionsCompleted: 1, cycle: 2 });
    window.localStorage.setItem(FOCUS_PENDING_KEY, JSON.stringify([entry("legacy-op-1", 1)]));
    pendingStore.reset();
    const { result } = renderHook(() => useFocusPending(), { wrapper: setup(record) });
    await act(async () => {
      await result.current.retry();
    });
    expect(durableOf(record.mock.calls[0])).toBeUndefined();
    expect(queued()).toHaveLength(0);
  });
});

describe("useFocusSync failure handling", () => {
  it("keeps the entry (persisted) when the write fails and says so", async () => {
    const record = vi.fn().mockRejectedValue(new Error("rejected by the API"));
    const finished = finishedSession();
    focusStore.update(() => finished);
    renderHook(() => useFocusSync(finished), { wrapper: setup(record) });
    await waitFor(() => expect(record).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Couldn’t save your focus time")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    // Drained from the session, but not lost: queued with its operation id and persisted.
    expect(focusStore.get()?.unrecorded).toBe(0);
    expect(queued()).toHaveLength(1);
    expect(queued()[0]).toMatchObject({ attempts: 1, ms: 25 * 60_000 });
    expect(JSON.parse(window.localStorage.getItem(FOCUS_PENDING_KEY)!)).toHaveLength(1);
    expect(opIdOf(record.mock.calls[0])).toBe(queued()[0].opId);
  });

  it("explicit Retry succeeds, clears the entry once, and reuses the same operation id after an uncertain result", async () => {
    const record = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch")) // response lost: the server may have written it
      .mockResolvedValue({ sessionsCompleted: 1, cycle: 2 });
    const finished = finishedSession();
    focusStore.update(() => finished);
    const wrapper = setup(record);
    renderHook(() => useFocusSync(finished), { wrapper });
    await waitFor(() => expect(queued()[0]?.attempts).toBe(1));
    render(<FocusPendingBanner />, { wrapper });
    const banner = screen.getByText("Focus time not saved yet").closest("[role=alert]") as HTMLElement;
    expect(banner).toHaveTextContent("1 finished focus session couldn’t be saved.");
    await userEvent.click(within(banner).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(queued()).toHaveLength(0));
    expect(record).toHaveBeenCalledTimes(2);
    expect(opIdOf(record.mock.calls[1])).toBe(opIdOf(record.mock.calls[0]));
    // Same cycle and key; the retry also asks the server first (reconcile), because the first attempt may have succeeded.
    const spanOf = (call: unknown[]) => (call[1] as { spans: object[] }).spans[0];
    expect(spanOf(record.mock.calls[1])).toMatchObject({ ...spanOf(record.mock.calls[0]), reconcile: true });
    expect(window.localStorage.getItem(FOCUS_PENDING_KEY)).toBeNull();
    await waitFor(() => expect(screen.queryByText("Focus time not saved yet")).not.toBeInTheDocument());
  });

  it("two retries do not duplicate: an in-flight entry is not sent twice, a cleared one is not sent again", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const record = vi
      .fn()
      .mockRejectedValueOnce(new Error("down"))
      .mockImplementation(() => gate.then(() => ({ sessionsCompleted: 1, cycle: 2 })));
    const finished = finishedSession();
    focusStore.update(() => finished);
    const { result } = renderHook(
      () => {
        useFocusSync(finished);
        return useFocusPending();
      },
      { wrapper: setup(record) },
    );
    await waitFor(() => expect(queued()[0]?.attempts).toBe(1));
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => {
      first = result.current.retry();
      second = result.current.retry();
    });
    release();
    await act(async () => {
      await Promise.all([first, second]);
    });
    await act(async () => {
      await result.current.retry(); // a third, after success
    });
    expect(record).toHaveBeenCalledTimes(2); // 1 failure + exactly 1 retry
    expect(queued()).toHaveLength(0);
  });

  it("keeps a failed entry across a remount without auto-resending it; a never-attempted one is sent once", async () => {
    const record = vi.fn().mockResolvedValue({ sessionsCompleted: 1, cycle: 2 });
    pendingStore.add([entry("failed-op", 2), entry("fresh-op", 0, T0 + 1)]);
    pendingStore.reset(); // a fresh page load reads the queue back from storage
    expect(queued().map((e) => e.opId)).toEqual(["failed-op", "fresh-op"]);
    const view = renderHook(() => useFocusSync(null), { wrapper: setup(record) });
    await waitFor(() => expect(queued().map((e) => e.opId)).toEqual(["failed-op"]));
    view.unmount();
    renderHook(() => useFocusSync(null), { wrapper: setup(record) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(record).toHaveBeenCalledTimes(1);
    expect(opIdOf(record.mock.calls[0])).toBe("fresh-op");
    expect(queued()).toHaveLength(1);
  });

  it("a locale change cannot re-send or lose entries", async () => {
    const record = vi.fn().mockRejectedValue(new Error("down"));
    const finished = finishedSession();
    focusStore.update(() => finished);
    const view = renderHook(() => useFocusSync(finished), { wrapper: setup(record) });
    await waitFor(() => expect(queued()[0]?.attempts).toBe(1));
    view.rerender(); // same session, effect deps unchanged
    view.unmount();
    renderHook(() => useFocusSync(focusStore.get()), { wrapper: setup(record, "fa") });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(record).toHaveBeenCalledTimes(1);
    expect(queued()).toHaveLength(1);
  });

  it("discard removes failed entries only after the user confirms", async () => {
    const record = vi.fn();
    pendingStore.add([entry("failed-op", 1)]);
    render(<FocusPendingBanner />, { wrapper: setup(record) });
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(queued()).toHaveLength(1);
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(queued()).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(queued()).toHaveLength(0));
    expect(record).not.toHaveBeenCalled();
  });
});
