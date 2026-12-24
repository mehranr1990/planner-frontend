import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReloadRequiredNotice, UpdateBanner, VersionBadge } from "./components";
import { __resetDirtySources, canReloadNow, getDirtySources, persistAllDirty, registerDirtySource } from "./dirty-guard";
import { UpdateEnvProvider } from "./env";
import { useMultiTab, STORAGE_KEY, broadcast } from "./multi-tab";
import { useUpdateFlow } from "./update-flow";
import { useAppVersion } from "./app-version";
import { createChannelHub, createFakeEnv } from "./testing";
import { __resetReloadRequired, assertWritable, useWriteGuard } from "./write-guard";

type Fake = ReturnType<typeof createFakeEnv>;
const wrap = (f: Fake) =>
  function W({ children }: { children: ReactNode }) {
    return <UpdateEnvProvider env={f.env}>{children}</UpdateEnvProvider>;
  };

beforeEach(() => {
  __resetDirtySources();
  __resetReloadRequired();
  window.sessionStorage.clear();
});
afterEach(() => __resetDirtySources());

const waiting = (f: Fake, v = "v2") => act(() => f.sw.set({ waiting: true, waitingVersion: v }));

describe("dirty guard", () => {
  it("persistAllDirty runs only dirty sources and timers, collects failures, never throws", async () => {
    const clean = vi.fn(async () => undefined);
    const dirty = vi.fn(async () => undefined);
    const bad = vi.fn(async () => {
      throw new Error("disk");
    });
    registerDirtySource("clean", { kind: "form", isDirty: () => false, persist: clean });
    registerDirtySource("dirty", { kind: "form", isDirty: () => true, persist: dirty });
    registerDirtySource("bad", { kind: "other", isDirty: () => true, persist: bad });
    const r = await persistAllDirty();
    expect(clean).not.toHaveBeenCalled();
    expect(dirty).toHaveBeenCalledTimes(1);
    expect(bad).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(false);
    expect(r.failures.map((f) => f.id)).toEqual(["bad"]);
  });

  it("canReloadNow is false for dirty forms and for any registered timer, true after unregister", () => {
    expect(canReloadNow()).toBe(true);
    const off = registerDirtySource("t", { kind: "timer", isDirty: () => false, persist: async () => undefined });
    expect(canReloadNow()).toBe(false);
    expect(getDirtySources()).toEqual([{ id: "t", kind: "timer", dirty: false }]);
    off();
    expect(canReloadNow()).toBe(true);
    let d = true;
    registerDirtySource("f", { kind: "form", isDirty: () => d, persist: async () => undefined });
    expect(canReloadNow()).toBe(false);
    d = false;
    expect(canReloadNow()).toBe(true);
  });
});

