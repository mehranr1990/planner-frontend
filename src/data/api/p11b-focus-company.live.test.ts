/* eslint-disable @typescript-eslint/no-explicit-any -- live harness: raw JSON bodies are deliberately untyped (same practice as the other *.live.test.ts files). */
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, it } from "vitest";
import { createApiClient, type ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { flushPending } from "@/features/focus/focus-pending";
import { pendingStore, type PendingFocusEntry } from "@/features/focus/focus-store";
import { createApiFocus } from "./api-focus";
import { createApiCompanyRepository } from "./api-company-repository";

/*
 * P11B live checks against the LOCAL isolated Backend (never production), run one PART at a time:
 *   P11B_PART=focus    A. Focus durable clientOperationId (lost response, expired key, edit, void, concurrency, reload, legacy, 400, 2nd user)
 *   P11B_PART=company  B. Company KPI under a retention hold + context Policy (stale If-Match, roles, replace-all)
 * Env: API_LIVE_ORIGIN API_LIVE_TRUSTED_ORIGIN P11B_ACCOUNTS=<json file {accounts:[{email,password,name}...]}> P11B_REPORT=<file>
 *   focus  : accounts[0], accounts[1] (two independent users)
 *   company: accounts [owner, admin, member, manager] + P11B_COMPANY_ID? (created by the test when absent) and P11B_HOLD_SCRIPT=<mf_hold.cjs>
 */
const ORIGIN = process.env.API_LIVE_ORIGIN ?? "";
const TRUSTED = process.env.API_LIVE_TRUSTED_ORIGIN ?? "";
const PART = process.env.P11B_PART ?? "";
type Account = { email: string; password: string; name?: string };
const accounts = process.env.P11B_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P11B_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : [];
const configured = Boolean(ORIGIN && TRUSTED && accounts.length >= 2);

const lines: string[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (tag: string, text: string) => {
  lines.push(`${tag.padEnd(5)} ${text}`);
  if (process.env.P11B_REPORT) writeFileSync(`${process.env.P11B_REPORT}.partial`, lines.join("\n"));
};
const check = (step: string, ok: boolean, detail = "") => say(ok ? "PASS" : "FAIL", `${step}${detail ? ` | ${detail}` : ""}`);

type Res = { status: number; json: any; headers: Headers };
/** A cookie-jar session whose raw HTTP and Client ApiClient share the same fetch (and session). `mode` simulates a lost request/response on time-entry POSTs. */
function session() {
  const cookies = new Map<string, string>();
  const state = { mode: "pass" as "pass" | "drop-before" | "drop-after", posts: [] as { key: string | null; body: any; status: number | "dropped" }[] };
  const fetchImpl: typeof fetch = async (input, init = {}) => {
    const headers: Record<string, string> = Object.fromEntries(new Headers(init.headers));
    headers.Origin = TRUSTED;
    if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const url = String(input instanceof Request ? input.url : input);
    const isEntryPost = /\/api\/v1\/time-entries$/.test(url) && (init.method ?? "GET").toUpperCase() === "POST";
    const key = headers["idempotency-key"] ?? null;
    let body: any = null;
    try {
      body = init.body ? JSON.parse(String(init.body)) : null;
    } catch {
      /* not json */
    }
    if (isEntryPost && state.mode === "drop-before") {
      state.posts.push({ key, body, status: "dropped" });
      throw new TypeError("fetch failed (simulated: request never sent)");
    }
    let response: Response;
    for (let attempt = 0; ; attempt++) {
      response = await fetch(input, { ...init, headers });
      if (response.status !== 429 || attempt >= 6) break;
      await sleep(Number(response.headers.get("Retry-After") ?? "10") * 1000 + 1500);
    }
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const index = pair!.indexOf("=");
      cookies.set(pair!.slice(0, index).trim(), pair!.slice(index + 1));
    }
    if (isEntryPost) state.posts.push({ key, body, status: state.mode === "drop-after" ? "dropped" : response.status });
    if (isEntryPost && state.mode === "drop-after") throw new TypeError("fetch failed (simulated: response lost after the server handled it)");
    return response;
  };
  const client: ApiClient = createApiClient({ origin: ORIGIN, fetch: fetchImpl });
  const raw = async (method: string, path: string, opts: { json?: unknown; bytes?: Uint8Array; headers?: Record<string, string>; idem?: string | false } = {}): Promise<Res> => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.json !== undefined) headers["Content-Type"] = "application/json";
    if (opts.bytes) headers["Content-Type"] = "application/octet-stream";
    if (method !== "GET" && opts.idem !== false) headers["Idempotency-Key"] = opts.idem ?? crypto.randomUUID();
    // raw calls must not be affected by the simulated drops
    const saved = state.mode;
    state.mode = "pass";
    try {
      let response = await fetchImpl(ORIGIN + path, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.bytes ? (opts.bytes as unknown as BodyInit) : undefined });
      for (let attempt = 0; method === "GET" && response.status >= 500 && attempt < 6; attempt++) {
        await sleep(8000);
        response = await fetchImpl(ORIGIN + path, { method, headers, body: undefined });
      }
      const text = await response.text();
      let json: any = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = text;
      }
      return { status: response.status, json, headers: response.headers };
    } finally {
      state.mode = saved;
    }
  };
  const signIn = async (account: Account, attempt = 0): Promise<void> => {
    const r = await raw("POST", "/api/v1/auth/sign-in/email", { json: { email: account.email, password: account.password }, idem: false });
    if (r.status >= 500 && attempt < 8) { await sleep(10_000); return signIn(account, attempt + 1); }
    if (r.status !== 200) throw new Error(`sign-in ${account.email} -> ${r.status}`);
  };
  return { client, raw, state, signIn };
}

