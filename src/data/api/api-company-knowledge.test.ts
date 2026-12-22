import { describe, expect, it } from "vitest";
import { RepositoryError } from "../repositories";
import type { FinanceScope } from "./api-company-finance";
import { createCompanyKnowledge } from "./api-company-knowledge";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* P06-C (CO-6): paths, headers, bodies, error mapping and honesty of the knowledge adapter against contract fakes. */

const C = "c1";
const ROOT = "root-scope";
const DEPT = "dept-scope";
const scopes: FinanceScope[] = [
  { scopeId: ROOT, departmentId: null, name: "Acme", meAccessId: "m1", meGeneration: 1, meRoles: ["OWNER"] },
  { scopeId: DEPT, departmentId: "d1", name: "Ops", meAccessId: "m1", meGeneration: 1, meRoles: [] },
];
const BASE = `/companies/c1/contexts/${ROOT}/knowledge`;
const T0 = "2026-12-01T00:00:00.000Z";
const code = (status: number, reason: string) =>
  json({ error: { code: reason, message: "x", requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4", details: [{ path: "", code: reason }] } }, status);

const folder = (over: Record<string, unknown> = {}) => ({ id: "f1", spaceId: "sp", scopeId: ROOT, revision: 2, createdAt: T0, updatedAt: T0, parentId: null, title: "Policies", archived: false, ...over });
const document_ = (over: Record<string, unknown> = {}) => ({
  id: "d1", spaceId: "sp", scopeId: ROOT, revision: 4, createdAt: T0, updatedAt: T0, folderId: "f1", title: "Handbook", description: null, archived: false, publishedVersionId: null, ...over,
});
const page = (over: Record<string, unknown> = {}) => ({
  documentId: "d1", title: "Handbook", number: null, body: null, note: null, publishedNumber: null, versions: [], ackRequired: false, acknowledged: false, remindedNumber: null, canEdit: true, revision: 1, ...over,
});
const version = (over: Record<string, unknown> = {}) => ({
  id: "v1", spaceId: "sp", scopeId: ROOT, revision: 7, createdAt: T0, updatedAt: T0, documentId: "d1", fileId: "v1", title: "Handbook", description: null, publishedAt: null,
  pinnedRevision: null, pinnedHash: null, filename: "a.pdf", mimeType: "application/pdf", expectedSize: 10, actualSize: null, status: "INITIATED", sha256: null, ...over,
});

function setup(handle: (call: FakeCall, parts: string[]) => Response | null) {
  const fake = fakeApi((call, parts) => handle(call, parts) ?? json({ items: [], nextCursor: null }));
  const repo = createCompanyKnowledge(fake.client as unknown as Parameters<typeof createCompanyKnowledge>[0], async () => scopes);
  return { fake, repo: repo as Required<typeof repo> };
}

describe("P06-C · CO-6 knowledge adapter", () => {
  it("contexts: root and departments, manage only for Owner / Org Admin or the department's own manager", async () => {
    const { repo } = setup(() => null);
    expect(await repo.knowledgeContexts!(C)).toEqual([
      { departmentId: null, name: "Acme", manages: true },
      { departmentId: "d1", name: "Ops", manages: false },
    ]);
  });

  it("GET folders / documents: one read per context (archived kept), hidden context reads as empty, a 500 is an error", async () => {
    const { repo, fake } = setup((call, parts) => {
      if (call.path === `${BASE}/folders`) return json({ items: [folder(), folder({ id: "f2", archived: true })], nextCursor: null });
      if (call.path === `${BASE}/documents`) return json({ items: [document_()], nextCursor: null });
      if (parts[3] === "contexts" && parts[4] === DEPT) return err(403);
      return null;
    });
    const rows = await repo.knowledgeFolders!(C, null);
    expect(rows.map((row) => [row.id, row.archived, row.revision])).toEqual([["f1", false, 2], ["f2", true, 2]]);
    expect((await repo.knowledgeDocuments!(C, null, { search: " hand " }))[0]).toMatchObject({ id: "d1", folderId: "f1", publishedVersionId: null });
    expect(fake.calls.at(-1)!.query.search).toBe("hand");
    expect(await repo.knowledgeFolders!(C, "d1")).toEqual([]);
    expect(await repo.knowledgeDocuments!(C, "d1")).toEqual([]);
    const broken = setup(() => err(500));
    await expect(broken.repo.knowledgeFolders!(C, null)).rejects.toThrow();
  });

  it("POST folders: action id is id and Idempotency-Key, parentId travels; no move is offered", async () => {
    const { repo, fake } = setup((call) => (call.method === "POST" ? json(folder({ id: "f9", parentId: "f1" }), 201) : null));
    const row = await repo.createKnowledgeFolder!(C, null, { actionId: "11111111-1111-4111-8111-111111111111", parentId: "f1", title: "  Sub  " });
    expect(row).toMatchObject({ id: "f9", parentId: "f1" });
    expect(fake.calls[0]).toMatchObject({ method: "POST", path: `${BASE}/folders`, key: "11111111-1111-4111-8111-111111111111", body: { id: "11111111-1111-4111-8111-111111111111", parentId: "f1", title: "Sub" } });
    expect("moveKnowledgeFolder" in repo).toBe(false);
    await expect(repo.createKnowledgeFolder!(C, null, { actionId: "a", parentId: null, title: "  " })).rejects.toMatchObject({ code: "invalid", message: "title-required" });
  });

  it("PATCH folder: If-Match from the listed revision; a stale 409 re-reads once and re-sends once", async () => {
    let patches = 0;
    const { repo, fake } = setup((call) => {
      if (call.method === "PATCH") {
        patches += 1;
        return patches === 1 ? err(409) : json(folder({ title: "New", revision: 4 }));
      }
      if (call.path === `${BASE}/folders`) return json({ items: [folder({ revision: 3 })], nextCursor: null });
      return null;
    });
    const out = await repo.updateKnowledgeFolder!(C, null, { id: "f1", departmentId: null, parentId: null, title: "Policies", archived: false, revision: 2 }, { title: "New" });
    expect(out.title).toBe("New");
    const sent = fake.calls.filter((call) => call.method === "PATCH");
    expect(sent.map((call) => call.ifMatch)).toEqual(['"2"', '"3"']);
    expect(sent[0]!.body).toEqual({ title: "New" });
  });

  it("PATCH folder: a second conflict is reported as stale, never a third send", async () => {
    const { repo, fake } = setup((call) => (call.method === "PATCH" ? err(409) : call.path === `${BASE}/folders` ? json({ items: [folder()], nextCursor: null }) : null));
    await expect(repo.updateKnowledgeFolder!(C, null, { id: "f1", departmentId: null, parentId: null, title: "P", archived: false, revision: 2 }, { archived: true })).rejects.toMatchObject({ code: "conflict", message: "stale" });
    expect(fake.calls.filter((call) => call.method === "PATCH")).toHaveLength(2);
  });

  it("PATCH document: reads the revision just before and sends only what changed", async () => {
    const { repo, fake } = setup((call) => {
      if (call.method === "GET" && call.path === `${BASE}/documents/d1`) return json(document_({ revision: 6 }), 200, '"6"');
      if (call.method === "PATCH") return json(document_({ revision: 7, archived: true }));
      return null;
    });
    const row = await repo.updateKnowledgeDocument!(C, null, "d1", { archived: true });
    expect(row).toMatchObject({ archived: true, revision: 7 });
    const patch = fake.calls.find((call) => call.method === "PATCH")!;
    expect(patch.ifMatch).toBe('"6"');
    expect(patch.body).toEqual({ archived: true });
  });

  it("page: save sends the page revision; publish carries the explicit ackRequired (not the previous value)", async () => {
    const { repo, fake } = setup((call) => {
      if (call.method === "GET" && call.path === `${BASE}/documents/d1/page`) return json(page({ revision: 3, ackRequired: false }));
      if (call.path === `${BASE}/documents/d1/page/versions`) return json(page({ number: 2, body: "x", revision: 4 }));
      if (call.path === `${BASE}/documents/d1/page/publish`) return json(page({ number: 2, publishedNumber: 2, ackRequired: true, revision: 5 }));
      return null;
    });
    const saved = await repo.saveKnowledgePageDraft!(C, null, "d1", "x", " note ");
    expect(saved.number).toBe(2);
    const publishState = await repo.publishKnowledgePage!(C, null, "d1", 2, true);
    expect(publishState).toMatchObject({ publishedNumber: 2, ackRequired: true });
    const writes = fake.calls.filter((call) => call.method === "POST");
    expect(writes[0]).toMatchObject({ path: `${BASE}/documents/d1/page/versions`, ifMatch: '"3"', body: { body: "x", note: "note" } });
    expect(writes[1]).toMatchObject({ path: `${BASE}/documents/d1/page/publish`, ifMatch: '"3"', body: { number: 2, ackRequired: true } });
  });

  it("create document: document, first version, publish; a retry after a partial failure never saves a second version", async () => {
    let state: "none" | "draft" = "none";
    let failPublish = true;
    const { repo, fake } = setup((call) => {
      if (call.method === "POST" && call.path === `${BASE}/documents`) return json(document_({ id: "A" }), 201);
      if (call.method === "GET" && call.path === `${BASE}/documents/A/page`) return json(page({ documentId: "A", number: state === "draft" ? 1 : null, body: state === "draft" ? "text" : null, revision: 2 }));
      if (call.path === `${BASE}/documents/A/page/versions`) {
        state = "draft";
        return json(page({ documentId: "A", number: 1, body: "text" }));
      }
      if (call.path === `${BASE}/documents/A/page/publish`) {
        if (failPublish) return err(500);
        return json(page({ documentId: "A", number: 1, publishedNumber: 1, ackRequired: true }));
      }
      return null;
    });
    const input = { actionId: "A", folderId: "f1", title: "Doc", description: null, body: "text", publish: { ackRequired: true } };
    await expect(repo.createKnowledgeDocument!(C, null, input)).rejects.toMatchObject({ message: "page-not-published" });
    failPublish = false;
    const result = await repo.createKnowledgeDocument!(C, null, input);
    expect(result).toEqual({ documentId: "A", page: "published" });
    expect(fake.calls.filter((call) => call.path.endsWith("/page/versions"))).toHaveLength(1);
    expect(fake.calls.filter((call) => call.path === `${BASE}/documents`).every((call) => call.key === "A")).toBe(true);
  });

  it("acknowledge / acknowledgements / remind: served values, honest 409 and manager-only report", async () => {
    const { repo, fake } = setup((call) => {
      if (call.path.endsWith("/page/acknowledge")) return json(page({ publishedNumber: 2, ackRequired: true, acknowledged: true }));
      if (call.path.endsWith("/page/acknowledgements"))
        return json({ documentId: "d1", number: 2, audience: 3, acknowledged: 1, members: [{ member: { accessId: "m1", generation: 1, displayName: "Sara" }, acknowledgedAt: T0 }, { member: { accessId: "m2", generation: 1 }, acknowledgedAt: null }] });
      if (call.path.endsWith("/page/remind")) return json({ delivered: 2 });
      return null;
    });
    expect((await repo.acknowledgeKnowledgePage!(C, null, "d1")).acknowledged).toBe(true);
    const report = (await repo.knowledgeAcknowledgements!(C, null, "d1"))!;
    expect(report).toMatchObject({ number: 2, audience: 3, acknowledged: 1 });
    expect(report.members).toEqual([{ accessId: "m1", name: "Sara", acknowledgedAt: T0 }, { accessId: "m2", name: "", acknowledgedAt: null }]);
    expect(await repo.remindKnowledgePage!(C, null, "d1")).toEqual({ delivered: 2 });
    expect(fake.calls.filter((call) => call.method === "POST").every((call) => call.ifMatch === null)).toBe(true);
    const refused = setup((call) => (call.path.endsWith("/page/acknowledge") ? err(409) : call.path.endsWith("/acknowledgements") ? err(403) : null));
    await expect(refused.repo.acknowledgeKnowledgePage!(C, null, "d1")).rejects.toMatchObject({ code: "conflict", message: "ack-not-required" });
    expect(await refused.repo.knowledgeAcknowledgements!(C, null, "d1")).toBeNull();
  });

  it("file versions: client-side type / size check, intent then bytes with the intent's revision, READY returned", async () => {
    const { repo, fake } = setup((call) => {
      if (call.method === "POST" && call.path === `${BASE}/documents/d1/versions`) return json(version({ id: "V" }), 201);
      if (call.method === "GET" && call.path === `${BASE}/documents/d1/versions/V`) return json(version({ id: "V", revision: 8 }));
      if (call.path.endsWith("/versions/V/complete")) return json(version({ id: "V", status: "READY", actualSize: 10, revision: 9 }));
      return null;
    });
    const file = new File([new Uint8Array(10)], "a.pdf", { type: "application/pdf" });
    const out = await repo.uploadKnowledgeFile!(C, null, "d1", file, "V");
    expect(out).toMatchObject({ id: "V", status: "ready" });
    const intent = fake.calls.find((call) => call.path === `${BASE}/documents/d1/versions` && call.method === "POST")!;
    expect(intent.body).toMatchObject({ id: "V", filename: "a.pdf", mimeType: "application/pdf", expectedSize: 10 });
    expect(intent.key).toBe("V");
    expect(fake.calls.find((call) => call.path.endsWith("/complete"))!.ifMatch).toBe('"8"');
    const writesBefore = fake.calls.length;
    await expect(repo.uploadKnowledgeFile!(C, null, "d1", new File(["x"], "a.exe", { type: "application/x-msdownload" }), "W")).rejects.toMatchObject({ code: "invalid", message: "file-type" });
    await expect(repo.uploadKnowledgeFile!(C, null, "d1", new File([new Uint8Array(10_485_761)], "a.png", { type: "image/png" }), "W")).rejects.toMatchObject({ message: "file-size" });
    expect(fake.calls).toHaveLength(writesBefore);
  });

  it("file versions: scanner unavailable (403 UNSCANNED_FILES_BLOCKED) and upload 503 are said honestly, never faked as success", async () => {
    const blocked = setup((call) => (call.path === `${BASE}/documents/d1/versions` && call.method === "POST" ? code(403, "UNSCANNED_FILES_BLOCKED") : null));
    const file = new File(["hello"], "a.txt", { type: "text/plain" });
    await expect(blocked.repo.uploadKnowledgeFile!(C, null, "d1", file, "X")).rejects.toMatchObject({ code: "forbidden", message: "scanner-unavailable" });

    const unavailable = setup((call) => {
      if (call.path === `${BASE}/documents/d1/versions` && call.method === "POST") return json(version({ id: "X", expectedSize: 5 }), 201);
      if (call.path === `${BASE}/documents/d1/versions/X`) return json(version({ id: "X", status: "REJECTED" }));
      if (call.path.endsWith("/complete")) return err(503);
      return null;
    });
    await expect(unavailable.repo.uploadKnowledgeFile!(C, null, "d1", file, "X")).rejects.toMatchObject({ status: 503 });

    const rejected = setup((call) => {
      if (call.path === `${BASE}/documents/d1/versions` && call.method === "POST") return json(version({ id: "X" }), 201);
      if (call.method === "GET" && call.path === `${BASE}/documents/d1/versions/X`) return json(version({ id: "X", status: "REJECTED" }));
      if (call.path.endsWith("/complete")) return err(422);
      return null;
    });
    await expect(rejected.repo.uploadKnowledgeFile!(C, null, "d1", file, "X")).rejects.toMatchObject({ message: "upload-rejected" });
  });

  it("file versions list reads INITIATED / READY / REJECTED as sent, drops DELETED, marks the current published one", async () => {
    const { repo } = setup((call) =>
      call.path === `${BASE}/documents/d1/versions`
        ? json({
            items: [
              version({ id: "a", status: "READY", publishedAt: "2026-12-02T00:00:00.000Z" }),
              version({ id: "b", status: "READY", publishedAt: "2026-12-03T00:00:00.000Z", createdAt: "2026-12-02T00:00:00.000Z" }),
              version({ id: "c", status: "REJECTED" }),
              version({ id: "d", status: "INITIATED" }),
              version({ id: "e", status: "DELETED" }),
            ],
            nextCursor: null,
          })
        : null,
    );
    const rows = await repo.knowledgeFileVersions!(C, null, "d1");
    expect(rows.map((row) => row.id).sort()).toEqual(["a", "b", "c", "d"]);
    expect(rows.find((row) => row.id === "b")).toMatchObject({ current: true, published: true, status: "ready" });
    expect(rows.find((row) => row.id === "a")).toMatchObject({ current: false, published: true });
    expect(rows.find((row) => row.id === "c")!.status).toBe("rejected");
    expect(rows.find((row) => row.id === "d")!.status).toBe("initiated");
  });

  it("publish file: file revision in If-Match, document revision in the body; remove refuses a published version", async () => {
    const { repo, fake } = setup((call) => {
      if (call.method === "GET" && call.path === `${BASE}/documents/d1/versions/V`) return json(version({ id: "V", status: "READY", revision: 9 }));
      if (call.method === "GET" && call.path === `${BASE}/documents/d1`) return json(document_({ revision: 12 }));
      if (call.path.endsWith("/versions/V/publish")) return json(version({ id: "V", status: "READY", publishedAt: T0, revision: 10 }));
      if (call.path.endsWith("/versions/P/remove")) return json(version());
      if (call.method === "GET" && call.path === `${BASE}/documents/d1/versions/P`) return json(version({ id: "P", status: "READY", publishedAt: T0 }));
      if (call.method === "GET" && call.path === `${BASE}/documents/d1/versions/R`) return json(version({ id: "R", revision: 5 }));
      if (call.path.endsWith("/versions/R/remove")) return json(version({ id: "R", status: "DELETED" }));
      return null;
    });
    await repo.publishKnowledgeFile!(C, null, "d1", "V");
    const publish = fake.calls.find((call) => call.path.endsWith("/publish"))!;
    expect(publish.ifMatch).toBe('"9"');
    expect(publish.body).toEqual({ documentRevision: 12 });
    await expect(repo.removeKnowledgeFile!(C, null, "d1", "P")).rejects.toMatchObject({ code: "conflict", message: "published-version" });
    expect(fake.calls.some((call) => call.path.endsWith("/versions/P/remove"))).toBe(false);
    await repo.removeKnowledgeFile!(C, null, "d1", "R");
    expect(fake.calls.find((call) => call.path.endsWith("/versions/R/remove"))!.ifMatch).toBe('"5"');
  });

  it("publish file refuses a version that is not READY before any write", async () => {
    const { repo, fake } = setup((call) => (call.path === `${BASE}/documents/d1/versions/V` ? json(version({ id: "V", status: "REJECTED" })) : call.path === `${BASE}/documents/d1` ? json(document_()) : null));
    await expect(repo.publishKnowledgeFile!(C, null, "d1", "V")).rejects.toMatchObject({ message: "not-ready" });
    expect(fake.writes()).toEqual([]);
  });

  it("download: serves the bytes under the version's own type and name", async () => {
    const { repo } = setup((call) =>
      call.path.endsWith("/download") ? new Response("hello", { status: 200, headers: { "Content-Type": "application/octet-stream" } }) : null,
    );
    const v = { id: "V", documentId: "d1", filename: "a.txt", mimeType: "text/plain", expectedSize: 5, actualSize: 5, status: "ready" as const, published: true, publishedAt: T0, createdAt: T0, revision: 1, current: true };
    const out = await repo.downloadKnowledgeFile!(C, null, "d1", v);
    expect(out.name).toBe("a.txt");
    expect(out.file.type).toBe("text/plain");
    expect(await out.file.text()).toBe("hello");
    const blocked = setup(() => code(403, "UNSCANNED_FILES_BLOCKED"));
    await expect(blocked.repo.downloadKnowledgeFile!(C, null, "d1", v)).rejects.toMatchObject({ message: "scanner-unavailable" });
  });

  it("a read that hits 429 waits Retry-After once; a write is never replayed on 429", async () => {
    let reads = 0;
    const slow = setup((call) => {
      if (call.path === `${BASE}/folders`) {
        reads += 1;
        return reads === 1 ? new Response(JSON.stringify({ error: { code: "RATE_LIMITED", message: "x", requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4" } }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "0" } }) : json({ items: [folder()], nextCursor: null });
      }
      return null;
    });
    expect(await slow.repo.knowledgeFolders!(C, null)).toHaveLength(1);
    expect(reads).toBe(2);
    const write = setup((call) => (call.method === "POST" ? err(429) : null));
    await expect(write.repo.createKnowledgeFolder!(C, null, { actionId: "a", parentId: null, title: "x" })).rejects.toBeInstanceOf(Error);
    expect(write.fake.writes()).toHaveLength(1);
    expect(RepositoryError).toBeDefined();
  });
});
