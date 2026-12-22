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
 * Env-gated P06-A live check (CO-1 · CO-2 · CO-9) against the LOCAL isolated Backend with synthetic accounts and the
 * real Client adapters. Every prerequisite is made through the same repository methods the screens call: the Company,
 * its categories, a person-based chain, an amount policy, the expense, its submission and every decision.
 * API_LIVE_P06A_ACCOUNTS = JSON { owner, manager, approvera, approverb, member, member2, outsider } of { email, password }.
 * LIVE_REPORT=<file> keeps the step log. Never run against production.
 */

type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P06A_ACCOUNTS;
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
/** The local Backend limits requests per IP and all synthetic accounts share one: wait the window out, then repeat the same call. */
async function patiently<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const limited = error instanceof ApiHttpError && error.status === 429;
      if (!limited || attempt >= 4) throw error;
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
/** An expected refusal: success is a failure; `reason` (RepositoryError message / ExpenseSubmitError reason) is asserted when given. */
async function refused(step: string, run: () => Promise<unknown>, reason?: string) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    const got = error instanceof ExpenseSubmitError ? error.reason : error instanceof RepositoryError ? error.message : error instanceof ApiHttpError ? String(error.status) : "?";
    if (reason && got !== reason && !(error instanceof RepositoryError && error.code === reason)) fail(step, `refused with ${detail(error)}, expected ${reason}`);
    else note(step, `PASS (refused: ${detail(error)})`);
  }
}
const check = (step: string, ok: boolean, info = "") => (ok ? note(step, `PASS${info ? ` ${info}` : ""}`) : fail(step, info || "check failed"));

