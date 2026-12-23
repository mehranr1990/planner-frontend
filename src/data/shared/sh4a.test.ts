import { describe, expect, it } from "vitest";
import { typedAs } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import { err, fakeApi, json, type FakeCall } from "../api/test-support";
import type { SharedContext } from "./context";
import { createApiSh4a, Sh4aError } from "./sh4a";

/* Request shape of the SH-4a adapter against contract fakes: method, path, If-Match, Idempotency-Key, body. */

const M = "11111111-1111-4111-8111-111111111111";
const meeting = (over: Record<string, unknown> = {}) => ({
  id: M,
  kind: "PROJECT",
  sourceId: "p1",
  legacyTeamMeetingId: null,
  event: { id: "e", title: "Weekly", description: null, schedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: "2026-12-24T09:00", localEnd: "2026-12-24T10:00", startAt: null, endAt: null } },
  externalUrl: null,
  state: "ACTIVE",
  revision: 7,
  createdAt: "2026-12-23T00:00:00.000Z",
  role: "ORGANIZER",
  currentFinalVersionId: null,
  ...over,
});

function setup(handle: (call: FakeCall, parts: string[]) => Response) {
  const fake = fakeApi(handle);
  const context = { api: typedAs<paths>(fake.client), work: { roster: async () => ({ me: "a1", members: [] }) } } as unknown as SharedContext;
  return { fake, repo: createApiSh4a(context) };
}

const file = { id: "f1", filename: "a.txt", mimeType: "text/plain", status: "INITIATED", expectedSize: 3, actualSize: null, sha256: null, revision: 1, createdAt: "2026-12-23T00:00:00.000Z", uploadExpiresAt: "2026-12-24T00:00:00.000Z", shared: false };

