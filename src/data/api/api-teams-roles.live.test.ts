import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { RepositoryError } from "../repositories";
import type { TeamCapabilities } from "../team-domain";
import { createApiTeamRepositories } from "./api-team-repositories";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated two-account live check of Team roles (team-workspace-audit TW-01…TW-04).
 * Owner = API_LIVE_EMAIL; second account = API_LIVE_EMAIL_2 / API_LIVE_PASSWORD_2.
 * The owner creates a throw-away team, invites B, and B is checked as MEMBER,
 * LEAD and VIEWER, then leaves. Every step is recorded and the run continues;
 * the team is archived at the end. Read paths are the ones the screens use.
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
/** A call that must be refused (the role does not hold the right). */
async function refused(name: string, run: () => Promise<unknown>) {
  try {
    await run();
    log.push({ step: name, result: "FAIL allowed" });
  } catch (error) {
    const code = error instanceof RepositoryError ? error.code : error instanceof ApiHttpError ? String(error.status) : "?";
    log.push({ step: name, result: ["forbidden", "not-found", "invalid", "403", "404"].includes(code) ? `PASS (refused: ${code})` : `FAIL ${detail(error)}` });
  }
}
const check = (step: string, ok: boolean, info = "") => log.push({ step, result: ok ? "PASS" : `FAIL ${info}` });

