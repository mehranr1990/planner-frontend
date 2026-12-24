/* eslint-disable @typescript-eslint/no-explicit-any -- live harness: raw JSON response bodies are deliberately untyped (same practice as the other *.live.test.ts files). */
import { createHash } from "node:crypto";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, it } from "vitest";
import { createApiClient, type ApiClient } from "@/api/client";
import { setPlannerTimeZone } from "@/lib/dates/zone";
import { dayOfInstant } from "@/lib/dates/clock-time";
import { createApiCompanyRepository } from "./api-company-repository";
import { createApiTaskFilesRepository } from "./api-task-files-repository";
import { createApiTasksRepository } from "./api-tasks-repository";
import { createApiProjectRepositories } from "./api-project-repositories";
import { createApiTeamRepositories } from "./api-team-repositories";

/*
 * P11 - REAL end-to-end verification of the file workflows of the NON-Shared modules against the P11 stack with the REAL
 * ClamAV scanner (no bypass, no fake verdicts): Company receipts / knowledge file versions / employee documents,
 * Personal task files + voice, Project files, Team files. Client adapters for the positive paths, raw HTTP (cookie jar)
 * for the negatives. EICAR is assembled at runtime, never written to a repository file.
 * Env: API_LIVE_ORIGIN API_LIVE_TRUSTED_ORIGIN P11_MF_ACCOUNTS=<json {accounts:[owner,admin,mem,mem2,outsider,viewer]}>
 *      P11_MF_REPORT=<file>  P11_MF_PART=company|personal|project|team
 */
const ORIGIN = process.env.API_LIVE_ORIGIN ?? "";
const TRUSTED = process.env.API_LIVE_TRUSTED_ORIGIN ?? "";
const PART = process.env.P11_MF_PART ?? "";
const MIB = 1024 * 1024;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Account = { email: string; password: string; name: string };
const accounts = process.env.P11_MF_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P11_MF_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;

const lines: string[] = [];
const say = (tag: string, text: string) => {
  lines.push(`${tag.padEnd(8)} ${text}`);
  if (process.env.P11_MF_REPORT) writeFileSync(`${process.env.P11_MF_REPORT}.partial`, lines.join("\n"));
};
const check = (step: string, condition: boolean, detail = "") => say(condition ? "PASS" : "FAIL", `${step}${detail ? ` - ${detail}` : ""}`);

/** Network resets (the API restarts while other agents rebuild it) are retried; a request that never reached the server is safe to resend. */
async function fetchRetry(input: Parameters<typeof fetch>[0], init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(input, init);
    } catch (error) {
      if (attempt >= 5) throw error;
      await sleep(5000 * (attempt + 1));
    }
  }
}

type Res = { status: number; json: any; bytes: Buffer; type: string };
function jar() {
  const cookies = new Map<string, string>();
  const req = async (method: string, path: string, opts: { json?: unknown; body?: Uint8Array; headers?: Record<string, string>; idem?: boolean } = {}): Promise<Res> => {
    const headers: Record<string, string> = { Origin: TRUSTED, ...(opts.headers ?? {}) };
    if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    let body: BodyInit | undefined;
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.json);
    } else if (opts.body) {
      headers["Content-Type"] = "application/octet-stream";
      body = opts.body as unknown as BodyInit;
    }
    if (method !== "GET" && opts.idem !== false && !headers["Idempotency-Key"]) headers["Idempotency-Key"] = crypto.randomUUID();
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await fetchRetry(ORIGIN + path, { method, headers, body });
      for (const line of response.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const index = pair!.indexOf("=");
        cookies.set(pair!.slice(0, index).trim(), pair!.slice(index + 1));
      }
      if (response.status === 429) {
        await sleep(Number(response.headers.get("Retry-After") ?? "10") * 1000 + 1500);
        continue;
      }
      if (response.status >= 500 && method === "GET" && attempt < 4) {
        await sleep(3000 * (attempt + 1));
        continue;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      const type = response.headers.get("content-type") ?? "";
      let json: any = null;
      if (type.includes("json")) {
        try {
          json = JSON.parse(bytes.toString("utf8"));
        } catch {
          json = null;
        }
      }
      return { status: response.status, json, bytes, type };
    }
    throw new Error("rate limited repeatedly");
  };
  const jarFetch: typeof fetch = async (input, init = {}) => {
    const headers: Record<string, string> = Object.fromEntries(new Headers(init.headers));
    headers.Origin = TRUSTED;
    if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await fetchRetry(input, { ...init, headers });
      for (const line of response.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const index = pair!.indexOf("=");
        cookies.set(pair!.slice(0, index).trim(), pair!.slice(index + 1));
      }
      if (response.status === 429 && attempt < 4) {
        await sleep(Number(response.headers.get("Retry-After") ?? "10") * 1000 + 1500);
        continue;
      }
      // The shared scratch Backend is under load from parallel agents: an idempotent GET is retried on a transient 5xx.
      if (response.status >= 500 && (init.method ?? "GET") === "GET" && attempt < 4) {
        await sleep(3000 * (attempt + 1));
        continue;
      }
      return response;
    }
    throw new Error("unreachable");
  };
  return Object.assign(req, { jarFetch });
}
type Req = ReturnType<typeof jar>;
type Sess = { R: Req; client: ApiClient; account: Account; userId: string };

async function session(account: Account): Promise<Sess> {
  const R = jar();
  let login = await R("POST", "/api/v1/auth/sign-in/email", { json: { email: account.email, password: account.password }, idem: false });
  if (login.status === 429) {
    await sleep(20_000);
    login = await R("POST", "/api/v1/auth/sign-in/email", { json: { email: account.email, password: account.password }, idem: false });
  }
  if (login.status !== 200) throw new Error(`sign-in ${account.email}: ${login.status}`);
  const client = createApiClient({ origin: ORIGIN, fetch: R.jarFetch });
  setPlannerTimeZone((await client.request("get", "/api/v1/me/settings")).data.timezone);
  const me = await R("GET", "/api/v1/auth/get-session");
  await sleep(1500);
  return { R, client, account, userId: me.json?.user?.id };
}