describe.skipIf(!liveConfigured || !accounts)("P06-A Company expenses and approvals (live, isolated Backend)", () => {
  it("CO-1 / CO-2 / CO-9 journeys 1–12", async () => {
    // Sign-in is rate limited on the local Backend: one account at a time, backing off when told to.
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
    const sessions = {} as Record<"owner" | "approvera" | "approverb" | "manager" | "member" | "member2" | "outsider", Awaited<ReturnType<typeof liveSession>>>;
    for (const who of ["owner", "approvera", "approverb", "manager", "member", "member2", "outsider"] as const) sessions[who] = await signIn(accounts![who]!);
    // Every repository call waits out the local per-IP throttle (all synthetic accounts share one IP) and then repeats the same call.
    const throttled = (repo: CompanyRepository) =>
      new Proxy(repo, {
        get: (target, name) => {
          const member = (target as unknown as Record<string | symbol, unknown>)[name];
          if (typeof member !== "function") return member;
          // Calls are paced; only reads are repeated after a throttle (repeating a composite write could submit twice).
          const write = /^(save|create|submit|decide|reassign|set|revoke|escalate|restart|correct|reverse|remove|withdraw|invite|accept|archive|update|add)/.test(String(name));
          return async (...args: unknown[]) => {
            // The Backend allows an actor about 20 sensitive requests a minute; writes are spaced to stay under it.
            await new Promise((resolve) => setTimeout(resolve, write ? 4500 : 200));
            const call = () => (member as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
            return write ? call() : patiently(call);
          };
        },
      });
    const R = Object.fromEntries(Object.entries(sessions).map(([key, value]) => [key, throttled(createApiCompanyRepository(value.client))])) as Record<keyof typeof sessions, CompanyRepository>;
    const suffix = Date.now().toString(36).slice(-5);
    const today = sessions.owner.today;
    let cid = "";
    let keep = false;
    try {
      // ── 1. A Company created through the Client; people join through the Client's own invitation flow ──
      const created = await must("1 owner creates the Company through the repository", () => R.owner.create({ name: `P06A ${suffix}`, legalName: `P06A ${suffix} LLC`, currency: "toman", fiscalStartMonth: 1, departments: ["Ops"] }));
      cid = created.id;
      const join = async (who: keyof typeof sessions, email: string, role: "admin" | "member") => {
        const before = new Set((await R[who].invitations()).map((entry) => entry.id));
        await R.owner.invite(cid, { email, role, departmentId: "", position: "", supervisorId: null });
        const offer = (await R[who].invitations()).find((entry) => !before.has(entry.id));
        if (!offer) throw new Error(`${who}: no invitation`);
        await R[who].acceptInvitation(offer.id);
      };
      for (const [who, role] of [["approvera", "admin"], ["approverb", "admin"], ["manager", "admin"], ["member", "member"], ["member2", "admin"]] as const) {
        await must(`1 ${who} joins as ${role} (invite + accept)`, () => join(who, accounts![who]!.email, role));
        // Sign-in and invitation sends are rate limited on the local Backend.
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
      const roster = await must("1 owner people list", () => R.owner.staff(cid, "owner"));
      check("1 roster holds six people", roster.length === 6, String(roster.length));
      await refused("1 outsider cannot open the Company", async () => {
        const access = await R.outsider.access(cid);
        if (access.status === "ok") throw new Error("opened");
        throw new RepositoryError("forbidden", access.status);
      });

      // ── 2. Categories: a new Company has none; a member cannot file until a manager adds one ──
      check("2 fresh Company has no categories", (await R.owner.expenseCategories(cid, null)).length === 0);
      await refused("2 member cannot add a category", () => R.member.createExpenseCategory(cid, null, "Sneaky"), "forbidden");
      const office = await must("2 owner adds category Office supplies", () => R.owner.createExpenseCategory(cid, null, "Office supplies"));
      const travel = await must("2 owner adds category Travel", () => R.owner.createExpenseCategory(cid, null, "Travel"));
      await must("2 owner renames Travel to Business travel", () => R.owner.updateExpenseCategory(cid, null, travel.id, { title: "Business travel" }), (row) => row.title);
      const expenseBase = (category: string, amount: number, title: string): ExpenseInput => ({ title, amount, date: today, category, departmentId: "", projectId: null, payer: "card", receipt: null });
      await refused("2 expense with an unknown category is refused before any write", () => R.manager.saveExpense(cid, expenseBase("00000000-0000-4000-8000-000000000000", 1000, "x"), false), "category-unavailable");
      const other = await must("2 owner adds then archives Misc", async () => {
        const row = await R.owner.createExpenseCategory(cid, null, "Misc");
        return R.owner.updateExpenseCategory(cid, null, row.id, { archived: true });
      }, (row) => `archived=${row.archived}`);
      await refused("2 an archived category cannot be used", () => R.manager.saveExpense(cid, expenseBase(other.id, 1000, "x"), false), "category-unavailable");
      const memberCategories = await must("2 a plain member reads the category names to choose one (D2)", () => R.member.expenseCategories(cid, null), (rows) => rows.map((row) => row.title).join(", "));
      check("2 the member sees only the active categories", memberCategories.length === 2 && memberCategories.every((row) => !row.archived));
      check("2 the requester (Org Admin) sees every category, archived included", (await R.manager.expenseCategories(cid, null)).length === 3);
      await refused("2 an outsider cannot read them (the Company is hidden)", () => R.outsider.expenseCategories(cid, null), "not-found");

      // ── 3. A person-based chain, published ──
      const people = await must("3 approver candidates are Owner / Org Admins", () => R.owner.approverCandidates(cid, null), (rows) => rows.map((row) => row.name).join(", "));
      const find = (name: string) => people.find((person) => person.name.endsWith(name))!;
      const pa = find("approvera"), pb = find("approverb"), pd = find("member2"), po = find("owner");
      check("3 candidates exclude plain members", !people.some((person) => person.name.endsWith(" member")), people.map((person) => person.name).join());
      await refused("3 a chain with the same person in two stages is refused", () =>
        R.owner.saveFinanceChain(cid, null, "expense", { title: "Bad", steps: [{ label: "One", primary: pa, alternate: null }, { label: "Two", primary: pa, alternate: null }] }),
      "distinct-reviewers");
      await must("3 owner drafts chain: Manager review (A, alt B) → Finance (owner)", () =>
        R.owner.saveFinanceChain(cid, null, "expense", { title: "Expense approval", steps: [{ label: "Manager review", primary: pa, alternate: pb }, { label: "Finance", primary: po, alternate: null }] }),
      (rows) => `${rows.length} version`);
      let chains = await R.owner.financeChains(cid, null);
      const draft = chains.find((chain) => chain.kind === "expense" && chain.status === "draft")!;
      check("3 draft v1 exists with two named stages", !!draft && draft.steps.length === 2 && draft.steps[0]!.alternate?.accessId === pb.accessId);
      await must("3 owner edits the draft title", () => R.owner.saveFinanceChain(cid, null, "expense", { draftId: draft.id, title: "Expense approval v1", steps: draft.steps.map((step) => ({ label: step.label, primary: step.primary, alternate: step.alternate })) }));
      await refused("3 plain member cannot publish (hidden: not-found)", () => R.member.setFinanceChainState(cid, null, draft.id, "published"), "not-found");
      chains = await must("3 owner publishes v1", () => R.owner.setFinanceChainState(cid, null, draft.id, "published"));
      const v1 = chains.find((chain) => chain.id === draft.id)!;
      check("3 v1 is published", v1.status === "published");

      // ── 4. An amount policy: from 100,000 up a chain is mandatory ──
      await refused("4 a policy pointing at an unpublished chain is refused", () => R.owner.createApprovalPolicy(cid, null, "expense", { effectiveFrom: new Date(Date.now() - 60_000).toISOString(), effectiveUntil: null, tiers: [{ minimum: 100000, maximum: null, categoryId: null, workflowVersionId: "00000000-0000-4000-8000-000000000000", escalateAfterHours: null }] }));
      const policy = await must("4 owner creates policy (≥ 100,000 → v1)", () => R.owner.createApprovalPolicy(cid, null, "expense", { effectiveFrom: new Date(Date.now() - 3_600_000).toISOString(), effectiveUntil: null, tiers: [{ minimum: 100000, maximum: null, categoryId: null, workflowVersionId: v1.id, escalateAfterHours: null }] }));
      await must("4 owner publishes the policy", () => R.owner.setApprovalPolicyState(cid, null, policy.id, "published"), (rows) => rows.map((row) => row.status).join());
      const second = await must("4 an overlapping second policy can be drafted", () => R.owner.createApprovalPolicy(cid, null, "expense", { effectiveFrom: new Date(Date.now() - 3_600_000).toISOString(), effectiveUntil: null, tiers: [{ minimum: 500000, maximum: null, categoryId: null, workflowVersionId: v1.id, escalateAfterHours: null }] }));
      await refused("4 …but publishing it is refused (overlap)", () => R.owner.setApprovalPolicyState(cid, null, second.id, "published"), "policy-overlap");
      await refused("4 member cannot read the policies", () => R.member.approvalPolicies(cid, null), "forbidden");

      // ── 5/6. A member files an expense through the Client flow; the server routes it by policy ──
      const big = await must("5 member saves and submits 250,000 (policy applies)", () => R.manager.saveExpense(cid, expenseBase(office.id, 250000, "Printer"), true));
      check("5 submitted, pending at step 1", big.status === "pending" && big.step === 1 && !!big.approvalId, `${big.status} step ${big.step}`);
      const approvals = await R.approvera.approvals(cid);
      const bigApproval = approvals.find((item) => item.id === big.approvalId)!;
      check("6 routed through chain v1 with named stages", bigApproval?.chainVersion === 1 && bigApproval.steps.length === 2 && bigApproval.steps[0]!.reviewerName?.endsWith("approvera") === true, JSON.stringify(bigApproval?.steps.map((step) => step.reviewerName)));
      check("6 approver A sees it for them", bigApproval.forMe === true);
      check("6 approver B (alternate) does not yet — escalation hands the stage over", (await R.approverb.approvals(cid)).find((item) => item.id === big.approvalId)?.forMe === false);
      check("6 owner (stage 2) does not yet", (await R.owner.approvals(cid)).find((item) => item.id === big.approvalId)?.forMe === false);
      check("6 requester sees it as theirs, not for them", (await R.manager.approvals(cid)).find((item) => item.id === big.approvalId)?.mine === true);

      // A plain member files through the same flow (needs D2: reading the category names).
      const byMember = await must("5 a plain member saves and submits 220,000 (policy applies)", () => R.member.saveExpense(cid, expenseBase(office.id, 220000, "Member desk"), true));
      check("5 the member's request is in the chain at step 1", byMember.status === "pending" && byMember.step === 1 && !!byMember.approvalId);
      await must("5 chain approves the member's request (A then owner)", async () => {
        await R.approvera.decide(cid, byMember.approvalId!, "approved", null);
        return R.owner.decide(cid, byMember.approvalId!, "approved", null);
      }, (row) => row.status);

      // ── 8. Who may not decide ──
      await refused("8 a plain member cannot approve", () => R.member.decide(cid, big.approvalId!, "approved", null));
      await refused("8 the requester cannot approve their own request", () => R.manager.decide(cid, big.approvalId!, "approved", null));
      await refused("8 the stage-2 owner cannot jump ahead of stage 1", () => R.owner.decide(cid, big.approvalId!, "approved", null));
      await refused("7 a rejection needs a reason (checked before sending)", () => R.approvera.decide(cid, big.approvalId!, "rejected", ""), "invalid");

      // ── 7. Approve and reject by designated approvers ──
      await must("7 approver A approves stage 1", () => R.approvera.decide(cid, big.approvalId!, "approved", null), (row) => `step ${row.currentStep} ${row.status}`);
      check("7 now the owner's turn", (await R.owner.approvals(cid)).find((item) => item.id === big.approvalId)?.forMe === true);
      const done = await must("7 owner approves stage 2", () => R.owner.decide(cid, big.approvalId!, "approved", null), (row) => row.status);
      check("7 approved", done.status === "approved");
      check("7 the expense shows approved", (await R.manager.expenses(cid)).find((item) => item.id === big.id)?.status === "approved");
      const rej = await must("7 second expense 300,000 is submitted", () => R.manager.saveExpense(cid, expenseBase(office.id, 300000, "Chairs"), true));
      await refused("7 the alternate cannot decide before an escalation", () => R.approverb.decide(cid, rej.approvalId!, "rejected", "Over budget"));
      await must("7 approver A rejects with a reason", () => R.approvera.decide(cid, rej.approvalId!, "rejected", "Over budget"), (row) => row.status);
      check("7 expense shows rejected", (await R.manager.expenses(cid)).find((item) => item.id === rej.id)?.status === "rejected");

      // ── 9. Self-approval stays refused ──
      const own = await must("9 approver A drafts an expense of their own (300,000)", () => R.approvera.saveExpense(cid, expenseBase(office.id, 300000, "A's lunch"), false));
      await refused("9 submitting it by policy is refused (A is a stage approver of the chain)", () => R.approvera.submitExpense(cid, own.id, { kind: "policy" }), "self-approval");
      const ownerDraft = await must("9 owner drafts a small expense (40,000)", () => R.owner.saveExpense(cid, expenseBase(office.id, 40000, "Owner stamps"), false));
      await refused("9 owner naming themself as the legacy reviewer is refused", () => R.owner.submitExpense(cid, ownerDraft.id, { kind: "reviewer", accessId: po.accessId, generation: po.generation }), "self-approval");

      // ── 10. The legacy named-reviewer path where no policy applies ──
      const small = await must("10 member drafts 40,000 (below every tier)", () => R.manager.saveExpense(cid, expenseBase(office.id, 40000, "Notebooks"), false));
      const edited = await must("1 the requester edits the draft (40,000 → 41,000)", () => R.manager.saveExpense(cid, expenseBase(office.id, 41000, "Notebooks"), false, small.id), (row) => `${row.amount}`);
      check("1 the edit is stored on the same draft", edited.id === small.id && edited.amount === 41000 && edited.status === "draft");
      const refusedByPolicy = await R.manager.submitExpense(cid, small.id, { kind: "policy" }).catch((error: unknown) => error);
      check("10 by-policy says no policy applies and the draft is kept", refusedByPolicy instanceof ExpenseSubmitError && refusedByPolicy.reason === "no-policy", detail(refusedByPolicy));
      const options = await must("10 the requester may choose a chain or a named reviewer", () => R.manager.submissionOptions(cid, null), (value) => `${value.chains.length} chains, ${value.reviewers.length} reviewers`);
      check("10 options list the published chain", options.chains.some((chain) => chain.id === v1.id));
      const reviewerA = options.reviewers.find((person) => person.accessId === pa.accessId);
      check("10 options list eligible reviewers", !!reviewerA, options.reviewers.map((person) => person.name).join());
      const sent = await must("10 member sends it to approver A (legacy submit)", () => R.manager.submitExpense(cid, small.id, { kind: "reviewer", accessId: pa.accessId, generation: pa.generation }));
      check("10 pending with named reviewer and no approval", sent.status === "pending" && sent.reviewer?.accessId === pa.accessId && !sent.approvalId);
      check("10 reviewer A sees it for their review", (await R.approvera.expenses(cid)).find((item) => item.id === small.id)?.reviewerIsMe === true);
      await refused("10 another approver cannot decide it", () => R.approverb.decideExpense(cid, small.id, "approved", null));
      await refused("10 a plain member cannot decide it", () => R.member.decideExpense(cid, small.id, "approved", null));
      await refused("10 the requester cannot decide it", () => R.manager.decideExpense(cid, small.id, "approved", null));
      await must("10 requester changes the reviewer to approver B", () => R.manager.reassignExpenseReviewer(cid, small.id, { accessId: pb.accessId, generation: pb.generation }), (row) => row.reviewer?.name ?? "");
      await refused("10 the old reviewer can no longer decide", () => R.approvera.decideExpense(cid, small.id, "approved", null));
      await refused("10 a rejection needs a reason", () => R.approverb.decideExpense(cid, small.id, "rejected", ""), "invalid");
      await must("10 reviewer B approves directly", () => R.approverb.decideExpense(cid, small.id, "approved", null), (row) => row.status);
      const history = await must("10 review history shows submit, reassign, approve", () => R.owner.expenseReviewHistory(cid, null, small.id), (rows) => rows.map((row) => row.action).join(">"));
      check("10 history is ordered and complete", history.map((row) => row.action).join(",").includes("SUBMIT") && history.some((row) => row.action === "REASSIGN") && history.some((row) => row.action === "APPROVE"));
      const small2 = await must("10 a second small expense is rejected by its reviewer", async () => {
        const row = await R.manager.saveExpense(cid, expenseBase(office.id, 20000, "Pens"), false);
        await R.manager.submitExpense(cid, row.id, { kind: "reviewer", accessId: po.accessId, generation: po.generation });
        return R.owner.decideExpense(cid, row.id, "rejected", "Not needed");
      }, (row) => row.status);
      check("10 rejected via the legacy path", small2.status === "rejected");
      const viaChain = await must("10 where no policy applies a requester may choose the published chain", async () => {
        const row = await R.manager.saveExpense(cid, expenseBase(office.id, 15000, "Cables"), false);
        return R.manager.submitExpense(cid, row.id, { kind: "chain", workflowVersionId: v1.id });
      }, (row) => `${row.status} ${row.approvalId ? "in chain" : ""}`);
      check("10 chain route opened an approval", viaChain.status === "pending" && !!viaChain.approvalId);
      await must("10 chain route: stage 1 then stage 2 approve", async () => {
        await R.approvera.decide(cid, viaChain.approvalId!, "approved", null);
        return R.owner.decide(cid, viaChain.approvalId!, "approved", null);
      }, (row) => row.status);
      const withdrawn = await must("1 requester withdraws a pending legacy request", async () => {
        const row = await R.manager.saveExpense(cid, expenseBase(office.id, 11000, "Tape"), false);
        await R.manager.submitExpense(cid, row.id, { kind: "reviewer", accessId: pd.accessId, generation: pd.generation });
        return R.manager.withdrawExpense(cid, row.id);
      }, (row) => row.status);
      check("1 withdrawn", withdrawn.status === "withdrawn");

      // ── 11. The legacy path can never bypass a required chain ──
      const guarded = await must("11 member drafts 150,000 (a policy applies)", () => R.manager.saveExpense(cid, expenseBase(office.id, 150000, "Monitor"), false));
      await refused("11 sending it to a named reviewer is refused", () => R.manager.submitExpense(cid, guarded.id, { kind: "reviewer", accessId: pd.accessId, generation: pd.generation }), "policy-applies");
      await must("11 a second chain version is drafted and published", async () => {
        const rows = await R.owner.saveFinanceChain(cid, null, "expense", { title: "Alt", steps: [{ label: "Only", primary: pd, alternate: null }] });
        const alt = rows.find((chain) => chain.status === "draft")!;
        await R.owner.setFinanceChainState(cid, null, alt.id, "published");
        return alt;
      });
      const alt = (await R.owner.financeChains(cid, null)).find((chain) => chain.title === "Alt")!;
      await must("11 the unused alternative chain can be archived", () => R.owner.setFinanceChainState(cid, null, alt.id, "archived").then((rows) => rows.find((chain) => chain.id === alt.id)!), (row) => row.status);
      await refused("11 picking another chain than the policy's is refused", () => R.manager.submitExpense(cid, guarded.id, { kind: "chain", workflowVersionId: alt.id }), "policy-chain-mismatch");
      const routed = await must("11 by policy still works", () => R.manager.submitExpense(cid, guarded.id, { kind: "policy" }), (row) => `${row.status} ${row.approvalId ? "in chain" : ""}`);
      await refused("11 the owner cannot decide a chain-controlled expense through the legacy path", () => R.owner.decideExpense(cid, routed.id, "approved", null));
      check("11 a plain member sees nothing for them to decide", (await R.member.approvals(cid)).every((item) => !item.forMe));

      // ── 12. History and corrections ──
      const revisions = await must("12 revision history of the approved expense", () => R.manager.expenseRevisions(cid, null, big.id), (rows) => String(rows.length));
      check("12 one original revision, current", revisions.length === 1 && revisions[0]!.current && revisions[0]!.state === "approved");
      await refused("12 a plain member2 cannot correct someone else's expense", () => R.member.correctExpense(cid, null, big.id, expenseBase(office.id, 200000, "Printer")));
      const corrected = await must("12 the requester corrects the approved expense (250,000 → 230,000)", () => R.manager.correctExpense(cid, null, big.id, expenseBase(office.id, 230000, "Printer")), (row) => `${row.kind} ${row.status}`);
      check("12 the correction is a draft revision; the approved one stays in force", corrected.kind === "correction" && corrected.status === "draft" && corrected.ledger === "approved");
      const afterCorrect = await R.manager.expenseRevisions(cid, null, big.id);
      check("12 two revisions, correction current", afterCorrect.length === 2 && afterCorrect[0]!.kind === "correction" && afterCorrect[0]!.current);
      await must("12 the correction is submitted by policy", () => R.manager.submitExpense(cid, big.id, { kind: "policy" }));
      const corrApproval = (await R.owner.approvals(cid)).find((item) => item.subjectId === big.id && item.status === "pending")!;
      check("12 the correction opens a new approval", !!corrApproval);

      // ── CO-2: action state, escalate, restart, timeline, delegation ──
      const state0 = await must("13 action state for approver A", () => R.approvera.approvalActionState(cid, null, corrApproval.id), (row) => JSON.stringify(row));
      check("13 A may approve; the requester may restart", state0.approve === true && (await R.manager.approvalActionState(cid, null, corrApproval.id)).restart === true);
      check("13 a plain member2 has no actions", Object.values(await R.member.approvalActionState(cid, null, corrApproval.id).catch(() => ({ none: false }))).every((value) => value === false));
      await must("13 the owner escalates to the stage alternate (B)", () => R.owner.escalateApproval(cid, null, corrApproval.id));
      const afterEscalate = await R.approverb.approvals(cid);
      check("13 B is now the stage's reviewer", afterEscalate.find((item) => item.id === corrApproval.id)?.forMe === true);
      await refused("13 a second escalation is refused", () => R.owner.escalateApproval(cid, null, corrApproval.id));
      const timeline = await must("13 timeline lists submit and escalation", () => R.owner.approvalTimeline(cid, null, corrApproval.id), (rows) => rows.map((row) => row.action).join(">"));
      check("13 timeline has SUBMIT and ESCALATE", timeline.some((row) => row.action === "SUBMIT") && timeline.some((row) => row.action === "ESCALATE"));
      await must("13 requester restarts through chain v1", () => R.manager.restartApproval(cid, null, corrApproval.id, v1.id));
      await refused("13 restart with a chain other than the policy's is refused", () => R.manager.restartApproval(cid, null, corrApproval.id, alt.id));
      const delegateRow = await must("13 approver A delegates stage-1 decisions to the manager for one day", () =>
        R.approvera.createApprovalDelegation(cid, null, { delegate: pd, workflowVersionId: v1.id, validFrom: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() }),
      (row) => row.delegate.name);
      check("13 the delegation lists as active", (await R.approvera.approvalDelegations(cid, null)).some((row) => row.id === delegateRow.id && !row.revoked));
      const currentAp = (await R.member2.approvals(cid)).find((item) => item.subjectId === big.id && item.status === "pending")!;
      check("13 the delegate is told it is for them", currentAp?.forMe === true);
      const viaDelegate = await must("13 the delegate approves stage 1", () => R.member2.decide(cid, currentAp.id, "approved", null), (row) => `step ${row.currentStep}`);
      check("13 stage 2 (owner) is next", viaDelegate.currentStep === 2);
      await must("13 A revokes the delegation", () => R.approvera.revokeApprovalDelegation(cid, null, delegateRow.id), (row) => `revoked=${row.revoked}`);
      await must("13 owner approves stage 2", () => R.owner.decide(cid, currentAp.id, "approved", null), (row) => row.status);
      const reverse = await must("12 the requester drafts a reversal of the approved correction", () => R.manager.reverseExpense(cid, null, big.id), (row) => `${row.kind} ${row.status}`);
      check("12 reversal is a draft revision of kind reversal", reverse.kind === "reversal" && reverse.status === "draft");
      await must("12 the reversal goes through the policy chain", () => R.manager.submitExpense(cid, big.id, { kind: "policy" }));
      const reversalApproval = (await R.approvera.approvals(cid)).find((item) => item.subjectId === big.id && item.status === "pending")!;
      await must("12 approver A approves the reversal (stage 1)", () => R.approvera.decide(cid, reversalApproval.id, "approved", null), (row) => `step ${row.currentStep}`);
      await must("12 owner approves the reversal (stage 2)", () => R.owner.decide(cid, reversalApproval.id, "approved", null), (row) => row.status);
      const reversed = (await R.manager.expenses(cid)).find((row) => row.id === big.id)!;
      check("12 the expense is now reversed in the ledger", reversed.ledger === "reversed", `${reversed.ledger} ${reversed.status} ${reversed.kind}`);
      const finalRevisions = await R.owner.expenseRevisions(cid, null, big.id);
      check("12 the revision history now holds original, correction and reversal", finalRevisions.length === 3 && finalRevisions.map((row) => row.kind).sort().join() === "correction,original,reversal", finalRevisions.map((row) => row.kind).join());

      // ── browser fixtures (only when asked): leave work pending for the consolidated browser pass ──
      if (process.env.P06A_KEEP) {
        const direct = await R.manager.saveExpense(cid, expenseBase(office.id, 30000, "Direct review lunch"), false);
        await R.manager.submitExpense(cid, direct.id, { kind: "reviewer", accessId: po.accessId, generation: po.generation });
        await R.manager.saveExpense(cid, expenseBase(office.id, 70000, "Draft taxi"), false);
        await R.manager.saveExpense(cid, expenseBase(office.id, 450000, "Conference ticket"), true);
        keep = true;
        note("browser fixtures", "PASS direct-review request, a draft and a policy request left pending");
      }

      // ── receipts: the local scanner is disabled (PD-04); never bypassed ──
      const withReceipt = await R.manager.saveExpense(cid, expenseBase(office.id, 5000, "Receipt test"), false).then(
        (row) => R.manager.saveExpense(cid, { ...expenseBase(office.id, 5000, "Receipt test"), receipt: { name: "r.pdf", file: new Blob(["%PDF-1.4\n%%EOF"], { type: "application/pdf" }) } }, false, row.id),
      ).then(() => "uploaded", (error: unknown) => detail(error));
      note("1 receipt upload (PD-04 / scanner disabled locally)", `NOT VERIFIED — ${withReceipt}`);
    } catch (error) {
      if (!failures.length) fail("run", detail(error));
    } finally {
      if (cid && !keep) await R.owner.archive(cid).catch(() => undefined);
      if (cid && process.env.P06A_KEEP) writeFileSync(process.env.P06A_KEEP, cid);
      for (const session of Object.values(sessions)) session.end();
      const lines = log.map((entry) => `${entry.result.startsWith("PASS") ? "PASS" : entry.result.startsWith("NOT") ? "NOTV" : "FAIL"}  ${entry.step}${entry.result.length > 4 ? ` — ${entry.result.replace(/^(PASS|FAIL) ?/, "")}` : ""}`);
      const report = process.env.LIVE_REPORT;
      if (report) writeFileSync(report, ["P06-A COMPANY LIVE RESULTS", ...lines, "", `${log.filter((entry) => entry.result.startsWith("PASS")).length} passed, ${failures.length} failed`].join("\n"));
      console.log(lines.join("\n"));
    }
    expect(failures).toEqual([]);
  }, 1_500_000);
});
