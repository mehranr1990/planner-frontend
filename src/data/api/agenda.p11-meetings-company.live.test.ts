import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiMessaging } from "./api-messaging-repository";
import { createApiTeamRepositories } from "./api-team-repositories";
import { liveConfigured, liveSession } from "./live-support";
import type { MsgSource } from "../messaging-domain";

/*
 * P11 item D: agenda entry added after FINAL minutes (P08 decision 6) on the fresh acceptance DB.
 * Expectations (P08): draft -> planned minutes applied; IN_REVIEW and FINAL -> entry created ONCE without planned minutes, outcome
 * `locked`; a retry with the same operation id leaves exactly one entry; the FINAL version stays untouched.
 * Accounts: P11_ACCOUNTS = { accounts: [A organiser/owner, B member/reviewer] }. Lines: PASS / FAIL / INFO. Report: LIVE_REPORT.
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
      if (/\/agenda(\/[0-9a-f]{8})?(\/details)?$/.test(path) && method !== "GET") statusLog.push(`${method} ${path} -> HTTP ${response.status}`);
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
type Account = { email: string; password: string; name: string };
const accounts = process.env.P11_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P11_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
type Raw = { request: (m: string, p: string, o?: unknown) => Promise<{ data: Record<string, unknown> }> };
const raw = (client: ApiClient) => client as unknown as Raw;
async function who(client: ApiClient) {
  const { data } = await raw(client).request("get", "/api/v1/auth/get-session");
  return (data.user as { id: string }).id;
}

describe.skipIf(!liveConfigured || !accounts || accounts.length < 2)("P11 D: agenda after FINAL minutes (live, fresh DB)", () => {
  it("journey", { timeout: 900_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB] = accounts!;
    const A = await liveSession(login(accA!));
    const B = await liveSession(login(accB!));
    const make = async (session: { client: ApiClient }, account: Account) => createApiMessaging(session.client, { id: await who(session.client), name: account.name });
    const mA = await make(A, accA!);
    const mB = await make(B, accB!);
    const stamp = `p11d-${Date.now().toString(36).slice(-5)}`;
    const teamsA = createApiTeamRepositories(A.client);
    try {
      const team = await ok("fixture: A creates Team", () => teamsA.teams.create({ name: `${stamp} team`, planningMode: "weekly" }), (t) => t.id);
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
      const meetingId = await ok("fixture: A creates Team meeting (B invited)", () => mA.meetings.create({ title: `${stamp} sync`, source, start: new Date(Date.now() + 3_600_000).toISOString(), end: new Date(Date.now() + 7_200_000).toISOString(), inviteeIds: bId ? [bId] : [], link: null, clientOpId: crypto.randomUUID() }), (id) => id);
      if (!meetingId || !bId) throw new Error("no meeting");
      await ok("fixture: B RSVP going", () => mB.meetings.rsvp(meetingId, "going"));
      const agendaTitles = async (title: string) => ((await mA.meetings.get(meetingId))?.agenda ?? []).filter((entry) => entry.title === title);

      const op1 = crypto.randomUUID();
      const r1 = await ok("D0: A adds an entry with 10 min on a DRAFT-minutes meeting", () => mA.meetings.addAgenda(meetingId, `${stamp} intro`, 10, op1), (r) => JSON.stringify(r));
      check("D0: planned minutes applied", (r1 as { minutes?: string } | undefined)?.minutes === "applied");
      await ok("D0: same operation retried", () => mA.meetings.addAgenda(meetingId, `${stamp} intro`, 10, op1), (r) => JSON.stringify(r));
      const intro = await agendaTitles(`${stamp} intro`);
      check("D0: exactly one entry with 10 min after the retry", intro.length === 1 && intro[0]!.minutes === 10, `${intro.length} / ${intro[0]?.minutes}`);

      await ok("D1: A drafts minutes with 2 action items", () => mA.minutes.save(meetingId, { summary: "s", decisions: [], actionItems: ["Alpha", "Beta"].map((text) => ({ id: crypto.randomUUID(), text: `${stamp}-${text}`, assignee: null, due: null, task: null })) }));
      await ok("D1: A submits to reviewer B (IN_REVIEW)", () => mA.minutes.submit(meetingId, [bId]));
      const op2 = crypto.randomUUID();
      const r2 = await ok("D1: A adds 15 min entry while IN_REVIEW", () => mA.meetings.addAgenda(meetingId, `${stamp} review-lock`, 15, op2), (r) => JSON.stringify(r));
      check("D1: outcome LOCKED", (r2 as { minutes?: string } | undefined)?.minutes === "locked");
      const locked = await agendaTitles(`${stamp} review-lock`);
      check("D1: entry exists once, without planned minutes", locked.length === 1 && locked[0]!.minutes === null, `${locked.length} / ${String(locked[0]?.minutes)}`);
      await ok("D1: same operation retried while locked", () => mA.meetings.addAgenda(meetingId, `${stamp} review-lock`, 15, op2), (r) => JSON.stringify(r));
      check("D1: still exactly one entry after the retry", (await agendaTitles(`${stamp} review-lock`)).length === 1);
      const rawDetails = await raw(A.client)
        .request("patch", "/api/v1/meetings/{id}/agenda/{entryId}/details", { path: { id: meetingId, entryId: locked[0]?.id ?? op2 }, header: { "If-Match": '"1"', "Idempotency-Key": crypto.randomUUID() }, body: { plannedMinutes: 5 } })
        .then(() => "ALLOWED", (e: unknown) => `HTTP ${(e as { status?: number }).status} ${(e as { code?: string }).code ?? ""}`);
      check("D1: server itself refuses planned minutes while IN_REVIEW (409)", rawDetails.startsWith("HTTP 409"), rawDetails);

      await ok("D2: B approves, A finalizes (FINAL)", async () => {
        await mB.minutes.approve(meetingId, "ok");
        await mA.minutes.finalize(meetingId);
      });
      const finalBefore = await mA.minutes.get(meetingId);
      check("D2: minutes FINAL before the agenda add", finalBefore?.status === "final", `${finalBefore?.status} v${finalBefore?.version}`);
      const op3 = crypto.randomUUID();
      const countBefore = ((await mA.meetings.get(meetingId))?.agenda ?? []).length;
      const r3 = await ok("D2: A adds a 20 min entry with FINAL minutes", () => mA.meetings.addAgenda(meetingId, `${stamp} final-lock`, 20, op3), (r) => JSON.stringify(r));
      check("D2: outcome says LOCKED (no silent partial success)", (r3 as { minutes?: string } | undefined)?.minutes === "locked");
      const finalEntries = await agendaTitles(`${stamp} final-lock`);
      check("D2: entry created once without planned minutes", finalEntries.length === 1 && finalEntries[0]!.minutes === null, `${finalEntries.length} / ${String(finalEntries[0]?.minutes)}`);
      const r3b = await ok("D2: SAME operation retried (lost response)", () => mA.meetings.addAgenda(meetingId, `${stamp} final-lock`, 20, op3), (r) => JSON.stringify(r));
      check("D2: retry also reports locked", (r3b as { minutes?: string } | undefined)?.minutes === "locked");
      const after = ((await mA.meetings.get(meetingId))?.agenda ?? []);
      check("D2: no duplicate after the retry (exactly one 'final-lock' entry; total grew by exactly 1)", after.filter((e) => e.title === `${stamp} final-lock`).length === 1 && after.length === countBefore + 1, `total ${after.length} (was ${countBefore})`);
      // raw replay of the first create with the same id / key proves the server side idempotency too
      const rawReplay = await raw(A.client)
        .request("post", "/api/v1/meetings/{id}/agenda", { path: { id: meetingId }, header: { "Idempotency-Key": `${op3}:agenda` }, body: { id: op3, text: `${stamp} final-lock` } })
        .then((r) => `OK id ${String(r.data.id).slice(0, 8)} state ${String(r.data.state)}`, (e: unknown) => `HTTP ${(e as { status?: number }).status}`);
      say("INFO", `raw replay of POST /meetings/{id}/agenda with the same key + id -> ${rawReplay}`);
      check("D2: still exactly one entry after the raw replay", (await agendaTitles(`${stamp} final-lock`)).length === 1);
      const rawFinalMinutes = await raw(A.client)
        .request("patch", "/api/v1/meetings/{id}/agenda/{entryId}/details", { path: { id: meetingId, entryId: finalEntries[0]?.id ?? op3 }, header: { "If-Match": '"1"', "Idempotency-Key": crypto.randomUUID() }, body: { plannedMinutes: 5 } })
        .then(() => "ALLOWED", (e: unknown) => `HTTP ${(e as { status?: number }).status} ${(e as { code?: string }).code ?? ""}`);
      check("D2: the server refuses planned minutes on that entry while FINAL (409)", rawFinalMinutes.startsWith("HTTP 409"), rawFinalMinutes);
      const finalAfter = await mA.minutes.get(meetingId);
      check("D2: the FINAL version is untouched (status final, same version, same action items)", finalAfter?.status === "final" && finalAfter.version === finalBefore?.version && finalAfter.actionItems.length === finalBefore?.actionItems.length, `${finalAfter?.status} v${finalAfter?.version}`);
      const reader = await mB.meetings.get(meetingId);
      check("D2: member B also sees the final-lock entry once", (reader?.agenda ?? []).filter((e) => e.title === `${stamp} final-lock`).length === 1);
      say("INFO", `agenda write status log:\n  ${statusLog.join("\n  ")}`);
      say("INFO", `ids: team ${team.id} meeting ${meetingId}`);
    } finally {
      const report = `P11 D AGENDA AFTER FINAL MINUTES\n${lines.join("\n")}\n`;
      console.log(report);
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report, "utf8");
      A.end();
      B.end();
      vi.unstubAllGlobals();
    }
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([]);
  });
});
