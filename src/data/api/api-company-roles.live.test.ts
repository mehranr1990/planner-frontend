import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { RepositoryError } from "../repositories";
import type { CompanyAccess, CompanyRole } from "../company-domain";
import type { CompanyRepository } from "../company-repositories";
import { createApiCompanyRepository } from "./api-company-repository";
import { createApiProjectRepositories } from "./api-project-repositories";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated two-account live check of Company roles and the CO-01…CO-06 + Leave corrections
 * (company-workspace-audit.md). Owner = API_LIVE_EMAIL; second account = API_LIVE_EMAIL_2 / API_LIVE_PASSWORD_2.
 * The owner creates a throw-away company with department Ops and invites B; B is checked as Member, Viewer,
 * Team Lead, Org Admin and Ops Department Manager on every read the screens make for that role (the same
 * capability gates as the UI). `must` = an approved workflow (any failure fails the test); `refused` = an
 * expected authorization refusal (a success fails the test). B leaves at the end; the company and B's project
 * are archived. LIVE_REPORT=<file> keeps the step log.
 */

const second = process.env.API_LIVE_EMAIL_2 && process.env.API_LIVE_PASSWORD_2 ? { email: process.env.API_LIVE_EMAIL_2, password: process.env.API_LIVE_PASSWORD_2 } : null;
const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const detail = (error: unknown) =>
  error instanceof ApiHttpError ? `HTTP ${error.status} ${error.code ?? ""}` : error instanceof RepositoryError ? `${error.code}: ${error.message}` : String(error);
const fail = (step: string, why: string) => {
  log.push({ step, result: `FAIL ${why}` });
  failures.push(`${step}: ${why}`);
};
async function must<T>(step: string, run: () => Promise<T>, info?: (value: T) => string): Promise<T | undefined> {
  try {
    const value = await run();
    log.push({ step, result: `PASS${info ? ` ${info(value)}` : ""}` });
    return value;
  } catch (error) {
    fail(step, detail(error));
    return undefined;
  }
}
async function refused(step: string, run: () => Promise<unknown>, codes = ["forbidden", "not-found"]) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    const code = error instanceof RepositoryError ? error.code : error instanceof ApiHttpError ? String(error.status) : "?";
    if (codes.includes(code)) log.push({ step, result: `PASS (refused: ${code})` });
    else fail(step, `unexpected ${detail(error)}`);
  }
}
const check = (step: string, ok: boolean, info = "") => (ok ? log.push({ step, result: `PASS${info ? ` ${info}` : ""}` }) : fail(step, info || "check failed"));
const size = (value: unknown) => (Array.isArray(value) ? `(${value.length})` : "");

