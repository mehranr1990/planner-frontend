import { describe, expect, it } from "vitest";
import { MessagingError } from "../messaging-repositories";
import { createApiMessaging } from "./api-messaging-repository";
import { err, fakeApi, json } from "./test-support";

/* Restore admission: the list is the only source of the revision; 409 / 404 keep their meaning for the screen. */

const USER = { id: "u1", name: "Mehran Raeeszade" };
const M1 = "11111111-1111-4111-8111-111111111111";
const M2 = "22222222-2222-4222-8222-222222222222";
const row = (meetingId: string, over: Record<string, unknown> = {}) => ({ meetingId, title: "Weekly sync", sourceKind: "TEAM", sourceId: "t1", memberRevision: 7, ...over });

function restoreApi(opts: { rows?: unknown[]; restore?: () => Response } = {}) {
  return fakeApi((_call, parts) => {
    if (parts[0] !== "meetings") return err(404);
    if (parts[1] === "restorable-admissions") return json({ items: opts.rows ?? [], nextCursor: null, hasMore: false });
    if (parts[2] === "restore-admission") return opts.restore ? opts.restore() : json({ id: "mm1", revision: 8 }, 201);
    return err(404);
  });
}

describe("meetings restorable admissions (API)", () => {
  it("maps the list (source kinds lower-cased, null title kept)", async () => {
    const api = restoreApi({ rows: [row(M1), row(M2, { title: null, sourceKind: "INDEPENDENT", sourceId: null, memberRevision: 2 })] });
    expect(await createApiMessaging(api.client, USER).meetings.restorableAdmissions()).toEqual([
      { meetingId: M1, title: "Weekly sync", sourceKind: "team", sourceId: "t1", memberRevision: 7 },
      { meetingId: M2, title: null, sourceKind: "independent", sourceId: null, memberRevision: 2 },
    ]);
  });

  it("restores with the quoted memberRevision as If-Match, an Idempotency-Key and no body", async () => {
    const api = restoreApi();
    await createApiMessaging(api.client, USER).meetings.restoreAdmission(M1, 7);
    const call = api.calls.find((c) => c.method === "POST")!;
    expect(call).toMatchObject({ path: `/meetings/${M1}/restore-admission`, ifMatch: '"7"', body: {} });
    expect(call.key).toMatch(/\S{8,}/);
  });

  it("409 becomes Changed elsewhere and 404 becomes not-found (never swallowed)", async () => {
    const stale = createApiMessaging(restoreApi({ restore: () => err(409, "CONFLICT") }).client, USER).meetings;
    await expect(stale.restoreAdmission(M1, 7)).rejects.toMatchObject({ code: "invalid", message: "Changed elsewhere" });
    const gone = createApiMessaging(restoreApi({ restore: () => err(404, "NOT_FOUND") }).client, USER).meetings;
    await expect(gone.restoreAdmission(M1, 7)).rejects.toBeInstanceOf(MessagingError);
    await expect(gone.restoreAdmission(M1, 7)).rejects.toMatchObject({ code: "not-found" });
  });
});
