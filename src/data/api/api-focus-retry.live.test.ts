import { beforeEach, describe, expect, it } from "vitest";
import { createApiClient } from "@/api/client";
import { flushPending } from "@/features/focus/focus-pending";
import { pendingStore, type PendingFocusEntry } from "@/features/focus/focus-store";
import { createApiFocus } from "./api-focus";

/*
 * P09-close live check (skipped unless configured), same env as the other live tests:
 *   API_LIVE_ORIGIN API_LIVE_TRUSTED_ORIGIN API_LIVE_EMAIL API_LIVE_PASSWORD
 * Failed / uncertain Focus time entries against a real Backend (scratch only):
 *   a) the request never reaches the server -> entry kept -> explicit retry writes exactly one entry
 *   b) the server stores the entry but the response is lost (uncertain) -> retry replays the same
 *      Idempotency-Key -> still exactly one entry
 *   c) the same key with a different body is refused (409), proving the key identity is the guard
 *   d) expired key (simulated: the client cannot expire a key, so the retry uses a DIFFERENT key): the reconcile path finds the
 *      entry the first attempt stored and posts nothing; an entry that never reached the server is still posted exactly once
 */
const origin = process.env.API_LIVE_ORIGIN;
const trusted = process.env.API_LIVE_TRUSTED_ORIGIN;
const email = process.env.API_LIVE_EMAIL;
const password = process.env.API_LIVE_PASSWORD;

type Mode = "pass" | "drop-before" | "drop-after";

