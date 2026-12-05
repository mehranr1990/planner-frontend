import { describe, expect, it } from "vitest";
import { createApiInboxRepository } from "./api-inbox-repository";
import { err, fakeApi, json } from "./test-support";

/* Inbox adapter against an in-memory fake of the documented /capture contract (no network). */

interface FakeCapture { id: string; revision: number; type: string; text: string; origin?: string | null; snoozedUntil?: string | null; voiceFileId: null; state: "INBOX" | "TRIAGED" | "ARCHIVED" | "DROPPED" | "SNOOZED"; targetTaskId: string | null; targetNoteId: string | null; targetJournalId: null; createdAt: string }

function setup() {
  const items: FakeCapture[] = [];
  const state = { stale: false };
  const seed = (id: string, over: Partial<FakeCapture> = {}): FakeCapture => {
    const item: FakeCapture = { id, revision: 1, type: "DRAFT", text: `Text ${id}`, voiceFileId: null, state: "INBOX", targetTaskId: null, targetNoteId: null, targetJournalId: null, createdAt: `2026-11-1${items.length}T08:00:00.000Z`, ...over };
    items.push(item);
    return item;
  };
  const api = fakeApi((call, parts) => {
    if (call.method === "GET" && !parts[1]) return json({ items: items.filter((item) => item.state === call.query.state), nextCursor: null });
    if (call.method === "POST" && !parts[1]) return json(seed(`c${items.length + 1}`, { type: String(call.body.type), text: String(call.body.text), origin: String(call.body.origin) }), 201);
    const item = items.find((entry) => entry.id === parts[1]);
    if (!item) return err(404);
    if (call.method === "GET") return json(item);
    if (state.stale) {
      state.stale = false;
      item.revision += 1;
      return err(409);
    }
    if (call.ifMatch !== `"${item.revision}"`) return err(409);
    if (parts[2] === "triage") {
      if (item.state !== "INBOX") return err(409);
      item.revision += 1;
      item.state = "TRIAGED";
      if (call.body.action === "CREATE_TASK") item.targetTaskId = "task-created";
      else if (call.body.action === "CREATE_NOTE") item.targetNoteId = "note-created";
      else return err(400);
      return json(item);
    }
    item.revision += 1;
    if (call.body.snoozedUntil !== undefined) { item.snoozedUntil = call.body.snoozedUntil as string | null; item.state = item.snoozedUntil ? "SNOOZED" : "INBOX"; }
    else if (call.body.dropped !== undefined) item.state = call.body.dropped ? "DROPPED" : "INBOX";
    else item.state = call.body.archive ? "ARCHIVED" : "INBOX";
    return json(item);
  });
  return { ...api, items, seed, state, inbox: createApiInboxRepository(api.client) };
}

