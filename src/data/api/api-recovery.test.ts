import { describe, expect, it } from "vitest";
import { RecoveryError } from "../personal-services";
import { createApiRecoveryRepository } from "./api-recovery";
import { err, fakeApi, json } from "./test-support";

/* FND-1 contract fake: GET /me/recoverable-items + the existing lifecycle-job / recovery-proof / recover / restore operations. */

const ID = "11111111-1111-4111-8111-111111111111";
const soon = () => new Date(Date.now() + 3 * 86_400_000).toISOString();
const item = (over: Record<string, unknown> = {}) => ({ kind: "PROJECT", id: ID, title: "Atlas", state: "CLOSING_GRACE", recoveryDeadline: soon(), generation: 3, revision: 1, ...over });
const job = (over: Record<string, unknown> = {}) => ({ jobId: "j1", generation: 7, revision: 9, state: "CLOSING_GRACE", recoveryDeadline: soon(), nextAt: soon(), stage: null, failureCode: null, ...over });
const forbiddenPassword = () =>
  json({ error: { code: "FORBIDDEN", message: "x", requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4", details: [{ path: "", code: "REAUTHENTICATION_FAILED" }] } }, 403);

describe("recovery adapter (FND-1)", () => {
  it("lists every page of the server directory; nothing is derived on the device", async () => {
    const api = fakeApi((call) => {
      if (call.path !== "/me/recoverable-items") return err(404);
      return call.query.after ? json({ items: [item({ id: "22222222-2222-4222-8222-222222222222", kind: "TEAM" })], nextCursor: null }) : json({ items: [item()], nextCursor: "c1" });
    });
    const items = await createApiRecoveryRepository(api.client).list();
    expect(items.map((entry) => [entry.kind, entry.title])).toEqual([["PROJECT", "Atlas"], ["TEAM", "Atlas"]]);
    expect(api.calls.map((call) => call.query.after ?? null)).toEqual([null, "c1"]);
  });

  it("recovers by re-reading the live job, then proof (If-Match = live revision) and recover (proof header, live generation); the password is only in the bodies", async () => {
    const api = fakeApi((call, parts) => {
      if (call.method === "GET" && parts[2] === "lifecycle-job") return json(job());
      if (parts[3] === "recovery-proof") return json({ jobId: "j1", generation: 8, revision: 10, recoveryDeadline: soon(), proof: "PROOF-1" });
      if (parts[3] === "recover") return json({ jobId: "j1", generation: 8, revision: 11, state: "CANCELED" });
      return err(404);
    });
    await createApiRecoveryRepository(api.client).recover({ kind: "PROJECT", id: ID }, "pw-1");
    const [read, proof, recover] = api.calls;
    expect([read!.method, read!.path]).toEqual(["GET", `/projects/${ID}/lifecycle-job`]);
    expect([proof!.path, proof!.ifMatch, proof!.body]).toEqual([`/projects/${ID}/lifecycle-job/recovery-proof`, '"9"', { password: "pw-1" }]);
    expect([recover!.path, recover!.ifMatch, recover!.body]).toEqual([`/projects/${ID}/lifecycle-job/recover`, '"10"', { password: "pw-1", generation: 8 }]);
  });

  it.each([
    ["TEAM", `/teams/${ID}/lifecycle-job`],
    ["COMPANY", `/companies/${ID}/lifecycle-job`],
    ["SOCIAL_GROUP", `/social-groups/${ID}/lifecycle-job`],
    ["CONVERSATION", `/conversations/${ID}/lifecycle-job`],
    ["MEETING", `/meetings/${ID}/lifecycle-job`],
  ] as const)("%s uses its own lifecycle job path", async (kind, path) => {
    const api = fakeApi((call, parts) => {
      if (call.method === "GET") return json(job());
      if (parts.includes("recovery-proof")) return json({ jobId: "j1", generation: 8, revision: 10, recoveryDeadline: soon(), proof: "P" });
      return json({ jobId: "j1", generation: 8, revision: 11, state: "CANCELED" });
    });
    await createApiRecoveryRepository(api.client).recover({ kind, id: ID }, "pw");
    expect(api.calls.map((call) => call.path)).toEqual([path, `${path}/recovery-proof`, `${path}/recover`]);
  });

  it("a wrong password is a password error (no recover sent); a window that ended sends nothing at all", async () => {
    const wrong = fakeApi((call) => (call.method === "GET" ? json(job()) : forbiddenPassword()));
    await expect(createApiRecoveryRepository(wrong.client).recover({ kind: "TEAM", id: ID }, "bad")).rejects.toMatchObject({ code: "password" });
    expect(wrong.calls.filter((call) => call.path.endsWith("/recover"))).toHaveLength(0);

    const late = fakeApi(() => json(job({ recoveryDeadline: new Date(Date.now() - 1000).toISOString() })));
    await expect(createApiRecoveryRepository(late.client).recover({ kind: "TEAM", id: ID }, "pw")).rejects.toBeInstanceOf(RecoveryError);
    await expect(createApiRecoveryRepository(late.client).recover({ kind: "TEAM", id: ID }, "pw")).rejects.toMatchObject({ code: "ended" });
    expect(late.writes()).toEqual([]);

    const purging = fakeApi(() => json(job({ state: "PURGING" })));
    await expect(createApiRecoveryRepository(purging.client).recover({ kind: "TEAM", id: ID }, "pw")).rejects.toMatchObject({ code: "ended" });
  });

  it("maps 403 / 404 / 409 to forbidden / ended / changed and requires a password", async () => {
    for (const [status, code] of [[403, "forbidden"], [404, "ended"], [409, "changed"]] as const) {
      const api = fakeApi(() => err(status));
      await expect(createApiRecoveryRepository(api.client).recover({ kind: "COMPANY", id: ID }, "pw")).rejects.toMatchObject({ code });
    }
    await expect(createApiRecoveryRepository(fakeApi(() => err(500)).client).recover({ kind: "COMPANY", id: ID }, "")).rejects.toMatchObject({ code: "password" });
  });

  it("an Activity is restored with the freshly listed revision (no password); an unlisted one is ended", async () => {
    const api = fakeApi((call) => {
      if (call.path === "/me/recoverable-items") return json({ items: [item({ kind: "SOCIAL_ACTIVITY", revision: 12 })], nextCursor: null });
      if (call.path === `/social-activities/${ID}/restore`) return json({ id: ID }, 201);
      return err(404);
    });
    const repo = createApiRecoveryRepository(api.client);
    await repo.recover({ kind: "SOCIAL_ACTIVITY", id: ID }, "");
    const restore = api.calls.find((call) => call.method === "POST")!;
    expect([restore.path, restore.ifMatch, Boolean(restore.key)]).toEqual([`/social-activities/${ID}/restore`, '"12"', true]);
    const empty = fakeApi(() => json({ items: [], nextCursor: null }));
    await expect(createApiRecoveryRepository(empty.client).recover({ kind: "SOCIAL_ACTIVITY", id: ID }, "")).rejects.toMatchObject({ code: "ended" });
  });

  it("reads the custodian's deletion status of a just-deleted Project, Team and Company", async () => {
    const status = { spaceId: ID, state: "CLOSING_GRACE", authorizationVersion: "1", closureGeneration: 1, recoveryDeadline: soon(), jobState: "CLOSING_GRACE" };
    const api = fakeApi(() => json(status));
    const repo = createApiRecoveryRepository(api.client);
    await repo.status("PROJECT", ID);
    await repo.status("TEAM", ID);
    const read = await repo.status("COMPANY", ID);
    expect(api.calls.map((call) => call.path)).toEqual([`/projects/${ID}/lifecycle`, `/teams/${ID}/status`, `/companies/${ID}/status`]);
    expect(read).toMatchObject({ state: "CLOSING_GRACE", jobState: "CLOSING_GRACE" });
  });
});
