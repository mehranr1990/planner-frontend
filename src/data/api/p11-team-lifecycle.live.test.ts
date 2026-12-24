import { readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import type { ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { createApiTeamRepositories } from "./api-team-repositories";
import { liveSession } from "./live-support";

/*
 * Env-gated P11 live check of the Team lifecycle against the LOCAL isolated Backend (never production).
 * Who may archive / restore a Team (Backend: custody.archive = OWNER, ADMIN; shared-policy.ts permits()) and what an
 * ARCHIVED Team still answers (reads 200, writes 404, restore 200 for OWNER/ADMIN only).
 *
 * API_LIVE_P11_ACCOUNTS = JSON { to, ta, tm, tx }:
 *   to = Team Owner, ta = Team Admin ("Org Admin" of the Team), tm = plain member, tx = outsider (not in the Team).
 * API_LIVE_ORIGIN + API_LIVE_TRUSTED_ORIGIN as for the other live tests. P11_REPORT=<file> keeps the log.
 */
type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P11_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<string, Account>) : null;
const live = Boolean(process.env.API_LIVE_ORIGIN && process.env.API_LIVE_TRUSTED_ORIGIN && accounts);

const log: string[] = [];
const failures: string[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (line: string) => log.push(line);
const check = (step: string, ok: boolean, text = "") => {
  say(`${ok ? "PASS" : "FAIL"} ${step}${text ? ` | ${text}` : ""}`);
  if (!ok) failures.push(step);
};
const desc = (error: unknown) =>
  error instanceof ApiHttpError ? `HTTP ${error.status} code=${String(error.code)}` : String(error);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = { request: (m: string, p: string, init?: object) => Promise<{ data: any }> };
const raw = (client: ApiClient) => client as unknown as Raw;
async function patiently<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ApiHttpError && error.status === 429) || attempt >= 8) throw error;
      await sleep(Math.min(65_000, Math.max(5_000, (error.retryAfter ?? 11) * 1000)));
    }
  }
}
/** HTTP outcome of a raw call: status (200 for any 2xx), error code and body. */
async function probe(client: ApiClient, method: string, path: string, init?: object) {
  try {
    const r = await patiently(() => raw(client).request(method, path, init));
    return { status: 200, code: null as string | null, data: r.data };
  } catch (error) {
    if (error instanceof ApiHttpError) return { status: error.status, code: String(error.code), data: null };
    return { status: -1, code: String(error), data: null };
  }
}
const key = () => crypto.randomUUID();