/** Every read a Company screen makes for this access, gated exactly as the UI gates it; refused sections stay unasked. */
async function screens(label: string, R: CompanyRepository, cid: string, access: Extract<CompanyAccess, { status: "ok" }>, today: string) {
  const caps = access.capabilities;
  const role: CompanyRole = access.company.role;
  await must(`${label}: directory lists the company`, async () => {
    if (!(await R.list()).companies.some((c) => c.id === cid)) throw new Error("not listed");
  });
  // Overview: figures roles only; a Department Manager opens their managed department (CO-03).
  const overviewScope = caps.allDepartments ? null : (caps.managedDepartmentIds[0] ?? null);
  if (caps.modules.overview) await must(`${label}: overview (scope ${overviewScope ? "managed dept" : "company"})`, () => R.overview(cid, overviewScope, role));
  else await refused(`${label}: company overview figures (UI redirects, does not ask)`, () => R.overview(cid, null, role));
  if (caps.seeCapacity) await must(`${label}: capacity`, () => R.capacity(cid));
  else await refused(`${label}: capacity (Owner/Org Admin only; UI does not ask)`, () => R.capacity(cid));
  if (caps.modules.departments) await must(`${label}: departments`, () => R.departments(cid), size);
  if (caps.modules.people) await must(`${label}: people`, () => R.staff(cid, role), size);
  if (caps.invite) await must(`${label}: pending invitations`, () => R.pendingInvites(cid), size);
  if (caps.modules.work) {
    await must(`${label}: projects`, () => R.projects(cid, role), size);
    await must(`${label}: teams`, () => R.teams(cid), size);
    await must(`${label}: attach requests`, () => R.attachRequests(cid), size);
  }
  if (caps.modules.goals) await must(`${label}: goals`, () => R.goals(cid), size);
  if (caps.modules.resources) {
    await must(`${label}: resources`, () => R.resources(cid), size);
    await must(`${label}: resource requests`, () => R.resourceRequests(cid), size);
    await must(`${label}: rooms`, () => R.rooms(cid, today), size);
  }
  if (caps.manageResources) await must(`${label}: resource types`, () => R.resourceTypes(cid, null), size);
  if (caps.modules.knowledge) await must(`${label}: knowledge folders`, () => R.kbFolders(cid), size);
  if (caps.modules.expenses) {
    await must(`${label}: expenses`, () => R.expenses(cid), size);
    await must(`${label}: reimbursements`, () => R.reimbursements(cid), size);
  }
  if (caps.modules.approvals) {
    await must(`${label}: approvals`, () => R.approvals(cid), size);
    await must(`${label}: approval history`, () => R.approvalHistory(cid), size);
  }
  if (caps.modules.budgets) await must(`${label}: budgets`, () => R.budgets(cid), size);
  if (caps.settleReimbursements) await must(`${label}: payment runs`, () => R.paymentRuns(cid), size);
  if (caps.modules.reports) await must(`${label}: reports`, () => R.reports(cid, overviewScope), size);
  await must(`${label}: notifications`, () => R.notifications(cid), size);
  await must(`${label}: own employee file`, () => R.employeeFile(cid, access.me.id));
  if (caps.openSettings) await must(`${label}: settings`, () => R.settings(cid));
}

