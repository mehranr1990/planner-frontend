import { describe, expect, it } from "vitest";
import { undoRemainingMs } from "../project-domain";
import { createApiProjectFileRepository } from "./api-project-files-repository";
import { err, fakeApi, json } from "./test-support";

/* Contract fake for PJ-10 project files: library + folders + versions, bytes streamed to complete, DELETE with If-Match. */

const P = "p1";
const file = (id: string, over: Record<string, unknown> = {}) => ({
  id, projectId: P, target: { kind: "PROJECT", id: P }, filename: `${id}.pdf`, mimeType: "application/pdf", expectedSize: 2048, actualSize: 2000, sha256: null,
  status: "READY", revision: 2, createdAt: "2026-11-10T08:00:00.000Z", uploadExpiresAt: "2026-11-10T09:00:00.000Z", completedAt: "2026-11-10T08:01:00.000Z", ...over,
});
const entry = (id: string, over: Record<string, unknown> = {}) => ({ id, folderId: null, revision: 3, createdByActorId: "a-m1", currentVersionId: id, versionCount: 1, ...over });
const version = (id: string, number: number, over: Record<string, unknown> = {}) => ({
  id, rootFileId: "f1", number, createdByActorId: "a-m1", filename: `v${number}.pdf`, mimeType: "application/pdf", status: "READY", revision: 1, size: 100 * number, createdAt: `2026-11-1${number}T08:00:00.000Z`, ...over,
});
const roster = { items: [{ id: "m1", actorId: "a-m1", displayName: "Sara Ahmadi", state: "ACTIVE", role: "MANAGER", generation: 1 }], nextCursor: null };
const config = { maxBytes: 10_000, allowedTypes: ["application/pdf", "image/png"] };