describe("inbox adapter", () => {
  it("persists a snooze deadline and immutable origin through a fresh adapter", async () => {
    const t = setup();
    const item = await t.inbox.capture({ text: "Later", source: "share" });
    const until = new Date(Date.now() + 3600000).toISOString();
    expect(await t.inbox.snooze([item.id], until)).toMatchObject([{ state: "snoozed", snoozedUntil: until, origin: "share" }]);
    const fresh = createApiInboxRepository(t.client);
    expect(await fresh.list("snoozed")).toMatchObject([{ id: item.id, snoozedUntil: until, origin: "share" }]);
    expect(await fresh.restore([item.id])).toMatchObject([{ state: "untriaged", origin: "share" }]);
  });
  it("lists captures by state, newest first", async () => {
    const t = setup();
    t.seed("a", { type: "TASK" });
    t.seed("b", { state: "ARCHIVED" });
    t.seed("c", { state: "TRIAGED", targetTaskId: "t9" });
    t.seed("d", { type: "VOICE_MEMO" });

    expect((await t.inbox.list()).map((item) => [item.id, item.state])).toEqual([["d", "untriaged"], ["b", "archived"], ["a", "untriaged"]]);
    expect(await t.inbox.list("untriaged")).toMatchObject([{ id: "d", source: "voice" }, { id: "a", suggested: "task", source: "quick-add" }]);
    expect(await t.inbox.list("processed")).toMatchObject([{ id: "c", processedTo: "task", taskId: "t9" }]);
    expect(await t.inbox.list("snoozed")).toEqual([]);
    expect(await t.inbox.count()).toBe(2);
    expect(t.writes()).toEqual([]);
  });

  it("captures text with an idempotency key", async () => {
    const t = setup();
    const item = await t.inbox.capture({ text: " buy milk ", source: "brain-dump" });
    expect(item).toMatchObject({ text: "buy milk", source: "brain-dump", state: "untriaged" });
    expect(t.calls[0]).toMatchObject({ method: "POST", path: "/capture", body: { type: "DRAFT", text: "buy milk" } });
    expect(t.calls[0].key).toBeTruthy();
    await t.inbox.capture({ text: "idea", source: "note" });
    expect(t.calls[1].body).toMatchObject({ type: "NOTE" });
    await expect(t.inbox.capture({ text: "  " })).rejects.toMatchObject({ code: "invalid" });
    expect(t.calls.length).toBe(2);
  });

  it("keeps Drop distinct from Archive across a fresh adapter and never fabricates a processed marker", async () => {
    const t = setup();
    t.seed("a");
    t.seed("b");
    await t.inbox.list();

    await expect(t.inbox.process("a", { to: "task", taskId: "t1" })).rejects.toMatchObject({ code: "unsupported" });
    await t.inbox.archive(["a"]);
    expect(await t.inbox.drop("b")).toMatchObject({ state: "dropped" });
    expect(t.calls.filter((call) => call.method === "PATCH").map((call) => [call.path, call.body, call.ifMatch])).toEqual([["/capture/a", { archive: true }, '"1"'], ["/capture/b", { dropped: true }, '"1"']]);
    const fresh = createApiInboxRepository(t.client);
    expect((await fresh.list("archived")).map(item => item.id)).toEqual(["a"]);
    expect((await fresh.list("processed")).map((item) => item.id)).toEqual([]);
    expect((await fresh.list("dropped")).map((item) => item.id)).toEqual(["b"]);

    const restored = await t.inbox.restore(["a", "b"]);
    expect(restored.map((item) => [item.state, item.processedTo])).toEqual([["untriaged", undefined], ["untriaged", undefined]]);
    expect(t.items.every((item) => item.state === "INBOX")).toBe(true);
  });

  it("refuses stale archival without a hidden retry, then allows a refreshed explicit intent", async () => {
    const t = setup();
    t.seed("a");
    t.state.stale = true;
    await expect(t.inbox.archive(["a"])).rejects.toMatchObject({ status: 409 });
    expect(t.writes()).toEqual(["PATCH /capture/a"]);
    await t.inbox.list("untriaged");
    expect(await t.inbox.archive(["a"])).toMatchObject([{ id: "a", state: "archived" }]);
    expect(t.writes()).toEqual(["PATCH /capture/a", "PATCH /capture/a"]);
    await t.inbox.archive(["a"]);
    expect(t.writes().length).toBe(2);
  });

  it("refuses changes to converted captures and unknown ids", async () => {
    const t = setup();
    t.seed("c", { state: "TRIAGED" });
    await expect(t.inbox.snooze(["c"], new Date(Date.now() + 3600000).toISOString())).rejects.toMatchObject({ code: "unsupported" });
    await expect(t.inbox.restore(["c"])).rejects.toMatchObject({ code: "unsupported" });
    await expect(t.inbox.archive(["nope"])).rejects.toMatchObject({ code: "not-found" });
    expect(t.writes()).toEqual([]);
  });

  it.each(["task", "note"] as const)("persists atomic %s conversion across a new adapter, without duplicate target creation", async to => {
    const t = setup();
    t.seed("a", { text: "original\nbody" });
    const converted = await t.inbox.atomicConvert!("a", { to, title: "original", date: "2026-12-03" });
    expect(converted).toMatchObject({ state: "processed", processedTo: to });
    expect(t.calls.find(c => c.method === "POST")).toMatchObject({ path: "/capture/a/triage", ifMatch: '"1"', body: { action: to === "task" ? "CREATE_TASK" : "CREATE_NOTE" } });
    expect(t.calls.find(c => c.method === "POST")!.key).toBeTruthy();
    if (to === "note") expect(t.calls.find(c => c.method === "POST")!.body.note).toEqual({ title: "original", content: { format: "MARKDOWN", version: 1, content: "original\nbody" } });
    const fresh = createApiInboxRepository(t.client);
    expect(await fresh.list("processed")).toEqual([converted]);
    expect(await fresh.atomicConvert!("a", { to, title: "original" })).toEqual(converted);
    expect(t.writes()).toEqual(["POST /capture/a/triage"]);
    await expect(fresh.restore(["a"])).rejects.toMatchObject({ code: "unsupported" });
    await expect(fresh.atomicConvert!("a", { to: to === "task" ? "note" : "task", title: "other" })).rejects.toMatchObject({ code: "unsupported" });
    expect(t.writes()).toHaveLength(1);
  });

  it("does not blindly replay a conversion on conflict; a new explicit intent uses the refreshed revision and a new key", async () => {
    const t = setup(); t.seed("a"); t.state.stale = true;
    await expect(t.inbox.atomicConvert!("a", { to: "task", title: "text" })).rejects.toBeDefined();
    expect(t.writes()).toEqual(["POST /capture/a/triage"]);
    expect(t.items[0].state).toBe("INBOX");
    await t.inbox.atomicConvert!("a", { to: "task", title: "text" });
    const posts = t.calls.filter(c => c.method === "POST");
    expect(posts[1].key).not.toBe(posts[0].key);
    expect(posts[1].ifMatch).toBe('"2"');
  });

  it("refuses nonexistent triage destinations before archiving or creating anything", async () => {
    const t = setup(); t.seed("a");
    for (const to of ["event", "reminder"] as const) await expect(t.inbox.process("a", { to })).rejects.toMatchObject({ code: "unsupported" });
    expect(t.calls).toEqual([]);
    expect(t.items[0].state).toBe("INBOX");
  });
  it("refuses a stale source shown by the UI before creating a target", async () => {
    const t = setup(); t.seed('a', { text: 'edited in another tab' });
    await expect(t.inbox.atomicConvert!('a', { to: 'task', title: 'old', sourceText: 'old source' })).rejects.toMatchObject({ code: 'conflict' });
    expect(t.writes()).toEqual([]);
  });
});