describe("SH-4a adapter request shapes", () => {
  it("PUT busy-visibility sends If-Match from the given revision and the visibility body", async () => {
    const { fake, repo } = setup(() => json({ meetingId: M, visibility: "SOURCE", revision: 2 }));
    expect(await repo.setBusyVisibility(M, "SOURCE", 1)).toEqual({ visibility: "SOURCE", revision: 2 });
    expect(fake.calls[0]).toMatchObject({ method: "PUT", path: `/meetings/${M}/busy-visibility`, ifMatch: '"1"', body: { visibility: "SOURCE" } });
  });

  it("GET meeting-busy sends source params and keeps only schedule facts (no text fields)", async () => {
    const { fake, repo } = setup(() =>
      json({
        items: [
          { schedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: "x", localEnd: "y", startAt: "2026-12-24T05:30:00.000Z", endAt: "2026-12-24T06:30:00.000Z" }, recurrence: null },
          { schedule: { kind: "ALL_DAY", timezone: "Asia/Tehran", startDate: "2026-12-25", endDate: "2026-12-25", startAt: null, endAt: null }, recurrence: null },
        ],
      }),
    );
    const blocks = await repo.busy({ kind: "project", workspaceId: "p1", name: "P" });
    expect(fake.calls[0]).toMatchObject({ method: "GET", path: "/meeting-busy", query: { sourceKind: "PROJECT", sourceId: "p1" } });
    expect(blocks.map((b) => b.kind)).toEqual(["TIMED", "ALL_DAY"]);
    expect(Object.keys(blocks[0]!).sort()).toEqual(["end", "kind", "recurring", "start", "timezone"]);
    expect(await repo.busy({ kind: "personal", workspaceId: null, name: "" })).toEqual([]);
  });

  it("PATCH reschedule: fresh If-Match, Idempotency-Key and the meeting's own timezone; cancel sends state", async () => {
    const { fake, repo } = setup((call) => (call.method === "GET" ? json(meeting()) : json(meeting({ revision: 8 }))));
    await repo.reschedule(M, { date: "2026-12-25", start: "14:00", end: "15:30" });
    const patch = fake.calls.find((c) => c.method === "PATCH")!;
    expect(patch).toMatchObject({ path: `/meetings/${M}`, ifMatch: '"7"', body: { event: { schedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: "2026-12-25T14:00", localEnd: "2026-12-25T15:30" } } } });
    expect(patch.key).toBeTruthy();
    await repo.cancel(M);
    expect(fake.calls.filter((c) => c.method === "PATCH")[1]).toMatchObject({ ifMatch: '"7"', body: { state: "CANCELED" } });
  });

  it("reschedule refuses end <= start before any write", async () => {
    const { fake, repo } = setup(() => json(meeting()));
    await expect(repo.reschedule(M, { date: "2026-12-25", start: "15:00", end: "15:00" })).rejects.toMatchObject({ status: 422, reason: "END_BEFORE_START" });
    expect(fake.writes()).toEqual([]);
  });

  it("invite: If-Match = meeting revision, id = Idempotency-Key = attempt; a replay repeats the original If-Match", async () => {
    let revision = 7;
    const { fake, repo } = setup((call) =>
      call.method === "GET" ? json(meeting({ revision })) : json({ notification: {}, id: "i1", meetingId: M, title: "t", schedule: {}, state: "PENDING", revision: 1, expiresAt: "2026-12-30T00:00:00.000Z" }, 201),
    );
    await repo.invite(M, "actor-2", "att-1");
    revision = 8;
    await repo.invite(M, "actor-2", "att-1");
    const posts = fake.calls.filter((c) => c.method === "POST");
    expect(posts[0]).toMatchObject({ path: `/meetings/${M}/invitations`, ifMatch: '"7"', key: "att-1", body: { id: "att-1", actorId: "actor-2" } });
    expect(posts[1]!.ifMatch).toBe('"7"');
  });

  it("revoke and remove use the row's own revision and an Idempotency-Key", async () => {
    const { fake, repo } = setup(() => json({ revoked: true }, 201));
    await repo.revokeInvitation(M, { id: "inv1", revision: 3 });
    await repo.removeMember(M, { memberId: "mem1", revision: 5 });
    expect(fake.calls[0]).toMatchObject({ method: "POST", path: `/meetings/${M}/invitations/inv1/revoke`, ifMatch: '"3"' });
    expect(fake.calls[1]).toMatchObject({ method: "POST", path: `/meetings/${M}/members/mem1/remove`, ifMatch: '"5"' });
    expect(fake.calls[0]!.key).toBeTruthy();
    expect(fake.calls[1]!.key).toBeTruthy();
  });

  it("organiser invitations resolve names from the roster and keep the derived EXPIRED state", async () => {
    const { repo } = setup((_call, parts) => {
      if (parts.at(-1) === "invitations") return json({ items: [{ id: "i1", meetingId: M, title: "t", schedule: {}, state: "EXPIRED", revision: 2, expiresAt: "2026-12-20T00:00:00.000Z", recipientActorId: "a2", acceptedMemberId: null }], nextCursor: null, hasMore: false });
      if (parts.at(-1) === "members") return json({ items: [{ id: "m2", actorId: "a2", displayName: "Sara", role: "PARTICIPANT", state: "ACTIVE", rsvp: "ACCEPTED", generation: 1, revision: 1 }], nextCursor: null, hasMore: false });
      return json(meeting());
    });
    expect((await repo.invitations(M))[0]).toMatchObject({ state: "EXPIRED", recipientName: "Sara" });
  });

  it("upload: local limits first, then create with Idempotency-Key; completion 403 stays blocked, never READY", async () => {
    const { fake, repo } = setup((call) => (call.path.endsWith("/complete") ? err(403, "FORBIDDEN") : json(file, 201)));
    await expect(repo.upload(M, { name: "x.exe", blob: new Blob(["x"], { type: "application/x-msdownload" }) }, "a")).rejects.toBeInstanceOf(Sh4aError);
    await expect(repo.upload(M, { name: "e.txt", blob: new Blob([], { type: "text/plain" }) }, "a")).rejects.toMatchObject({ status: 413 });
    expect(fake.writes()).toEqual([]);
    const result = await repo.upload(M, { name: "a.txt", blob: new Blob(["abc"], { type: "text/plain" }) }, "att");
    expect(result).toMatchObject({ outcome: "blocked", refusal: 403, file: { status: "INITIATED" } });
    expect(fake.calls[0]).toMatchObject({ method: "POST", path: `/meetings/${M}/attachments`, key: "att", body: { id: "att", filename: "a.txt", mimeType: "text/plain", expectedSize: 3 } });
  });

  it("8d / 7: a retry of the same attempt reuses the id and Idempotency-Key; over 10 MiB is refused locally (the server limit)", async () => {
    const { fake, repo } = setup((call) => (call.path.endsWith("/complete") ? err(403, "FORBIDDEN") : json(file, 201)));
    const blob = () => new Blob(["abc"], { type: "text/plain" });
    await repo.upload(M, { name: "a.txt", blob: blob() }, "same");
    await repo.upload(M, { name: "a.txt", blob: blob() }, "same");
    const creates = fake.calls.filter((call) => call.path.endsWith("/attachments"));
    expect([creates[1]!.key, creates[1]!.body.id]).toEqual([creates[0]!.key, creates[0]!.body.id]);
    const before = fake.calls.length;
    await expect(repo.upload(M, { name: "big.txt", blob: { size: 10 * 1024 * 1024 + 1, type: "text/plain" } as Blob }, "big")).rejects.toMatchObject({ status: 413 });
    expect(fake.calls.length).toBe(before);
  });

  it("creation refused by the scanner policy surfaces its reason", async () => {
    const { repo } = setup(() => json({ error: { code: "FORBIDDEN", message: "x", requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4", details: [{ code: "UNSCANNED_FILES_BLOCKED" }] } }, 403));
    await expect(repo.upload(M, { name: "a.txt", blob: new Blob(["abc"], { type: "text/plain" }) }, "att")).rejects.toMatchObject({ status: 403, reason: "UNSCANNED_FILES_BLOCKED" });
  });

  it("share: If-Match = the attachment revision + Idempotency-Key", async () => {
    const { fake, repo } = setup(() => json({ ...file, status: "READY", shared: true }, 201));
    expect((await repo.share(M, { id: "f1", revision: 2 })).shared).toBe(true);
    expect(fake.calls[0]).toMatchObject({ method: "POST", path: `/meetings/${M}/attachments/f1/share`, ifMatch: '"2"' });
    expect(fake.calls[0]!.key).toBeTruthy();
  });

  it("maps HTTP refusals to Sh4aError with the status", async () => {
    const { repo } = setup(() => err(409, "CONFLICT"));
    await expect(repo.revokeInvitation(M, { id: "i", revision: 1 })).rejects.toMatchObject({ status: 409 });
  });

  it("control() takes the busy-visibility setting and revision from access/me (never guessed); absent when not served", async () => {
    const access = (busyVisibility?: { visibility: "NONE" | "SOURCE"; revision: number }) => ({ actorId: "a1", memberId: "mm1", role: "ORGANIZER", capabilities: ["meeting.manage"], ...(busyVisibility ? { busyVisibility } : {}) });
    const served = setup((call) => (call.path.endsWith("/access/me") ? json(access({ visibility: "SOURCE", revision: 4 })) : json(meeting())));
    expect((await served.repo.control(M))?.busy).toEqual({ visibility: "SOURCE", revision: 4 });
    const absent = setup((call) => (call.path.endsWith("/access/me") ? json(access()) : json(meeting())));
    expect((await absent.repo.control(M))?.busy).toBeNull();
  });

  it("a duplicate pending invitation (409 INVITATION_ALREADY_PENDING) keeps its stable reason", async () => {
    const { repo } = setup(() => json({ error: { code: "CONFLICT", message: "x", details: [{ path: "", code: "INVITATION_ALREADY_PENDING" }], requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4" } }, 409));
    await expect(repo.invite(M, "a2", "attempt-1")).rejects.toMatchObject({ status: 409, reason: "INVITATION_ALREADY_PENDING" });
  });
});