describe("update flow", () => {
  it("never reloads or applies by itself when a version is waiting", async () => {
    const f = createFakeEnv();
    const { result } = renderHook(() => useUpdateFlow(), { wrapper: wrap(f) });
    expect(result.current.state).toEqual({ status: "idle" });
    await waiting(f);
    expect(result.current.state).toEqual({ status: "available", version: "v2" });
    expect(f.env.applyUpdate).not.toHaveBeenCalled();
    expect(f.env.reload).not.toHaveBeenCalled();
  });

  it("Later hides for this tab (sessionStorage by version), never applies or reloads, returns for a newer version", async () => {
    const f = createFakeEnv();
    const { result, unmount } = renderHook(() => useUpdateFlow(), { wrapper: wrap(f) });
    await waiting(f);
    act(() => result.current.later());
    expect(result.current.state).toEqual({ status: "later", version: "v2" });
    expect(window.sessionStorage.getItem("planexa-local:update-later:v2")).toBe("1");
    expect(f.env.applyUpdate).not.toHaveBeenCalled();
    expect(f.env.reload).not.toHaveBeenCalled();
    unmount();
    const again = renderHook(() => useUpdateFlow(), { wrapper: wrap(f) });
    expect(again.result.current.state).toEqual({ status: "later", version: "v2" });
    await waiting(f, "v3");
    expect(again.result.current.state).toEqual({ status: "available", version: "v3" });
  });

  it("clean Update: applyUpdate once, reload once only after controllerchange", async () => {
    const f = createFakeEnv();
    const reload = vi.fn();
    const { result } = renderHook(() => useUpdateFlow({ reload }), { wrapper: wrap(f) });
    await waiting(f);
    await act(() => result.current.update());
    expect(f.env.applyUpdate).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ status: "applying", version: "v2" });
    await act(async () => {
      f.sw.controllerChange();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(reload).toHaveBeenCalledTimes(1);
    act(() => f.sw.set({ activeVersion: "v2" }));
    act(() => f.sw.controllerChange()); // a second change must not reload again
    expect(reload).toHaveBeenCalledTimes(1);
    expect(f.env.reload).not.toHaveBeenCalled(); // option overrides env.reload
  });

  it("dirty form: persists first, then applies, then reloads after controllerchange", async () => {
    const f = createFakeEnv();
    const order: string[] = [];
    f.env.applyUpdate.mockImplementation(async () => void order.push("apply"));
    const persist = vi.fn(async () => void order.push("persist"));
    registerDirtySource("task-form", { kind: "form", isDirty: () => true, persist });
    const reload = vi.fn();
    const { result } = renderHook(() => useUpdateFlow({ reload }), { wrapper: wrap(f) });
    await waiting(f);
    await act(() => result.current.update());
    expect(order).toEqual(["persist", "apply"]);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    await act(async () => {
      f.sw.controllerChange();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(2); // once on Update, once more right before the reload (late edits)
  });

  it("active timer: needs-save, no applyUpdate, no reload even on controllerchange", async () => {
    const f = createFakeEnv();
    const persist = vi.fn(async () => undefined);
    registerDirtySource("focus-timer", { kind: "timer", isDirty: () => true, persist });
    const reload = vi.fn();
    const { result } = renderHook(() => useUpdateFlow({ reload }), { wrapper: wrap(f) });
    await waiting(f);
    await act(() => result.current.update());
    expect(result.current.state).toEqual({
      status: "needs-save",
      version: "v2",
      items: [{ id: "focus-timer", kind: "timer", reason: "timer" }],
    });
    expect(persist).toHaveBeenCalledTimes(1); // state is still saved as a draft
    expect(f.env.applyUpdate).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("persist failure: needs-save with the failing source, nothing applied", async () => {
    const f = createFakeEnv();
    registerDirtySource("ok", { kind: "form", isDirty: () => true, persist: async () => undefined });
    registerDirtySource("broken", {
      kind: "form",
      isDirty: () => true,
      persist: async () => {
        throw new Error("quota");
      },
    });
    const reload = vi.fn();
    const { result } = renderHook(() => useUpdateFlow({ reload }), { wrapper: wrap(f) });
    await waiting(f);
    await act(() => result.current.update());
    expect(result.current.state).toEqual({
      status: "needs-save",
      version: "v2",
      items: [{ id: "broken", kind: "form", reason: "persist-failed" }],
    });
    expect(f.env.applyUpdate).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(getDirtySources().map((s) => s.id)).toEqual(["ok", "broken"]); // sources stay registered
  });

  it("controllerchange without a click (other tab): notice only, no reload, no apply", async () => {
    const f = createFakeEnv();
    const reload = vi.fn();
    const { result } = renderHook(() => useUpdateFlow({ reload }), { wrapper: wrap(f) });
    act(() => f.sw.controllerChange());
    expect(result.current.state).toEqual({ status: "applied-reload-required" });
    expect(reload).not.toHaveBeenCalled();
    expect(f.env.reload).not.toHaveBeenCalled();
    expect(f.env.applyUpdate).not.toHaveBeenCalled();
  });

  it("applyUpdate rejecting yields an error state and no reload", async () => {
    const f = createFakeEnv();
    f.env.applyUpdate.mockRejectedValueOnce(new Error("no waiting worker"));
    const reload = vi.fn();
    const { result } = renderHook(() => useUpdateFlow({ reload }), { wrapper: wrap(f) });
    await waiting(f);
    await act(() => result.current.update());
    expect(result.current.state).toEqual({ status: "error", message: "no waiting worker" });
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("multi-tab", () => {
  it("db-closed: tab becomes reload-required, writes refused, drafts persisted first", async () => {
    const f = createFakeEnv();
    const events: string[] = [];
    registerDirtySource("draft", {
      kind: "form",
      isDirty: () => true,
      persist: async () => void events.push(`persist:allowed=${(() => { try { assertWritable(); return true; } catch { return false; } })()}`),
    });
    const { result } = renderHook(() => ({ tab: useMultiTab({ profiles: ["device"] }), guard: useWriteGuard() }), { wrapper: wrap(f) });
    expect(f.env.onDbClosed).toHaveBeenCalledTimes(1);
    expect(f.env.onDbClosed.mock.calls[0][0]).toBe("device");
    expect(result.current.guard).toEqual({ allowed: true });
    await act(async () => f.fireDbClosed("device", "versionchange"));
    await waitFor(() => expect(result.current.tab.reloadRequired).toEqual({ reason: "db-closed" }));
    expect(events).toEqual(["persist:allowed=true"]); // saved while writes were still possible
    expect(result.current.guard).toEqual({ allowed: false, reason: "db-closed" });
    expect(() => assertWritable()).toThrow(/Local writes are disabled in this tab \(db-closed\)/);
    try {
      assertWritable();
    } catch (e) {
      expect((e as Error).name).toBe("LocalStorageError");
      expect((e as { kind: string }).kind).toBe("closed");
    }
  });

  it("BroadcastChannel: version-active from another tab -> reload required (new-version), no reload", async () => {
    const hub = createChannelHub();
    const a = createFakeEnv({ createChannel: hub.create, tabId: "A" });
    const b = createFakeEnv({ createChannel: hub.create, tabId: "B" });
    const { result } = renderHook(() => useMultiTab(), { wrapper: wrap(a) });
    expect(result.current.reloadRequired).toBeNull();
    // tab B finishes an update
    renderHook(() => useMultiTab(), { wrapper: wrap(b) });
    act(() => b.sw.controllerChange());
    await waitFor(() => expect(result.current.reloadRequired).toEqual({ reason: "new-version" }));
    expect(a.env.reload).not.toHaveBeenCalled();
  });

  it("BroadcastChannel: db-upgraded message", async () => {
    const hub = createChannelHub();
    const a = createFakeEnv({ createChannel: hub.create, tabId: "A" });
    const b = createFakeEnv({ createChannel: hub.create, tabId: "B" });
    const { result } = renderHook(() => useMultiTab(), { wrapper: wrap(a) });
    const other = renderHook(() => useMultiTab(), { wrapper: wrap(b) });
    act(() => other.result.current.announceDbUpgraded());
    await waitFor(() => expect(result.current.reloadRequired).toEqual({ reason: "db-upgraded" }));
  });

  it("storage-event fallback when BroadcastChannel is unavailable", async () => {
    const f = createFakeEnv(); // createChannel -> null
    const { result } = renderHook(() => useMultiTab(), { wrapper: wrap(f) });
    // our own sender writes the key (no event in the same tab) ...
    broadcast(f.env, { type: "update-later", version: "x" });
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ type: "update-later", version: "x" });
    expect(result.current.reloadRequired).toBeNull();
    // ... and another tab's write arrives as a storage event
    const msg = JSON.stringify({ type: "version-active", from: "other-tab", n: 1, version: "v9" });
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY, newValue: msg }));
    });
    await waitFor(() => expect(result.current.reloadRequired).toEqual({ reason: "new-version" }));
  });

  it("ignores its own messages and unrelated storage keys", async () => {
    const f = createFakeEnv();
    const { result } = renderHook(() => useMultiTab(), { wrapper: wrap(f) });
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "other", newValue: JSON.stringify({ type: "version-active", from: "x" }) }));
      window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY, newValue: "not json" }));
    });
    expect(result.current.reloadRequired).toBeNull();
  });
});

