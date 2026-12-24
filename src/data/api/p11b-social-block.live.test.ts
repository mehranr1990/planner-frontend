import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { describe, it, vi } from "vitest";
import { createApiClient, type ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { dayOfInstant } from "@/lib/dates/clock-time";
import { APP_TIME_ZONE, setPlannerTimeZone } from "@/lib/dates/zone";
import { settlementExceedsBalance } from "@/features/social/expenses/ledger-currency";
import type { ExpenseScope } from "../social-domain";
import { SocialError, type SocialRepository } from "../social-repositories";
import { createApiMessaging } from "./api-messaging-repository";
import { createApiSocial } from "./api-social-repository";

/*
 * Env-gated P11B live checks against the LOCAL isolated Backend (never production), real adapters + raw reads:
 *  A. Over-settlement (SETTLEMENT_EXCEEDS_BALANCE) on ACTIVITY / IRR group / IRR activity / group-linked activity ledgers.
 *  B. Member settlement discovery (`payees` on balances/me), privacy, former member, PARTICIPANT_INELIGIBLE.
 *  C. Direct-conversation block behaviour vs receipts, history reads, group conversations, polling.
 * API_LIVE_P11B_ACCOUNTS = JSON { o, p, q, r, a, b, c }; P11B_PART = A | B | C (comma list ok); P11B_REPORT=<file>.
 * Run one part at a time (sign-in is rate limited; this file retries 429 after Retry-After).
 */
type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P11B_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<string, Account>) : null;
const live = Boolean(process.env.API_LIVE_ORIGIN && process.env.API_LIVE_TRUSTED_ORIGIN && accounts);
const part = process.env.P11B_PART ?? "A";

const log: string[] = [];
const failures: string[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (line: string) => {
  log.push(line);
  if (process.env.P11B_REPORT) appendFileSync(`${process.env.P11B_REPORT}.progress`, `${new Date().toISOString().slice(11, 19)} ${line}
`);
};
const check = (step: string, ok: boolean, text = "") => {
  say(`${ok ? "PASS" : "FAIL"} ${step}${text ? ` | ${text}` : ""}`);
  if (!ok) failures.push(step);
};
const desc = (error: unknown) =>
  error instanceof ApiHttpError
    ? `HTTP ${error.status} code=${String(error.code)} details=${JSON.stringify(error.details)}`
    : error instanceof SocialError
      ? `SocialError ${error.code} reason=${error.reason}`
      : error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = { request: (m: string, p: string, init?: object) => Promise<{ data: any }> };
type Trace = { method: string; path: string; status: number; body: string };
type Sess = { client: ApiClient; trace: Trace[]; today: string; end: () => void };
const raw = (client: ApiClient) => client as unknown as Raw;
const key = () => crypto.randomUUID();
const OK_ISSUE = new Set([200, 201, 204]);
void OK_ISSUE;

/** A signed-in cookie-jar client that remembers every non-2xx response body (to inspect exact error bodies). */
async function open(account: Account): Promise<Sess> {
  const cookies = new Map<string, string>();
  const trace: Trace[] = [];
  const jarFetch: typeof fetch = async (input, init = {}) => {
    const headers: Record<string, string> = Object.fromEntries(new Headers(init.headers));
    headers.Origin = process.env.API_LIVE_TRUSTED_ORIGIN!;
    if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const response = await fetch(input, { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const index = pair!.indexOf("=");
      cookies.set(pair!.slice(0, index).trim(), pair!.slice(index + 1));
    }
    if (!response.ok) {
      const url = new URL(String(input instanceof Request ? input.url : input));
      trace.push({ method: String(init.method ?? "GET"), path: url.pathname, status: response.status, body: await response.clone().text() });
    }
    return response;
  };
  const client = createApiClient({ origin: process.env.API_LIVE_ORIGIN!, fetch: jarFetch });
  for (let attempt = 0; ; attempt++) {
    try {
      await client.request("post", "/api/v1/auth/sign-in/email", { body: { email: account.email, password: account.password } });
      break;
    } catch (error) {
      if (!(error instanceof ApiHttpError && (error.status === 429 || error.status === 503)) || attempt >= 10) throw error;
      await sleep(Math.min(65_000, Math.max(5_000, (error.retryAfter ?? 11) * 1000 + 1000)));
    }
  }
  setPlannerTimeZone((await client.request("get", "/api/v1/me/settings")).data.timezone);
  const throttled: ApiClient = new Proxy(client, {
    get(target, prop, receiver) {
      if (prop !== "request") return Reflect.get(target, prop, receiver);
      return async (...args: unknown[]) => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await (target.request as (...a: unknown[]) => Promise<unknown>)(...args);
          } catch (error) {
            // 429: wait Retry-After. 503: the shared scratch stack was saturated by parallel agents (DB pool 5); replay (same Idempotency-Key) after a pause.
            const retryable = error instanceof ApiHttpError && (error.status === 429 || error.status === 503);
            if (!retryable || attempt >= 10) throw error;
            await sleep(Math.min(65_000, Math.max(3_000, ((error as ApiHttpError).retryAfter ?? 5) * 1000 + 500)));
          }
        }
      };
    },
  });
  return { client: throttled, trace, today: dayOfInstant(new Date().toISOString()), end: () => setPlannerTimeZone(APP_TIME_ZONE) };
}

/** HTTP outcome of a raw call: status (200 for any 2xx), first detail code, data and the exact error body text. */
async function probe(s: Sess, method: string, path: string, init?: object) {
  const mark = s.trace.length;
  try {
    const r = await raw(s.client).request(method, path, init);
    return { status: 200, code: null as string | null, detail0: null as string | null, data: r.data, body: "" };
  } catch (error) {
    if (error instanceof ApiHttpError) {
      const entry = s.trace.slice(mark).filter((t) => t.status === error.status).pop();
      return { status: error.status, code: String(error.code), detail0: (error.details?.[0] as { code?: string } | undefined)?.code ?? null, data: null, body: entry?.body ?? "" };
    }
    return { status: -1, code: String(error), detail0: null, data: null, body: "" };
  }
}

const suffix = Date.now().toString(36).slice(-6);
let n = 0;

