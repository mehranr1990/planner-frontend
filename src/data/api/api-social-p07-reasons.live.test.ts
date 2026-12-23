import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { ledgerErrorKey } from "@/features/social/expenses/ledger-currency";
import { messages } from "@/messages";
import type { ExpenseScope } from "../social-domain";
import { SocialError, type SocialRepository } from "../social-repositories";
import { createApiSocial } from "./api-social-repository";
import { toSocialError } from "./api-social-shared";
import { liveSession } from "./live-support";

/*
 * Env-gated P07 live probe: the Backend's public ledger-currency reasons (LEDGER_CURRENCY_MISMATCH 422, LEDGER_CURRENCY_LOCKED 409)
 * and the Client's mapping; unset-ledger gate (LEDGER_CURRENCY_REQUIRED, nothing sent); activity inherits the group currency.
 * API_LIVE_P07_ACCOUNTS = JSON { org, part, conn, ... }. LIVE_REPORT=<file>. Never run against production.
 */

type Account = { email: string; password: string };
type Who = "org" | "part" | "conn";
const accountsPath = process.env.API_LIVE_P07_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<Who, Account>) : null;
const live = Boolean(process.env.API_LIVE_ORIGIN && process.env.API_LIVE_TRUSTED_ORIGIN && accounts);

const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const detail = (error: unknown) =>
  error instanceof SocialError ? `${error.code}${error.reason ? ` ${error.reason}` : ""}` : error instanceof ApiHttpError ? `HTTP ${error.status} ${error.code ?? ""}` : String(error);
const desc = (error: unknown) => (error instanceof ApiHttpError ? `HTTP ${error.status} code=${String(error.code)} details=${JSON.stringify(error.details)}` : detail(error));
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
function refusedWith(step: string, error: unknown, code: string, reason: string) {
  if (error instanceof SocialError && error.code === code && error.reason === reason) log.push({ step, result: `EXPECTED REFUSAL ${detail(error)}` });
  else fail(step, `unexpected ${detail(error)}`);
}