describe.skipIf(!liveConfigured || !second)("Company roles (live, two accounts)", () => {
  it("CO-01…CO-06 and Leave: every role's screen reads, attach in a department, leave revokes access", async () => {
    const owner = await liveSession();
    const other = await liveSession(second!);
    const A = createApiCompanyRepository(owner.client);
    const B = createApiCompanyRepository(other.client);
    const BP = createApiProjectRepositories(other.client, { today: () => other.today });
    const suffix = Date.now().toString(36).slice(-5);
    const today = owner.today;
    let cid: string | null = null;
    let projectId: string | null = null;
    const accessOf = async (R: CompanyRepository, id: string) => {
      const access = await R.access(id);
      if (access.status !== "ok") throw new Error(`access ${access.status}`);
      return access;
    };
    try {
      const created = await must("owner: create company with department Ops", () =>
        A.create({ name: `Live CO ${suffix}`, legalName: `Live CO ${suffix}`, currency: "toman", fiscalStartMonth: 1, departments: ["Ops"] }),
      );
      if (!created) throw new Error("company create failed");
      cid = created.id;
      const id = created.id;
      const ops = (await A.departments(id)).find((d) => d.name === "Ops")!;
      let ownerAccess = await accessOf(A, id);

      // CO-06: the Owner holds no seat in Ops → not one of "my" departments (inherited access/me is not admission).
      check("CO-06 owner: no department of mine without a seat", ownerAccess.myDepartmentIds.length === 0 && ownerAccess.company.departmentName === null, JSON.stringify({ my: ownerAccess.myDepartmentIds, dept: ownerAccess.company.departmentName }));

      // Invitation without staff fields → B has no staff profile.
      const before = new Set((await B.invitations()).map((entry) => entry.id));
      await must("owner: invite B (company, member, no position)", () => A.invite(id, { email: second!.email, role: "member", departmentId: "", position: "", supervisorId: null }));
      const offer = (await B.invitations()).find((entry) => !before.has(entry.id));
      if (!offer) throw new Error("B has no invitation");
      await must("B: accept invitation", async () => {
        if ((await B.acceptInvitation(offer.id)).companyId !== id) throw new Error("other company");
      });

      // CO-01: People lists the Owner and B although neither has a staff profile; no profile fields are invented.
      const people = (await must("owner: people", () => A.staff(id, "owner"))) ?? [];
      const ownerRow = people.find((p) => p.id === ownerAccess.me.id);
      const bRow = people.find((p) => p.id !== ownerAccess.me.id);
      check("CO-01 people: Owner listed (no profile)", ownerRow?.role === "owner" && ownerRow.hasProfile === false && ownerRow.position === "" && ownerRow.email === "", JSON.stringify(ownerRow));
      check("CO-01 people: B listed as member (no profile)", bRow?.role === "member" && bRow.hasProfile === false, JSON.stringify(bRow));
      if (!bRow) throw new Error("B missing from People");
      const bId = bRow.id;
      await refused("CO-01: work-profile edit without a profile is refused (UI hides it)", () => A.updateWorkProfile(id, bId, { position: "x", location: "", workHours: "", phone: null }));

      // A company goal every role can read (CO-02 for Owner / Org Admin with a seat-less department present).
      await must("owner: create company goal", () => A.createGoal(id, { level: "company", title: `Goal ${suffix}`, departmentId: null, parentId: null, krTitle: "KR", krTarget: 10 }));
      await must("CO-02 owner: goals load with a seat-less department", async () => {
        const goals = await A.goals(id);
        if (!goals.some((goal) => goal.title === `Goal ${suffix}`)) throw new Error("company goal missing");
        return goals;
      }, size);
      await screens("owner", A, id, ownerAccess, today);

      for (const role of ["member", "viewer", "lead", "admin"] as const) {
        if (role !== "member") {
          const changed = await must(`owner: set B ${role} (People role change)`, () => A.setRole(id, bId, null, role).then(() => true));
          if (!changed) continue;
        }
        const access = await must(`${role}: access`, () => accessOf(B, id), (a) => `role=${a.company.role}`);
        if (!access) continue;
        check(`${role}: role matches`, access.company.role === role, access.company.role);
        if (role === "admin") {
          // CO-05: Org Admin opens Settings (settings.manage); Lifecycle stays Owner-only.
          check("CO-05 admin: settings open, lifecycle owner-only", access.capabilities.openSettings && access.capabilities.modules.settings && !access.capabilities.lifecycle);
          await must("CO-02 admin: goals include the company goal", async () => {
            if (!(await B.goals(id)).some((goal) => goal.title === `Goal ${suffix}`)) throw new Error("missing");
          });
        } else {
          check(`${role}: no settings`, !access.capabilities.openSettings);
        }
        await screens(role, B, id, access, today);
      }

      // Department Manager the way the UI makes one: B (company member) invited into Ops as manager.
      await must("owner: set B member", () => A.setRole(id, bId, null, "member"));
      const seen = new Set((await B.invitations()).map((entry) => entry.id));
      await must("owner: invite B into Ops as manager", () => A.invite(id, { email: second!.email, role: "manager", departmentId: ops.id, position: "", supervisorId: null }));
      const deptOffer = (await B.invitations()).find((entry) => !seen.has(entry.id));
      if (deptOffer) await must("B: accept Ops invitation", () => B.acceptInvitation(deptOffer.id));
      else fail("B: Ops invitation listed", "not listed");
      const manager = await must("dept manager: access", () => accessOf(B, id));
      if (manager) {
        check("CO-06 dept manager: Ops is managed and mine", manager.capabilities.managedDepartmentIds.includes(ops.id) && manager.myDepartmentIds.includes(ops.id) && manager.company.departmentId === ops.id, JSON.stringify({ managed: manager.capabilities.managedDepartmentIds, my: manager.myDepartmentIds }));
        await screens("dept manager", B, id, manager, today);
      }
      // CO-06 (suspected count): the Owner's Departments view of Ops (B holds the Ops seat now).
      await must("CO-06 owner: Ops count and manager", async () => {
        const row = (await A.departments(id)).find((d) => d.id === ops.id);
        if (!row || row.people !== 1 || row.managerId !== bId) throw new Error(JSON.stringify(row));
        return row;
      }, (row) => `people=${row.people} manager=${row.managerName}`);
      await must("CO-06 owner: People shows B in Ops", async () => {
        const row = (await A.staff(id, "owner")).find((p) => p.id === bId);
        if (!row?.departmentIds.includes(ops.id)) throw new Error(JSON.stringify(row));
      });

      // CO-04: candidates are per department; the Owner holds no Ops seat → refusal (not an empty list).
      await refused("CO-04 owner: candidates in a seat-less department", () => A.attachCandidates(id, ops.id));
      await refused("CO-04: no department chosen → nothing requested", () => A.attachCandidates(id, ""), ["invalid"]);
      // Eligible: B = Org Admin (requestAttach) with an Ops seat proposes B's own project into Ops. The server also
      // requires the Company Owner's seat in the destination department (association snapshot), so A joins Ops.
      await must("owner: set B admin (keeps the Ops seat)", () => A.setRole(id, bId, null, "admin"));
      const mineBefore = new Set((await A.invitations()).map((entry) => entry.id));
      // A self-invitation is refused (409), so the Org Admin (B) invites the Owner into Ops.
      await must("owner: join Ops (invited by Org Admin B)", async () => {
        await B.invite(id, { email: process.env.API_LIVE_EMAIL!, role: "member", departmentId: ops.id, position: "", supervisorId: null });
        const own = (await A.invitations()).find((entry) => !mineBefore.has(entry.id));
        if (!own) throw new Error("own Ops invitation not listed");
        await A.acceptInvitation(own.id);
        const access = await accessOf(A, id);
        if (!access.myDepartmentIds.includes(ops.id)) throw new Error("Ops not mine after joining");
      });
      const project = await must("B: create own project", () =>
        BP.projectCreate.create({ name: `Live CO attach ${suffix}`, key: `C${suffix}`.toUpperCase().slice(0, 6), startDate: today, endDate: today, template: "kanban", attemptId: crypto.randomUUID() }),
      );
      if (project) {
        projectId = project.id;
        const candidates = await must("CO-04 B: candidates in Ops list B's project", async () => {
          const list = await B.attachCandidates(id, ops.id);
          if (!list.some((candidate) => candidate.id === `PROJECT:${project.id}`)) throw new Error(JSON.stringify(list));
          return list;
        }, size);
        if (candidates) {
          const request = await must("CO-04 B: request attach into Ops", () => B.requestAttach(id, `PROJECT:${project.id}`, ops.id), (r) => `state=${r.status} dept=${r.departmentName}`);
          if (request) {
            await must("CO-04 owner: the request is listed for the company", async () => {
              if (!(await A.attachRequests(id)).some((row) => row.id === request.id)) throw new Error("not listed");
            });
            await must("CO-04 owner: cancel the test request", () => A.cancelAttach(id, request.id));
          }
        }
      }

      // Leave: the Owner is refused; B leaves → access revoked everywhere.
      await refused("leave: Owner refused (transfer ownership first)", () => A.leave(id), ["forbidden", "not-found", "conflict", "invalid"]);
      await must("B: leave company", () => B.leave(id));
      await must("B after leave: access not-available", async () => {
        const access = await B.access(id);
        if (access.status === "ok") throw new Error("still ok");
        return access.status;
      }, (s) => s);
      await must("B after leave: company gone from the directory", async () => {
        if ((await B.list()).companies.some((c) => c.id === id)) throw new Error("still listed");
      });
      await refused("B after leave: goals refused", () => B.goals(id));
      await must("owner: B gone from People", async () => {
        if ((await A.staff(id, "owner")).some((p) => p.id === bId)) throw new Error("still listed");
      });
      ownerAccess = await accessOf(A, id);
      check("owner: company still active", ownerAccess.company.lifecycle === "active");
    } finally {
      if (projectId) await BP.settings.archive(projectId).catch((error: unknown) => log.push({ step: "cleanup: archive B project", result: `NOTE ${detail(error)}` }));
      if (cid) await A.archive(cid).catch((error: unknown) => log.push({ step: "cleanup: archive company", result: `NOTE ${detail(error)}` }));
      owner.end();
      other.end();
      const text = log.map((entry) => `${entry.result.startsWith("FAIL") ? "FAIL" : "    "}  ${entry.step}: ${entry.result}`).join("\n");
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, text);
      console.log(text);
    }
    expect(failures).toEqual([]);
  }, 900_000);
});
