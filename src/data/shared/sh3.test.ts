import { describe, expect, it } from "vitest";
import { createApiMessaging } from "../api/api-messaging-repository";
import { err, fakeApi, json, type FakeCall } from "../api/test-support";
import { MessagingError } from "../messaging-repositories";

/*
 * Contract fakes for the SH-3 adapters: request shape (method, path, If-Match, Idempotency-Key, body), the
 * "fresh read → conditional write → readback" rule and the refusal mapping. Not live evidence.
 */

const CV = "c1";
const USER = { id: "u1", name: "Mehran Raeeszade" };
const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
const member = (over: Record<string, unknown>) => ({ displayName: "x", id: "mb", conversationId: CV, actorId: "a", role: "MEMBER", state: "ACTIVE", generation: 1, revision: 1, historyAfter: "0", joinedAt: iso(10), ...over });
const code = (promise: Promise<unknown>) => promise.then(() => "ok", (error: unknown) => (error instanceof MessagingError ? `${error.code}:${error.message}` : String(error)));

function sh3Of(handle: (call: FakeCall, parts: string[]) => Response) {
  const api = fakeApi(handle);
  const shared = createApiMessaging(api.client, USER).shared;
  if (!shared) throw new Error("live adapter has no shared repository");
  return { api, sh3: shared.sh3 };
}

describe("SH-3 members: role change", () => {
  const roster = { value: [member({ id: "mb1", actorId: "a1", role: "ADMIN", revision: 4, displayName: "Mehran" }), member({ id: "mb2", actorId: "a2", revision: 2, displayName: "Sara" })] };
  const handle = (extra: (call: FakeCall) => Response | null = () => null) => (call: FakeCall, parts: string[]) => {
    const answer = extra(call);
    if (answer) return answer;
    const tail = parts.slice(2).join("/");
    if (tail === "members" && call.method === "GET") return json({ items: roster.value, nextCursor: null });
    if (tail === "access/me") return json({ accessId: "mb1", actorId: "a1", role: "ADMIN", generation: 1, capabilities: ["membership.manage"] });
    if (tail === "members/mb2" && call.method === "PATCH") {
      roster.value = roster.value.map((row) => (row.id === "mb2" ? { ...row, role: call.body.role as string, revision: row.revision + 1 } : row));
      return json(roster.value[1]);
    }
    return err(404);
  };

  it("lists active members with member id, role and revision; marks me", async () => {
    const { sh3 } = sh3Of(handle());
    expect(await sh3.members.list(CV)).toEqual([
      { memberId: "mb1", actorId: "a1", name: "Mehran", role: "admin", revision: 4, you: true },
      { memberId: "mb2", actorId: "a2", name: "Sara", role: "member", revision: 2, you: false },
    ]);
  });

  it("PATCH carries If-Match = the member's CURRENT revision and the role; the answer is a readback", async () => {
    const { api, sh3 } = sh3Of(handle());
    const saved = await sh3.members.setRole(CV, "mb2", "admin");
    expect(api.calls.filter((call) => call.method === "PATCH").map((call) => [call.path, call.ifMatch, call.body])).toEqual([[`/conversations/${CV}/members/mb2`, '"2"', { role: "ADMIN" }]]);
    expect(saved).toMatchObject({ memberId: "mb2", role: "admin", revision: 3 });
    // read first, write once, read back
    expect(api.calls.map((call) => call.method)).toEqual(["GET", "GET", "PATCH", "GET", "GET"]);
  });

  it("a 409 is re-read and retried exactly once; a second 409 is reported", async () => {
    roster.value = roster.value.map((row) => (row.id === "mb2" ? { ...row, role: "MEMBER", revision: 2 } : row));
    let first = true;
    const { api, sh3 } = sh3Of(handle((call) => (call.method === "PATCH" && first ? ((first = false), err(409, "REVISION_CONFLICT")) : null)));
    await sh3.members.setRole(CV, "mb2", "admin");
    expect(api.calls.filter((call) => call.method === "PATCH")).toHaveLength(2);
    const always = sh3Of(handle((call) => (call.method === "PATCH" ? err(409) : null)));
    expect(await code(always.sh3.members.setRole(CV, "mb2", "member"))).toBe("invalid:Changed elsewhere");
    expect(always.api.calls.filter((call) => call.method === "PATCH")).toHaveLength(2);
  });

  it("server refusals: non-admin 403, unknown member 404, removed member is not changed", async () => {
    const denied = sh3Of(handle((call) => (call.method === "PATCH" ? err(403) : null)));
    expect(await code(denied.sh3.members.setRole(CV, "mb2", "admin"))).toBe("forbidden:forbidden");
    const missing = sh3Of(handle());
    expect(await code(missing.sh3.members.setRole(CV, "nope", "admin"))).toBe("not-found:not-found");
    roster.value = roster.value.map((row) => (row.id === "mb2" ? { ...row, state: "REVOKED" } : row));
    const removed = sh3Of(handle());
    expect(await code(removed.sh3.members.setRole(CV, "mb2", "admin"))).toBe("invalid:Changed elsewhere");
    expect(removed.api.writes()).toEqual([]);
    expect((await removed.sh3.members.list(CV)).map((row) => row.memberId)).toEqual(["mb1"]);
  });
});

