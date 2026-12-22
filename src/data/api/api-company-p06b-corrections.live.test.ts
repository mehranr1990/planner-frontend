import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ApiHttpError } from "@/api/errors";
import type { CompanyRepository } from "../company-repositories";
import { RepositoryError } from "../repositories";
import { createApiCompanyRepository } from "./api-company-repository";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated P06-B correction check (owner decisions 3–6) against the LOCAL isolated Backend, re-using the Company of
 * the original live journey (API_LIVE_P06B_COMPANY = its title). It re-checks, with the corrected expectation, that a
 * Dept Manager is offered no root / Sales payment data, and checks the new participant balance read and the new
 * public refusal reasons. The original journey's report is kept untouched.
 */

type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P06B_ACCOUNTS;
const title = process.env.API_LIVE_P06B_COMPANY;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<string, Account>) : null;
const log: string[] = [];
const failures: string[] = [];
const pass = (step: string, info = "") => log.push(`PASS  ${step}${info ? " — " + info : ""}`);
const fail = (step: string, why: string) => {
  log.push(`FAIL  ${step} — ${why}`);
  failures.push(step);
};
const check = (step: string, ok: boolean, info = "") => (ok ? pass(step, info) : fail(step, info || "check failed"));
const detail = (error: unknown) => (error instanceof ApiHttpError ? `HTTP ${error.status}` : error instanceof RepositoryError ? `${error.code}: ${error.message}` : String(error));
async function refused(step: string, run: () => Promise<unknown>, message?: string) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    if (message && !(error instanceof RepositoryError && error.message === message)) fail(step, `refused with ${detail(error)}, expected ${message}`);
    else pass(step, `refused: ${detail(error)}`);
  }
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!liveConfigured || !accounts || !title)("P06-B corrections (live, isolated Backend)", () => {
  it("balances for participants, reviewed reasons and Dept Manager isolation", async () => {
    const names = ["owner", "manager", "member", "member2", "outsider"] as const;
    const sessions = {} as Record<(typeof names)[number], Awaited<ReturnType<typeof liveSession>>>;
    for (const who of names) {
      for (let attempt = 0; ; attempt++) {
        try {
          sessions[who] = await liveSession(accounts![who]!);
          break;
        } catch (error) {
          if (!(error instanceof ApiHttpError) || error.status !== 429 || attempt >= 8) throw error;
          await sleep(7000);
        }
      }
    }
    const paced = (repo: CompanyRepository) =>
      new Proxy(repo, {
        get: (target, name) => {
          const member = (target as unknown as Record<string | symbol, unknown>)[name];
          if (typeof member !== "function") return member;
          return async (...args: unknown[]) => {
            await sleep(/^(create|propose|confirm|cancel|close|release)/.test(String(name)) ? 4500 : 300);
            return (member as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      });
    const R = Object.fromEntries(Object.entries(sessions).map(([key, value]) => [key, paced(createApiCompanyRepository(value.client))])) as Record<(typeof names)[number], CompanyRepository>;
    try {
      const cid = (await R.owner.list()).companies.find((row) => row.name === title)?.id;
      if (!cid) throw new Error("company not found: " + title);
      const printer = (await R.member.expenses(cid)).find((row) => row.title === "Printer")!;
      const departments = await R.owner.departments(cid);
      const ops = departments.find((entry) => entry.name === "Ops")!;
      const sales = departments.find((entry) => entry.name === "Sales")!;

      // ── Owner decision 6: the isolation check with its corrected expectation ──
      check("6 the Dept Manager is offered no root payment runs (the Backend answers 403; the adapter reads it as empty)", (await R.manager.listPaymentRuns!(cid, null)).length === 0);
      await refused("6 the Dept Manager has no Sales context to read payment runs in (the adapter refuses; they hold no seat there)", () => R.manager.listPaymentRuns!(cid, sales.id), "Not allowed");
      check("6 the Dept Manager is offered no root eligible items", (await R.manager.eligiblePaymentItems!(cid, null)).length === 0);
      await R.manager.listPaymentRuns!(cid, ops.id);
      pass("6 the Dept Manager reads the Ops payment runs");
      const raw = async (path: string) => (await sessions.manager.client.request("get", path as never, { path: { id: cid, scopeId: cid } } as never).then(() => 200, (error: unknown) => (error instanceof ApiHttpError ? error.status : 0))) as number;
      const rootStatus = await raw("/api/v1/companies/{id}/contexts/{scopeId}/finance/payment-runs");
      check("6 the Backend itself answers the Dept Manager's root payment-run read with 403", rootStatus === 403, `HTTP ${rootStatus}`);

      // ── Owner decision 4: a participant reads the balance of their own expense only ──
      const own = await R.member.reimbursementBalances!(cid, null, printer.id);
      check("4 the payer reads their own balance", Array.isArray(own) && own.length === 1 && own[0]!.entitlement.startsWith("250000"), JSON.stringify(own?.[0] ?? null));
      const mgr = await R.owner.reimbursementBalances!(cid, null, printer.id);
      check("4 a manager still reads the balance", Array.isArray(mgr) && mgr.length === 1);
      const other = await R.member2.reimbursementBalances!(cid, null, printer.id);
      check("4 another participant gets nothing for someone else's expense", Array.isArray(other) && other.length === 0, JSON.stringify(other));
      const unknown = await R.member2.reimbursementBalances!(cid, null, "00000000-0000-4000-8000-000000000000");
      check("4 …and cannot tell an unknown expense from a real one", Array.isArray(unknown) && unknown.length === 0);
      await refused("4 an outsider cannot read it", () => R.outsider.reimbursementBalances!(cid, null, printer.id));
      const crossContext = await R.manager.reimbursementBalances!(cid, ops.id, printer.id).catch((error: unknown) => error);
      check("4 a Dept Manager of Ops sees no root balance through the Ops context", Array.isArray(crossContext) ? crossContext.length === 0 : true, Array.isArray(crossContext) ? "[]" : detail(crossContext));

      // ── Owner decision 3: reviewed reasons, localized by key, nothing internal ──
      await refused("3 a run with a request that is not eligible says why", async () => {
        const drafts = (await R.member.reimbursementRequests!(cid, null)).filter((row) => row.state !== "approved");
        if (!drafts[0]) throw new Error("no non-eligible request in the data");
        return R.owner.createPaymentRun!(cid, null, { label: "Check", reimbursementIds: [drafts[0].id], actionKey: crypto.randomUUID() });
      }, "not-eligible");
      const budget = (await R.owner.budgetRows!(cid)).find((row) => row.title === "Marketing")!;
      await refused("3 a commitment beyond what is available says why", () => R.owner.createBudgetCommitment!(cid, null, budget.id, { actionId: crypto.randomUUID(), amount: "999999999" }), "budget-limit");
    } finally {
      const text = log.join("\n") + `\nTOTAL ${log.length} checks, ${failures.length} failed\n`;
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, text);
      console.log(text);
      for (const who of names) sessions[who].end();
    }
    expect(failures).toEqual([]);
  }, 900_000);
});
