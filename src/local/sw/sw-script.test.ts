import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

const SOURCE = readFileSync(join(process.cwd(), "public", "sw.js"), "utf8");

const LOCAL = {
  version: "1.2.3",
  contentHash: "abc123",
  cacheId: "1.2.3-abc123",
  deploymentId: "",
  shellUrls: [{ prefix: "/local", shell: "/local-entry" }],
  assets: ["/_next/static/chunks/a.js", "/manifest.webmanifest"],
};

type Handler = (event: Record<string, unknown>) => void;

function load(opts: { local: boolean; href?: string }) {
  const handlers = new Map<string, Handler>();
  const skipWaiting = vi.fn(() => Promise.resolve());
  const showNotification = vi.fn(() => Promise.resolve());
  const cacheMatch = vi.fn(() => Promise.resolve(undefined));
  const self: Record<string, unknown> = {
    location: new URL(opts.href ?? "https://planner.test/sw.js?lang=en"),
    addEventListener: (type: string, fn: Handler) => handlers.set(type, fn),
    skipWaiting,
    clients: { claim: vi.fn(() => Promise.resolve()) },
    registration: { showNotification },
  };
  const context = {
    self,
    URL,
    console,
    fetch: vi.fn(() => Promise.resolve(new Response("net"))),
    caches: { open: () => Promise.resolve({ match: cacheMatch }), keys: () => Promise.resolve([]), has: () => Promise.resolve(false), delete: () => Promise.resolve(true) },
    importScripts: () => {
      if (!opts.local) throw new Error("404");
      self.__LOCAL = LOCAL;
    },
  };
  vm.runInNewContext(SOURCE, context);
  return { handlers, skipWaiting, showNotification, cacheMatch };
}

function fetchEvent(url: string, init: { method?: string; mode?: string; headers?: Record<string, string> } = {}) {
  const respondWith = vi.fn();
  const headers = init.headers ?? {};
  return {
    respondWith,
    event: { request: { method: init.method ?? "GET", url, mode: init.mode ?? "no-cors", headers: { get: (k: string) => headers[k] ?? null } }, respondWith, waitUntil: (p: Promise<unknown>) => void p.catch(() => undefined) },
  };
}

describe("sw.js with a local manifest", () => {
  it("registers push, click, install, activate, message and fetch handlers", () => {
    const { handlers } = load({ local: true });
    for (const t of ["push", "notificationclick", "install", "activate", "message", "fetch"]) expect(handlers.has(t), t).toBe(true);
  });

  it("does not skipWaiting on install; only on the SKIP_WAITING message", () => {
    const { handlers, skipWaiting } = load({ local: true });
    // The install handler precaches; with nothing reachable it only needs to not call skipWaiting.
    handlers.get("install")!({ waitUntil: (p: Promise<unknown>) => void p.catch(() => undefined) });
    expect(skipWaiting).not.toHaveBeenCalled();
    const waitUntil = vi.fn();
    handlers.get("message")!({ data: { type: "SKIP_WAITING" }, waitUntil });
    expect(skipWaiting).toHaveBeenCalledTimes(1);
    handlers.get("message")!({ data: { type: "unknown" }, waitUntil });
    expect(skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("answers GET_VERSION on the message port", async () => {
    const { handlers } = load({ local: true });
    const postMessage = vi.fn();
    let pending: Promise<unknown> = Promise.resolve();
    handlers.get("message")!({ data: { type: "GET_VERSION" }, ports: [{ postMessage }], waitUntil: (p: Promise<unknown>) => (pending = p) });
    await pending;
    expect(postMessage).toHaveBeenCalledWith({ type: "VERSION", version: "1.2.3", contentHash: "abc123", cacheId: "1.2.3-abc123", expectedEntries: 3 });
  });

  it("never intercepts /api, non-GET, the worker itself, the manifest script or RSC requests", () => {
    const { handlers } = load({ local: true });
    const cases = [
      fetchEvent("https://planner.test/api/v1/tasks"),
      fetchEvent("https://planner.test/local/today", { method: "POST", mode: "navigate" }),
      fetchEvent("https://planner.test/sw.js"),
      fetchEvent("https://planner.test/local-precache.js"),
      fetchEvent("https://planner.test/local/today", { headers: { RSC: "1" } }),
      fetchEvent("https://planner.test/local/today?_rsc=abc"),
      fetchEvent("https://other.test/_next/static/chunks/a.js"),
      fetchEvent("https://planner.test/personal", { mode: "navigate" }),
    ];
    for (const c of cases) {
      handlers.get("fetch")!(c.event);
      expect(c.respondWith).not.toHaveBeenCalled();
    }
  });

  it("answers shell navigations and precached static / public files", () => {
    const { handlers } = load({ local: true });
    for (const [url, mode] of [
      ["https://planner.test/local/tasks/1", "navigate"],
      ["https://planner.test/local", "navigate"],
      ["https://planner.test/_next/static/chunks/a.js?dpl=x", "no-cors"],
      ["https://planner.test/manifest.webmanifest", "no-cors"],
    ] as const) {
      const c = fetchEvent(url, { mode });
      handlers.get("fetch")!(c.event);
      expect(c.respondWith, url).toHaveBeenCalledTimes(1);
    }
  });
});

describe("sw.js without a local manifest (push-only)", () => {
  it("keeps skipWaiting on install and has no fetch handler", () => {
    const { handlers, skipWaiting } = load({ local: false });
    expect(handlers.has("fetch")).toBe(false);
    handlers.get("install")!({});
    expect(skipWaiting).toHaveBeenCalledTimes(1);
  });
});

describe("push behaviour is unchanged", () => {
  it("shows a generic localised notification pointing at an allow-listed path", () => {
    const { handlers, showNotification } = load({ local: true });
    const id = "123e4567-e89b-42d3-a456-426614174000";
    handlers.get("push")!({ data: { json: () => ({ notificationId: id, tag: id }) }, waitUntil: vi.fn() });
    expect(showNotification).toHaveBeenCalledWith("Mehran Planner", expect.objectContaining({ body: "You have a reminder.", tag: id, lang: "en", data: { url: `/personal?push=${id}` } }));
  });

  it("uses Persian text by default and the messages route for MESSAGING", () => {
    const { handlers, showNotification } = load({ local: false, href: "https://planner.test/sw.js" });
    handlers.get("push")!({ data: { json: () => ({ type: "MESSAGING" }) }, waitUntil: vi.fn() });
    expect(showNotification).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ lang: "fa", dir: "rtl", data: { url: "/messages" } }));
  });
});
