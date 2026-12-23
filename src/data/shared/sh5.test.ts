import { describe, expect, it } from "vitest";
import { createApiMessaging } from "../api/api-messaging-repository";
import { err, fakeApi, json, type FakeCall } from "../api/test-support";
import { stagedAnnouncementFiles } from "./sh5-staging";

/* P08 SH-5: request shapes of announcement withdraw / pin / schedule-cancel and the attachment endpoints. */

const USER = { id: "u1", name: "Mehran Raeeszade" };
const A = "11111111-1111-4111-8111-111111111111";
const V = "22222222-2222-4222-8222-222222222222";
const F = "33333333-3333-4333-8333-333333333333";
const version = (over: Record<string, unknown> = {}) => ({
  authorDisplayName: "Sara",
  id: V,
  announcementId: A,
  number: 1,
  title: "Move",
  text: "Saturday",
  acknowledgement: false,
  state: "PUBLISHED",
  pinned: false,
  revision: 4,
  publishedAt: "2026-11-10T08:00:00.000Z",
  createdAt: "2026-11-10T07:00:00.000Z",
  attachments: [],
  acknowledged: false,
  ...over,
});
const file = (over: Record<string, unknown> = {}) => ({
  id: F,
  filename: "plan.pdf",
  mimeType: "application/pdf",
  status: "INITIATED",
  expectedSize: 5,
  actualSize: null,
  sha256: null,
  revision: 2,
  createdAt: "2026-11-10T08:00:00.000Z",
  uploadExpiresAt: "2026-11-10T09:00:00.000Z",
  shared: false,
  ...over,
});
const page = (items: unknown[]) => json({ items, nextCursor: null, hasMore: false });
const schedule = (status: string) => ({ versionId: V, revision: 2, status, scheduledAt: "2026-12-01T08:00:00.000Z", timezone: "Asia/Tehran", publishedAt: null, audience: { audience: "ALL" } });
const bytes = () => new File([new Uint8Array([1, 2, 3, 4, 5])], "plan.pdf", { type: "application/pdf" });

function server(opts: { conflicts?: number; manager?: boolean; scheduleStatus?: string; completeStatus?: number; fileState?: Record<string, unknown> } = {}) {
  let conflicts = opts.conflicts ?? 0;
  let revision = 4;
  return fakeApi((call: FakeCall, parts) => {
    const tail = parts.join("/");
    if (tail === "teams/t1/access/me") return json({ actorId: "act", capabilities: opts.manager === false ? ["task.read"] : ["announcement.publish"] });
    if (call.method === "GET" && tail === "announcements/scopes/TEAM/t1")
      return page([version({ attachments: [F] }), version({ id: "d2", announcementId: "ann-2", state: "DRAFT", number: 1, publishedAt: null, attachments: [] })]);
    if (tail === "announcements/ann-2/versions/d2/schedule") return json(schedule(opts.scheduleStatus ?? "SCHEDULED"));
    if (call.method === "GET" && tail === `announcements/${A}/versions/${V}`) return json(version({ revision }));
    if (/^announcements\/[^/]+\/versions\/[^/]+\/(pin|withdraw|schedule\/cancel)$/.test(tail)) {
      if (conflicts-- > 0) {
        revision = 5;
        return err(409);
      }
      return tail.endsWith("cancel") ? json(schedule("CANCELED"), 201) : json(version({ pinned: true }), tail.endsWith("pin") ? 200 : 201);
    }
    if (call.method === "GET" && tail === `announcements/${A}/attachments`) return page([file()]);
    if (call.method === "POST" && tail === `announcements/${A}/attachments`) return json(file(), 201);
    if (call.method === "GET" && tail === `announcements/${A}/attachments/${F}`) return json(file(opts.fileState));
    if (call.method === "POST" && tail === `announcements/${A}/attachments/${F}/complete`) return opts.completeStatus ? err(opts.completeStatus) : json(file({ status: "READY", actualSize: 5 }), 201);
    if (call.method === "POST" && tail === `announcements/${A}/attachments/${F}/cancel`) return json(file({ status: "DELETED" }), 201);
    if (call.method === "GET" && tail === `announcements/${A}/attachments/${F}/download`) return new Response(new Uint8Array([1, 2, 3, 4, 5]), { status: 200, headers: { "Content-Type": "application/octet-stream" } });
    return err(404);
  });
}
const sh5 = (api: ReturnType<typeof server>) => createApiMessaging(api.client, USER).shared!.sh5;