describe.skipIf(!live)("P11B social settlement + block live checks", () => {
  // ───────────────────────────────────────── A ─────────────────────────────────────────
  it("A. over-settlement remaining cases", { timeout: 2_400_000, skip: !part.includes("A") }, async () => {
    const sessions: Sess[] = [];
    try {
      const who = ["o", "p", "q"] as const;
      type W = (typeof who)[number];
      const S_ = {} as Record<W, Sess>;
      const U = {} as Record<W, { id: string; name: string }>;
      const R = {} as Record<W, SocialRepository>;
      for (const w of who) {
        S_[w] = await open(accounts![w]!);
        sessions.push(S_[w]);
        const se = (await raw(S_[w].client).request("get", "/api/v1/auth/get-session")).data;
        U[w] = { id: se.user.id, name: se.user.name };
        R[w] = createApiSocial(S_[w].client, U[w]);
      }
      const today = S_.o.today;
      const O = R.o;
      const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
      const idOf = async (S: ExpenseScope, viewer: W, target: W) => {
        const view = await R[viewer].expenses.participants(S);
        const hit = viewer === target ? view.find((p) => p.id === "me") : view.find((p) => p.name === U[target].name);
        if (!hit) throw new Error(`${target} not in ${viewer}'s view`);
        return hit.id;
      };
      const mkGroup = async (label: string, ccy: string) => {
        const gid = await O.groups.create({ name: `P11BA ${label} ${suffix}`, description: "", publicSummary: "", topic: "other", currency: "irr", ledgerCurrency: ccy, visibility: "private", inviteIds: [], clientOpId: `ba-g-${label}-${suffix}` });
        await O.invitations.send(gid, [U.p.id, U.q.id]);
        for (const m of ["p", "q"] as W[]) {
          const pending = (await R[m].invitations.pending()).items.find((i) => i.groupId === gid);
          if (!pending) throw new Error(`${m} invitation missing`);
          await R[m].invitations.answerPending(pending, true);
        }
        return gid;
      };
      const mkActivity = async (label: string, ccy: string | undefined, groupId: string | null) => {
        say(`INFO mkActivity ${label} groupId=${groupId}`);
        const aid = await O.activities.create({ title: `P11BA ${label} ${suffix}`, template: "blank", groupId, startDay: day, endDay: day, startTime: "10:00", place: "", capacity: null, recurringWeekly: false, currency: "irr", ...(ccy ? { ledgerCurrency: ccy } : {}), guestIds: [], withPoll: false, clientOpId: `ba-a-${label}-${suffix}` });
        for (const m of ["p", "q"] as W[]) {
          if (!groupId) await O.activityAdmin.invite(aid, U[m].id);
          else await R[m].activityAdmin.join(aid);
          try {
            await R[m].activities.rsvp(aid, "going");
          } catch (error) {
            throw new Error(`rsvp ${m} on ${label}: ${desc(error)}`);
          }
        }
        return aid;
      };
      type Fixture = { S: ExpenseScope; payee: string };
      const finish = async (S: ExpenseScope): Promise<Fixture> => {
        const ids = await Promise.all(who.map((w) => idOf(S, "o", w)));
        const e = await O.expenses.propose({ scope: S, activityId: null, title: "Villa", amount: 75000, payerId: ids[0]!, day: today, split: { method: "equal", participants: ids }, receipt: null, clientOpId: `ba-${suffix}-${++n}` });
        await O.expenses.list(S);
        await O.expenses.approve(e);
        return { S, payee: await idOf(S, "p", "o") };
      };
      type Kind = { label: string; ccy: string; make: () => Promise<Fixture> };
      let linkedGroup: string | null = null;
      const kinds: Kind[] = [
        { label: "ACTIVITY-EUR", ccy: "EUR", make: async () => finish({ kind: "activity", id: await mkActivity("act-eur", "EUR", null) }) },
        { label: "GROUP-IRR", ccy: "IRR", make: async () => finish({ kind: "group", id: await mkGroup("grp-irr", "IRR") }) },
        { label: "ACTIVITY-IRR", ccy: "IRR", make: async () => finish({ kind: "activity", id: await mkActivity("act-irr", "IRR", null) }) },
        {
          label: "LINKED-ACTIVITY(group EUR)",
          ccy: "EUR",
          make: async () => {
            linkedGroup ??= await mkGroup("linked-parent", "EUR");
            return finish({ kind: "activity", id: await mkActivity("linked", undefined, linkedGroup) });
          },
        },
      ];
      const SETT = (S: ExpenseScope) => (S.kind === "group" ? "/api/v1/social-groups/{id}/settlements" : "/api/v1/social-activities/{id}/settlements");
      const BAL = (S: ExpenseScope) => (S.kind === "group" ? "/api/v1/social-groups/{id}/balances/me" : "/api/v1/social-activities/{id}/balances/me");
      const outcome = async (run: () => Promise<unknown>) => {
        try {
          return { ok: true as const, v: await run() };
        } catch (error) {
          return { ok: false as const, error };
        }
      };
      const exceeds = (r: { ok: boolean; error?: unknown }) => !r.ok && settlementExceedsBalance(r.error);
      const why = (r: { ok: boolean; v?: unknown; error?: unknown }) => (r.ok ? `accepted ${String(r.v)}` : desc(r.error));

      for (const K of kinds) {
        const L = K.label;
        try {
          const f1 = await K.make();
          const S = f1.S;
          const ledger = (await raw(S_.o.client).request("get", S.kind === "group" ? "/api/v1/social-groups/{id}" : "/api/v1/social-activities/{id}", { path: { id: S.id } })).data;
          say(`INFO ${L}: scope=${S.kind}:${S.id} ledgerCurrency=${ledger.ledgerCurrency} ledgerLocked=${ledger.ledgerLocked}${ledger.groupId ? ` groupId=${ledger.groupId}` : ""}`);
          check(`${L}: ledger currency is ${K.ccy}`, ledger.ledgerCurrency === K.ccy, String(ledger.ledgerCurrency));
          const rows = async (X: ExpenseScope) => (await R.p.settlements.list(X)).map((x) => `${x.status}:${x.amount}`).sort();
          const owes = async (X: ExpenseScope) => (await R.p.balances.forScope(X)).mine.net;
          check(`${L}: setup debtor p owes exactly 25000 minor`, (await owes(S)) === -25000, String(await owes(S)));
          const refCache = new Map<string, object>();
          const payeeRef = async (X: ExpenseScope) => {
            const cached = refCache.get(X.id);
            if (cached) return cached;
            const mine = (await raw(S_.p.client).request("get", BAL(X), { path: { id: X.id } })).data;
            const hit = (mine.payees as { payeeActorId: string | null; payeeUserId: string | null; displayName: string | null; amountMinor: string }[]).find((x) => x.displayName === U.o.name);
            if (!hit) throw new Error(`no payee o in ${JSON.stringify(mine.payees)}`);
            const ref = X.kind === "group" ? { payeeActorId: hit.payeeActorId! } : { payeeUserId: hit.payeeUserId! };
            refCache.set(X.id, ref);
            return ref;
          };
          await payeeRef(S);
          const rawPost = async (X: ExpenseScope, amount: number, o: { id?: string; idem?: string } = {}) =>
            probe(S_.p, "post", SETT(X), { path: { id: X.id }, header: { "Idempotency-Key": o.idem ?? key() }, body: { id: o.id ?? crypto.randomUUID(), ...(await payeeRef(X)), currency: K.ccy, amountMinor: String(amount), note: null } });
          const rec = (X: ExpenseScope, payee: string, amount: number, tag: string) => R.p.settlements.record({ scope: X, fromId: "me", toId: payee, amount, note: "", clientOpId: `ba-${suffix}-${tag}-${++n}` });

          // 1. single over-request
          const over = await rawPost(S, 25001);
          check(`${L} (1) raw 25001 on 25000 -> 422 SETTLEMENT_EXCEEDS_BALANCE`, over.status === 422 && over.detail0 === "SETTLEMENT_EXCEEDS_BALANCE", `status=${over.status} detail0=${over.detail0}`);
          const ad = await outcome(() => rec(S, f1.payee, 25001, "over"));
          check(`${L} (1) adapter refuses with SETTLEMENT_EXCEEDS_BALANCE`, exceeds(ad), why(ad));
          check(`${L} (1) nothing recorded, balance unchanged`, (await rows(S)).length === 0 && (await owes(S)) === -25000);
          // partial + pending counted
          const p100 = await outcome(() => rec(S, f1.payee, 10000, "p1"));
          check(`${L} (2) partial 10000 accepted`, p100.ok, why(p100));
          const r151 = await rawPost(S, 15001);
          check(`${L} (4) pending counted: 15001 after 10000 pending -> 422`, r151.status === 422 && r151.detail0 === "SETTLEMENT_EXCEEDS_BALANCE", `status=${r151.status}`);
          const p150 = await outcome(() => rec(S, f1.payee, 15000, "p2"));
          check(`${L} (4) exact remainder 15000 accepted`, p150.ok, why(p150));
          const r1 = await rawPost(S, 1);
          check(`${L} (4) with all pending, even 1 minor refused`, r1.status === 422 && r1.detail0 === "SETTLEMENT_EXCEEDS_BALANCE", `status=${r1.status}`);
          // dispute / cancel frees
          if (p100.ok && p150.ok) {
            await R.o.settlements.list(S);
            const d = await outcome(() => R.o.settlements.dispute(p100.v as string, "not received"));
            check(`${L} (5) payee disputes 10000`, d.ok, why(d));
            const again = await rawPost(S, 10000);
            check(`${L} (5) DISPUTED frees: new 10000 accepted`, again.status === 200, `status=${again.status}`);
            const stillOver = await rawPost(S, 1);
            check(`${L} (5) then 1 minor refused again`, stillOver.status === 422, `status=${stillOver.status}`);
            const c = await outcome(() => R.p.settlements.cancel(p150.v as string));
            check(`${L} (5) payer cancels pending 15000`, c.ok, why(c));
            const freed = await rawPost(S, 15000);
            check(`${L} (5) CANCELED frees: new 15000 accepted`, freed.status === 200, `status=${freed.status}`);
          }
          // exact (fresh scope)
          const f2 = await K.make();
          const ex = await probe(S_.p, "post", SETT(f2.S), { path: { id: f2.S.id }, header: { "Idempotency-Key": key() }, body: { id: crypto.randomUUID(), ...(await (async () => {
            const mine = (await raw(S_.p.client).request("get", BAL(f2.S), { path: { id: f2.S.id } })).data;
            const hit = mine.payees.find((x: { displayName: string }) => x.displayName === U.o.name);
            return f2.S.kind === "group" ? { payeeActorId: hit.payeeActorId } : { payeeUserId: hit.payeeUserId };
          })()), currency: K.ccy, amountMinor: "25000", note: null } });
          check(`${L} (1) exact 25000 accepted`, ex.status === 200 && ex.data?.currency === K.ccy && ex.data?.amountMinor === "25000", `status=${ex.status} currency=${ex.data?.currency} amountMinor=${ex.data?.amountMinor}`);
          // concurrency 2 (adapter) and 4 (raw)
          const f3 = await K.make();
          await payeeRef(f3.S);
          const par = await Promise.all([outcome(() => rec(f3.S, f3.payee, 15000, "c1")), outcome(() => rec(f3.S, f3.payee, 15000, "c2"))]);
          check(`${L} (3) TRUE concurrency x2 (15000+15000 > 25000): exactly 1 accepted, 1 SETTLEMENT_EXCEEDS_BALANCE`, par.filter((r) => r.ok).length === 1 && par.filter(exceeds).length === 1, par.map(why).join(" || "));
          const refRows = (await R.p.settlements.list(f3.S)).length;
          check(`${L} (3) x2: exactly one row`, refRows === 1, String(refRows));
          const f4 = await K.make();
          const ref4 = await (async () => {
            const mine = (await raw(S_.p.client).request("get", BAL(f4.S), { path: { id: f4.S.id } })).data;
            const hit = mine.payees.find((x: { displayName: string }) => x.displayName === U.o.name);
            return f4.S.kind === "group" ? { payeeActorId: hit.payeeActorId } : { payeeUserId: hit.payeeUserId };
          })();
          const burst = await Promise.all([1, 2, 3, 4].map(() => probe(S_.p, "post", SETT(f4.S), { path: { id: f4.S.id }, header: { "Idempotency-Key": key() }, body: { id: crypto.randomUUID(), ...ref4, currency: K.ccy, amountMinor: "10000", note: null } })));
          check(`${L} (3) TRUE concurrency x4 of 10000 on 25000: exactly 2 accepted, 2 422`, burst.filter((b) => b.status === 200).length === 2 && burst.filter((b) => b.status === 422 && b.detail0 === "SETTLEMENT_EXCEEDS_BALANCE").length === 2, burst.map((b) => b.status).join(","));
          check(`${L} (3) x4: two rows`, (await R.p.settlements.list(f4.S)).length === 2);
          // idempotent replay (on f3, 10000 left)
          const sid = crypto.randomUUID();
          const idem = key();
          const body = { id: sid, ...(await payeeRef(f3.S)), currency: K.ccy, amountMinor: "5000", note: null };
          const first = await probe(S_.p, "post", SETT(f3.S), { path: { id: f3.S.id }, header: { "Idempotency-Key": idem }, body });
          const second = await probe(S_.p, "post", SETT(f3.S), { path: { id: f3.S.id }, header: { "Idempotency-Key": idem }, body });
          check(`${L} (6) idempotent replay returns the same record, no second row`, first.status === 200 && second.status === 200 && first.data?.id === sid && second.data?.id === sid && (await R.p.settlements.list(f3.S)).filter((x) => x.id === sid).length === 1, `${first.status}/${second.status}`);
        } catch (error) {
          check(`${L}: aborted`, false, desc(error));
        }
      }
    } catch (error) {
      check("A: aborted", false, desc(error));
    } finally {
      say(`INFO 503/429 responses seen by this part: ${sessions.reduce((t, x) => t + x.trace.filter((e) => e.status === 503).length, 0)} x 503, ${sessions.reduce((t, x) => t + x.trace.filter((e) => e.status === 429).length, 0)} x 429 (503 = shared-stack DB pool saturation, retried with the same Idempotency-Key)`);
      for (const s of sessions) s.end();
    }
  });

  // ───────────────────────────────────────── B ─────────────────────────────────────────
  it("B. member settlement discovery", { timeout: 2_400_000, skip: !part.includes("B") }, async () => {
    const sessions: Sess[] = [];
    try {
      const who = ["o", "p", "q", "a", "r"] as const; // a = D (debtor-only member, never a payee), r = outsider
      type W = (typeof who)[number];
      const S_ = {} as Record<W, Sess>;
      const U = {} as Record<W, { id: string; name: string }>;
      const R = {} as Record<W, SocialRepository>;
      for (const w of who) {
        S_[w] = await open(accounts![w]!);
        sessions.push(S_[w]);
        const se = (await raw(S_[w].client).request("get", "/api/v1/auth/get-session")).data;
        U[w] = { id: se.user.id, name: se.user.name };
        R[w] = createApiSocial(S_[w].client, U[w]);
      }
      const O = R.o;
      const today = S_.o.today;
      const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
      const members = ["p", "q", "a"] as const;
      const idOf = async (S: ExpenseScope, viewer: W, target: W) => {
        const view = await R[viewer].expenses.participants(S);
        const hit = viewer === target ? view.find((p) => p.id === "me") : view.find((p) => p.name === U[target].name);
        if (!hit) throw new Error(`${target} not in ${viewer}'s view`);
        return hit.id;
      };
      const mk = async (kind: "group" | "activity"): Promise<ExpenseScope> => {
        if (kind === "group") {
          const gid = await O.groups.create({ name: `P11BB grp ${suffix}`, description: "", publicSummary: "", topic: "other", currency: "irr", ledgerCurrency: "EUR", visibility: "private", inviteIds: [], clientOpId: `bb-g-${suffix}` });
          await O.invitations.send(gid, members.map((m) => U[m].id));
          for (const m of members) {
            const pending = (await R[m].invitations.pending()).items.find((i) => i.groupId === gid);
            if (!pending) throw new Error(`${m} invitation missing`);
            await R[m].invitations.answerPending(pending, true);
          }
          return { kind: "group", id: gid };
        }
        const aid = await O.activities.create({ title: `P11BB act ${suffix}`, template: "blank", groupId: null, startDay: day, endDay: day, startTime: "10:00", place: "", capacity: null, recurringWeekly: false, currency: "irr", ledgerCurrency: "EUR", guestIds: [], withPoll: false, clientOpId: `bb-a-${suffix}` });
        for (const m of members) {
          await O.activityAdmin.invite(aid, U[m].id);
          await R[m].activities.rsvp(aid, "going");
        }
        return { kind: "activity", id: aid };
      };

      for (const kind of ["group", "activity"] as const) {
        const L = kind.toUpperCase();
        try {
          const S = await mk(kind);
          const BALME = kind === "group" ? "/api/v1/social-groups/{id}/balances/me" : "/api/v1/social-activities/{id}/balances/me";
          const BALALL = kind === "group" ? "/api/v1/social-groups/{id}/balances" : "/api/v1/social-activities/{id}/balances";
          const SETT = kind === "group" ? "/api/v1/social-groups/{id}/settlements" : "/api/v1/social-activities/{id}/settlements";
          const pathId = { path: { id: S.id } };
          // E1: o pays 100000 split 4 ways (p,q,a owe 25000 to o). E2: q pays 60000 split among o,p,q (20000 each).
          const all4 = await Promise.all((["o", "p", "q", "a"] as W[]).map((w) => idOf(S, "o", w)));
          const e1 = await O.expenses.propose({ scope: S, activityId: null, title: "E1", amount: 100000, payerId: all4[0]!, day: today, split: { method: "equal", participants: all4 }, receipt: null, clientOpId: `bb-${suffix}-${++n}` });
          const e2 = await O.expenses.propose({ scope: S, activityId: null, title: "E2", amount: 60000, payerId: all4[2]!, day: today, split: { method: "equal", participants: all4.slice(0, 3) }, receipt: null, clientOpId: `bb-${suffix}-${++n}` });
          await O.expenses.list(S);
          await O.expenses.approve(e1);
          await O.expenses.approve(e2);
          const nets = { o: (await R.o.balances.forScope(S)).mine.net, p: (await R.p.balances.forScope(S)).mine.net, q: (await R.q.balances.forScope(S)).mine.net, a: (await R.a.balances.forScope(S)).mine.net };
          check(`${L} setup nets o=+55000 p=-45000 q=+15000 a=-25000`, nets.o === 55000 && nets.p === -45000 && nets.q === 15000 && nets.a === -25000, JSON.stringify(nets));
          const payeesOf = async (w: W) => {
            const r = await probe(S_[w], "get", BALME, pathId);
            return { r, payees: (r.data?.payees ?? null) as { payeeActorId: string | null; payeeUserId: string | null; displayName: string | null; currency: string; amountMinor: string }[] | null };
          };
          const idKey = kind === "group" ? "payeeActorId" : "payeeUserId";
          const summary = (ps: { displayName: string | null; amountMinor: string }[] | null) => (ps ? ps.map((x) => `${x.displayName}:${x.amountMinor}`).sort().join(",") : "null");
          const target = (ps: NonNullable<Awaited<ReturnType<typeof payeesOf>>["payees"]>, name: string) => ps.find((x) => x.displayName === name);

          // B1: plain-member debtor
          const p0 = await payeesOf("p");
          check(`${L} B plain-member debtor p: GET balances/me 200 with payees o:45000 and q:15000 only`, p0.r.status === 200 && !!p0.payees && summary(p0.payees) === [`${U.o.name}:45000`, `${U.q.name}:15000`].sort().join(","), `status=${p0.r.status} payees=${summary(p0.payees)}`);
          check(`${L} B payees carry exactly one id per payee (${idKey}) and currency EUR`, !!p0.payees && p0.payees.every((x) => typeof x[idKey] === "string" && x[idKey === "payeeActorId" ? "payeeUserId" : "payeeActorId"] === null && x.currency === "EUR"), JSON.stringify(p0.payees?.map((x) => Object.keys(x))));
          // leak check on p's own balances/me body
          const pBody = JSON.stringify(p0.r.data);
          check(`${L} B no third-party leakage in p's body: no id/name of the debtor-only member a, items only p's own row`, !pBody.includes(U.a.id) && !pBody.includes(U.a.name) && Array.isArray(p0.r.data?.items) && p0.r.data.items.every((it: { userId: string }) => it.userId === U.p.id) && p0.r.data.items.every((it: { displayName: string | null }) => it.displayName === null), `items=${p0.r.data?.items?.length}`);
          check(`${L} B payee entries expose no net/paid/owed fields`, !!p0.payees && !/netMinor|owedMinor|paidMinor|shareMinor|receivableMinor/.test(JSON.stringify(p0.payees)));
          // B2: creditor / non-debtor
          const o0 = await payeesOf("o");
          const q0 = await payeesOf("q");
          check(`${L} B creditor o: payees []`, o0.r.status === 200 && Array.isArray(o0.payees) && o0.payees.length === 0, `status=${o0.r.status} payees=${summary(o0.payees)}`);
          check(`${L} B creditor q: payees []`, q0.r.status === 200 && Array.isArray(q0.payees) && q0.payees.length === 0, `status=${q0.r.status} payees=${summary(q0.payees)}`);
          // B3: outsider
          const out = await probe(S_.r, "get", BALME, pathId);
          check(`${L} B outsider r: balances/me 404`, out.status === 404, `status=${out.status} code=${out.code}`);
          // B4: aggregate
          const aggP = await probe(S_.p, "get", BALALL, pathId);
          check(`${L} B plain member aggregate GET balances: 403, no payees/other balances in body`, aggP.status === 403 && !/payees|netMinor/.test(aggP.body) && !aggP.body.includes(U.a.id), `status=${aggP.status} code=${aggP.code} body=${aggP.body.slice(0, 200)}`);
          const aggO = await probe(S_.o, "get", BALALL, pathId);
          check(`${L} B approver aggregate GET balances: 200 and carries NO payees data`, aggO.status === 200 && !("payees" in (aggO.data ?? {})), `status=${aggO.status} keys=${Object.keys(aggO.data ?? {})}`);
          // B5: pending settlement reduces what is listed
          const refTo = (ps: NonNullable<typeof p0.payees>, name: string) => {
            const t = target(ps, name)!;
            return kind === "group" ? { payeeActorId: t.payeeActorId! } : { payeeUserId: t.payeeUserId! };
          };
          const post = (w: W, ref: object, amount: number | string) => probe(S_[w], "post", SETT, { ...pathId, header: { "Idempotency-Key": key() }, body: { id: crypto.randomUUID(), ...ref, currency: "EUR", amountMinor: String(amount), note: null } });
          const toQ = await post("p", refTo(p0.payees!, U.q.name), 10000);
          check(`${L} B p records pending 10000 to q`, toQ.status === 200, `status=${toQ.status} ${toQ.body.slice(0, 150)}`);
          const p1 = await payeesOf("p");
          check(`${L} B after pending: payees reflect it (o:35000, q:5000)`, !!p1.payees && summary(p1.payees) === [`${U.o.name}:35000`, `${U.q.name}:5000`].sort().join(","), summary(p1.payees));
          // B6: exact listed amount success, +1 refused 422
          const oRef = refTo(p1.payees!, U.o.name);
          const plus1 = await post("p", oRef, 35001);
          check(`${L} B listed amount +1 minor refused 422 SETTLEMENT_EXCEEDS_BALANCE`, plus1.status === 422 && plus1.detail0 === "SETTLEMENT_EXCEEDS_BALANCE", `status=${plus1.status} details0=${plus1.detail0} body=${plus1.body.slice(0, 200)}`);
          const exact = await post("p", oRef, 35000);
          check(`${L} B exactly the listed amount (35000) accepted`, exact.status === 200 && exact.data?.amountMinor === "35000", `status=${exact.status}`);
          const p2 = await payeesOf("p");
          check(`${L} B p fully pending: payees []`, !!p2.payees && p2.payees.length === 0, summary(p2.payees));
          // B7: PARTICIPANT_INELIGIBLE
          const pRefInA = kind === "group" ? { payeeActorId: await idOf(S, "a", "p") } : { payeeUserId: U.p.id };
          const bad1 = await post("a", pRefInA, 100);
          const privateIds = [U.o.id, U.p.id, U.q.id, U.a.id, U.r.id];
          const names = [U.o.name, U.p.name, U.q.name, U.a.name];
          const leaks = (body: string, own: string[]) => [...privateIds, ...names].filter((v) => !own.includes(v) && body.includes(v));
          check(`${L} B debtor a pays p (not a creditor): 422 details[0].code PARTICIPANT_INELIGIBLE`, bad1.status === 422 && bad1.detail0 === "PARTICIPANT_INELIGIBLE", `status=${bad1.status} body=${bad1.body.slice(0, 300)}`);
          check(`${L} B ineligible 422 body has no other private detail (no member id/name, no amounts)`, leaks(bad1.body, []).length === 0 && !/netMinor|owed|balance/i.test(bad1.body.replace(/PARTICIPANT_INELIGIBLE/g, "")), `leaks=${leaks(bad1.body, []).length} body=${bad1.body.slice(0, 300)}`);
          const oRefInO = kind === "group" ? { payeeActorId: await idOf(S, "o", "q") } : { payeeUserId: U.q.id };
          const bad2 = await post("o", oRefInO, 100);
          check(`${L} B creditor o owes nothing and settles to q: 422 PARTICIPANT_INELIGIBLE`, bad2.status === 422 && bad2.detail0 === "PARTICIPANT_INELIGIBLE", `status=${bad2.status} body=${bad2.body.slice(0, 300)}`);
          check(`${L} B (owes-nothing) body has no private detail`, leaks(bad2.body, []).length === 0, bad2.body.slice(0, 300));
          // 409 path: approve an expense with a participant that left (PARTICIPANT_INELIGIBLE at 409 stays private)
          say(`INFO ${L} B 409 PARTICIPANT_INELIGIBLE path: reachable only via expense approve with an ineligible participant (expenses.service.ts:938) or settlement confirm by a non-party (:1353); NOT exercised live (needs a participant to become ineligible between propose and approve)`);

          // B8: former member with an open balance (a leaves; owes o 25000 and q min(25000,15000)=15000)
          const a0 = await payeesOf("a");
          check(`${L} B (before leaving) debtor a sees o:20000 and q:5000 (room = min(own debt 25000, payee credit minus ALL pending inbound to that payee: o 55000-35000, q 15000-10000); expenses.service.ts:1141-1150)`, !!a0.payees && summary(a0.payees) === [`${U.o.name}:20000`, `${U.q.name}:5000`].sort().join(","), summary(a0.payees));
          if (kind === "group") {
            const exit = await R.a.exit.check(S.id);
            await R.a.exit.leave(S.id, exit.departureConfirmation);
          } else await R.a.activityAdmin.leave(S.id);
          const a1 = await payeesOf("a");
          check(`${L} B FORMER member a still sees the same payees through balances/me (o:20000, q:5000)`, a1.r.status === 200 && !!a1.payees && summary(a1.payees) === summary(a0.payees) && summary(a1.payees) === [`${U.o.name}:20000`, `${U.q.name}:5000`].sort().join(","), `status=${a1.r.status} payees=${summary(a1.payees)}`);
          const a1Body = JSON.stringify(a1.r.data);
          check(`${L} B former member's body has no p/r id or name`, !a1Body.includes(U.p.id) && !a1Body.includes(U.p.name) && !a1Body.includes(U.r.id), "");
          const aRef = refTo(a1.payees!, U.o.name);
          const listed = Number(target(a1.payees!, U.o.name)!.amountMinor);
          const fPlus = await post("a", aRef, listed + 1);
          check(`${L} B former a: listed +1 refused 422 SETTLEMENT_EXCEEDS_BALANCE`, fPlus.status === 422 && fPlus.detail0 === "SETTLEMENT_EXCEEDS_BALANCE", `status=${fPlus.status} details0=${fPlus.detail0}`);
          const fExact = await post("a", aRef, listed);
          check(`${L} B former a: exactly the listed amount (${listed}) accepted`, fExact.status === 200 && fExact.data?.amountMinor === String(listed), `status=${fExact.status} ${fExact.body.slice(0, 200)}`);
          const aggFormer = await probe(S_.a, "get", BALALL, pathId);
          check(`${L} B former member aggregate balances still refused (403/404), no payees`, [403, 404].includes(aggFormer.status) && !/payees/.test(aggFormer.body), `status=${aggFormer.status}`);
        } catch (error) {
          check(`${L} B: aborted`, false, desc(error));
        }
      }
    } catch (error) {
      check("B: aborted", false, desc(error));
    } finally {
      say(`INFO 503/429 responses seen by this part: ${sessions.reduce((t, x) => t + x.trace.filter((e) => e.status === 503).length, 0)} x 503, ${sessions.reduce((t, x) => t + x.trace.filter((e) => e.status === 429).length, 0)} x 429 (503 = shared-stack DB pool saturation, retried with the same Idempotency-Key)`);
      for (const s of sessions) s.end();
    }
  });

  // ───────────────────────────────────────── C ─────────────────────────────────────────
  it("C. block behaviour", { timeout: 6_000_000, skip: !part.includes("C") }, async () => {
    vi.stubGlobal("fetch", globalThis.fetch);
    const sessions: Sess[] = [];
    try {
      const who = ["a", "b", "c"] as const;
      type W = (typeof who)[number];
      const S_ = {} as Record<W, Sess>;
      const U = {} as Record<W, { id: string; name: string }>;
      const M = {} as Record<W, ReturnType<typeof createApiMessaging>>;
      for (const w of who) {
        S_[w] = await open(accounts![w]!);
        sessions.push(S_[w]);
        const se = (await raw(S_[w].client).request("get", "/api/v1/auth/get-session")).data;
        U[w] = { id: se.user.id, name: se.user.name };
        M[w] = createApiMessaging(S_[w].client, U[w]);
      }
      const sh = (w: W) => M[w].shared!.sh3;
      const join = async (w: W, conv: string) => {
        const inv = (await M[w].conversations.invitations()).find((row) => row.conversationId === conv);
        if (inv) await M[w].conversations.respondInvitation(inv, true);
      };
      const stamp = `p11b-${Date.now().toString(36).slice(-5)}`;
      const dm = await M.a.conversations.create({ personIds: [U.b.id], clientOpId: crypto.randomUUID() });
      await join("b", dm);
      const group = await M.a.conversations.create({ personIds: [U.b.id, U.c.id], name: `${stamp} group`, clientOpId: crypto.randomUUID() });
      await join("b", group);
      await join("c", group);
      say(`INFO fixture dm=${dm} group=${group}`);
      const consent = async (w: W, conv: string) => {
        try {
          await sh(w).receipts.setSharing(conv, false);
        } catch {
          /* already off */
        }
        await sh(w).receipts.setSharing(conv, true);
      };
      const send = async (w: W, conv: string, text: string) => {
        const mark = S_[w].trace.length;
        try {
          const m = await M[w].messages.send(conv, { clientOpId: crypto.randomUUID(), body: `${stamp} ${text}` });
          return { ok: true as const, id: m.id, status: 200 };
        } catch (error) {
          const t = S_[w].trace.slice(mark).filter((x) => x.status !== 429).pop();
          return { ok: false as const, id: "", status: t?.status ?? -1, body: t?.body ?? desc(error), error: desc(error) };
        }
      };
      const read = async (w: W, conv: string) => {
        const r: string[] = [];
        try {
          // raw timeline read = what the page load does for delivery, without the adapter's one-receipt-request-per-own-message fan-out (per-minute 429s)
          const t = await probe(S_[w], "get", "/api/v1/conversations/{id}/media-timeline", { path: { id: conv } });
          if (t.status !== 200) r.push(`timeline:${t.status}`);
        } catch (e) {
          r.push(`page:${desc(e)}`);
        }
        try {
          await M[w].conversations.markRead(conv);
        } catch (e) {
          r.push(`markRead:${desc(e)}`);
        }
        return r.join(" ");
      };
      const counts = async (w: W, conv: string, id: string) => {
        try {
          const d = await sh(w).receipts.detail(conv, id);
          return `${d.sharing}/${d.deliveredCount}/${d.readCount}`;
        } catch (e) {
          return `err:${desc(e)}`;
        }
      };
      const readCount = async (w: W, conv: string, id: string) => {
        try {
          return (await sh(w).receipts.detail(conv, id)).readCount;
        } catch {
          return "err";
        }
      };
      const history = async (w: W, conv: string, label: string) => {
        for (const p of ["recovery", "media-timeline", "media-changes"]) {
          const r = await probe(S_[w], "get", `/api/v1/conversations/{id}/${p}`, { path: { id: conv } });
          check(`${label}: ${w} GET ${p} -> 200`, r.status === 200, `status=${r.status} code=${r.code}`);
        }
      };
      const changesProbe = async (w: W, conv: string) => probe(S_[w], "get", "/api/v1/conversations/{id}/media-changes", { path: { id: conv } });
      const otherActor = async (blocker: W, other: W) => (await M[blocker].conversations.participants(dm)).find((p) => p.name === U[other].name)?.id ?? U[other].id;

      await consent("a", dm);
      await consent("b", dm);
      for (const w of who) await consent(w, group);
      say("INFO fixture: A,B consented in the DM; A,B,C consented in the group");

      const phase = async (blocker: W, blockee: W, num: number) => {
        const L = `P${num} (${blocker} blocks ${blockee})`;
        // pre-block facts: for each sender S in {a,b}: P_S (read by the other before the block), U_S (sent, unread at block time)
        const pre: Record<string, { p: string; u: string }> = {};
        for (const sdr of ["a", "b"] as const) {
          const rcv = sdr === "a" ? "b" : "a";
          const p = await send(sdr, dm, `${L} P_${sdr}`);
          const u0 = p; void u0;
          check(`${L}: ${sdr} sends the pre-block message`, p.ok, `status=${p.status}`);
          const rr = await read(rcv, dm);
          if (rr) say(`INFO ${L}: ${rcv} read -> ${rr}`);
          const before = await readCount(sdr, dm, p.id);
          check(`${L}: before block ${sdr} sees read count 1 for P_${sdr}`, before === 1, `counts=${await counts(sdr, dm, p.id)}`);
          const u = await send(sdr, dm, `${L} U_${sdr}`);
          check(`${L}: ${sdr} sends the second (to-be-unread) message`, u.ok, `status=${u.status}`);
          pre[sdr] = { p: p.id, u: u.id };
        }
        try {
          const cb = await raw(S_[blocker].client).request("get", "/api/v1/conversations/{id}/contact-block", { path: { id: dm } });
          await raw(S_[blocker].client).request("post", "/api/v1/messaging/blocks", { header: { "If-Match": (cb as unknown as { etag?: string }).etag ?? `"${cb.data.revision}"`, "Idempotency-Key": key() }, body: { conversationId: dm, active: true } });
          check(`${L}: block recorded`, true);
        } catch (e) {
          check(`${L}: block recorded`, false, desc(e));
          return;
        }
        // sends refused for both
        for (const sdr of ["a", "b"] as const) {
          const s = await send(sdr, dm, `${L} after-block-${sdr}`);
          check(`${L}: ${sdr}'s send is refused while blocked`, !s.ok, `status=${s.status} body=${!s.ok ? String(s.body ?? "").slice(0, 160) : ""}`);
        }
        for (const w of ["a", "b"] as const) await history(w, dm, `${L} history`);
        // receipts: truthful pre-block fact stays; the other party reads U after the block -> sender's count does not grow
        for (const sdr of ["a", "b"] as const) {
          const rcv = sdr === "a" ? "b" : "a";
          const keep = await readCount(sdr, dm, pre[sdr]!.p);
          check(`${L}: ${sdr}'s count for pre-block read message P_${sdr} STAYS 1`, keep === 1, `counts=${await counts(sdr, dm, pre[sdr]!.p)}`);
          const rr = await read(rcv, dm);
          say(`INFO ${L}: ${rcv} reads after block -> ${rr || "ok (200)"}`);
          const uc = await readCount(sdr, dm, pre[sdr]!.u);
          check(`${L}: ${sdr}'s count for U_${sdr} (read by ${rcv} AFTER the block) does NOT grow (0)`, uc === 0, `counts=${await counts(sdr, dm, pre[sdr]!.u)}`);
          const keep2 = await readCount(sdr, dm, pre[sdr]!.p);
          check(`${L}: P_${sdr} still 1 after the post-block read`, keep2 === 1, `counts=${await counts(sdr, dm, pre[sdr]!.p)}`);
        }
        // polling stays cheap
        const tl = await probe(S_.a, "get", "/api/v1/conversations/{id}/media-timeline", { path: { id: dm } });
        const cur = tl.data?.changeCursor as string | undefined;
        const cq = (cursor: string | undefined) => probe(S_.a, "get", "/api/v1/conversations/{id}/media-changes", { path: { id: dm }, query: cursor ? { cursor } : {} });
        const c1 = await cq(cur);
        const c2 = await cq(c1.data?.changeCursor ?? cur);
        const c3 = await cq(c2.data?.changeCursor ?? cur);
        say(`INFO ${L}: media-changes with cursor: items ${c1.data?.items?.length}/${c2.data?.items?.length}/${c3.data?.items?.length}, cursor equal 2->3: ${c2.data?.changeCursor === c3.data?.changeCursor}`);
        check(`${L}: media-changes cursor polling: 2nd and 3rd poll return no items and the same cursor`, c2.status === 200 && c3.status === 200 && (c3.data?.items?.length ?? 1) === 0 && (c2.data?.items?.length ?? 1) === 0 && c2.data?.changeCursor === c3.data?.changeCursor, `status=${c2.status}/${c3.status} body=${JSON.stringify(c3.data).slice(0, 160)}`);
        const items1 = JSON.stringify(c1.data?.items ?? null);
        check(`${L}: media-changes cursorless first page stable across two polls`, (await changesProbe("a", dm)).status === 200 && JSON.stringify((await changesProbe("a", dm)).data) === JSON.stringify((await changesProbe("a", dm)).data), `items1=${items1.length}b`);
        // GROUP while the DM is blocked
        const g1 = await send("a", group, `${L} G_a`);
        const g2 = await send("b", group, `${L} G_b`);
        check(`${L}: GROUP a and b still send`, g1.ok && g2.ok, `a=${g1.status} b=${g2.status}`);
        const gc = await send("c", group, `${L} G_c`);
        await read("a", group);
        await read("b", group);
        await read("c", group);
        check(`${L}: GROUP c sees normal receipts (a,b read -> 2)`, (await readCount("c", group, gc.id)) === 2, `counts=${await counts("c", group, gc.id)}`);
        check(`${L}: GROUP a's message read by b and c while a,b are DM-blocked -> 1 (only c; the a-b pair is skipped by the pair rule, message-progress.service.ts receipts loop pair.blocked)`, (await readCount("a", group, g1.id)) === 1, `counts=${await counts("a", group, g1.id)}`);
        const gm = (await probe(S_.a, "get", "/api/v1/conversations/{id}/members", { path: { id: group } })).data;
        check(`${L}: GROUP membership unchanged (3 active members)`, (gm?.items?.length ?? 0) === 3, `members=${gm?.items?.length}`);
        // unblock + re-consent -> counts resume
        try {
          const cb = await raw(S_[blocker].client).request("get", "/api/v1/conversations/{id}/contact-block", { path: { id: dm } });
          await raw(S_[blocker].client).request("post", "/api/v1/messaging/blocks", { header: { "If-Match": (cb as unknown as { etag?: string }).etag ?? `"${cb.data.revision}"`, "Idempotency-Key": key() }, body: { blockId: cb.data.id, active: false } });
          check(`${L}: unblocked`, true);
        } catch (e) {
          check(`${L}: unblocked`, false, desc(e));
        }
        const afterUnblockSend = await send("a", dm, `${L} unblocked-no-consent`);
        check(`${L}: sends work again after unblock`, afterUnblockSend.ok, `status=${afterUnblockSend.status}`);
        await read("b", dm);
        say(`INFO ${L}: after unblock WITHOUT re-consent, a's count for the new message = ${await counts("a", dm, afterUnblockSend.id)} (restriction cutoff needs fresh consent from both)`);
        await consent("a", dm);
        await consent("b", dm);
        await consent("a", group);
        await consent("b", group);
        const resumedG = await send("a", group, `${L} G_resumed`);
        await read("b", group);
        await read("c", group);
        check(`${L}: GROUP after unblock + re-consent a,b (group), a's new message read by b,c -> 2`, (await readCount("a", group, resumedG.id)) === 2, `counts=${await counts("a", group, resumedG.id)}`);
        const resumed = await send("a", dm, `${L} resumed`);
        await read("b", dm);
        check(`${L}: after unblock + both re-consent, counts resume (new message read by b -> 1)`, (await readCount("a", dm, resumed.id)) === 1, `counts=${await counts("a", dm, resumed.id)}`);
        const resumedB = await send("b", dm, `${L} resumed-b`);
        await read("a", dm);
        check(`${L}: and in the other direction (b's message read by a -> 1)`, (await readCount("b", dm, resumedB.id)) === 1, `counts=${await counts("b", dm, resumedB.id)}`);
        say(`INFO ${L}: old unread U_a count now ${await counts("a", dm, pre.a!.u)}, U_b ${await counts("b", dm, pre.b!.u)}; P_a ${await counts("a", dm, pre.a!.p)}`);
      };
      await phase("b", "a", 1);
      await phase("a", "b", 2);
    } catch (error) {
      check("C: aborted", false, desc(error));
    } finally {
      say(`INFO 503/429 responses seen by this part: ${sessions.reduce((t, x) => t + x.trace.filter((e) => e.status === 503).length, 0)} x 503, ${sessions.reduce((t, x) => t + x.trace.filter((e) => e.status === 429).length, 0)} x 429 (503 = shared-stack DB pool saturation, retried with the same Idempotency-Key)`);
      for (const s of sessions) s.end();
    }
  });

  it("report", () => {
    const text = `${log.join("\n")}\nFAILURES: ${failures.length}${failures.length ? `\n- ${failures.join("\n- ")}` : ""}\n`;
    if (process.env.P11B_REPORT) writeFileSync(process.env.P11B_REPORT, text);
    console.log(text);
  });
});
