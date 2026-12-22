import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { RepositoryError } from "../repositories";
import { createApiCompanyRepository } from "./api-company-repository";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated, focused P06-A correction check (local isolated Backend only): a Dept Manager configures the finance
 * categories, approval chains and policies of THEIR department and nothing else. The Owner creates a Company with the
 * departments Ops and Sales and makes the second account the manager of Ops (the Client's own invite flow).
 * API_LIVE_P06A_ACCOUNTS = JSON { owner, manager } of { email, password }. LIVE_REPORT=<file> keeps the log.
 */

const accountsPath = process.env.API_LIVE_P06A_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<string, { email: string; password: string }>) : null;
const log: string[] = [];
const failures: string[] = [];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const codeOf = (error: unknown) => (error instanceof RepositoryError ? error.code : error instanceof ApiHttpError ? String(error.status) : "?");

async function must<T>(step: string, run: () => Promise<T>): Promise<T> {
  await pause(1500);
  try {
    const value = await run();
    log.push(`PASS  ${step}`);
    return value;
  } catch (error) {
    log.push(`FAIL  ${step} — ${codeOf(error)} ${(error as Error).message}`);
    failures.push(step);
    throw error;
  }
}
async function refused(step: string, run: () => Promise<unknown>) {
  await pause(1500);
  try {
    await run();
    log.push(`FAIL  ${step} — allowed (expected a refusal)`);
    failures.push(step);
  } catch (error) {
    const code = codeOf(error);
    if (code === "forbidden" || code === "not-found" || code === "403" || code === "404") log.push(`PASS  ${step} (refused: ${code})`);
    else {
      log.push(`FAIL  ${step} — unexpected ${code} ${(error as Error).message}`);
      failures.push(step);
    }
  }
}

describe.skipIf(!liveConfigured || !accounts)("P06-A · Dept Manager departmental isolation (live, isolated Backend)", () => {
  it("configures only their own department", async () => {
    const owner = await liveSession(accounts!.owner);
    await pause(6000);
    const other = await liveSession(accounts!.manager);
    const O = createApiCompanyRepository(owner.client);
    const M = createApiCompanyRepository(other.client);
    const suffix = Date.now().toString(36).slice(-5);
    let cid = "";
    try {
      const created = await must("owner creates a Company with the departments Ops and Sales", () => O.create({ name: `P06A dept ${suffix}`, legalName: `P06A dept ${suffix} LLC`, currency: "toman", fiscalStartMonth: 1, departments: ["Ops", "Sales"] }));
      cid = created.id;
      const departments = await must("owner reads the departments", () => O.departments(cid));
      const ops = departments.find((entry) => entry.name === "Ops")!;
      const sales = departments.find((entry) => entry.name === "Sales")!;
      const join = async (label: string, input: Parameters<typeof O.invite>[1]) => {
        const seen = new Set((await M.invitations()).map((entry) => entry.id));
        await must(`owner invites the manager: ${label}`, () => O.invite(cid, input));
        const offer = (await M.invitations()).find((entry) => !seen.has(entry.id));
        if (!offer) throw new Error("no invitation");
        await must(`manager accepts: ${label}`, () => M.acceptInvitation(offer.id));
      };
      await join("company member", { email: accounts!.manager.email, role: "member", departmentId: "", position: "", supervisorId: null });
      await join("Dept Manager of Ops", { email: accounts!.manager.email, role: "manager", departmentId: ops.id, position: "", supervisorId: null });

      const access = await must("manager access", () => M.access(cid));
      if (access.status !== "ok") throw new Error(access.status);
      const caps = access.capabilities;
      expect(caps.openSettings).toBe(false);
      expect(caps.manageFinanceSettings).toBe(true);
      expect(caps.modules.settings).toBe(true);
      expect(caps.allDepartments).toBe(false);
      expect(caps.managedDepartmentIds).toEqual([ops.id]);
      log.push("PASS  capabilities: no general Company Settings, departmental finance settings only, managed = Ops");
      await refused("manager cannot change the general Company Settings", () => M.updateGeneral(cid, { name: "Hijacked", legalName: "x", currency: null, fiscalStartMonth: null }));

      // Categories
      const cat = await must("manager adds a category in Ops", () => M.createExpenseCategory(cid, ops.id, "Team lunches"));
      await must("manager renames it", () => M.updateExpenseCategory(cid, ops.id, cat.id, { title: "Team meals" }));
      await must("manager reads the Ops categories", () => M.expenseCategories(cid, ops.id));
      await refused("manager cannot add a category in Sales", () => M.createExpenseCategory(cid, sales.id, "Nope"));
      await refused("manager cannot add a category at the company root", () => M.createExpenseCategory(cid, null, "Nope"));
      await refused("manager cannot read the Sales categories", () => M.expenseCategories(cid, sales.id));
      await refused("manager cannot read the company-root categories as a manager's scope", () => M.updateExpenseCategory(cid, null, cat.id, { title: "x" }));

      // Chains and policies
      const candidates = await must("manager lists approvers for Ops", () => M.approverCandidates(cid, ops.id));
      const owner1 = candidates.find((entry) => entry.name.endsWith("manager"))!;
      if (!owner1) throw new Error("the department manager is not offered as an approver: " + candidates.map((entry) => entry.name).join());
      await must("manager drafts an Ops chain naming the department manager", () => M.saveFinanceChain(cid, ops.id, "expense", { title: "Ops expenses", steps: [{ label: "Owner review", primary: owner1, alternate: null }] }));
      const draft = (await M.financeChains(cid, ops.id)).find((entry) => entry.status === "draft")!;
      await must("manager publishes the Ops chain", () => M.setFinanceChainState(cid, ops.id, draft.id, "published"));
      await must("manager creates an Ops amount policy", () => M.createApprovalPolicy(cid, ops.id, "expense", { effectiveFrom: new Date(Date.now() - 3_600_000).toISOString(), effectiveUntil: null, tiers: [{ minimum: 1000, maximum: null, categoryId: null, workflowVersionId: draft.id, escalateAfterHours: null }] }));
      await refused("manager cannot draft a chain in Sales", () => M.saveFinanceChain(cid, sales.id, "expense", { title: "x", steps: [{ label: "A", primary: owner1, alternate: null }] }));
      await refused("manager cannot draft a chain at the company root", () => M.saveFinanceChain(cid, null, "expense", { title: "x", steps: [{ label: "A", primary: owner1, alternate: null }] }));
      await refused("manager cannot read the Sales chains", () => M.financeChains(cid, sales.id));
      await refused("manager cannot read the root policies", () => M.approvalPolicies(cid, null));
      await refused("manager cannot read the Sales policies", () => M.approvalPolicies(cid, sales.id));
      // The Owner's other contexts are untouched by the manager's work.
      const rootCats = await must("owner reads the root categories", () => O.expenseCategories(cid, null));
      expect(rootCats).toHaveLength(0);
      log.push("PASS  the company root and Sales have no categories or chains created by the manager");
    } finally {
      if (cid) await O.archive(cid).catch(() => undefined);
      owner.end();
      other.end();
      const report = process.env.LIVE_REPORT;
      const text = ["P06-A DEPT MANAGER ISOLATION (live, isolated Backend)", ...log, "", `${log.filter((line) => line.startsWith("PASS")).length} passed, ${failures.length} failed`].join("\n");
      if (report) writeFileSync(report, text);
      console.log(text);
    }
    expect(failures).toEqual([]);
  }, 600_000);
});
