import { Blob as NodeBlob } from "node:buffer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newIdempotencyKey } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { RepositoryError } from "../repositories";
import { createApiProjectRepositories } from "./api-project-repositories";
import { accessMe, projectsClient } from "./api-project-shared";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated two-account live check of Project roles (FL-P01 and recipient flows).
 * Owner = API_LIVE_EMAIL; second account = API_LIVE_EMAIL_2 / API_LIVE_PASSWORD_2.
 * Every step is recorded (PASS / FAIL with status) and the run continues, so one
 * report shows every role defect. Created projects are archived at the end.
 */

const second = process.env.API_LIVE_EMAIL_2 && process.env.API_LIVE_PASSWORD_2 ? { email: process.env.API_LIVE_EMAIL_2, password: process.env.API_LIVE_PASSWORD_2 } : null;
const log: { step: string; result: string }[] = [];
const detail = (error: unknown) =>
  error instanceof ApiHttpError ? `HTTP ${error.status} ${error.code ?? ""}` : error instanceof RepositoryError ? `${error.code}: ${error.message}` : String(error);
async function soft<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    const value = await run();
    log.push({ step: name, result: "PASS" });
    return value;
  } catch (error) {
    log.push({ step: name, result: `FAIL ${detail(error)}` });
    return undefined;
  }
}
const note = (step: string, result: string) => log.push({ step, result });
/** Unread + read PROJECT items in the recipient's invitation notification feed (the bell). */
const fetchFeed = async (client: import("@/api/client").ApiClient) =>
  ((await (client.request as unknown as (m: string, p: string, i: unknown) => Promise<{ data: { items: unknown[] } }>)("get", "/api/v1/invitation-notifications", { query: { kind: "PROJECT", limit: 20 } })).data.items.length);
// 1×1 transparent PNG.
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