describe.skipIf(!live)("P11 Team lifecycle live checks (archive / restore roles)", () => {
  it("archive and restore by role; archived reads work, writes 404", { timeout: 1_200_000 }, async () => {
    try {
      const sessions = {
        owner: await patiently(() => liveSession(accounts!.to!)),
        admin: await patiently(() => liveSession(accounts!.ta!)),
        member: await patiently(() => liveSession(accounts!.tm!)),
        outsider: await patiently(() => liveSession(accounts!.tx!)),
      };
      const client = {
        owner: sessions.owner.client,
        admin: sessions.admin.client,
        member: sessions.member.client,
        outsider: sessions.outsider.client,
      };
      const A = createApiTeamRepositories(client.owner);
      const AD = createApiTeamRepositories(client.admin);
      const M = createApiTeamRepositories(client.member);
      const suffix = Date.now().toString(36).slice(-5);
      const team = await A.teams.create({ name: `P11 lifecycle ${suffix}`, planningMode: "weekly" });
      const id = team.id;
      say(`INFO team=${id}`);

      // Setup: the Admin (only an Owner may invite an Admin) and a plain member join through invitations.
      const join = async (repos: ReturnType<typeof createApiTeamRepositories>, email: string, role: "admin" | "member") => {
        const before = new Set((await repos.teamInvitations.listMine()).map((entry) => entry.id));
        await A.teamInvitations.send(id, { emails: [email], role });
        const offer = (await repos.teamInvitations.listMine()).find((entry) => !before.has(entry.id));
        if (!offer) throw new Error(`no invitation offer for ${email}`);
        await repos.teamInvitations.accept(offer.id);
      };
      await join(AD, accounts!.ta!.email, "admin");
      await join(M, accounts!.tm!.email, "member");
      check("setup: Admin and member joined", true);

      const state = async (who: keyof typeof client) => (await probe(client[who], "get", `/api/v1/teams/${id}`)).data as { state: string; revision: number } | null;
      const lifecycle = async (who: keyof typeof client, action: "archive" | "restore") => {
        const current = await state("owner");
        return probe(client[who], "post", `/api/v1/teams/${id}/${action}`, { header: { "If-Match": `"${current!.revision}"` }, body: {} });
      };
      const writeTask = (who: keyof typeof client, label: string) =>
        probe(client[who], "post", `/api/v1/teams/${id}/tasks`, { header: { "Idempotency-Key": key() }, body: { id: crypto.randomUUID(), title: `P11 ${label} ${who}`, priority: "NONE" } });
      const refused = (status: number) => status === 403 || status === 404;

      // 1. ACTIVE: member / outsider cannot archive (existing 403 / 404 behaviour); nothing changed.
      const memberArchive = await lifecycle("member", "archive");
      check("ACTIVE: member archive refused", refused(memberArchive.status), `status=${memberArchive.status} code=${memberArchive.code}`);
      const outsiderArchive = await lifecycle("outsider", "archive");
      check("ACTIVE: outsider archive refused (404, existence hidden)", outsiderArchive.status === 404, `status=${outsiderArchive.status}`);
      check("ACTIVE: still ACTIVE after refusals", (await state("owner"))?.state === "ACTIVE");
      const createdActive = await writeTask("member", "active");
      check("ACTIVE: member creates a task", createdActive.status === 200, `status=${createdActive.status}`);
      const taskId = (createdActive.data as { id?: string } | null)?.id ?? "";

      // 2. Owner archives.
      const ownerArchive = await lifecycle("owner", "archive");
      check("Owner archives", ownerArchive.status === 200 && (await state("owner"))?.state === "ARCHIVED", `status=${ownerArchive.status}`);

      // 3. ARCHIVED: reads work for members; the outsider still sees nothing; writes 404 for everyone (even Owner/Admin).
      for (const who of ["owner", "admin", "member"] as const) {
        for (const [path, what] of [
          [`/api/v1/teams/${id}`, "team"],
          [`/api/v1/teams/${id}/tasks`, "tasks list"],
          [`/api/v1/teams/${id}/tasks/${taskId}`, "task get"],
          [`/api/v1/teams/${id}/goals`, "goals list"],
          [`/api/v1/teams/${id}/plans`, "plans list"],
          [`/api/v1/teams/${id}/memberships`, "memberships"],
          [`/api/v1/teams/${id}/access/me`, "access/me"],
          [`/api/v1/teams/${id}/notifications`, "notifications inbox"],
        ] as const) {
          const read = await probe(client[who], "get", path);
          check(`ARCHIVED: ${who} GET ${what} -> 200`, read.status === 200, `status=${read.status} code=${read.code}`);
        }
        const write = await writeTask(who, "archived");
        check(`ARCHIVED: ${who} create task -> 404 (unchanged)`, write.status === 404, `status=${write.status} code=${write.code}`);
      }
      const hidden = await probe(client.outsider, "get", `/api/v1/teams/${id}`);
      check("ARCHIVED: outsider GET team -> 404", hidden.status === 404, `status=${hidden.status}`);
      const adapterTasks = await M.teamTasks.list(id).then((rows) => ({ ok: true, n: rows.length }), (error) => ({ ok: false, n: -1, text: desc(error) }));
      check("ARCHIVED: member adapter teamTasks.list loads", adapterTasks.ok, JSON.stringify(adapterTasks));
      const access = await M.teams.access(id);
      check("ARCHIVED: member access answer is ok / archived / no write capability", access.status === "ok" && access.team.lifecycle === "archived" && !access.capabilities.createTask && !access.capabilities.restore, `status=${access.status}`);

      // 4. ARCHIVED: restore refused for a plain member and an outsider; allowed for the Admin.
      const memberRestore = await lifecycle("member", "restore");
      check("ARCHIVED: member restore refused", refused(memberRestore.status), `status=${memberRestore.status} code=${memberRestore.code}`);
      const outsiderRestore = await lifecycle("outsider", "restore");
      check("ARCHIVED: outsider restore refused (404)", outsiderRestore.status === 404, `status=${outsiderRestore.status}`);
      check("ARCHIVED: still ARCHIVED after refusals", (await state("owner"))?.state === "ARCHIVED");
      const adminAccess = await AD.teams.access(id);
      check("ARCHIVED: Admin access offers Restore", adminAccess.status === "ok" && adminAccess.capabilities.restore, `status=${adminAccess.status}`);
      const adminRestore = await lifecycle("admin", "restore");
      check("Admin restores", adminRestore.status === 200 && (await state("owner"))?.state === "ACTIVE", `status=${adminRestore.status} code=${adminRestore.code}`);

      // 5. RESTORED: writes work again; the Admin archives, the Owner restores.
      const restored = await writeTask("member", "restored");
      check("RESTORED: member creates a task again", restored.status === 200, `status=${restored.status} code=${restored.code}`);
      const adminArchive = await lifecycle("admin", "archive");
      check("Admin archives", adminArchive.status === 200 && (await state("owner"))?.state === "ARCHIVED", `status=${adminArchive.status} code=${adminArchive.code}`);
      const whileArchived = await writeTask("admin", "archived-again");
      check("ARCHIVED (by Admin): Admin create task -> 404", whileArchived.status === 404, `status=${whileArchived.status}`);
      const ownerRestore = await lifecycle("owner", "restore");
      check("Owner restores", ownerRestore.status === 200 && (await state("owner"))?.state === "ACTIVE", `status=${ownerRestore.status}`);
      const finalWrite = await writeTask("owner", "final");
      check("RESTORED: Owner creates a task", finalWrite.status === 200, `status=${finalWrite.status}`);
      await A.teamSettings.archive(id).catch(() => undefined);
    } catch (error) {
      check("lifecycle: aborted", false, desc(error));
    }
  });

  it("report", () => {
    const text = `${log.join("\n")}\nFAILURES: ${failures.length}${failures.length ? `\n- ${failures.join("\n- ")}` : ""}\n`;
    if (process.env.P11_REPORT) writeFileSync(process.env.P11_REPORT, text);
    console.log(text);
    if (live && failures.length) throw new Error(`${failures.length} lifecycle check(s) failed`);
  });
});
