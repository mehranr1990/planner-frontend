/* eslint-disable @typescript-eslint/no-explicit-any -- live harness: raw JSON response bodies are deliberately untyped (same practice as the other *.live.test.ts files). */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiMessaging } from "./api-messaging-repository";
import { createApiTeamRepositories } from "./api-team-repositories";
import { createApiClient } from "@/api/client";
import { setPlannerTimeZone } from "@/lib/dates/zone";
import { liveConfigured } from "./live-support";
import type { MsgSource } from "../messaging-domain";

/*
 * P11 — REAL end-to-end verification of the file/media workflows of the shared modules (conversation attachments, meeting
 * attachments, announcement attachments) against the P11 stack with the REAL ClamAV scanner. No bypass, no fake verdicts.
 * Raw HTTP with a cookie jar for the file protocol; the Client adapters build the fixtures (conversation, team, meeting, announcement).
 * Accounts: P11_ACCOUNTS = { accounts: [{ email, password, name }, ...4] }   A owner/organiser · B member · C member/outsider · D other-team
 * Run: API_LIVE_* env + P11_ACCOUNTS=... P11_REPORT=... npx vitest run src/data/api/p11-shared-files.live.test.ts
 */
const ORIGIN = process.env.API_LIVE_ORIGIN ?? "";
const TRUSTED = process.env.API_LIVE_TRUSTED_ORIGIN ?? "";
const MIB = 1024 * 1024;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Account = { email: string; password: string; name: string };
const accounts = process.env.P11_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P11_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;

const lines: string[] = [];
const say = (tag: string, text: string) => {
  lines.push(`${tag.padEnd(8)} ${text}`);
};
const check = (step: string, condition: boolean, detail = "") => say(condition ? "PASS" : "FAIL", `${step}${detail ? ` — ${detail}` : ""}`);

type Res = { status: number; json: any; bytes: Buffer; type: string };
function jar(trusted = TRUSTED) {
  const cookies = new Map<string, string>();
  const req = async (method: string, path: string, opts: { json?: unknown; body?: Uint8Array; type?: string; headers?: Record<string, string>; idem?: boolean } = {}): Promise<Res> => {
    const headers: Record<string, string> = { Origin: trusted, ...(opts.headers ?? {}) };
    if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    let body: BodyInit | undefined;
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.json);
    } else if (opts.body) {
      headers["Content-Type"] = "application/octet-stream"; // the Backend takes raw bytes as octet-stream only (the Client sets the same)
      body = opts.body as unknown as BodyInit;
    }
    if (method !== "GET" && opts.idem !== false && !headers["Idempotency-Key"]) headers["Idempotency-Key"] = crypto.randomUUID();
    for (let attempt = 0; attempt < 4; attempt++) {
      const response = await fetch(ORIGIN + path, { method, headers, body });
      for (const line of response.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const index = pair!.indexOf("=");
        cookies.set(pair!.slice(0, index).trim(), pair!.slice(index + 1));
      }
      if (response.status === 429) {
        await sleep(Number(response.headers.get("Retry-After") ?? "10") * 1000 + 1500);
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
    headers.Origin = trusted;
    if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const response = await fetch(input, { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const index = pair.indexOf("=");
      cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1));
    }
    return response;
  };
  return Object.assign(req, { jarFetch });
}
type Req = ReturnType<typeof jar>;

// ── fixtures: real bytes ──
const sha = (buffer: Uint8Array) => createHash("sha256").update(buffer).digest("hex");
const TXT = Buffer.from("p11 shared file text attachment\n");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const PDF = Buffer.from("%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF\n");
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
// EICAR assembled at runtime, never written into a repository file.
const EICAR = Buffer.from(["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR-STANDARD-ANTIVIRUS", "-TEST-FILE!$H+H*"].join(""));
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0]), Buffer.alloc(40)]);

type Spec = { name: string; mime: string; kind: "FILE" | "IMAGE" | "VOICE"; bytes: Buffer };
const SPECS: Record<string, Spec> = {
  txt: { name: "p11-note.txt", mime: "text/plain", kind: "FILE", bytes: TXT },
  png: { name: "p11-pic.png", mime: "image/png", kind: "IMAGE", bytes: PNG },
  pdf: { name: "p11-doc.pdf", mime: "application/pdf", kind: "FILE", bytes: PDF },
  wav: { name: "p11-voice.wav", mime: "audio/wav", kind: "VOICE", bytes: wav() },
};

const brief = (r: Res) => `${r.status}${r.json?.code ? ` ${r.json.code}` : ""}${r.json?.status ? ` [${r.json.status}]` : ""}${r.json?.reason ? ` reason=${r.json.reason}` : ""}`;
const full = (r: Res) => `${r.status} ${r.json ? JSON.stringify(r.json).slice(0, 260) : r.bytes.toString("utf8").slice(0, 120)}`;

type Module = { name: string; create: (spec: Pick<Spec, "name" | "mime" | "kind">, size: number, id?: string, hash?: string) => { path: string; body: Record<string, unknown> }; base: string; cancelPath: (id: string) => string; complete: (id: string) => string; detail: (id: string) => string };

async function uploadFlow(req: Req, mod: Module, label: string, spec: Spec, opts: { bytes?: Buffer; size?: number; hash?: string } = {}) {
  const bytes = opts.bytes ?? spec.bytes;
  const id = crypto.randomUUID();
  const made = mod.create(spec, opts.size ?? bytes.length, id, opts.hash ?? sha(bytes));
  const created = await req("POST", made.path, { json: made.body });
  say("INFO", `${label}: create → ${brief(created)}`);
  if (created.status >= 300) return { created, id, completed: undefined as Res | undefined };
  const completed = await req("POST", mod.complete(created.json.id), { body: bytes, type: spec.mime });
  say("INFO", `${label}: complete → ${brief(completed)}${completed.status >= 400 ? ` body=${full(completed)}` : ""}`);
  return { created, id: created.json.id as string, completed };
}

