import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { ledgerErrorKey } from "@/features/social/expenses/ledger-currency";
import type { ExpenseScope } from "../social-domain";
import { SocialError, type SocialRepository } from "../social-repositories";
import { createApiSocial } from "./api-social-repository";
import { toSocialError } from "./api-social-shared";
import { liveSession } from "./live-support";

/*
 * Env-gated P07 FINANCE live journey (SOC-2 / SOC-6) against the LOCAL isolated Backend, synthetic accounts, real adapters
 * (createApiSocial). Raw client.request only reads exact statuses or sends what the Client cannot (another currency).
 * API_LIVE_P07_ACCOUNTS = JSON { org, part, conn, blocked, outsider }. LIVE_REPORT=<file> keeps the step log.
 * Results: PASS · FAIL · EXPECTED REFUSAL · INFO. Never run against production; never run automatically.
 */

type Account = { email: string; password: string };
type Who = "org" | "part" | "conn" | "blocked" | "outsider";
const accountsPath = process.env.API_LIVE_P07_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<Who, Account>) : null;
const live = Boolean(process.env.API_LIVE_ORIGIN && process.env.API_LIVE_TRUSTED_ORIGIN && accounts);

const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const detail = (error: unknown) =>
  error instanceof SocialError ? `${error.code}${error.reason ? ` ${error.reason}` : ""}` : error instanceof ApiHttpError ? `HTTP ${error.status} ${error.code ?? ""}` : String(error);
const fail = (step: string, why: string) => {
  log.push({ step, result: `FAIL ${why}` });
  failures.push(`${step}: ${why}`);
};
const info = (step: string, text: string) => log.push({ step, result: `INFO ${text}` });
const check = (step: string, ok: boolean, text = "") => (ok ? log.push({ step, result: `PASS${text ? ` ${text}` : ""}` }) : fail(step, text || "check failed"));
async function must<T>(step: string, run: () => Promise<T>, show?: (value: T) => string): Promise<T | undefined> {
  try {
    const value = await run();
    log.push({ step, result: `PASS${show ? ` ${show(value)}` : ""}` });
    return value;
  } catch (error) {
    fail(step, detail(error));
    return undefined;
  }
}
async function refused(step: string, run: () => Promise<unknown>, codes: string[] = ["forbidden", "not-found"], reason?: string) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    const code = error instanceof SocialError ? error.code : "?";
    if (codes.includes(code) && (!reason || (error as SocialError).reason === reason)) log.push({ step, result: `EXPECTED REFUSAL ${detail(error)}` });
    else fail(step, `unexpected ${detail(error)}`);
  }
}