describe("live project files", () => {
  it("lists folders and library files (uploader from the roster, current version from versions); archived folders and deleted files are left out", async () => {
    const api = fakeApi((call, parts) => {
      if (parts[2] === "file-folders")
        return json({ items: [{ id: "d1", parentId: null, title: "Specs", revision: 1, createdAt: "x", updatedAt: "x", archivedAt: null }, { id: "d2", parentId: null, title: "Old", revision: 1, createdAt: "x", updatedAt: "x", archivedAt: "2026-11-01T00:00:00.000Z" }], nextCursor: null });
      if (parts[2] === "file-library") return json({ items: [entry("f1", { folderId: "d1", versionCount: 2, currentVersionId: "v2" }), entry("f2"), entry("f3")], nextCursor: null });
      if (parts[2] === "members") return json(roster);
      if (parts[4] === "versions") return json({ items: [version("f1", 1), version("v2", 2), version("v3", 3, { status: "INITIATED" })], currentVersionId: "v2" });
      if (call.method === "GET" && parts[5] === "files" && parts.length === 6)
        return json({ items: [file("f2", { status: "REJECTED", mimeType: "image/png" }), file("f3", { status: "DELETED" })], nextCursor: null });
      return err(404);
    });
    const library = await createApiProjectFileRepository(api.client).list(P);
    expect(library.folders).toEqual([{ id: "d1", name: "Specs", count: 1 }]);
    expect(library.files.map((item) => [item.id, item.name, item.folderId, item.state, item.version, item.versions.length, item.sizeBytes, item.uploadedBy.name])).toEqual([
      ["f1", "v2.pdf", "d1", "ready", 2, 2, 200, "Sara Ahmadi"],
      ["f2", "f2.pdf", null, "blocked", 1, 0, 2000, "Sara Ahmadi"],
    ]);
  });

  it("upload into a folder and as a new version: server limits, Idempotency-Key, library If-Match, real bytes to complete; refusals send nothing", async () => {
    const completed: string[] = [];
    const api = fakeApi((call, parts) => {
      if (parts[3] === "config") return json(config);
      if (call.method === "POST" && parts[2] === "files" && parts.length === 3) return json(file(call.body.id as string, { status: "INITIATED", completedAt: null }), 201);
      if (call.method === "POST" && parts[4] === "versions") return json(file(call.body.id as string, { status: "INITIATED", completedAt: null }), 201);
      if (call.method === "POST" && parts[7] === "complete") return (completed.push(call.path), json(file(parts[6]!)));
      if (parts[4] === "metadata") return json(entry(parts[3]!));
      if (parts[4] === "versions") return json({ items: [version(parts[3]!, 1)], currentVersionId: parts[3] });
      if (parts[2] === "members") return json(roster);
      return err(404);
    });
    const repo = createApiProjectFileRepository(api.client);
    const bytes = new Blob(["%PDF-1.4"], { type: "application/pdf" });
    const uploaded = await repo.upload(P, { name: "brief.pdf", sizeBytes: bytes.size, folderId: "d1", file: bytes });
    const post = api.calls.find((call) => call.method === "POST")!;
    expect([post.path, Boolean(post.key), post.body]).toEqual([
      `/projects/${P}/files`,
      true,
      { id: post.body.id, filename: "brief.pdf", mimeType: "application/pdf", expectedSize: bytes.size, target: { kind: "PROJECT", id: P }, folderId: "d1" },
    ]);
    expect(completed[0]).toBe(`/projects/${P}/content/PROJECT/${P}/files/${post.body.id}/complete`);
    expect(uploaded.state).toBe("ready");

    await repo.upload(P, { name: "brief.pdf", sizeBytes: bytes.size, folderId: null, asNewVersionOf: "f1", file: bytes });
    const next = api.calls.find((call) => call.method === "POST" && call.path.endsWith("/versions"))!;
    expect([next.path, next.ifMatch, Boolean(next.key), next.body.expectedSize]).toEqual([`/projects/${P}/files/f1/versions`, '"3"', true, bytes.size]);
    expect(completed[1]).toContain(`/files/${next.body.id}/complete`);

    const before = api.writes().length;
    await expect(repo.upload(P, { name: "a.txt", sizeBytes: 1, folderId: null, file: new Blob(["x"], { type: "text/plain" }) })).rejects.toMatchObject({ code: "invalid" });
    await expect(repo.upload(P, { name: "a.pdf", sizeBytes: 1, folderId: null, file: new Blob([new Uint8Array(20_000)], { type: "application/pdf" }) })).rejects.toMatchObject({ code: "invalid" });
    await expect(repo.upload(P, { name: "a.pdf", sizeBytes: 1, folderId: null })).rejects.toMatchObject({ code: "invalid" });
    expect(api.writes().length).toBe(before);
  });

  it("cancel deletes with the file revision; download streams the current READY version; restore re-uploads an old version's bytes", async () => {
    let current = "v2";
    const api = fakeApi((call, parts) => {
      if (call.method === "DELETE") return json(null, 204);
      if (parts[6] === "download") return new Response(`bytes-${parts[5]}`, { status: 200, headers: { "Content-Type": "application/octet-stream" } });
      if (parts[3] === "f9" && parts[4] === "versions") return json({ items: [version("f9", 1, { status: "INITIATED" })], currentVersionId: null });
      if (call.method === "GET" && parts[4] === "versions") return json({ items: [version("f1", 1), version("v2", 2)], currentVersionId: current });
      if (call.method === "POST" && parts[4] === "versions") return ((current = "v3"), json(file(call.body.id as string, { status: "INITIATED" }), 201));
      if (call.method === "POST" && parts[7] === "complete") return json(file(parts[6]!));
      if (parts[4] === "metadata") return json(entry("f1", { versionCount: 2 }));
      if (parts[2] === "members") return json(roster);
      if (call.method === "GET") return json(file(parts[6]!));
      return err(404);
    });
    const repo = createApiProjectFileRepository(api.client);
    await repo.cancel(P, "f1");
    expect(api.calls.filter((call) => call.method === "DELETE").map((call) => [call.path, call.ifMatch])).toEqual([[`/projects/${P}/content/PROJECT/${P}/files/f1`, '"2"']]);
    await expect(repo.download(P, "f9")).rejects.toMatchObject({ code: "invalid" });
    expect(await (await repo.download(P, "f1")).text()).toBe("bytes-v2");
    await repo.restoreVersion(P, "f1", 1);
    const restore = api.calls.find((call) => call.method === "POST" && call.path.endsWith("/versions"))!;
    expect([restore.body.filename, restore.ifMatch]).toEqual(["v1.pdf", '"3"']);
    expect(api.calls.some((call) => call.path === `/projects/${P}/files/f1/versions/f1/download`)).toBe(true);
  });
});