describe("components and version", () => {
  it("UpdateBanner: Update click drives the flow; Later hides it", async () => {
    const user = userEvent.setup();
    const f = createFakeEnv();
    const reload = vi.fn();
    render(<UpdateBanner locale="en" reload={reload} />, { wrapper: wrap(f) });
    expect(screen.queryByRole("status")).toBeNull();
    await waiting(f);
    expect(screen.getByRole("status")).toHaveTextContent("A new version is ready (v2)");
    await user.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(f.env.applyUpdate).not.toHaveBeenCalled();
    await waiting(f, "v3");
    await user.click(screen.getByRole("button", { name: "Update" }));
    expect(f.env.applyUpdate).toHaveBeenCalledTimes(1);
    await act(async () => {
      f.sw.controllerChange();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("UpdateBanner needs-save is an alert in Persian with RTL", async () => {
    const user = userEvent.setup();
    const f = createFakeEnv();
    registerDirtySource("timer1", { kind: "timer", isDirty: () => true, persist: async () => undefined });
    render(<UpdateBanner locale="fa" />, { wrapper: wrap(f) });
    await waiting(f);
    await user.click(screen.getByRole("button", { name: "به‌روزرسانی" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveAttribute("dir", "rtl");
    expect(alert).toHaveTextContent("ابتدا کار خود را ذخیره کنید");
    expect(f.env.applyUpdate).not.toHaveBeenCalled();
  });

  it("ReloadRequiredNotice shows on db-closed and its button reloads only on click", async () => {
    const user = userEvent.setup();
    const f = createFakeEnv();
    render(<ReloadRequiredNotice locale="en" />, { wrapper: wrap(f) });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => f.fireDbClosed("device"));
    expect(await screen.findByRole("alert")).toHaveTextContent("The local database connection was closed");
    expect(f.env.reload).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(f.env.reload).toHaveBeenCalledTimes(1);
  });

  it("useAppVersion / VersionBadge: label is version · hash8 from the worker reply", async () => {
    const f = createFakeEnv();
    f.env.askVersion.mockResolvedValue({ version: "2025.1", contentHash: "abcdef0123456789" } as never);
    render(<VersionBadge />, { wrapper: wrap(f) });
    expect(screen.getByText("1.2.3")).toBeInTheDocument(); // build-time fallback first
    expect(f.env.askVersion).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("2025.1 · abcdef01")).toBeInTheDocument();
    const { result } = renderHook(() => useAppVersion(), { wrapper: wrap(f) });
    await waitFor(() => expect(result.current).toEqual({ version: "2025.1", contentHash: "abcdef0123456789", label: "2025.1 · abcdef01" }));
  });
});
