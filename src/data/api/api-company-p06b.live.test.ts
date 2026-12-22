import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { ExpenseSubmitError } from "./api-company-submit";
import type { ExpenseInput } from "../company-domain";
import type { CompanyRepository } from "../company-repositories";
import { RepositoryError } from "../repositories";
import { createApiCompanyRepository } from "./api-company-repository";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated P06-B live check (CO-3 reimbursements / payment runs / acknowledgements, CO-4 budgets) against the LOCAL
 * isolated Backend with synthetic accounts and the real Client adapters. Every prerequisite is made through the same
 * repository methods the screens call. API_LIVE_P06B_ACCOUNTS = JSON { owner, manager, approvera, approverb, payer,
 * member, member2, outsider } of { email, password }. LIVE_REPORT=<file> keeps the step log. Never run against production.
 */

type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P06B_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<string, Account>) : null;
const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const detail = (error: unknown) =>
  error instanceof ExpenseSubmitError
    ? `submit refused: ${error.reason}`
    : error instanceof ApiHttpError
      ? `HTTP ${error.status} ${error.code ?? ""}`
      : error instanceof RepositoryError
        ? `${error.code}: ${error.message}`
        : String(error);
const note = (step: string, result: string) => log.push({ step, result });
const fail = (step: string, why: string) => {
  note(step, `FAIL ${why}`);
  failures.push(`${step}: ${why}`);
};
/** A throttled read (429) is repeated after Retry-After-sized waiting; a write is never repeated blindly. */
async function patiently<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ApiHttpError && error.status === 429) || attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20_000));
    }
  }
}
async function must<T>(step: string, run: () => Promise<T>, info?: (value: T) => string): Promise<T> {
  try {
    const value = await run();
    note(step, `PASS${info ? ` ${info(value)}` : ""}`);
    return value;
  } catch (error) {
    fail(step, detail(error));
    throw error;
  }
}
async function refused(step: string, run: () => Promise<unknown>, code?: string) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    const got = error instanceof RepositoryError ? error.code : error instanceof ApiHttpError ? String(error.status) : "?";
    const msg = error instanceof ExpenseSubmitError ? error.reason : error instanceof RepositoryError ? error.message : "";
    if (code && got !== code && msg !== code) fail(step, `refused with ${detail(error)}, expected ${code}`);
    else note(step, `PASS (refused: ${detail(error)})`);
  }
}
const check = (step: string, ok: boolean, info = "") => (ok ? note(step, `PASS${info ? ` ${info}` : ""}`) : fail(step, info || "check failed"));
/** An optional step: success or refusal is both recorded; used where the Backend's rule is being discovered. */
async function probe(step: string, run: () => Promise<unknown>) {
  try {
    await run();
    note(step, "INFO allowed");
  } catch (error) {
    note(step, `INFO refused: ${detail(error)}`);
  }
}

