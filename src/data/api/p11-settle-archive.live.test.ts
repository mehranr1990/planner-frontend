import { readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import type { ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { settlementExceedsBalance } from "@/features/social/expenses/ledger-currency";
import type { ExpenseScope } from "../social-domain";
import { SocialError, type SocialRepository } from "../social-repositories";
import { createApiSocial } from "./api-social-repository";
import { createApiTeamRepositories } from "./api-team-repositories";
import { liveSession } from "./live-support";

/*
 * Env-gated P11 live checks against the LOCAL isolated Backend (never production):
 *  A. Social settlement over-settlement guard (422 SETTLEMENT_EXCEEDS_BALANCE), real adapters.
 *  B. Team archive / restore: a member reads an ARCHIVED Team; writes refused; restore reopens writes.
 * API_LIVE_P11_ACCOUNTS = JSON { so, sp, sc, to, tm, tx }; P11_PART = A | B | AB. P11_REPORT=<file> keeps the log.
 */
type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P11_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<string, Account>) : null;
const live = Boolean(process.env.API_LIVE_ORIGIN && process.env.API_LIVE_TRUSTED_ORIGIN && accounts);
const part = process.env.P11_PART ?? "AB";

const log: string[] = [];
const failures: string[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (line: string) => log.push(line);
const check = (step: string, ok: boolean, text = "") => {
  say(`${ok ? "PASS" : "FAIL"} ${step}${text ? ` | ${text}` : ""}`);
  if (!ok) failures.push(step);
};
const desc = (error: unknown) =>
  error instanceof ApiHttpError
    ? `HTTP ${error.status} code=${String(error.code)} details=${JSON.stringify(error.details)}`
    : error instanceof SocialError
      ? `SocialError ${error.code} reason=${error.reason}`
      : String(error);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = { request: (m: string, p: string, init?: object) => Promise<{ data: any }> };
const raw = (client: ApiClient) => client as unknown as Raw;
const throttled = (client: ApiClient): ApiClient =>
  new Proxy(client, {
    get(target, prop, receiver) {
      if (prop !== "request") return Reflect.get(target, prop, receiver);
      return async (...args: unknown[]) => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await (target.request as (...a: unknown[]) => Promise<unknown>)(...args);
          } catch (error) {
            if (!(error instanceof ApiHttpError && error.status === 429) || attempt >= 8) throw error;
            await sleep(Math.min(65_000, Math.max(3_000, (error.retryAfter ?? 5) * 1000)));
          }
        }
      };
    },
  });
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
/** HTTP outcome of a raw call: status (200 for any 2xx) and the error body parts. */
async function probe(client: ApiClient, method: string, path: string, init?: object) {
  try {
    const r = await raw(client).request(method, path, init);
    return { status: 200, code: null as string | null, detail0: null as string | null, data: r.data };
  } catch (error) {
    if (error instanceof ApiHttpError) return { status: error.status, code: String(error.code), detail0: (error.details?.[0] as { code?: string } | undefined)?.code ?? null, data: null };
    return { status: -1, code: String(error), detail0: null, data: null };
  }
}
const key = () => crypto.randomUUID();
const GS = "/api/v1/social-groups/{id}/settlements";

