import { describe, expect, it } from "vitest";
import { createApiFocus } from "./api-focus";
import { err, fakeApi, json } from "./test-support";

/* Focus stats adapter against an in-memory fake of /time-entries and /productivity/summary (no network). */

const DAY = "2026-11-12";
const END = Date.parse("2026-11-12T09:25:00.000Z");

function setup(reject = false) {
  let entries = 2;
  const api = fakeApi((call, parts) => {
    if (parts[0] === "productivity") return json({ days: call.query.from === DAY ? [{ localDate: DAY, entryCount: entries }] : [] });
    if (reject) return err(400);
    entries += 1;
    return json({ id: `e${entries}` }, 201);
  });
  return { ...api, focus: createApiFocus(api.client) };
}

describe("focus adapter", () => {
  it("reads the day's recorded entries as finished sessions", async () => {
    const t = setup();
    expect(await t.focus.focusToday(DAY)).toEqual({ sessionsCompleted: 2, cycle: 1 });
    expect(t.calls[0].query).toMatchObject({ from: DAY, to: "2026-11-13" });
    expect(await t.focus.focusToday("2026-11-20")).toEqual({ sessionsCompleted: 0, cycle: 1 });
    await expect(t.focus.focusToday("nope")).rejects.toMatchObject({ code: "invalid" });
  });

  it("records each finished cycle as a manual entry with its actual times", async () => {
    const t = setup();
    const summary = await t.focus.recordFocusSessions(DAY, { count: 2, cycle: 3, spans: [{ endAt: END, ms: 25 * 60_000 }, { endAt: END + 1, ms: 10 }] });
    expect(summary).toEqual({ sessionsCompleted: 3, cycle: 3 });
    const posts = t.calls.filter((call) => call.method === "POST");
    expect(posts.length).toBe(1);
    expect(posts[0]).toMatchObject({ path: "/time-entries", body: { startAt: "2026-11-12T09:00:00.000Z", endAt: "2026-11-12T09:25:00.000Z" } });
    expect(posts[0].key).toBeTruthy();
    expect((await t.focus.focusToday(DAY)).cycle).toBe(3);
  });

  it("writes nothing without actual times or for bad input", async () => {
    const t = setup();
    await expect(t.focus.recordFocusSessions(DAY, { count: 1, cycle: 2 })).rejects.toMatchObject({ code: "unsupported" });
    await expect(t.focus.recordFocusSessions(DAY, { count: 0, cycle: 1, spans: [] })).rejects.toMatchObject({ code: "invalid" });
    await expect(t.focus.recordFocusSessions("nope", { count: 1, cycle: 1, spans: [{ endAt: END, ms: 60_000 }] })).rejects.toMatchObject({ code: "invalid" });
    expect(t.calls.length).toBe(0);
  });


  it("sends the cycle's operation id as the Idempotency-Key and replays the identical request after an uncertain result", async () => {
    let attempt = 0;
    const api = fakeApi((call, parts) => {
      if (parts[0] === "productivity") return json({ days: [{ localDate: DAY, entryCount: 3 }] });
      attempt += 1;
      if (attempt === 1) throw new TypeError("Failed to fetch"); // response lost: the write may have happened
      return json({ id: "e1" }, 201);
    });
    const focus = createApiFocus(api.client);
    const input = { count: 1, cycle: 2, spans: [{ endAt: END, ms: 25 * 60_000, opId: "op-123", timezone: "Asia/Tehran" }] };
    await expect(focus.recordFocusSessions(DAY, input)).rejects.toMatchObject({ name: "ApiNetworkError" });
    await focus.recordFocusSessions(DAY, input);
    const posts = api.calls.filter((call) => call.method === "POST");
    expect(posts.map((call) => call.key)).toEqual(["op-123", "op-123"]);
    expect(posts[1].body).toEqual(posts[0].body);
    expect(posts[0].body).toMatchObject({ timezone: "Asia/Tehran" });
  });
  it("reports a rejected entry instead of counting it", async () => {
    const t = setup(true);
    await expect(t.focus.recordFocusSessions(DAY, { count: 1, cycle: 2, spans: [{ endAt: END, ms: 60_000 }] })).rejects.toMatchObject({ code: "invalid" });
  });

  it("does not write a manual entry for a cycle its recoverable session recorded", async () => {
    const t = setup();
    t.focus.focusRecovery!.claim(END);
    await t.focus.recordFocusSessions(DAY, { count: 2, cycle: 2, spans: [{ endAt: END, ms: 25 * 60_000 }, { endAt: END + 60_000, ms: 25 * 60_000 }] });
    const posts = t.calls.filter((call) => call.method === "POST");
    expect(posts.map((call) => call.body.endAt)).toEqual(["2026-11-12T09:26:00.000Z"]);
  });
});

