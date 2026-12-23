import { describe, expect, it } from "vitest";
import { RepositoryError } from "../repositories";
import type { FinanceScope } from "./api-company-finance";
import { createCompanyStaffPrivacy, downloadName } from "./api-company-staff-privacy";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* P06-D: paths, headers, bodies, refusal mapping and honesty of the staff privacy adapter against contract fakes. */

const C = "c1";
const ROOT = "root-scope";
const DEPT = "dept-scope";
const scopes: FinanceScope[] = [
  { scopeId: ROOT, departmentId: null, name: "Acme", meAccessId: "me-root", meGeneration: 1, meRoles: ["OWNER"] },
  { scopeId: DEPT, departmentId: "d1", name: "Ops", meAccessId: "me-dept", meGeneration: 3, meRoles: ["OWNER"] },
];
const T0 = "2026-12-01T00:00:00.000Z";
const X = `/companies/c1/contexts`;

const member = (over: Record<string, unknown> = {}) => ({
  id: "seat-root", spaceId: "sp", scopeId: ROOT, actorId: "actor-1", memberRole: "MEMBER", state: "ACTIVE", generation: 2, revision: 1, role: "MEMBER", displayName: "Katy", createdAt: T0, updatedAt: T0, ...over,
});
const profile = (over: Record<string, unknown> = {}) => ({
  id: "p1", spaceId: "sp", scopeId: ROOT, member: { accessId: "me-root", generation: 1 }, position: null, supervisor: null, workStatus: "ACTIVE", workEmail: null, redactedAt: null, revision: 5, createdAt: T0, updatedAt: T0, ...over,
});
const doc = (over: Record<string, unknown> = {}) => ({ id: "doc1", title: "Contract", kind: "OTHER", filename: "c.pdf", size: 3, status: "READY", revision: 9, createdAt: T0, ...over });
const own = { profileId: "p1", departmentId: null, contextName: "Acme", published: false, redacted: false };

function setup(handle: (call: FakeCall, parts: string[]) => Response | null) {
  const fake = fakeApi((call, parts) => handle(call, parts) ?? json({ items: [], nextCursor: null }));
  const repo = createCompanyStaffPrivacy(fake.client as unknown as Parameters<typeof createCompanyStaffPrivacy>[0], async () => scopes);
  return { fake, repo: repo as Required<typeof repo> };
}
const failure = async (call: () => Promise<unknown>) => call().then(() => null, (error: unknown) => error as RepositoryError);