describe("SH-3 receipts", () => {
  const state = { share: false, revision: 1 };
  const handle = (call: FakeCall, parts: string[]) => {
    const tail = parts.slice(2).join("/");
    if (tail === "progress") return json({ deliveredThrough: "2", readThrough: "1", shareReceipts: state.share, revision: state.revision });
    if (tail === "receipt-settings" && call.method === "PATCH") {
      state.share = call.body.shareReceipts as boolean;
      state.revision += 1;
      return json({ deliveredThrough: "2", readThrough: "1", shareReceipts: state.share, revision: state.revision });
    }
    if (tail === "messages/m1/receipts") return json(state.share ? { messageId: "m1", sharing: true, deliveredCount: 2, readCount: 1 } : { messageId: "m1", sharing: false, deliveredCount: null, readCount: null });
    if (tail === "messages/theirs/receipts") return err(403);
    return err(404);
  };

  it("setSharing: PATCH receipt-settings with If-Match (progress revision) + Idempotency-Key, then reads the saved state", async () => {
    const { api, sh3 } = sh3Of(handle);
    expect(await sh3.receipts.preference(CV)).toEqual({ shareReceipts: false, revision: 1 });
    const saved = await sh3.receipts.setSharing(CV, true);
    const patch = api.calls.find((call) => call.method === "PATCH")!;
    expect([patch.path, patch.ifMatch, patch.body]).toEqual([`/conversations/${CV}/receipt-settings`, '"1"', { shareReceipts: true }]);
    expect(patch.key).toMatch(/\S/);
    expect(saved).toEqual({ shareReceipts: true, revision: 2 });
  });

  it("detail returns the server's counts as served; with sharing off every count is null (nothing invented)", async () => {
    state.share = false;
    const { sh3 } = sh3Of(handle);
    expect(await sh3.receipts.detail(CV, "m1")).toEqual({ sharing: false, deliveredCount: null, readCount: null });
    state.share = true;
    expect(await sh3.receipts.detail(CV, "m1")).toEqual({ sharing: true, deliveredCount: 2, readCount: 1 });
    expect(await code(sh3.receipts.detail(CV, "theirs"))).toBe("forbidden:forbidden");
  });

  it("a DM contact refusal reads as contact-unavailable", async () => {
    const { sh3 } = sh3Of((call, parts) => (call.method === "PATCH" ? err(403, "CONTACT_UNAVAILABLE") : handle(call, parts)));
    expect(await code(sh3.receipts.setSharing(CV, true))).toBe("forbidden:contact-unavailable");
  });
});