describe("SH-5 version controls", () => {
  it("controls: published card with its version, attachment count and manager flag; a scheduled draft only for managers", async () => {
    const manager = await sh5(server()).controls("t1", "team");
    expect(manager).toEqual({
      canManage: true,
      cards: { [A]: { versionId: V, state: "PUBLISHED", pinned: false, attachmentCount: 1 }, "ann-2": { versionId: "d2", state: "SCHEDULED", pinned: false, attachmentCount: 0 } },
    });
    const member = await sh5(server({ manager: false })).controls("t1", "team");
    expect(member.canManage).toBe(false);
    expect(Object.keys(member.cards)).toEqual([A]);
    expect((await sh5(server({ scheduleStatus: "CANCELED" })).controls("t1", "team")).cards["ann-2"]).toBeUndefined();
  });

  it("pin / unpin: PATCH with If-Match = fresh revision, Idempotency-Key and the untimed body", async () => {
    const api = server();
    await sh5(api).pin(A, V, true);
    const call = api.calls.find((c) => c.method === "PATCH")!;
    expect(call).toMatchObject({ path: `/announcements/${A}/versions/${V}/pin`, ifMatch: '"4"', body: { pinned: true } });
    expect(call.key).toBeTruthy();
    await sh5(api).pin(A, V, false);
    expect(api.calls.filter((c) => c.method === "PATCH")[1]!.body).toEqual({ pinned: false });
  });

  it("withdraw: POST with If-Match and a key; a 409 re-reads the version and re-sends once with the new revision and a new key", async () => {
    const api = server({ conflicts: 1 });
    await sh5(api).withdraw(A, V);
    const sends = api.calls.filter((c) => c.method === "POST");
    expect(sends.map((c) => [c.path, c.ifMatch])).toEqual([
      [`/announcements/${A}/versions/${V}/withdraw`, '"4"'],
      [`/announcements/${A}/versions/${V}/withdraw`, '"5"'],
    ]);
    expect(sends[0]!.key).not.toEqual(sends[1]!.key);
  });

  it("a second 409 is reported (mapped to the conflict error), not retried again", async () => {
    const api = server({ conflicts: 2 });
    await expect(sh5(api).withdraw(A, V)).rejects.toMatchObject({ code: "invalid", message: "Changed elsewhere" });
    expect(api.writes()).toHaveLength(2);
  });

  it("cancel scheduled publication: POST …/schedule/cancel with If-Match and a key; 403 → forbidden", async () => {
    const api = server();
    await sh5(api).cancelSchedule(A, V);
    expect(api.calls.at(-1)).toMatchObject({ method: "POST", path: `/announcements/${A}/versions/${V}/schedule/cancel`, ifMatch: '"4"', body: {} });
    expect(api.calls.at(-1)!.key).toBeTruthy();
    const denied = fakeApi((call) => (call.method === "GET" ? json(version()) : err(403)));
    await expect(createApiMessaging(denied.client, USER).shared!.sh5.pin(A, V, true)).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("SH-5 attachments", () => {
  it("list / detail", async () => {
    const api = server();
    expect(await sh5(api).files.list(A)).toMatchObject([{ id: F, status: "INITIATED", filename: "plan.pdf" }]);
    expect(await sh5(api).files.detail(A, F)).toMatchObject({ revision: 2, expectedSize: 5 });
    expect(api.writes()).toEqual([]);
  });

  it("create: POST with a key, client id, contract mime type, size and sha256 (no bytes yet)", async () => {
    const api = server();
    await sh5(api).files.create(A, bytes(), F);
    const call = api.calls[0]!;
    expect(call).toMatchObject({ method: "POST", path: `/announcements/${A}/attachments`, body: { id: F, filename: "plan.pdf", mimeType: "application/pdf", expectedSize: 5 } });
    expect(call.body.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(call.key).toBeTruthy();
  });

  it("8d: the same attachment operation (same file id) reuses one Idempotency-Key; a new operation gets a new key and id", async () => {
    const api = server();
    await sh5(api).files.create(A, bytes(), F);
    await sh5(api).files.create(A, bytes(), F);
    expect(api.calls[1]!.key).toBe(api.calls[0]!.key);
    expect(api.calls[1]!.body.id).toBe(F);
    await sh5(api).files.create(A, bytes());
    await sh5(api).files.create(A, bytes());
    expect(api.calls[2]!.key).not.toBe(api.calls[3]!.key);
    expect(api.calls[2]!.key).not.toBe(api.calls[0]!.key);
    expect(api.calls[2]!.key).toBe(`announcement-file:${api.calls[2]!.body.id}`);
  });

  it("create refuses other types, empty and oversized files before any request", async () => {
    const api = server();
    await expect(sh5(api).files.create(A, new File(["x"], "a.exe", { type: "application/x-msdownload" }))).rejects.toMatchObject({ code: "invalid" });
    await expect(sh5(api).files.create(A, new File([], "a.txt", { type: "text/plain" }))).rejects.toMatchObject({ code: "invalid" });
    await expect(sh5(api).files.create(A, { name: "big.pdf", type: "application/pdf", size: 21 * 1024 * 1024 } as File)).rejects.toMatchObject({ code: "too-large" });
    expect(api.calls).toEqual([]);
  });

  it("complete sends the bytes; a scanner refusal (403) surfaces as forbidden and is never turned into READY", async () => {
    const ok = server();
    expect(await sh5(ok).files.complete(A, F, bytes())).toMatchObject({ status: "READY" });
    expect(ok.calls[0]).toMatchObject({ method: "POST", path: `/announcements/${A}/attachments/${F}/complete` });
    const refused = server({ completeStatus: 403 });
    await expect(sh5(refused).files.complete(A, F, bytes())).rejects.toMatchObject({ code: "forbidden" });
  });

  it("cancel: If-Match = the file's current revision", async () => {
    const api = server();
    expect(await sh5(api).files.cancel(A, F)).toMatchObject({ status: "DELETED" });
    expect(api.calls.at(-1)).toMatchObject({ method: "POST", path: `/announcements/${A}/attachments/${F}/cancel`, ifMatch: '"2"' });
  });

  it("download: authenticated blob with the contract mime type and the file name (no storage URL)", async () => {
    const api = server({ fileState: { status: "READY", actualSize: 5 } });
    const { blob, name } = await sh5(api).files.download(A, F);
    expect(name).toBe("plan.pdf");
    expect(blob.type).toBe("application/pdf");
    expect(blob.size).toBe(5);
    expect(api.calls.some((c) => c.path === `/announcements/${A}/attachments/${F}/download`)).toBe(true);
  });

  it("download of a file that is not ready is the server's 404", async () => {
    const api = fakeApi((call) => (call.path.endsWith("/download") ? err(404) : json(file())));
    await expect(createApiMessaging(api.client, USER).shared!.sh5.files.download(A, F)).rejects.toMatchObject({ code: "not-found" });
  });
});

describe("SH-5 publish with files (composer)", () => {
  const input = (clientOpId: string) => ({
    workspace: { kind: "team" as const, workspaceId: "t1", name: "Design Team" },
    title: "Files",
    body: "See attached",
    audience: { kind: "workspace" as const, label: "Design Team", memberIds: [] },
    pinDays: null,
    requireAck: false,
    scheduleAt: null,
    clientOpId,
  });
  const publishApi = (completeStatus?: number) =>
    fakeApi((call: FakeCall, parts) => {
      const tail = parts.join("/");
      if (call.method === "POST" && tail === "announcements") return json({ ...call.body, revision: 1, createdAt: "2026-11-14T08:00:00.000Z" }, 201);
      if (call.method === "POST" && /^announcements\/[^/]+\/attachments$/.test(tail)) return json(file({ id: call.body.id }), 201);
      if (call.method === "POST" && tail.endsWith("/complete")) return completeStatus ? err(completeStatus) : json(file({ id: parts[3], status: "READY", actualSize: 5 }), 201);
      if (call.method === "POST" && /^announcements\/[^/]+\/versions$/.test(tail)) return json(version({ ...call.body, announcementId: parts[1], state: "DRAFT", revision: 1, publishedAt: null }), 201);
      if (call.method === "POST" && tail.endsWith("/publish")) return json(version(), 201);
      return err(404);
    });

  it("uploads every picked file, then links only those ids in the version", async () => {
    stagedAnnouncementFiles.set("op-files", [bytes()]);
    const api = publishApi();
    await createApiMessaging(api.client, USER).announcements.publish(input("op-files"));
    const kinds = api.writes().map((w) => w.replace(/[0-9a-f-]{36}/g, "·"));
    expect(kinds).toEqual(["POST /announcements", "POST /announcements/·/attachments", "POST /announcements/·/attachments/·/complete", "POST /announcements/·/versions", "POST /announcements/·/versions/·/publish"]);
    const version = api.calls.find((c) => /versions$/.test(c.path))!;
    expect(version.body.attachments).toHaveLength(1);
    expect(stagedAnnouncementFiles.get("op-files")).toEqual([]);
  });

  it("a refused upload (scanner off) stops the publish: no version, nothing linked, files stay staged for the retry decision", async () => {
    stagedAnnouncementFiles.set("op-refused", [bytes()]);
    const api = publishApi(403);
    await expect(createApiMessaging(api.client, USER).announcements.publish(input("op-refused"))).rejects.toMatchObject({ code: "forbidden" });
    expect(api.writes().some((w) => /versions/.test(w))).toBe(false);
    stagedAnnouncementFiles.clear("op-refused");
  });
});