const ENTRY = "/api/v1/time-entries";
const revTag = (revision: number) => `"${revision}"`;

async function listAll(s: ReturnType<typeof session>, query = "state=RECORDED"): Promise<any[]> {
  const items: any[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 30; page++) {
    const r = await s.raw("GET", `${ENTRY}?limit=100&${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    items.push(...(r.json?.items ?? []));
    cursor = r.json?.nextCursor ?? null;
    if (!cursor) break;
  }
  return items.filter((item) => item.current !== false);
}

describe.skipIf(!configured || PART !== "focus")("P11B A. Focus durable clientOperationId", () => {
  it("covers the 9 scenarios", { timeout: 900_000 }, async () => {
    try {
      const s = session();
      await s.signIn(accounts[0]!);
      const focus = createApiFocus(s.client);
      localStorage.clear();
      pendingStore.reset();
      const base = Date.now() - 3 * 86400_000;
      let slot = 0;
      const nextEntry = (durable = true): PendingFocusEntry => {
        const endAt = base + slot++ * 2 * 3600_000;
        return { opId: crypto.randomUUID(), day: new Date(endAt).toISOString().slice(0, 10), endAt, ms: 25 * 60_000, timezone: "Asia/Tehran", cycle: 1, attempts: 0, ...(durable ? { durable: true } : {}) };
      };
      const times = (e: PendingFocusEntry) => ({ startAt: new Date(e.endAt - e.ms).toISOString(), endAt: new Date(e.endAt).toISOString() });
      const matching = async (e: PendingFocusEntry, state = "RECORDED") => (await listAll(s, `state=${state}`)).filter((i) => Date.parse(i.startAt) === e.endAt - e.ms && Date.parse(i.endAt) === e.endAt);
      const total = async () => (await listAll(s)).length;
      const send = (entry: PendingFocusEntry, options?: { reconcile: boolean }) =>
        focus.recordFocusSessions!(entry.day, { count: 1, cycle: entry.cycle, spans: [{ endAt: entry.endAt, ms: entry.ms, opId: entry.opId, timezone: entry.timezone, ...(entry.durable ? { durable: true } : {}), reconcile: options?.reconcile }] });
      const body = (e: PendingFocusEntry, cid?: string) => ({ ...times(e), timezone: e.timezone, ...(cid !== undefined ? { clientOperationId: cid } : {}) });
      const post = (e: PendingFocusEntry, cid: string | undefined, key: string | false, sess = s) => sess.raw("POST", ENTRY, { json: body(e, cid), idem: key });

      // (1) lost response then retry (Client adapter)
      {
        const e = nextEntry();
        pendingStore.add([e]);
        s.state.mode = "drop-after";
        const first = await flushPending(send);
        check("1 lost response: first attempt reported failed, kept in queue", first.failed === 1 && pendingStore.get().length === 1, JSON.stringify(first));
        check("1 the server DID store the entry", (await matching(e)).length === 1);
        s.state.mode = "pass";
        const before = s.state.posts.length;
        const second = await flushPending(send, { force: true });
        check("1 retry: sent=1, queue cleared", second.sent === 1 && pendingStore.get().length === 0, JSON.stringify(second));
        const retryPosts = s.state.posts.slice(before);
        check("1 retry POST carried clientOperationId + Idempotency-Key = persisted opId", retryPosts.length === 1 && retryPosts[0]!.key === e.opId && retryPosts[0]!.body?.clientOperationId === e.opId, JSON.stringify(retryPosts.map((p) => ({ status: p.status, key: p.key === e.opId }))));
        check("1 still exactly one entry", (await matching(e)).length === 1);
      }

      // (2) different Idempotency-Key, same clientOperationId (expired-key simulation)
      {
        const e = nextEntry();
        const a = await post(e, e.opId, crypto.randomUUID());
        const n0 = await total();
        const b = await post(e, e.opId, crypto.randomUUID());
        const c = await post(e, e.opId, crypto.randomUUID());
        check("2 first POST created (2xx)", a.status < 300 && Boolean(a.json?.id), `status=${a.status}`);
        check("2 fresh-key retries return the SAME entry", b.status < 300 && b.json?.id === a.json?.id && c.json?.id === a.json?.id, `status=${b.status}/${c.status} sameId=${b.json?.id === a.json?.id}`);
        check("2 entry count unchanged", (await total()) === n0 && (await matching(e)).length === 1, `n=${n0}`);
        say("INFO", `2 statuses first=${a.status} replay(fresh key)=${b.status} idem-replayed-header=${b.headers.get("idempotent-replayed") ?? b.headers.get("idempotency-replayed") ?? "-"}`);
      }

      // (3) server-side edit then retry -> edited entry returned, not overwritten
      {
        const e = nextEntry();
        const created = await post(e, e.opId, e.opId);
        const id = created.json.id as string;
        const editedStart = new Date(e.endAt - e.ms - 600_000).toISOString();
        const editedEnd = new Date(e.endAt - 300_000).toISOString();
        const patched = await s.raw("PATCH", `${ENTRY}/${id}`, { headers: { "If-Match": revTag(created.json.revision) }, json: { startAt: editedStart, endAt: editedEnd } });
        check("3 server-side PATCH of start/end accepted", patched.status === 200 && patched.json?.startAt === editedStart, `status=${patched.status}`);
        const n0 = await total();
        for (const [label, key] of [["same key", e.opId], ["fresh key", crypto.randomUUID()]] as const) {
          const r = await post(e, e.opId, key);
          check(`3 retry (${label}) -> the EDITED entry, not overwritten`, r.status < 300 && r.json?.id === id && r.json?.startAt === editedStart && r.json?.endAt === editedEnd && r.json?.state === "RECORDED", `status=${r.status} id=${r.json?.id === id} start=${r.json?.startAt === editedStart} rev=${r.json?.revision}`);
        }
        check("3 no duplicate: nothing at the original instants, count unchanged", (await matching(e)).length === 0 && (await total()) === n0, `n=${n0}`);
        // through the Client queue
        const e2 = nextEntry();
        pendingStore.add([e2]);
        s.state.mode = "drop-after";
        await flushPending(send);
        s.state.mode = "pass";
        const stored = (await matching(e2))[0];
        await s.raw("PATCH", `${ENTRY}/${stored.id}`, { headers: { "If-Match": revTag(stored.revision) }, json: { endAt: new Date(e2.endAt - 120_000).toISOString() } });
        const n1 = await total();
        const flushed = await flushPending(send, { force: true });
        check("3 Client queue: retry after a server edit sends/clears, no duplicate", flushed.sent === 1 && pendingStore.get().length === 0 && (await total()) === n1 && (await matching(e2)).length === 0, `${JSON.stringify(flushed)} n=${n1}`);
      }

      // (4) intentional deletion, then retry -> never recreated
      {
        const e = nextEntry();
        const created = await post(e, e.opId, e.opId);
        const id = created.json.id as string;
        const del = await s.raw("DELETE", `${ENTRY}/${id}`, { headers: { "If-Match": revTag(created.json.revision) } });
        check("4 DELETE accepted -> VOID", del.status < 300 && del.json?.state === "VOID", `status=${del.status}`);
        const n0 = await total();
        for (const [label, key] of [["same key", e.opId], ["fresh key", crypto.randomUUID()]] as const) {
          const r = await post(e, e.opId, key);
          check(`4 retry (${label}) after DELETE: state VOID, not recreated`, r.status < 300 && r.json?.state === "VOID" && r.json?.id === id, `status=${r.status} state=${r.json?.state}`);
        }
        check("4 RECORDED count unchanged", (await total()) === n0 && (await matching(e)).length === 0, `n=${n0}`);
        // PATCH void variant
        const e3 = nextEntry();
        const c3 = await post(e3, e3.opId, e3.opId);
        const v = await s.raw("PATCH", `${ENTRY}/${c3.json.id}`, { headers: { "If-Match": revTag(c3.json.revision) }, json: { void: true } });
        const r3 = await post(e3, e3.opId, crypto.randomUUID());
        check("4 PATCH void then retry (fresh key): VOID, not recreated", v.status === 200 && r3.status < 300 && r3.json?.state === "VOID" && (await matching(e3)).length === 0, `patch=${v.status} retry=${r3.status} state=${r3.json?.state}`);
        // Client queue
        const e2 = nextEntry();
        pendingStore.add([e2]);
        s.state.mode = "drop-after";
        await flushPending(send);
        s.state.mode = "pass";
        const stored = (await matching(e2))[0];
        await s.raw("DELETE", `${ENTRY}/${stored.id}`, { headers: { "If-Match": revTag(stored.revision) } });
        const n1 = await total();
        const flushed = await flushPending(send, { force: true });
        check("4 Client queue: retry after intentional deletion clears the entry, nothing recreated", flushed.sent === 1 && flushed.failed === 0 && pendingStore.get().length === 0 && (await total()) === n1 && (await matching(e2)).length === 0, `${JSON.stringify(flushed)} n=${n1}`);
      }

      // (5) 5 concurrent submissions, mixed keys
      {
        const e = nextEntry();
        const sharedKey = crypto.randomUUID();
        const keys = [sharedKey, sharedKey, crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
        const results = await Promise.all(keys.map((key) => post(e, e.opId, key)));
        const ids = new Set(results.filter((r) => r.status < 300).map((r) => r.json?.id));
        check("5 concurrent: exactly one entry stored", (await matching(e)).length === 1, `statuses=${results.map((r) => r.status).join(",")} distinctIds=${ids.size}`);
        check("5 concurrent: every 2xx answer names the same entry", ids.size === 1, `statuses=${results.map((r) => r.status).join(",")}`);
        const failedOnes = results.filter((r) => r.status >= 300);
        say("INFO", `5 non-2xx concurrent answers: ${failedOnes.map((r) => `${r.status}/${r.json?.code ?? r.json?.error ?? ""}`).join(" ") || "none"}`);
      }

      // (6) reload: persisted queue entry (localStorage) retried without duplicate
      {
        const e = nextEntry();
        pendingStore.add([e]);
        s.state.mode = "drop-after";
        await flushPending(send);
        const persisted = localStorage.getItem("mp-focus-pending-entries");
        check("6 queue entry persisted in localStorage mp-focus-pending-entries (durable marker kept)", Boolean(persisted?.includes(e.opId)) && Boolean(persisted?.includes('"durable":true')), String(persisted).slice(0, 80));
        pendingStore.reset(); // "reload": cache forgotten, next read comes from storage
        s.state.mode = "pass";
        check("6 after reload the queue still holds it", pendingStore.get().some((x) => x.opId === e.opId));
        const n0 = await total();
        const flushed = await flushPending(send, { force: true });
        check("6 retried after reload: sent, queue cleared, no duplicate", flushed.sent === 1 && pendingStore.get().length === 0 && (await matching(e)).length === 1 && (await total()) === n0, JSON.stringify(flushed));
      }

      // (7) legacy client (no clientOperationId)
      {
        const e = nextEntry(false);
        const k = crypto.randomUUID();
        const a = await post(e, undefined, k);
        const same = await post(e, undefined, k);
        check("7 legacy same key replays the same entry", a.status < 300 && same.json?.id === a.json?.id && (await matching(e)).length === 1, `status=${a.status}/${same.status}`);
        const other = await post(e, undefined, crypto.randomUUID());
        check("7 legacy different key creates a second entry (documented old behaviour)", other.status < 300 && other.json?.id !== a.json?.id && (await matching(e)).length === 2, `status=${other.status} count=${(await matching(e)).length}`);
      }

      // (8) invalid id format
      {
        const e = nextEntry();
        for (const bad of ["short", "has space in it", "bad/slash/chars", "x".repeat(129), "emoji-\u{1F600}-id", ""]) {
          const r = await post(e, bad, crypto.randomUUID());
          check(`8 invalid clientOperationId (${JSON.stringify(bad).slice(0, 24)}) -> 400`, r.status === 400, `status=${r.status}`);
        }
        check("8 nothing stored by invalid requests", (await matching(e)).length === 0);
      }

      // (9) a second user with the same id is independent
      {
        const e = nextEntry();
        const a = await post(e, e.opId, crypto.randomUUID());
        const s2 = session();
        await s2.signIn(accounts[1]!);
        const b = await post(e, e.opId, crypto.randomUUID(), s2);
        check("9 second user, same clientOperationId: own new entry", a.status < 300 && b.status < 300 && b.json?.id !== a.json?.id && b.json?.createdByUserId !== a.json?.createdByUserId, `status=${b.status} differentId=${b.json?.id !== a.json?.id}`);
        const own2 = (await listAll(s2)).filter((i) => Date.parse(i.startAt) === e.endAt - e.ms);
        check("9 each user sees only their own entry", own2.length === 1 && (await matching(e)).length === 1 && own2[0].id === b.json.id);
      }
    } catch (error) {
      check("focus part aborted", false, error instanceof ApiHttpError ? `HTTP ${error.status} ${String(error.code)}` : String(error));
    }
  });
  it("report", () => {
    const fails = lines.filter((l) => l.startsWith("FAIL")).length;
    const text = `${lines.join("\n")}\nFAILURES: ${fails}\n`;
    if (process.env.P11B_REPORT) writeFileSync(process.env.P11B_REPORT, text);
    console.log(text);
  });
});

// ------------------------------------------------------------------------------------------------------------------------------
// B. Company KPI under a retention hold + context Policy.
// ------------------------------------------------------------------------------------------------------------------------------
const HOLD_SCRIPT = process.env.P11B_HOLD_SCRIPT ?? "";
describe.skipIf(!configured || PART !== "company" || accounts.length < 4 || !HOLD_SCRIPT)("P11B B. Company KPI under a retention hold, and context Policy", () => {
  it("journey", { timeout: 1_500_000 }, async () => {
    let cidForRelease = "";
    let originalVersion = "";
    const release = () => {
      if (!cidForRelease || !originalVersion) return;
      say("INFO", `hold release: ${execFileSync("node", [HOLD_SCRIPT, cidForRelease, "release", originalVersion], { encoding: "utf8" }).trim()}`);
      originalVersion = "";
    };
    try {
      const names = ["owner", "admin", "member", "manager"] as const;
      type Who = (typeof names)[number];
      const S = {} as Record<Who, ReturnType<typeof session>>;
      for (const [index, name] of names.entries()) {
        S[name] = session();
        await S[name].signIn(accounts[index]!);
        await sleep(1500);
      }
      const repo = (who: Who) => createApiCompanyRepository(S[who].client) as any;
      const stamp = Date.now().toString(36).slice(-5);
      const company: any = await again(() => repo("owner").create({ name: `P11B ${stamp}`, legalName: `P11B ${stamp} LLC`, currency: "toman", fiscalStartMonth: 1, departments: ["Ops"] }));
      const cid = company.id as string;
      const ops = ((await again(() => repo("owner").departments(cid))) as { id: string; name: string }[]).find((d) => d.name === "Ops")!;
      const join = async (who: Who, role: string, departmentId = "") => {
        const before = new Set((await repo(who).invitations()).map((e: any) => e.id));
        await again(() => repo("owner").invite(cid, { email: accounts[names.indexOf(who)]!.email, role, departmentId, position: "", supervisorId: null }));
        const offer = (await repo(who).invitations()).find((e: any) => !before.has(e.id));
        if (!offer) throw new Error(`no invitation for ${who}`);
        await again(() => repo(who).acceptInvitation(offer.id));
        await sleep(1500);
      };
      await join("admin", "admin");
      await join("member", "member");
      await join("member", "member", ops.id);
      await join("manager", "member");
      await join("manager", "manager", ops.id);
      const O = S.owner;
      const rootScope = (await O.raw("GET", `/api/v1/companies/${cid}`)).json.scopeId as string;
      say("INFO", `fixture: company ${cid.slice(0, 8)} root=${rootScope.slice(0, 8)} ops=${ops.id.slice(0, 8)}; owner / Org Admin / member(root+Ops) / Ops manager`);
      const me = async (who: Who, scope: string) => {
        const r = await S[who].raw("GET", `/api/v1/companies/${cid}/contexts/${scope}/access/me`);
        if (r.status !== 200) throw new Error(`access/me ${who} ${scope}: ${r.status}`);
        return { accessId: r.json.accessId as string, generation: r.json.generation as number };
      };
      const memberSeat = await me("member", rootScope);
      const adminSeat = await me("admin", rootScope);
      const X = (scope: string) => `/api/v1/companies/${cid}/contexts/${scope}`;
      const from = new Date(Date.now() - 20 * 86400_000).toISOString().slice(0, 10);
      const to = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
      const q = `fromDate=${from}&toDate=${to}&timezone=Asia%2FTehran`;
      const exportBody = (dataset: string) => ({ dataset, format: "JSON", fromDate: from, toDate: to, timezone: "Asia/Tehran" });

      // fixtures that the hold must keep restricted: an HR-held employee document and an employee case
      const grant = await O.raw("POST", `/api/v1/companies/${cid}/employee-grants`, { json: { id: crypto.randomUUID(), grantee: adminSeat, kind: "HR", expiresAt: new Date(Date.now() + 3_600_000).toISOString() } });
      check("fixture: Owner issues an HR grant to the Org Admin", grant.status < 300, `status=${grant.status}`);
      const EF = `/api/v1/companies/${cid}/employee-files/${memberSeat.accessId}`;
      const PDF = Buffer.from("%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF\n");
      const docId = crypto.randomUUID();
      const docCreate = await S.admin.raw("POST", `${EF}/documents`, { json: { id: docId, title: "P11B held doc", kind: "OTHER", upload: { filename: "h.pdf", mimeType: "application/pdf", expectedSize: PDF.length } } });
      const docDone = docCreate.status < 300 ? await S.admin.raw("POST", `${EF}/documents/${docId}/complete`, { bytes: PDF, headers: { "If-Match": `"${docCreate.json.revision}"` } }) : docCreate;
      check("fixture: HR uploads an employee document (READY)", docDone.status < 300 && docDone.json?.status === "READY", `status=${docDone.status} ${docDone.json?.status}`);
      const caseId = crypto.randomUUID();
      const caseCreate = await O.raw("POST", `${X(rootScope)}/employee-cases`, { json: { id: caseId, subject: memberSeat, reviewer: adminSeat, reason: "P11B scratch case reason", evidence: "synthetic" } });
      check("fixture: Owner (author) opens an employee case about the member, reviewer = Org Admin", caseCreate.status < 300, `status=${caseCreate.status}`);

      const kpi = (who: Who, scope = rootScope) => S[who].raw("GET", `${X(scope)}/reports/kpis?${q}`);
      const matrix = async (label: string) => {
        const out: Record<string, number> = {};
        for (const who of names) out[who] = (await kpi(who)).status;
        say("INFO", `${label} GET reports/kpis (root scope): ${JSON.stringify(out)}`);
        say("INFO", `${label} GET reports/kpis (Ops scope): manager=${(await kpi("manager", ops.id)).status} owner=${(await kpi("owner", ops.id)).status} admin=${(await kpi("admin", ops.id)).status} member=${(await kpi("member", ops.id)).status}`);
        return out;
      };

      // baseline (no hold)
      const base = await matrix("NO HOLD");
      check("NO HOLD: KPI 200 for Owner and Org Admin", base.owner === 200 && base.admin === 200, JSON.stringify(base));
      check("NO HOLD: plain member refused (403/404)", base.member === 403 || base.member === 404, `status=${base.member}`);
      const baseExportOps = await O.raw("POST", `${X(rootScope)}/exports`, { json: exportBody("OPERATIONS") });
      const baseExportAudit = await O.raw("POST", `${X(rootScope)}/exports`, { json: exportBody("AUDIT") });
      check("NO HOLD (control): OPERATIONS and AUDIT exports succeed for Owner (200)", baseExportOps.status === 200 && baseExportAudit.status === 200, `ops=${baseExportOps.status} audit=${baseExportAudit.status}`);

      // the hold
      const held = execFileSync("node", [HOLD_SCRIPT, cid, "hold"], { encoding: "utf8" }).trim();
      cidForRelease = cid;
      originalVersion = held.split(" -> ")[0]!.replace("HELD ", "");
      say("INFO", `hold fixture: ${held}`);
      const under = await matrix("HOLD");
      check("HOLD: KPI 200 for Owner", under.owner === 200, `status=${under.owner}`);
      check("HOLD: KPI 200 for Org Admin", under.admin === 200, `status=${under.admin}`);
      say("INFO", `HOLD: Department Manager KPI read (root scope) -> ${under.manager} (without a hold: ${base.manager})`);
      check("HOLD: plain member refused (403/404)", under.member === 403 || under.member === 404, `status=${under.member}`);
      const kpiBody = (await kpi("owner")).json;
      check("HOLD: KPI body is the real report (tasks + expenses present)", Boolean(kpiBody?.tasks) && Boolean(kpiBody?.expenses), Object.keys(kpiBody ?? {}).join(","));
      for (const who of ["owner", "admin"] as const) {
        for (const dataset of ["OPERATIONS", "AUDIT"]) {
          const r = await S[who].raw("POST", `${X(rootScope)}/exports`, { json: exportBody(dataset) });
          check(`HOLD: ${who} export ${dataset} -> 409`, r.status === 409, `status=${r.status} code=${r.json?.code ?? ""}`);
        }
      }
      for (const [path, label] of [[`${X(rootScope)}/reports/operations?${q}`, "operations report"], [`${X(rootScope)}/audit?limit=20`, "audit"]] as const) {
        for (const who of ["owner", "admin"] as const) {
          const r = await S[who].raw("GET", path);
          check(`HOLD: ${who} GET ${label} -> 200`, r.status === 200, `status=${r.status} ${r.status === 200 ? "" : JSON.stringify(r.json).slice(0, 80)}`);
        }
      }
      // employee-document content and case content stay restricted
      const dlOwner = await O.raw("GET", `${EF}/documents/${docId}/download`);
      check("HOLD: employee document download by Owner (no HR grant) refused (403/404)", dlOwner.status === 403 || dlOwner.status === 404, `status=${dlOwner.status}`);
      const dlManager = await S.manager.raw("GET", `${EF}/documents/${docId}/download`);
      check("HOLD: employee document download by Ops manager refused (403/404)", dlManager.status === 403 || dlManager.status === 404, `status=${dlManager.status}`);
      const fileOwner = await O.raw("GET", EF);
      check("HOLD: Owner's view of the employee file stays sealed (no documents listed)", fileOwner.json?.status === "sealed" || !fileOwner.json?.documents?.length, `status=${fileOwner.json?.status} docs=${fileOwner.json?.documents?.length ?? 0}`);
      const dlHr = await S.admin.raw("GET", `${EF}/documents/${docId}/download`);
      say("INFO", `HOLD: HR grant holder (Org Admin) downloads the document -> ${dlHr.status} (the hold does not widen or remove an authorised read)`);
      const caseManager = await S.manager.raw("GET", `${X(rootScope)}/employee-cases/${caseId}`);
      check("HOLD: case content read by a non-participant (Ops manager) refused (403/404)", caseManager.status === 403 || caseManager.status === 404, `status=${caseManager.status}`);
      const entriesManager = await S.manager.raw("GET", `${X(rootScope)}/employee-cases/${caseId}/entries?limit=20`);
      check("HOLD: case entries read by a non-participant refused (403/404)", entriesManager.status === 403 || entriesManager.status === 404, `status=${entriesManager.status}`);
      say("INFO", `HOLD: case read by its author (Owner) -> ${(await O.raw("GET", `${X(rootScope)}/employee-cases/${caseId}`)).status}; reviewer (Org Admin) -> ${(await S.admin.raw("GET", `${X(rootScope)}/employee-cases/${caseId}`)).status}; subject -> ${(await S.member.raw("GET", `${X(rootScope)}/employee-cases/${caseId}`)).status}`);
      release();
      const after = await matrix("RELEASED");
      check("RELEASED: KPI unchanged (Owner and Org Admin 200)", after.owner === 200 && after.admin === 200, JSON.stringify(after));
      const afterExport = await O.raw("POST", `${X(rootScope)}/exports`, { json: exportBody("AUDIT") });
      check("RELEASED: AUDIT export works again (200)", afterExport.status === 200, `status=${afterExport.status}`);

      // context Policy
      say("SECTION", "context Policy (PUT replaces the whole rule set; If-Match = the policy version)");
      const P = `${X(rootScope)}/policy`;
      const roles = ["OWNER", "ORG_ADMIN", "DEPT_MANAGER", "TEAM_LEAD", "MEMBER", "VIEWER"];
      const ruleA = { key: "structure.read", mode: "DEFAULT", roles, overrideDefault: false };
      const ruleB = { key: "directory.read", mode: "OPTIONAL", roles: ["OWNER", "ORG_ADMIN", "DEPT_MANAGER", "MEMBER"], overrideDefault: false };
      const get = async (who: Who) => S[who].raw("GET", P);
      const g0 = await get("owner");
      check("Policy: Owner GET -> 200 with a version", g0.status === 200 && Number.isInteger(g0.json?.version), `status=${g0.status} version=${g0.json?.version}`);
      for (const who of ["admin", "member", "manager"] as const) say("INFO", `Policy: GET by ${who} -> ${(await get(who)).status}`);
      const rulesOf = (r: Res) => (r.json?.chain?.at(-1)?.rules ?? []) as { key: string }[];
      const put = (who: Who, version: number, rules: unknown[]) => S[who].raw("PUT", P, { headers: { "If-Match": revTag(version) }, json: { rules } });
      let version = g0.json.version as number;
      const initialRules = JSON.stringify(g0.json.chain.at(-1).rules);
      const stale = await put("owner", version + 5, [ruleA]);
      check("Policy: PUT with a stale/wrong If-Match refused (409/412)", stale.status === 409 || stale.status === 412, `status=${stale.status} code=${stale.json?.code ?? ""}`);
      const g1 = await get("owner");
      check("Policy: nothing changed after the stale PUT (version and rules)", g1.json?.version === version && JSON.stringify(g1.json.chain.at(-1).rules) === initialRules, `version=${g1.json?.version}`);
      const noMatch = await S.owner.raw("PUT", P, { json: { rules: [ruleA] } });
      say("INFO", `Policy: PUT without If-Match -> ${noMatch.status} code=${noMatch.json?.code ?? ""}`);
      for (const who of ["member", "manager"] as const) {
        const r = await put(who, version, [ruleA]);
        check(`Policy: PUT by ${who} refused (403/404)`, r.status === 403 || r.status === 404, `status=${r.status}`);
      }
      check("Policy: still unchanged after refused writers", (await get("owner")).json?.version === version);
      const byOwner = await put("owner", version, [ruleA, ruleB]);
      check("Policy: Owner can publish {A,B}", byOwner.status === 200, `status=${byOwner.status} ${byOwner.status === 200 ? `version ${byOwner.json?.version}` : JSON.stringify(byOwner.json).slice(0, 120)}`);
      if (byOwner.status === 200) version = byOwner.json.version;
      const shown = rulesOf(await get("owner")).map((r) => r.key).sort().join(",");
      check("Policy: GET shows both rules after PUT {A,B}", shown === "directory.read,structure.read", shown);
      const reuse = await put("owner", version - 1, [ruleA]);
      check("Policy: replaying the previous version's If-Match refused (409/412), nothing changes", (reuse.status === 409 || reuse.status === 412) && rulesOf(await get("owner")).length === 2, `status=${reuse.status}`);
      const byAdmin = await put("admin", version, [ruleA]);
      check("Policy: Org Admin can publish (Backend isAdmin = Owner or Org Admin); PUT {A only} omits B", byAdmin.status === 200, `status=${byAdmin.status} ${byAdmin.status === 200 ? `version ${byAdmin.json?.version}` : JSON.stringify(byAdmin.json).slice(0, 120)}`);
      if (byAdmin.status === 200) version = byAdmin.json.version;
      const afterOmit = rulesOf(await get("owner")).map((r) => r.key).sort().join(",");
      check("Policy: the omitted rule is REMOVED (GET shows only structure.read)", afterOmit === "structure.read", afterOmit);
      const full = await put("owner", version, [ruleA, ruleB]);
      if (full.status === 200) version = full.json.version;
      const afterFull = rulesOf(await get("owner")).map((r) => r.key).sort().join(",");
      check("Policy: PUT with the full set restores both rules", full.status === 200 && afterFull === "directory.read,structure.read", `status=${full.status} ${afterFull}`);
      const emptied = await put("owner", version, []);
      if (emptied.status === 200) version = emptied.json.version;
      const afterEmpty = rulesOf(await get("owner")).length;
      check("Policy: an empty PUT removes every rule (replace-all)", emptied.status === 200 && afterEmpty === 0, `status=${emptied.status} rules=${afterEmpty}`);
      const dup = await put("owner", version, [ruleA, ruleA]);
      check("Policy: duplicate keys in one PUT -> 400", dup.status === 400, `status=${dup.status}`);
      const restore = await put("owner", version, JSON.parse(initialRules));
      check("Policy: original rule set re-published (fixture restore)", restore.status === 200, `status=${restore.status}`);
    } catch (error) {
      check("company part aborted", false, error instanceof ApiHttpError ? `HTTP ${error.status} ${String(error.code)}` : String(error));
    } finally {
      try {
        release();
      } catch (error) {
        check("hold release FAILED (restore manually)", false, String(error));
      }
    }
  });
  it("report", () => {
    const fails = lines.filter((l) => l.startsWith("FAIL")).length;
    const text = `${lines.join("\n")}\nFAILURES: ${fails}\n`;
    if (process.env.P11B_REPORT) writeFileSync(process.env.P11B_REPORT, text);
    console.log(text);
  });
});

/** The shared scratch stack is loaded by parallel agents: a 5xx on a step is retried (the steps wrapped here are safe to repeat or throw-away). */
async function again<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ApiHttpError && error.status >= 500) || attempt >= 8) throw error;
      await sleep(10_000);
    }
  }
}