function liveSetup() {
  const cookies = new Map<string, string>();
  const posts: { key: string | null; body: string; status: number | "dropped" }[] = [];
  let mode: Mode = "pass";
  const fetchImpl: typeof fetch = async (input, init = {}) => {
    const headers: Record<string, string> = Object.fromEntries(new Headers(init.headers));
    headers.Origin = trusted!;
    if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const isEntry = String(input instanceof Request ? input.url : input).includes("/api/v1/time-entries") && (init.method ?? "GET").toUpperCase() === "POST";
    const key = headers["idempotency-key"] ?? headers["Idempotency-Key"] ?? null;
    if (isEntry && mode === "drop-before") {
      posts.push({ key, body: String(init.body ?? ""), status: "dropped" });
      throw new TypeError("fetch failed (simulated: request never sent)");
    }
    const response = await fetch(input, { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const index = pair!.indexOf("=");
      cookies.set(pair!.slice(0, index).trim(), pair!.slice(index + 1));
    }
    if (isEntry) posts.push({ key, body: String(init.body ?? ""), status: mode === "drop-after" ? "dropped" : response.status });
    if (isEntry && mode === "drop-after") throw new TypeError("fetch failed (simulated: response lost after the server handled it)");
    return response;
  };
  return { client: createApiClient({ origin: origin!, fetch: fetchImpl }), rawFetch: fetchImpl, posts, setMode: (m: Mode) => (mode = m) };
}

describe.skipIf(!origin || !trusted || !email || !password)("live focus failure, retry and uncertain response", () => {
  beforeEach(() => {
    localStorage.clear();
    pendingStore.reset();
  });

  it("keeps a failed entry, retries explicitly, and never duplicates after an uncertain response", { timeout: 120_000 }, async () => {
    const { client, rawFetch, posts, setMode } = liveSetup();
    await client.request("post", "/api/v1/auth/sign-in/email", { body: { email: email!, password: password! } });
    const focus = createApiFocus(client);
    const base = Date.now() - 3 * 60 * 60 * 1000;
    const countEntries = async (startAtIso: string) => {
      const { data } = await client.request("get", "/api/v1/time-entries", { query: { limit: "100" } });
      const items = ((data as { items?: { startAt: string }[] }).items ?? []) as { startAt: string }[];
      return items.filter((item) => Date.parse(item.startAt) === Date.parse(startAtIso)).length;
    };
    // Mirrors useSendFocusEntry: the reconcile flag from flushPending reaches the adapter.
    const send = (entry: PendingFocusEntry, options?: { reconcile: boolean }) =>
      focus.recordFocusSessions!(entry.day, { count: 1, cycle: entry.cycle, spans: [{ endAt: entry.endAt, ms: entry.ms, opId: entry.opId, timezone: entry.timezone, reconcile: options?.reconcile }] });
    const entry = (n: number): PendingFocusEntry => ({ opId: crypto.randomUUID(), day: new Date(base).toISOString().slice(0, 10), endAt: base + n * 40 * 60_000, ms: 25 * 60_000, timezone: "Asia/Tehran", cycle: 1, attempts: 0 });

    // a) request never reaches the server
    const a = entry(0);
    const aStart = new Date(a.endAt - a.ms).toISOString();
    pendingStore.add([a]);
    setMode("drop-before");
    expect(await flushPending(send)).toEqual({ sent: 0, failed: 1 });
    expect(pendingStore.get().map((e) => e.opId)).toEqual([a.opId]);
    expect(pendingStore.get()[0]!.attempts).toBe(1);
    expect(await countEntries(aStart)).toBe(0);
    // automatic flush does not resend a failed entry; only an explicit retry does
    setMode("pass");
    expect(await flushPending(send)).toEqual({ sent: 0, failed: 0 });
    expect(await flushPending(send, { force: true })).toEqual({ sent: 1, failed: 0 });
    expect(pendingStore.get()).toEqual([]);
    expect(await countEntries(aStart)).toBe(1);

    // b) uncertain: the server stored it, the response was lost
    const b = entry(1);
    const bStart = new Date(b.endAt - b.ms).toISOString();
    pendingStore.add([b]);
    setMode("drop-after");
    expect(await flushPending(send)).toEqual({ sent: 0, failed: 1 });
    expect(pendingStore.get().map((e) => e.opId)).toEqual([b.opId]);
    expect(await countEntries(bStart)).toBe(1); // the server did store it
    setMode("pass");
    expect(await flushPending(send, { force: true })).toEqual({ sent: 1, failed: 0 });
    expect(pendingStore.get()).toEqual([]);
    expect(await countEntries(bStart)).toBe(1); // found by the reconcile lookup: not a second entry
    const bPosts = posts.filter((p) => p.key === b.opId);
    expect(bPosts.length).toBe(1); // only the first (response-lost) attempt posted; the retry found the stored entry and posted nothing
    console.log("RETRY-RECONCILE-POSTS", bPosts.map((p) => p.status).join(","));

    // c) the same key with a different body is refused
    const response = await rawFetch(`${origin}/api/v1/time-entries`, { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": b.opId }, body: JSON.stringify({ startAt: bStart, endAt: new Date(b.endAt + 60_000).toISOString(), timezone: b.timezone }) });
    console.log("SAME-KEY-DIFFERENT-BODY", response.status);
    expect(response.status).toBe(409);
    expect(await countEntries(bStart)).toBe(1);

    // d) the key has expired (a fresh key stands in for it): reconcile finds the stored entry -> no second POST
    const d = entry(2);
    const dStart = new Date(d.endAt - d.ms).toISOString();
    pendingStore.add([d]);
    setMode("drop-after");
    expect(await flushPending(send)).toEqual({ sent: 0, failed: 1 });
    expect(await countEntries(dStart)).toBe(1); // stored, response lost
    setMode("pass");
    const before = posts.length;
    const expiredKey = crypto.randomUUID();
    await focus.recordFocusSessions!(d.day, { count: 1, cycle: d.cycle, spans: [{ endAt: d.endAt, ms: d.ms, opId: expiredKey, timezone: d.timezone, reconcile: true }] });
    expect(posts.length).toBe(before); // detected by its exact start/end: nothing posted
    expect(await countEntries(dStart)).toBe(1);
    // and through the queue: the retry of an attempted entry reconciles and clears it without a POST
    expect(await flushPending(send, { force: true })).toEqual({ sent: 1, failed: 0 });
    expect(pendingStore.get()).toEqual([]);
    expect(posts.length).toBe(before);
    expect(await countEntries(dStart)).toBe(1);
    // an entry that never reached the server is still posted (with its own key), exactly once
    const e = entry(3);
    const eStart = new Date(e.endAt - e.ms).toISOString();
    await focus.recordFocusSessions!(e.day, { count: 1, cycle: e.cycle, spans: [{ endAt: e.endAt, ms: e.ms, opId: e.opId, timezone: e.timezone, reconcile: true }] });
    expect(posts.filter((p) => p.key === e.opId).length).toBe(1);
    expect(await countEntries(eStart)).toBe(1);
  });
});

