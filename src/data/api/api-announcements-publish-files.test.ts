import { describe, expect, it } from "vitest";
import { stagedAnnouncementFiles } from "../shared/sh5-staging";
import { createApiMessaging } from "./api-messaging-repository";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* P08 correction 8b / 8d: a failed upload leaves NO version (nothing a reader can see) and cancels what it created; retries replay with stable ids / keys. */

const USER = { id: "u1", name: "Mehran Raeeszade" };
const row = (over: Record<string, unknown> = {}) => ({ id: "f", filename: "a.txt", mimeType: "text/plain", status: "INITIATED", expectedSize: 3, actualSize: null, sha256: null, revision: 1, createdAt: "2026-12-23T00:00:00.000Z", uploadExpiresAt: "2026-12-24T00:00:00.000Z", shared: false, ...over });
const version = (over: Record<string, unknown>) => ({ authorDisplayName: "Me", id: "v", announcementId: "a", number: 1, title: "T", text: "B", acknowledgement: false, state: "DRAFT", pinned: false, revision: 4, publishedAt: null, createdAt: "x", attachments: [], acknowledged: false, ...over });

function server(opts: { complete?: (index: number) => Response | null } = {}) {
  let completes = 0;
  return fakeApi((call: FakeCall, parts) => {
    const tail = parts.join("/");
    if (tail === "teams/t1/access/me") return json({ actorId: "a", capabilities: ["announcement.publish"] });
    if (call.method === "POST" && tail === "announcements") return json({ ...call.body, revision: 1, createdAt: "x" }, 201);
    if (call.method === "POST" && /^announcements\/[^/]+\/attachments$/.test(tail)) return json(row({ ...call.body }), 201);
    if (call.method === "POST" && tail.endsWith("/complete")) return opts.complete?.(completes++) ?? json(row({ id: parts[3], status: "READY", revision: 2 }), 201);
    if (call.method === "POST" && tail.endsWith("/cancel")) return json(row({ id: parts[3], status: "DELETED", revision: 3 }), 200);
    if (call.method === "POST" && /\/versions$/.test(tail)) return json(version({ ...call.body, announcementId: parts[1] }), 201);
    if (call.method === "POST" && tail.endsWith("/publish")) return json(version({ id: parts[3], state: "PUBLISHED" }), 201);
    return err(404);
  });
}
const input = (clientOpId: string) => ({ workspace: { kind: "team" as const, workspaceId: "t1", name: "T" }, title: "T", body: "B", audience: { kind: "workspace" as const, label: "T", memberIds: [] }, pinDays: null, requireAck: false, scheduleAt: null, clientOpId });
const file = (name = "a.txt") => new File(["abc"], name, { type: "text/plain" });
const paths = (api: ReturnType<typeof server>) => api.calls.filter((call) => call.method === "POST").map((call) => call.path.replace(/[0-9a-f-]{36}/g, ":id").replace("/api/v1", ""));

describe("announcement publish with files", () => {
  it("scanner refusal (403 on complete): no version is created, the attachment row is cancelled, and the retry starts with a fresh id and key", async () => {
    const api = server({ complete: () => err(403, "UNSCANNED_FILES_BLOCKED") });
    const repo = createApiMessaging(api.client, USER).announcements;
    stagedAnnouncementFiles.set("op-1", [file()]);
    await expect(repo.publish(input("op-1"))).rejects.toMatchObject({ code: "forbidden" });
    expect(paths(api)).toEqual(["/announcements", "/announcements/:id/attachments", "/announcements/:id/attachments/:id/complete", "/announcements/:id/attachments/:id/cancel"]);
    expect(api.calls.some((call) => /\/versions/.test(call.path))).toBe(false);
    expect(api.calls.find((call) => call.path.endsWith("/cancel"))!.ifMatch).toBe('"1"');
    await expect(repo.publish(input("op-1"))).rejects.toMatchObject({ code: "forbidden" });
    const creates = api.calls.filter((call) => call.method === "POST" && call.path.endsWith("/attachments"));
    expect(creates[1]!.key).not.toBe(creates[0]!.key);
    expect(creates[1]!.body.id).not.toBe(creates[0]!.body.id);
    // The announcement itself replays (same id and key): never a second shell.
    const shells = api.calls.filter((call) => call.method === "POST" && call.path === "/announcements");
    expect(shells[1]!.key).toBe(shells[0]!.key);
    stagedAnnouncementFiles.clear("op-1");
  });

  it("transient failure (503 on complete): rows are kept and the retry replays the same ids / keys, then publishes once", async () => {
    const api = server({ complete: (index) => (index === 0 ? err(503) : null) });
    const repo = createApiMessaging(api.client, USER).announcements;
    stagedAnnouncementFiles.set("op-2", [file()]);
    await expect(repo.publish(input("op-2"))).rejects.toBeTruthy();
    expect(api.calls.some((call) => call.path.endsWith("/cancel"))).toBe(false);
    await repo.publish(input("op-2"));
    const creates = api.calls.filter((call) => call.method === "POST" && call.path.endsWith("/attachments"));
    expect(creates[1]!.key).toBe(creates[0]!.key);
    expect(creates[1]!.body.id).toBe(creates[0]!.body.id);
    expect(api.calls.filter((call) => /\/versions$/.test(call.path) && call.method === "POST")).toHaveLength(1);
    expect(api.calls.filter((call) => call.path.endsWith("/publish"))).toHaveLength(1);
  });

  it("an invalid file (type / size) is refused before ANY request, including the announcement itself", async () => {
    const api = server();
    const repo = createApiMessaging(api.client, USER).announcements;
    stagedAnnouncementFiles.set("op-3", [new File(["x"], "a.exe", { type: "application/x-msdownload" })]);
    await expect(repo.publish(input("op-3"))).rejects.toMatchObject({ code: "invalid" });
    stagedAnnouncementFiles.set("op-3", [{ name: "big.pdf", type: "application/pdf", size: 10 * 1024 * 1024 + 1 } as File]);
    await expect(repo.publish(input("op-3"))).rejects.toMatchObject({ code: "too-large" });
    expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
    stagedAnnouncementFiles.clear("op-3");
  });

  it("a second file refused after the first became READY cancels both (no orphan READY file)", async () => {
    const api = server({ complete: (index) => (index === 1 ? err(403, "UNSCANNED_FILES_BLOCKED") : null) });
    const repo = createApiMessaging(api.client, USER).announcements;
    stagedAnnouncementFiles.set("op-4", [file("a.txt"), file("b.txt")]);
    await expect(repo.publish(input("op-4"))).rejects.toBeTruthy();
    expect(api.calls.filter((call) => call.path.endsWith("/cancel"))).toHaveLength(2);
    expect(api.calls.some((call) => /\/versions/.test(call.path))).toBe(false);
    stagedAnnouncementFiles.clear("op-4");
  });
});