describe("P06-D · staff privacy adapter", () => {
  it("ownStaffProfiles: only the caller's own seat per context (accessId and generation)", async () => {
    const { repo } = setup((call) => {
      if (call.path === `${X}/${ROOT}/staff-profiles`) return json({ items: [profile(), profile({ id: "p9", member: { accessId: "someone", generation: 1 } })], nextCursor: null });
      if (call.path === `${X}/${DEPT}/staff-profiles`) return json({ items: [profile({ id: "p2", member: { accessId: "me-dept", generation: 3 }, workEmail: "a@b.co" }), profile({ id: "p3", member: { accessId: "me-dept", generation: 1 } })], nextCursor: null });
      return null;
    });
    expect(await repo.ownStaffProfiles!(C)).toEqual([
      { profileId: "p1", departmentId: null, contextName: "Acme", published: false, redacted: false },
      { profileId: "p2", departmentId: "d1", contextName: "Ops", published: true, redacted: false },
    ]);
  });

  it("staffProfileTargets: only contexts the caller manages where the person has an active seat and no profile", async () => {
    const { repo } = setup((call) => {
      if (call.path === `${X}/${ROOT}/members`) return json({ items: [member()], nextCursor: null });
      if (call.path === `${X}/${DEPT}/members`) return json({ items: [member({ id: "seat-dept", scopeId: DEPT })], nextCursor: null });
      if (call.path === `${X}/${ROOT}/staff-profiles`) return json({ items: [profile({ member: { accessId: "seat-root", generation: 2 } })], nextCursor: null });
      return null;
    });
    expect(await repo.staffProfileTargets!(C, "seat-root")).toEqual([{ departmentId: "d1", contextName: "Ops" }]);
  });

  it("staffProfileTargets: a plain member manages nothing, so nothing is offered and nothing is read", async () => {
    const fake = fakeApi(() => json({ items: [], nextCursor: null }));
    const repo = createCompanyStaffPrivacy(fake.client as never, async () => scopes.map((scope) => ({ ...scope, meRoles: ["MEMBER"] }))) as Required<Partial<ReturnType<typeof createCompanyStaffPrivacy>>>;
    expect(await repo.staffProfileTargets!(C, "seat-root")).toEqual([]);
    expect(fake.calls).toHaveLength(0);
  });

  it("createStaffProfile: the seat of THAT context (accessId + generation), one id as resource id and Idempotency-Key", async () => {
    const { repo, fake } = setup((call) => {
      if (call.path === `${X}/${ROOT}/members`) return json({ items: [member()], nextCursor: null });
      if (call.path === `${X}/${DEPT}/members`) return json({ items: [member({ id: "seat-dept", scopeId: DEPT, generation: 4 })], nextCursor: null });
      if (call.method === "POST") return json(profile({ id: "act-1" }), 201);
      return null;
    });
    await repo.createStaffProfile!(C, { actionId: "act-1", personId: "seat-root", departmentId: "d1", position: "  Designer ", workStatus: "ACTIVE" });
    const post = fake.calls.find((call) => call.method === "POST")!;
    expect(post.path).toBe(`${X}/${DEPT}/staff-profiles`);
    expect(post.key).toBe("act-1");
    expect(post.body).toEqual({ id: "act-1", member: { accessId: "seat-dept", generation: 4 }, position: "Designer", supervisor: null, workStatus: "ACTIVE" });
  });

  it("createStaffProfile: an ineligible person writes nothing; 409 / 413 / 403 are said as what they are", async () => {
    const none = setup((call) => (call.path.endsWith("/members") ? json({ items: [], nextCursor: null }) : null));
    expect((await failure(() => none.repo.createStaffProfile!(C, { actionId: "a", personId: "x", departmentId: null, position: null, workStatus: "ACTIVE" })))?.message).toBe("member-ineligible");
    expect(none.fake.writes()).toEqual([]);
    for (const [status, key] of [[409, "profile-exists"], [413, "profile-limit"], [403, "profile-forbidden"]] as const) {
      const { repo } = setup((call) => (call.path.endsWith("/members") ? json({ items: [member()], nextCursor: null }) : call.method === "POST" ? err(status) : null));
      expect((await failure(() => repo.createStaffProfile!(C, { actionId: "a", personId: "seat-root", departmentId: null, position: null, workStatus: "ACTIVE" })))?.message).toBe(key);
    }
  });

  it("setWorkContactPublished: If-Match from a fresh read, body is only { published }", async () => {
    const { repo, fake } = setup((call) => (call.method === "GET" ? json(profile({ revision: 7 }), 200, '"7"') : json(profile({ revision: 8, workEmail: "a@b.co" }))));
    await repo.setWorkContactPublished!(C, own, true);
    const put = fake.calls.find((call) => call.method === "PUT")!;
    expect(put.path).toBe(`${X}/${ROOT}/staff-profiles/p1/work-contact`);
    expect(put.ifMatch).toBe('"7"');
    expect(put.body).toEqual({ published: true });
  });

  it("setWorkContactPublished: a stale 409 is re-read and re-sent once; an unchanged revision is not replayed; 403 on publish = no work e-mail", async () => {
    let revision = 7;
    let puts = 0;
    const stale = setup((call) => {
      if (call.method === "GET") return json(profile({ revision }));
      puts += 1;
      if (puts === 1) {
        revision = 8;
        return err(409);
      }
      return json(profile({ revision: 9 }));
    });
    await stale.repo.setWorkContactPublished!(C, own, false);
    expect(stale.fake.calls.filter((call) => call.method === "PUT").map((call) => call.ifMatch)).toEqual(['"7"', '"8"']);

    const same = setup((call) => (call.method === "GET" ? json(profile()) : err(409)));
    expect((await failure(() => same.repo.setWorkContactPublished!(C, own, true)))?.message).toBe("changed");
    expect(same.fake.calls.filter((call) => call.method === "PUT")).toHaveLength(1);

    const forbidden = setup((call) => (call.method === "GET" ? json(profile()) : err(403)));
    expect((await failure(() => forbidden.repo.setWorkContactPublished!(C, own, true)))?.message).toBe("no-work-email");
  });

  it("eraseStaffProfile: one POST with the fresh revision; an already erased profile sends nothing", async () => {
    const { repo, fake } = setup((call) => (call.method === "GET" ? json(profile({ revision: 5 })) : json(profile({ revision: 6, redactedAt: T0 }))));
    await repo.eraseStaffProfile!(C, own);
    const post = fake.calls.find((call) => call.method === "POST")!;
    expect(post.path).toBe(`${X}/${ROOT}/staff-profiles/p1/erase`);
    expect(post.ifMatch).toBe('"5"');
    const done = setup(() => json(profile({ redactedAt: T0 })));
    await done.repo.eraseStaffProfile!(C, own);
    expect(done.fake.writes()).toEqual([]);
  });

  it("eraseStaffProfile: 409 with an unchanged revision is a retention hold, a changed one says changed; never re-sent; 403 is self-only", async () => {
    const held = setup((call) => (call.method === "GET" ? json(profile({ revision: 5 })) : err(409)));
    expect((await failure(() => held.repo.eraseStaffProfile!(C, own)))?.message).toBe("erasure-held");
    expect(held.fake.writes()).toHaveLength(1);

    let revision = 5;
    const moved = setup((call) => {
      if (call.method === "GET") return json(profile({ revision }));
      revision = 6;
      return err(409);
    });
    expect((await failure(() => moved.repo.eraseStaffProfile!(C, own)))?.message).toBe("changed");
    expect(moved.fake.writes()).toHaveLength(1);

    const other = setup((call) => (call.method === "GET" ? json(profile()) : err(403)));
    const refusal = await failure(() => other.repo.eraseStaffProfile!(C, own));
    expect(refusal).toMatchObject({ code: "forbidden", message: "erase-self-only" });
  });

  it("eraseEmployeeCase: reads the case in the company context, POSTs erase with its revision and an empty body", async () => {
    const row = { id: "case1", revision: 4, redactedAt: null };
    const { repo, fake } = setup((call) => (call.method === "GET" ? json(row) : json({ ...row, revision: 5, redactedAt: T0 })));
    await repo.eraseEmployeeCase!(C, "case1");
    const post = fake.calls.find((call) => call.method === "POST")!;
    expect(post.path).toBe(`${X}/${ROOT}/employee-cases/case1/erase`);
    expect(post.ifMatch).toBe('"4"');
    expect(post.body).toEqual({});
    const held = setup((call) => (call.method === "GET" ? json(row) : err(409)));
    expect((await failure(() => held.repo.eraseEmployeeCase!(C, "case1")))?.message).toBe("erasure-held");
  });

  it("downloadEmployeeDocument: the real bytes and the name from filename*; a bare 403 / 404 stay refusals", async () => {
    const { repo, fake } = setup(() => new Response("abc", { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="download"; filename*=UTF-8''%D9%82%D8%B1%D8%A7%D8%B1.pdf` } }));
    const result = await repo.downloadEmployeeDocument!(C, "s1", { id: "doc1", name: "Contract" });
    expect(fake.calls[0]!.path).toBe("/companies/c1/employee-files/s1/documents/doc1/download");
    expect(result.name).toBe("قرار.pdf");
    expect(await result.file.text()).toBe("abc");
    const refused = setup(() => err(403));
    expect(await failure(() => refused.repo.downloadEmployeeDocument!(C, "s1", { id: "doc1", name: "Contract" }))).toMatchObject({ code: "forbidden", message: "download-refused" });
    const gone = setup(() => err(404));
    expect((await failure(() => gone.repo.downloadEmployeeDocument!(C, "s1", { id: "doc1", name: "Contract" })))?.message).toBe("download-unavailable");
  });

  it("downloadName: falls back to the document name when there is no usable filename*", () => {
    expect(downloadName(null, "Contract")).toBe("Contract");
    expect(downloadName(`attachment; filename="download"`, "Contract")).toBe("Contract");
    expect(downloadName(`attachment; filename*=UTF-8''%E0%A4%A`, "Contract")).toBe("Contract");
  });

  it("removeEmployeeDocument: re-reads the file for the FILE revision, empty body, no reason, sent once", async () => {
    const { repo, fake } = setup((call) =>
      call.method === "GET" ? json({ status: "open", subjectAccessId: "s1", own: false, access: { kind: "HR", expiresAt: T0 }, canAddDocument: true, documents: [doc()], log: [] }) : json({ id: "doc1", removed: true }),
    );
    await repo.removeEmployeeDocument!(C, "s1", "doc1");
    const post = fake.calls.find((call) => call.method === "POST")!;
    expect(post.path).toBe("/companies/c1/employee-files/s1/documents/doc1/remove");
    expect(post.ifMatch).toBe('"9"');
    expect(post.body).toEqual({});
  });

  it("removeEmployeeDocument: sealed or vanished writes nothing; 403 = HR grant only; 409 asks to reload and is not re-sent", async () => {
    const sealed = setup(() => json({ status: "sealed", subjectAccessId: "s1", requested: false }));
    expect((await failure(() => sealed.repo.removeEmployeeDocument!(C, "s1", "doc1")))?.message).toBe("remove-hr-only");
    expect(sealed.fake.writes()).toEqual([]);
    const open = (documents: unknown[]) => json({ status: "open", subjectAccessId: "s1", own: true, access: { kind: "SELF", expiresAt: null }, canAddDocument: false, documents, log: [] });
    const gone = setup(() => open([]));
    expect((await failure(() => gone.repo.removeEmployeeDocument!(C, "s1", "doc1")))?.message).toBe("document-gone");
    const self = setup((call) => (call.method === "GET" ? open([doc()]) : err(403)));
    expect(await failure(() => self.repo.removeEmployeeDocument!(C, "s1", "doc1"))).toMatchObject({ code: "forbidden", message: "remove-hr-only" });
    const stale = setup((call) => (call.method === "GET" ? open([doc()]) : err(409)));
    expect((await failure(() => stale.repo.removeEmployeeDocument!(C, "s1", "doc1")))?.message).toBe("changed");
    expect(stale.fake.writes()).toHaveLength(1);
  });

  it("public reasons: SENSITIVE_ERASURE_DISPOSITION_REQUIRED is a hold at once (no re-read), also for a document removal; UNSCANNED_FILES_BLOCKED is scanning, a plain 403 is not", async () => {
    const held = setup((call) => (call.method === "GET" ? json(profile({ revision: 5 })) : err(409, "SENSITIVE_ERASURE_DISPOSITION_REQUIRED")));
    expect((await failure(() => held.repo.eraseStaffProfile!(C, own)))?.message).toBe("erasure-held");
    expect(held.fake.calls.filter((call) => call.method === "GET")).toHaveLength(1);
    expect(held.fake.writes()).toHaveLength(1);

    const row = { id: "case1", revision: 4, redactedAt: null };
    const caseHeld = setup((call) => (call.method === "GET" ? json(row) : err(409, "SENSITIVE_ERASURE_DISPOSITION_REQUIRED")));
    expect((await failure(() => caseHeld.repo.eraseEmployeeCase!(C, "case1")))?.message).toBe("erasure-held");

    const openFile = json({ status: "open", subjectAccessId: "s1", own: false, access: { kind: "HR", expiresAt: T0 }, canAddDocument: true, documents: [doc()], log: [] });
    const removal = setup((call) => (call.method === "GET" ? openFile.clone() : err(409, "SENSITIVE_ERASURE_DISPOSITION_REQUIRED")));
    expect(await failure(() => removal.repo.removeEmployeeDocument!(C, "s1", "doc1"))).toMatchObject({ code: "conflict", message: "remove-held" });
    expect(removal.fake.writes()).toHaveLength(1);

    const scan = setup(() => err(403, "UNSCANNED_FILES_BLOCKED"));
    expect(await failure(() => scan.repo.downloadEmployeeDocument!(C, "s1", { id: "doc1", name: "Contract" }))).toMatchObject({ code: "forbidden", message: "scan-unavailable" });
    const plain = setup(() => err(403, "FORBIDDEN"));
    expect((await failure(() => plain.repo.downloadEmployeeDocument!(C, "s1", { id: "doc1", name: "Contract" })))?.message).toBe("download-refused");
  });

  it("eraseEmployeeCase: the subject's own erase is refused (403) and said as not allowed, sent once", async () => {
    const row = { id: "case1", revision: 4, redactedAt: null };
    const { repo, fake } = setup((call) => (call.method === "GET" ? json(row) : err(403, "FORBIDDEN")));
    expect(await failure(() => repo.eraseEmployeeCase!(C, "case1"))).toMatchObject({ code: "forbidden", message: "case-erase-forbidden" });
    expect(fake.writes()).toHaveLength(1);
  });
});