describe.skipIf(!liveConfigured || !second)("Projects roles (live, two accounts)", () => {
  // jsdom ships its own Blob, which Node fetch cannot send (it posts "[object Blob]"): use the native one, as a browser pairs Blob with its own fetch.
  const jsdomBlob = globalThis.Blob;
  beforeAll(() => {
    globalThis.Blob = NodeBlob as unknown as typeof Blob;
  });
  afterAll(() => {
    globalThis.Blob = jsdomBlob;
  });
  it("owner invites MEMBER / VIEWER; recipient screens, assignments, files", async () => {
    const owner = await liveSession();
    const other = await liveSession(second!);
    const A = createApiProjectRepositories(owner.client, { today: () => owner.today });
    const B = createApiProjectRepositories(other.client, { today: () => other.today });
    const apiA = projectsClient(owner.client);
    const apiB = projectsClient(other.client);
    const suffix = Date.now().toString(36).slice(-4).toUpperCase();
    const created: string[] = [];
    const today = owner.today;
    try {
      const make = async (letter: string) => {
        const project = await A.projectCreate.create({ name: `Live ${letter} ${suffix}`, key: `${letter}${suffix}`, startDate: today, endDate: today, template: "kanban", attemptId: crypto.randomUUID() });
        created.push(project.id);
        return project.id;
      };
      const pm = await make("M");
      const pv = await make("V");
      const pd = await make("D");

      // ── Invitations: recipient side (one offer at a time; the list is public-safe, OD-4) ──
      for (const stale of (await soft("B invitations listMine (before)", () => B.invitations.listMine())) ?? [])
        await soft("B decline leftover offer (with note)", () => B.invitations.decline(stale.id, "Live check"));
      for (const [label, projectId, role] of [
        ["member", pm, "member"],
        ["viewer", pv, "viewer"],
        ["decline", pd, "member"],
      ] as const) {
        await soft(`A invite B (${label})`, () => A.memberInvites.send(projectId, [second!.email], role));
        const offers = (await soft(`B listMine (${label})`, () => B.invitations.listMine())) ?? [];
        if (label === "member")
          await soft("B bell feed PROJECT", async () => {
            const response = await fetchFeed(other.client);
            note("B bell feed PROJECT items", String(response));
          });
        if (offers.length !== 1) {
          note(`B offer (${label})`, `FAIL ${offers.length} pending`);
          continue;
        }
        if (label === "decline") await soft("B decline with note", () => B.invitations.decline(offers[0]!.id, "Live check"));
        else await soft(`B accept (${label}) → opens the right project`, async () => expect((await B.invitations.accept(offers[0]!.id)).projectId).toBe(projectId));
      }
      await soft("A members list shows B", async () => expect((await A.members.list(pm)).length).toBe(2));

      // ── Owner prepares tasks; one assigned to B ──
      const raw = (title: string) =>
        apiA.request("post", "/api/v1/projects/{id}/tasks", { path: { id: pm }, header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: crypto.randomUUID(), title } }).then((r) => r.data);
      const t1 = await raw("Assigned to B");
      const t2 = await raw("Assigned to B (decline)");
      await raw("Unassigned");
      const bAccess = await accessMe(apiB, pm);
      note("B role / capabilities", `${bAccess.role} ${bAccess.capabilities.join(" ")}`);
      for (const task of [t1, t2]) {
        const row = await A.projectTasks.get(pm, task.id);
        await soft(`A assign B → ${task.title}`, () => A.projectTasks.update(pm, task.id, { assigneeIds: [bAccess.accessId] }, row.revision));
      }
      await soft("A remind B", () => A.assignments.remind(pm, t1.id));

      // ── Recipient (MEMBER) screens through the frontend adapters ──
      for (const [label, projectId, R] of [
        ["MEMBER", pm, B],
        ["VIEWER", pv, B],
      ] as const) {
        await soft(`${label} access gate`, () => R.projects.access(projectId));
        await soft(`${label} overview KPIs`, () => R.projects.summary(projectId));
        await soft(`${label} task list`, () => R.projectTasks.list(projectId));
        await soft(`${label} board counts`, () => R.projectTasks.countByStatus(projectId));
        await soft(`${label} milestones phase rows`, () => R.milestones.phaseRows(projectId));
        await soft(`${label} members`, () => R.members.list(projectId));
        await soft(`${label} workload`, () => R.workload.byWeek(projectId, { from: today, weeks: 1 }));
        await soft(`${label} analytics`, () => R.reports.summary(projectId, { range: "4w", weekStartsOn: 6 }));
        await soft(`${label} timeline/schedule`, () => R.schedule.graph(projectId));
        await soft(`${label} risks`, () => R.risks.list(projectId));
        await soft(`${label} files`, () => R.files.list(projectId));
        await soft(`${label} activity`, () => R.activity.list(projectId, { limit: 10 }));
      }
      await soft("MEMBER task detail", () => B.taskDetails.get(pm, t1.id));
      await soft("MEMBER my assignments (listMine)", () => B.assignments.listMine(pm));
      await soft("MEMBER accept (seam)", () => B.assignments.accept(pm, t1.id, 1));
      await soft("MEMBER decline (seam)", () => B.assignments.decline(pm, t2.id, { reason: "no-capacity", note: "Live", revision: 1 }));
      // Server-side truth for the same actions (own projection, member-readable).
      await soft("MEMBER /me/work/assignments (raw)", async () => {
        const { data } = await apiB.request("get", "/api/v1/me/work/assignments", { query: { limit: 50 } });
        note("MEMBER own pending (raw)", String(data.items.filter((item) => item.assignment.projectId === pm).length));
      });

      // ── Files with real bytes ──
      const file = await soft("A upload PNG", () => A.files.upload(pm, { name: "live.png", sizeBytes: PNG.byteLength, folderId: null, file: new Blob([PNG], { type: "image/png" }) }));
      if (file) {
        await soft("A download PNG", async () => expect((await A.files.download(pm, file.id)).size).toBe(PNG.byteLength));
        await soft("MEMBER download PNG", async () => expect((await B.files.download(pm, file.id)).size).toBe(PNG.byteLength));
      }
      // Raw diagnosis: which request rejects the upload, with status / code / details / requestId.
      await soft("A upload PNG (raw diagnosis)", async () => {
        const target = { kind: "PROJECT", id: pm } as const;
        const fileId = crypto.randomUUID();
        const call = async (name: string, run: () => Promise<unknown>) => {
          try {
            note(`raw ${name}`, `OK ${JSON.stringify(await run()).slice(0, 160)}`);
          } catch (error) {
            note(`raw ${name}`, error instanceof ApiHttpError ? `HTTP ${error.status} ${error.code} ${JSON.stringify(error.details)} req ${error.requestId}` : String(error));
            throw error;
          }
        };
        await call("files/config", async () => (await apiA.request("get", "/api/v1/projects/{projectId}/files/config", { path: { projectId: pm } })).data);
        await call("POST files", async () =>
          (await apiA.request("post", "/api/v1/projects/{projectId}/files", {
            path: { projectId: pm },
            header: { "Idempotency-Key": newIdempotencyKey() },
            body: { id: fileId, filename: "raw.png", mimeType: "image/png", expectedSize: PNG.byteLength, target, folderId: null },
          })).data,
        );
        await call("complete", async () =>
          (await apiA.request("post", "/api/v1/projects/{projectId}/content/{targetKind}/{targetId}/files/{fileId}/complete", {
            path: { projectId: pm, targetKind: "PROJECT", targetId: pm, fileId },
            body: new Blob([PNG], { type: "image/png" }) as never,
          })).data,
        );
      });
      // Same PNG through the Personal file pipeline (same storage + scanner) and the Project pipeline with Uint8Array bytes.
      await soft("A Personal /files upload PNG (comparison)", async () => {
        const { data: started } = await owner.client.request("post", "/api/v1/files/uploads", {
          header: { "Idempotency-Key": newIdempotencyKey() },
          body: { filename: "cmp.png", mimeType: "image/png", expectedSize: PNG.byteLength },
        });
        try {
          const { data } = await owner.client.request("post", "/api/v1/files/{id}/complete", { path: { id: started.id }, body: new Blob([PNG], { type: "image/png" }) });
          note("Personal complete", `OK ${data.status}`);
        } catch (error) {
          note("Personal complete", detail(error) + (error instanceof ApiHttpError ? ` req ${error.requestId}` : ""));
          throw error;
        }
      });
      await soft("A Project complete with Uint8Array body", async () => {
        const fileId = crypto.randomUUID();
        await apiA.request("post", "/api/v1/projects/{projectId}/files", {
          path: { projectId: pm },
          header: { "Idempotency-Key": newIdempotencyKey() },
          body: { id: fileId, filename: "u8.png", mimeType: "image/png", expectedSize: PNG.byteLength, target: { kind: "PROJECT", id: pm }, folderId: null },
        });
        try {
          await apiA.request("post", "/api/v1/projects/{projectId}/content/{targetKind}/{targetId}/files/{fileId}/complete", {
            path: { projectId: pm, targetKind: "PROJECT", targetId: pm, fileId },
            body: PNG as never,
          });
          note("Project complete (Uint8Array)", "OK");
        } catch (error) {
          note("Project complete (Uint8Array)", detail(error) + (error instanceof ApiHttpError ? ` req ${error.requestId}` : ""));
          throw error;
        }
      });
      await soft("A upload text/plain (seam)", () => A.files.upload(pm, { name: "live.txt", sizeBytes: 6, folderId: null, file: new Blob(["hello\n"], { type: "text/plain" }) }));
      await soft("A upload 8-byte dummy PDF (old test input)", () =>
        A.files.upload(pm, { name: "a.pdf", sizeBytes: 8, folderId: null, file: new Blob(["%PDF-1.4"], { type: "application/pdf" }) }),
      );

      // ── Manual status, capacity, timeline (owner) ──
      await soft("A manual status → IN_PROGRESS", () => A.projects.setManualStatus(pm, "active"));
      await soft("A schedule graph", () => A.schedule.graph(pm));
      await soft("A capacity read", () => A.capacity.template(pm, bAccess.accessId));
    } finally {
      for (const projectId of created) await A.settings.archive(projectId).catch((error) => note(`archive ${projectId.slice(0, 8)}`, `FAIL ${detail(error)}`));
      owner.end();
      other.end();
      const line = `ROLES ${JSON.stringify(log)}\n`;
      console.log(line);
      if (process.env.LIVE_REPORT) (await import("node:fs")).appendFileSync(process.env.LIVE_REPORT, line);
    }
  }, 900_000);
});