describe("recoverable focus sessions", () => {
  const session = (patch: Record<string, unknown> = {}) => ({ id: "00000000-0000-4000-8000-000000000001", revision: 1, state: "IDLE", recoveryState: "READY", workMs: 0, ...patch });

  it("creates a recoverable stopwatch session", async () => {
    const api = fakeApi((call) => {
      expect(call.body).toMatchObject({ title: "Focus", mode: "STOPWATCH", recoverable: true });
      expect(call.key).toBeTruthy();
      return json(session(), 201);
    });
    expect(await createApiFocus(api.client).focusRecovery!.create("Focus")).toEqual({ id: session().id, revision: 1, state: "IDLE", recoveryState: "READY", workMs: 0 });
  });

  it("sends commands with If-Match and keeps the same retry key after a stale revision", async () => {
    const keys: (string | null)[] = [];
    let first = true;
    const api = fakeApi((call) => {
      if (call.method === "GET") return json(session({ revision: 4 }));
      keys.push(call.key);
      if (first) {
        first = false;
        expect(call.ifMatch).toBe(`"1"`);
        return err(409);
      }
      expect(call.ifMatch).toBe(`"4"`);
      expect(call.body).toEqual({ action: "HEARTBEAT" });
      return json(session({ revision: 5, state: "RUNNING", recoveryState: "HEALTHY" }));
    });
    const next = await createApiFocus(api.client).focusRecovery!.command({ id: session().id, revision: 1, state: "RUNNING", recoveryState: "HEALTHY", workMs: 0 }, "HEARTBEAT", "k-1");
    expect(next).toMatchObject({ revision: 5, recoveryState: "HEALTHY" });
    expect(keys).toEqual(["k-1", "k-1"]);
  });

  it("sends EXTEND minutes and refuses EXTEND without them", async () => {
    const api = fakeApi((call) => {
      expect(call.body).toEqual({ action: "EXTEND", minutes: 5 });
      return json(session({ revision: 2, state: "RUNNING" }));
    });
    const recovery = createApiFocus(api.client).focusRecovery!;
    const running = { id: session().id, revision: 1, state: "RUNNING" as const, recoveryState: "HEALTHY" as const, workMs: 0 };
    await recovery.command(running, "EXTEND", "k", 5);
    await expect(recovery.command(running, "EXTEND", "k")).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("duplicate protection beyond the 24 h idempotency window", () => {
  const MS = 25 * 60_000;
  const START = new Date(END - MS).toISOString();
  const row = (patch: Record<string, unknown> = {}) => ({ id: "t1", kind: "MANUAL", state: "RECORDED", current: true, sessionId: null, taskId: null, startAt: START, endAt: new Date(END).toISOString(), ...patch });
  const span = (extra: Record<string, unknown> = {}) => ({ count: 1, cycle: 2, spans: [{ endAt: END, ms: MS, opId: "op-old", timezone: "Asia/Tehran", ...extra }] });
  const entriesApi = (pages: Record<string, unknown>[][], fail?: number) => {
    let post = 0;
    const api = fakeApi((call, parts) => {
      if (parts[0] === "productivity") return json({ days: [{ localDate: DAY, entryCount: 1 }] });
      if (call.method === "GET") {
        const index = Number(call.query.cursor ?? 0);
        if (fail === index) return err(500);
        return json({ items: pages[index], nextCursor: index + 1 < pages.length ? String(index + 1) : null });
      }
      post += 1;
      return json({ id: `new${post}` }, 201);
    });
    return { ...api, posts: () => api.calls.filter((call) => call.method === "POST") };
  };

  it("does not post when the server already holds the entry (key expired, response had been lost)", async () => {
    const t = entriesApi([[row({ id: "other", startAt: "2026-11-01T00:00:00.000Z", endAt: "2026-11-01T00:10:00.000Z" })], [row()]]);
    await createApiFocus(t.client).recordFocusSessions!(DAY, span({ reconcile: true }));
    expect(t.posts()).toHaveLength(0);
    expect(t.calls.filter((call) => call.method === "GET" && call.path === "/time-entries").map((call) => call.query.limit)).toEqual(["100", "100"]);
  });

  it("posts with the same key when the entry never reached the server", async () => {
    const t = entriesApi([[row({ id: "other", startAt: "2026-11-01T00:00:00.000Z", endAt: "2026-11-01T00:10:00.000Z" })]]);
    await createApiFocus(t.client).recordFocusSessions!(DAY, span({ reconcile: true }));
    expect(t.posts().map((call) => call.key)).toEqual(["op-old"]);
    expect(t.posts()[0].body).toMatchObject({ startAt: START, endAt: new Date(END).toISOString(), timezone: "Asia/Tehran" });
  });

  it("is strict: near-misses, task-bound, tracked and void entries are not this cycle", async () => {
    const t = entriesApi([
      [
        row({ endAt: new Date(END + 1).toISOString() }),
        row({ startAt: new Date(END - MS - 1).toISOString() }),
        row({ taskId: "00000000-0000-4000-8000-000000000009" }),
        row({ kind: "TRACKED", sessionId: "00000000-0000-4000-8000-000000000008" }),
        row({ state: "VOID" }),
      ],
    ]);
    await createApiFocus(t.client).recordFocusSessions!(DAY, span({ reconcile: true }));
    expect(t.posts()).toHaveLength(1);
  });

  it("a failed lookup (any page) keeps the entry: it throws and nothing is posted", async () => {
    const first = entriesApi([[row({ id: "o" })], [row()]], 0);
    await expect(createApiFocus(first.client).recordFocusSessions!(DAY, span({ reconcile: true }))).rejects.toBeTruthy();
    expect(first.posts()).toHaveLength(0);
    const later = entriesApi([[row({ id: "o", endAt: "2026-11-01T00:10:00.000Z" })], [row()]], 1);
    await expect(createApiFocus(later.client).recordFocusSessions!(DAY, span({ reconcile: true }))).rejects.toBeTruthy();
    expect(later.posts()).toHaveLength(0);
  });

  it("does not look anything up for a fresh cycle", async () => {
    const t = entriesApi([[row()]]);
    await createApiFocus(t.client).recordFocusSessions!(DAY, span());
    expect(t.calls.some((call) => call.path === "/time-entries" && call.method === "GET")).toBe(false);
    expect(t.posts()).toHaveLength(1);
  });
});

describe("durable clientOperationId (Backend-enforced duplicate protection)", () => {
  const MS = 25 * 60_000;
  const OP = "0b8e2c1e-5f0a-4a43-9d57-3c1f2f9e7a11";
  const input = (extra: Record<string, unknown> = {}) => ({ count: 1, cycle: 2, spans: [{ endAt: END, ms: MS, opId: OP, timezone: "Asia/Tehran", durable: true, ...extra }] });
  const api = (respond: (n: number) => ReturnType<typeof json> | never) => {
    let post = 0;
    const fake = fakeApi((call, parts) => {
      if (parts[0] === "productivity") return json({ days: [{ localDate: DAY, entryCount: 1 }] });
      if (call.method === "GET") throw new Error("a durable cycle must never be looked up by timestamps");
      post += 1;
      return respond(post);
    });
    return { ...fake, posts: () => fake.calls.filter((call) => call.method === "POST") };
  };

  it("sends the persisted opId as clientOperationId and as the Idempotency-Key, without any lookup, even when asked to reconcile", async () => {
    const t = api(() => json({ id: "e1", state: "RECORDED" }, 201));
    await createApiFocus(t.client).recordFocusSessions!(DAY, input({ reconcile: true }));
    expect(t.posts()).toHaveLength(1);
    expect(t.posts()[0].key).toBe(OP);
    expect(t.posts()[0].body).toMatchObject({ clientOperationId: OP, timezone: "Asia/Tehran" });
  });

  it("a lost response is retried with the identical request (same key, same id)", async () => {
    const t = api((n) => {
      if (n === 1) throw new TypeError("Failed to fetch");
      return json({ id: "e1", state: "RECORDED" }, 201);
    });
    const focus = createApiFocus(t.client);
    await expect(focus.recordFocusSessions!(DAY, input())).rejects.toMatchObject({ name: "ApiNetworkError" });
    await focus.recordFocusSessions!(DAY, input({ reconcile: true }));
    const [first, second] = t.posts();
    expect(second.key).toBe(first.key);
    expect(second.body).toEqual(first.body);
  });

  it("a VOID answer (intentionally deleted entry) counts as confirmed: it resolves, nothing is recreated or looked up", async () => {
    const t = api(() => json({ id: "e1", state: "VOID" }, 201));
    await expect(createApiFocus(t.client).recordFocusSessions!(DAY, input())).resolves.toBeTruthy();
    expect(t.posts()).toHaveLength(1);
  });

  it("legacy cycles (no durable marker) keep the old body and the old lookup", async () => {
    const t = fakeApi((call, parts) => {
      if (parts[0] === "productivity") return json({ days: [{ localDate: DAY, entryCount: 1 }] });
      if (call.method === "GET") return json({ items: [], nextCursor: null });
      return json({ id: "n1" }, 201);
    });
    await createApiFocus(t.client).recordFocusSessions!(DAY, input({ durable: undefined, reconcile: true }));
    expect(t.calls.some((call) => call.method === "GET" && call.path === "/time-entries")).toBe(true);
    const post = t.calls.find((call) => call.method === "POST")!;
    expect(post.body).not.toHaveProperty("clientOperationId");
    expect(post.key).toBe(OP);
  });

  it("a durable flag with an opId outside the Backend's id format falls back to the legacy path", async () => {
    const t = fakeApi((call, parts) => {
      if (parts[0] === "productivity") return json({ days: [{ localDate: DAY, entryCount: 1 }] });
      return json({ id: "n1" }, 201);
    });
    await createApiFocus(t.client).recordFocusSessions!(DAY, input({ opId: "short" }));
    expect(t.calls.find((call) => call.method === "POST")!.body).not.toHaveProperty("clientOperationId");
  });
});
