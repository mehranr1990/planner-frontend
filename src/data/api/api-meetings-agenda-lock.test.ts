import { describe, expect, it } from "vitest";
import { createApiMessaging } from "./api-messaging-repository";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* P08 correction 6: agenda add vs locked minutes (IN_REVIEW / APPROVED / FINAL → AGENDA_LOCKED 409 on planned minutes). */

const USER = { id: "u1", name: "Mehran Raeeszade" };
const M1 = "11111111-1111-4111-8111-111111111111";
const OP = "22222222-2222-4222-8222-222222222222";
const at = new Date(Date.now() + 86_400_000).toISOString();
const page = (items: unknown[]) => json({ items, nextCursor: null, hasMore: false });
const version = (state: string) => ({ id: "v1", meetingId: M1, number: 1, state, minutes: "x", revision: 1, createdAt: at });

function api(opts: { versionState?: string; detailsConflict?: boolean; storedMinutes?: number }) {
  let lockedNow = Boolean(opts.versionState);
  return fakeApi((call: FakeCall, parts) => {
    if (parts[0] !== "meetings") return err(404);
    const tail = parts.slice(2).join("/");
    if (tail === "versions") return page(lockedNow ? [version(opts.versionState ?? "FINAL")] : []);
    if (tail === "agenda" && call.method === "POST") return json({ id: String(call.body.id), meetingId: M1, memberId: "mm1", text: call.body.text, state: "PROPOSED", revision: 1, createdAt: at }, 201);
    const [, entryId, leaf] = parts.slice(2);
    if (leaf === undefined && call.method === "PATCH") return json({ id: entryId, meetingId: M1, memberId: "mm1", text: "x", state: "ACCEPTED", revision: 2, createdAt: at });
    if (leaf === "details" && call.method === "GET" && opts.storedMinutes !== undefined) return json({ id: entryId, meetingId: M1, revision: 3, plannedMinutes: opts.storedMinutes, completed: false, completedAt: null, notes: "", updatedByMemberId: null, updatedAt: null }, 200, '"3"');
    if (leaf === "details" && call.method === "PATCH") {
      if (opts.detailsConflict) {
        lockedNow = true;
        opts.versionState = "FINAL";
        return err(409);
      }
      return json({ id: entryId, meetingId: M1, revision: 3, plannedMinutes: call.body.plannedMinutes, completed: false, completedAt: null, notes: "", updatedByMemberId: null, updatedAt: null });
    }
    return err(404);
  });
}
const repo = (fake: ReturnType<typeof api>) => createApiMessaging(fake.client, USER).meetings;

describe("agenda add with locked minutes", () => {
  it.each(["IN_REVIEW", "APPROVED", "FINAL"])("%s minutes: the entry is added, the planned-minutes PATCH is never sent, the outcome says locked", async (state) => {
    const fake = api({ versionState: state });
    const result = await repo(fake).addAgenda(M1, "Budget", 20, OP);
    expect(result).toEqual({ minutes: "locked" });
    expect(fake.writes()).toEqual([`POST /meetings/${M1}/agenda`, `PATCH /meetings/${M1}/agenda/${OP}`]);
  });

  it("draft minutes: planned minutes are stored and reported as applied", async () => {
    const fake = api({ versionState: "DRAFT" });
    expect(await repo(fake).addAgenda(M1, "Budget", 20, OP)).toEqual({ minutes: "applied" });
    expect(fake.writes()).toHaveLength(3);
  });

  it("a replay of an operation whose minutes were already stored writes nothing more (no stale If-Match) and reports applied", async () => {
    const fake = api({ versionState: "DRAFT", storedMinutes: 20 });
    expect(await repo(fake).addAgenda(M1, "Budget", 20, OP)).toEqual({ minutes: "applied" });
    expect(fake.writes().some((write) => write.endsWith("/details"))).toBe(false);
    const stale = api({ versionState: "DRAFT", storedMinutes: 5 });
    await repo(stale).addAgenda(M1, "Budget", 20, OP);
    expect(stale.calls.find((call) => call.method === "PATCH" && call.path.endsWith("/details"))!.ifMatch).toBe('"3"');
  });

  it("no minutes requested: only the entry is created", async () => {
    const fake = api({ versionState: "FINAL" });
    expect(await repo(fake).addAgenda(M1, "Budget", 0, OP)).toEqual({ minutes: "none" });
  });

  it("locked between the check and the write (409): reported as locked, not as success and not thrown", async () => {
    const fake = api({ detailsConflict: true });
    expect(await repo(fake).addAgenda(M1, "Budget", 15, OP)).toEqual({ minutes: "locked" });
  });

  it("a 409 that is not a lock is surfaced", async () => {
    const fake = fakeApi((call: FakeCall, parts) => {
      const tail = parts.slice(2).join("/");
      if (tail === "versions") return page([]);
      if (tail === "agenda") return json({ id: String(call.body.id), meetingId: M1, memberId: "mm1", text: "x", state: "ACCEPTED", revision: 1, createdAt: at }, 201);
      return err(409);
    });
    await expect(repo(fake as ReturnType<typeof api>).addAgenda(M1, "Budget", 15, OP)).rejects.toBeTruthy();
  });

  it("retry with the same operation id reuses the entry id and every Idempotency-Key; a new operation gets new ones", async () => {
    const first = api({ versionState: "DRAFT" });
    await repo(first).addAgenda(M1, "Budget", 20, OP);
    const retry = api({ versionState: "DRAFT" });
    await repo(retry).addAgenda(M1, "Budget", 20, OP);
    const keys = (fake: typeof first) => fake.calls.filter((call) => call.method !== "GET").map((call) => call.key);
    expect(keys(retry)).toEqual(keys(first));
    expect(first.calls.find((call) => call.method === "POST")!.body.id).toBe(OP);
    const other = api({ versionState: "DRAFT" });
    await repo(other).addAgenda(M1, "Budget", 20, "33333333-3333-4333-8333-333333333333");
    expect(keys(other)).not.toEqual(keys(first));
  });
});

describe("minutes linkTask (8c)", () => {
  it("one stable Idempotency-Key per (meeting, action, task): a retry replays, a different task is a different operation", async () => {
    const fake = fakeApi((call: FakeCall) => (call.method === "POST" ? json({ id: "l1", actionId: "a1", personal: true, task: null }, 201) : err(404)));
    const minutes = createApiMessaging(fake.client, USER).minutes;
    const task = { id: "t1", href: "/x", workspace: { kind: "personal" as const, workspaceId: null, name: "" } };
    await minutes.linkTask(M1, "a1", task);
    await minutes.linkTask(M1, "a1", task);
    await minutes.linkTask(M1, "a1", { ...task, id: "t2" });
    const keys = fake.calls.map((call) => call.key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(fake.calls[0]!.body).toEqual({ taskId: "t1" });
  });
});