describe.skipIf(!liveConfigured || !accounts)("P06-B Company reimbursements, payments and budgets (live, isolated Backend)", () => {
  it("CO-3 / CO-4 journeys", async () => {
    const signIn = async (account: Account) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await liveSession(account);
        } catch (error) {
          if (!(error instanceof ApiHttpError) || error.status !== 429 || attempt >= 8) throw error;
          await new Promise((resolve) => setTimeout(resolve, 6000));
        }
      }
    };
    const names = ["owner", "approvera", "approverb", "manager", "payer", "member", "member2", "outsider"] as const;
    const sessions = {} as Record<(typeof names)[number], Awaited<ReturnType<typeof liveSession>>>;
    for (const who of names) sessions[who] = await signIn(accounts![who]!);
    const throttled = (repo: CompanyRepository) =>
      new Proxy(repo, {
        get: (target, name) => {
          const member = (target as unknown as Record<string | symbol, unknown>)[name];
          if (typeof member !== "function") return member;
          const write = /^(save|create|submit|decide|reassign|set|revoke|escalate|restart|correct|reverse|remove|withdraw|invite|accept|archive|update|add|propose|confirm|cancel|close|release)/.test(String(name));
          return async (...args: unknown[]) => {
            await new Promise((resolve) => setTimeout(resolve, write ? 4500 : 250));
            const call = () => (member as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
            return write ? call() : patiently(call);
          };
        },
      });
    const R = Object.fromEntries(Object.entries(sessions).map(([key, value]) => [key, throttled(createApiCompanyRepository(value.client))])) as Record<(typeof names)[number], CompanyRepository>;
    const suffix = Date.now().toString(36).slice(-5);
    const today = sessions.owner.today;
    const key = () => crypto.randomUUID();
    const money = (value: string) => Number(value);
    let cid = "";
    try {
      // â”€â”€ Setup through the Client's own flows â”€â”€
      const created = await must("setup owner creates the Company", () => R.owner.create({ name: `P06B ${suffix}`, legalName: `P06B ${suffix} LLC`, currency: "toman", fiscalStartMonth: 1, departments: ["Ops", "Sales"] }));
      cid = created.id;
      const join = async (who: (typeof names)[number], role: "admin" | "member") => {
        const before = new Set((await R[who].invitations()).map((entry) => entry.id));
        await R.owner.invite(cid, { email: accounts![who]!.email, role, departmentId: "", position: "", supervisorId: null });
        const offer = (await R[who].invitations()).find((entry) => !before.has(entry.id));
        if (!offer) throw new Error(`${who}: no invitation`);
        await R[who].acceptInvitation(offer.id);
        await new Promise((resolve) => setTimeout(resolve, 1200));
      };
      for (const [who, role] of [["approvera", "admin"], ["approverb", "admin"], ["payer", "admin"], ["member", "member"], ["member2", "member"], ["manager", "member"]] as const) await must(`setup ${who} joins as ${role}`, () => join(who, role));
      const departments = await R.owner.departments(cid);
      const ops = departments.find((entry) => entry.name === "Ops")!;
      const sales = departments.find((entry) => entry.name === "Sales")!;
      await must("setup manager becomes Dept Manager of Ops", async () => {
        const before = new Set((await R.manager.invitations()).map((entry) => entry.id));
        await R.owner.invite(cid, { email: accounts!.manager.email, role: "manager", departmentId: ops.id, position: "", supervisorId: null });
        const offer = (await R.manager.invitations()).find((entry) => !before.has(entry.id))!;
        await R.manager.acceptInvitation(offer.id);
      });
      const office = await must("setup category", () => R.owner.createExpenseCategory(cid, null, "Office supplies"));
      const people = await R.owner.approverCandidates(cid, null);
      const find = (suffixName: string) => people.find((person) => person.name.endsWith(suffixName))!;
      const pa = find("approvera"), pb = find("approverb"), po = find("owner");
      const publishChain = async (kind: "expense" | "reimbursement" | "budget", title: string, steps: { label: string; primary: typeof pa; alternate: typeof pa | null }[]) => {
        await R.owner.saveFinanceChain(cid, null, kind, { title, steps });
        const draft = (await R.owner.financeChains(cid, null)).find((chain) => chain.kind === kind && chain.status === "draft")!;
        const published = await R.owner.setFinanceChainState(cid, null, draft.id, "published");
        return published.find((chain) => chain.id === draft.id)!;
      };
      const policyFor = async (kind: "expense" | "reimbursement" | "budget", chainId: string, minimum: number) => {
        const policy = await R.owner.createApprovalPolicy(cid, null, kind, { effectiveFrom: new Date(Date.now() - 3_600_000).toISOString(), effectiveUntil: null, tiers: [{ minimum, maximum: null, categoryId: null, workflowVersionId: chainId, escalateAfterHours: null }] });
        await R.owner.setApprovalPolicyState(cid, null, policy.id, "published");
      };
      const expenseChain = await must("setup expense chain (approvera â†’ owner) published", () => publishChain("expense", "Expense approval", [{ label: "Review", primary: pa, alternate: null }, { label: "Finance", primary: po, alternate: null }]));
      await must("setup expense policy â‰¥ 100,000", () => policyFor("expense", expenseChain.id, 100000));
      const reimbChain = await must("setup reimbursement chain (approvera â†’ owner) published", () => publishChain("reimbursement", "Reimbursement approval", [{ label: "Review", primary: pa, alternate: null }, { label: "Finance", primary: po, alternate: null }]));
      await must("setup reimbursement policy â‰¥ 100,000", () => policyFor("reimbursement", reimbChain.id, 100000));
      const budgetChain = await must("setup budget-change chain (approvera â†’ owner) published", () => publishChain("budget", "Budget change approval", [{ label: "Review", primary: pa, alternate: null }, { label: "Finance", primary: po, alternate: null }]));
      await must("setup budget-change policy â‰¥ 500,000", () => policyFor("budget", budgetChain.id, 500000));

      // â”€â”€ 1. Expenses approved through P06-A â”€â”€
      const expenseOf = (amount: number, title: string): ExpenseInput => ({ title, amount, date: today, category: office.id, departmentId: "", projectId: null, payer: "me", receipt: null });
      const approveExpense = async (who: "member" | "member2", amount: number, title: string, route: "policy" | "chain") => {
        const row = await R[who].saveExpense(cid, expenseOf(amount, title), true, undefined, route === "policy" ? { kind: "policy" } : { kind: "chain", workflowVersionId: expenseChain.id });
        await R.approvera.decide(cid, row.approvalId!, "approved", null);
        await R.owner.decide(cid, row.approvalId!, "approved", null);
        return row;
      };
      const e1 = await must("1 member files 250,000 (payer: me), approved through the chain", () => approveExpense("member", 250000, "Printer", "policy"));
      const e2 = await must("1 member files 60,000 (no policy), approved through a chosen chain", () => approveExpense("member", 60000, "Cables", "chain"));
      const e3 = await must("1 member files 150,000 approved", () => approveExpense("member", 150000, "Monitor", "policy"));
      const e4 = await must("1 member2 files 180,000 approved", () => approveExpense("member2", 180000, "Chair", "policy"));
      check("1 the expenses read as approved", (await R.member.expenses(cid)).filter((row) => ["Printer", "Cables", "Monitor"].includes(row.title)).every((row) => row.status === "approved"));

      // â”€â”€ 2. Reimbursement requests â”€â”€
      const reimbursable = await must("2 member lists the approved expenses they paid", () => R.member.reimbursableExpenses!(cid, null), (rows) => `${rows.length}`);
      check("2 all three are offered", reimbursable.length >= 3, reimbursable.map((row) => row.title).join());
      check("2 amounts stay exact strings", reimbursable.every((row) => typeof row.amount === "string"), reimbursable[0]?.amount);
      check("2 a non-manager reads no balance (manager-only read)", (await R.member.reimbursementBalances!(cid, null, e1.id)) === null);
      const mgrBalance = await must("2 owner reads the server balance", () => R.owner.reimbursementBalances!(cid, null, e1.id));
      check("2 before any request the expense has no balance bucket yet", Array.isArray(mgrBalance) && mgrBalance.length === 0, JSON.stringify(mgrBalance));
      const rk1 = key();
      const r1 = await must("2 member creates a request from expense 250,000", () => R.member.createReimbursement!(cid, null, { expenseId: e1.id, amount: "250000", actionKey: rk1 }), (row) => `${row.state} ${row.amount}`);
      // Backend finding F1: a bucket exists once a request does, and the balance read then answers 500 (raw bucket row vs strict item schema).
      try {
        const bal1 = await R.owner.reimbursementBalances!(cid, null, e1.id);
        check("2 the server balance now shows the entitlement and what is reserved", !!bal1 && bal1.length === 1 && money(bal1[0]!.entitlement) === 250000, JSON.stringify(bal1?.[0]));
      } catch (error) {
        fail("2 the server balance read after a request exists", detail(error));
      }
      const r1again = await must("2 the same action key replays the same request (duplicate submission)", () => R.member.createReimbursement!(cid, null, { expenseId: e1.id, amount: "250000", actionKey: rk1 }));
      check("2 no duplicate was created", r1again.id === r1.id);
      await refused("2 another member cannot claim someone else's expense", () => R.member2.createReimbursement!(cid, null, { expenseId: e1.id, amount: "1000", actionKey: key() }));
      await refused("2 an amount above the expense is refused", () => R.member.createReimbursement!(cid, null, { expenseId: e3.id, amount: "999999", actionKey: key() }));
      const r1e = await must("2 member edits the draft amount to 240,000", () => R.member.updateReimbursementAmount!(cid, null, r1.id, "240000"), (row) => row.amount);
      check("2 the edit changed the amount", money(r1e.amount) === 240000);
      await refused("2 a manager cannot edit the member's request", () => R.owner.updateReimbursementAmount!(cid, null, r1.id, "1"));

      // â”€â”€ 3. Submit by policy; approval and rejection â”€â”€
      await refused("3 a named reviewer route does not exist for reimbursements", () => R.member.submitReimbursement!(cid, null, r1.id, { kind: "reviewer", accessId: pa.accessId, generation: pa.generation }));
      const s1 = await must("3 member submits by policy (â‰¥ 100,000 â†’ chain)", () => R.member.submitReimbursement!(cid, null, r1.id, { kind: "policy" }), (row) => row.state);
      check("3 submitted", s1.state === "submitted");
      const approvalOf = async (who: keyof typeof R, requestId: string) => (await R[who].approvals(cid)).find((item) => item.subject === "reimbursements" && item.subjectId === requestId);
      const ap1 = (await approvalOf("approvera", r1.id))!;
      check("3 the approval is listed as a reimbursement with the amount, for approver A", !!ap1 && ap1.forMe === true && ap1.amount === 240000, JSON.stringify({ t: ap1?.title, a: ap1?.amount }));
      await refused("3 a plain member cannot approve it", () => R.member2.decide(cid, ap1.id, "approved", null));
      await refused("3 the beneficiary cannot approve their own request", () => R.member.decide(cid, ap1.id, "approved", null));
      await refused("3 the stage-2 owner cannot jump ahead", () => R.owner.decide(cid, ap1.id, "approved", null));
      await must("3 approver A approves stage 1", () => R.approvera.decide(cid, ap1.id, "approved", null));
      const d1 = await must("3 owner approves stage 2", () => R.owner.decide(cid, ap1.id, "approved", null), (row) => row.status);
      check("3 approved", d1.status === "approved");
      check("3 the request reads approved with the server balance", (await R.member.reimbursementRequest!(cid, null, r1.id)).state === "approved");
      // below the tier: no policy â†’ chosen chain; reject path
      const r2 = await must("3 member creates a request from 60,000", () => R.member.createReimbursement!(cid, null, { expenseId: e2.id, amount: "60000", actionKey: key() }));
      const byPolicy = await R.member.submitReimbursement!(cid, null, r2.id, { kind: "policy" }).catch((error: unknown) => error);
      check("3 by-policy finds no policy below the tier", byPolicy instanceof Error, detail(byPolicy));
      const opts = await must("3 member reads the published reimbursement chains", () => R.member.submissionOptions(cid, null, "reimbursement"), (v) => `${v.chains.length}`);
      check("3 the chain is offered", opts.chains.some((chain) => chain.id === reimbChain.id));
      await must("3 member submits it through the chosen chain", () => R.member.submitReimbursement!(cid, null, r2.id, { kind: "chain", workflowVersionId: reimbChain.id }));
      const ap2 = (await approvalOf("approvera", r2.id))!;
      await refused("3 a rejection needs a reason (checked before sending)", () => R.approvera.decide(cid, ap2.id, "rejected", ""), "invalid");
      await must("3 approver A rejects with a reason", () => R.approvera.decide(cid, ap2.id, "rejected", "Duplicate claim"), (row) => row.status);
      check("3 the request reads rejected", (await R.member.reimbursementRequest!(cid, null, r2.id)).state === "rejected");
      await refused("3 a rejected request cannot be submitted again unchanged", () => R.member.submitReimbursement!(cid, null, r2.id, { kind: "chain", workflowVersionId: reimbChain.id }));
      // cancel a draft
      const r3 = await must("3 member creates another request (150,000) and cancels the draft", () => R.member.createReimbursement!(cid, null, { expenseId: e3.id, amount: "150000", actionKey: key() }));
      const c3 = await must("3 member cancels it", () => R.member.cancelReimbursement!(cid, null, r3.id), (row) => row.state);
      check("3 canceled", c3.state === "canceled");
      // approved ones for the payment run
      const approveRequest = async (who: "member" | "member2", expenseId: string, amount: string) => {
        const row = await R[who].createReimbursement!(cid, null, { expenseId, amount, actionKey: key() });
        await R[who].submitReimbursement!(cid, null, row.id, { kind: "policy" });
        const ap = (await approvalOf("approvera", row.id))!;
        await R.approvera.decide(cid, ap.id, "approved", null);
        await R.owner.decide(cid, ap.id, "approved", null);
        return row;
      };
      const r4 = await must("3 member2 request 180,000 approved through the chain", () => approveRequest("member2", e4.id, "180000"));
      const r5 = await must("3 member request 150,000 approved through the chain", () => approveRequest("member", e3.id, "150000"));

      // â”€â”€ 4. Payment runs â”€â”€
      // The Backend refuses (403) and the adapter reads a context the caller may not manage as empty.
      check("4 a plain member is offered no eligible items", (await R.member.eligiblePaymentItems!(cid, null)).length === 0);
      const eligible = await must("4 owner reads the eligible items", () => R.owner.eligiblePaymentItems!(cid, null), (rows) => `${rows.length}`);
      check("4 the approved requests are eligible; the rejected / canceled are not", [r1.id, r4.id, r5.id].every((rid) => eligible.some((item) => item.reimbursementId === rid)) && ![r2.id, r3.id].some((rid) => eligible.some((item) => item.reimbursementId === rid)));
      await refused("4 a run with an ineligible item is refused", () => R.owner.createPaymentRun!(cid, null, { label: "Bad", reimbursementIds: [r2.id], actionKey: key() }));
      const runKey = key();
      const run1 = await must("4 owner creates a run for the three items", () => R.owner.createPaymentRun!(cid, null, { label: `Run ${suffix}`, reimbursementIds: [r1.id, r4.id, r5.id], actionKey: runKey }), (row) => `${row.state} ${row.total}`);
      check("4 the run total is exact", money(run1.total) === 240000 + 180000 + 150000, run1.total);
      const run1b = await R.owner.createPaymentRun!(cid, null, { label: `Run ${suffix}`, reimbursementIds: [r1.id, r4.id, r5.id], actionKey: runKey });
      check("4 a repeated create replays the same run", run1b.id === run1.id);
      await refused("4 an item already in an open run cannot join another", () => R.owner.createPaymentRun!(cid, null, { label: "Dup", reimbursementIds: [r1.id], actionKey: key() }));
      check("4 the creator may not confirm their own run (server flag)", run1.can.confirm === false);
      await refused("4 the creator's confirm is refused", () => R.owner.confirmPaymentRun!(cid, null, run1.id, "REF-OWNER"));
      await refused("4 a plain member cannot cancel a run", () => R.member.cancelPaymentRun!(cid, null, run1.id));
      const cancelled = await must("4 the creator cancels the run", () => R.owner.cancelPaymentRun!(cid, null, run1.id), (row) => row.state);
      check("4 canceled", cancelled.state === "canceled");
      check("4 the items are eligible again", (await R.owner.eligiblePaymentItems!(cid, null)).length >= 3);
      await refused("4 a canceled run cannot be confirmed", () => R.approverb.confirmPaymentRun!(cid, null, run1.id, "REF"));
      const run2 = await must("4 owner creates a new run", () => R.owner.createPaymentRun!(cid, null, { label: `Run2 ${suffix}`, reimbursementIds: [r1.id, r4.id], actionKey: key() }));
      const readRun = (await R.approverb.listPaymentRuns!(cid, null)).find((row) => row.id === run2.id)!;
      check("4 another manager can confirm it", readRun.can.confirm === true);
      await refused("4 confirm needs a payment reference", () => R.approverb.confirmPaymentRun!(cid, null, run2.id, "  "), "invalid");
      const conf = await must("4 approver B confirms the run with a reference", () => R.approverb.confirmPaymentRun!(cid, null, run2.id, `BANK-${suffix}`), (row) => row.state);
      check("4 confirmed; this records an internal run, not a bank transfer", conf.state === "confirmed" && conf.items.every((item) => !!item.acknowledgementId));
      await refused("4 a confirmed run cannot be cancelled", () => R.owner.cancelPaymentRun!(cid, null, run2.id));
      await refused("4 a confirmed run cannot be confirmed twice", () => R.approvera.confirmPaymentRun!(cid, null, run2.id, "AGAIN"));

      // â”€â”€ 5. Acknowledgement, dispute, correction â”€â”€
      const acksOf = async (who: keyof typeof R, requestId: string) => R[who].paymentAcknowledgements!(cid, null, requestId);
      const ack1 = (await acksOf("member", r1.id)).find((row) => row.state === "proposed")!;
      const ack4 = (await acksOf("member2", r4.id)).find((row) => row.state === "proposed")!;
      check("5 each beneficiary sees a proposed record", !!ack1 && !!ack4);
      await refused("5 a manager cannot decide the beneficiary's acknowledgement", () => R.owner.decidePaymentAcknowledgement!(cid, null, ack1.id, "acknowledge"));
      await refused("5 another member cannot decide it", () => R.member2.decidePaymentAcknowledgement!(cid, null, ack1.id, "acknowledge"));
      await must("5 member acknowledges the payment", () => R.member.decidePaymentAcknowledgement!(cid, null, ack1.id, "acknowledge"), (row) => row.state);
      await must("5 member2 disputes the payment (no note required)", () => R.member2.decidePaymentAcknowledgement!(cid, null, ack4.id, "dispute"), (row) => row.state);
      check("5 states read acknowledged and disputed", (await acksOf("member", r1.id)).some((row) => row.state === "acknowledged") && (await acksOf("member2", r4.id)).some((row) => row.state === "disputed"));
      await refused("5 a decided acknowledgement cannot be decided again", () => R.member.decidePaymentAcknowledgement!(cid, null, ack1.id, "dispute"));
      const settled = await R.member.reimbursementRequest!(cid, null, r1.id);
      check("5 the server settlement shows the acknowledged amount", money(settled.acknowledged) === 240000, `${settled.settlement} ack=${settled.acknowledged} pending=${settled.pending}`);
      const cor1 = await must("5 approver B proposes a correction to 200,000", () => R.approverb.proposeAcknowledgementCorrection!(cid, null, ack1.id, { amount: "200000", reason: "Part was refunded", actionKey: key() }), (row) => row.state);
      await refused("5 a correction needs a reason", () => R.approverb.proposeAcknowledgementCorrection!(cid, null, ack1.id, { amount: "190000", reason: "", actionKey: key() }), "invalid");
      await refused("5 the manager cannot decide their own correction", () => R.approverb.decideAcknowledgementCorrection!(cid, null, ack1.id, cor1.id, "acknowledge"));
      await must("5 member declines the correction", () => R.member.decideAcknowledgementCorrection!(cid, null, ack1.id, cor1.id, "decline"), (row) => row.state);
      const cor2 = await must("5 approver B proposes another correction and cancels it", () => R.approverb.proposeAcknowledgementCorrection!(cid, null, ack1.id, { amount: "210000", reason: "Adjusted", actionKey: key() }));
      await refused("5 another manager cannot cancel it", () => R.owner.cancelAcknowledgementCorrection!(cid, null, ack1.id, cor2.id));
      await must("5 its author cancels it", () => R.approverb.cancelAcknowledgementCorrection!(cid, null, ack1.id, cor2.id), (row) => row.state);
      const cor3 = await must("5 approver B proposes a third correction (200,000)", () => R.approverb.proposeAcknowledgementCorrection!(cid, null, ack1.id, { amount: "200000", reason: "Refund confirmed", actionKey: key() }));
      await must("5 member accepts the correction", () => R.member.decideAcknowledgementCorrection!(cid, null, ack1.id, cor3.id, "acknowledge"), (row) => row.state);
      const corrections = await must("5 corrections history", () => R.member.acknowledgementCorrections!(cid, null, ack1.id), (rows) => rows.map((row) => row.state).join());
      check("5 history holds declined, canceled and acknowledged", ["declined", "canceled", "acknowledged"].every((state) => corrections.some((row) => row.state === state)));
      const hist = await must("5 reimbursement history", () => R.member.reimbursementHistory!(cid, null, r1.id), (rows) => rows.map((row) => row.kind).join());
      check("5 the history shows the approval, acknowledgement and correction", ["approval", "acknowledge", "correction"].every((kind) => hist.some((row) => row.kind === kind)));
      // payment recorded outside a run, then cancelled by its author
      const manual = await must("5 owner proposes a payment record for the 150,000 request", () => R.owner.proposePaymentAcknowledgement!(cid, null, r5.id, { amount: "150000", reference: "CASH-1", actionKey: key() }), (row) => row.state);
      await refused("5 a record above what remains is refused", () => R.owner.proposePaymentAcknowledgement!(cid, null, r5.id, { amount: "1", reference: "X", actionKey: key() }));
      await must("5 the author cancels the record", () => R.owner.cancelPaymentAcknowledgement!(cid, null, manual.id), (row) => row.state);
      const again = await must("5 owner records it again and the member acknowledges", async () => {
        const row = await R.owner.proposePaymentAcknowledgement!(cid, null, r5.id, { amount: "150000", reference: "CASH-2", actionKey: key() });
        return R.member.decidePaymentAcknowledgement!(cid, null, row.id, "acknowledge");
      }, (row) => row.state);
      check("5 acknowledged", again.state === "acknowledged");
      await must("5 member closes the fully settled request", () => R.member.closeReimbursement!(cid, null, r5.id), (row) => row.state);
      await probe("5 an approved request with a disputed payment can be closed", () => R.member2.closeReimbursement!(cid, null, r4.id));
      await refused("5 an outsider cannot read reimbursements", () => R.outsider.reimbursementRequests!(cid, null));

      // â”€â”€ 6. Budgets (CO-4) â”€â”€
      await refused("6 a plain member cannot create a budget", () => R.member.createBudget!(cid, null, { actionId: key(), title: "x", amount: "1000", startDate: today, endDate: today, projectReferenceId: null }));
      const end = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
      const bk = key();
      const b1 = await must("6 owner creates a budget of 1,000,000", () => R.owner.createBudget!(cid, null, { actionId: bk, title: "Marketing", amount: "1000000", startDate: today, endDate: end, projectReferenceId: null }), (row) => `${row.limit} avail ${row.available}`);
      const b1again = await R.owner.createBudget!(cid, null, { actionId: bk, title: "Marketing", amount: "1000000", startDate: today, endDate: end, projectReferenceId: null });
      check("6 a repeated create returns the same budget", b1again.id === b1.id);
      check("6 server figures are exact strings", b1.limit.startsWith("1000000") && b1.spent.startsWith("0"));
      const rows = await must("6 owner lists budgets", () => R.owner.budgetRows!(cid), (list) => `${list.length}`);
      check("6 the new budget is listed", rows.some((row) => row.id === b1.id));
      await must("6 owner reads the detail", () => R.owner.budgetRow!(cid, null, b1.id), (row) => row.title);
      const c1 = await must("6 owner commits 300,000", () => R.owner.createBudgetCommitment!(cid, null, b1.id, { actionId: key(), amount: "300000" }), (row) => `${row.state} ${row.remaining}`);
      check("6 available fell, reserved rose", (await R.owner.budgetRow!(cid, null, b1.id)).reserved.startsWith("300000"));
      await refused("6 a commitment above the available amount is refused", () => R.owner.createBudgetCommitment!(cid, null, b1.id, { actionId: key(), amount: "800000" }));
      const list = await must("6 commitments listed", () => R.owner.budgetCommitments!(cid, null, b1.id), (rows2) => `${rows2.length}`);
      await must("6 owner releases the commitment", () => R.owner.releaseBudgetCommitment!(cid, null, list.find((row) => row.id === c1.id)!), (row) => row.state);
      check("6 reserved is back to zero", (await R.owner.budgetRow!(cid, null, b1.id)).reserved.startsWith("0"));
      await refused("6 a plain member cannot commit", () => R.member.createBudgetCommitment!(cid, null, b1.id, { actionId: key(), amount: "1" }));

      // â”€â”€ 7. Budget change requests â”€â”€
      const ch1 = await must("7 approver B requests +100,000 (below every tier)", () => R.approverb.createBudgetChange!(cid, null, b1.id, { actionId: key(), direction: "increase", amount: "100000", reason: "Campaign" }), (row) => `${row.state} decide=${row.canDecide}`);
      const asOwner = (await R.owner.budgetChanges!(cid, null, b1.id)).find((row) => row.id === ch1.id)!;
      check("7 a different manager may decide it directly (no policy applies)", asOwner.canDecide === true);
      check("7 the requester may not decide their own request", (await R.approverb.budgetChanges!(cid, null, b1.id)).find((row) => row.id === ch1.id)!.canDecide === false);
      await refused("7 the requester's direct decision is refused", () => R.approverb.decideBudgetChange!(cid, null, ch1.id, "approve", null));
      await refused("7 a rejection needs a reason", () => R.owner.decideBudgetChange!(cid, null, ch1.id, "reject", null), "invalid");
      const done = await must("7 owner approves directly", () => R.owner.decideBudgetChange!(cid, null, ch1.id, "approve", null), (row) => row.state);
      check("7 approved", done.state === "approved");
      check("7 the limit rose to 1,100,000", (await R.owner.budgetRow!(cid, null, b1.id)).limit.startsWith("1100000"));
      await refused("7 a decided request cannot be decided again", () => R.owner.decideBudgetChange!(cid, null, ch1.id, "approve", null));
      // chain-controlled
      const ch2 = await must("7 approver B requests +600,000 (policy tier â‰¥ 500,000)", () => R.approverb.createBudgetChange!(cid, null, b1.id, { actionId: key(), direction: "increase", amount: "600000", reason: "Expansion" }));
      check("7 the server says no direct decision (chain-controlled)", (await R.owner.budgetChanges!(cid, null, b1.id)).find((row) => row.id === ch2.id)!.canDecide === false);
      await refused("7 a direct decision on a chain-controlled request is refused", () => R.owner.decideBudgetChange!(cid, null, ch2.id, "approve", null));
      await refused("7 only the requester sends it for approval", () => R.owner.submitBudgetChangeForApproval(cid, null, ch2.id, { kind: "policy" }));
      await must("7 requester sends it by policy (P06-A submit-by-policy)", () => R.approverb.submitBudgetChangeForApproval(cid, null, ch2.id, { kind: "policy" }));
      const bap = (await R.approvera.approvals(cid)).find((item) => item.subject === "budget" && item.subjectId === ch2.id);
      check("7 the approval exists for approver A", !!bap && bap.forMe === true);
      await refused("7 a direct decision is still refused once bound", () => R.owner.decideBudgetChange!(cid, null, ch2.id, "approve", null));
      await must("7 chain: A approves", () => R.approvera.decide(cid, bap!.id, "approved", null));
      await must("7 chain: owner approves", () => R.owner.decide(cid, bap!.id, "approved", null));
      check("7 the request is approved and the limit is 1,700,000", (await R.owner.budgetChange!(cid, null, ch2.id)).state === "approved" && (await R.owner.budgetRow!(cid, null, b1.id)).limit.startsWith("1700000"));
      // bind-workflow (a chosen chain on a below-tier request)
      const ch3 = await must("7 approver B requests +50,000 and binds a chosen chain (P06-A bind-workflow)", async () => {
        const row = await R.approverb.createBudgetChange!(cid, null, b1.id, { actionId: key(), direction: "increase", amount: "50000", reason: "Small" });
        await R.approverb.submitBudgetChangeForApproval(cid, null, row.id, { kind: "chain", workflowVersionId: budgetChain.id });
        return row;
      });
      const bap3 = (await R.approvera.approvals(cid)).find((item) => item.subject === "budget" && item.subjectId === ch3.id);
      check("7 bound through the chosen chain", !!bap3);
      await must("7 approver A rejects the chained change with a reason", () => R.approvera.decide(cid, bap3!.id, "rejected", "Not now"));
      check("7 the change reads rejected", (await R.owner.budgetChange!(cid, null, ch3.id)).state === "rejected");
      // withdraw
      const ch4 = await must("7 approver B requests -10,000 and withdraws it", () => R.approverb.createBudgetChange!(cid, null, b1.id, { actionId: key(), direction: "decrease", amount: "10000", reason: "Trim" }));
      await refused("7 only the requester can withdraw", () => R.owner.withdrawBudgetChange!(cid, null, ch4.id));
      const wd = await must("7 the requester withdraws", () => R.approverb.withdrawBudgetChange!(cid, null, ch4.id), (row) => row.state);
      check("7 withdrawn", wd.state === "withdrawn");
      await refused("7 a second pending request while one is open / a withdrawn one cannot be withdrawn again", () => R.approverb.withdrawBudgetChange!(cid, null, ch4.id));

      // â”€â”€ 8. Alert rules â”€â”€
      const alert = await must("8 owner creates an alert at 500,000 on spent", () => R.owner.createBudgetAlert!(cid, null, { actionId: key(), budgetId: b1.id, threshold: "500000", basis: "spent" }), (row) => `triggered=${row.triggered}`);
      const alert2 = await must("8 owner creates an alert at 200,000 on committed", () => R.owner.createBudgetAlert!(cid, null, { actionId: key(), budgetId: b1.id, threshold: "200000", basis: "committed" }));
      await R.owner.createBudgetCommitment!(cid, null, b1.id, { actionId: key(), amount: "250000" });
      const alerts = await must("8 alert list", () => R.owner.budgetAlerts!(cid, null), (rows2) => rows2.map((row) => `${row.threshold}:${row.triggered}`).join());
      check("8 the committed rule fired after the commitment, the spent one did not", alerts.find((row) => row.id === alert2.id)?.triggered === true && alerts.find((row) => row.id === alert.id)?.triggered === false);
      await refused("8 a plain member cannot create a rule", () => R.member.createBudgetAlert!(cid, null, { actionId: key(), budgetId: b1.id, threshold: "1", basis: "spent" }));
      const rev = await must("8 owner revokes the spent rule", () => R.owner.revokeBudgetAlert!(cid, null, alerts.find((row) => row.id === alert.id)!), (row) => `revoked=${row.revoked}`);
      check("8 revoked", rev.revoked === true);
      const archived = await must("8 owner archives the budget", () => R.owner.setBudgetArchived!(cid, null, b1.id, true), (row) => `archived=${row.archived}`);
      check("8 archived", archived.archived === true);
      await refused("8 a commitment on an archived budget is refused", () => R.owner.createBudgetCommitment!(cid, null, b1.id, { actionId: key(), amount: "1" }));
      await must("8 owner restores it", () => R.owner.setBudgetArchived!(cid, null, b1.id, false));

      // â”€â”€ 9. Department isolation â”€â”€
      const ob = await must("9 Dept Manager creates a budget in Ops", () => R.manager.createBudget!(cid, ops.id, { actionId: key(), title: "Ops fund", amount: "400000", startDate: today, endDate: end, projectReferenceId: null }));
      await refused("9 â€¦not at the company root", () => R.manager.createBudget!(cid, null, { actionId: key(), title: "Root", amount: "1", startDate: today, endDate: end, projectReferenceId: null }));
      await refused("9 â€¦not in Sales", () => R.manager.createBudget!(cid, sales.id, { actionId: key(), title: "Sales", amount: "1", startDate: today, endDate: end, projectReferenceId: null }));
      const mine = await must("9 the manager's budget list holds only Ops budgets", () => R.manager.budgetRows!(cid), (rows2) => rows2.map((row) => row.title).join());
      check("9 isolation", mine.length >= 1 && mine.every((row) => row.departmentId === ops.id));
      await refused("9 the manager cannot read a root budget", () => R.manager.budgetRow!(cid, null, b1.id));
      await refused("9 the manager cannot commit on a root budget", () => R.manager.createBudgetCommitment!(cid, null, b1.id, { actionId: key(), amount: "1" }));
      await must("9 the manager commits in Ops", () => R.manager.createBudgetCommitment!(cid, ops.id, ob.id, { actionId: key(), amount: "1000" }));
      await refused("9 an outsider cannot read budgets", () => R.outsider.budgetRows!(cid));
      // reimbursements in a department: a Dept Manager does not reach the root queue
      check("9 the manager is offered no root payment runs (the Backend answers 403; the adapter reads it as empty)", (await R.manager.listPaymentRuns!(cid, null)).length === 0);
      check("9 the manager is offered no Sales payment runs", (await R.manager.listPaymentRuns!(cid, sales.id)).length === 0);
      await must("9 the manager reads the Ops payment runs", () => R.manager.listPaymentRuns!(cid, ops.id));
    } finally {
      const path = process.env.LIVE_REPORT;
      const text = log.map((row) => `${row.result.startsWith("FAIL") ? "FAIL" : row.result.startsWith("INFO") ? "INFO" : "PASS"}  ${row.step}${row.result.length > 4 ? " â€” " + row.result.replace(/^(PASS|FAIL|INFO)\s?/, "") : ""}`).join("\n");
      const summary = `\nTOTAL ${log.length} steps: ${log.filter((row) => row.result.startsWith("PASS")).length} passed, ${failures.length} failed, ${log.filter((row) => row.result.startsWith("INFO")).length} info\n${failures.map((entry) => "FAILED: " + entry).join("\n")}\n`;
      if (path) writeFileSync(path, text + summary);
      console.log(text + summary);
      for (const who of names) sessions[who].end();
    }
    expect(failures).toEqual([]);
  }, 3_600_000);
});
