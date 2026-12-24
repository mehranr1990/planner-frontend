// Test doubles for the update layer (no real service worker, DB or BroadcastChannel needed).
import { vi } from "vitest";
import type { ChannelLike, SwSnapshot, UpdateEnv } from "./env";

export function createFakeSwStore(initial: SwSnapshot = {}) {
  let snap: SwSnapshot = { supported: true, registered: true, controlled: true, controllerChanges: 0, ...initial };
  const subs = new Set<() => void>();
  return {
    subscribe: (cb: () => void) => {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    getSnapshot: () => snap,
    set(patch: SwSnapshot) {
      snap = { ...snap, ...patch };
      for (const s of [...subs]) s();
    },
    /** Simulates the new worker taking control. */
    controllerChange() {
      this.set({ controllerChanges: (snap.controllerChanges ?? 0) + 1, controllerChangedSincePageLoad: true, waiting: false });
    },
    subscriberCount: () => subs.size,
  };
}

/** In-memory BroadcastChannel hub: instances with the same name hear each other, never themselves. */
export function createChannelHub() {
  const byName = new Map<string, Set<FakeChannel>>();
  class FakeChannel implements ChannelLike {
    private cbs = new Set<(e: { data: unknown }) => void>();
    constructor(private name: string) {
      if (!byName.has(name)) byName.set(name, new Set());
      byName.get(name)!.add(this);
    }
    postMessage(msg: unknown) {
      for (const c of byName.get(this.name) ?? []) if (c !== this) for (const cb of c.cbs) cb({ data: structuredClone(msg) });
    }
    addEventListener(_t: "message", cb: (e: { data: unknown }) => void) {
      this.cbs.add(cb);
    }
    removeEventListener(_t: "message", cb: (e: { data: unknown }) => void) {
      this.cbs.delete(cb);
    }
    close() {
      byName.get(this.name)?.delete(this);
    }
  }
  return { create: (name: string) => new FakeChannel(name) as ChannelLike };
}

export function createFakeEnv(overrides: Partial<UpdateEnv> = {}) {
  const sw = createFakeSwStore();
  const dbClosedCbs = new Map<string, Set<(r: "versionchange" | "close") => void>>();
  const base = {
    swStore: sw,
    applyUpdate: vi.fn(async () => undefined),
    askVersion: vi.fn(async () => null),
    onDbClosed: vi.fn((profile: string, cb: (r: "versionchange" | "close") => void) => {
      if (!dbClosedCbs.has(profile)) dbClosedCbs.set(profile, new Set());
      dbClosedCbs.get(profile)!.add(cb);
      return () => void dbClosedCbs.get(profile)!.delete(cb);
    }),
    createChannel: vi.fn(() => null),
    session: window.sessionStorage,
    local: window.localStorage,
    reload: vi.fn(),
    appVersion: "1.2.3",
  } satisfies UpdateEnv;
  // Overrides win at runtime; the static type keeps the vi.fn mocks for assertions.
  const env = { ...base, ...overrides } as typeof base;
  return {
    env,
    sw,
    fireDbClosed(profile: string, reason: "versionchange" | "close" = "versionchange") {
      for (const cb of dbClosedCbs.get(profile) ?? []) cb(reason);
    },
  };
}