describe.skipIf(!live)("P11 settle + archive live checks", () => {
  it("A. Social over-settlement guard", { timeout: 1_200_000, skip: !part.includes("A") }, async () => {
    try {
      const who = ["so", "sp", "sc"] as const;
      type W = (typeof who)[number];
      const sess = {} as Record<W, Awaited<ReturnType<typeof liveSession>>>;
      const cl = {} as Record<W, ApiClient>;
      const U = {} as Record<W, { id: string; name: string }>;
      const R = {} as Record<W, SocialRepository>;
      for (const w of who) {
        sess[w] = await patiently(() => liveSession(accounts![w]));
        cl[w] = throttled(sess[w].client);
        const s = (await raw(cl[w]).request("get", "/api/v1/auth/get-session")).data;
        U[w] = { id: s.user.id, name: s.user.name };
        R[w] = createApiSocial(cl[w], U[w]);
      }
      const today = sess.so.today;
      const suffix = Date.now().toString(36).slice(-6);
      const CCY = process.env.P11_LEDGER ?? "EUR";
      let n = 0;
      const idOf = async (S: ExpenseScope, viewer: W, target: W) => {
        const view = await R[viewer].expenses.participants(S);
        const hit = viewer === target ? view.find((p) => p.id === "me") : view.find((p) => p.name === U[target].name);
        if (!hit) throw new Error(`${target} not in ${viewer}'s view`);
        return hit.id;
      };
      const O = R.so;
      /** A group in CCY where sp (debtor) owes so (creditor) exactly 25000 minor (250.00): one 75000 expense paid by so, split equally by three. */
      const makeGroup = async (label: string): Promise<{ S: ExpenseScope; payee: string }> => {
        const gid = await O.groups.create({ name: `P11A ${label} ${suffix}`, description: "", publicSummary: "", topic: "other", currency: "irr", ledgerCurrency: CCY, visibility: "private", inviteIds: [], clientOpId: `a-g-${label}-${suffix}` });
        await O.invitations.send(gid, [U.sp.id, U.sc.id]);
        for (const m of ["sp", "sc"] as W[]) {
          const pending = (await R[m].invitations.pending()).items.find((i) => i.groupId === gid);
          if (!pending) throw new Error(`${m} invitation missing`);
          await R[m].invitations.answerPending(pending, true);
        }
        const S: ExpenseScope = { kind: "group", id: gid };
        const ids = await Promise.all(who.map((w) => idOf(S, "so", w)));
        const e = await O.expenses.propose({ scope: S, activityId: null, title: "Villa", amount: 75000, payerId: ids[0]!, day: today, split: { method: "equal", participants: ids }, receipt: null, clientOpId: `a-${suffix}-${++n}` });
        await O.expenses.list(S);
        await O.expenses.approve(e);
        const payee = await idOf(S, "sp", "so");
        return { S, payee };
      };
      const owes = async (S: ExpenseScope, w: W) => (await R[w].balances.forScope(S)).mine.net;
      const rec = (S: ExpenseScope, payee: string, amount: number, tag: string) => R.sp.settlements.record({ scope: S, fromId: "me", toId: payee, amount, note: "", clientOpId: `a-${suffix}-${tag}-${++n}` });
      const outcome = async (run: () => Promise<unknown>) => {
        try {
          return { ok: true as const, v: await run() };
        } catch (error) {
          return { ok: false as const, error };
        }
      };
      const rows = async (S: ExpenseScope) => (await R.sp.settlements.list(S)).map((x) => `${x.status}:${x.amount}`).sort();
      const rawBody = (payee: string, amount: number, id = crypto.randomUUID()) => ({ id, payeeActorId: payee, currency: CCY, amountMinor: String(amount), note: null });
      const rawPost = (gid: string, body: object, idem = key()) => probe(cl.sp, "post", GS, { path: { id: gid }, header: { "Idempotency-Key": idem }, body });
      const exceeds = (r: { ok: boolean; error?: unknown }) => !r.ok && settlementExceedsBalance(r.error);
      const why = (r: { ok: boolean; v?: unknown; error?: unknown }) => (r.ok ? `accepted ${String(r.v)}` : desc(r.error));

      // ---------- Group 1: over-balance, pending counting, dispute/cancel ----------
      const g1 = await makeGroup("g1");
      say(`INFO ledger=${CCY} group1=${g1.S.id}`);
      const net1 = await owes(g1.S, "sp");
      check("setup: debtor sp owes exactly 250.00 (net -25000)", net1 === -25000, `net=${net1}`);

      // (1) above the balance
      const rawOver = await rawPost(g1.S.id, rawBody(g1.payee, 25001));
      check("(1) raw POST 25001 on a 25000 balance -> 422 details[0].code SETTLEMENT_EXCEEDS_BALANCE", rawOver.status === 422 && rawOver.detail0 === "SETTLEMENT_EXCEEDS_BALANCE", `status=${rawOver.status} code=${rawOver.code} details0=${rawOver.detail0}`);
      const ad1 = await outcome(() => rec(g1.S, g1.payee, 25001, "over"));
      const err1 = ad1.ok ? null : ad1.error;
      check("(7) adapter throws SocialError(invalid) with reason SETTLEMENT_EXCEEDS_BALANCE", err1 instanceof SocialError && err1.code === "invalid" && err1.reason === "SETTLEMENT_EXCEEDS_BALANCE", why(ad1));
      check("(7) settlementExceedsBalance(error) recognises it", settlementExceedsBalance(err1));
      check("(7) settlementExceedsBalance is false for unrelated errors", !settlementExceedsBalance(new SocialError("invalid", "LEDGER_CURRENCY_MISMATCH", "LEDGER_CURRENCY_MISMATCH")) && !settlementExceedsBalance(null) && !settlementExceedsBalance(new Error("x")));
      check("(1) nothing recorded after the refusals", (await rows(g1.S)).length === 0, (await rows(g1.S)).join(","));
      check("(1) balance unchanged", (await owes(g1.S, "sp")) === -25000);

      // (2) partial accepted; (4) pending counts
      const a100 = await outcome(() => rec(g1.S, g1.payee, 10000, "p1"));
      check("(2) partial 100.00 of 250.00 accepted (RECORDED)", a100.ok, why(a100));
      const r151 = await outcome(() => rec(g1.S, g1.payee, 15001, "p2"));
      check("(4) after 100.00 pending, 150.01 refused (adapter)", exceeds(r151), why(r151));
      const rawStatus151 = await rawPost(g1.S.id, rawBody(g1.payee, 15001));
      check("(4) raw 15001 -> 422 SETTLEMENT_EXCEEDS_BALANCE", rawStatus151.status === 422 && rawStatus151.detail0 === "SETTLEMENT_EXCEEDS_BALANCE", `status=${rawStatus151.status} details0=${rawStatus151.detail0}`);
      const a150 = await outcome(() => rec(g1.S, g1.payee, 15000, "p3"));
      check("(4) 150.00 accepted (exactly the remainder)", a150.ok, why(a150));
      const rOne = await outcome(() => rec(g1.S, g1.payee, 1, "p4"));
      check("(4) with 250.00 pending, even 0.01 refused", exceeds(rOne), why(rOne));
      check("(4) exactly two RECORDED rows", JSON.stringify(await rows(g1.S)) === JSON.stringify(["recorded:10000", "recorded:15000"]), (await rows(g1.S)).join(","));
      check("(4) pending settlements do not move the net (still -25000)", (await owes(g1.S, "sp")) === -25000);

      // (5) dispute then cancel frees the amount
      if (a100.ok && a150.ok) {
        await R.so.settlements.list(g1.S);
        const dispute = await outcome(() => R.so.settlements.dispute(a100.v as string, "not received"));
        check("(5) payee disputes the 100.00 settlement", dispute.ok, why(dispute));
        const afterDispute = await outcome(() => rec(g1.S, g1.payee, 10000, "d1"));
        check("(5) DISPUTED does not count: a new 100.00 accepted while 150.00 still pending", afterDispute.ok, why(afterDispute));
        const stillOver = await outcome(() => rec(g1.S, g1.payee, 1, "d2"));
        check("(5) 150.00 + new 100.00 pending: 0.01 refused again", exceeds(stillOver), why(stillOver));
        const cancel150 = await outcome(() => R.sp.settlements.cancel(a150.v as string));
        check("(5) payer cancels the pending 150.00", cancel150.ok, why(cancel150));
        const freed = await outcome(() => rec(g1.S, g1.payee, 15000, "d3"));
        check("(5) CANCELED does not count: a new 150.00 is accepted", freed.ok, why(freed));
        const cancelDisputed = await outcome(() => R.sp.settlements.cancel(a100.v as string));
        say(`INFO payer cancels a DISPUTED settlement -> ${cancelDisputed.ok ? "allowed" : desc(cancelDisputed.error)}`);
        const cancelSecond = await outcome(() => R.sp.settlements.cancel(afterDispute.v as string));
        const reuse = await outcome(() => rec(g1.S, g1.payee, 10000, "d4"));
        check("(5) cancel the second 100.00 then 100.00 is free again", cancelSecond.ok && reuse.ok, `cancel=${why(cancelSecond)} reuse=${why(reuse)}`);
        say(`INFO group1 final rows: ${(await rows(g1.S)).join(",")}`);
      } else say("INFO (5) skipped: earlier settlements missing");

      // (2) exact + confirmed to zero (group 2)
      const g2 = await makeGroup("g2");
      const exact = await outcome(() => rec(g2.S, g2.payee, 25000, "x1"));
      check("(2) exact 250.00 accepted", exact.ok, why(exact));
      if (exact.ok) {
        const conf = await outcome(() => R.so.settlements.list(g2.S).then(() => R.so.settlements.confirm(exact.v as string)));
        check("(2) payee confirms the exact settlement", conf.ok, why(conf));
        const net = await owes(g2.S, "sp");
        check("(2) debtor net is now 0", net === 0, String(net));
        const more = await outcome(() => rec(g2.S, g2.payee, 1, "x2"));
        check("(2) nothing owed any more: 0.01 refused 422 (PARTICIPANT_INELIGIBLE, not whitelisted so reason is generic)", !more.ok && more.error instanceof SocialError && more.error.code === "invalid", why(more));
      }

      // (3) concurrency + (6) idempotency (group 3)
      const g3 = await makeGroup("g3");
      const par = await Promise.all([outcome(() => rec(g3.S, g3.payee, 15000, "c1")), outcome(() => rec(g3.S, g3.payee, 15000, "c2"))]);
      check("(3) two parallel 150.00 (sum 300 > 250): exactly one accepted, one 422", par.filter((r) => r.ok).length === 1 && par.filter(exceeds).length === 1, par.map(why).join(" || "));
      check("(3) exactly one row recorded", (await rows(g3.S)).length === 1, (await rows(g3.S)).join(","));
      const g4 = await makeGroup("g4");
      const burst = await Promise.all([1, 2, 3, 4].map(() => rawPost(g4.S.id, rawBody(g4.payee, 10000))));
      check("(3) raw burst of four parallel 100.00 on 250.00: exactly two accepted, two 422", burst.filter((b) => b.status === 200).length === 2 && burst.filter((b) => b.status === 422 && b.detail0 === "SETTLEMENT_EXCEEDS_BALANCE").length === 2, burst.map((b) => b.status).join(","));
      check("(3) burst: two rows recorded", (await rows(g4.S)).length === 2, (await rows(g4.S)).join(","));

      const sid = crypto.randomUUID();
      const idem = key();
      const body = rawBody(g3.payee, 5000, sid);
      const before = (await rows(g3.S)).length;
      const first = await rawPost(g3.S.id, body, idem);
      const second = await rawPost(g3.S.id, body, idem);
      check("(6) replay (same key + body) returns the same record", first.status === 200 && second.status === 200 && first.data?.id === second.data?.id && first.data?.id === sid, `${first.status}/${second.status} ${first.data?.id}/${second.data?.id}`);
      const listed = (await R.sp.settlements.list(g3.S)).filter((x) => x.id === sid).length;
      check("(6) no second row created", listed === 1 && (await rows(g3.S)).length === before + 1, `rows with id=${listed}, total ${(await rows(g3.S)).length} (before ${before})`);
      const k2 = key();
      const refBody = rawBody(g3.payee, 99999);
      const f1 = await rawPost(g3.S.id, refBody, k2);
      const f2 = await rawPost(g3.S.id, refBody, k2);
      say(`INFO (6) refused request replayed with the same key -> ${f1.status}/${f2.status} ${f1.detail0}/${f2.detail0}`);
    } catch (error) {
      check("A: aborted", false, desc(error));
    }
  });

  it("B. Team archive / restore", { timeout: 1_200_000, skip: !part.includes("B") }, async () => {
    try {
      const so = await patiently(() => liveSession(accounts!.to));
      const sm = await patiently(() => liveSession(accounts!.tm));
      const sx = await patiently(() => liveSession(accounts!.tx));
      const owner = throttled(so.client);
      const member = throttled(sm.client);
      const outsider = throttled(sx.client);
      const A = createApiTeamRepositories(owner);
      const B = createApiTeamRepositories(member);
      const suffix = Date.now().toString(36).slice(-5);
      const team = await A.teams.create({ name: `P11 archive ${suffix}`, planningMode: "weekly" });
      const id = team.id;
      say(`INFO team=${id}`);
      const before = new Set((await B.teamInvitations.listMine()).map((e) => e.id));
      await A.teamInvitations.send(id, { emails: [accounts!.tm!.email], role: "member" });
      const offer = (await B.teamInvitations.listMine()).find((e) => !before.has(e.id));
      if (!offer) throw new Error("no invitation offer for the member");
      await B.teamInvitations.accept(offer.id);
      check("setup: member accepted the invitation", true);

      const step = async <T,>(name: string, run: () => Promise<T>): Promise<T> => { try { return await run(); } catch (e) { throw new Error(`${name}: ${desc(e)}`); } };
      const task = await step("task", () => A.teamTasks.create(id, { title: `P11 task ${suffix}` }));
      const goal = await step("goal", async () => (await raw(owner).request("post", "/api/v1/teams/{id}/goals", { path: { id }, header: { "Idempotency-Key": key() }, body: { id: crypto.randomUUID(), title: `P11 goal ${suffix}`, horizon: "SHORT_TERM", timezone: "UTC" } })).data);
      const monday = new Date();
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 1) % 7)); // Iran week starts on Saturday
      const day = (d: Date) => d.toISOString().slice(0, 10);
      const sunday = new Date(monday.getTime() + 7 * 86_400_000);
      const plan = await step("plan", async () => (await raw(owner).request("post", "/api/v1/teams/{id}/plans", { path: { id }, header: { "Idempotency-Key": key() }, body: { id: crypto.randomUUID(), kind: "WEEK", title: `P11 plan ${suffix}`, startDate: day(monday), endDate: day(sunday), timezone: "UTC" } })).data);
      const taskId = task.id as string;
      const goalId = goal.id as string;
      const planId = plan.id as string;
      check("setup: owner created a task, a goal and a plan", !!taskId && !!goalId && !!planId, `task=${taskId} goal=${goalId} plan=${planId}`);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const reads = async (label: string, who: Record<string, ApiClient>, expectStatus: number) => {
        for (const [name, client] of Object.entries(who)) {
          const has = (d: { items?: { id: string }[] }, x: string) => !!d?.items?.some((t) => t.id === x);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const paths: [string, string, (d: any) => boolean][] = [
            [`/api/v1/teams/${id}`, "team", (d) => d?.id === id],
            [`/api/v1/teams/${id}/tasks`, "tasks list", (d) => has(d, taskId)],
            [`/api/v1/teams/${id}/goals`, "goals list", (d) => has(d, goalId)],
            [`/api/v1/teams/${id}/plans`, "plans list", (d) => has(d, planId)],
            [`/api/v1/teams/${id}/tasks/${taskId}`, "task get", (d) => d?.id === taskId],
            [`/api/v1/teams/${id}/goals/${goalId}`, "goal get", (d) => d?.id === goalId],
            [`/api/v1/teams/${id}/plans/${planId}`, "plan get", (d) => d?.id === planId],
            [`/api/v1/teams/${id}/plans/${planId}/summary`, "plan summary", (d) => !!d],
          ];
          for (const [path, what, ok] of paths) {
            const r = await probe(client, "get", path);
            check(`${label}: ${name} GET ${what} -> ${expectStatus}`, r.status === expectStatus && (expectStatus !== 200 || ok(r.data)), `status=${r.status} code=${r.code}`);
          }
        }
      };
      const writeAttempts = async (label: string, who: Record<string, ApiClient>, expectOk: boolean) => {
        const out: string[] = [];
        for (const [name, client] of Object.entries(who)) {
          const r = await probe(client, "post", `/api/v1/teams/${id}/tasks`, { header: { "Idempotency-Key": key() }, body: { id: crypto.randomUUID(), title: `P11 write ${label} ${name}`, priority: "NONE" } });
          check(`${label}: ${name} create task ${expectOk ? "accepted" : "refused (read-only)"}`, expectOk ? r.status === 200 : [404, 409, 403].includes(r.status), `read-only refusal (actual product status recorded; 404 = Backend hides writes on an archived Team) status=${r.status} code=${r.code} details0=${r.detail0}`);
          out.push(`${name}=${r.status}/${r.code}/${r.detail0}`);
        }
        say(`INFO ${label} write statuses: ${out.join(" ")}`);
      };

      await reads("ACTIVE", { owner, member }, 200);
      await reads("ACTIVE", { outsider }, 404);

      await A.teamSettings.archive(id);
      const t = await probe(owner, "get", `/api/v1/teams/${id}`);
      check("archive: team reads ARCHIVED", t.data?.state === "ARCHIVED", `state=${t.data?.state}`);
      await reads("ARCHIVED", { owner, member }, 200);
      await reads("ARCHIVED", { outsider }, 404);
      await writeAttempts("ARCHIVED", { owner, member }, false);
      const adapterTasks = await B.teamTasks.list(id).then((x) => `ok ${Array.isArray(x) ? x.length : "?"}`, (e) => desc(e));
      say(`INFO ARCHIVED member adapter teamTasks.list -> ${adapterTasks}`);
      const adapterGoals = await B.teamGoals.list(id).then((x) => `ok ${Array.isArray(x) ? x.length : "?"}`, (e) => desc(e));
      say(`INFO ARCHIVED member adapter teamGoals.list -> ${adapterGoals}`);
      const access = await B.teams.access(id).then((x) => `${x.status}${x.status === "ok" ? ` lifecycle=${x.team.lifecycle}` : ""}`, (e) => desc(e));
      say(`INFO ARCHIVED member adapter teams.access -> ${access}`);

      await A.teams.restore(id);
      const t2 = await probe(owner, "get", `/api/v1/teams/${id}`);
      check("restore: team ACTIVE again", t2.data?.state === "ACTIVE", `state=${t2.data?.state}`);
      await reads("RESTORED", { owner, member }, 200);
      await reads("RESTORED", { outsider }, 404);
      await writeAttempts("RESTORED", { owner, member }, true);
      await A.teamSettings.archive(id).catch(() => undefined);
    } catch (error) {
      check("B: aborted", false, desc(error));
    }
  });

  it("report", () => {
    const text = `${log.join("\n")}\nFAILURES: ${failures.length}${failures.length ? `\n- ${failures.join("\n- ")}` : ""}\n`;
    if (process.env.P11_REPORT) writeFileSync(process.env.P11_REPORT, text);
    console.log(text);
  });
});