describe("live project files · FND-5 delete with server Undo, folders, move", () => {
  const served = (body: unknown, date: string, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", Date: date } });

  it("delete is sent at once (If-Match) and returns the SERVER deadline with the clock offset; Undo posts the DELETED revision", async () => {
    const serverNow = new Date(Date.now() + 120_000); // the device clock is two minutes behind the server
    const until = new Date(serverNow.getTime() + 10_000).toISOString();
    const api = fakeApi((call, parts) => {
      if (call.method === "GET" && parts[6] === "f1") return json(file("f1", { revision: 4 }));
      if (call.method === "DELETE") return served(file("f1", { status: "DELETED", revision: 5, undoUntil: until }), serverNow.toUTCString());
      if (call.method === "POST" && parts[7] === "undo-delete") return json(file("f1", { revision: 6, undoUntil: null }));
      return err(404);
    });
    const repo = createApiProjectFileRepository(api.client);
    const removal = await repo.remove(P, "f1");
    expect(api.calls.find((call) => call.method === "DELETE")).toMatchObject({ path: `/projects/${P}/content/PROJECT/${P}/files/f1`, ifMatch: '"4"' });
    expect(removal).toMatchObject({ fileId: "f1", undoUntil: until, revision: 5 });
    // The countdown follows the server clock: ~10 s left (the Date header has 1 s resolution), not 130 s, despite the 2-minute local skew.
    expect(undoRemainingMs(removal)).toBeGreaterThan(8_000);
    expect(undoRemainingMs(removal)).toBeLessThanOrEqual(11_000);
    await repo.undoRemove(P, removal);
    expect(api.calls.find((call) => call.path.endsWith("/undo-delete"))).toMatchObject({ method: "POST", path: `/projects/${P}/content/PROJECT/${P}/files/f1/undo-delete`, ifMatch: '"5"' });
  });

  it("an expired Undo (409) is reported as a conflict, never as success", async () => {
    const api = fakeApi(() => err(409, "UNDO_UNAVAILABLE"));
    const repo = createApiProjectFileRepository(api.client);
    await expect(repo.undoRemove(P, { fileId: "f1", name: "a", undoUntil: new Date().toISOString(), clockOffsetMs: 0, revision: 5 })).rejects.toMatchObject({ code: "conflict" });
  });

  it("a delete the server accepts without a deadline offers no Undo", async () => {
    const api = fakeApi((call, parts) => (call.method === "DELETE" ? json(file("f1", { status: "DELETED", revision: 5, undoUntil: null })) : parts[6] === "f1" ? json(file("f1")) : err(404)));
    const removal = await createApiProjectFileRepository(api.client).remove(P, "f1");
    expect(undoRemainingMs(removal)).toBeLessThanOrEqual(0);
  });

  it("after a reload only files inside the served Undo window are offered again (library roots only)", async () => {
    const soon = new Date(Date.now() + 6_000).toISOString();
    const past = new Date(Date.now() - 6_000).toISOString();
    const api = fakeApi((call, parts) => {
      if (parts[2] === "file-folders") return json({ items: [], nextCursor: null });
      if (parts[2] === "file-library") return json({ items: [entry("f1")], nextCursor: null });
      if (parts[2] === "members") return json(roster);
      if (parts[4] === "metadata") return parts[3] === "f1" ? json(entry("f1")) : err(404);
      if (call.method === "GET" && parts[5] === "files" && parts.length === 6)
        return json({ items: [file("f1", { status: "DELETED", revision: 7, undoUntil: soon }), file("old", { status: "DELETED", undoUntil: past }), file("vers", { status: "DELETED", undoUntil: soon })], nextCursor: null });
      return err(404);
    });
    const library = await createApiProjectFileRepository(api.client).list(P);
    expect(library.files).toEqual([]);
    expect(library.removed?.map((item) => [item.fileId, item.revision])).toEqual([["f1", 7]]);
  });

  it("folders: create (Idempotency-Key), rename and remove with the folder revision, move a file with the library revision", async () => {
    const folder = { id: "d1", parentId: null, title: "Specs", revision: 3, createdAt: "x", updatedAt: "x", archivedAt: null };
    const api = fakeApi((call, parts) => {
      if (call.method === "POST" && parts[2] === "file-folders") return json({ ...folder, id: call.body.id, title: call.body.title }, 201);
      if (call.method === "GET" && parts[2] === "file-folders") return json({ items: [folder], nextCursor: null });
      if (call.method === "PATCH" && parts[2] === "file-folders") return json({ ...folder, title: call.body.title, revision: 4 });
      if (call.method === "DELETE" && parts[2] === "file-folders") return json({ ...folder, archivedAt: "2026-11-10T08:00:00.000Z" });
      if (parts[4] === "metadata") return json(entry("f1", { revision: 9 }));
      if (call.method === "PATCH" && parts[4] === "folder") return json({ id: "f1", folderId: call.body.folderId, revision: 10 });
      return err(404);
    });
    const repo = createApiProjectFileRepository(api.client);
    const created = await repo.createFolder(P, "  Briefs ");
    const create = api.calls.find((call) => call.method === "POST")!;
    expect([created.name, create.body.title, create.body.parentId, Boolean(create.key)]).toEqual(["Briefs", "Briefs", null, true]);
    await repo.renameFolder(P, "d1", "Specs v2");
    await repo.removeFolder(P, "d1");
    await repo.moveFile(P, "f1", "d1");
    expect(api.calls.filter((call) => ["PATCH", "DELETE"].includes(call.method)).map((call) => [call.method, call.path, call.ifMatch, call.body])).toEqual([
      ["PATCH", `/projects/${P}/file-folders/d1`, '"3"', { title: "Specs v2" }],
      ["DELETE", `/projects/${P}/file-folders/d1`, '"3"', {}],
      ["PATCH", `/projects/${P}/files/f1/folder`, '"9"', { folderId: "d1" }],
    ]);
    await expect(repo.createFolder(P, "   ")).rejects.toMatchObject({ code: "invalid" });
  });
});