describe.skipIf(!liveConfigured || !second)("Teams roles (live, two accounts)", () => {
  it("owner + MEMBER / LEAD / VIEWER on every Team screen read, assignments, invite and leave", async () => {
    const owner = await liveSession();
    const other = await liveSession(second!);
    const A = createApiTeamRepositories(owner.client);
    const B = createApiTeamRepositories(other.client);
    const suffix = Date.now().toString(36).slice(-5);
    const today = owner.today;
    let teamId: string | null = null;
    try {
      const team = await A.teams.create({ name: `Live TW ${suffix}`, planningMode: "weekly" });
      teamId = team.id;
      const id = team.id;
      check("owner: create team", !!id);

      // Invitation → recipient list → accept.
      // The recipient preview is public-safe (no team id): the new offer is the one that was not there before.
      const before = new Set((await B.teamInvitations.listMine()).map((entry) => entry.id));
      await soft("owner: invite B as member", () => A.teamInvitations.send(id, { emails: [second!.email], role: "member" }));
      const mine = await soft("B: listMine shows the offer", async () => {
        const list = await B.teamInvitations.listMine();
        const offer = list.find((entry) => !before.has(entry.id));
        if (!offer) throw new Error("offer not listed");
        return offer;
      });
      if (!mine) throw new Error("B did not receive the invitation; stopping");
      await soft("B: accept opens the team", async () => expect((await B.teamInvitations.accept(mine.id)).teamId).toBe(id));

      const roster = (await A.teamMembers.list(id)).map((row) => row);
      const bRow = roster.find((row) => row.role !== "owner");
      check("owner: roster shows B as member", bRow?.role === "member", JSON.stringify(roster.map((r) => r.role)));
      const bId = bRow!.person.id;

      /** Every read a Team screen makes for this role; nothing may fail. */
      const screens = async (role: string, caps: TeamCapabilities) => {
        await soft(`${role}: directory lists the team`, async () => expect((await B.teams.listAccessible()).teams.some((t) => t.id === id)).toBe(true));
        await soft(`${role}: members (People)`, () => B.teams.members(id));
        const rows = await soft(`${role}: member rows`, () => B.teamMembers.list(id));
        if (rows) check(`${role}: only my own row can leave`, rows.filter((row) => row.can.leave).map((row) => row.person.id).join() === bId, JSON.stringify(rows.map((r) => [r.role, r.can])));
        await soft(`${role}: work list`, () => B.teamTasks.list(id));
        await soft(`${role}: unplanned`, () => B.teamTasks.unplanned(id));
        await soft(`${role}: week plan`, () => B.teamPlans.week(id));
        await soft(`${role}: capacity week`, () => B.teamCapacity.week(id));
        await soft(`${role}: calendar range`, () => B.teamCalendar.range(id, today, today));
        await soft(`${role}: calendar overlays`, () => B.teamCalendar.overlays(id, today, today));
        await soft(`${role}: events range`, () => B.teamEvents.range(id, today, today));
        await soft(`${role}: time off`, () => B.teamEvents.timeOff(id));
        await soft(`${role}: goals`, () => B.teamGoals.list(id));
        await soft(`${role}: projects portfolio`, () => B.teams.projects(id));
        await soft(`${role}: analytics`, () => B.teamReports.summary(id, "4w"));
        await soft(`${role}: activity`, () => B.teamActivity.list(id));
        await soft(`${role}: recognition`, () => B.teamRecognition.list(id));
        await soft(`${role}: presence`, () => B.presence.list(id));
        await soft(`${role}: files library`, () => B.teamFiles.list(id));
        // TW-01: the screen asks for link requests only with linkProjects; the server keeps them Owner/Admin.
        if (!caps.linkProjects) await refused(`${role}: link requests are Owner/Admin only (UI does not ask)`, () => B.projectAssociations.requests(id));
        if (caps.invite) await soft(`${role}: pending invitations`, () => B.teamMembers.invitations(id));
        if (caps.modules.settings) await soft(`${role}: settings read`, () => B.teamSettings.get(id));
      };
      const capsOf = async () => {
        const access = await B.teams.access(id);
        if (access.status !== "ok") throw new Error(`access ${access.status}`);
        return access.capabilities;
      };

      // ── MEMBER ──
      let caps = await capsOf();
      check("member: caps (no invite / settings / link; create task)", !caps.invite && !caps.modules.settings && !caps.linkProjects && caps.createTask && !caps.assignOthers, JSON.stringify({ invite: caps.invite, settings: caps.modules.settings, link: caps.linkProjects, create: caps.createTask }));
      await screens("member", caps);

      // Assignments: owner assigns B → B accepts → B undoes the accept; a second task is declined.
      const t1 = await soft("owner: task assigned to B", () => A.teamTasks.create(id, { title: `TW assign ${suffix}`, assigneeId: bId }));
      if (t1) {
        const pending = await soft("B: sees the pending assignment", async () => {
          const { task } = await B.teamTasks.get(t1.id, {}, id);
          if (task.assignees.find((entry) => entry.person.id === bId)?.state !== "pending") throw new Error(JSON.stringify(task.assignees));
          return task;
        });
        const accepted = pending ? await soft("B: accept", () => B.teamTasks.accept(t1.id, pending.revision)) : undefined;
        if (accepted) await soft("B: undo accept (revert)", () => B.teamTasks.revertAccept(t1.id, accepted.revision));
        await soft("owner: remind B", () => A.teamTasks.remind(t1.id));
      }
      const t2 = await soft("owner: second task for B", () => A.teamTasks.create(id, { title: `TW decline ${suffix}`, assigneeId: bId }));
      if (t2) {
        const read = await soft("B: read second task", () => B.teamTasks.get(t2.id, {}, id));
        if (read) await soft("B: decline with note", () => B.teamTasks.decline(t2.id, { reason: "other", note: "live check", revision: read.task.revision }));
      }
      const own = await soft("member: create own task", () => B.teamTasks.create(id, { title: `TW own ${suffix}` }));
      await refused("member: assigning the owner is refused", () => B.teamTasks.create(id, { title: `TW x ${suffix}`, assigneeId: roster.find((r) => r.role === "owner")!.person.id }));
      // The contract has no delete: "remove" cancels, which the creator may do (task.update); the UI offers Delete to Lead+ only.
      if (own) await soft("member: cancel own task (server rule)", () => B.teamTasks.remove(own.id));

      // ── LEAD ── (TW-02 / TW-04)
      await soft("owner: B → lead", () => A.teamMembers.setRole(id, bId, "lead"));
      caps = await capsOf();
      check("lead: caps (invite, no lead/admin invite, settings, planning, no general)", caps.invite && !caps.inviteLead && !caps.inviteAdmin && caps.modules.settings && caps.editPlanning && !caps.editGeneral && !caps.linkProjects, JSON.stringify(caps));
      await screens("lead", caps);
      const settings = await soft("lead: open Settings", () => B.teamSettings.get(id));
      if (settings) {
        await soft("lead: switch planning to sprints", () => B.teamSettings.setPlanningMode(id, "sprints"));
        await soft("lead: switch planning back to weekly", () => B.teamSettings.setPlanningMode(id, "weekly"));
        await refused("lead: General (name) is refused", () => B.teamSettings.update(id, { name: `Renamed ${suffix}` }, settings.revision));
      }
      await refused("lead: inviting a Lead is refused by the server", () => B.teamInvitations.send(id, { emails: [`tw-${suffix}@example.invalid`], role: "lead" }));

      // ── VIEWER ──
      await soft("owner: B → viewer", () => A.teamMembers.setRole(id, bId, "viewer"));
      caps = await capsOf();
      check("viewer: caps (read only)", !caps.createTask && !caps.invite && !caps.modules.settings && !caps.uploadFile, JSON.stringify(caps));
      await screens("viewer", caps);
      await refused("viewer: create task is refused", () => B.teamTasks.create(id, { title: `TW v ${suffix}` }));

      // ── Leave (TW-03) ──
      await refused("owner: leave is refused (transfer only)", () => A.teamMembers.leave(id));
      await soft("B: leave team", () => B.teamMembers.leave(id));
      await soft("B: team no longer available", async () => expect((await B.teams.access(id)).status).toBe("not-available"));
      await soft("owner: roster without B", async () => expect((await A.teamMembers.list(id)).some((row) => row.person.id === bId)).toBe(false));
    } catch (error) {
      log.push({ step: "run aborted", result: detail(error) });
    } finally {
      if (teamId) await soft("cleanup: archive test team", () => A.teamSettings.archive(teamId!));
      const report = log.map((entry) => `${entry.result.startsWith("PASS") ? "PASS" : "FAIL"} | ${entry.step} | ${entry.result}`).join("\n");
      // LIVE_REPORT appends every run's steps to a file (the console is shown only for a failed run).
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, `${new Date().toISOString()}\n${report}\n`, { flag: "a" });
      console.log("\n" + report);
      await owner.end?.();
      await other.end?.();
    }
    expect(log.filter((entry) => !entry.result.startsWith("PASS"))).toEqual([]);
  }, 600_000);
});
