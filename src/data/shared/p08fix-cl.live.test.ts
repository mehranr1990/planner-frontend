import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiMessaging } from "../api/api-messaging-repository";
import { createApiTeamRepositories } from "../api/api-team-repositories";
import { liveConfigured, liveSession } from "../api/live-support";
import type { MsgSource } from "../messaging-domain";
import { stagedAnnouncementFiles } from "./sh5-staging";

/*
 * P08 correction run (Agent CL): items 6, 7, 8a-d against the scratch Backend through the REAL adapters.
 * Accounts: P08_ACCOUNTS = { accounts: [A, B, C] }  A organiser/owner, B member (reviewer).
 * Scanner is disabled in the scratch Backend: file CONTENT success paths are POLICY-BLOCKED by design; retry behaviour of file
 * paths is proven by the unit tests with fake contracts. Lines: PASS / FAIL / INFO / POLICY-BLOCKED.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function pacedFetch(real: typeof fetch): typeof fetch {
  let queue: Promise<unknown> = Promise.resolve();
  return (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const run = async () => {
      if (url.includes("/api/v1/auth/sign-in")) await sleep(4_000);
      const response = await real(input, init);
      if (response.status !== 429) return response;
      await sleep(Number(response.headers.get("Retry-After") ?? "10") * 1000 + 2_000);
      return real(input, init);
    };
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  };
}

const lines: string[] = [];
const say = (tag: string, text: string) => lines.push(`${tag.padEnd(14)} ${text}`);
const reasonOf = (error: unknown) => {
  if (!error) return "none";
  const e = error as { kind?: string; reason?: string; code?: string; status?: number };
  return [e.status, e.kind ?? e.code, e.reason].filter(Boolean).join("/") || String(error);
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

type Account = { email: string; password: string; userId: string; name: string };
const accounts = process.env.P08_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P08_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
type Raw = { request: (m: string, p: string, o?: unknown) => Promise<{ data: Record<string, unknown> & { items?: Record<string, unknown>[] } }> };
const raw = (client: ApiClient) => client as unknown as Raw;
async function who(client: ApiClient) {
  const { data } = await (client as unknown as { request: (m: "get", p: string) => Promise<{ data: { user: { id: string } } }> }).request("get", "/api/v1/auth/get-session");
  return data.user.id;
}

describe.skipIf(!liveConfigured || !accounts || accounts.length < 2)("P08 corrections 6, 7, 8a-d (live)", () => {
  it("agenda locks, file limits, attachment retries, announcement publish, task links", { timeout: 900_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB] = accounts!;
    const A = await liveSession(login(accA!));
    const B = await liveSession(login(accB!));
    const make = async (session: { client: ApiClient }, account: Account) => createApiMessaging(session.client, { id: await who(session.client), name: account.name });
    const mA = await make(A, accA!);
    const mB = await make(B, accB!);
    const stamp = `fixcl-${Date.now().toString(36).slice(-5)}`;
    const teamsA = createApiTeamRepositories(A.client);

    try {
      // ── fixtures: team with A (owner) and B (member) ──
      const team = await ok("fixture: A creates team", () => teamsA.teams.create({ name: `${stamp} team`, planningMode: "weekly" }), (t) => t.id.slice(0, 8));
      if (!team) throw new Error("no team");
      const teamB = createApiTeamRepositories(B.client);
      const before = new Set((await teamB.teamInvitations.listMine()).map((entry) => entry.id));
      await ok("fixture: invite + accept B as member", async () => {
        await teamsA.teamInvitations.send(team.id, { emails: [accB!.email], role: "member" });
        const offer = (await teamB.teamInvitations.listMine()).find((entry) => !before.has(entry.id));
        if (!offer) throw new Error("no offer");
        await teamB.teamInvitations.accept(offer.id);
      });
      const source: MsgSource = { kind: "team", workspaceId: team.id, name: `${stamp} team` };
      const people = await mA.meetings.invitable(source);
      const bId = people.find((p) => p.name === accB!.name)?.id;
      const meetingId = await ok("fixture: A creates team meeting (B invited)", () => mA.meetings.create({ title: `${stamp} sync`, source, start: new Date(Date.now() + 3_600_000).toISOString(), end: new Date(Date.now() + 7_200_000).toISOString(), inviteeIds: bId ? [bId] : [], link: null, clientOpId: crypto.randomUUID() }), (id) => id.slice(0, 8));
      if (!meetingId || !bId) throw new Error("no meeting");
      await ok("fixture: B RSVP going", () => mB.meetings.rsvp(meetingId, "going"));
      const agendaTitles = async (title: string) => ((await mA.meetings.get(meetingId))?.agenda ?? []).filter((entry) => entry.title === title);

      // ── 6: agenda add: retry identity, then IN_REVIEW lock, then FINAL lock ──
      const op1 = crypto.randomUUID();
      const r1 = await ok("6: A adds an entry with 10 minutes (operation id fixed)", () => mA.meetings.addAgenda(meetingId, `${stamp} intro`, 10, op1), (r) => JSON.stringify(r));
      check("6: draft meeting → planned minutes applied", (r1 as { minutes?: string } | undefined)?.minutes === "applied");
      const r1b = await ok("6: the SAME operation retried (lost response)", () => mA.meetings.addAgenda(meetingId, `${stamp} intro`, 10, op1), (r) => JSON.stringify(r));
      void r1b;
      const intro = await agendaTitles(`${stamp} intro`);
      check("6: retry did not duplicate the entry", intro.length === 1 && intro[0]!.minutes === 10, `${intro.length} entr(y/ies), minutes ${intro[0]?.minutes}`);

      await ok("6: A drafts minutes with 2 actions", () => mA.minutes.save(meetingId, { summary: "s", decisions: [], actionItems: ["Alpha", "Beta"].map((text) => ({ id: crypto.randomUUID(), text: `${stamp}-${text}`, assignee: null, due: null, task: null })) }));
      await ok("6: A submits to reviewer B (IN_REVIEW)", () => mA.minutes.submit(meetingId, [bId]));
      const op2 = crypto.randomUUID();
      const r2 = await ok("6: A adds an entry with 15 min while IN_REVIEW", () => mA.meetings.addAgenda(meetingId, `${stamp} review-lock`, 15, op2), (r) => JSON.stringify(r));
      check("6: outcome says minutes LOCKED (no silent partial success)", (r2 as { minutes?: string } | undefined)?.minutes === "locked");
      const locked = await agendaTitles(`${stamp} review-lock`);
      check("6: the entry exists once, without planned minutes", locked.length === 1 && locked[0]!.minutes === null, `${locked.length} entr(y/ies), minutes ${locked[0]?.minutes}`);
      await ok("6: same operation retried while locked", () => mA.meetings.addAgenda(meetingId, `${stamp} review-lock`, 15, op2), (r) => JSON.stringify(r));
      check("6: still exactly one entry after the retry", (await agendaTitles(`${stamp} review-lock`)).length === 1);
      const rawDetails = await raw(A.client)
        .request("patch", "/api/v1/meetings/{id}/agenda/{entryId}/details", { path: { id: meetingId, entryId: locked[0]?.id ?? op2 }, header: { "If-Match": '"1"', "Idempotency-Key": crypto.randomUUID() }, body: { plannedMinutes: 5 } })
        .then(() => "ALLOWED", (e: unknown) => `HTTP ${(e as { status?: number }).status} ${(e as { code?: string }).code ?? ""}`);
      check("6: the server itself refuses planned minutes while IN_REVIEW (409)", rawDetails.startsWith("HTTP 409"), rawDetails);
      await ok("6: B approves, A finalizes (FINAL)", async () => {
        await mB.minutes.approve(meetingId, "ok");
        await mA.minutes.finalize(meetingId);
      });
      const op3 = crypto.randomUUID();
      const r3 = await ok("6: A adds an entry with 20 min with FINAL minutes", () => mA.meetings.addAgenda(meetingId, `${stamp} final-lock`, 20, op3), (r) => JSON.stringify(r));
      check("6: FINAL minutes → locked outcome, entry added once without minutes", (r3 as { minutes?: string } | undefined)?.minutes === "locked" && (await agendaTitles(`${stamp} final-lock`)).length === 1);
      const finalDetail = await mA.meetings.get(meetingId);
      check("6: the minutes of the FINAL version are untouched (status final)", (await mA.minutes.get(meetingId))?.status === "final", `agenda ${finalDetail?.agenda.length}`);

      // ── 7: limits ──
      const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.pdf", { type: "application/pdf" });
      stagedAnnouncementFiles.set("limit-op", [big]);
      const limitRefusal = await mA.announcements.publish({ workspace: source, title: "t", body: "b", audience: { kind: "workspace", label: "x", memberIds: [] }, pinDays: null, requireAck: false, scheduleAt: null, clientOpId: "limit-op" }).then(() => "allowed", (e: unknown) => reasonOf(e));
      stagedAnnouncementFiles.clear("limit-op");
      check("7: an 11 MiB announcement file is refused locally (too-large) before any request", limitRefusal.includes("too-large"), limitRefusal);
      const serverLimit = await raw(A.client)
        .request("post", "/api/v1/meetings/{id}/attachments", { path: { id: meetingId }, header: { "Idempotency-Key": crypto.randomUUID() }, body: { id: crypto.randomUUID(), filename: "big.pdf", mimeType: "application/pdf", expectedSize: 10 * 1024 * 1024 + 1 } })
        .then(() => "ALLOWED", (e: unknown) => `HTTP ${(e as { status?: number }).status} ${(e as { code?: string }).code ?? ""}`);
      say("INFO", `7: raw create of a 10 MiB+1 meeting file → ${serverLimit} (scanner check precedes the size check on this Backend, so 403 UNSCANNED may hide the 413)`);

      // ── 8a: conversation send with a file: refused by policy, no message, no orphan ──
      const cid = await ok("8a fixture: A creates a group with B", () => mA.conversations.create({ personIds: [accB!.userId], name: `${stamp} group`, clientOpId: crypto.randomUUID() }), (id) => id.slice(0, 8));
      if (cid) {
        const url = URL.createObjectURL(new Blob(["hello"], { type: "text/plain" }));
        const staged = await ok("8a: stage a text file", () => mA.messages.upload({ name: "a.txt", bytes: 5, mime: "text/plain", kind: "file", url }));
        if (staged) {
          const outcome1 = await mA.messages.send(cid, { clientOpId: "fixcl-op-1", body: "with file", attachments: [staged] }).then(() => "SENT", (e: unknown) => reasonOf(e));
          say("POLICY-BLOCKED", `8a: send with a file → ${outcome1} (scanner disabled: expected policy refusal)`);
          const outcome2 = await mA.messages.send(cid, { clientOpId: "fixcl-op-1", body: "with file", attachments: [staged] }).then(() => "SENT", (e: unknown) => reasonOf(e));
          check("8a: the retry is a clean second attempt (still the policy refusal, staged file survived — not 'not staged')", !outcome2.includes("invalid") && outcome2 === outcome1, outcome2);
          const page = await mA.messages.page(cid);
          check("8a: no message was created by the failed sends", !page.items.some((m) => m.body.includes("with file")), `${page.items.length} messages`);
          await mA.messages.releaseAttachments?.(cid, [staged]);
          say("PASS", "8a: releaseAttachments (discard) completed without error");
        }
        const wrongType = await mA.messages.upload({ name: "x.zip", bytes: 3, mime: "application/zip", kind: "file", url: URL.createObjectURL(new Blob(["abc"])) }).then(() => "accepted", (e: unknown) => reasonOf(e));
        check("7: a zip is refused before staging", wrongType.includes("invalid"), wrongType);
      }

      // ── 8b: announcement publish with a file: refused (scanner) → nothing published, rows cancelled ──
      const announcementIds = async () => ((await raw(A.client).request("get", "/api/v1/announcements/scopes/{kind}/{scopeId}", { path: { kind: "TEAM", scopeId: team.id }, query: { limit: 100 } })).data.items ?? []).map((v) => String(v.announcementId));
      const listedBefore = (await announcementIds()).length;
      stagedAnnouncementFiles.set("pub-op", [new File(["hello"], "a.txt", { type: "text/plain" })]);
      const publishInput = { workspace: source, title: `${stamp} with file`, body: "body", audience: { kind: "workspace" as const, label: "x", memberIds: [] }, pinDays: null, requireAck: false, scheduleAt: null, clientOpId: "pub-op" };
      const pub1 = await mA.announcements.publish(publishInput).then(() => "PUBLISHED", (e: unknown) => reasonOf(e));
      say("POLICY-BLOCKED", `8b: publish with a file → ${pub1} (scanner disabled)`);
      check("8b: nothing was published (no version listed for the team)", pub1 !== "PUBLISHED" && (await announcementIds()).length === listedBefore, `${listedBefore} → ${(await announcementIds()).length}`);
      const pub2 = await mA.announcements.publish(publishInput).then(() => "PUBLISHED", (e: unknown) => reasonOf(e));
      check("8b: the retry fails the same way and still publishes nothing", pub2 === pub1 && (await announcementIds()).length === listedBefore, pub2);
      stagedAnnouncementFiles.clear("pub-op");
      // Without a file the same composer path publishes (control).
      const pubOk = await ok("8b control: publish WITHOUT a file works", () => mA.announcements.publish({ ...publishInput, title: `${stamp} plain`, clientOpId: "pub-plain" }), (id) => id.slice(0, 8));

      // ── 8d: announcement attachment create: same file id → same key → replay (one row) ──
      if (pubOk) {
        const sh5 = mA.shared!.sh5;
        const fileId = crypto.randomUUID();
        const pick = new File(["hello"], "a.txt", { type: "text/plain" });
        const c1 = await sh5.files.create(pubOk, pick, fileId).then((f) => `row ${f.id.slice(0, 8)} ${f.status}`, (e: unknown) => `refused ${reasonOf(e)}`);
        const c2 = await sh5.files.create(pubOk, pick, fileId).then((f) => `row ${f.id.slice(0, 8)} ${f.status}`, (e: unknown) => `refused ${reasonOf(e)}`);
        if (c1.startsWith("refused forbidden") && c2 === c1) {
          // PD-04: the scanner-less Backend refuses the attachment CREATE itself (UNSCANNED_FILES_BLOCKED); replay by key is proven by the unit tests (sh5.test.ts, api-announcements-publish-files.test.ts).
          say("POLICY-BLOCKED", `8d: announcement attachment create refused by policy both times (${c1}); same-key replay not provable live`);
        } else {
          check("8d: the same attachment operation replays (same row, no conflict)", c1 === c2 && c1.startsWith("row "), `${c1} | ${c2}`);
          const c3 = await sh5.files.create(pubOk, pick).then((f) => f.id.slice(0, 8), (e: unknown) => `refused ${reasonOf(e)}`);
          check("8d: a NEW operation creates a second row", !c3.startsWith("refused") && !c1.includes(c3), `${c3}`);
        }
      }

      // ── 8c: personal link vs conversion ──
      const personalId = await ok("8c: A creates an independent (personal) meeting", () => mA.meetings.create({ title: `${stamp} personal`, source: { kind: "personal", workspaceId: null, name: "" }, start: new Date(Date.now() + 3_600_000).toISOString(), end: new Date(Date.now() + 5_400_000).toISOString(), inviteeIds: [], link: null, clientOpId: crypto.randomUUID() }), (id) => id.slice(0, 8));
      if (personalId) {
        await ok("8c: A drafts minutes with one action and finalizes (sole owner)", async () => {
          await mA.minutes.save(personalId, { summary: "s", decisions: [], actionItems: [{ id: crypto.randomUUID(), text: `${stamp}-personal-action`, assignee: null, due: null, task: null }] });
          await mA.minutes.finalize(personalId);
        });
        const item = (await mA.minutes.get(personalId))?.actionItems[0];
        if (item) {
          const made = await raw(A.client).request("post", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: personalId, actionId: item.id }, header: { "Idempotency-Key": crypto.randomUUID() }, body: {} }).then((r) => r.data, () => undefined);
          const taskId = (made?.task as { id?: string } | null | undefined)?.id;
          check("8c: a personal task link exists (server-created)", Boolean(taskId), `personal=${String(made?.personal)}`);
          if (taskId) {
            const task = { id: taskId, href: `/personal/tasks/${taskId}`, workspace: { kind: "personal" as const, workspaceId: null, name: "" } };
            await ok("8c: linkTask with the same task (stable key) twice", async () => {
              await mA.minutes.linkTask(personalId, item.id, task);
              await mA.minutes.linkTask(personalId, item.id, task);
            });
            const links = (await raw(A.client).request("get", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: personalId, actionId: item.id }, query: { limit: 50 } })).data.items ?? [];
            check("8c: still exactly one personal link (no duplicate, nothing removed)", links.length === 1 && links[0]!.personal === true, `${links.length} link(s)`);
          }
        }
      }
      // Team conversion with an independent personal link is covered by sh4b.live (team/project journey) and the unit tests; the
      // server only creates `personal` links for independent meetings, so a Team/Project meeting never has one (INFO).
      say("INFO", "8c: Team/Project meetings carry only workspace links on the server (personal=true exists for independent meetings only)");
    } finally {
      const report = lines.join("\n");
      console.log(report);
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report + "\n");
      A.end();
      B.end();
    }
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([]);
  });
});