describe.skipIf(!liveConfigured || !accounts || accounts.length < 4)("P11 shared files — conversation / meeting / announcement attachments (live, real ClamAV)", () => {
  it("full journey", { timeout: 1_800_000 }, async () => {
    try {
      const [accA, accB, accC, accD] = accounts!;
      const sessions: { client: ApiClient }[] = [];
      const reqs: Req[] = [];
      for (const account of accounts!.slice(0, 4)) {
        const R = jar();
        const login = await R("POST", "/api/v1/auth/sign-in/email", { json: { email: account.email, password: account.password }, idem: false });
        if (login.status !== 200) throw new Error(`sign-in ${account.email}: ${login.status}`);
        reqs.push(R);
        const client = createApiClient({ origin: ORIGIN, fetch: R.jarFetch });
        setPlannerTimeZone((await client.request("get", "/api/v1/me/settings")).data.timezone);
        sessions.push({ client });
        await sleep(1500);
      }
      const [A, B, C, D] = reqs as [Req, Req, Req, Req];
      const user = async (client: ApiClient, account: Account) => {
        const { data } = await (client as unknown as { request: (m: "get", p: string) => Promise<{ data: { user: { id: string; name: string } } }> }).request("get", "/api/v1/auth/get-session");
        return { id: data.user.id, name: account.name };
      };
      const repos = await Promise.all(sessions.map(async (s, i) => createApiMessaging(s.client, await user(s.client, accounts![i]!))));
      const [mA, mB, mC, mD] = repos as [(typeof repos)[0], (typeof repos)[0], (typeof repos)[0], (typeof repos)[0]];
      const stamp = Date.now().toString(36).slice(-5);

      // ════════════════ (1) CONVERSATION ATTACHMENTS ════════════════
      say("SECTION", "(1) conversation attachments");
      const uidOf = async (R: Req) => (await R("GET", "/api/v1/auth/get-session")).json.user.id as string;
      const ids = await Promise.all([A, B, C, D].map(uidOf));
      const group = await mA.conversations.create({ personIds: [ids[1]!, ids[2]!], name: `p11-${stamp} group`, clientOpId: crypto.randomUUID() });
      for (const repo of [mB, mC]) {
        const invitation = (await repo.conversations.invitations()).find((row) => row.conversationId === group);
        if (invitation) await repo.conversations.respondInvitation(invitation, true);
      }
      say("INFO", `fixture: group ${group.slice(0, 8)} (A admin, B+C members, D outsider)`);
      const conv: Module = {
        name: "conversation",
        base: `/api/v1/conversations/${group}/attachments`,
        create: (spec, size, id = crypto.randomUUID(), hash) => ({ path: `/api/v1/conversations/${group}/attachments`, body: { id, filename: spec.name, expectedSize: size, sha256: hash, kind: spec.kind, mimeType: spec.mime } }),
        cancelPath: (id) => `/api/v1/conversations/${group}/attachments/${id}/cancel`,
        complete: (id) => `/api/v1/conversations/${group}/attachments/${id}/complete`,
        detail: (id) => `/api/v1/conversations/${group}/attachments/${id}`,
      };
      const ready: Record<string, string> = {};
      for (const key of Object.keys(SPECS)) {
        const flow = await uploadFlow(A, conv, `conv ${key}`, SPECS[key]!);
        check(`conv ${key}: create INITIATED, complete → READY`, flow.created.status < 300 && (flow.completed?.status ?? 0) < 300 && flow.completed?.json.status === "READY", `create ${brief(flow.created)} (${flow.created.json?.status}); complete ${flow.completed ? brief(flow.completed) : "-"}`);
        if (flow.completed?.json?.status === "READY") ready[key] = flow.id;
        if ((flow.completed?.status ?? 999) < 300) {
          const detail = await A("GET", conv.detail(flow.id));
          check(`conv ${key}: GET attachment detail READY, actualSize=${SPECS[key]!.bytes.length}`, detail.status === 200 && detail.json.status === "READY" && detail.json.actualSize === SPECS[key]!.bytes.length, full(detail));
        }
      }
      // idempotent replay of create (same key/id) and complete on a READY file
      if (ready.txt) {
        const replay = await A("POST", conv.base, { json: conv.create(SPECS.txt!, TXT.length, ready.txt, sha(TXT)).body, headers: { "Idempotency-Key": "x" } });
        say("INFO", `conv txt: re-create of the same id with another key → ${brief(replay)}`);
        const again = await A("POST", conv.complete(ready.txt), { body: TXT, type: "text/plain" });
        say("INFO", `conv txt: complete again on READY → ${brief(again)}`);
      }
      // message with media (all four) from A
      const send = async (R: Req, attachments: string[], caption: string | null, replyToId?: string, convId = group) =>
        R("POST", `/api/v1/conversations/${convId}/media-messages`, { json: { id: crypto.randomUUID(), caption, attachments, ...(replyToId ? { replyToId } : {}), mentions: [] } });
      const { wav: voiceId, ...docIds } = ready;
      const msg = await send(A, Object.values(docIds), `p11-${stamp} caption alpha`);
      const mixed = await send(A, Object.values(ready), "mixed with voice");
      say("INFO", `conv: media message mixing txt+png+pdf+wav → ${mixed.status < 300 ? "accepted" : full(mixed)}`);
      const voiceMsg = voiceId ? await send(A, [voiceId], null) : undefined;
      check("conv: voice message alone (audio/wav) → 2xx", Boolean(voiceMsg && voiceMsg.status < 300), voiceMsg ? full(voiceMsg) : "no READY voice");
      check("conv: media message with txt+png+pdf → 2xx", msg.status < 300 && msg.json?.id, full(msg));
      const msgId = msg.json?.id as string;
      const tl = await B("GET", `/api/v1/conversations/${group}/media-timeline?limit=50`);
      const item = tl.json?.items?.find((i: any) => i.id === msgId);
      check("conv: B media-timeline shows the message with 3 READY attachments", tl.status === 200 && item?.attachments?.length === 3 && item.attachments.every((a: any) => a.status === "READY"), `${tl.status} attachments=${item?.attachments?.map((a: any) => `${a.kind}:${a.status}`).join(",")}`);
      const cursor = tl.json?.changeCursor as string;
      // download by member B, compare bytes
      for (const [key, attachmentId] of Object.entries(docIds)) {
        const dl = await B("GET", `/api/v1/conversations/${group}/media-messages/${msgId}/attachments/${attachmentId}/download`);
        check(`conv ${key}: B download 200 and bytes identical`, dl.status === 200 && Buffer.compare(dl.bytes, SPECS[key]!.bytes) === 0, `${dl.status} ${dl.type} len=${dl.bytes.length}/${SPECS[key]!.bytes.length}`);
      }
      if (voiceMsg?.json?.id && voiceId) {
        const dl = await B("GET", `/api/v1/conversations/${group}/media-messages/${voiceMsg.json.id}/attachments/${voiceId}/download`);
        check("conv wav: B downloads the voice message, bytes identical", dl.status === 200 && Buffer.compare(dl.bytes, SPECS.wav!.bytes) === 0, `${dl.status} ${dl.type} len=${dl.bytes.length}`);
      }
      // second message after cursor -> media-changes, recovery
      const msg2 = await send(B, [], "p11 text-ish caption only").then((r) => r);
      say("INFO", `conv: media message with 0 attachments → ${brief(msg2)} (contract: attachments must be non-empty?)`);
      const changesEdit = await B("GET", `/api/v1/conversations/${group}/media-changes?cursor=${encodeURIComponent(cursor)}&limit=50`);
      check("conv: media-changes from the timeline cursor → 200", changesEdit.status === 200, `${full(changesEdit)} | timeline keys=${Object.keys(tl.json ?? {}).join(",")} cursor=${String(cursor).slice(0, 30)}`);
      const recovery = await B("GET", `/api/v1/conversations/${group}/recovery?limit=50`);
      const recItem = recovery.json?.items?.find((i: any) => i.id === msgId);
      check("conv: recovery 200, carries the media message and a changeCursor", recovery.status === 200 && Boolean(recItem) && Boolean(recovery.json?.changeCursor), `${recovery.status} items=${recovery.json?.items?.length} mediaAttachments=${recItem?.attachments?.length ?? "n/a(text feed)"}`);
      // edit caption -> revisions + search
      const det = await A("GET", `/api/v1/conversations/${group}/media-messages/${msgId}`);
      const edit = await A("PATCH", `/api/v1/conversations/${group}/media-messages/${msgId}`, { json: { caption: `p11-${stamp} caption beta` }, headers: { "If-Match": `"${det.json?.revision}"` } });
      check("conv: A edits the media caption (If-Match) → 200", edit.status === 200, full(edit));
      const revs = await A("GET", `/api/v1/conversations/${group}/media-messages/${msgId}/revisions`);
      check("conv: media-messages/{id}/revisions → 200 with >=1 prior revision (the pre-edit caption)", revs.status === 200 && (revs.json?.items?.length ?? 0) >= 1, `${revs.status} items=${revs.json?.items?.length}`);
      const revsB = await B("GET", `/api/v1/conversations/${group}/media-messages/${msgId}/revisions`);
      say("INFO", `conv: member B reads revisions → ${revsB.status}`);
      const search = await B("GET", `/api/v1/conversations/${group}/media-search?q=${encodeURIComponent(`p11-${stamp}`)}&limit=20`);
      check("conv: media-search by caption → 200 and finds the message with its attachments", search.status === 200 && search.json?.items?.some((i: any) => i.id === msgId), `${search.status} items=${search.json?.items?.length}`);
      const searchFile = await B("GET", `/api/v1/conversations/${group}/media-search?q=${encodeURIComponent("p11-note")}&limit=20`);
      say("INFO", `conv: media-search by filename → ${searchFile.status} items=${searchFile.json?.items?.length}`);
      const changes2 = await B("GET", `/api/v1/conversations/${group}/media-changes?cursor=${encodeURIComponent(cursor)}&limit=50`);
      check("conv: media-changes after the edit lists an edit change", changes2.status === 200 && (changes2.json?.items?.length ?? 0) >= 1, `kinds=${changes2.json?.items?.map((i: any) => i.kind ?? i.change).join(",")}`);

      // threads: B replies with media to A's message
      const replyAtt = await uploadFlow(B, conv, "conv B reply png", SPECS.png!);
      const reply = replyAtt.completed?.json?.status === "READY" ? await send(B, [replyAtt.id], `p11-${stamp} reply`, msgId) : undefined;
      check("conv: B media reply in a thread → 201/200", Boolean(reply && reply.status < 300), reply ? full(reply) : "no READY attachment");
      const textReply = await B("POST", `/api/v1/conversations/${group}/messages`, { json: { id: crypto.randomUUID(), text: `p11-${stamp} text reply`, replyToId: msgId } });
      say("INFO", `conv: B text reply (POST /messages) → ${brief(textReply)}`);
      const th = await A("GET", `/api/v1/conversations/${group}/threads/${msgId}`);
      const mth = await A("GET", `/api/v1/conversations/${group}/media-threads/${msgId}`);
      check("conv: GET threads/{id} 200", th.status === 200, `${th.status} replies=${th.json?.items?.length}`);
      check("conv: GET media-threads/{id} 200 with the media reply and its READY attachment", mth.status === 200 && mth.json?.items?.some((i: any) => i.attachments?.length === 1 && i.attachments[0].status === "READY"), `${mth.status} items=${mth.json?.items?.length}`);

      // voice limits
      const tiny = await uploadFlow(A, conv, "conv voice 45 B", SPECS.wav!, { bytes: Buffer.alloc(45, 1) });
      check("conv voice: 45-byte WAV refused (<46 B)", tiny.created.status >= 400 || (tiny.completed?.status ?? 0) >= 400 || tiny.completed?.json?.status !== "READY", `create ${brief(tiny.created)} complete ${tiny.completed ? brief(tiny.completed) : "-"}`);
      const fakeWav = await uploadFlow(A, conv, "conv voice not-a-wav (txt bytes as audio/wav)", SPECS.wav!, { bytes: Buffer.alloc(200, 65) });
      check("conv voice: non-WAV bytes labelled audio/wav never READY", (fakeWav.completed?.json?.status ?? "none") !== "READY", `${fakeWav.completed ? brief(fakeWav.completed) : brief(fakeWav.created)}`);

      // negatives
      say("SECTION", "(1n) conversation negatives");
      const over = await A("POST", conv.base, { json: conv.create(SPECS.pdf!, 10 * MIB + 1).body });
      check("conv oversize (expectedSize 10 MiB+1) refused at create", over.status === 413 || over.status === 400 || over.status === 422, `status ${brief(over)}`);
      const bigBytes = Buffer.alloc(10 * MIB + 1, 0x20);
      const overFlow = await uploadFlow(A, conv, "conv oversize 10MiB+1 txt (declared small size)", SPECS.txt!, { bytes: bigBytes, size: 10, hash: sha(bigBytes) });
      check("conv oversize actual bytes never READY", overFlow.completed?.json?.status !== "READY", `actual status ${overFlow.completed ? brief(overFlow.completed) : "-"}`);
      const exact = await uploadFlow(A, conv, "conv exactly 10 MiB txt", SPECS.txt!, { bytes: Buffer.alloc(10 * MIB, 0x61) });
      say("INFO", `conv exactly 10 MiB accepted? create ${brief(exact.created)} complete ${exact.completed ? brief(exact.completed) : "-"}`);
      const zipAsFile = await A("POST", conv.base, { json: { id: crypto.randomUUID(), filename: "x.zip", expectedSize: ZIP.length, kind: "FILE", mimeType: "application/zip" } });
      check("conv zip (application/zip) refused at create 400/422", zipAsFile.status === 400 || zipAsFile.status === 422, brief(zipAsFile));
      const zipBytes = await uploadFlow(A, conv, "conv zip bytes labelled text/plain", { ...SPECS.txt!, name: "evil.txt" }, { bytes: ZIP });
      say(zipBytes.completed?.json?.status === "READY" ? "FINDING" : "INFO", `conv zip bytes declared text/plain → ${zipBytes.completed ? brief(zipBytes.completed) : brief(zipBytes.created)} (content-type sniffing result)`);
      const eic = await uploadFlow(A, conv, "conv EICAR txt", { ...SPECS.txt!, name: "eicar.txt" }, { bytes: EICAR });
      check("conv EICAR: complete refused/rejected, never READY", eic.completed !== undefined && (eic.completed.status >= 400 || eic.completed.json?.status !== "READY"), `${eic.completed ? full(eic.completed) : "-"}`);
      if (eic.created.status < 300) {
        const eicDetail = await A("GET", conv.detail(eic.id));
        say("INFO", `conv EICAR: detail after scan → ${full(eicDetail)}`);
        check("conv EICAR: attachment state is not READY (REJECTED/quarantined)", eicDetail.json?.status !== "READY", String(eicDetail.json?.status));
        const eicMsg = await send(A, [eic.id], "eicar message");
        check("conv EICAR: cannot be attached to a message", eicMsg.status >= 400, brief(eicMsg));
        const eicDl = await A("GET", `/api/v1/conversations/${group}/media-messages/${msgId}/attachments/${eic.id}/download`);
        check("conv EICAR: never downloadable", eicDl.status >= 400, `${eicDl.status} ${eicDl.json?.code ?? ""}`);
      }
      const eicPng = await uploadFlow(A, conv, "conv EICAR bytes as pdf", { ...SPECS.pdf!, name: "eicar.pdf" }, { bytes: Buffer.concat([PDF, EICAR]) });
      say("INFO", `conv EICAR embedded in a PDF → ${eicPng.completed ? full(eicPng.completed) : "-"}`);
      // size mismatch / hash mismatch
      const mism = await uploadFlow(A, conv, "conv size mismatch (expected 5, sent txt)", SPECS.txt!, { size: 5 });
      check("conv size mismatch never READY", mism.completed?.json?.status !== "READY", mism.completed ? brief(mism.completed) : "-");
      const hashBad = await uploadFlow(A, conv, "conv sha256 mismatch", SPECS.txt!, { hash: "0".repeat(64) });
      check("conv sha256 mismatch never READY", hashBad.completed?.json?.status !== "READY", hashBad.completed ? brief(hashBad.completed) : "-");
      // initiated -> cancel
      const init = await A("POST", conv.base, { json: conv.create(SPECS.txt!, TXT.length, crypto.randomUUID(), sha(TXT)).body });
      check("conv: create leaves an INITIATED attachment", init.status < 300 && init.json?.status === "INITIATED", brief(init));
      const cancelNoMatch = await A("POST", conv.cancelPath(init.json.id), { json: {} });
      say("INFO", `conv: cancel without If-Match → ${brief(cancelNoMatch)}`);
      const cancelOther = await B("POST", conv.cancelPath(init.json.id), { json: {}, headers: { "If-Match": `"${init.json.revision}"` } });
      check("conv: another member (B) cannot cancel A's INITIATED attachment (403/404)", cancelOther.status === 403 || cancelOther.status === 404, brief(cancelOther));
      const cancel = await A("POST", conv.cancelPath(init.json.id), { json: {}, headers: { "If-Match": `"${init.json.revision}"` } });
      check("conv: cancel INITIATED attachment (If-Match) → 2xx and not READY", cancel.status < 300 && cancel.json?.status !== "READY", `${brief(cancel)} ${JSON.stringify(cancel.json)?.slice(0, 120)}`);
      const afterCancel = await A("POST", conv.complete(init.json.id), { body: TXT, type: "text/plain" });
      check("conv: complete after cancel refused", afterCancel.status >= 400, brief(afterCancel));
      const cancelReady = await A("POST", conv.cancelPath(ready.txt ?? init.json.id), { json: {}, headers: { "If-Match": '"1"' } });
      say("INFO", `conv: cancel of a READY (message-linked) attachment → ${brief(cancelReady)}`);
      const unref = await uploadFlow(A, conv, "conv unreferenced READY", SPECS.txt!);
      const asDetail = await A("GET", conv.detail(unref.id));
      const cancelReadyFree = await A("POST", conv.cancelPath(unref.id), { json: {}, headers: { "If-Match": `"${asDetail.json?.revision}"` } });
      say("INFO", `conv: cancel of a READY but unreferenced attachment → ${brief(cancelReadyFree)}`);
      // authz
      const outCreate = await D("POST", conv.base, { json: conv.create(SPECS.txt!, TXT.length).body });
      check("conv outsider D: create attachment → 403/404", [403, 404].includes(outCreate.status), brief(outCreate));
      const outDl = await D("GET", `/api/v1/conversations/${group}/media-messages/${msgId}/attachments/${ready.txt}/download`);
      check("conv outsider D: download → 403/404", [403, 404].includes(outDl.status), brief(outDl));
      for (const [label, path] of [["media-timeline", `/media-timeline`], ["media-search", `/media-search?q=p11`], ["recovery", `/recovery`], ["media-changes", `/media-changes?cursor=${encodeURIComponent(cursor)}`], ["media-threads", `/media-threads/${msgId}`], ["revisions", `/media-messages/${msgId}/revisions`], ["attachment detail", `/attachments/${ready.txt}`]] as const) {
        const r = await D("GET", `/api/v1/conversations/${group}${path}`);
        check(`conv outsider D: ${label} → 403/404`, [403, 404].includes(r.status), brief(r));
      }
      const outSend = await send(D, [ready.txt!], "outsider");
      check("conv outsider D: post media message → 403/404", [403, 404].includes(outSend.status), brief(outSend));
      const crossSend = await send(B, [ready.txt!], "B reuses A's attachment");
      check("conv: B cannot attach A's READY attachment to B's message (403/404/409/422)", crossSend.status >= 400, brief(crossSend));
      // revoked access: remove C, then C cannot read/download
      const cBefore = await C("GET", `/api/v1/conversations/${group}/media-messages/${msgId}/attachments/${ready.txt}/download`);
      const cActor = (await mA.conversations.participants(group)).find((p) => p.name === accC!.name)?.id ?? ids[2]!;
      await mA.conversations.removePerson(group, cActor);
      const cAfter = await C("GET", `/api/v1/conversations/${group}/media-messages/${msgId}/attachments/${ready.txt}/download`);
      check("conv revoked: C could download before removal (200), is refused after (403/404)", cBefore.status === 200 && [403, 404].includes(cAfter.status), `before ${cBefore.status} after ${cAfter.status}`);
      const cTl = await C("GET", `/api/v1/conversations/${group}/media-timeline`);
      const cCreate = await C("POST", conv.base, { json: conv.create(SPECS.txt!, TXT.length).body });
      check("conv revoked: C media-timeline and create attachment refused", [403, 404].includes(cTl.status) && [403, 404].includes(cCreate.status), `timeline ${cTl.status} create ${cCreate.status}`);

      // control: the plain Files module (tasks) for EICAR
      {
        const started = await A("POST", "/api/v1/files/uploads", { json: { filename: "eicar.txt", mimeType: "text/plain", expectedSize: EICAR.length } });
        const done = started.status < 300 ? await A("POST", `/api/v1/files/${started.json.id}/complete`, { body: EICAR }) : started;
        say("INFO", `CONTROL plain Files module (/files/uploads) EICAR complete → ${brief(done)} (the shared modules answer 503 for the same bytes)`);
      }
      // ════════════════ team fixture ════════════════
      const reposA = createApiTeamRepositories(sessions[0]!.client);
      const reposB = createApiTeamRepositories(sessions[1]!.client);
      let team: Awaited<ReturnType<typeof reposA.teams.create>> | undefined;
      for (let attempt = 0; attempt < 3 && !team; attempt++) {
        try {
          team = await reposA.teams.create({ name: `p11-${stamp} team ${attempt}`, planningMode: "weekly" });
        } catch (error) {
          say("FINDING", `team create/summary attempt ${attempt} failed: ${(error as Error).message}`);
          await sleep(3000);
        }
      }
      if (!team) throw new Error("no team");
      await reposA.teamInvitations.send(team.id, { emails: [accB!.email], role: "member" });
      const offer = (await reposB.teamInvitations.listMine())[0];
      if (!offer) throw new Error("no team offer for B");
      await reposB.teamInvitations.accept(offer.id);
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await createApiTeamRepositories(sessions[3]!.client).teams.create({ name: `p11-${stamp} other ${attempt}`, planningMode: "weekly" });
          break;
        } catch (error) {
          say("FINDING", `other-team create attempt ${attempt} failed: ${(error as Error).message}`);
          await sleep(3000);
        }
      }
      const source: MsgSource = { kind: "team", workspaceId: team.id, name: team.name };
      say("INFO", `fixture: team ${team.id.slice(0, 8)} (A owner, B member, C none, D owns another team)`);

      // ════════════════ (2) MEETING ATTACHMENTS ════════════════
      say("SECTION", "(2) meeting attachments");
      const people = await mA.meetings.invitable(source);
      const bActor = people.find((p) => p.name === accB!.name)?.id;
      const meetingId = await mA.meetings.create({ title: `p11-${stamp} meeting`, source, start: new Date(Date.now() + 3_600_000).toISOString(), end: new Date(Date.now() + 7_200_000).toISOString(), inviteeIds: bActor ? [bActor] : [], link: null, clientOpId: crypto.randomUUID() });
      await mB.meetings.rsvp(meetingId, "going");
      const meet: Module = {
        name: "meeting",
        base: `/api/v1/meetings/${meetingId}/attachments`,
        create: (spec, size, id = crypto.randomUUID(), hash) => ({ path: `/api/v1/meetings/${meetingId}/attachments`, body: { id, filename: spec.name, expectedSize: size, sha256: hash, mimeType: spec.mime } }),
        cancelPath: (id) => `/api/v1/meetings/${meetingId}/attachments/${id}/cancel`,
        complete: (id) => `/api/v1/meetings/${meetingId}/attachments/${id}/complete`,
        detail: (id) => `/api/v1/meetings/${meetingId}/attachments/${id}`,
      };
      const mReady: Record<string, string> = {};
      for (const key of ["txt", "png", "pdf"]) {
        const flow = await uploadFlow(A, meet, `meet ${key} (organiser)`, SPECS[key]!);
        check(`meet ${key}: organiser create → complete READY`, (flow.completed?.status ?? 999) < 300 && flow.completed?.json.status === "READY", `${brief(flow.created)} / ${flow.completed ? brief(flow.completed) : "-"}`);
        if (flow.completed?.json?.status === "READY") mReady[key] = flow.id;
      }
      const memberFile = await uploadFlow(B, meet, "meet txt (participant B)", { ...SPECS.txt!, name: "p11-b.txt" });
      check("meet: participant B can upload own READY file", memberFile.completed?.json?.status === "READY", memberFile.completed ? brief(memberFile.completed) : brief(memberFile.created));
      const listA = await A("GET", `${meet.base}?limit=50`);
      const listB = await B("GET", `${meet.base}?limit=50`);
      const idsOf = (r: Res) => (r.json?.items ?? []).map((i: any) => i.id) as string[];
      say("INFO", `meet: list as organiser ${listA.status} ${idsOf(listA).length} items; as B ${listB.status} ${idsOf(listB).length} items; B sees organiser's file before share: ${idsOf(listB).includes(mReady.txt!)}; A sees B's private file: ${idsOf(listA).includes(memberFile.id)}`);
      const detBeforeShare = await B("GET", meet.detail(mReady.txt!));
      check("meet: before share B cannot read A's unshared file (403/404)", [403, 404].includes(detBeforeShare.status) || !idsOf(listB).includes(mReady.txt!), `detail ${brief(detBeforeShare)} inList=${idsOf(listB).includes(mReady.txt!)}`);
      const dlBeforeShare = await B("GET", `${meet.detail(mReady.txt!)}/download`);
      check("meet: before share B download refused", dlBeforeShare.status >= 400, brief(dlBeforeShare));
      // share
      const aDet = await A("GET", meet.detail(mReady.txt!));
      const shareBy = async (R: Req, id: string, rev: number | string) => R("POST", `${meet.base}/${id}/share`, { json: {}, headers: { "If-Match": `"${rev}"` } });
      const bShare = await shareBy(B, mReady.txt!, aDet.json?.revision);
      check("meet: participant B (non-organiser) share → 403/404", [403, 404].includes(bShare.status), brief(bShare));
      const bShareOwn = await shareBy(B, memberFile.id, (await B("GET", meet.detail(memberFile.id))).json?.revision);
      check("meet: B cannot share even own file (organiser only) → 403", [403, 404].includes(bShareOwn.status), brief(bShareOwn));
      const dShare = await shareBy(D, mReady.txt!, aDet.json?.revision);
      check("meet: other-team user D share → 403/404", [403, 404].includes(dShare.status), brief(dShare));
      const aShareOthers = await shareBy(A, memberFile.id, (await A("GET", meet.detail(memberFile.id))).json?.revision);
      say("INFO", `meet: organiser shares B's private file → ${brief(aShareOthers)} (rule: own READY only)`);
      check("meet: organiser cannot share another user's file (403/404/409)", aShareOthers.status >= 400, brief(aShareOthers));
      const share = await shareBy(A, mReady.txt!, aDet.json?.revision);
      say("INFO", `meet: share response keys ${Object.keys(share.json ?? {}).join(",")}; shared flag in list: ${JSON.stringify(((await A("GET", `${meet.base}?limit=50`)).json?.items ?? []).filter((i: any) => i.id === mReady.txt).map((i: any) => i.shared))}`);
      check("meet: organiser shares own READY file → 2xx", share.status < 300, full(share));
      const share2 = await shareBy(A, mReady.txt!, share.json?.revision);
      check("meet: sharing again (already shared) refused (409/422)", share2.status === 409 || share2.status === 422 || share2.status === 400, brief(share2));
      const staleShare = await shareBy(A, mReady.png!, "99");
      check("meet: share with stale If-Match → 409/412", [409, 412].includes(staleShare.status), brief(staleShare));
      const listB2 = await B("GET", `${meet.base}?limit=50`);
      check("meet: after share B sees the shared file in the list", idsOf(listB2).includes(mReady.txt!) && !idsOf(listB2).includes(mReady.png!), `B sees ${idsOf(listB2).length}: shared=${idsOf(listB2).includes(mReady.txt!)} unshared=${idsOf(listB2).includes(mReady.png!)}`);
      const dlShared = await B("GET", `${meet.detail(mReady.txt!)}/download`);
      check("meet: B downloads the shared file, bytes identical", dlShared.status === 200 && Buffer.compare(dlShared.bytes, TXT) === 0, `${dlShared.status} len=${dlShared.bytes.length}`);
      const dlOwn = await A("GET", `${meet.detail(mReady.pdf!)}/download`);
      check("meet: organiser downloads own unshared pdf", dlOwn.status === 200 && Buffer.compare(dlOwn.bytes, PDF) === 0, `${dlOwn.status}`);
      const dlOutsider = await C("GET", `${meet.detail(mReady.txt!)}/download`);
      const dlOtherTeam = await D("GET", `${meet.detail(mReady.txt!)}/download`);
      check("meet: non-member C / other-team D download shared file → 403/404", [403, 404].includes(dlOutsider.status) && [403, 404].includes(dlOtherTeam.status), `C ${dlOutsider.status} D ${dlOtherTeam.status}`);
      for (const [label, R] of [["C", C], ["D", D]] as const) {
        const l = await R("GET", `${meet.base}?limit=50`);
        const c = await R("POST", meet.base, { json: meet.create(SPECS.txt!, TXT.length, crypto.randomUUID()).body });
        check(`meet: ${label} list / create attachment → 403/404`, [403, 404].includes(l.status) && [403, 404].includes(c.status), `list ${l.status} create ${c.status}`);
      }
      // negatives
      const mOver = await A("POST", meet.base, { json: meet.create(SPECS.pdf!, 10 * MIB + 1).body });
      check("meet oversize (expectedSize 10 MiB+1) refused at create", [400, 413, 422].includes(mOver.status), brief(mOver));
      const mOverFlow = await uploadFlow(A, meet, "meet oversize 10MiB+1 bytes (declared small)", SPECS.txt!, { bytes: bigBytes, size: 10, hash: sha(bigBytes) });
      check("meet oversize actual bytes never READY", mOverFlow.completed?.json?.status !== "READY", mOverFlow.completed ? brief(mOverFlow.completed) : "-");
      const mZip = await A("POST", meet.base, { json: { id: crypto.randomUUID(), filename: "x.zip", expectedSize: ZIP.length, mimeType: "application/zip" } });
      check("meet zip type refused at create 400/422", [400, 422].includes(mZip.status), brief(mZip));
      const mZipBytes = await uploadFlow(A, meet, "meet zip bytes labelled text/plain", { ...SPECS.txt!, name: "evil.txt" }, { bytes: ZIP });
      say(mZipBytes.completed?.json?.status === "READY" ? "FINDING" : "INFO", `meet zip bytes declared text/plain → ${mZipBytes.completed ? brief(mZipBytes.completed) : brief(mZipBytes.created)}`);
      const mEic = await uploadFlow(A, meet, "meet EICAR", { ...SPECS.txt!, name: "eicar.txt" }, { bytes: EICAR });
      check("meet EICAR: refused/rejected, never READY", mEic.completed !== undefined && (mEic.completed.status >= 400 || mEic.completed.json?.status !== "READY"), mEic.completed ? full(mEic.completed) : "-");
      if (mEic.created.status < 300) {
        const d = await A("GET", meet.detail(mEic.id));
        const dl = await A("GET", `${meet.detail(mEic.id)}/download`);
        say("INFO", `meet EICAR: detail ${full(d)}; download ${dl.status}`);
        check("meet EICAR: not READY and not downloadable", d.json?.status !== "READY" && dl.status >= 400, `${d.json?.status} / ${dl.status}`);
        const sh = await shareBy(A, mEic.id, d.json?.revision);
        check("meet EICAR: cannot be shared", sh.status >= 400, brief(sh));
      }
      const mInit = await A("POST", meet.base, { json: meet.create(SPECS.txt!, TXT.length, crypto.randomUUID(), sha(TXT)).body });
      const shareInit = await shareBy(A, mInit.json?.id, mInit.json?.revision);
      check("meet: INITIATED (not READY) file cannot be shared", shareInit.status >= 400, brief(shareInit));
      const mCancelOther = await B("POST", meet.cancelPath(mInit.json.id), { json: {}, headers: { "If-Match": `"${mInit.json.revision}"` } });
      check("meet: B cannot cancel A's INITIATED file", [403, 404].includes(mCancelOther.status), brief(mCancelOther));
      const mCancel = await A("POST", meet.cancelPath(mInit.json.id), { json: {}, headers: { "If-Match": `"${mInit.json.revision}"` } });
      check("meet: owner cancels INITIATED → 2xx not READY", mCancel.status < 300 && mCancel.json?.status !== "READY", `${brief(mCancel)} ${JSON.stringify(mCancel.json)?.slice(0, 100)}`);
      const mAfterCancel = await A("POST", meet.complete(mInit.json.id), { body: TXT, type: "text/plain" });
      check("meet: complete after cancel refused", mAfterCancel.status >= 400, brief(mAfterCancel));
      // revoked: remove B from the meeting
      const members = await A("GET", `/api/v1/meetings/${meetingId}/members?limit=50`);
      const bRow = members.json?.items?.find((m: any) => m.displayName === accB!.name || m.actorId === bActor);
      if (bRow) {
        const rm = await A("POST", `/api/v1/meetings/${meetingId}/members/${bRow.id}/remove`, { json: {}, headers: { "If-Match": `"${bRow.revision}"` } });
        say("INFO", `meet: organiser removes B from the meeting → ${brief(rm)}`);
        const dlRevoked = await B("GET", `${meet.detail(mReady.txt!)}/download`);
        const listRevoked = await B("GET", `${meet.base}?limit=50`);
        check("meet revoked: removed B can no longer list/download the shared file (403/404)", [403, 404].includes(dlRevoked.status) && [403, 404].includes(listRevoked.status), `download ${dlRevoked.status} list ${listRevoked.status}`);
      } else say("FAIL", `meet: B member row not found ${JSON.stringify(members.json)?.slice(0, 200)}`);

      // ════════════════ (3) ANNOUNCEMENTS ════════════════
      say("SECTION", "(3) announcements");
      const annId = await mA.announcements.publish({ workspace: source, title: `p11-${stamp} announce`, body: "p11 body", audience: { kind: "workspace", label: team.name, memberIds: [] }, pinDays: null, requireAck: false, scheduleAt: null, clientOpId: crypto.randomUUID() });
      say("INFO", `fixture: announcement ${annId.slice(0, 8)} published by A`);
      // B was removed from the meeting only; still a team member
      const ann: Module = {
        name: "announcement",
        base: `/api/v1/announcements/${annId}/attachments`,
        create: (spec, size, id = crypto.randomUUID(), hash) => ({ path: `/api/v1/announcements/${annId}/attachments`, body: { id, filename: spec.name, expectedSize: size, sha256: hash, mimeType: spec.mime } }),
        cancelPath: (id) => `/api/v1/announcements/${annId}/attachments/${id}/cancel`,
        complete: (id) => `/api/v1/announcements/${annId}/attachments/${id}/complete`,
        detail: (id) => `/api/v1/announcements/${annId}/attachments/${id}`,
      };
      const aReady: Record<string, string> = {};
      for (const key of ["txt", "png", "pdf"]) {
        const flow = await uploadFlow(A, ann, `ann ${key}`, SPECS[key]!);
        check(`ann ${key}: publisher create → complete READY`, (flow.completed?.status ?? 999) < 300 && flow.completed?.json.status === "READY", `${brief(flow.created)} / ${flow.completed ? brief(flow.completed) : "-"}`);
        if (flow.completed?.json?.status === "READY") aReady[key] = flow.id;
      }
      const aList = await A("GET", `${ann.base}?limit=50`);
      const bList = await B("GET", `${ann.base}?limit=50`);
      check("ann: publisher lists 3 READY files; member B sees none until a published version links them", aList.status === 200 && bList.status === 200 && idsOf(aList).includes(aReady.txt!) && !idsOf(bList).includes(aReady.txt!), `A ${aList.status}/${idsOf(aList).length} B ${bList.status}/${idsOf(bList).length}`);
      const aDetail = await B("GET", ann.detail(aReady.txt!));
      check("ann: member B detail of a not-yet-linked file → 403/404", [403, 404].includes(aDetail.status), full(aDetail));
      const aDl = await B("GET", `${ann.detail(aReady.txt!)}/download`);
      check("ann: member B download of a not-yet-linked file → 403/404", [403, 404].includes(aDl.status), `${aDl.status} ${aDl.type} len=${aDl.bytes.length}`);
      const aDlPng = await A("GET", `${ann.detail(aReady.png!)}/download`);
      check("ann: publisher download png bytes identical", aDlPng.status === 200 && Buffer.compare(aDlPng.bytes, PNG) === 0, `${aDlPng.status}`);
      const bCreate = await uploadFlow(B, ann, "ann B (member) create", SPECS.txt!);
      check("ann: plain member B cannot create attachment (403/404)", [403, 404].includes(bCreate.created.status), brief(bCreate.created));
      for (const [label, R] of [["C (non-member)", C], ["D (other team)", D]] as const) {
        const l = await R("GET", `${ann.base}?limit=50`);
        const d = await R("GET", `${ann.detail(aReady.txt!)}/download`);
        const c = await R("POST", ann.base, { json: ann.create(SPECS.txt!, TXT.length, crypto.randomUUID()).body });
        check(`ann: ${label} list / download / create → 403/404`, [403, 404].includes(l.status) && [403, 404].includes(d.status) && [403, 404].includes(c.status), `list ${l.status} dl ${d.status} create ${c.status}`);
      }
      const aOver = await A("POST", ann.base, { json: ann.create(SPECS.pdf!, 10 * MIB + 1).body });
      check("ann oversize (expectedSize 10 MiB+1) refused at create", [400, 413, 422].includes(aOver.status), brief(aOver));
      const aOverFlow = await uploadFlow(A, ann, "ann oversize 10MiB+1 bytes (declared small)", SPECS.txt!, { bytes: bigBytes, size: 10, hash: sha(bigBytes) });
      check("ann oversize actual bytes never READY", aOverFlow.completed?.json?.status !== "READY", aOverFlow.completed ? brief(aOverFlow.completed) : "-");
      const aZip = await A("POST", ann.base, { json: { id: crypto.randomUUID(), filename: "x.zip", expectedSize: ZIP.length, mimeType: "application/zip" } });
      check("ann zip type refused at create 400/422", [400, 422].includes(aZip.status), brief(aZip));
      const aEic = await uploadFlow(A, ann, "ann EICAR", { ...SPECS.txt!, name: "eicar.txt" }, { bytes: EICAR });
      check("ann EICAR: refused/rejected, never READY", aEic.completed !== undefined && (aEic.completed.status >= 400 || aEic.completed.json?.status !== "READY"), aEic.completed ? full(aEic.completed) : "-");
      if (aEic.created.status < 300) {
        const d = await A("GET", ann.detail(aEic.id));
        const dl = await A("GET", `${ann.detail(aEic.id)}/download`);
        const dlB = await B("GET", `${ann.detail(aEic.id)}/download`);
        check("ann EICAR: not READY and not downloadable (publisher or member)", d.json?.status !== "READY" && dl.status >= 400 && dlB.status >= 400, `${d.json?.status} / ${dl.status} / ${dlB.status}`);
        const ver = await A("POST", `/api/v1/announcements/${annId}/versions`, { json: { id: crypto.randomUUID(), title: "eicar link", text: "x", acknowledgement: false, attachments: [aEic.id] } });
        check("ann EICAR: cannot be linked to a version", ver.status >= 400, brief(ver));
      }
      const aInit = await A("POST", ann.base, { json: ann.create(SPECS.txt!, TXT.length, crypto.randomUUID(), sha(TXT)).body });
      const aDlInit = await A("GET", `${ann.detail(aInit.json.id)}/download`);
      check("ann: INITIATED attachment is not downloadable", aDlInit.status >= 400, brief(aDlInit));
      const aCancelOther = await B("POST", ann.cancelPath(aInit.json.id), { json: {}, headers: { "If-Match": `"${aInit.json.revision}"` } });
      check("ann: member B cannot cancel the INITIATED attachment", [403, 404].includes(aCancelOther.status), brief(aCancelOther));
      const aCancel = await A("POST", ann.cancelPath(aInit.json.id), { json: {}, headers: { "If-Match": `"${aInit.json.revision}"` } });
      check("ann: publisher cancels INITIATED → 2xx not READY", aCancel.status < 300 && aCancel.json?.status !== "READY", `${brief(aCancel)} ${JSON.stringify(aCancel.json)?.slice(0, 100)}`);
      const aAfterCancel = await A("POST", ann.complete(aInit.json.id), { body: TXT, type: "text/plain" });
      check("ann: complete after cancel refused", aAfterCancel.status >= 400, brief(aAfterCancel));
      // announcement detail: link READY files into a new version and read the detail
      const verId = crypto.randomUUID();
      const beforeLink = await B("GET", `${ann.base}?limit=50`);
      say("INFO", `ann: member B lists before any version links the files → ${beforeLink.status} ${idsOf(beforeLink).length} items`);
      const verOk = await A("POST", `/api/v1/announcements/${annId}/versions`, { json: { id: verId, title: `p11-${stamp} v2`, text: "with files", acknowledgement: false, attachments: [aReady.txt, aReady.png] } });
      say("INFO", `ann: new version with 2 READY files → ${full(verOk)}`);
      const pub = await A("POST", `/api/v1/announcements/${annId}/versions/${verId}/publish`, { json: { audience: "ALL" }, headers: { "If-Match": `"${verOk.json?.revision}"` } });
      check("ann: publishing a version that links the READY files → 2xx", pub.status < 300, full(pub));
      const verDetail = await B("GET", `/api/v1/announcements/${annId}/versions/${verId}`);
      say("INFO", `ann: version detail by member → ${full(verDetail)}`);
      const bList2 = await B("GET", `${ann.base}?limit=50`);
      check("ann: after publish member B lists the linked files, details them and downloads them", idsOf(bList2).includes(aReady.txt!) && (await B("GET", ann.detail(aReady.txt!))).status === 200 && Buffer.compare((await B("GET", `${ann.detail(aReady.txt!)}/download`)).bytes, TXT) === 0, `list ${bList2.status}/${idsOf(bList2).length}`);
      const annDetail = await B("GET", `/api/v1/announcements/${annId}`);
      say("INFO", `ann: GET announcement detail by member → ${full(annDetail)}`);
      // revoked: remove B from the team
      const memberships = await A("GET", `/api/v1/teams/${team.id}/memberships?limit=50`);
      say("INFO", `ann: GET /teams/{id}/memberships (sequential) → ${memberships.status}`);
      const bItem = (memberships.json?.items ?? []).find((m: any) => m.memberRole === "MEMBER") ?? (memberships.json?.items ?? []).find((m: any) => m.state === "ACTIVE" && m.memberRole !== "OWNER");
      say("INFO", `ann: membership item keys ${Object.keys(memberships.json?.items?.[0] ?? {}).join(",")}`);
      const bPersonId = bItem?.accessId ?? bItem?.id;
      if (bPersonId) {
        const revoke = await A("PATCH", `/api/v1/teams/${team.id}/memberships/${bPersonId}`, { json: { state: "REVOKED", memberRole: bItem.memberRole }, headers: { "If-Match": `"${bItem.revision}"` } });
        say("INFO", `ann: organiser revokes B team membership → ${brief(revoke)}`);
        const l = await B("GET", `${ann.base}?limit=50`);
        const d = await B("GET", `${ann.detail(aReady.txt!)}/download`);
        check("ann revoked: B removed from the team → list/download refused 403/404", [403, 404].includes(l.status) && [403, 404].includes(d.status), `list ${l.status} dl ${d.status}`);
      } else say("FAIL", `ann: could not resolve B's team person id: ${JSON.stringify(memberships.json)?.slice(0, 300)}`);
    } catch (error) {
      say("FAIL", `test aborted: ${(error as Error).stack ?? error}`);
    } finally {
      const report = lines.join("\n") + "\n";
      if (process.env.P11_REPORT) writeFileSync(process.env.P11_REPORT, report);
      console.log(report);
    }
  });
});