let writes = 0;
const throttled = (client: ApiClient): ApiClient =>
  new Proxy(client, {
    get(target, prop, receiver) {
      if (prop !== "request") return Reflect.get(target, prop, receiver);
      return async (...args: unknown[]) => {
        for (let attempt = 0; ; attempt++) {
          try {
            if (attempt === 0 && String(args[0]).toLowerCase() !== "get") writes++;
            return await (target.request as (...a: unknown[]) => Promise<unknown>)(...args);
          } catch (error) {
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
const get = async (client: ApiClient, path: string, init?: object) => (await raw(client).request("get", path, init)).data;
const onWire = (error: unknown, needle: string) => (error instanceof ApiHttpError ? JSON.stringify([error.code, error.details]).includes(needle) : String((error as SocialError)?.reason ?? "").includes(needle));

describe.skipIf(!live)("P07 ledger-currency reasons live probe", () => {
  it("mismatch / locked / required / inheritance / messages", { timeout: 900_000 }, async () => {
    const sessions = {} as Record<Who, Awaited<ReturnType<typeof liveSession>>>;
    const cl = {} as Record<Who, ApiClient>;
    const U = {} as Record<Who, { id: string; name: string }>;
    const R = {} as Record<Who, SocialRepository>;
    for (const who of ["org", "part", "conn"] as Who[]) {
      sessions[who] = await patiently(() => liveSession(accounts![who]));
      cl[who] = throttled(sessions[who].client);
      const s = await get(cl[who], "/api/v1/auth/get-session");
      U[who] = { id: s.user.id, name: s.user.name };
      R[who] = createApiSocial(cl[who], U[who]);
    }
    log.push({ step: "setup: three sessions", result: "PASS" });
    const today = sessions.org.today;
    const suffix = Date.now().toString(36).slice(-6);
    const O = R.org;
    const rawScope = (s: ExpenseScope) => (s.kind === "group" ? `/api/v1/social-groups/${s.id}` : `/api/v1/social-activities/${s.id}`);
    const tmpl = (s: ExpenseScope) => rawScope(s).replace(s.id, "{id}");
    const readLedger = async (s: ExpenseScope) => {
      const d = await get(cl.org, tmpl(s), { path: { id: s.id } });
      return { ledgerCurrency: d.ledgerCurrency as string | null, ledgerLocked: d.ledgerLocked as boolean, revision: d.revision as number };
    };
    if (!(await O.connections.list()).some((c) => c.person.id === U.part.id)) {
      for (const w of ["org", "part"] as Who[]) if (!(await R[w].connections.discoverable())) await R[w].connections.setDiscoverable(true);
      await must("connect: org requests part", () => O.connections.request(accounts!.part.email, ""));
      const inc = (await R.part.connections.requests()).find((r) => r.direction === "incoming" && r.person.id === U.org.id);
      if (inc) await must("connect: part accepts", () => R.part.connections.accept(inc.id));
    } else info("connect org-part", "already connected");

    const makeScope = async (kind: "group" | "activity", label: string, ledgerCurrency: string | undefined, groupId: string | null = null): Promise<ExpenseScope | undefined> => {
      if (kind === "group") {
        const gid = await must(`create group ${label} (ledgerCurrency ${ledgerCurrency ?? "unset"})`, () =>
          O.groups.create({ name: `P07R ${label} ${suffix}`, description: "", publicSummary: "", topic: "other", currency: "irr", ...(ledgerCurrency ? { ledgerCurrency } : {}), visibility: "private", inviteIds: [], clientOpId: `r-g-${label}-${suffix}` }),
        );
        if (!gid) return undefined;
        await must(`${label}: invite part`, () => O.invitations.send(gid, [U.part.id]), (x) => `${x.length}`);
        const pending = (await R.part.invitations.pending()).items.find((i) => i.groupId === gid);
        if (pending) await must(`${label}: part accepts`, () => R.part.invitations.answerPending(pending, true));
        else fail(`${label}: invitation`, "missing");
        return { kind: "group", id: gid };
      }
      const day = addDaysToDay(today, 2);
      const aid = await must(`create activity ${label} (ledgerCurrency ${ledgerCurrency ?? "unset"}${groupId ? ", group-linked" : ""})`, () =>
        O.activities.create({ title: `P07R ${label} ${suffix}`, template: "blank", groupId, startDay: day, endDay: day, startTime: "10:00", place: "", capacity: null, recurringWeekly: false, currency: "irr", ...(ledgerCurrency ? { ledgerCurrency } : {}), guestIds: [], withPoll: false, clientOpId: `r-a-${label}-${suffix}` }),
      );
      if (!aid) return undefined;
      if (!groupId) {
        await must(`${label}: invite part`, () => O.activityAdmin.invite(aid, U.part.id));
        await must(`${label}: part joins`, () => R.part.activities.rsvp(aid, "going"));
      }
      return { kind: "activity", id: aid };
    };
    const idSeenBy = async (S: ExpenseScope, viewer: Who, target: Who) => {
      const view = await R[viewer].expenses.participants(S);
      const hit = viewer === target ? view.find((p) => p.id === "me") : view.find((p) => p.name === U[target].name);
      if (!hit) throw new Error(`${target} not in ${viewer}'s view`);
      return hit.id;
    };
    let n = 0;
    const propose = async (S: ExpenseScope, by: Who, amount: number, extra?: { ledgerCurrency?: string }) => {
      const ids = [await idSeenBy(S, by, "org"), await idSeenBy(S, by, "part")];
      return R[by].expenses.propose({ scope: S, activityId: null, title: "r", amount, payerId: await idSeenBy(S, by, by), day: today, split: { method: "equal", participants: ids }, receipt: null, clientOpId: `r-${suffix}-${++n}`, ...(extra ?? {}) });
    };
    const stage = async (name: string, run: () => Promise<void>) => {
      log.push({ step: `==== ${name}`, result: "START" });
      try {
        await run();
      } catch (error) {
        fail(`${name}: aborted`, detail(error));
      }
    };

    // 1-3: mismatch / locked on an EUR ledger that has a record
    for (const kind of ["group", "activity"] as const) {
      await stage(`EUR ${kind}: mismatch and locked`, async () => {
        const L = kind;
        const S = await makeScope(kind, `eur-${kind}`, "EUR");
        if (!S) return;
        const e1 = await must(`${L}: part proposes 1001 minor (adapter, ledger already EUR)`, () => propose(S, "part", 1001));
        if (!e1) return;
        await must(`${L}: org approves`, () => O.expenses.list(S).then(() => O.expenses.approve(e1)));
        const l0 = await readLedger(S);
        check(`${L}: ledger EUR and locked after the record`, l0.ledgerCurrency === "EUR" && l0.ledgerLocked === true, `${l0.ledgerCurrency} locked=${l0.ledgerLocked}`);
        const partId = await idSeenBy(S, "org", "part");
        const shares = S.kind === "group" ? [{ userId: U.org.id }, { actorId: partId }] : [{ userId: U.org.id }, { userId: partId }];
        const body = { id: crypto.randomUUID(), title: "Raw", note: null, currency: "TRY", amountMinor: "500", payerUserId: U.org.id, method: "EQUAL", incurredOn: today, shares };
        const base = tmpl(S);
        try {
          await raw(cl.org).request("post", `${base}/expenses`, { path: { id: S.id }, header: { "Idempotency-Key": key() }, body });
          fail(`${L}: (1) raw TRY expense on EUR ledger`, "accepted");
        } catch (error) {
          const mapped = toSocialError(error);
          check(`${L}: (1) raw TRY expense -> HTTP 422`, error instanceof ApiHttpError && error.status === 422, desc(error));
          check(`${L}: (1) LEDGER_CURRENCY_MISMATCH on the wire`, onWire(error, "LEDGER_CURRENCY_MISMATCH"), desc(error));
          check(`${L}: (1) ledgerErrorKey(toSocialError) = 'mismatch'`, ledgerErrorKey(mapped) === "mismatch", `key=${ledgerErrorKey(mapped)} mapped=${detail(mapped)}`);
        }
        try {
          await raw(cl.org).request("post", `${base}/settlements`, { path: { id: S.id }, header: { "Idempotency-Key": key() }, body: { id: crypto.randomUUID(), ...(S.kind === "group" ? { payeeActorId: partId } : { payeeUserId: partId }), currency: "TRY", amountMinor: "100", note: null } });
          fail(`${L}: (2) raw TRY settlement on EUR ledger`, "accepted");
        } catch (error) {
          const mapped = toSocialError(error);
          check(`${L}: (2) raw TRY settlement -> HTTP 422`, error instanceof ApiHttpError && error.status === 422, desc(error));
          check(`${L}: (2) LEDGER_CURRENCY_MISMATCH on the wire`, onWire(error, "LEDGER_CURRENCY_MISMATCH"), desc(error));
          check(`${L}: (2) key 'mismatch'`, ledgerErrorKey(mapped) === "mismatch", `key=${ledgerErrorKey(mapped)}`);
        }
        try {
          if (S.kind === "group") {
            await O.groups.access(S.id);
            await O.groups.updateSettings(S.id, { ledgerCurrency: "TRY" });
          } else {
            const l = await readLedger(S);
            await raw(cl.org).request("patch", "/api/v1/social-activities/{id}", { path: { id: S.id }, header: { "If-Match": `"${l.revision}"`, "Idempotency-Key": key() }, body: { ledgerCurrency: "TRY" } });
          }
          fail(`${L}: (3) change ledgerCurrency after a record`, "allowed");
        } catch (error) {
          const mapped = toSocialError(error);
          if (S.kind === "group") check(`${L}: (3) change after a record -> SocialError conflict`, error instanceof SocialError && error.code === "conflict", detail(error));
          else check(`${L}: (3) change after a record -> HTTP 409`, error instanceof ApiHttpError && error.status === 409, desc(error));
          check(`${L}: (3) LEDGER_CURRENCY_LOCKED on the wire`, onWire(error, "LEDGER_CURRENCY_LOCKED"), desc(error));
          check(`${L}: (3) key 'locked'`, ledgerErrorKey(mapped) === "locked", `key=${ledgerErrorKey(mapped)}`);
        }
        const l1 = await readLedger(S);
        check(`${L}: ledger still EUR and locked`, l1.ledgerCurrency === "EUR" && l1.ledgerLocked === true, `${l1.ledgerCurrency} locked=${l1.ledgerLocked}`);
      });
    }

    // 4: unset ledger gate
    for (const kind of ["group", "activity"] as const) {
      await stage(`UNSET ${kind}: LEDGER_CURRENCY_REQUIRED`, async () => {
        const L = `unset ${kind}`;
        const S = await makeScope(kind, `unset-${kind}`, undefined);
        if (!S) return;
        const before = await readLedger(S);
        check(`${L}: (4) starts unset and unlocked`, before.ledgerCurrency === null && before.ledgerLocked === false);
        const partId = await idSeenBy(S, "org", "part");
        const w0 = writes;
        try {
          await propose(S, "org", 700);
          fail(`${L}: (4) expense without a confirmed currency`, "accepted");
        } catch (error) {
          refusedWith(`${L}: (4) expense without confirmed currency throws`, error, "invalid", "LEDGER_CURRENCY_REQUIRED");
          check(`${L}: (4) expense key 'required'`, ledgerErrorKey(error) === "required", `key=${ledgerErrorKey(error)}`);
        }
        try {
          await O.settlements.record({ scope: S, fromId: "me", toId: partId, amount: 100, note: "", clientOpId: `r-${suffix}-s-${kind}` });
          fail(`${L}: (4) settlement without a confirmed currency`, "accepted");
        } catch (error) {
          refusedWith(`${L}: (4) settlement without confirmed currency throws`, error, "invalid", "LEDGER_CURRENCY_REQUIRED");
          check(`${L}: (4) settlement key 'required'`, ledgerErrorKey(error) === "required", `key=${ledgerErrorKey(error)}`);
        }
        check(`${L}: (4) no write request was sent by the Client`, writes === w0, `writes ${w0} -> ${writes}`);
        const mid = await readLedger(S);
        check(`${L}: (4) ledger still unset and unlocked (server confirms)`, mid.ledgerCurrency === null && mid.ledgerLocked === false, `${mid.ledgerCurrency} locked=${mid.ledgerLocked}`);
        const e = await must(`${L}: (4) expense with explicit confirmed EUR`, () => propose(S, "org", 700, { ledgerCurrency: "EUR" }));
        const after = await readLedger(S);
        check(`${L}: (4) explicit currency fixed the ledger at EUR and locked it`, !!e && after.ledgerCurrency === "EUR" && after.ledgerLocked === true, `${after.ledgerCurrency} locked=${after.ledgerLocked}`);
      });
    }

    // 5: activity inheritance
    await stage("Activity inherits the group currency", async () => {
      const gTry = await makeScope("group", "inh-try", "TRY");
      if (gTry) {
        const a = await makeScope("activity", "inh-act-try", undefined, gTry.id);
        if (a) {
          const al = await readLedger(a);
          check("(5) group-linked activity, ledgerCurrency omitted, inherits TRY", al.ledgerCurrency === "TRY", `activity ledger=${al.ledgerCurrency} locked=${al.ledgerLocked}`);
          const gl = await readLedger(gTry);
          check("(5) creating the activity did NOT lock the group ledger", gl.ledgerCurrency === "TRY" && gl.ledgerLocked === false, `group ledger=${gl.ledgerCurrency} locked=${gl.ledgerLocked}`);
        }
      }
      const gUnset = await makeScope("group", "inh-unset", undefined);
      if (gUnset) {
        const a = await makeScope("activity", "inh-act-unset", undefined, gUnset.id);
        if (a) {
          const al = await readLedger(a);
          const gl = await readLedger(gUnset);
          check("(5) group-linked activity under an UNSET group stays unset", al.ledgerCurrency === null, `activity ledger=${al.ledgerCurrency}`);
          check("(5) unset group stays unset and unlocked", gl.ledgerCurrency === null && gl.ledgerLocked === false, `${gl.ledgerCurrency} locked=${gl.ledgerLocked}`);
        }
      }
      const gEur = await makeScope("group", "inh-explicit", "EUR");
      if (gEur) {
        const a = await makeScope("activity", "inh-act-explicit", "GBP", gEur.id);
        if (a) info("(5) group-linked activity with explicit GBP under an EUR group", `activity ledger=${(await readLedger(a)).ledgerCurrency} (adapter only sends ledgerCurrency for independent activities)`);
      }
      const ind = await makeScope("activity", "ind-gbp", "GBP");
      if (ind) {
        const al = await readLedger(ind);
        check("(5) independent activity with explicit GBP keeps GBP, unlocked", al.ledgerCurrency === "GBP" && al.ledgerLocked === false, `${al.ledgerCurrency} locked=${al.ledgerLocked}`);
      }
    });

    // 7: group-linked activity ledger decision (RAW probe; the adapter sends ledgerCurrency only for independent activities)
    {
      log.push({ step: "==== (7) group-linked activity ledger currency (raw)", result: "START" });
      const g = await makeScope("group", "linked", "EUR");
      if (g) {
        const day = addDaysToDay(today, 3);
        const tz = (await get(cl.org, "/api/v1/me/settings")).timezone as string;
        const why = (error: unknown) => `${detail(error)} ${error instanceof ApiHttpError ? JSON.stringify(error.details) : ""}`;
        const createLinked = async (label: string, ledgerCurrency?: string) => {
          const id = crypto.randomUUID();
          const body = { id, groupId: g.id, template: "GENERAL", title: `P07R ${label} ${suffix}`, location: null, timezone: tz, startsAt: `${day}T10:00:00.000Z`, endsAt: `${day}T18:00:00.000Z`, capacity: null, ...(ledgerCurrency ? { ledgerCurrency } : {}) };
          try {
            await raw(cl.org).request("post", "/api/v1/social-activities", { header: { "Idempotency-Key": key() }, body });
            return { kind: "activity", id } as ExpenseScope;
          } catch (error) {
            fail(`(7) raw create ${label}`, why(error));
            return undefined;
          }
        };
        const aUsd = await createLinked("linked-usd", "USD");
        const aInh = await createLinked("linked-inherit");
        if (aUsd) {
          const l = await readLedger(aUsd);
          check("(7) explicit ledgerCurrency USD on a group-linked activity is accepted and stored", l.ledgerCurrency === "USD" && l.ledgerLocked === false, `${l.ledgerCurrency} locked=${l.ledgerLocked}`);
        }
        if (aInh) {
          const l = await readLedger(aInh);
          check("(7) omitted ledgerCurrency inherits the group's EUR (copy, unlocked)", l.ledgerCurrency === "EUR" && l.ledgerLocked === false, `${l.ledgerCurrency} locked=${l.ledgerLocked}`);
        }
        await must("(7) group currency changed EUR -> TRY (no records yet)", async () => {
          await O.groups.access(g.id);
          await O.groups.updateSettings(g.id, { ledgerCurrency: "TRY" });
        });
        check("(7) group is TRY", (await readLedger(g)).ledgerCurrency === "TRY");
        if (aInh) check("(7) inherited activity stays EUR after the group changed", (await readLedger(aInh)).ledgerCurrency === "EUR");
        if (aUsd) check("(7) explicit USD activity stays USD after the group changed", (await readLedger(aUsd)).ledgerCurrency === "USD");
        await must("(7) group currency set back to EUR", async () => {
          await O.groups.access(g.id);
          await O.groups.updateSettings(g.id, { ledgerCurrency: "EUR" });
        });
        if (aUsd) {
          const expBody = (currency: string, amount: string) => ({ id: crypto.randomUUID(), title: "Probe", note: null, currency, amountMinor: amount, payerUserId: U.org.id, method: "EQUAL", incurredOn: today, shares: [{ userId: U.org.id }] });
          const actPath = "/api/v1/social-activities/{id}/expenses";
          let first: { id: string; revision: number } | undefined;
          try {
            const r = await raw(cl.org).request("post", actPath, { path: { id: aUsd.id }, header: { "Idempotency-Key": key() }, body: expBody("USD", "100") });
            first = { id: r.data.id, revision: r.data.revision };
            log.push({ step: "(7) USD expense on the USD activity is accepted", result: "PASS" });
          } catch (error) {
            fail("(7) USD expense on the USD activity", why(error));
          }
          if (first) {
            try {
              await raw(cl.org).request("post", "/api/v1/social-activities/{id}/expenses/{expenseId}/decisions/{action}", { path: { id: aUsd.id, expenseId: first.id, action: "approve" }, header: { "If-Match": `"${first.revision}"`, "Idempotency-Key": key() }, body: { note: null } });
              log.push({ step: "(7) org approves the activity's first expense", result: "PASS" });
            } catch (error) {
              fail("(7) approve the first expense", why(error));
            }
          }
          const lk = await readLedger(aUsd);
          check("(7) after its own first approved expense the activity ledger is USD and locked", lk.ledgerCurrency === "USD" && lk.ledgerLocked === true, `${lk.ledgerCurrency} locked=${lk.ledgerLocked}`);
          try {
            await raw(cl.org).request("patch", "/api/v1/social-activities/{id}", { path: { id: aUsd.id }, header: { "If-Match": `"${lk.revision}"`, "Idempotency-Key": key() }, body: { ledgerCurrency: "EUR" } });
            fail("(7) PATCH the locked activity's ledgerCurrency", "allowed");
          } catch (error) {
            check("(7) PATCH after the first record is 409 with LEDGER_CURRENCY_LOCKED on the wire", error instanceof ApiHttpError && error.status === 409 && onWire(error, "LEDGER_CURRENCY_LOCKED"), why(error));
            check("(7) the Client maps it to ledger key 'locked'", ledgerErrorKey(toSocialError(error)) === "locked");
          }
          try {
            await raw(cl.org).request("post", actPath, { path: { id: aUsd.id }, header: { "Idempotency-Key": key() }, body: expBody("EUR", "100") });
            fail("(7) EUR expense on the USD activity", "accepted");
          } catch (error) {
            check("(7) EUR expense on the USD activity is 422 LEDGER_CURRENCY_MISMATCH (reason in details)", error instanceof ApiHttpError && error.status === 422 && onWire(error, "LEDGER_CURRENCY_MISMATCH"), why(error));
            check("(7) the Client maps it to ledger key 'mismatch'", ledgerErrorKey(toSocialError(error)) === "mismatch");
          }
          const gl = await readLedger(g);
          check("(7) the group stays EUR and unlocked (activity records never touch it)", gl.ledgerCurrency === "EUR" && gl.ledgerLocked === false, `${gl.ledgerCurrency} locked=${gl.ledgerLocked}`);
          try {
            await raw(cl.org).request("post", "/api/v1/social-groups/{id}/expenses", { path: { id: g.id }, header: { "Idempotency-Key": key() }, body: expBody("USD", "100") });
            fail("(7) USD expense on the EUR group", "accepted");
          } catch (error) {
            check("(7) USD expense on the EUR group is 422 LEDGER_CURRENCY_MISMATCH (reason in details)", error instanceof ApiHttpError && error.status === 422 && onWire(error, "LEDGER_CURRENCY_MISMATCH"), why(error));
            check("(7) the Client maps it to ledger key 'mismatch'", ledgerErrorKey(toSocialError(error)) === "mismatch");
          }
        }
      }
    }

    // 6: messages
    for (const locale of ["en", "fa"] as const) {
      const flow = messages[locale].SocialFinanceFlow as unknown as Record<string, unknown>;
      const m = flow.ledger as Record<string, string>;
      const texts = [m.mismatch, m.locked, m.required];
      check(`(6) messages ${locale}: mismatch/locked/required exist`, texts.every((t) => typeof t === "string" && t.length > 10), texts.map((t) => String(t).length).join("/"));
      check(`(6) messages ${locale}: the three texts differ from each other and from hint / retry`, new Set([...texts, m.hint, String(flow.retry ?? "")]).size === 5);
    }
    check(
      "(6) Persian differs from English for mismatch/locked/required",
      (["mismatch", "locked", "required"] as const).every((k) => (messages.fa.SocialFinanceFlow.ledger as Record<string, string>)[k] !== (messages.en.SocialFinanceFlow.ledger as Record<string, string>)[k]),
    );

    for (const who of Object.keys(sessions) as Who[]) sessions[who].end();
    const counts = (p: string) => log.filter((l) => l.result.startsWith(p)).length;
    log.push({ step: "SUMMARY", result: `PASS=${counts("PASS")} FAIL=${counts("FAIL")} EXPECTED REFUSAL=${counts("EXPECTED")} INFO=${counts("INFO")}` });
    const report = log.map((l) => `${l.step}: ${l.result}`).join("\n");
    if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, `${new Date().toISOString()}\n${report}\n`, { flag: "a" });
    console.log(report);
    expect(failures).toEqual([]);
  });
});
