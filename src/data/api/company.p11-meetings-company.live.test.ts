import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { newIdempotencyKey } from "@/api/client";
import { createApiCompanyRepository } from "./api-company-repository";
import { createApiMessaging } from "./api-messaging-repository";
import { liveConfigured, liveSession } from "./live-support";

/*
 * P11 item C: Company creation + Company channel creation (SH-6) on the fresh acceptance DB (catalog v2, COMPANY retention seeded).
 * Accounts: P11_ACCOUNTS = { accounts: [A company owner, B (unused), C outsider, D member, F member] }.
 * The refusal SHARED_RETENTION_UNAVAILABLE (no COMPANY retention row) is NOT testable here (nothing is deleted): only the success is noted.
 * Lines: PASS / FAIL / INFO. Report: LIVE_REPORT.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const statusLog: string[] = [];
function pacedFetch(real: typeof fetch): typeof fetch {
  let queue: Promise<unknown> = Promise.resolve();
  return (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const run = async () => {
      if (url.includes("/api/v1/auth/sign-in")) await sleep(4_000);
      let response = await real(input, init);
      if (response.status === 429) {
        await sleep(Number(response.headers.get("Retry-After") ?? "10") * 1000 + 2_000);
        response = await real(input, init);
      }
      const method = init?.method ?? "GET";
      const path = url.replace(/^https?:\/\/[^/]+/, "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => id.slice(0, 8));
      if (method === "POST" && /\/api\/v1\/(companies|conversations)(\/[0-9a-f]{8})?(\/invitations)?$/.test(path)) statusLog.push(`POST ${path} -> HTTP ${response.status}`);
      return response;
    };
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  };
}

const lines: string[] = [];
const say = (tag: string, text: string) => lines.push(`${tag.padEnd(5)} ${text}`);
const reasonOf = (error: unknown) => {
  if (!error) return "none";
  const e = error as { kind?: string; reason?: string; code?: string; status?: number; details?: { code?: string }[] };
  return [e.kind ?? e.code, e.status ? `HTTP ${e.status}` : undefined, e.reason, e.details?.map((d) => d.code).join("+")].filter(Boolean).join("/") || String(error);
};
async function ok<T>(step: string, run: () => Promise<T>, info?: (value: T) => string): Promise<T | undefined> {
  try {
    const value = await run();
    say("PASS", `${step}${info ? ` — ${info(value)}` : ""}`);
    return value;
  } catch (error) {
    say("FAIL", `${step} — ${reasonOf(error)} ${(error as Error).message}`);
    return undefined;
  }
}
const check = (step: string, condition: boolean, detail = "") => say(condition ? "PASS" : "FAIL", `${step}${detail ? ` — ${detail}` : ""}`);
const outcome = (run: () => Promise<unknown>) => run().then(() => "ok", (error: unknown) => reasonOf(error));
const isRefusal = (value: string) => /403|404|forbidden|not-found|not-admitted/.test(value);

type Account = { email: string; password: string; name: string };
const accounts = process.env.P11_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P11_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
type Json = Record<string, unknown>;
type Raw = { request: (method: string, path: string, options?: unknown) => Promise<{ data: Json; etag?: string }> };
const rawOf = (client: ApiClient) => client as unknown as Raw;
async function who(client: ApiClient) {
  const { data } = await rawOf(client).request("get", "/api/v1/auth/get-session");
  return (data.user as { id: string }).id;
}
async function attempt(run: () => Promise<{ data: Json }>): Promise<{ outcome: string; status?: number; code?: string; data?: Json }> {
  try {
    const { data } = await run();
    return { outcome: "ok", data };
  } catch (error) {
    const e = error as { status?: number; details?: { code?: string }[] };
    return { outcome: "refused", status: e.status, code: e.details?.map((d) => d.code).join("+") ?? "" };
  }
}
const st = (r: { outcome: string; status?: number; code?: string }) => (r.outcome === "ok" ? "OK" : `HTTP ${r.status} ${r.code}`);

describe.skipIf(!liveConfigured || !accounts || accounts.length < 5)("P11 C: Company + Company channel creation (live, fresh DB, catalog v2)", () => {
  it("journey", { timeout: 900_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, , accC, accD, accF] = accounts! as [Account, Account, Account, Account, Account];
    const A = await liveSession(login(accA));
    const C = await liveSession(login(accC));
    const D = await liveSession(login(accD));
    const F = await liveSession(login(accF));
    const make = async (session: { client: ApiClient }, account: Account) => createApiMessaging(session.client, { id: await who(session.client), name: account.name });
    const [mA, mC, mD, mF] = [await make(A, accA), await make(C, accC), await make(D, accD), await make(F, accF)];
    const sh = (repo: typeof mA) => {
      if (!repo.shared) throw new Error("no shared repository");
      return repo.shared;
    };
    const stamp = `p11c-${Date.now().toString(36).slice(-5)}`;
    const company = createApiCompanyRepository(A.client);
    const rawA = rawOf(A.client);
    let companyId: string | undefined;

    try {
      const catalog = await rawA.request("get", "/api/v1/retention-policies", { query: { context: "COMPANY" } });
      const policies = (catalog.data.items as { version: string; approvalReference?: string; applicableContexts: string[] }[]).filter((p) => p.applicableContexts.includes("COMPANY"));
      say("INFO", `COMPANY retention catalog: ${policies.map((p) => p.version).join(", ")}`);
      check("catalog serves the v2 COMPANY policy", policies.some((p) => p.version === "mp-rpc-v2.0-company"));

      const created = await ok("A creates a Company through the adapter (catalog policy -> POST /companies -> settings -> departments)", () => company.create({ name: `${stamp} Co`, legalName: `${stamp} Co LLC`, currency: "toman", fiscalStartMonth: 1, departments: ["Ops"] }), (c) => `${c.id} role ${c.role}`);
      if (!created) throw new Error("company not created");
      companyId = created.id;
      check("creator is the Company owner", created.role === "owner", created.role);
      check("POST /companies answered 201", statusLog.some((line) => /POST \/api\/v1\/companies -> HTTP 201/.test(line)), statusLog.filter((l) => l.includes("/companies")).join("; "));
      const listed = (await company.list()).companies.filter((entry) => entry.id === companyId);
      check("Company appears once in the owner's list", listed.length === 1);
      const row = (await rawA.request("get", "/api/v1/companies/{id}", { path: { id: companyId } })).data as { spaceId: string; state: string; title: string };
      say("INFO", `GET /companies/{id}: spaceId ${row.spaceId} state ${row.state}`);
      const retention = await attempt(() => rawA.request("get", "/api/v1/spaces/{spaceId}/retention", { path: { spaceId: row.spaceId } }));
      const policy = (retention.data?.policy as { version?: string; applicableContexts?: string[] } | undefined);
      check("retention policy recorded for the Company space = mp-rpc-v2.0-company (GET /spaces/{spaceId}/retention)", retention.outcome === "ok" && policy?.version === "mp-rpc-v2.0-company" && retention.data?.kind === "COMPANY", `${st(retention)} ${JSON.stringify(retention.data ?? {}).slice(0, 360)}`);
      const replayKey = statusLog.length;
      void replayKey;

      // staff: D and F join as members
      const departments = await company.departments(companyId);
      const dept = departments[0];
      check("department 'Ops' exists", dept?.name === "Ops", departments.map((d) => d.name).join(","));
      for (const [account, session] of [[accD, D], [accF, F]] as const) {
        await ok(`A invites ${account.name} as MEMBER`, () => company.invite(companyId!, { email: account.email, role: "member", departmentId: "", position: "", supervisorId: null }));
        const theirs = createApiCompanyRepository(session.client);
        const offer = (await theirs.invitations()).find((entry) => (entry as { companyId?: string }).companyId === companyId) ?? (await theirs.invitations())[0];
        if (offer) await ok(`${account.name} accepts the Company invitation`, () => theirs.acceptInvitation(offer.id));
        else say("FAIL", `${account.name} has no Company invitation`);
      }

      const csource = { kind: "company" as const, workspaceId: companyId };
      const wsA = await ok("owner A: sh6.workspace(company)", () => sh(mA).sh6.workspace(csource), (w) => `canCreate ${w.canCreate}, roster ${w.roster.length}`);
      check("owner A canCreate=true; roster lists D and F", wsA?.canCreate === true && Boolean(wsA?.roster.find((p) => p.name === accD.name)) && Boolean(wsA?.roster.find((p) => p.name === accF.name)));
      const wsF = await sh(mF).sh6.workspace(csource).then((w) => `canCreate ${w.canCreate}, roster ${w.roster.length}`, (e: unknown) => `refused ${reasonOf(e)}`);
      say("INFO", `member F workspace -> ${wsF}`);
      const wsC = await sh(mC).sh6.workspace(csource).then((w) => `canCreate ${w.canCreate}, roster ${w.roster.length}`, (e: unknown) => `refused ${reasonOf(e)}`);
      say("INFO", `outsider C workspace -> ${wsC}`);

      // channel create
      const fActor = wsA?.roster.find((p) => p.name === accF.name)?.actorId;
      const dActor = wsA?.roster.find((p) => p.name === accD.name)?.actorId;
      const opId = crypto.randomUUID();
      const channel = await ok("owner A creates a COMPANY channel with F on the roster (POST /conversations kind COMPANY)", () => sh(mA).sh6.createChannel({ source: csource, title: `${stamp} company channel`, actorIds: fActor ? [fActor] : [], clientOpId: opId }), (c) => `${c.id} invited ${c.invited}`);
      if (!channel) throw new Error("channel not created");
      check("channel POST answered 201", statusLog.some((l) => /POST \/api\/v1\/conversations -> HTTP 201/.test(l)), statusLog.filter((l) => l.includes("/conversations")).join("; "));
      const replay = await sh(mA).sh6.createChannel({ source: csource, title: `${stamp} company channel`, actorIds: fActor ? [fActor] : [], clientOpId: opId }).then((c) => c.id, (e: unknown) => `err ${reasonOf(e)}`);
      check("same client operation replays: same channel id, no second channel", replay === channel.id, replay);
      const conv = (await rawA.request("get", "/api/v1/conversations/{id}", { path: { id: channel.id } })).data as { kind: string; sourceId: string | null; title: string | null; writable: boolean };
      check("channel is kind COMPANY, sourceId = Company id, writable for the creator", conv.kind === "COMPANY" && conv.sourceId === companyId && conv.writable === true, JSON.stringify(conv));
      const fInvites = await mF.conversations.invitations().then((rows) => rows.filter((r) => r.conversationId === channel.id).length, () => -1);
      check("F has exactly one invitation to the channel (nobody is added silently)", fInvites === 1, `${fInvites}`);
      const dInvitesBefore = await mD.conversations.invitations().then((rows) => rows.filter((r) => r.conversationId === channel.id).length, () => -1);
      check("D (not on the roster list of the create) has none yet", dInvitesBefore === 0, `${dInvitesBefore}`);

      // roster invitation (POST /conversations/{id}/invitations)
      const invitable = await ok("sh6.invitable(channel): D is a candidate, 1 pending", () => sh(mA).sh6.invitable(channel.id, csource), (i) => `${i.candidates.length} candidate(s), pending ${i.pending}`);
      check("D is offered as a candidate", Boolean(invitable?.candidates.find((p) => p.actorId === dActor)));
      const inv = await ok("owner A invites D to the channel (POST /conversations/{id}/invitations actorId)", () => sh(mA).sh6.invite(channel.id, dActor!), (i) => `${i.id} ${i.state}`);
      check("roster invitation answered 201", statusLog.some((l) => /POST \/api\/v1\/conversations\/[0-9a-f]{8}\/invitations -> HTTP 201/.test(l)), statusLog.filter((l) => l.endsWith("/invitations -> HTTP 201") || l.includes("/invitations")).join("; "));
      const again = await sh(mA).sh6.invite(channel.id, dActor!).then((i) => `${i.state}`, (e: unknown) => reasonOf(e));
      say("INFO", `second invite of D (same client slot) -> ${again}`);
      check("D received exactly one invitation", (await mD.conversations.invitations().then((rows) => rows.filter((r) => r.conversationId === channel.id).length, () => -1)) === 1);
      void inv;

      // acceptance + messaging path
      const accept = async (m: typeof mA, label: string) => {
        const offer = (await m.conversations.invitations()).find((entry) => entry.conversationId === channel.id);
        if (!offer) throw new Error("no offer");
        await ok(`${label} accepts the channel invitation`, () => m.conversations.respondInvitation(offer, true));
      };
      await accept(mF, "F");
      await accept(mD, "D");
      await ok("F sends a message in the channel", () => mF.messages.send(channel.id, { clientOpId: crypto.randomUUID(), body: `${stamp} hello` }), (m) => m.id);
      const people = await mA.conversations.participants(channel.id);
      check("channel has 3 participants (A, F, D)", people.length === 3, `${people.length}`);

      // permissions
      const fCreate = await outcome(() => sh(mF).sh6.createChannel({ source: csource, title: `${stamp} member channel`, actorIds: [], clientOpId: crypto.randomUUID() }));
      check("Company member F cannot create a channel (refused)", isRefusal(fCreate), fCreate);
      const dCreate = await outcome(() => sh(mD).sh6.createChannel({ source: csource, title: `${stamp} member2 channel`, actorIds: [], clientOpId: crypto.randomUUID() }));
      check("Company member D cannot create a channel (refused)", isRefusal(dCreate), dCreate);
      const cCreate = await outcome(() => sh(mC).sh6.createChannel({ source: csource, title: `${stamp} outsider channel`, actorIds: [], clientOpId: crypto.randomUUID() }));
      check("outsider C cannot create a channel (refused)", isRefusal(cCreate), cCreate);
      const rawF = await attempt(() => rawOf(F.client).request("post", "/api/v1/conversations", { header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: crypto.randomUUID(), kind: "COMPANY", title: `${stamp} raw member`, sourceId: companyId, participants: [], participantActorIds: [] } }));
      check("raw POST /conversations COMPANY by member F refused by the server", rawF.outcome === "refused" && (rawF.status === 403 || rawF.status === 404), st(rawF));
      const rawC = await attempt(() => rawOf(C.client).request("post", "/api/v1/conversations", { header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: crypto.randomUUID(), kind: "COMPANY", title: `${stamp} raw outsider`, sourceId: companyId, participants: [], participantActorIds: [] } }));
      check("raw POST /conversations COMPANY by outsider C refused by the server", rawC.outcome === "refused" && (rawC.status === 403 || rawC.status === 404), st(rawC));
      const fInvite = await outcome(() => sh(mF).sh6.invite(channel.id, dActor!));
      say("INFO", `non-admin member F invites into the channel -> ${fInvite}`);
      const cOpen = await mC.conversations.get(channel.id).then((r) => ((r as { access?: string }).access === "not-found" ? "refused access=not-found" : "opened"), (e: unknown) => `refused ${reasonOf(e)}`);
      check("outsider C cannot open the channel (adapter get)", cOpen.startsWith("refused"), cOpen);
      const cRawGet = await attempt(() => rawOf(C.client).request("get", "/api/v1/conversations/{id}", { path: { id: channel.id } }));
      check("outsider C raw GET /conversations/{id} refused", cRawGet.outcome === "refused" && (cRawGet.status === 403 || cRawGet.status === 404), st(cRawGet));
      const cRawMsgs = await attempt(() => rawOf(C.client).request("get", "/api/v1/conversations/{id}/messages", { path: { id: channel.id }, query: { limit: 5 } }));
      check("outsider C raw GET messages refused", cRawMsgs.outcome === "refused" && (cRawMsgs.status === 403 || cRawMsgs.status === 404), st(cRawMsgs));
      const bad = await outcome(() => sh(mA).sh6.createChannel({ source: csource, title: `${stamp} bad roster`, actorIds: [crypto.randomUUID()], clientOpId: crypto.randomUUID() }));
      say("INFO", `owner A with an actor id outside the roster -> ${bad}`);
      const retention2 = await attempt(() => rawOf(F.client).request("get", "/api/v1/spaces/{spaceId}/retention", { path: { spaceId: row.spaceId } }));
      say("INFO", `member F reads the Company space retention -> ${st(retention2)}`);
      const retention3 = await attempt(() => rawOf(C.client).request("get", "/api/v1/spaces/{spaceId}/retention", { path: { spaceId: row.spaceId } }));
      check("outsider C cannot read the Company space retention", retention3.outcome === "refused", st(retention3));
      say("INFO", "SHARED_RETENTION_UNAVAILABLE (no COMPANY retention row) is NOT testable here (no rows deleted); the success path above exercised the seeded v2 COMPANY row.");
      say("INFO", `ids: company ${companyId} space ${row.spaceId} channel ${channel.id}`);
      say("INFO", `create POST status log:\n  ${statusLog.join("\n  ")}`);
    } finally {
      if (companyId)
        await company.archive(companyId).then(
          (s) => say("INFO", `cleanup: Company archived (${s.lifecycle})`),
          (e: unknown) => say("INFO", `cleanup: Company archive failed ${reasonOf(e)}`),
        );
      const report = `P11 C COMPANY + CHANNEL\n${lines.join("\n")}\n`;
      console.log(report);
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report, "utf8");
      for (const session of [A, C, D, F]) session.end();
      vi.unstubAllGlobals();
    }
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([]);
  });
});