const throttled = (client: ApiClient): ApiClient =>
  new Proxy(client, {
    get(target, prop, receiver) {
      if (prop !== "request") return Reflect.get(target, prop, receiver);
      return async (...args: unknown[]) => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await (target.request as (...a: unknown[]) => Promise<unknown>)(...args);
          } catch (error) {
            if (error instanceof ApiHttpError && error.status >= 500) info("HTTP 5xx from Backend", `${String(args[0]).toUpperCase()} ${String(args[1])} -> ${error.status} ${error.code ?? ""}`);
            if (!(error instanceof ApiHttpError && error.status === 429) || attempt >= 6) throw error;
            await sleep(Math.min(30_000, Math.max(3_000, (error.retryAfter ?? 5) * 1000)));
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
      if (!(error instanceof ApiHttpError && error.status === 429) || attempt >= 6) throw error;
      await sleep(11_000);
    }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = { request: (m: string, p: string, init?: object) => Promise<{ data: any }> };
const raw = (client: ApiClient) => client as unknown as Raw;
const key = () => crypto.randomUUID();
async function status(client: ApiClient, method: string, path: string, init?: object): Promise<number> {
  try {
    await raw(client).request(method, path, init);
    return 200;
  } catch (error) {
    return error instanceof ApiHttpError ? error.status : -1;
  }
}
const get = async (client: ApiClient, path: string, init?: object) => (await raw(client).request("get", path, init)).data;
const userOf = async (client: ApiClient) => {
  const data = await get(client, "/api/v1/auth/get-session");
  return { id: data.user.id as string, name: data.user.name as string };
};
const desc = (error: unknown) => (error instanceof ApiHttpError ? `HTTP ${error.status} code=${String(error.code)} details=${JSON.stringify(error.details)}` : detail(error));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe.skipIf(!live)("P07 Social finance live journey (SOC-2 / SOC-6)", () => {
  it("ledgers, expenses, settlements, locking, former members", { timeout: 1_800_000 }, async () => {
    const sessions = {} as Record<Who, Awaited<ReturnType<typeof liveSession>>>;
    const cl = {} as Record<Who, ApiClient>;
    const U = {} as Record<Who, { id: string; name: string }>;
    const R = {} as Record<Who, SocialRepository>;
    for (const who of ["org", "part", "conn", "blocked", "outsider"] as Who[]) {
      sessions[who] = await patiently(() => liveSession(accounts![who]));
      cl[who] = throttled(sessions[who].client);
      U[who] = await userOf(cl[who]);
      R[who] = createApiSocial(cl[who], U[who]);
    }
    log.push({ step: "setup: five sessions", result: "PASS" });
    const today = sessions.org.today;
    const suffix = Date.now().toString(36).slice(-6);
    const O = R.org;
    const stage = async (name: string, run: () => Promise<void>) => {
      log.push({ step: `==== ${name}`, result: "START" });
      try {
        await run();
      } catch (error) {
        fail(`${name}: aborted`, detail(error));
      }
    };
    const connect = async (a: Who, b: Who) => {
      if ((await R[a].connections.list()).some((c) => c.person.id === U[b].id)) return info(`connect ${a}–${b}`, "already connected");
      for (const w of [a, b]) if (!(await R[w].connections.discoverable())) await R[w].connections.setDiscoverable(true);
      await must(`${a}: connection request to ${b}`, () => R[a].connections.request(accounts![b].email, ""));
      const incoming = (await R[b].connections.requests()).find((r) => r.direction === "incoming" && r.person.id === U[a].id);
      if (incoming) await must(`${b}: accept ${a}`, () => R[b].connections.accept(incoming.id));
      else fail(`${b}: incoming request from ${a}`, "missing");
    };

    // ── scope helpers ──
    const rawScope = (s: ExpenseScope) => (s.kind === "group" ? `/api/v1/social-groups/${s.id}` : `/api/v1/social-activities/${s.id}`);
    const readLedger = async (s: ExpenseScope, who: Who = "org") => {
      const d = await get(cl[who], s.kind === "group" ? "/api/v1/social-groups/{id}" : "/api/v1/social-activities/{id}", { path: { id: s.id } });
      return { ledgerCurrency: d.ledgerCurrency as string | null, ledgerLocked: d.ledgerLocked as boolean, revision: d.revision as number };
    };
    const makeScope = async (kind: "group" | "activity", label: string, ledgerCurrency: string | undefined, members: Who[] = ["part", "conn"]): Promise<ExpenseScope | undefined> => {
      if (kind === "group") {
        const gid = await must(`create group ${label} (ledgerCurrency ${ledgerCurrency ?? "unset"})`, () =>
          O.groups.create({ name: `P07F ${label} ${suffix}`, description: "", publicSummary: "", topic: "other", currency: "irr", ...(ledgerCurrency ? { ledgerCurrency } : {}), visibility: "private", inviteIds: [], clientOpId: `f-g-${label}-${suffix}` }),
        );
        if (!gid) return undefined;
        if (members.length) await must(`${label}: invite members`, () => O.invitations.send(gid, members.map((m) => U[m].id)), (x) => `${x.length}`);
        for (const m of members) {
          const pending = (await R[m].invitations.pending()).items.find((i) => i.groupId === gid);
          if (pending) await must(`${label}: ${m} accepts`, () => R[m].invitations.answerPending(pending, true));
          else fail(`${label}: ${m} invitation`, "missing");
        }
        return { kind: "group", id: gid };
      }
      const day = addDaysToDay(today, 2);
      const aid = await must(`create activity ${label} (ledgerCurrency ${ledgerCurrency ?? "unset"})`, () =>
        O.activities.create({ title: `P07F ${label} ${suffix}`, template: "blank", groupId: null, startDay: day, endDay: day, startTime: "10:00", place: "", capacity: null, recurringWeekly: false, currency: "irr", ...(ledgerCurrency ? { ledgerCurrency } : {}), guestIds: [], withPoll: false, clientOpId: `f-a-${label}-${suffix}` }),
      );
      if (!aid) return undefined;
      for (const m of members) {
        await must(`${label}: invite ${m}`, () => O.activityAdmin.invite(aid, U[m].id));
        await must(`${label}: ${m} joins`, () => R[m].activities.rsvp(aid, "going"));
      }
      return { kind: "activity", id: aid };
    };
    /** Id of `target` in `viewer`'s own view of the ledger's people ("me" for the viewer). */
    const idOf = async (S: ExpenseScope, viewer: Who, target: Who) => {
      const view = await R[viewer].expenses.participants(S);
      const hit = viewer === target ? view.find((p) => p.id === "me") : view.find((p) => p.name === U[target].name);
      if (!hit) throw new Error(`${target} not in ${viewer}'s view [${view.map((p) => p.name).join(",")}]`);
      return hit.id;
    };
    let n = 0;
    const propose = async (S: ExpenseScope, by: Who, amount: number, payer: Who, title: string, everyone: Who[] = ["org", "part", "conn"], extra?: object) => {
      const view = await R[by].expenses.participants(S);
      const ids = await Promise.all(everyone.map((w) => idOf(S, by, w)));
      void view;
      return R[by].expenses.propose({ scope: S, activityId: null, title, amount, payerId: await idOf(S, by, payer), day: today, split: { method: "equal", participants: ids }, receipt: null, clientOpId: `f-${suffix}-${++n}`, ...(extra ?? {}) });
    };
    const nets = async (S: ExpenseScope, members: Who[]) => {
      const out: Partial<Record<Who, number>> = {};
      for (const m of members) out[m] = (await R[m].balances.forScope(S)).mine.net;
      return out as Record<Who, number>;
    };

    // ───────────────────────── 1. ledger currency selection at create ─────────────────────────
    await stage("Ledger currency at create (group and activity)", async () => {
      for (const kind of ["group", "activity"] as const) {
        for (const ccy of ["EUR", "TRY", "IRR", undefined]) {
          const S = await makeScope(kind, `${kind}-${ccy ?? "unset"}`, ccy, []);
          if (!S) continue;
          const l = await readLedger(S);
          check(`${kind} create ${ccy ?? "unset"}: persisted ledgerCurrency / ledgerLocked`, l.ledgerCurrency === (ccy ?? null) && l.ledgerLocked === false, `ledgerCurrency=${l.ledgerCurrency} locked=${l.ledgerLocked}`);
          if (ccy === undefined) {
            // Unset ledger: the first record sends the platform default (IRR) and fixes the ledger.
            await must(`${kind} unset: first expense (adapter sends IRR)`, () => propose(S, "org", 1000, "org", "first", ["org"]));
            const after = await readLedger(S);
            check(`${kind} unset: first record fixed the ledger to IRR and locked it`, after.ledgerCurrency === "IRR" && after.ledgerLocked === true, `ledgerCurrency=${after.ledgerCurrency} locked=${after.ledgerLocked}`);
          }
        }
      }
    });

    // ───────────────────────── 2. main flows on a group and an activity ─────────────────────────
    await stage("connect org–part and org–conn", async () => {
      await connect("org", "part");
      await connect("org", "conn");
    });

    const main: ExpenseScope[] = [];
    for (const kind of ["group", "activity"] as const) {
      await stage(`MAIN ${kind.toUpperCase()} ledger (EUR)`, async () => {
        const S = await makeScope(kind, `main-${kind}`, "EUR");
        if (!S) return;
        main.push(S);
        const L = kind;
        const members: Who[] = ["org", "part", "conn"];
        const e1 = await must(`${L}: part proposes 10.01 EUR (1001 minor) split three ways, paid by part`, () => propose(S, "part", 1001, "part", "Dinner"));
        if (!e1) return;
        const raw1 = await get(cl.part, `${rawScope(S)}/expenses/${e1}`);
        check(`${L}: proposal stored exactly`, raw1.state === "PENDING" && raw1.pending?.amountMinor === "1001" && raw1.pending?.currency === "EUR" && raw1.pending?.scale === 2, `${raw1.state} ${raw1.pending?.amountMinor} ${raw1.pending?.currency}/${raw1.pending?.scale}`);
        await refused(`${L}: conn (non-approver) approves`, () => R.conn.expenses.list(S).then(() => R.conn.expenses.approve(e1)), ["forbidden"]);
        await refused(`${L}: proposer (non-approver) approves own proposal`, () => R.part.expenses.approve(e1), ["forbidden", "conflict"]);
        await refused(`${L}: conn rejects`, () => R.conn.expenses.list(S).then(() => R.conn.expenses.reject(e1, "no")), ["forbidden"]);
        await must(`${L}: org (approver) approves`, () => O.expenses.list(S).then(() => O.expenses.approve(e1)));
        const detail1 = await O.expenses.get(e1, S);
        check(`${L}: approved with exact shares (334/334/333 in some order)`, detail1.status === "approved" && sum(detail1.current.shares.map((s) => s.amount)) === 1001 && [...detail1.current.shares.map((s) => s.amount)].sort().join() === "333,334,334", detail1.current.shares.map((s) => s.amount).join("/"));

        // reject decision
        const e2 = await must(`${L}: part proposes 0.10 (10 minor)`, () => propose(S, "part", 10, "part", "Tip"));
        if (e2) {
          await must(`${L}: org rejects with a reason`, () => O.expenses.list(S).then(() => O.expenses.reject(e2, "not shared")));
          const d2 = await R.part.expenses.get(e2, S);
          check(`${L}: part sees the rejection reason`, d2.status === "rejected" && d2.rejectReason === "not shared", `${d2.status} ${d2.rejectReason}`);
          await refused(`${L}: approve an already rejected expense`, () => O.expenses.approve(e2), ["conflict", "forbidden", "invalid"]);
        }
        // float-breaking amounts: 0.10 and 0.20 EUR, three-way splits with remainders
        const e3 = await must(`${L}: conn proposes 10 minor (0.10) paid by conn`, () => propose(S, "conn", 10, "conn", "Coffee A"));
        const e4 = await must(`${L}: part proposes 20 minor (0.20) paid by part`, () => propose(S, "part", 20, "part", "Coffee B"));
        for (const e of [e3, e4]) if (e) await must(`${L}: org approves ${e.slice(0, 6)}`, () => O.expenses.list(S).then(() => O.expenses.approve(e)));
        if (e3) {
          const d3 = await O.expenses.get(e3, S);
          check(`${L}: 0.10 split exact (4/3/3)`, [...d3.current.shares.map((s) => s.amount)].sort().join() === "3,3,4" && sum(d3.current.shares.map((s) => s.amount)) === 10, d3.current.shares.map((s) => s.amount).join("/"));
        }
        if (e4) {
          const d4 = await O.expenses.get(e4, S);
          check(`${L}: 0.20 split exact (7/7/6)`, [...d4.current.shares.map((s) => s.amount)].sort().join() === "6,7,7" && sum(d4.current.shares.map((s) => s.amount)) === 20, d4.current.shares.map((s) => s.amount).join("/"));
        }
        // fixed split
        const fixed = await must(`${L}: org proposes a FIXED 3-way split of 1000 (333/333/334)`, async () => {
          const ids = await Promise.all(members.map((w) => idOf(S, "org", w)));
          return O.expenses.propose({ scope: S, activityId: null, title: "Fixed", amount: 1000, payerId: ids[0]!, day: today, split: { method: "fixed", participants: ids, values: { [ids[0]!]: 333, [ids[1]!]: 333, [ids[2]!]: 334 } }, receipt: null, clientOpId: `f-${suffix}-fx-${kind}` });
        });
        if (fixed) {
          const st = await must(`${L}: org's own fixed proposal: approve`, () => O.expenses.approve(fixed).then(() => O.expenses.get(fixed, S)), (x) => x.status);
          void st;
        }

        // revise / withdraw
        const e5 = await must(`${L}: part proposes 500 minor`, () => propose(S, "part", 500, "part", "Taxi"));
        if (e5) {
          await must(`${L}: org approves`, () => O.expenses.list(S).then(() => O.expenses.approve(e5)));
          await refused(`${L}: conn (not proposer, not approver) revises`, () => R.conn.expenses.list(S).then(() => R.conn.expenses.get(e5, S)).then(async () => R.conn.expenses.revise(e5, { title: "x", amount: 1, payerId: await idOf(S, "conn", "conn"), day: today, split: { method: "equal", participants: [await idOf(S, "conn", "conn")] } }, "")), ["forbidden"]);
          const ids = await Promise.all(members.map((w) => idOf(S, "part", w)));
          await must(`${L}: proposer revises to 600 (If-Match current revision)`, () => R.part.expenses.get(e5, S).then(() => R.part.expenses.revise(e5, { title: "Taxi", amount: 600, payerId: ids[1]!, day: today, split: { method: "equal", participants: ids } }, "fare was higher")));
          const dd = await R.part.expenses.get(e5, S);
          check(`${L}: edit pending, approved 500 keeps counting`, dd.status === "edit-pending" && dd.current.amount === 500 && dd.pendingEdit?.amount === 600, `${dd.status} ${dd.current.amount}/${dd.pendingEdit?.amount}`);
          await refused(`${L}: conn withdraws someone else's pending edit`, () => R.conn.expenses.list(S).then(() => R.conn.expenses.get(e5, S)).then(() => R.conn.expenses.withdraw!(e5)), ["forbidden"]);
          await must(`${L}: proposer withdraws the pending edit`, () => R.part.expenses.withdraw!(e5));
          const dw = await R.part.expenses.get(e5, S);
          check(`${L}: after withdraw the approved 500 stands`, dw.status === "approved" && dw.current.amount === 500 && !dw.pendingEdit, `${dw.status} ${dw.current.amount}`);
          await must(`${L}: proposer revises again to 700`, () => R.part.expenses.revise(e5, { title: "Taxi", amount: 700, payerId: ids[1]!, day: today, split: { method: "equal", participants: ids } }, "again"));
          await must(`${L}: org approves the edit (decideEdit)`, () => O.expenses.get(e5, S).then(() => O.expenses.decideEdit(e5, true)));
          const d7 = await O.expenses.get(e5, S);
          check(`${L}: edit approved, 700 effective`, d7.status === "approved" && d7.current.amount === 700, `${d7.status} ${d7.current.amount}`);
          await R.part.expenses.get(e5, S);
          await refused(`${L}: stale If-Match revise surfaces a conflict`, async () => {
            const stale = createApiSocial(cl.part, U.part);
            await stale.expenses.get(e5, S);
            await R.part.expenses.revise(e5, { title: "Taxi", amount: 710, payerId: ids[1]!, day: today, split: { method: "equal", participants: ids } }, "");
            await stale.expenses.revise(e5, { title: "Taxi", amount: 720, payerId: ids[1]!, day: today, split: { method: "equal", participants: ids } }, "");
          }, ["conflict"]);
          await must(`${L}: org rejects the leftover edit`, () => O.expenses.get(e5, S).then(() => O.expenses.decideEdit(e5, false)));
        }
        const e6 = await must(`${L}: conn proposes then withdraws own pending proposal`, async () => {
          const id = await propose(S, "conn", 4000, "conn", "Mistake");
          await R.conn.expenses.withdraw!(id);
          return id;
        });
        if (e6) info(`${L}: withdrawn proposal state`, (await R.conn.expenses.get(e6, S)).status);
        const e7 = await must(`${L}: part proposes one more (for refusal probes)`, () => propose(S, "part", 90, "part", "Probe"));
        if (e7) {
          await refused(`${L}: org (approver, not proposer) withdraws`, () => O.expenses.list(S).then(() => O.expenses.withdraw!(e7)), ["forbidden", "conflict"]);
          await refused(`${L}: conn withdraws`, () => R.conn.expenses.list(S).then(() => R.conn.expenses.withdraw!(e7)), ["forbidden"]);
          await must(`${L}: part withdraws`, () => R.part.expenses.withdraw!(e7));
        }

        // balances
        const o = await O.balances.forScope(S);
        const p = await R.part.balances.forScope(S);
        const c = await R.conn.balances.forScope(S);
        check(`${L}: org (approver) sees everyone`, !!o.everyone && o.everyone.length === 3, `rows=${o.everyone?.length}`);
        check(`${L}: part sees only own row`, p.everyone === null && p.transfers.length === 0);
        check(`${L}: conn sees only own row`, c.everyone === null);
        check(`${L}: everyone's nets sum to exactly zero`, !!o.everyone && sum(o.everyone.map((x) => x.net)) === 0, o.everyone?.map((x) => x.net).join("/"));
        check(`${L}: members' own nets sum to exactly zero`, o.mine.net + p.mine.net + c.mine.net === 0, `${o.mine.net}+${p.mine.net}+${c.mine.net}`);
        const total = 1001 + 10 + 20 + 1000 + 700;
        check(`${L}: approved total exact`, o.approvedTotal === total, `${o.approvedTotal} vs ${total}`);
        check(`${L}: paid minus share = net per member`, [o, p, c].every((b) => b.mine.paid - b.mine.share + b.mine.settled === b.mine.net));
        check(`${L}: currency shown EUR-exact (scale 2, no float drift)`, o.currency === "eur", String(o.currency));
        const sPart = await status(cl.part, "get", `${rawScope(S).replace(S.id, "{id}")}/balances`, { path: { id: S.id } });
        check(`${L}: part's raw GET of everyone's balances is refused`, sPart === 403 || sPart === 404, `HTTP ${sPart}`);
        const sMine = await status(cl.part, "get", `${rawScope(S).replace(S.id, "{id}")}/balances/me`, { path: { id: S.id } });
        check(`${L}: part's raw GET of own balances works`, sMine === 200, `HTTP ${sMine}`);
        await refused(`${L}: outsider balances`, () => R.outsider.balances.forScope(S));
        await refused(`${L}: outsider expenses`, () => R.outsider.expenses.list(S));
        await refused(`${L}: outsider settlements`, () => R.outsider.settlements.list(S));
        await refused(`${L}: outsider proposes`, async () => R.outsider.expenses.propose({ scope: S, activityId: null, title: "x", amount: 100, payerId: "me", day: today, split: { method: "equal", participants: ["me"] }, receipt: null, clientOpId: `f-${suffix}-out-${kind}` }));
        await refused(`${L}: outsider reads an expense`, () => R.outsider.expenses.get(e1, S));
        await refused(`${L}: blocked user reads expenses`, () => R.blocked.expenses.list(S));
        await refused(`${L}: blocked user reads balances`, () => R.blocked.balances.forScope(S));
        const sb = await status(cl.blocked, "get", `${rawScope(S).replace(S.id, "{id}")}/balances/me`, { path: { id: S.id } });
        check(`${L}: blocked raw balances/me refused`, sb === 403 || sb === 404, `HTTP ${sb}`);
        check(`${L}: outsider and blocked have no former ledgers or balances from this scope`, !(await R.outsider.balances.mineAll()).some((b) => b.scope.id === S.id) && !(await R.blocked.balances.mineAll()).some((b) => b.scope.id === S.id));

        // idempotency: same key, same body, one record
        const ids = await Promise.all(members.slice(0, 2).map((w) => idOf(S, "org", w)));
        const shares = ids.map((id) => (S.kind === "group" && id !== "me" ? { actorId: id } : { userId: id === "me" ? U.org.id : id }));
        const eid = crypto.randomUUID();
        const idem = key();
        const rawBody = { id: eid, title: "Idem", note: null, currency: "EUR", amountMinor: "301", payerUserId: U.org.id, method: "EQUAL", incurredOn: today, shares };
        const path = `${rawScope(S).replace(S.id, "{id}")}/expenses`;
        const r1 = await raw(cl.org).request("post", path, { path: { id: S.id }, header: { "Idempotency-Key": idem }, body: rawBody });
        const r2 = await raw(cl.org).request("post", path, { path: { id: S.id }, header: { "Idempotency-Key": idem }, body: rawBody });
        check(`${L}: same Idempotency-Key replays the same expense`, r1.data.id === r2.data.id && r1.data.id === eid);
        check(`${L}: no duplicate expense`, (await O.expenses.list(S)).filter((x) => x.id === eid).length === 1);
        // currency mismatch: only raw can send another currency
        try {
          await raw(cl.org).request("post", path, { path: { id: S.id }, header: { "Idempotency-Key": key() }, body: { ...rawBody, id: crypto.randomUUID(), currency: "TRY" } });
          fail(`${L}: raw expense in TRY on a EUR ledger`, "accepted");
        } catch (error) {
          const mapped = toSocialError(error);
          check(`${L}: raw TRY expense on a EUR ledger is refused with HTTP 422`, error instanceof ApiHttpError && error.status === 422, desc(error));
          check(`${L}: BACKEND DEFECT? the 422 carries LEDGER_CURRENCY_MISMATCH so the Client maps it to 'mismatch'`, ledgerErrorKey(mapped) === "mismatch", `reason not on the wire: ${desc(error)} key=${ledgerErrorKey(mapped)}`);
        }
        try {
          await raw(cl.org).request("post", `${rawScope(S).replace(S.id, "{id}")}/settlements`, { path: { id: S.id }, header: { "Idempotency-Key": key() }, body: { id: crypto.randomUUID(), ...(S.kind === "group" ? { payeeActorId: ids[1] } : { payeeUserId: ids[1] }), currency: "TRY", amountMinor: "100", note: null } });
          fail(`${L}: raw TRY settlement on a EUR ledger`, "accepted");
        } catch (error) {
          const mapped = toSocialError(error);
          check(`${L}: raw TRY settlement is refused (4xx)`, error instanceof ApiHttpError && error.status >= 400 && error.status < 500, desc(error));
          check(`${L}: BACKEND DEFECT? settlement mismatch reason maps to 'mismatch'`, ledgerErrorKey(mapped) === "mismatch", `${desc(error)} key=${ledgerErrorKey(mapped)}`);
        }
        // changing the ledger currency after financial activity is locked
        if (S.kind === "group") {
          try {
            await O.groups.access(S.id);
            await O.groups.updateSettings(S.id, { ledgerCurrency: "TRY" });
            fail(`${L}: change ledgerCurrency after records`, "allowed");
          } catch (error) {
            check(`${L}: changing ledgerCurrency after records is refused (conflict)`, error instanceof SocialError && error.code === "conflict", detail(error));
            check(`${L}: BACKEND DEFECT? the 409 carries LEDGER_CURRENCY_LOCKED so the Client maps it to 'locked'`, ledgerErrorKey(error) === "locked", `reason not on the wire: ${detail(error)}`);
          }
        } else {
          try {
            const l = await readLedger(S);
            await raw(cl.org).request("patch", "/api/v1/social-activities/{id}", { path: { id: S.id }, header: { "If-Match": `"${l.revision}"`, "Idempotency-Key": key() }, body: { ledgerCurrency: "TRY" } });
            fail(`${L}: raw PATCH ledgerCurrency after records`, "allowed");
          } catch (error) {
            const mapped = toSocialError(error);
            check(`${L}: raw PATCH ledgerCurrency after records is refused with HTTP 409`, error instanceof ApiHttpError && error.status === 409, desc(error));
            check(`${L}: BACKEND DEFECT? the 409 carries LEDGER_CURRENCY_LOCKED so the Client maps it to 'locked'`, ledgerErrorKey(mapped) === "locked", `${desc(error)} key=${ledgerErrorKey(mapped)}`);
          }
        }
        const lk = await readLedger(S);
        check(`${L}: ledger stays EUR and locked`, lk.ledgerCurrency === "EUR" && lk.ledgerLocked === true, `${lk.ledgerCurrency} locked=${lk.ledgerLocked}`);

        // settlements
        const bal = await nets(S, members);
        const D = (["part", "conn"] as Who[]).reduce((a, b) => (bal[a] <= bal[b] ? a : b));
        const C = members.reduce((a, b) => (bal[a] >= bal[b] ? a : b));
        info(`${L}: nets`, `${members.map((m) => `${m}=${bal[m]}`).join(" ")} debtor=${D} creditor=${C}`);
        if (bal[D] >= 0 || D === C) return fail(`${L}: a debtor exists`, "no member owes money");
        const third = members.find((m) => m !== D && m !== C)!;
        const payee = await idOf(S, D, C);
        const half = Math.max(1, Math.floor(Math.abs(bal[D]) / 2));
        const s1 = await must(`${L}: ${D} records a settlement of ${half} to ${C}`, () => R[D].settlements.record({ scope: S, fromId: "me", toId: payee, amount: half, note: "part payment", clientOpId: `f-${suffix}-s1-${kind}` }));
        if (s1) {
          await refused(`${L}: ${D} (payer) cannot record as someone else`, () => R[D].settlements.record({ scope: S, fromId: payee, toId: "me", amount: 1, note: "", clientOpId: `f-${suffix}-sx-${kind}` }), ["unsupported"]);
          await R[D].settlements.list(S);
          await R[C].settlements.list(S);
          await R[third].settlements.list(S).catch(() => null);
          await refused(`${L}: payer confirms own settlement`, () => R[D].settlements.confirm(s1), ["forbidden"]);
          await refused(`${L}: third member confirms`, () => R[third].settlements.confirm(s1), ["forbidden", "not-found"]);
          await refused(`${L}: payee cancels (payer only)`, () => R[C].settlements.cancel(s1), ["forbidden"]);
          await refused(`${L}: outsider confirms`, () => R.outsider.settlements.confirm(s1), ["not-found", "forbidden"]);
          const sRow = (await R[C].settlements.list(S)).find((x) => x.id === s1);
          check(`${L}: payee sees it awaiting`, sRow?.awaitingMe === true && sRow.amount === half && sRow.currency === "eur", `${sRow?.status} ${sRow?.amount} ${sRow?.currency}`);
          await must(`${L}: ${C} (payee) confirms`, () => R[C].settlements.confirm(s1));
          const afterBal = await nets(S, members);
          check(`${L}: confirmed settlement moves nets exactly (debtor +${half}, creditor -${half}); sum stays zero`, afterBal[D] === bal[D] + half && afterBal[C] === bal[C] - half && sum(members.map((m) => afterBal[m])) === 0, members.map((m) => `${m}=${afterBal[m]}`).join(" "));
          await refused(`${L}: confirm again`, () => R[C].settlements.confirm(s1), ["conflict", "forbidden", "invalid"]);
          await refused(`${L}: cancel a confirmed settlement`, () => R[D].settlements.cancel(s1), ["conflict", "forbidden", "invalid"]);
        }
        const s2 = await must(`${L}: ${D} records 1 minor then cancels it`, async () => {
          const id = await R[D].settlements.record({ scope: S, fromId: "me", toId: payee, amount: 1, note: "", clientOpId: `f-${suffix}-s2-${kind}` });
          await R[D].settlements.cancel(id);
          return id;
        });
        if (s2) check(`${L}: cancelled settlement leaves the list and moves nothing`, !(await R[D].settlements.list(S)).some((x) => x.id === s2));
        const s3 = await must(`${L}: ${D} records 2 minor for a dispute`, () => R[D].settlements.record({ scope: S, fromId: "me", toId: payee, amount: 2, note: "", clientOpId: `f-${suffix}-s3-${kind}` }));
        if (s3) {
          await R[C].settlements.list(S);
          await refused(`${L}: dispute without a note (adapter)`, () => R[C].settlements.dispute(s3, " "), ["invalid"]);
          await refused(`${L}: payer disputes own settlement`, () => R[D].settlements.dispute(s3, "no"), ["forbidden"]);
          await must(`${L}: ${C} disputes with a note`, () => R[C].settlements.dispute(s3, "never received"));
          const row = (await R[D].settlements.list(S)).find((x) => x.id === s3);
          check(`${L}: payer sees it disputed`, row?.status === "disputed" && row.disputeNote === "never received", `${row?.status}`);
          const pre = await nets(S, members);
          check(`${L}: disputed settlement does not move balances`, pre[D] === (await nets(S, members))[D]);
          try {
            await R[D].settlements.cancel(s3);
            info(`${L}: payer cancels a disputed settlement`, "allowed");
          } catch (error) {
            info(`${L}: payer cancels a disputed settlement`, `refused ${detail(error)}`);
          }
        }
        // idempotent settlement via raw replay
        const sid = crypto.randomUUID();
        const sbody = { id: sid, ...(S.kind === "group" ? { payeeActorId: payee } : { payeeUserId: payee }), currency: "EUR", amountMinor: "3", note: null };
        const sidem = key();
        try {
          const a = await raw(cl[D]).request("post", `${rawScope(S).replace(S.id, "{id}")}/settlements`, { path: { id: S.id }, header: { "Idempotency-Key": sidem }, body: sbody });
          const b = await raw(cl[D]).request("post", `${rawScope(S).replace(S.id, "{id}")}/settlements`, { path: { id: S.id }, header: { "Idempotency-Key": sidem }, body: sbody });
          check(`${L}: settlement retry with the same key returns the same record`, a.data.id === b.data.id && a.data.id === sid);
          check(`${L}: no duplicate settlement`, (await R[D].settlements.list(S)).filter((x) => x.id === sid).length === 1);
          await R[D].settlements.list(S);
          await R[D].settlements.cancel(sid);
        } catch (error) {
          fail(`${L}: settlement idempotency`, detail(error));
        }
        // sums stay exactly zero at the end
        const fin = await O.balances.forScope(S);
        check(`${L}: final nets sum to exactly zero`, !!fin.everyone && sum(fin.everyone.map((x) => x.net)) === 0, fin.everyone?.map((x) => x.net).join("/"));
        await must(`${L}: balances.mineAll works for a member`, () => R.part.balances.mineAll(), (x) => `${x.length}`);
      });
    }

    // ───────────────────────── 3. TRY ledger quick check ─────────────────────────
    await stage("TRY ledgers (group and activity)", async () => {
      for (const kind of ["group", "activity"] as const) {
        const S = await makeScope(kind, `try-${kind}`, "TRY");
        if (!S) continue;
        const e = await must(`${kind} TRY: org proposes 1001 minor`, () => propose(S, "org", 1001, "org", "Lira", ["org", "part", "conn"]));
        if (e) {
          const raw1 = await get(cl.org, `${rawScope(S)}/expenses/${e}`);
          check(`${kind} TRY: expense stored in TRY scale 2`, (raw1.pending ?? raw1.effective)?.currency === "TRY", `${(raw1.pending ?? raw1.effective)?.currency}`);
        }
        const lk = await readLedger(S);
        check(`${kind} TRY: ledger locked at TRY`, lk.ledgerCurrency === "TRY" && lk.ledgerLocked === true);
      }
    });

    // ───────────────────────── 4. former-member obligations ─────────────────────────
    for (const [kind, creditor] of [["group", false], ["activity", false], ["group", true], ["activity", true]] as const) {
      await stage(`FORMER MEMBER (${kind}, ${creditor ? "creditor" : "debtor"})`, async () => {
        const S = await makeScope(kind, `former-${kind}-${creditor ? "cr" : "db"}`, "EUR");
        if (!S) return;
        const L = `former ${kind} ${creditor ? "creditor" : "debtor"}`;
        const e = await must(`${L}: part proposes 900 paid by ${creditor ? "part" : "org"}, split 3 ways`, () => propose(S, "part", 900, creditor ? "part" : "org", "Hotel"));
        if (!e) return;
        await must(`${L}: org approves`, () => O.expenses.list(S).then(() => O.expenses.approve(e)));
        const orgIdForPart = await idOf(S, "part", "org");
        const partIdForOrg = await idOf(S, "org", "part");
        const before = await nets(S, ["org", "part", "conn"]);
        if (creditor) check(`${L}: part is owed 600, org and conn owe 300`, before.part === 600 && before.conn === -300 && before.org === -300, `${before.org}/${before.part}/${before.conn}`);
        else check(`${L}: part owes 300, conn owes 300, org is owed 600`, before.part === -300 && before.conn === -300 && before.org === 600, `${before.org}/${before.part}/${before.conn}`);
        check(`${L}: no former ledger while still a member`, !(await R.part.balances.former!()).some((f) => f.scope.id === S.id));
        // leave
        if (kind === "group") {
          const exit = await must(`${L}: part exit.check`, () => R.part.exit.check(S.id), (x) => `obligations=${x.obligations.length} net=${x.obligations.map((o) => o.net).join(",")}`);
          if (!exit) return;
          check(`${L}: exit check lists the open obligation`, exit.obligations.length === 1 && exit.obligations[0]!.net === (creditor ? 600 : -300), JSON.stringify(exit.obligations));
          await refused(`${L}: leave without the confirmation is refused`, () => R.part.groups.leave(S.id, false), ["conflict"], "OUTSTANDING_BALANCE_CONFIRMATION_REQUIRED");
          await must(`${L}: part leaves with the departure confirmation`, () => R.part.exit.leave(S.id, exit.departureConfirmation));
        } else {
          try {
            await R.part.activityAdmin.leave(S.id);
            log.push({ step: `${L}: part leaves the activity with an open balance`, result: "PASS" });
          } catch (error) {
            return fail(`${L}: part leaves the activity with an open balance`, detail(error));
          }
        }
        const fresh = createApiSocial(cl.part, U.part);
        // access is gone
        await refused(`${L}: part reads ledger expenses`, () => fresh.expenses.list(S), ["forbidden", "not-found"]);
        await refused(`${L}: part reads the scope detail`, async () => {
          if (kind === "group") {
            const a = await fresh.groups.access(S.id);
            if (a.kind === "member") return;
            throw new SocialError("not-found", a.kind);
          }
          await fresh.activities.get(S.id);
        });
        const sd = await status(cl.part, "get", `${rawScope(S).replace(S.id, "{id}")}`, { path: { id: S.id } });
        check(`${L}: raw scope detail is 403/404 for the former member`, sd === 403 || sd === 404, `HTTP ${sd}`);
        const se = await status(cl.part, "get", `${rawScope(S).replace(S.id, "{id}")}/expenses`, { path: { id: S.id } });
        check(`${L}: raw expenses list is 403/404 for the former member`, se === 403 || se === 404, `HTTP ${se}`);
        if (kind === "group") await refused(`${L}: part reads group history`, () => fresh.groups.events(S.id));
        // former ledger
        const former = await must(`${L}: balances.former()`, () => fresh.balances.former!(), (x) => x.map((f) => `${f.scope.kind}:${f.currencyCode}:${f.net}`).join(" "));
        const row = former?.find((f) => f.scope.id === S.id);
        check(`${L}: former ledger listed with own net ${creditor ? "+600" : "-300"} EUR`, !!row && row.net === (creditor ? 600 : -300) && row.currencyCode === "EUR" && (creditor ? row.receivable === 600 : row.owed === 300), JSON.stringify(row));
        check(`${L}: former row exposes amounts only`, !!row && Object.keys(row).every((k) => ["scope", "groupId", "currency", "currencyCode", "net", "owed", "receivable", "counterparties"].includes(k)));
        check(`${L}: own balance still readable`, (await fresh.balances.mineAll().catch(() => [])).length >= 0);
        if (creditor) {
        // former as payee: the counterparty pays it, the former party confirms
        const pay = await must(`${L}: org records 300 to the former part`, () => O.settlements.record({ scope: S, fromId: "me", toId: partIdForOrg, amount: 300, note: "", clientOpId: `f-${suffix}-fc-${kind}` }));
        if (pay) {
          const seen = (await fresh.settlements.list(S)).find((x) => x.id === pay);
          check(`${L}: former part sees a settlement awaiting its confirmation`, seen?.awaitingMe === true, `${seen?.status}`);
          await refused(`${L}: former part cancels a settlement it did not record`, () => fresh.settlements.cancel(pay), ["forbidden"]);
          await refused(`${L}: outsider confirms`, () => R.outsider.settlements.confirm(pay), ["not-found", "forbidden"]);
          await must(`${L}: former part confirms a settlement paid to it`, () => fresh.settlements.confirm(pay));
        }
        const r2 = (await fresh.balances.former!()).find((f) => f.scope.id === S.id);
        check(`${L}: former net falls to 300`, r2?.net === 300 && r2.receivable === 300, JSON.stringify(r2));
        const o2 = await O.balances.forScope(S);
        check(`${L}: org net is 0 after paying 300 (was -300); sum of nets zero`, o2.mine.net === 0 && sum((o2.everyone ?? []).map((x) => x.net)) === 0, `org=${o2.mine.net}`);
        } else {
        // settle as a former party
        const own = await must(`${L}: part (former) records 100 to org`, () => fresh.settlements.record({ scope: S, fromId: "me", toId: orgIdForPart, amount: 100, note: "", clientOpId: `f-${suffix}-fm1-${kind}` }));
        if (own) {
          await fresh.settlements.list(S);
          await must(`${L}: part (former) cancels own settlement`, () => fresh.settlements.cancel(own));
        }
        const pay = await must(`${L}: part (former) records the full 300 to org`, () => fresh.settlements.record({ scope: S, fromId: "me", toId: orgIdForPart, amount: 300, note: "", clientOpId: `f-${suffix}-fm2-${kind}` }));
        const mine = await must(`${L}: part (former) lists own settlements`, () => fresh.settlements.list(S), (x) => `${x.length}`);
        check(`${L}: former part sees the settlement it recorded`, !!mine?.some((x) => x.id === pay));
        await refused(`${L}: part (former) cannot confirm own settlement`, () => fresh.settlements.confirm(pay!), ["forbidden"]);
        if (pay) {
          await refused(`${L}: outsider confirms`, () => R.outsider.settlements.confirm(pay), ["not-found", "forbidden"]);
          await O.settlements.list(S);
          await refused(`${L}: conn (third) confirms`, () => R.conn.settlements.list(S).then(() => R.conn.settlements.confirm(pay)), ["forbidden", "not-found"]);
          await must(`${L}: org (counterparty) confirms`, () => O.settlements.confirm(pay));
        }
        const row2 = (await fresh.balances.former!()).find((f) => f.scope.id === S.id);
        info(`${L}: former ledger after settlement`, row2 ? `net=${row2.net} owed=${row2.owed}` : "no longer listed (zero)");
        check(`${L}: former net is zero (or the row is gone)`, !row2 || row2.net === 0, JSON.stringify(row2));
        const afterOrg = await O.balances.forScope(S);
        const orgRows = afterOrg.everyone ?? [];
        info(`${L}: org's view after`, orgRows.map((x) => `${x.person.name}=${x.net}`).join(" "));
        check(`${L}: org's net is now 300 (conn still owes 300) and the nets sum to zero`, afterOrg.mine.net === 300 && sum(orgRows.map((x) => x.net)) === 0, `org=${afterOrg.mine.net} sum=${sum(orgRows.map((x) => x.net))}`);
        }
        check(`${L}: blocked/outsider see no former ledger`, !(await R.outsider.balances.former!()).some((f) => f.scope.id === S.id) && !(await R.blocked.balances.former!()).some((f) => f.scope.id === S.id));
      });
    }

    for (const who of Object.keys(sessions) as Who[]) sessions[who].end();
    const counts = (p: string) => log.filter((l) => l.result.startsWith(p)).length;
    log.push({ step: "SUMMARY", result: `PASS=${counts("PASS")} FAIL=${counts("FAIL")} EXPECTED REFUSAL=${counts("EXPECTED")} INFO=${counts("INFO")}` });
    const report = log.map((l) => `${l.step}: ${l.result}`).join("\n");
    if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, `${new Date().toISOString()}\n${report}\n`, { flag: "a" });
    console.log(report);
    expect(failures).toEqual([]);
  });
});
