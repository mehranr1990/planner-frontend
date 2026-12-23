import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { addDaysToDay } from "@/lib/dates/clock-time";
import type { ExpenseScope } from "../social-domain";
import { SocialError, type FormerLedger, type SocialRepository } from "../social-repositories";
import { ledgerErrorKey } from "@/features/social/expenses/ledger-currency";
import { createApiSocial } from "./api-social-repository";
import { liveSession } from "./live-support";

/*
 * Env-gated P07 FORMER-MEMBER FIRST SETTLEMENT live journey (owner decision 4) against the LOCAL isolated Backend,
 * synthetic accounts, real adapters (createApiSocial). A former member with NO settlement history pays a counterparty
 * the server lists (`GET /social-former-ledgers` eligibleCounterparties). Ledger currency is set before the first expense.
 * API_LIVE_P07_ACCOUNTS = JSON { org, part, conn, blocked, outsider }. LIVE_REPORT=<file> keeps the step log.
 * Results: PASS, FAIL, EXPECTED REFUSAL, INFO. Never run against production; never run automatically.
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
async function refused(step: string, run: () => Promise<unknown>, codes: string[] = ["forbidden", "not-found"]) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    const code = error instanceof SocialError ? error.code : "?";
    if (codes.includes(code)) log.push({ step, result: `EXPECTED REFUSAL ${detail(error)}` });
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
async function status(client: ApiClient, method: string, path: string, init?: object): Promise<number> {
  try {
    await raw(client).request(method, path, init);
    return 200;
  } catch (error) {
    return error instanceof ApiHttpError ? error.status : -1;
  }
}
const userOf = async (client: ApiClient) => {
  const data = (await raw(client).request("get", "/api/v1/auth/get-session")).data;
  return { id: data.user.id as string, name: data.user.name as string };
};

describe.skipIf(!live)("P07 former member first settlement live journey (owner decision 4)", () => {
  it("first payment without history, group and activity", { timeout: 1_800_000 }, async () => {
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
    const rawScope = (s: ExpenseScope) => (s.kind === "group" ? `/api/v1/social-groups/${s.id}` : `/api/v1/social-activities/${s.id}`);
    const makeScope = async (kind: "group" | "activity", label: string, members: Who[] = ["part", "conn"]): Promise<ExpenseScope | undefined> => {
      if (kind === "group") {
        const gid = await must(`create group ${label} (ledgerCurrency EUR)`, () =>
          O.groups.create({ name: `P07R ${label} ${suffix}`, description: "", publicSummary: "", topic: "other", currency: "irr", ledgerCurrency: "EUR", visibility: "private", inviteIds: [], clientOpId: `r-g-${label}-${suffix}` }),
        );
        if (!gid) return undefined;
        await must(`${label}: invite members`, () => O.invitations.send(gid, members.map((m) => U[m].id)), (x) => `${x.length}`);
        for (const m of members) {
          const pending = (await R[m].invitations.pending()).items.find((i) => i.groupId === gid);
          if (pending) await must(`${label}: ${m} accepts`, () => R[m].invitations.answerPending(pending, true));
          else fail(`${label}: ${m} invitation`, "missing");
        }
        return { kind: "group", id: gid };
      }
      const day = addDaysToDay(today, 2);
      const aid = await must(`create activity ${label} (ledgerCurrency EUR)`, () =>
        O.activities.create({ title: `P07R ${label} ${suffix}`, template: "blank", groupId: null, startDay: day, endDay: day, startTime: "10:00", place: "", capacity: null, recurringWeekly: false, currency: "irr", ledgerCurrency: "EUR", guestIds: [], withPoll: false, clientOpId: `r-a-${label}-${suffix}` }),
      );
      if (!aid) return undefined;
      for (const m of members) {
        await must(`${label}: invite ${m}`, () => O.activityAdmin.invite(aid, U[m].id));
        await must(`${label}: ${m} joins`, () => R[m].activities.rsvp(aid, "going"));
      }
      return { kind: "activity", id: aid };
    };
    const idOf = async (S: ExpenseScope, viewer: Who, target: Who) => {
      const view = await R[viewer].expenses.participants(S);
      const hit = viewer === target ? view.find((p) => p.id === "me") : view.find((p) => p.name === U[target].name);
      if (!hit) throw new Error(`${target} not in ${viewer}'s view [${view.map((p) => p.name).join(",")}]`);
      return hit.id;
    };
    let n = 0;
    const propose = async (S: ExpenseScope, by: Who, amount: number, payer: Who, title: string) => {
      const ids = await Promise.all((["org", "part", "conn"] as Who[]).map((w) => idOf(S, by, w)));
      return R[by].expenses.propose({ scope: S, activityId: null, title, amount, payerId: await idOf(S, by, payer), day: today, split: { method: "equal", participants: ids }, receipt: null, clientOpId: `r-${suffix}-${++n}`, ledgerCurrency: "EUR" });
    };
    const leave = async (L: string, S: ExpenseScope, who: Who) => {
      if (S.kind === "group") {
        const exit = await must(`${L}: ${who} exit.check`, () => R[who].exit.check(S.id), (x) => `obligations=${x.obligations.length} net=${x.obligations.map((o) => o.net).join(",")}`);
        if (!exit) return false;
        await must(`${L}: ${who} leaves with the departure confirmation`, () => R[who].exit.leave(S.id, exit.departureConfirmation));
        return true;
      }
      try {
        await R[who].activityAdmin.leave(S.id);
        log.push({ step: `${L}: ${who} leaves the activity with an open balance`, result: "PASS" });
        return true;
      } catch (error) {
        fail(`${L}: ${who} leaves the activity with an open balance`, detail(error));
        return false;
      }
    };
    const rowOf = async (who: Who, S: ExpenseScope): Promise<FormerLedger | undefined> => (await createApiSocial(cl[who], U[who]).balances.former!()).find((f) => f.scope.id === S.id);
    const noAccess = async (L: string, S: ExpenseScope, who: Who) => {
      const fresh = createApiSocial(cl[who], U[who]);
      const base = rawScope(S);
      for (const [label, path] of [["scope detail", base], ["expenses list", `${base}/expenses`], ["all balances", `${base}/balances`]] as const) {
        const code = await status(cl[who], "get", path);
        check(`${L}: raw ${label} is 403/404 after leaving`, code === 403 || code === 404, `HTTP ${code}`);
      }
      await refused(`${L}: adapter expenses.list`, () => fresh.expenses.list(S));
    };

    // A/B. first payment of a former member with no history
    for (const kind of ["group", "activity"] as const) {
      await stage(`FIRST PAYMENT (${kind})`, async () => {
        const L = `first-payment ${kind}`;
        const S = await makeScope(kind, `first-${kind}`);
        if (!S) return;
        const e = await must(`${L}: part proposes 900 EUR paid by org, split 3 ways`, () => propose(S, "part", 900, "org", "Hotel"));
        if (!e) return;
        await must(`${L}: org (the payer) approves`, () => O.expenses.list(S).then(() => O.expenses.approve(e)));
        const connIdForPart = await idOf(S, "part", "conn");
        const orgIdForPart = await idOf(S, "part", "org");
        const before = (await R.part.balances.forScope(S)).mine.net;
        check(`${L}: part owes 300 (minor units) before leaving`, before === -300, `${before}`);
        check(`${L}: no settlement history for part`, (await R.part.settlements.list(S)).length === 0);
        if (!(await leave(L, S, "part"))) return;
        const fresh = createApiSocial(cl.part, U.part);
        check(`${L}: part has no settlement history after leaving`, (await fresh.settlements.list(S).catch(() => [])).length === 0);
        await noAccess(L, S, "part");

        const row = await must(`${L}: balances.former()`, () => rowOf("part", S), (x) => `${x?.currencyCode}:${x?.net} counterparties=${x?.counterparties.length}`);
        check(`${L}: former row net -300 EUR with the exact ledger currency`, row?.net === -300 && row.currencyCode === "EUR" && row.owed === 300, JSON.stringify(row));
        const cp = row?.counterparties ?? [];
        info(`${L}: counterparties`, JSON.stringify(cp));
        check(`${L}: exactly one eligible counterparty (the creditor org); the co-debtor conn is not offered`, cp.length === 1 && cp[0]!.id === orgIdForPart && !cp.some((c) => c.id === connIdForPart), `ids=${cp.map((c) => c.id).join(",")} expected=${orgIdForPart}`);
        check(`${L}: counterparty display name is a string or null (neutral label)`, cp.length === 1 && (cp[0]!.name === null || typeof cp[0]!.name === "string"), `${cp[0]?.name}`);
        const target = cp[0];
        if (!target) return;

        const pay = await must(`${L}: former part records 300 (first settlement, no history)`, () => fresh.settlements.record({ scope: S, fromId: "me", toId: target.id, amount: 300, note: "", clientOpId: `r-${suffix}-pay-${kind}` }));
        if (!pay) return;
        const mine = await must(`${L}: former part lists own settlements`, () => fresh.settlements.list(S), (x) => `${x.length}`);
        const rec = mine?.find((x) => x.id === pay);
        check(`${L}: recorded settlement is 300 payer=me, awaiting the counterparty`, !!rec && rec.amount === 300 && rec.from.id === "me" && rec.status === "recorded" && rec.awaitingMe === false, JSON.stringify(rec));
        await refused(`${L}: payer (former) cannot confirm own settlement`, () => fresh.settlements.confirm(pay), ["forbidden"]);
        const seen = (await O.settlements.list(S)).find((x) => x.id === pay);
        check(`${L}: org sees the settlement awaiting its confirmation`, seen?.awaitingMe === true, `${seen?.status}`);
        await must(`${L}: org (counterparty) confirms`, () => O.settlements.confirm(pay));
        const after = await rowOf("part", S);
        info(`${L}: former ledger after confirmation`, after ? `net=${after.net}` : "no longer listed (zero)");
        check(`${L}: former net is zero (or the row is gone)`, !after || after.net === 0, JSON.stringify(after));
        const orgNet = (await O.balances.forScope(S)).mine.net;
        check(`${L}: org net 300 after the confirmed payment (conn still owes 300)`, orgNet === 300, `${orgNet}`);
        check(`${L}: blocked/outsider see no former ledger`, !(await rowOf("outsider", S)) && !(await rowOf("blocked", S)));
      });
    }

    // C. refusals: outsider and unrelated payee
    for (const kind of ["group", "activity"] as const) {
      await stage(`REFUSALS (${kind})`, async () => {
        const L = `refusals ${kind}`;
        const S = await makeScope(kind, `refuse-${kind}`);
        if (!S) return;
        const e = await must(`${L}: part proposes 900 EUR paid by org`, () => propose(S, "part", 900, "org", "Dinner"));
        if (!e) return;
        await must(`${L}: org (the payer) approves`, () => O.expenses.list(S).then(() => O.expenses.approve(e)));
        const orgIdForPart = await idOf(S, "part", "org");
        const connIdForPart = await idOf(S, "part", "conn");
        const partIdBefore = await idOf(S, "conn", "part").catch(() => null);
        if (!(await leave(L, S, "part"))) return;
        const fresh = createApiSocial(cl.part, U.part);
        const row = await rowOf("part", S);
        const cpId = row?.counterparties[0]?.id ?? orgIdForPart;
        // outsider (never a member) tries to pay the real creditor
        const out = createApiSocial(cl.outsider, U.outsider);
        await refused(`${L}: outsider (never a member) records a payment`, () => out.settlements.record({ scope: S, fromId: "me", toId: cpId, amount: 100, note: "", clientOpId: `r-${suffix}-o-${kind}` }), ["not-found", "forbidden"]);
        const body = { id: crypto.randomUUID(), ...(kind === "group" ? { payeeActorId: cpId } : { payeeUserId: U.org.id }), currency: "EUR", amountMinor: "100", note: null };
        const oc = await status(cl.outsider, "post", `${rawScope(S)}/settlements`, { header: { "Idempotency-Key": crypto.randomUUID() }, body });
        check(`${L}: outsider raw POST settlement is 404`, oc === 404, `HTTP ${oc}`);
        // a payee who is not in the ledger at all is refused
        await refused(
          `${L}: former part pays a payee outside the ledger (outsider)`,
          () => fresh.settlements.record({ scope: S, fromId: "me", toId: kind === "group" ? crypto.randomUUID() : U.outsider.id, amount: 100, note: "", clientOpId: `r-${suffix}-u-${kind}` }),
          ["invalid", "conflict", "forbidden", "not-found"],
        );
        // a co-debtor (same side): the Backend now refuses NEW settlements between same-side parties (422, reason not on the wire)
        try {
          const id = await fresh.settlements.record({ scope: S, fromId: "me", toId: connIdForPart, amount: 100, note: "", clientOpId: `r-${suffix}-c-${kind}` });
          fail(`${L}: former part pays a co-debtor`, `allowed (settlement ${id}); expected HTTP 422`);
        } catch (error) {
          const mapped = error instanceof SocialError ? error : null;
          check(`${L}: payment to a co-debtor is refused; adapter error is code 'invalid' with no ledger key`, !!mapped && mapped.code === "invalid" && ledgerErrorKey(mapped) === null, detail(error));
        }
        const rawBody = { id: crypto.randomUUID(), ...(kind === "group" ? { payeeActorId: connIdForPart } : { payeeUserId: connIdForPart }), currency: "EUR", amountMinor: "100", note: null };
        const cs = await status(cl.part, "post", `${rawScope(S)}/settlements`, { header: { "Idempotency-Key": crypto.randomUUID() }, body: rawBody });
        check(`${L}: raw POST of a co-debtor settlement is exactly HTTP 422`, cs === 422, `HTTP ${cs}`);
        // zero/other-side: the creditor (org) cannot be the payer
        const orgCan = createApiSocial(cl.org, U.org);
        const connIdForOrgX = await idOf(S, "org", "conn").catch(() => null);
        if (connIdForOrgX) {
          try {
            await orgCan.settlements.record({ scope: S, fromId: "me", toId: connIdForOrgX, amount: 100, note: "", clientOpId: `r-${suffix}-cr-${kind}` });
            fail(`${L}: creditor org pays a debtor (creditor as payer)`, "allowed; expected 422");
          } catch (error) {
            check(`${L}: creditor as payer is refused (adapter code 'invalid', no ledger key)`, error instanceof SocialError && error.code === "invalid" && ledgerErrorKey(error) === null, detail(error));
          }
        }
        await noAccess(L, S, "part");
        // paying the real counterparty still works afterwards
        const pay = await must(`${L}: part pays the real counterparty 300`, () => fresh.settlements.record({ scope: S, fromId: "me", toId: cpId, amount: 300, note: "", clientOpId: `r-${suffix}-ok-${kind}` }));
        if (pay) {
          await O.settlements.list(S);
          await must(`${L}: org confirms`, () => O.settlements.confirm(pay));
        }
        const after = await rowOf("part", S);
        check(`${L}: former net zero after payment (row gone or 0)`, !after || after.net === 0, JSON.stringify(after));
        // zero-balance payee: part now has net 0, conn still owes 300 and tries to pay part
        const connCan = createApiSocial(cl.conn, U.conn);
        const partIdForConn = partIdBefore;
        if (partIdForConn) {
          try {
            await connCan.settlements.record({ scope: S, fromId: "me", toId: partIdForConn, amount: 100, note: "", clientOpId: `r-${suffix}-z-${kind}` });
            fail(`${L}: conn pays a zero-balance payee (part)`, "allowed; expected 422");
          } catch (error) {
            check(`${L}: zero-balance payee is refused (adapter code 'invalid', no ledger key)`, error instanceof SocialError && error.code === "invalid" && ledgerErrorKey(error) === null, detail(error));
          }
        }
      });
    }

    // D. empty counterparty list: the creditor left too
    await stage("EMPTY COUNTERPARTY LIST (group; creditor and debtor both left)", async () => {
      const L = "empty-list group";
      const S = await makeScope("group", "empty-group");
      if (!S) return;
      const e = await must(`${L}: part proposes 900 EUR paid by conn`, () => propose(S, "part", 900, "conn", "Taxi"));
      if (!e) return;
      await must(`${L}: org approves`, () => O.expenses.list(S).then(() => O.expenses.approve(e)));
      const connIdForOrg = await idOf(S, "org", "conn");
      if (!(await leave(L, S, "conn"))) return;
      if (!(await leave(L, S, "part"))) return;
      const row = await rowOf("part", S);
      info(`${L}: former row for part`, JSON.stringify(row));
      if (!row) {
        info(`${L}: no row`, "not listed");
        return;
      }
      info(`${L}: counterparties for part (creditor conn has also left)`, `${row.counterparties.length}`);
      check(`${L}: list is well-formed (0..100 entries; empty means the screen shows the no-counterparty note)`, row.counterparties.length <= 100);
      if (row.counterparties.length === 0) {
        await refused(
          `${L}: forced payment to the left creditor with an empty list (server rule)`,
          () => createApiSocial(cl.part, U.part).settlements.record({ scope: S, fromId: "me", toId: connIdForOrg, amount: 100, note: "", clientOpId: `r-${suffix}-e-force` }),
          ["invalid", "conflict", "forbidden", "not-found"],
        );
      } else {
        info(`${L}: server still lists the left creditor`, row.counterparties.map((c) => `${c.id}:${c.name}`).join(","));
      }
    });

    for (const who of Object.keys(sessions) as Who[]) sessions[who].end();
    const counts = (p: string) => log.filter((l) => l.result.startsWith(p)).length;
    log.push({ step: "SUMMARY", result: `PASS=${counts("PASS")} FAIL=${counts("FAIL")} EXPECTED REFUSAL=${counts("EXPECTED")} INFO=${counts("INFO")}` });
    const report = log.map((l) => `${l.step}: ${l.result}`).join("\n");
    if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, `${new Date().toISOString()}\n${report}\n`, { flag: "a" });
    console.log(report);
    expect(failures).toEqual([]);
  });
});