describe("SH-3 notification settings", () => {
  const settings = { mode: "ALL", quietStart: null as string | null, quietEnd: null as string | null, mentionQuiet: false, revision: 7 };
  const handle = (call: FakeCall, parts: string[]) => {
    const tail = parts.join("/");
    if (tail === `conversations/${CV}/notification-settings`) {
      if (call.method === "PATCH") Object.assign(settings, call.body, { revision: settings.revision + 1 });
      return json(settings);
    }
    return err(404);
  };

  it("PATCH sends the whole setting with If-Match = current revision and a key; the form is the readback", async () => {
    const { api, sh3 } = sh3Of(handle);
    const saved = await sh3.notifications.setConversation(CV, { mode: "mentions", quietStart: "22:00", quietEnd: "07:00", mentionQuiet: true });
    const patch = api.calls.find((call) => call.method === "PATCH")!;
    expect([patch.ifMatch, patch.body]).toEqual(['"7"', { mode: "MENTIONS_ONLY", quietStart: "22:00", quietEnd: "07:00", mentionQuiet: true }]);
    expect(patch.key).toMatch(/\S/);
    expect(saved).toEqual({ mode: "mentions", quietStart: "22:00", quietEnd: "07:00", mentionQuiet: true, revision: 8 });
    expect((await sh3.notifications.conversation(CV)).mode).toBe("mentions");
  });

  it("a revoked / removed member is refused (404 / 403) and nothing is faked", async () => {
    const gone = sh3Of(() => err(404));
    expect(await code(gone.sh3.notifications.conversation(CV))).toBe("not-found:not-found");
    expect(await code(gone.sh3.notifications.setConversation(CV, { mode: "all", quietStart: null, quietEnd: null, mentionQuiet: false }))).toBe("not-found:not-found");
  });
});

describe("SH-3 global messaging notification settings", () => {
  const state = { enabled: false, revision: 3, serverAvailable: false, globalWebPush: false };
  const handle = (call: FakeCall, parts: string[]) => {
    if (parts.join("/") !== "messaging-notifications/settings") return err(404);
    if (call.method === "PATCH") {
      if (call.body.enabled && !state.serverAvailable) return err(400, "PUSH_UNAVAILABLE");
      state.enabled = call.body.enabled as boolean;
      state.revision += 1;
    }
    return json(state);
  };

  it("reads the actual state (push unavailable) and never claims more", async () => {
    const { sh3 } = sh3Of(handle);
    expect(await sh3.notifications.global()).toEqual({ enabled: false, revision: 3, serverAvailable: false, globalWebPush: false });
  });

  it("PATCH carries If-Match + Idempotency-Key + {enabled}; enabling while push is unavailable is refused with its reason", async () => {
    const { api, sh3 } = sh3Of(handle);
    expect(await code(sh3.notifications.setGlobal(true))).toBe("unavailable:push-unavailable");
    const patch = api.calls.find((call) => call.method === "PATCH")!;
    expect([patch.ifMatch, patch.body]).toEqual(['"3"', { enabled: true }]);
    expect(patch.key).toMatch(/\S/);
    expect(state.enabled).toBe(false);
  });

  it("turning it off is saved and read back; a 409 is retried once with a fresh revision", async () => {
    state.enabled = true;
    let first = true;
    const { api, sh3 } = sh3Of((call, parts) => (call.method === "PATCH" && first ? ((first = false), err(409)) : handle(call, parts)));
    const saved = await sh3.notifications.setGlobal(false);
    expect(saved.enabled).toBe(false);
    expect(api.calls.filter((call) => call.method === "PATCH")).toHaveLength(2);
  });

  it("429 reads as rate-limited", async () => {
    const { sh3 } = sh3Of((call) => (call.method === "PATCH" ? err(429) : json(state)));
    expect(await code(sh3.notifications.setGlobal(false))).toBe("unavailable:rate-limited");
  });
});

describe("SH-3 notice delivery records", () => {
  it("maps exactly the served rows; an empty list stays empty", async () => {
    const rows = [{ id: "d1", state: "FAILED", attempts: 3, notBefore: iso(1), code: "PUSH_DISABLED" }];
    const { api, sh3 } = sh3Of((_call, parts) => (parts[1] === "n1" ? json({ items: rows }) : parts[1] === "n2" ? json({ items: [] }) : err(404)));
    expect(await sh3.notifications.deliveries("n1")).toEqual([{ id: "d1", state: "FAILED", attempts: 3, notBefore: rows[0].notBefore, code: "PUSH_DISABLED" }]);
    expect(await sh3.notifications.deliveries("n2")).toEqual([]);
    expect(api.calls.map((call) => [call.method, call.path])).toEqual([
      ["GET", "/messaging-notifications/n1/deliveries"],
      ["GET", "/messaging-notifications/n2/deliveries"],
    ]);
    expect(api.writes()).toEqual([]);
  });

  it("another user's notice is not found (404), never an empty success", async () => {
    const { sh3 } = sh3Of(() => err(404));
    expect(await code(sh3.notifications.deliveries("other"))).toBe("not-found:not-found");
  });
});