// ── bytes ──
const sha = (buffer: Uint8Array) => createHash("sha256").update(buffer).digest("hex");
const TXT = Buffer.from("p11 module file text\n");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const PDF = Buffer.from("%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF\n");
const JPG = Buffer.from("/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCAAHlhf//Z", "base64");
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0]), Buffer.alloc(40)]);
// EICAR assembled at runtime, never written into a repository file.
const EICAR = Buffer.from(["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR-STANDARD-ANTIVIRUS", "-TEST-FILE!$H+H*"].join(""));
function wav(seconds = 1, rate = 8000): Buffer {
  const data = Buffer.alloc(seconds * rate * 2);
  for (let i = 0; i < data.length / 2; i++) data.writeInt16LE(Math.round(Math.sin(i / 20) * 3000), i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
const file = (bytes: Buffer, name: string, type: string) => new File([new Uint8Array(bytes)], name, { type });
const same = (a: Uint8Array | Buffer, b: Uint8Array | Buffer) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const blobBytes = async (blob: Blob) => Buffer.from(await blob.arrayBuffer());

const brief = (r: Res) => `${r.status}${r.json?.code ? ` ${r.json.code}` : ""}${r.json?.status ? ` [${r.json.status}]` : ""}`;
const refusedStatus = (status: number) => status >= 400 && status < 500;
const code = (error: unknown) => {
  const e = error as { status?: number; code?: string; message?: string };
  return `${e?.status ?? ""} ${e?.code ?? ""} ${e?.message ?? ""}`.trim();
};
/** Runs an adapter call; returns its value or the error (never throws). */
async function tryit<T>(run: () => Promise<T>): Promise<{ ok: true; value: any } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
}

// ── generic negative matrix over a raw flow ──
type Spec = { name: string; mime: string; bytes: Buffer; size?: number };
type Flow = {
  create: (spec: Spec) => Promise<Res>;
  complete: (created: Res, spec: Spec) => Promise<Res>;
  status: (created: Res) => Promise<string>; // current server state of the created object
  cleanup?: (created: Res) => Promise<void>;
};
async function matrix(label: string, flow: Flow, opts: { plain?: { name: string; mime: string; bytes: Buffer } } = {}) {
  const plain = opts.plain ?? { name: "p.txt", mime: "text/plain", bytes: TXT };
  const attempt = async (what: string, spec: Spec) => {
    const created = await flow.create(spec);
    if (created.status >= 300) return { created, completed: undefined as Res | undefined, state: `not-created ${brief(created)}` };
    const completed = await flow.complete(created, spec);
    const state = await flow.status(created).catch((e) => `status-read-failed ${code(e)}`);
    say("INFO", `${label}: ${what} -> create ${brief(created)} / complete ${brief(completed)} / state ${state}`);
    if (flow.cleanup) await flow.cleanup(created).catch(() => undefined);
    return { created, completed, state };
  };
  const over = await attempt("oversize declared 10 MiB+1", { name: "big.pdf", mime: "application/pdf", bytes: PDF, size: 10 * MIB + 1 });
  check(`${label} oversize (declared >10 MiB) refused, never READY`, (over.created.status >= 400 || over.state !== "READY") && over.state !== "READY", `create ${brief(over.created)} state ${over.state}`);
  const bigBytes = Buffer.alloc(10 * MIB + 1, 0x20);
  const bigActual = await attempt("oversize actual 10 MiB+1 bytes declared with the same size", { name: "big" + plain.name, mime: plain.mime, bytes: bigBytes });
  check(`${label} oversize (actual 10 MiB+1) refused, never READY`, bigActual.state !== "READY" && !(bigActual.completed?.status === 200 && bigActual.completed.json?.status === "READY"), `create ${brief(bigActual.created)} complete ${bigActual.completed ? brief(bigActual.completed) : "-"} state ${bigActual.state}`);
  const bigLie = await attempt("oversize actual bytes declared small", { name: "lie" + plain.name, mime: plain.mime, bytes: bigBytes, size: 10 });
  check(`${label} oversize bytes under a small declared size never READY`, bigLie.state !== "READY", `complete ${bigLie.completed ? brief(bigLie.completed) : "-"} state ${bigLie.state}`);
  const zip = await attempt("zip declared application/zip", { name: "x.zip", mime: "application/zip", bytes: ZIP });
  check(`${label} zip (application/zip) refused, never READY`, zip.created.status >= 400 || zip.state !== "READY", `create ${brief(zip.created)} state ${zip.state}`);
  const zipLie = await attempt("zip bytes declared text/plain", { name: "evil" + plain.name, mime: plain.mime, bytes: ZIP });
  say(zipLie.state === "READY" ? "FINDING" : "INFO", `${label}: zip bytes labelled text/plain -> state ${zipLie.state} (content sniffing)`);
  const eic = await attempt("EICAR as " + plain.mime, { name: "eicar" + plain.name, mime: plain.mime, bytes: plain.mime === "application/pdf" ? Buffer.concat([PDF, EICAR]) : EICAR });
  check(`${label} EICAR (text/plain) refused/quarantined, never READY`, eic.state !== "READY" && !(eic.completed?.status === 200 && eic.completed.json?.status === "READY"), `complete ${eic.completed ? `${brief(eic.completed)} ${eic.completed.json?.reason ?? eic.completed.json?.detail ?? ""}` : "-"} state ${eic.state}`);
  const eicPdf = await attempt("EICAR inside a PDF body", { name: "eicar.pdf", mime: "application/pdf", bytes: Buffer.concat([PDF, EICAR]) });
  check(`${label} EICAR (inside a PDF) never READY`, eicPdf.state !== "READY", `state ${eicPdf.state}`);
  const mismatch = await attempt("declared size 5, sent real bytes", { name: "m" + plain.name, mime: plain.mime, bytes: plain.bytes, size: 5 });
  check(`${label} size mismatch never READY`, mismatch.state !== "READY", `complete ${mismatch.completed ? brief(mismatch.completed) : "-"} state ${mismatch.state}`);
  const empty = await attempt("zero-byte file", { name: "empty" + plain.name, mime: plain.mime, bytes: Buffer.alloc(0) });
  say("INFO", `${label}: zero-byte file state ${empty.state}`);
  const clean = await attempt("control: clean text still READY after the negatives", { name: "ok" + plain.name, mime: plain.mime, bytes: plain.bytes });
  check(`${label} control clean file READY after negatives (scanner healthy)`, clean.state === "READY", `state ${clean.state}`);
}

const writeReport = (part: string) => {
  const text = `P11 module files live report - ${part} - ${new Date().toISOString()}\n${lines.join("\n")}\nTOTAL ${lines.length}: PASS ${lines.filter((l) => l.startsWith("PASS")).length} FAIL ${lines.filter((l) => l.startsWith("FAIL")).length} FINDING ${lines.filter((l) => l.startsWith("FINDING")).length}\n`;
  if (process.env.P11_MF_REPORT) writeFileSync(process.env.P11_MF_REPORT, text);
  console.log(text);
};

// jsdom ships its own Blob/File which Node fetch cannot send: use the native ones, as a browser pairs Blob with its own fetch.
const jsdomGlobals = { Blob: globalThis.Blob, File: globalThis.File };
beforeAll(() => {
  globalThis.Blob = NodeBlob as unknown as typeof Blob;
  globalThis.File = NodeFile as unknown as typeof File;
});
afterAll(() => {
  globalThis.Blob = jsdomGlobals.Blob;
  globalThis.File = jsdomGlobals.File;
});

const live = Boolean(ORIGIN && TRUSTED && accounts && accounts.length >= 6);
const todayOf = () => dayOfInstant(new Date().toISOString());

// ════════════════════════════════════════════════ COMPANY ════════════════════════════════════════════════
describe.skipIf(!live || PART !== "company")("P11 Company files (receipts, knowledge, employee documents) - live, real ClamAV", () => {
  it("journey", { timeout: 3_300_000 }, async () => {
    try {
      const S: Sess[] = [];
      for (const account of accounts!.slice(0, 6)) S.push(await session(account));
      const [owner, admin, mem, mem2, outsider, viewer] = S as [Sess, Sess, Sess, Sess, Sess, Sess];
      const repo = (s: Sess) => createApiCompanyRepository(s.client) as any;
      const [O, A, M, N, X, V] = [owner, admin, mem, mem2, outsider, viewer].map(repo) as any[];
      const stamp = Date.now().toString(36).slice(-5);
      const key = () => crypto.randomUUID();
      const slow = () => sleep(1200);
      const company = await O.create({ name: `P11MF ${stamp}`, legalName: `P11MF ${stamp} LLC`, currency: "toman", fiscalStartMonth: 1, departments: ["Ops", "Sales"] });
      const cid = company.id as string;
      const deps = (await O.departments(cid)) as { id: string; name: string }[];
      const ops = deps.find((d) => d.name === "Ops")!;
      const sales = deps.find((d) => d.name === "Sales")!;
      const join = async (who: any, s: Sess, role: string, departmentId = "") => {
        const before = new Set((await who.invitations()).map((e: any) => e.id));
        await O.invite(cid, { email: s.account.email, role, departmentId, position: "", supervisorId: null });
        const offer = (await who.invitations()).find((e: any) => !before.has(e.id));
        if (!offer) throw new Error(`no invitation for ${s.account.email}`);
        await who.acceptInvitation(offer.id);
        await sleep(1500);
      };
      await join(A, admin, "admin");
      await join(M, mem, "member");
      await join(M, mem, "member", ops.id);
      await join(N, mem2, "member");
      await join(N, mem2, "member", sales.id);
      await join(V, viewer, "member");
      await join(V, viewer, "manager", ops.id);
      say("INFO", `fixture: company ${cid.slice(0, 8)} owner=O admin=A member(Ops)=M member(Sales)=N outsider=X Ops-manager=V`);
      const rootScope = (await owner.R("GET", `/api/v1/companies/${cid}`)).json.scopeId as string;
      const meIn = async (s: Sess, scopeId: string) => {
        const r = await s.R("GET", `/api/v1/companies/${cid}/contexts/${scopeId}/access/me`);
        if (r.status !== 200) throw new Error(`access/me ${s.account.email} ${scopeId}: ${r.status}`);
        return { accessId: r.json.accessId as string, generation: r.json.generation as number };
      };
      const today = todayOf();

      // ───────────── (1) EXPENSE RECEIPTS (P06A) ─────────────
      say("SECTION", "(1) Company expense receipts");
      const cat = await O.createExpenseCategory(cid, null, "Office");
      await slow();
      const input = (title: string, receipt: { name: string; file: File } | null) => ({ title, amount: 1000, date: today, category: cat.id, departmentId: "", projectId: null, payer: "card", receipt });
      const roundTrip = async (label: string, bytes: Buffer, name: string, type: string) => {
        const exp = await M.saveExpense(cid, input(`p11 ${label}`, { name, file: file(bytes, name, type) }), false);
        await slow();
        const rec = await M.expenseReceipt(cid, null, exp.id);
        check(`receipt ${label}: saveExpense(draft)+upload -> a READY receipt is served`, Boolean(rec), JSON.stringify(rec));
        if (rec) {
          const dl = await M.downloadReceipt(cid, null, exp.id);
          check(`receipt ${label}: downloadReceipt bytes identical`, same(await blobBytes(dl.blob), bytes), `${dl.name} len=${dl.blob.size}/${bytes.length}`);
        }
        return exp;
      };
      const ePdf = await roundTrip("pdf", PDF, "p11-receipt.pdf", "application/pdf");
      const ePng = await roundTrip("png", PNG, "p11-receipt.png", "image/png");
      const eJpg = await tryit(() => roundTrip("jpeg", JPG, "p11-receipt.jpg", "image/jpeg"));
      if (!eJpg.ok) say("INFO", `receipt jpeg (minimal synthetic JPEG): ${code(eJpg.error)}`);
      // other people on the same receipt (raw)
      const expRaw = (await owner.R("GET", `/api/v1/companies/${cid}/contexts/${rootScope}/expenses/${ePdf.id}`));
      const exBase = `/api/v1/companies/${cid}/contexts/${rootScope}/expenses/${ePdf.id}/revisions/${expRaw.json?.current?.id}/receipts`;
      const lst = await mem.R("GET", exBase);
      const rid = lst.json?.items?.find((r: any) => r.status === "READY")?.id as string | undefined;
      check("receipt: requester lists own receipt (raw) READY", lst.status === 200 && Boolean(rid), brief(lst));
      if (rid) {
        for (const [who, s, expectOk] of [["owner (manager)", owner, true], ["admin", admin, true], ["Sales member N (not the requester)", mem2, false], ["outsider X", outsider, false], ["Ops manager V", viewer, false]] as const) {
          const r = await s.R("GET", `${exBase}/${rid}/download`);
          if (who === "Ops manager V") say("INFO", `receipt download by ${who} -> ${r.status} (company root expense; V has no root manager role)`);
          else check(`receipt download by ${who}: ${expectOk ? "allowed (200, bytes equal)" : "refused (403/404)"}`, expectOk ? r.status === 200 && same(r.bytes, PDF) : r.status === 403 || r.status === 404, `${r.status} ${r.json?.code ?? ""}`);
        }
        const unauth = await jar()("GET", `${exBase}/${rid}/download`);
        check("receipt download without a session refused (401)", unauth.status === 401, String(unauth.status));
        for (const [who, s] of [["Sales member N", mem2], ["outsider X", outsider]] as const) {
          const r = await s.R("GET", exBase);
          check(`receipt list by ${who} refused (403/404)`, r.status === 403 || r.status === 404, String(r.status));
          const c = await s.R("POST", exBase, { json: { id: crypto.randomUUID(), filename: "x.pdf", mimeType: "application/pdf", expectedSize: PDF.length } });
          check(`receipt create on someone else's expense by ${who} refused (403/404)`, c.status === 403 || c.status === 404, brief(c));
          const rm = await s.R("POST", `${exBase}/${rid}/remove`, { json: {}, headers: { "If-Match": '"1"' } });
          check(`receipt remove by ${who} refused (403/404)`, rm.status === 403 || rm.status === 404, brief(rm));
        }
      }
      // remove through the adapter, then download refused
      const removed = await tryit(() => M.removeReceipt(cid, null, ePdf.id));
      check("receipt: removeReceipt (requester, draft) succeeds", removed.ok, removed.ok ? "" : code(removed.error));
      if (rid) {
        const after = await mem.R("GET", `${exBase}/${rid}/download`);
        check("receipt: download after removal refused (404/409/410)", after.status >= 400, String(after.status));
      }
      check("receipt: expenseReceipt after removal is null", (await M.expenseReceipt(cid, null, ePdf.id)) === null);
      // adapter-level negatives
      const adapterNeg = async (label: string, bytes: Buffer, name: string, type: string) => {
        const r = await tryit(() => M.saveExpense(cid, input(`p11 neg ${label}`, { name, file: file(bytes, name, type) }), false));
        say("INFO", `receipt ${label} via saveExpense -> ${r.ok ? "no error (draft saved)" : code(r.error)}`);
        return r;
      };
      const zipReceipt = await adapterNeg("zip", ZIP, "x.zip", "application/zip");
      check("receipt zip refused by the Client before any request (receipt-type)", !zipReceipt.ok && /receipt-type/.test(code(zipReceipt.error)), zipReceipt.ok ? "accepted" : code(zipReceipt.error));
      const eicReceipt = await adapterNeg("EICAR labelled application/pdf", Buffer.concat([PDF, EICAR]), "eicar.pdf", "application/pdf");
      check("receipt EICAR via the Client: saved-as-draft error (never a success with a receipt)", !eicReceipt.ok && /saved-as-draft/.test(code(eicReceipt.error)), eicReceipt.ok ? "accepted" : code(eicReceipt.error));
      const eicAll = ((await M.expenses(cid)) as any[]).filter((row) => /neg EICAR/.test(row.title));
      for (const row of eicAll) check("receipt EICAR draft carries no receipt", (await M.expenseReceipt(cid, null, row.id)) === null);
      // raw matrix on a fresh draft
      const draft = await M.saveExpense(cid, input("p11 receipt raw matrix", null), false);
      await slow();
      const draftRaw = await owner.R("GET", `/api/v1/companies/${cid}/contexts/${rootScope}/expenses/${draft.id}`);
      const base = `/api/v1/companies/${cid}/contexts/${rootScope}/expenses/${draft.id}/revisions/${draftRaw.json.current.id}/receipts`;
      await matrix(
        "receipt",
        {
          create: (spec) => mem.R("POST", base, { json: { id: crypto.randomUUID(), filename: spec.name, mimeType: spec.mime, expectedSize: spec.size ?? spec.bytes.length } }),
          complete: (created, spec) => mem.R("POST", `${base}/${created.json.id}/complete`, { body: spec.bytes, headers: { "If-Match": `"${created.json.revision}"` } }),
          status: async (created) => {
            const l = await mem.R("GET", base);
            return l.json?.items?.find((r: any) => r.id === created.json.id)?.status ?? `absent(list ${l.status})`;
          },
        },
        { plain: { name: ".pdf", mime: "application/pdf", bytes: PDF } },
      );
      await sleep(3000);

      // ───────────── (2) KNOWLEDGE FILE VERSIONS (P06C) ─────────────
      say("SECTION", "(2) Company knowledge file versions");
      const folder = await O.createKnowledgeFolder(cid, null, { actionId: key(), parentId: null, title: "P11 files" });
      const doc = await O.createKnowledgeDocument(cid, null, { actionId: key(), folderId: folder.id, title: "P11 file doc", description: null, body: "", publish: null });
      const docId = doc.documentId ?? doc.id;
      say("INFO", `knowledge doc created ${String(docId).slice(0, 8)} (${JSON.stringify(doc).slice(0, 120)})`);
      const upTxt = await tryit(() => O.uploadKnowledgeFile(cid, null, docId, file(TXT, "p11-notes.txt", "text/plain"), key()));
      check("knowledge: owner uploadKnowledgeFile(txt) -> READY version", upTxt.ok && upTxt.value.status === "ready", upTxt.ok ? JSON.stringify(upTxt.value).slice(0, 160) : code(upTxt.error));
      const upPdf = await tryit(() => O.uploadKnowledgeFile(cid, null, docId, file(PDF, "p11-doc.pdf", "application/pdf"), key()));
      check("knowledge: second version (pdf) READY", upPdf.ok && upPdf.value.status === "ready", upPdf.ok ? "" : code(upPdf.error));
      const upPng = await tryit(() => O.uploadKnowledgeFile(cid, null, docId, file(PNG, "p11-pic.png", "image/png"), key()));
      check("knowledge: third version (png) READY", upPng.ok && upPng.value.status === "ready", upPng.ok ? "" : code(upPng.error));
      const versions = (await O.knowledgeFileVersions(cid, null, docId)) as any[];
      check("knowledge: knowledgeFileVersions lists 3 READY versions, none published", versions.length === 3 && versions.every((v) => v.status === "ready" && !v.published), versions.map((v) => `${v.filename}:${v.status}:${v.published}`).join(","));
      const vTxt = versions.find((v) => v.filename === "p11-notes.txt");
      const vPdf = versions.find((v) => v.filename === "p11-doc.pdf");
      const vPng = versions.find((v) => v.filename === "p11-pic.png");
      const dlO = await tryit(() => O.downloadKnowledgeFile(cid, null, docId, vTxt));
      check("knowledge: owner downloads an unpublished READY version, bytes identical", dlO.ok && same(await blobBytes(dlO.value.file), TXT), dlO.ok ? dlO.value.name : code(dlO.error));
      // members before publishing
      const verBase = `/api/v1/companies/${cid}/contexts/${rootScope}/knowledge/documents/${docId}/versions`;
      const dlMemberUnpub = await mem.R("GET", `${verBase}/${vTxt.id}/download`);
      check("knowledge: member cannot download an UNPUBLISHED version (403/404)", dlMemberUnpub.status === 403 || dlMemberUnpub.status === 404, brief(dlMemberUnpub));
      const upMember = await tryit(() => M.uploadKnowledgeFile(cid, null, docId, file(TXT, "member.txt", "text/plain"), key()));
      check("knowledge: plain member cannot upload a version (refused)", !upMember.ok, upMember.ok ? "ALLOWED" : code(upMember.error));
      const upOutsider = await tryit(() => X.uploadKnowledgeFile(cid, null, docId, file(TXT, "out.txt", "text/plain"), key()));
      check("knowledge: outsider cannot upload a version (refused)", !upOutsider.ok, upOutsider.ok ? "ALLOWED" : code(upOutsider.error));
      // publish txt, members read
      const pub = await tryit(() => O.publishKnowledgeFile(cid, null, docId, vTxt.id));
      check("knowledge: owner publishKnowledgeFile(txt)", pub.ok, pub.ok ? "" : code(pub.error));
      const dlM = await tryit(() => M.downloadKnowledgeFile(cid, null, docId, { ...vTxt, published: true }));
      check("knowledge: member downloads the PUBLISHED version, bytes identical", dlM.ok && same(await blobBytes(dlM.value.file), TXT), dlM.ok ? dlM.value.name : code(dlM.error));
      const dlN = await tryit(() => N.downloadKnowledgeFile(cid, null, docId, { ...vTxt, published: true }));
      say("INFO", `knowledge: Sales member N downloads a root-published file -> ${dlN.ok ? "allowed" : code(dlN.error)} (root documents are company-wide)`);
      const dlX = await outsider.R("GET", `${verBase}/${vTxt.id}/download`);
      check("knowledge: outsider download refused (403/404)", dlX.status === 403 || dlX.status === 404, brief(dlX));
      const dlNoSession = await jar()("GET", `${verBase}/${vTxt.id}/download`);
      check("knowledge: download without a session refused (401)", dlNoSession.status === 401, String(dlNoSession.status));
      const dlMemberPdf = await mem.R("GET", `${verBase}/${vPdf.id}/download`);
      check("knowledge: member still cannot download the other UNPUBLISHED version (pdf)", dlMemberPdf.status === 403 || dlMemberPdf.status === 404, brief(dlMemberPdf));
      // removal: published refused, unpublished ok
      const rmPub = await tryit(() => O.removeKnowledgeFile(cid, null, docId, vTxt.id));
      check("knowledge: removing the PUBLISHED version is refused", !rmPub.ok, rmPub.ok ? "ALLOWED" : code(rmPub.error));
      const rmMember = await tryit(() => M.removeKnowledgeFile(cid, null, docId, vPdf.id));
      check("knowledge: plain member cannot remove an unpublished version", !rmMember.ok, rmMember.ok ? "ALLOWED" : code(rmMember.error));
      const rmPng = await tryit(() => O.removeKnowledgeFile(cid, null, docId, vPng.id));
      check("knowledge: owner removes an UNPUBLISHED version", rmPng.ok, rmPng.ok ? JSON.stringify(rmPng.value).slice(0, 100) : code(rmPng.error));
      const afterRm = await owner.R("GET", `${verBase}/${vPng.id}/download`);
      check("knowledge: removed version no longer downloadable (404/409/410)", afterRm.status >= 400, brief(afterRm));
      const listAfter = ((await O.knowledgeFileVersions(cid, null, docId)) as any[]).find((v) => v.id === vPng.id);
      say("INFO", `knowledge: removed version in list -> ${listAfter ? listAfter.status : "gone"}`);
      // replace the published file with the pdf (republish): then old version is no longer current
      const pub2 = await tryit(() => O.publishKnowledgeFile(cid, null, docId, vPdf.id));
      check("knowledge: owner publishes the pdf version (replaces current)", pub2.ok, pub2.ok ? "" : code(pub2.error));
      const dlM2 = await tryit(() => M.downloadKnowledgeFile(cid, null, docId, { ...vPdf, published: true }));
      check("knowledge: member downloads the newly published pdf, bytes identical", dlM2.ok && same(await blobBytes(dlM2.value.file), PDF), dlM2.ok ? "" : code(dlM2.error));
      // adapter-level negatives
      const zipK = await tryit(() => O.uploadKnowledgeFile(cid, null, docId, file(ZIP, "x.zip", "application/zip"), key()));
      check("knowledge: zip refused by the Client before any request", !zipK.ok && /file-type/.test(code(zipK.error)), zipK.ok ? "accepted" : code(zipK.error));
      const eicK = await tryit(() => O.uploadKnowledgeFile(cid, null, docId, file(EICAR, "eicar.txt", "text/plain"), key()));
      check("knowledge: EICAR upload via the Client is refused (upload-rejected), never READY", !eicK.ok, eicK.ok ? `ALLOWED ${JSON.stringify(eicK.value).slice(0, 100)}` : code(eicK.error));
      const afterEic = ((await O.knowledgeFileVersions(cid, null, docId)) as any[]).filter((v) => v.filename === "eicar.txt");
      check("knowledge: the EICAR version (if listed) is REJECTED, not READY/published", afterEic.every((v) => v.status !== "READY" && !v.published), afterEic.map((v) => v.status).join(",") || "not listed");
      for (const v of afterEic) {
        const dl = await owner.R("GET", `${verBase}/${v.id}/download`);
        check("knowledge: the EICAR version cannot be downloaded", dl.status >= 400, String(dl.status));
        const pb = await tryit(() => O.publishKnowledgeFile(cid, null, docId, v.id));
        check("knowledge: the EICAR version cannot be published", !pb.ok, pb.ok ? "ALLOWED" : code(pb.error));
      }
      const bigK = await tryit(() => O.uploadKnowledgeFile(cid, null, docId, file(Buffer.alloc(10 * MIB + 1, 0x20), "big.txt", "text/plain"), key()));
      check("knowledge: oversize (10 MiB+1) refused by the Client (file-size)", !bigK.ok && /file-size/.test(code(bigK.error)), bigK.ok ? "accepted" : code(bigK.error));
      await matrix("knowledge", {
        create: (spec) => owner.R("POST", verBase, { json: { id: crypto.randomUUID(), filename: spec.name, mimeType: spec.mime, expectedSize: spec.size ?? spec.bytes.length, sha256: sha(spec.bytes) } }),
        complete: (created, spec) => owner.R("POST", `${verBase}/${created.json.id}/complete`, { body: spec.bytes, headers: { "If-Match": `"${created.json.revision}"` } }),
        status: async (created) => (await owner.R("GET", `${verBase}/${created.json.id}`)).json?.status ?? "absent",
      });
      // department isolation: Ops manager V owns an Ops document
      say("SECTION", "(2b) knowledge department isolation");
      const opsFolder = await V.createKnowledgeFolder(cid, ops.id, { actionId: key(), parentId: null, title: "Ops files" });
      const opsDoc = await V.createKnowledgeDocument(cid, ops.id, { actionId: key(), folderId: opsFolder.id, title: "Ops file doc", description: null, body: "", publish: null });
      const opsDocId = opsDoc.documentId ?? opsDoc.id;
      const opsUp = await tryit(() => V.uploadKnowledgeFile(cid, ops.id, opsDocId, file(TXT, "ops.txt", "text/plain"), key()));
      check("knowledge Ops: Ops manager uploads a READY version", opsUp.ok && opsUp.value.status === "ready", opsUp.ok ? "" : code(opsUp.error));
      if (opsUp.ok) {
        const opsPub = await tryit(() => V.publishKnowledgeFile(cid, ops.id, opsDocId, opsUp.value.id));
        check("knowledge Ops: Ops manager publishes it", opsPub.ok, opsPub.ok ? "" : code(opsPub.error));
        const opsBase = `/api/v1/companies/${cid}/contexts/${ops.id}/knowledge/documents/${opsDocId}/versions/${opsUp.value.id}/download`;
        const rOpsMem = await mem.R("GET", opsBase);
        check("knowledge Ops: Ops member downloads the published file, bytes identical", rOpsMem.status === 200 && same(rOpsMem.bytes, TXT), String(rOpsMem.status));
        const rSales = await mem2.R("GET", opsBase);
        check("knowledge Ops: Sales member N (other department) refused (403/404)", rSales.status === 403 || rSales.status === 404, brief(rSales));
        const rOut = await outsider.R("GET", opsBase);
        check("knowledge Ops: outsider refused (403/404)", rOut.status === 403 || rOut.status === 404, brief(rOut));
        const rOwner = await owner.R("GET", opsBase);
        say("INFO", `knowledge Ops: company owner without an Ops seat downloads -> ${rOwner.status}`);
        const salesUp = await tryit(() => N.uploadKnowledgeFile(cid, ops.id, opsDocId, file(TXT, "sales.txt", "text/plain"), key()));
        check("knowledge Ops: Sales member cannot upload into an Ops document", !salesUp.ok, salesUp.ok ? "ALLOWED" : code(salesUp.error));
      }

      // ───────────── (3) EMPLOYEE DOCUMENTS (P06D) ─────────────
      say("SECTION", "(3) Company employee documents");
      const subj = await meIn(mem, rootScope);
      const adminSeat = await meIn(admin, rootScope);
      const EF = `/api/v1/companies/${cid}/employee-files/${subj.accessId}`;
      const sealed = await owner.R("GET", EF);
      check("employee file: Owner without a grant sees it sealed", sealed.json?.status === "sealed", String(sealed.json?.status));
      const preUp = await tryit(() => O.addDocument(cid, subj.accessId, "sealed upload", file(TXT, "s.txt", "text/plain")));
      check("employee docs: upload without any grant refused", !preUp.ok, preUp.ok ? "ALLOWED" : code(preUp.error));
      const grantId = crypto.randomUUID();
      const grant = await owner.R("POST", `/api/v1/companies/${cid}/employee-grants`, { json: { id: grantId, grantee: adminSeat, kind: "HR", expiresAt: new Date(Date.now() + 3_600_000).toISOString() } });
      check("employee docs: Owner issues a 1 h HR grant to the Org Admin", grant.status < 300, brief(grant));
      const adminFile = await admin.R("GET", EF);
      check("employee file: HR holder sees it open", adminFile.json?.status === "open", String(adminFile.json?.status));
      check("employee file: HR holder canAddDocument", adminFile.json?.canAddDocument === true, String(adminFile.json?.canAddDocument));
      const addTxt = await tryit(() => A.addDocument(cid, subj.accessId, "P11 contract", file(PDF, "contract.pdf", "application/pdf")));
      check("employee docs: HR addDocument(pdf) -> READY via the Client", addTxt.ok, addTxt.ok ? "" : code(addTxt.error));
      const docsNow = (await admin.R("GET", EF)).json?.documents as any[] | undefined;
      const hrDoc = docsNow?.find((d) => d.title === "P11 contract");
      check("employee docs: document listed READY", hrDoc?.status === "READY", String(hrDoc?.status));
      if (hrDoc) {
        const hrDl = await admin.R("GET", `${EF}/documents/${hrDoc.id}/download`);
        check("employee docs: HR downloads, bytes identical", hrDl.status === 200 && same(hrDl.bytes, PDF), `${hrDl.status} ${hrDl.bytes.length}`);
        const selfDl = await mem.R("GET", `${EF}/documents/${hrDoc.id}/download`);
        say("INFO", `employee docs: the subject downloads an HR-added document -> ${selfDl.status} ${selfDl.status === 200 ? `bytesEqual=${same(selfDl.bytes, PDF)}` : selfDl.json?.code ?? ""}`);
        for (const [who, s] of [["owner (no grant)", owner], ["Sales member N", mem2], ["Ops manager V", viewer], ["outsider X", outsider]] as const) {
          const r = await s.R("GET", `${EF}/documents/${hrDoc.id}/download`);
          check(`employee docs: download by ${who} refused (403/404)`, r.status === 403 || r.status === 404, brief(r));
          const rm = await s.R("POST", `${EF}/documents/${hrDoc.id}/remove`, { json: {}, headers: { "If-Match": '"1"' } });
          check(`employee docs: remove by ${who} refused (403/404)`, rm.status === 403 || rm.status === 404, brief(rm));
        }
        const selfRm = await mem.R("POST", `${EF}/documents/${hrDoc.id}/remove`, { json: {}, headers: { "If-Match": `"${hrDoc.revision}"` } });
        check("employee docs: the subject cannot remove (HR grant only) (403)", selfRm.status === 403, brief(selfRm));
        const noSess = await jar()("GET", `${EF}/documents/${hrDoc.id}/download`);
        check("employee docs: download without a session refused (401)", noSess.status === 401, String(noSess.status));
      }
      // subject uploads own document
      const selfAdd = await tryit(() => M.addDocument(cid, subj.accessId, "P11 own png", file(PNG, "own.png", "image/png")));
      say("INFO", `employee docs: the subject uploads their own document -> ${selfAdd.ok ? "ok" : code(selfAdd.error)}`);
      // adapter negatives
      const zipE = await tryit(() => A.addDocument(cid, subj.accessId, "zip", file(ZIP, "x.zip", "application/zip")));
      check("employee docs: zip refused by the Client (file-type)", !zipE.ok && /file-type/.test(code(zipE.error)), zipE.ok ? "accepted" : code(zipE.error));
      const eicE = await tryit(() => A.addDocument(cid, subj.accessId, "P11 eicar", file(Buffer.concat([PDF, EICAR]), "eicar.pdf", "application/pdf")));
      check("employee docs: EICAR via the Client refused (upload-rejected)", !eicE.ok, eicE.ok ? "ALLOWED" : code(eicE.error));
      const eicDocs = ((await admin.R("GET", EF)).json?.documents as any[]).filter((d) => d.title === "P11 eicar");
      check("employee docs: no EICAR document is READY / downloadable", eicDocs.every((d) => d.status !== "READY"), eicDocs.map((d) => d.status).join(",") || "not listed");
      for (const d of eicDocs) {
        const dl = await admin.R("GET", `${EF}/documents/${d.id}/download`);
        check("employee docs: EICAR document download refused", dl.status >= 400, String(dl.status));
      }
      const docBase = `${EF}/documents`;
      await matrix(
        "employee-doc",
        {
          create: (spec) => admin.R("POST", docBase, { json: { id: crypto.randomUUID(), title: `p11 ${spec.name}`, kind: "OTHER", upload: { filename: spec.name, mimeType: spec.mime, expectedSize: spec.size ?? spec.bytes.length } } }),
          complete: (created, spec) => admin.R("POST", `${docBase}/${created.json.id}/complete`, { body: spec.bytes, headers: { "If-Match": `"${created.json.revision}"` } }),
          status: async (created) => ((await admin.R("GET", EF)).json?.documents as any[])?.find((d) => d.id === created.json.id)?.status ?? "absent",
        },
      );
      // retention hold: a second HR document is protected
      say("SECTION", "(3b) employee documents under a retention hold");
      const heldAdd = await tryit(() => A.addDocument(cid, subj.accessId, "P11 held", file(PDF, "held.pdf", "application/pdf")));
      const heldDoc = ((await admin.R("GET", EF)).json?.documents as any[])?.find((d) => d.title === "P11 held");
      if (heldAdd.ok && heldDoc && process.env.P11_MF_HOLD_SCRIPT) {
        const { execFileSync } = await import("node:child_process");
        const original = (execFileSync("node", [process.env.P11_MF_HOLD_SCRIPT, cid, "hold"], { encoding: "utf8" }) || "").trim();
        say("INFO", `hold fixture: ${original}`);
        const originalVersion = original.split(" -> ")[0]!.replace("HELD ", "");
        const hRev = ((await admin.R("GET", EF)).json?.documents as any[]).find((d) => d.id === heldDoc.id).revision;
        const hRemove = await admin.R("POST", `${EF}/documents/${heldDoc.id}/remove`, { json: {}, headers: { "If-Match": `"${hRev}"` } });
        check("employee docs HOLD: HR removal is blocked 409 SENSITIVE_ERASURE_DISPOSITION_REQUIRED", hRemove.status === 409 && JSON.stringify(hRemove.json).includes("SENSITIVE_ERASURE_DISPOSITION_REQUIRED"), brief(hRemove));
        const hDl = await admin.R("GET", `${EF}/documents/${heldDoc.id}/download`);
        check("employee docs HOLD: HR can still download the held document (bytes identical)", hDl.status === 200 && same(hDl.bytes, PDF), String(hDl.status));
        const hSelf = await mem.R("POST", `${EF}/documents/${heldDoc.id}/remove`, { json: {}, headers: { "If-Match": `"${hRev}"` } });
        check("employee docs HOLD: the subject still gets 403", hSelf.status === 403, brief(hSelf));
        const hAdd = await tryit(() => A.addDocument(cid, subj.accessId, "P11 held 2", file(TXT, "h2.txt", "text/plain")));
        say("INFO", `employee docs HOLD: HR can still ADD a document under the hold -> ${hAdd.ok ? "yes" : code(hAdd.error)}`);
        const hAfter = await admin.R("GET", EF);
        check("employee docs HOLD: held document is still READY", (hAfter.json?.documents as any[]).find((d) => d.id === heldDoc.id)?.status === "READY");
        say("INFO", `hold release: ${execFileSync("node", [process.env.P11_MF_HOLD_SCRIPT, cid, "release", originalVersion], { encoding: "utf8" }).trim()}`);
        const rev2 = ((await admin.R("GET", EF)).json?.documents as any[]).find((d) => d.id === heldDoc.id).revision;
        const rel = await admin.R("POST", `${EF}/documents/${heldDoc.id}/remove`, { json: {}, headers: { "If-Match": `"${rev2}"` } });
        check("employee docs HOLD: after the hold is released the HR removal succeeds", rel.status < 300, brief(rel));
      } else say("INFO", `employee docs HOLD: not run (add=${heldAdd.ok} doc=${Boolean(heldDoc)} script=${Boolean(process.env.P11_MF_HOLD_SCRIPT)})`);
      // HR removal (no hold) then download refused
      if (hrDoc) {
        const fresh = (await admin.R("GET", EF)).json;
        const rev = fresh.documents.find((d: any) => d.id === hrDoc.id)?.revision;
        const rm = await admin.R("POST", `${EF}/documents/${hrDoc.id}/remove`, { json: {}, headers: { "If-Match": `"${rev}"` } });
        check("employee docs: HR removes the document (no hold) -> 2xx", rm.status < 300, brief(rm));
        const dl = await admin.R("GET", `${EF}/documents/${hrDoc.id}/download`);
        check("employee docs: download after removal refused (404/409/410)", dl.status >= 400, String(dl.status));
        const stillListed = ((await admin.R("GET", EF)).json?.documents as any[]).find((d) => d.id === hrDoc.id);
        check("employee docs: removed document is DELETED or gone", !stillListed || stillListed.status === "DELETED", String(stillListed?.status));
      }
      // revoke -> sealed again
      const revoke = await owner.R("POST", `/api/v1/companies/${cid}/employee-grants/${grantId}/revoke`, { json: {} });
      check("employee docs: Owner revokes the HR grant", revoke.status < 300, brief(revoke));
      const afterRevoke = await admin.R("GET", `${EF}`);
      check("employee file: after revoke the former HR holder sees it sealed", afterRevoke.json?.status === "sealed", String(afterRevoke.json?.status));
      say("INFO", "employee docs: retention-hold removal (409 SENSITIVE_ERASURE_DISPOSITION_REQUIRED) - see HOLD section below");
    } finally {
      writeReport("company");
    }
  });
});

// ════════════════════════════════════════════════ PERSONAL ════════════════════════════════════════════════
describe.skipIf(!live || PART !== "personal")("P11 Personal files (task attachments, voice) - live, real ClamAV", () => {
  it("journey", { timeout: 1_500_000 }, async () => {
    try {
      const a = await session(accounts![0]!);
      const b = await session(accounts![4]!);
      const today = todayOf();
      const tasks = createApiTasksRepository(a.client, { today: () => today, fallback: { listAreas: async () => [] } } as any) as any;
      const files = createApiTaskFilesRepository(a.client);
      const task = await tasks.create({ title: `p11 files ${Date.now()}`, date: today, priority: "none", labels: [] });
      const tid = task.id as string;
      say("SECTION", "(4) Personal task attachments");
      for (const [label, bytes, name, type] of [["txt", TXT, "p11.txt", "text/plain"], ["pdf", PDF, "p11.pdf", "application/pdf"], ["png", PNG, "p11.png", "image/png"], ["jpeg", JPG, "p11.jpg", "image/jpeg"]] as const) {
        const up = await tryit(() => files.upload(tid, file(bytes, name, type)));
        check(`personal task file ${label}: upload (create->bytes->scan->READY->bind) via the Client`, up.ok && up.value.status === "ready", up.ok ? JSON.stringify(up.value).slice(0, 120) : code(up.error));
        if (up.ok) {
          const dl = await tryit(() => files.download(up.value.fileId));
          check(`personal task file ${label}: download via signed link, bytes identical`, dl.ok && same(await blobBytes(dl.value), bytes), dl.ok ? `${dl.value.size}` : code(dl.error));
        }
      }
      const list = await files.list(tid);
      check("personal task files: list shows the 4 ready attachments", list.filter((f) => f.status === "ready").length === 4, list.map((f) => `${f.name}:${f.status}`).join(","));
      // outsider / other user
      const target = list[0]!;
      const otherDl = await b.R("POST", `/api/v1/files/${target.fileId}/complete`, { json: {} });
      check("personal: another user cannot renew the download link of my file (403/404)", otherDl.status === 403 || otherDl.status === 404, brief(otherDl));
      const mine = await a.R("POST", `/api/v1/files/${target.fileId}/complete`, { json: {} });
      const dlUrl = mine.json?.download?.url as string | undefined;
      check("personal: owner gets a signed relative download link", mine.status === 200 && Boolean(dlUrl), brief(mine));
      if (dlUrl) {
        const withOther = await b.R("GET", dlUrl);
        check("personal: another user cannot use my signed link (403/404)", withOther.status === 403 || withOther.status === 404, String(withOther.status));
        const noSession = await jar()("GET", dlUrl);
        check("personal: the signed link without a session is refused", noSession.status >= 400, String(noSession.status));
        const tampered = await a.R("GET", dlUrl.replace(/signature=[^&]+/, "signature=deadbeef"));
        check("personal: a tampered signature is refused", tampered.status >= 400, String(tampered.status));
        const noSig = await a.R("GET", `/api/v1/files/${target.fileId}/download`);
        check("personal: download without expires/signature is refused", noSig.status >= 400, String(noSig.status));
      }
      const otherDel = await b.R("DELETE", `/api/v1/files/${target.fileId}`);
      check("personal: another user cannot delete my file (403/404)", otherDel.status === 403 || otherDel.status === 404, brief(otherDel));
      const otherAttach = await b.R("GET", `/api/v1/tasks/${tid}/attachments`);
      check("personal: another user cannot list my task attachments (403/404)", otherAttach.status === 403 || otherAttach.status === 404, brief(otherAttach));
      // remove (detach + delete): deleteFile
      const rm = await tryit(() => files.remove(tid, target.fileId));
      check("personal task file: remove = detach then DELETE /files/{id} succeeds", rm.ok, rm.ok ? "" : code(rm.error));
      const gone = await a.R("POST", `/api/v1/files/${target.fileId}/complete`, { json: {} });
      check("personal task file: after removal the file is gone (404/409/410)", gone.status >= 400, brief(gone));
      check("personal task file: list no longer shows it", !(await files.list(tid)).some((f) => f.fileId === target.fileId));
      // detach only keeps the file (adapter contract)
      const second = list[1]!;
      await files.detach(tid, second.fileId);
      const stillThere = await a.R("POST", `/api/v1/files/${second.fileId}/complete`, { json: {} });
      check("personal task file: detach alone keeps the file bytes (renewable link 200)", stillThere.status === 200, brief(stillThere));
      const delAlone = await a.R("DELETE", `/api/v1/files/${second.fileId}`);
      say("INFO", `personal: DELETE /files/{id} on a detached file -> ${delAlone.status}`);
      const undoProbe = await a.R("POST", `/api/v1/files/${second.fileId}/undo`, { json: {} });
      say("INFO", `personal: there is no personal file Undo route (POST /files/{id}/undo -> ${undoProbe.status}); the server-side 10 s Undo (BE-07) exists only for Project/Team files, tested in the project/team parts`);
      // adapter negatives
      const zip = await tryit(() => files.upload(tid, file(ZIP, "x.zip", "application/zip")));
      check("personal task file: zip refused by the Client", !zip.ok, zip.ok ? "ALLOWED" : code(zip.error));
      const eic = await tryit(() => files.upload(tid, file(EICAR, "eicar.txt", "text/plain")));
      check("personal task file: EICAR upload refused via the Client, never attached", !eic.ok, eic.ok ? "ALLOWED" : code(eic.error));
      const eicAtt = (await files.list(tid)).filter((f) => /eicar/.test(f.name));
      check("personal task file: no EICAR attachment is READY", eicAtt.every((f) => f.status !== "ready"), eicAtt.map((f) => f.status).join(",") || "not listed");
      const big = await tryit(() => files.upload(tid, file(Buffer.alloc(10 * MIB + 1, 0x20), "big.txt", "text/plain")));
      check("personal task file: oversize refused by the Client", !big.ok, big.ok ? "ALLOWED" : code(big.error));
      // raw matrix on /files/uploads
      await matrix("personal-file", {
        create: (spec) => a.R("POST", "/api/v1/files/uploads", { json: { filename: spec.name, mimeType: spec.mime, expectedSize: spec.size ?? spec.bytes.length } }),
        complete: (created, spec) => a.R("POST", `/api/v1/files/${created.json.id}/complete`, { body: spec.bytes }),
        status: async (created) => {
          const r = await a.R("POST", `/api/v1/files/${created.json.id}/complete`, { json: {} });
          return r.json?.status ?? `http ${r.status}`;
        },
        cleanup: async (created) => void (await a.R("DELETE", `/api/v1/files/${created.json.id}`)),
      });
      // EICAR then try to bind to a task by id
      const eicRaw = await a.R("POST", "/api/v1/files/uploads", { json: { filename: "e.txt", mimeType: "text/plain", expectedSize: EICAR.length } });
      await a.R("POST", `/api/v1/files/${eicRaw.json.id}/complete`, { body: EICAR });
      const bind = await a.R("PUT", `/api/v1/tasks/${tid}/attachments/${eicRaw.json.id}`, { json: {}, headers: { "If-Match": `"${(await a.R("GET", `/api/v1/tasks/${tid}`)).json.revision}"` } });
      check("personal: an EICAR (REJECTED) file cannot be bound to a task", bind.status >= 400, brief(bind));
      const unfinished = await a.R("POST", "/api/v1/files/uploads", { json: { filename: "u.txt", mimeType: "text/plain", expectedSize: 4 } });
      const bindInit = await a.R("PUT", `/api/v1/tasks/${tid}/attachments/${unfinished.json.id}`, { json: {}, headers: { "If-Match": `"${(await a.R("GET", `/api/v1/tasks/${tid}`)).json.revision}"` } });
      check("personal: an INITIATED (never completed) file cannot be bound to a task", bindInit.status >= 400, brief(bindInit));
      const delInit = await a.R("DELETE", `/api/v1/files/${unfinished.json.id}`);
      check("personal: an unfinished upload can be cancelled (DELETE /files/{id})", delInit.status < 300, brief(delInit));

      say("SECTION", "(5) Personal voice");
      const vMatrixSpec = { name: "voice.wav", mime: "audio/wav", bytes: wav() };
      const vcreate = await a.R("POST", "/api/v1/files/voice/uploads", { json: { filename: vMatrixSpec.name, mimeType: vMatrixSpec.mime, expectedSize: vMatrixSpec.bytes.length } });
      check("voice: POST /files/voice/uploads -> INITIATED", vcreate.status < 300 && vcreate.json?.status === "INITIATED", brief(vcreate));
      const vdone = await a.R("POST", `/api/v1/files/voice/${vcreate.json.id}/complete`, { body: vMatrixSpec.bytes });
      check("voice: complete(real WAV) -> READY", vdone.status === 200 && vdone.json?.status === "READY", brief(vdone));
      const vrenew = await a.R("POST", `/api/v1/files/voice/${vcreate.json.id}/complete`, { json: {} });
      const vurl = vrenew.json?.download?.url as string | undefined;
      check("voice: complete({}) renews a signed download link", vrenew.status === 200 && Boolean(vurl), brief(vrenew));
      if (vurl) {
        const vdl = await a.R("GET", vurl);
        check("voice: download bytes identical (WAV)", vdl.status === 200 && same(vdl.bytes, vMatrixSpec.bytes), `${vdl.status} ${vdl.type} ${vdl.bytes.length}`);
        const other = await b.R("GET", vurl);
        check("voice: another user cannot use my signed link (403/404)", other.status === 403 || other.status === 404, String(other.status));
        const anon = await jar()("GET", vurl);
        check("voice: signed link without a session refused", anon.status >= 400, String(anon.status));
      }
      const otherRenew = await b.R("POST", `/api/v1/files/voice/${vcreate.json.id}/complete`, { json: {} });
      check("voice: another user cannot renew my link (403/404)", otherRenew.status === 403 || otherRenew.status === 404, brief(otherRenew));
      // bind to a capture, detach, DELETE
      const cap = await a.R("POST", "/api/v1/capture", { json: { id: crypto.randomUUID(), type: "VOICE_MEMO", voiceFileId: vcreate.json.id, text: "p11 voice", origin: "voice" } });
      say("INFO", `voice: POST /capture with voiceFileId -> ${brief(cap)}`);
      const vdel = await a.R("DELETE", `/api/v1/files/voice/${vcreate.json.id}`);
      say("INFO", `voice: DELETE /files/voice/{id} while attached to a capture -> ${vdel.status} ${vdel.json?.code ?? ""}`);
      if (cap.status < 300) {
        const capNow = await a.R("GET", `/api/v1/capture/${cap.json.id}`);
        const detach = await a.R("PATCH", `/api/v1/capture/${cap.json.id}`, { json: { voiceFileId: null }, headers: { "If-Match": `"${capNow.json?.revision}"` } });
        check("voice: detaching the voice file from the capture succeeds", detach.status < 300, brief(detach));
        await sleep(8000);
        const afterDetach = await a.R("POST", `/api/v1/files/voice/${vcreate.json.id}/complete`, { json: {} });
        say("INFO", `voice: file after detach (worker cleanup intent) -> ${brief(afterDetach)}`);
      }
      const eicV = await a.R("POST", "/api/v1/files/voice/uploads", { json: { filename: "e.wav", mimeType: "audio/wav", expectedSize: EICAR.length } });
      const eicVDone = await a.R("POST", `/api/v1/files/voice/${eicV.json?.id}/complete`, { body: EICAR });
      check("voice: EICAR bytes labelled audio/wav never READY", eicVDone.json?.status !== "READY", brief(eicVDone));
      const zipV = await a.R("POST", "/api/v1/files/voice/uploads", { json: { filename: "z.wav", mimeType: "application/zip", expectedSize: ZIP.length } });
      check("voice: zip mime refused at create", zipV.status >= 400, brief(zipV));
      const fakeV = await a.R("POST", "/api/v1/files/voice/uploads", { json: { filename: "f.wav", mimeType: "audio/wav", expectedSize: 200 } });
      const fakeVDone = await a.R("POST", `/api/v1/files/voice/${fakeV.json?.id}/complete`, { body: Buffer.alloc(200, 65) });
      check("voice: non-WAV bytes labelled audio/wav never READY", fakeVDone.json?.status !== "READY", brief(fakeVDone));
      const bigV = await a.R("POST", "/api/v1/files/voice/uploads", { json: { filename: "b.wav", mimeType: "audio/wav", expectedSize: 10 * MIB + 1 } });
      check("voice: declared 10 MiB+1 refused at create", bigV.status >= 400, brief(bigV));
      const bigW = wav(400, 8000);
      say("INFO", `voice: a ${bigW.length}-byte WAV (long): size limit probe`);
      const bigVc = await a.R("POST", "/api/v1/files/voice/uploads", { json: { filename: "long.wav", mimeType: "audio/wav", expectedSize: bigW.length } });
      say("INFO", `voice: long WAV create -> ${brief(bigVc)}`);
    } finally {
      writeReport("personal");
    }
  });
});

// ════════════════════════════════════════════════ PROJECT ════════════════════════════════════════════════
describe.skipIf(!live || PART !== "project")("P11 Project files (library, content files, versions, Undo) - live, real ClamAV", () => {
  it("journey", { timeout: 1_700_000 }, async () => {
    try {
      const [ownerS, memberS, viewerS, outS] = [await session(accounts![0]!), await session(accounts![2]!), await session(accounts![5]!), await session(accounts![4]!)];
      const repos = (s: Sess) => createApiProjectRepositories(s.client, { today: todayOf }) as any;
      const [PO, PM, PV] = [ownerS, memberS, viewerS].map(repos) as any[];
      const stamp = Date.now().toString(36).slice(-4).toUpperCase();
      const project = await PO.projectCreate.create({ name: `P11 files ${stamp}`, key: `F${stamp}`, startDate: todayOf(), endDate: todayOf(), template: "kanban", attemptId: crypto.randomUUID() });
      const pid = project.id as string;
      for (const [s, repo, role] of [[memberS, PM, "member"], [viewerS, PV, "viewer"]] as const) {
        const before = new Set((await repo.invitations.listMine()).map((o: any) => o.id));
        await PO.memberInvites.send(pid, [s.account.email], role);
        const offer = (await repo.invitations.listMine()).find((o: any) => !before.has(o.id));
        await repo.invitations.accept(offer.id);
        await sleep(1500);
      }
      say("INFO", `fixture: project ${pid.slice(0, 8)} owner / member / viewer / outsider`);
      const F = PO.files, FM = PM.files, FV = PV.files;
      say("SECTION", "(6) Project files (library)");
      const cfg = await F.config(pid);
      say("INFO", `project files config maxBytes=${cfg.maxBytes}`);
      const results: Record<string, any> = {};
      for (const [label, bytes, name, type] of [["txt", TXT, "p11.txt", "text/plain"], ["pdf", PDF, "p11.pdf", "application/pdf"], ["png", PNG, "p11.png", "image/png"]] as const) {
        const up = await tryit(() => F.upload(pid, { name, folderId: null, file: file(bytes, name, type) }));
        check(`project file ${label}: owner upload -> READY`, up.ok && up.value.state === "ready", up.ok ? `${up.value.state} v${up.value.version}` : code(up.error));
        if (up.ok) {
          results[label] = up.value;
          const dl = await tryit(() => F.download(pid, up.value.id));
          check(`project file ${label}: download bytes identical`, dl.ok && same(await blobBytes(dl.value), bytes), dl.ok ? "" : code(dl.error));
        }
      }
      // new version + restore
      if (results.txt) {
        const v2Bytes = Buffer.from("p11 version two\n");
        const v2 = await tryit(() => F.upload(pid, { name: "p11.txt", folderId: null, asNewVersionOf: results.txt.id, file: file(v2Bytes, "p11.txt", "text/plain") }));
        check("project file: upload a NEW VERSION (v2) -> READY, current = 2", v2.ok && v2.value.version === 2 && v2.value.state === "ready", v2.ok ? `v${v2.value.version}` : code(v2.error));
        const dl2 = await tryit(() => F.download(pid, results.txt.id));
        check("project file: download returns the current (v2) bytes", dl2.ok && same(await blobBytes(dl2.value), v2Bytes));
        const restored = await tryit(() => F.restoreVersion(pid, results.txt.id, 1));
        check("project file: restore v1 as a new version (v3) READY", restored.ok && restored.value.version === 3, restored.ok ? `v${restored.value.version}` : code(restored.error));
        const dl3 = await tryit(() => F.download(pid, results.txt.id));
        check("project file: after restore the current bytes equal v1", dl3.ok && same(await blobBytes(dl3.value), TXT));
      }
      // member can upload, viewer cannot
      const memberUp = await tryit(() => FM.upload(pid, { name: "member.txt", folderId: null, file: file(TXT, "member.txt", "text/plain") }));
      say(memberUp.ok ? "INFO" : "INFO", `project file: plain MEMBER uploads to the project library -> ${memberUp.ok ? memberUp.value.state : code(memberUp.error)} (upload needs work.manage on the PROJECT target; members attach files to their TASK targets)`);
      const viewerUp = await tryit(() => FV.upload(pid, { name: "viewer.txt", folderId: null, file: file(TXT, "viewer.txt", "text/plain") }));
      check("project file: VIEWER cannot upload (refused)", !viewerUp.ok, viewerUp.ok ? "ALLOWED" : code(viewerUp.error));
      if (results.pdf) {
        const viewerDl = await tryit(() => FV.download(pid, results.pdf.id));
        check("project file: viewer downloads a READY file, bytes identical", viewerDl.ok && same(await blobBytes(viewerDl.value), PDF), viewerDl.ok ? "" : code(viewerDl.error));
        const viewerRm = await tryit(() => FV.remove(pid, results.pdf.id));
        check("project file: viewer cannot delete (refused)", !viewerRm.ok, viewerRm.ok ? "ALLOWED" : code(viewerRm.error));
        const outsiderDl = await outS.R("GET", `/api/v1/projects/${pid}/files/${results.pdf.id}/versions`);
        check("project file: outsider cannot read the file versions (403/404)", outsiderDl.status === 403 || outsiderDl.status === 404, brief(outsiderDl));
        const ver = await ownerS.R("GET", `/api/v1/projects/${pid}/files/${results.pdf.id}/versions`);
        const vid = ver.json?.items?.[0]?.id;
        if (vid) {
          const dlRaw = `/api/v1/projects/${pid}/files/${results.pdf.id}/versions/${vid}/download`;
          const o = await outS.R("GET", dlRaw);
          check("project file: outsider download refused (403/404)", o.status === 403 || o.status === 404, String(o.status));
          const anon = await jar()("GET", dlRaw);
          check("project file: download without a session refused (401)", anon.status === 401, String(anon.status));
        }
        const outUp = await outS.R("POST", `/api/v1/projects/${pid}/files`, { json: { id: crypto.randomUUID(), filename: "o.txt", mimeType: "text/plain", expectedSize: 3, target: { kind: "PROJECT", id: pid }, folderId: null } });
        check("project file: outsider create refused (403/404)", outUp.status === 403 || outUp.status === 404, brief(outUp));
        const viewerRaw = await viewerS.R("POST", `/api/v1/projects/${pid}/files`, { json: { id: crypto.randomUUID(), filename: "v.txt", mimeType: "text/plain", expectedSize: 3, target: { kind: "PROJECT", id: pid }, folderId: null } });
        check("project file: VIEWER raw create refused (403)", viewerRaw.status === 403 || viewerRaw.status === 404, brief(viewerRaw));
      }
      // delete + server Undo (BE-07)
      say("SECTION", "(6b) Project file delete + server Undo (BE-07, 10 s)");
      if (results.png) {
        const removal = await tryit(() => F.remove(pid, results.png.id));
        check("project file: delete returns a server undoUntil deadline", removal.ok && Date.parse(removal.value.undoUntil) > Date.now() - 1000, removal.ok ? `${removal.value.undoUntil} (+${Math.round((Date.parse(removal.value.undoUntil) - Date.now()) / 1000)}s)` : code(removal.error));
        if (removal.ok) {
          const rawList = await ownerS.R("GET", `/api/v1/projects/${pid}/content/PROJECT/${pid}/files?limit=100`);
          const rawItem = rawList.json?.items?.find((i: any) => i.id === results.png.id);
          const rawMeta = await ownerS.R("GET", `/api/v1/projects/${pid}/files/${results.png.id}/metadata`);
          say("INFO", `project file: raw during Undo window: content list item status=${rawItem?.status ?? "absent"} undoUntil=${rawItem?.undoUntil ?? "-"}; library metadata -> ${rawMeta.status}`);
          const listed = await F.list(pid);
          check("project file: a deleted file is not in the live list", !listed.files.some((f: any) => f.id === results.png.id));
          say(listed.removed.some((r: any) => r.fileId === results.png.id) ? "INFO" : "FINDING", `project file: after a reload (list()) the deleted file is ${listed.removed.some((r: any) => r.fileId === results.png.id) ? "offered" : "NOT offered"} under removed; the Backend hides a DELETED root from the content list and answers 404 on library metadata, so the Client's reload-Undo offer (api-project-files-repository.ts:187-194) cannot trigger; the in-session Undo works`);
          const dlDeleted = await tryit(() => F.download(pid, results.png.id));
          check("project file: a deleted file cannot be downloaded during the Undo window", !dlDeleted.ok, dlDeleted.ok ? "ALLOWED" : code(dlDeleted.error));
          const viewerUndo = await tryit(() => FV.undoRemove(pid, removal.value));
          check("project file: VIEWER cannot Undo (refused)", !viewerUndo.ok, viewerUndo.ok ? "ALLOWED" : code(viewerUndo.error));
          const outUndo = await outS.R("POST", `/api/v1/projects/${pid}/content/PROJECT/${pid}/files/${results.png.id}/undo-delete`, { json: {}, headers: { "If-Match": `"${removal.value.revision}"` } });
          check("project file: outsider cannot Undo (403/404)", outUndo.status === 403 || outUndo.status === 404, brief(outUndo));
          const undo = await tryit(() => F.undoRemove(pid, removal.value));
          check("project file: owner Undo inside the window restores the file", undo.ok, undo.ok ? "" : code(undo.error));
          const back = await tryit(() => F.download(pid, results.png.id));
          check("project file: after Undo the download works again, bytes identical", back.ok && same(await blobBytes(back.value), PNG), back.ok ? "" : code(back.error));
        }
      }
      if (results.pdf) {
        const removal = await F.remove(pid, results.pdf.id);
        const t0 = Date.now();
        const waitMs = Math.max(0, Date.parse(removal.undoUntil) - Date.now()) + 4000;
        say("INFO", `project file: deleted pdf, waiting ${Math.round(waitMs / 1000)} s for the Undo window to close`);
        await sleep(waitMs);
        const late = await tryit(() => F.undoRemove(pid, removal));
        check("project file: Undo AFTER the window is refused (409/410/404)", !late.ok, late.ok ? "ALLOWED" : code(late.error));
        const listed = await F.list(pid);
        check("project file: after expiry the file is gone (not live, not in removed)", !listed.files.some((f: any) => f.id === results.pdf.id) && !listed.removed.some((r: any) => r.fileId === results.pdf.id), `waited ${Math.round((Date.now() - t0) / 1000)}s`);
        const gone = await tryit(() => F.download(pid, results.pdf.id));
        check("project file: bytes unreachable after expiry", !gone.ok, gone.ok ? "ALLOWED" : code(gone.error));
      }
      // negatives: Client + raw
      say("SECTION", "(6c) Project file negatives");
      const zip = await tryit(() => F.upload(pid, { name: "x.zip", folderId: null, file: file(ZIP, "x.zip", "application/zip") }));
      check("project file: zip refused by the Client (type not allowed)", !zip.ok, zip.ok ? "ALLOWED" : code(zip.error));
      const eic = await tryit(() => F.upload(pid, { name: "eicar.txt", folderId: null, file: file(EICAR, "eicar.txt", "text/plain") }));
      const eicList = (await F.list(pid)).files.filter((f: any) => f.name === "eicar.txt");
      check("project file: EICAR upload -> blocked state or error, never ready/downloadable", (eic.ok ? eic.value.state !== "ready" : true) && eicList.every((f: any) => f.state !== "ready"), eic.ok ? `state ${eic.value.state}` : code(eic.error));
      for (const f of eicList) {
        const dl = await tryit(() => F.download(pid, f.id));
        check("project file: the EICAR file cannot be downloaded", !dl.ok, dl.ok ? "ALLOWED" : code(dl.error));
      }
      const big = await tryit(() => F.upload(pid, { name: "big.txt", folderId: null, file: file(Buffer.alloc(cfg.maxBytes + 1, 0x20), "big.txt", "text/plain") }));
      check("project file: oversize refused by the Client", !big.ok, big.ok ? "ALLOWED" : code(big.error));
      await matrix("project-file", {
        create: (spec) => ownerS.R("POST", `/api/v1/projects/${pid}/files`, { json: { id: crypto.randomUUID(), filename: spec.name, mimeType: spec.mime, expectedSize: spec.size ?? spec.bytes.length, target: { kind: "PROJECT", id: pid }, folderId: null } }),
        complete: (created, spec) => ownerS.R("POST", `/api/v1/projects/${pid}/content/PROJECT/${pid}/files/${created.json.id}/complete`, { body: spec.bytes }),
        status: async (created) => (await ownerS.R("GET", `/api/v1/projects/${pid}/content/PROJECT/${pid}/files/${created.json.id}`)).json?.status ?? "absent",
      });
      // cancel of an INITIATED upload
      const init = await ownerS.R("POST", `/api/v1/projects/${pid}/files`, { json: { id: crypto.randomUUID(), filename: "init.txt", mimeType: "text/plain", expectedSize: 4, target: { kind: "PROJECT", id: pid }, folderId: null } });
      let cancelled = await tryit(() => F.cancel(pid, init.json.id));
      if (!cancelled.ok) {
        say("INFO", `project file: first cancel attempt failed (${code(cancelled.error)}); retrying once after 8 s (scratch Backend DB pool timeouts are logged)`);
        await sleep(8000);
        cancelled = await tryit(() => F.cancel(pid, init.json.id));
      }
      check("project file: cancel of an INITIATED upload succeeds", cancelled.ok, cancelled.ok ? "" : code(cancelled.error));
      const afterCancel = await ownerS.R("POST", `/api/v1/projects/${pid}/content/PROJECT/${pid}/files/${init.json.id}/complete`, { body: TXT });
      check("project file: complete after cancel refused", afterCancel.status >= 400, brief(afterCancel));
    } finally {
      writeReport("project");
    }
  });
});

// ════════════════════════════════════════════════ TEAM ════════════════════════════════════════════════
describe.skipIf(!live || PART !== "team")("P11 Team files (library, versions, Undo) - live, real ClamAV", () => {
  it("journey", { timeout: 1_700_000 }, async () => {
    try {
      const [ownerS, memberS, outS] = [await session(accounts![0]!), await session(accounts![2]!), await session(accounts![4]!)];
      const TO = createApiTeamRepositories(ownerS.client) as any;
      const TM = createApiTeamRepositories(memberS.client) as any;
      const stamp = Date.now().toString(36).slice(-5);
      const team = await TO.teams.create({ name: `p11-${stamp} team`, planningMode: "weekly" });
      const tid = team.id as string;
      const before = new Set((await TM.teamInvitations.listMine()).map((o: any) => o.id));
      await TO.teamInvitations.send(tid, { emails: [memberS.account.email], role: "member" });
      const offer = (await TM.teamInvitations.listMine()).find((o: any) => !before.has(o.id));
      await TM.teamInvitations.accept(offer.id);
      await sleep(1500);
      const F = TO.teamFiles, FM = TM.teamFiles;
      say("SECTION", "(7) Team files");
      const results: Record<string, any> = {};
      for (const [label, bytes, name, type] of [["txt", TXT, "p11.txt", "text/plain"], ["pdf", PDF, "p11.pdf", "application/pdf"], ["png", PNG, "p11.png", "image/png"]] as const) {
        const up = await tryit(() => F.upload(tid, { name, folderId: null, file: file(bytes, name, type) }));
        check(`team file ${label}: owner upload -> READY`, up.ok && up.value.state === "ready", up.ok ? `${up.value.state} v${up.value.version}` : code(up.error));
        if (up.ok) {
          results[label] = up.value;
          const dl = await tryit(() => F.download(tid, up.value.id));
          check(`team file ${label}: download bytes identical`, dl.ok && same(await blobBytes(dl.value), bytes), dl.ok ? "" : code(dl.error));
        }
      }
      if (results.txt) {
        const v2Bytes = Buffer.from("p11 team version two\n");
        const v2 = await tryit(() => F.upload(tid, { name: "p11.txt", folderId: null, asNewVersionOf: results.txt.id, file: file(v2Bytes, "p11.txt", "text/plain") }));
        check("team file: NEW VERSION (v2) READY, current = 2", v2.ok && v2.value.version === 2 && v2.value.state === "ready", v2.ok ? `v${v2.value.version}` : code(v2.error));
        const dl2 = await tryit(() => F.download(tid, results.txt.id));
        check("team file: download returns the current (v2) bytes", dl2.ok && same(await blobBytes(dl2.value), v2Bytes));
        const restored = await tryit(() => F.restoreVersion(tid, results.txt.id, 1));
        check("team file: restore v1 as a new version (v3) READY", restored.ok && restored.value.version === 3, restored.ok ? `v${restored.value.version}` : code(restored.error));
      }
      // file visibility: team files are private (owner of the file); member vs owner
      const memberUp = await tryit(() => FM.upload(tid, { name: "member.txt", folderId: null, file: file(TXT, "member.txt", "text/plain") }));
      check("team file: member uploads -> READY", memberUp.ok && memberUp.value.state === "ready", memberUp.ok ? "" : code(memberUp.error));
      const memberList = await FM.list(tid);
      say("INFO", `team file: member's library lists ${memberList.files.length} file(s): ${memberList.files.map((f: any) => f.name).join(",")} (owner's files are ${memberList.files.some((f: any) => f.name === "p11.pdf") ? "visible" : "private"} to the member)`);
      if (results.pdf) {
        const mDl = await tryit(() => FM.download(tid, results.pdf.id));
        say("INFO", `team file: member downloads the owner's file -> ${mDl.ok ? "allowed" : code(mDl.error)}`);
        const vers = await ownerS.R("GET", `/api/v1/teams/${tid}/files/${results.pdf.id}/versions`);
        const vid = vers.json?.items?.[0]?.id;
        if (vid) {
          const dlRaw = `/api/v1/teams/${tid}/files/${results.pdf.id}/versions/${vid}/download`;
          const o = await outS.R("GET", dlRaw);
          check("team file: outsider download refused (403/404)", o.status === 403 || o.status === 404, String(o.status));
          const anon = await jar()("GET", dlRaw);
          check("team file: download without a session refused (401)", anon.status === 401, String(anon.status));
        }
        const outCreate = await outS.R("POST", `/api/v1/teams/${tid}/files`, { json: { id: crypto.randomUUID(), versionId: crypto.randomUUID(), folderId: null, title: "o.txt", upload: { filename: "o.txt", mimeType: "text/plain", expectedSize: 3 } } });
        check("team file: outsider create refused (403/404)", outCreate.status === 403 || outCreate.status === 404, brief(outCreate));
        const memberRm = await tryit(() => FM.remove(tid, results.pdf.id));
        say("INFO", `team file: member deletes the owner's file -> ${memberRm.ok ? "ALLOWED" : code(memberRm.error)}`);
        if (memberRm.ok) await FM.undoRemove(tid, memberRm.value).catch(() => undefined);
      }
      say("SECTION", "(7b) Team file delete + server Undo (BE-07)");
      if (results.png) {
        const removal = await tryit(() => F.remove(tid, results.png.id));
        check("team file: delete returns a server undoUntil deadline", removal.ok && Date.parse(removal.value.undoUntil) > Date.now() - 1000, removal.ok ? `${removal.value.undoUntil}` : code(removal.error));
        if (removal.ok) {
          const rawT = await ownerS.R("GET", `/api/v1/teams/${tid}/files?folderId=root&limit=100`);
          const rawTi = rawT.json?.items?.find((i: any) => i.id === results.png.id);
          say("INFO", `team file: raw root list during the Undo window: item=${rawTi ? JSON.stringify({ removed: rawTi.removed, undoUntil: rawTi.undoUntil }) : "absent"} (list status ${rawT.status})`);
          const listed = await F.list(tid);
          check("team file: deleted file is not in the live list", !listed.files.some((f: any) => f.id === results.png.id));
          say(listed.removed.some((r: any) => r.fileId === results.png.id) ? "INFO" : "FINDING", `team file: after a reload (list()) the deleted file is ${listed.removed.some((r: any) => r.fileId === results.png.id) ? "offered" : "NOT offered"} under removed; Backend team-files.service.ts:346 lists removedAt:null only, so the reload-Undo offer cannot trigger; in-session Undo works`);
          const dlDeleted = await tryit(() => F.download(tid, results.png.id));
          check("team file: deleted file cannot be downloaded during the Undo window", !dlDeleted.ok, dlDeleted.ok ? "ALLOWED" : code(dlDeleted.error));
          const outUndo = await outS.R("POST", `/api/v1/teams/${tid}/files/${results.png.id}/undo-remove`, { json: {}, headers: { "If-Match": `"${removal.value.revision}"` } });
          check("team file: outsider cannot Undo (403/404)", outUndo.status === 403 || outUndo.status === 404, brief(outUndo));
          const undo = await tryit(() => F.undoRemove(tid, removal.value));
          check("team file: owner Undo inside the window restores the file", undo.ok, undo.ok ? "" : code(undo.error));
          const back = await tryit(() => F.download(tid, results.png.id));
          check("team file: after Undo the download works again, bytes identical", back.ok && same(await blobBytes(back.value), PNG), back.ok ? "" : code(back.error));
        }
      }
      if (results.pdf) {
        const removal = await F.remove(tid, results.pdf.id);
        const waitMs = Math.max(0, Date.parse(removal.undoUntil) - Date.now()) + 4000;
        say("INFO", `team file: deleted pdf, waiting ${Math.round(waitMs / 1000)} s for the Undo window to close`);
        await sleep(waitMs);
        const late = await tryit(() => F.undoRemove(tid, removal));
        check("team file: Undo AFTER the window is refused", !late.ok, late.ok ? "ALLOWED" : code(late.error));
        const listed = await F.list(tid);
        check("team file: after expiry the file is gone (not live, not removed)", !listed.files.some((f: any) => f.id === results.pdf.id) && !listed.removed.some((r: any) => r.fileId === results.pdf.id));
      }
      say("SECTION", "(7c) Team file negatives");
      const zip = await tryit(() => F.upload(tid, { name: "x.zip", folderId: null, file: file(ZIP, "x.zip", "application/zip") }));
      check("team file: zip refused by the Client", !zip.ok, zip.ok ? "ALLOWED" : code(zip.error));
      const eic = await tryit(() => F.upload(tid, { name: "eicar.txt", folderId: null, file: file(EICAR, "eicar.txt", "text/plain") }));
      const eicList = (await F.list(tid)).files.filter((f: any) => f.name === "eicar.txt");
      check("team file: EICAR upload never ready", (eic.ok ? eic.value.state !== "ready" : true) && eicList.every((f: any) => f.state !== "ready"), eic.ok ? `state ${eic.value.state}` : code(eic.error));
      for (const f of eicList) {
        const dl = await tryit(() => F.download(tid, f.id));
        check("team file: the EICAR file cannot be downloaded", !dl.ok, dl.ok ? "ALLOWED" : code(dl.error));
      }
      const cfgMax = (await ownerS.R("GET", `/api/v1/teams/${tid}/files/config`)).json?.maxBytes ?? 10 * MIB;
      const big = await tryit(() => F.upload(tid, { name: "big.txt", folderId: null, file: file(Buffer.alloc(cfgMax + 1, 0x20), "big.txt", "text/plain") }));
      check("team file: oversize refused by the Client", !big.ok, big.ok ? "ALLOWED" : code(big.error));
      await matrix("team-file", {
        create: (spec) => ownerS.R("POST", `/api/v1/teams/${tid}/files`, { json: { id: crypto.randomUUID(), versionId: crypto.randomUUID(), folderId: null, title: spec.name, upload: { filename: spec.name, mimeType: spec.mime, expectedSize: spec.size ?? spec.bytes.length } } }),
        complete: (created, spec) => ownerS.R("POST", `/api/v1/teams/${tid}/files/${created.json.id}/versions/${created.json.latest.id}/complete`, { body: spec.bytes, headers: { "If-Match": `"${created.json.latest.revision}"` } }),
        status: async (created) => (await ownerS.R("GET", `/api/v1/teams/${tid}/files/${created.json.id}/versions`)).json?.items?.[0]?.status ?? "absent",
      });
    } finally {
      writeReport("team");
    }
  });
});
