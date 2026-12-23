import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiMessaging } from "../api/api-messaging-repository";
import { createApiTeamRepositories } from "../api/api-team-repositories";
import { liveConfigured, liveSession } from "../api/live-support";
import type { MsgSource } from "../messaging-domain";

/*
 * Small re-run of the cases whose expectations in p08fix-probes.live.test.ts (run1) were wrong: team task detail shape,
 * busy visibility enum (NONE | SOURCE), pending vs accepted invitee, receipts with sharing ON around a DM block.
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
const say = (tag: string, text: string) => lines.push(`${tag.padEnd(5)} ${text}`);
const check = (step: string, condition: boolean, detail = "") => say(condition ? "PASS" : "FAIL", `${step}${detail ? ` — ${detail}` : ""}`);
const reasonOf = (error: unknown) => {
  const e = error as { kind?: string; reason?: string; code?: string; status?: number; details?: { code?: string }[] };
  return [e.kind ?? e.code, e.status ? `HTTP ${e.status}` : undefined, e.reason, e.details?.map((d) => d.code).join("+")].filter(Boolean).join("/") || String(error);
};
type Account = { email: string; password: string; userId: string; name: string };
const accounts = process.env.P08_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P08_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
type Raw = { request: (method: string, path: string, options?: unknown) => Promise<{ data: Record<string, unknown> }> };
async function who(client: ApiClient) {
  const { data } = await (client as unknown as Raw).request("get", "/api/v1/auth/get-session");
  return (data.user as { id: string }).id;
}

describe.skipIf(!liveConfigured || !accounts || accounts.length < 7)("P08 probes re-run (corrected expectations)", () => {
  it("rerun", { timeout: 900_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB, , , , accF] = accounts! as [Account, Account, Account, Account, Account, Account];
    const A = await liveSession({ email: accA.email, password: accA.password });
    const B = await liveSession({ email: accB.email, password: accB.password });
    const F = await liveSession({ email: accF.email, password: accF.password });
    const make = async (s: { client: ApiClient }, a: Account) => createApiMessaging(s.client, { id: await who(s.client), name: a.name });
    const [mA, mB, mF] = [await make(A, accA), await make(B, accB), await make(F, accF)];
    const sh = (m: typeof mA) => m.shared!;
    const stamp = `prr-${Date.now().toString(36).slice(-5)}`;
    const teamsA = createApiTeamRepositories(A.client);
    try {
      const team = await teamsA.teams.create({ name: `${stamp} team`, planningMode: "weekly" });
      for (const [s, a] of [[B, accB], [F, accF]] as const) {
        const t = createApiTeamRepositories(s.client);
        const before = new Set((await t.teamInvitations.listMine()).map((e) => e.id));
        await teamsA.teamInvitations.send(team.id, { emails: [a.email], role: "member" });
        const offer = (await t.teamInvitations.listMine()).find((e) => !before.has(e.id));
        await t.teamInvitations.accept(offer!.id);
      }
      const source: MsgSource = { kind: "team", workspaceId: team.id, name: `${stamp} team` };
      const people = await mA.meetings.invitable(source);
      const bId = people.find((p) => p.name === accB.name)!.id;
      const start = new Date(Date.now() + 3_600_000).toISOString();
      const end = new Date(Date.now() + 7_200_000).toISOString();

      // team task get (TeamTaskDetail.task.title)
      const meetingId = await mA.meetings.create({ title: `${stamp} conv`, source, start, end, inviteeIds: [bId], link: null, clientOpId: crypto.randomUUID() });
      await mB.meetings.rsvp(meetingId, "going");
      await mA.minutes.save(meetingId, { summary: "s", decisions: [], actionItems: [{ id: crypto.randomUUID(), text: `${stamp}-team-item`, assignee: null, due: null, task: null }] });
      await mA.minutes.submit(meetingId, [bId]);
      await mB.minutes.approve(meetingId, "ok");
      await mA.minutes.finalize(meetingId);
      const item = (await mA.minutes.get(meetingId))!.actionItems[0]!;
      await sh(mA).sh4b.setRelease(meetingId, item.id, true, (await sh(mA).sh4b.releaseState(meetingId, item.id)).revision);
      const conv = await sh(mB).sh4b.convert(meetingId, [item.id]);
      const taskId = conv[0]?.link?.task?.id;
      check("team: converted", conv[0]?.status === "converted", conv[0]?.status);
      const detail = await teamsA.teamTasks.get(taskId!, undefined, team.id);
      check("team: teamTasks.get(A) opens the task (detail.task.title)", detail.task.title === `${stamp}-team-item`, `${detail.task.title} / team ${detail.teamName}`);
      const asB = await createApiTeamRepositories(B.client).teamTasks.get(taskId!, undefined, team.id);
      check("team: teamTasks.get(B) opens it", asB.task.id === taskId);
      const listed = (await teamsA.teamTasks.list(team.id)).filter((t) => t.id === taskId).length;
      check("team: teamTasks.list shows it exactly once", listed === 1, `${listed}`);
      const retry = await sh(mB).sh4b.convert(meetingId, [item.id]);
      check("team: retry -> already, still one task", retry[0]?.status === "already" && (await teamsA.teamTasks.list(team.id)).filter((t) => t.title === `${stamp}-team-item`).length === 1);

      // busy: NONE | SOURCE; pending vs accepted invitee
      const shown = await mA.meetings.create({ title: `${stamp}-busy-SHOWN-secret`, source, start: new Date(Date.now() + 86_400_000).toISOString(), end: new Date(Date.now() + 90_000_000).toISOString(), inviteeIds: [bId], link: null, clientOpId: crypto.randomUUID() });
      const control = await sh(mA).sh4a.control(shown);
      check("busy: organiser reads {visibility, revision} from access/me", control?.busy?.visibility === "NONE" && control.busy.revision === 1, JSON.stringify(control?.busy));
      await sh(mA).sh4a.setBusyVisibility(shown, "SOURCE", 1);
      const stale = await sh(mA).sh4a.setBusyVisibility(shown, "NONE", 1).then(() => "ok", (e: unknown) => reasonOf(e));
      check("busy: stale revision -> conflict", /conflict|409/.test(stale), stale);
      const pending = await sh(mB).sh4a.busy(source);
      say("INFO", `busy: B is only INVITED (pending, not an active member) -> sees ${pending.length} block(s)`);
      await mB.meetings.rsvp(shown, "going");
      const accepted = await sh(mB).sh4a.busy(source);
      check("busy: after B RSVPs going (active member) B no longer gets it as a busy block", accepted.length === 0, `${accepted.length}`);
      check("busy: F (never invited) still sees exactly 1 block", (await sh(mF).sh4a.busy(source)).length === 1);
      const re = await sh(mA).sh4a.control(shown);
      await sh(mA).sh4a.setBusyVisibility(shown, "NONE", re!.busy!.revision);
      check("busy: back to NONE -> F sees nothing", (await sh(mF).sh4a.busy(source)).length === 0);

      // DM block with receipt sharing ON
      const dm = await mA.conversations.create({ personIds: [accF.userId], clientOpId: crypto.randomUUID() });
      const offer = (await mF.conversations.invitations()).find((o) => o.conversationId === dm);
      if (offer) await mF.conversations.respondInvitation(offer, true);
      await sh(mA).sh3.receipts.setSharing(dm, true);
      await sh(mF).sh3.receipts.setSharing(dm, true);
      const a1 = await mA.messages.send(dm, { clientOpId: crypto.randomUUID(), body: `${stamp} a1` });
      const f1 = await mF.messages.send(dm, { clientOpId: crypto.randomUUID(), body: `${stamp} f1` });
      await mF.conversations.markRead(dm);
      await mA.conversations.markRead(dm);
      await sleep(1_000);
      const counts = async (label: string) => {
        const a = await sh(mA).sh3.receipts.detail(dm, a1.id).then((d) => JSON.stringify(d), (e: unknown) => reasonOf(e));
        const f = await sh(mF).sh3.receipts.detail(dm, f1.id).then((d) => JSON.stringify(d), (e: unknown) => reasonOf(e));
        say("INFO", `receipts ${label}: A's message (read by F) -> ${a}; F's message (read by A) -> ${f}`);
        return { a, f };
      };
      const base = await counts("sharing ON, no block");
      check("receipts with sharing ON show numeric counts to the sender", /"deliveredCount":\d/.test(base.a) || /"readCount":\d/.test(base.a), base.a);
      const fActorForA = ((await mA.conversations.get(dm)) as { other?: { id: string } }).other!.id;
      const aActorForF = ((await mF.conversations.get(dm)) as { other?: { id: string } }).other!.id;
      await mF.settings.block(aActorForF);
      const afterFBlocksA = await counts("F blocked A");
      say("INFO", `receipts: ${afterFBlocksA.a === base.a && afterFBlocksA.f === base.f ? "a block did NOT change either side's receipt counts" : "a block CHANGED receipt counts (see lines above)"}`);
      const a2 = await mA.messages.send(dm, { clientOpId: crypto.randomUUID(), body: `${stamp} a2` }).then((m) => m.id, (e: unknown) => `refused ${reasonOf(e)}`);
      say("INFO", `after F blocks A, A sends -> ${a2.startsWith("refused") ? a2 : "SENT (block does not stop sending)"}`);
      await mF.settings.unblock(aActorForF);
      await mA.settings.block(fActorForA);
      const afterABlocksF = await counts("A blocked F");
      say("INFO", `receipts: ${afterABlocksF.a === base.a && afterABlocksF.f === base.f ? "A's block did NOT change either side's counts" : "A's block CHANGED receipt counts (see line above)"}`);
      await mA.settings.unblock(fActorForA);
    } catch (error) {
      say("FAIL", `rerun aborted — ${reasonOf(error)} ${(error as Error).message}`);
    } finally {
      for (const s of [A, B, F]) s.end();
      vi.unstubAllGlobals();
      const report = `P08 PROBES RE-RUN (corrected expectations)\n${lines.join("\n")}\n`;
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report, "utf8");
      console.log(report);
    }
    expect(lines.filter((l) => l.startsWith("FAIL"))).toEqual([]);
  });
});
