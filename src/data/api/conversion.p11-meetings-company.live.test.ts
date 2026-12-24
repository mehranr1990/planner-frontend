import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { newIdempotencyKey } from "@/api/client";
import { createApiMessaging } from "./api-messaging-repository";
import { createApiProjectRepositories } from "./api-project-repositories";
import { createApiTeamRepositories } from "./api-team-repositories";
import { liveConfigured, liveSession } from "./live-support";
import type { MsgSource } from "../messaging-domain";
import { conversionKey } from "../shared/sh4b";

/*
 * P11 item A: meeting action item -> Project / Team task conversion END TO END on the fresh acceptance DB.
 * Accounts: P11_ACCOUNTS = { accounts: [A owner, B member, C outsider, ...] }. Real adapters + raw HTTP; status codes of every
 * POST /meetings/{id}/actions/{actionId}/tasks are recorded by a fetch wrapper. Lines: PASS / FAIL / INFO. Report: LIVE_REPORT.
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
      if (/\/actions\/[0-9a-f-]+\/tasks$/.test(url) && (init?.method ?? "GET") === "POST") statusLog.push(`POST ${url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => id.slice(0, 8)).replace(/^https?:\/\/[^/]+/, "")} -> HTTP ${response.status}`);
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

describe.skipIf(!liveConfigured || !accounts || accounts.length < 3)("P11 A: meeting action -> Project/Team task conversion (live, fresh DB)", () => {
  it("journey", { timeout: 1_500_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB, accC] = accounts!;
    const A = await liveSession(login(accA!));
    const B = await liveSession(login(accB!));
    const C = await liveSession(login(accC!));
    const make = async (session: { client: ApiClient }, account: Account) => createApiMessaging(session.client, { id: await who(session.client), name: account.name });
    const [mA, mB, mC] = [await make(A, accA!), await make(B, accB!), await make(C, accC!)];
    const sh = (repo: typeof mA) => {
      if (!repo.shared) throw new Error("no shared repository");
      return repo.shared;
    };
    const stamp = `p11a-${Date.now().toString(36).slice(-5)}`;
    const teamsA = createApiTeamRepositories(A.client);
    const projA = createApiProjectRepositories(A.client, { today: () => A.today });
    const projB = createApiProjectRepositories(B.client, { today: () => B.today });
    const teamsB = createApiTeamRepositories(B.client);
    const teamsC = createApiTeamRepositories(C.client);
    const projC = createApiProjectRepositories(C.client, { today: () => C.today });
    const rawA = rawOf(A.client);
    const created: Record<string, string> = {};

    try {
      const team = await ok("fixture: A creates Team", () => teamsA.teams.create({ name: `${stamp} team`, planningMode: "weekly" }), (t) => t.id);
      const project = await ok("fixture: A creates Project", () => projA.projectCreate.create({ name: `${stamp} project`, key: `Q${stamp.slice(-4).toUpperCase()}`, startDate: A.today, endDate: A.today, template: "kanban", attemptId: crypto.randomUUID() }), (p) => p.id);
      if (!team || !project) throw new Error("fixtures missing");
      created.team = team.id;
      created.project = project.id;
      {
        const teamS = teamsB;
        const before = new Set((await teamS.teamInvitations.listMine()).map((entry) => entry.id));
        await ok("fixture: invite B to Team + Project (member)", async () => {
          await teamsA.teamInvitations.send(team.id, { emails: [accB!.email], role: "member" });
          await projA.memberInvites.send(project.id, [accB!.email], "member");
        });
        await ok("fixture: B accepts Team", async () => {
          const offer = (await teamS.teamInvitations.listMine()).find((entry) => !before.has(entry.id));
          if (!offer) throw new Error("no team offer");
          await teamS.teamInvitations.accept(offer.id);
        });
        await ok("fixture: B accepts Project", async () => {
          const offer = (await projB.invitations.listMine())[0];
          if (!offer) throw new Error("no project offer");
          await projB.invitations.accept(offer.id);
        });
      }
      const sources: Record<"project" | "team", MsgSource> = {
        project: { kind: "project", workspaceId: project.id, name: `${stamp} project` },
        team: { kind: "team", workspaceId: team.id, name: `${stamp} team` },
      };
      const titleCount = async (kind: "team" | "project", title: string): Promise<number> =>
        kind === "team" ? (await teamsA.teamTasks.list(team.id)).filter((task) => task.title === title).length : (await projA.projectTasks.list(project.id)).tasks.filter((task) => task.title === title).length;
      const rawConvert = (client: ApiClient, meetingId: string, actionId: string, key = newIdempotencyKey()) =>
        attempt(() => rawOf(client).request("post", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: meetingId, actionId }, header: { "Idempotency-Key": key }, body: {} }));
      const start = new Date(Date.now() + 3_600_000).toISOString();
      const end = new Date(Date.now() + 7_200_000).toISOString();
      const meetingsByKind: Record<string, { meetingId: string; ids: Record<string, string> }> = {};

      for (const kind of ["project", "team"] as const) {
        const tag = `A-${kind}`;
        const source = sources[kind];
        const people = await mA.meetings.invitable(source);
        const bId = people.find((p) => p.name === accB!.name)?.id;
        if (!bId) {
          say("FAIL", `${tag}: roster lacks B`);
          continue;
        }
        const meetingId = await ok(`${tag}: A creates ${kind} meeting (B invited)`, () => mA.meetings.create({ title: `${stamp}-${kind} sync`, source, start, end, inviteeIds: [bId], link: null, clientOpId: crypto.randomUUID() }), (id) => id);
        if (!meetingId) continue;
        created[`${kind}Meeting`] = meetingId;
        await ok(`${tag}: B RSVPs going`, () => mB.meetings.rsvp(meetingId, "going"));
        const labels = ["happy", "idem", "withdrawn", "wrongws"];
        await ok(`${tag}: A drafts minutes with 4 action items`, () => mA.minutes.save(meetingId, { summary: "s", decisions: [], actionItems: labels.map((label) => ({ id: crypto.randomUUID(), text: `${stamp}-${kind}-${label}`, assignee: null, due: null, task: null })) }));
        await ok(`${tag}: submit (reviewer B), approve, finalize -> FINAL`, async () => {
          await mA.minutes.submit(meetingId, [bId]);
          await mB.minutes.approve(meetingId, "ok");
          await mA.minutes.finalize(meetingId);
        });
        const minutes = await mA.minutes.get(meetingId);
        const items = minutes?.actionItems ?? [];
        check(`${tag}: minutes FINAL with 4 items`, minutes?.status === "final" && items.length === 4, `${minutes?.status} ${items.length}`);
        const ids: Record<string, string> = {};
        for (const label of labels) ids[label] = items.find((i) => i.text.endsWith(`-${label}`))?.id ?? "";
        meetingsByKind[kind] = { meetingId, ids };
        const text = (label: string) => `${stamp}-${kind}-${label}`;

        // creation before release refused
        const beforeRelease = await rawConvert(B.client, meetingId, ids.happy!);
        check(`${tag}: convert BEFORE release refused, no task`, beforeRelease.outcome === "refused" && (await titleCount(kind, text("happy"))) === 0, st(beforeRelease));
        for (const label of labels) {
          const rev = (await sh(mA).sh4b.releaseState(meetingId, ids[label]!)).revision;
          await sh(mA).sh4b.setRelease(meetingId, ids[label]!, true, rev);
        }
        say("INFO", `${tag}: all 4 items released by A`);

        // WRONG WORKSPACE
        const cConv = await sh(mC).sh4b.convert(meetingId, [ids.wrongws!]).then((r) => r.map((x) => `${x.status}:${reasonOf(x.error)}`).join(","), (e: unknown) => `threw ${reasonOf(e)}`);
        check(`${tag}: wrong-workspace C refused by adapter, nothing created`, !cConv.startsWith("converted") && (await titleCount(kind, text("wrongws"))) === 0, cConv);
        const cRaw = await rawConvert(C.client, meetingId, ids.wrongws!);
        check(`${tag}: server refuses wrong-workspace C (raw POST)`, cRaw.outcome === "refused" && (await titleCount(kind, text("wrongws"))) === 0, st(cRaw));

        // WITHDRAWN release
        const wRev = (await sh(mA).sh4b.releaseState(meetingId, ids.withdrawn!)).revision;
        await ok(`${tag}: A withdraws release of 'withdrawn'`, () => sh(mA).sh4b.setRelease(meetingId, ids.withdrawn!, false, wRev));
        const wConv = await sh(mB).sh4b.convert(meetingId, [ids.withdrawn!]).then((r) => r.map((x) => `${x.status}:${x.error?.reason ?? ""}`).join(","), (e: unknown) => `threw ${reasonOf(e)}`);
        check(`${tag}: withdrawn release -> adapter convert refused`, wConv.startsWith("failed") && (await titleCount(kind, text("withdrawn"))) === 0, wConv);
        const wRaw = await rawConvert(B.client, meetingId, ids.withdrawn!);
        check(`${tag}: server refuses withdrawn release (raw POST)`, wRaw.outcome === "refused" && (await titleCount(kind, text("withdrawn"))) === 0, st(wRaw));

        // SAFE REPLAY with raw first call, same key, second key, adapter
        const key = conversionKey(meetingId, ids.idem!);
        const first = await rawConvert(A.client, meetingId, ids.idem!, key);
        check(`${tag}: 'idem' first convert (raw, key K) succeeds`, first.outcome === "ok", st(first));
        const linkId = first.data?.id as string | undefined;
        const taskIdRaw = (first.data?.task as { id?: string } | null)?.id;
        const sameKey = await rawConvert(A.client, meetingId, ids.idem!, key);
        check(`${tag}: same Idempotency-Key replay returns the same link`, sameKey.outcome === "ok" && sameKey.data?.id === linkId, st(sameKey));
        const otherKey = await rawConvert(A.client, meetingId, ids.idem!);
        say("INFO", `${tag}: second convert with a NEW key -> ${st(otherKey)}; same link id: ${otherKey.data?.id === linkId}; same task id: ${(otherKey.data?.task as { id?: string } | null)?.id === taskIdRaw}`);
        const viaAdapter = await sh(mB).sh4b.convert(meetingId, [ids.idem!]);
        check(`${tag}: adapter convert by member B reports 'already'`, viaAdapter[0]?.status === "already", `${viaAdapter[0]?.status}`);
        const viaOwner = await sh(mA).sh4b.convert(meetingId, [ids.idem!]);
        check(`${tag}: adapter convert by owner A reports 'already'`, viaOwner[0]?.status === "already", `${viaOwner[0]?.status}`);
        const linkRows = (await rawA.request("get", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: meetingId, actionId: ids.idem! }, query: { limit: 50 } })).data.items as { id: string; task: { id: string } | null }[];
        check(`${tag}: exactly one task link for the action`, linkRows.length === 1 && linkRows[0]!.id === linkId, `${linkRows.length} link(s)`);
        check(`${tag}: exactly ONE task in the ${kind} task list after convert + same-key replay + new-key + 2 adapter calls`, (await titleCount(kind, text("idem"))) === 1, `${await titleCount(kind, text("idem"))}`);
        if (taskIdRaw) created[`${kind}IdemTask`] = taskIdRaw;

        // HAPPY: adapter conversion, visibility
        const conv = await sh(mA).sh4b.convert(meetingId, [ids.happy!]);
        check(`${tag}: A converts 'happy' via adapter -> converted`, conv[0]?.status === "converted", `${conv[0]?.status}:${reasonOf(conv[0]?.error)}`);
        const taskId = conv[0]?.link?.task?.id;
        check(`${tag}: link carries the created task`, Boolean(taskId), taskId);
        if (!taskId) continue;
        created[`${kind}HappyTask`] = taskId;
        check(`${tag}: sh4b.taskLinks (work links; the minutes view shows personal links only by design) carries the task`, (await sh(mA).sh4b.taskLinks(meetingId, ids.happy!)).some((l) => l.task?.id === taskId));
        if (kind === "project") {
          const opened = await projA.projectTasks.get(project.id, taskId).then((t) => `opened "${t.title}" status ${t.statusId} phase ${String(t.phaseId)}`, (e: unknown) => `FAILED ${reasonOf(e)}`);
          check(`${tag}: owner opens via projectTasks.get`, opened.startsWith("opened"), opened);
          const list = await projA.projectTasks.list(project.id);
          check(`${tag}: owner's Project task list shows both converted tasks`, list.tasks.some((t) => t.id === taskId) && list.tasks.some((t) => t.id === taskIdRaw), `${list.tasks.length} rows`);
          check(`${tag}: member B opens via projectTasks.get`, await projB.projectTasks.get(project.id, taskId).then(() => true, () => false));
          check(`${tag}: member B's list shows it`, (await projB.projectTasks.list(project.id)).tasks.some((t) => t.id === taskId));
          const assoc = await attempt(() => rawA.request("get", "/api/v1/projects/{id}/tasks/{taskId}/association", { path: { id: project.id, taskId } }));
          check(`${tag}: ProjectTask association served through the API`, assoc.outcome === "ok" && assoc.data?.projectId === project.id, JSON.stringify(assoc.data ?? assoc));
          const assoc2 = await attempt(() => rawA.request("get", "/api/v1/projects/{id}/tasks/{taskId}/association", { path: { id: project.id, taskId: taskIdRaw! } }));
          check(`${tag}: association of the 'idem' task also served`, assoc2.outcome === "ok" && assoc2.data?.projectId === project.id, JSON.stringify(assoc2.data ?? assoc2));
          const outsiderOpen = await projC.projectTasks.get(project.id, taskId).then(() => "opened", (e: unknown) => `refused ${reasonOf(e)}`);
          check(`${tag}: outsider C cannot open the task`, outsiderOpen.startsWith("refused"), outsiderOpen);
          const outsiderList = await projC.projectTasks.list(project.id).then(() => "listed", (e: unknown) => `refused ${reasonOf(e)}`);
          check(`${tag}: outsider C cannot list the Project tasks`, outsiderList.startsWith("refused"), outsiderList);
          const rawList = await attempt(() => rawOf(C.client).request("get", "/api/v1/projects/{id}/tasks", { path: { id: project.id }, query: { limit: 10 } }));
          say("INFO", `${tag}: outsider C raw GET project tasks -> ${st(rawList)}`);
        } else {
          const listed = await teamsA.teamTasks.list(team.id);
          check(`${tag}: owner's Team task list shows both converted tasks`, listed.some((t) => t.id === taskId) && listed.some((t) => t.id === taskIdRaw), `${listed.length} rows`);
          const opened = await teamsA.teamTasks.get(taskId, undefined, team.id).then((t) => `opened "${(t as { title?: string }).title}"`, (e: unknown) => `FAILED ${reasonOf(e)}`);
          check(`${tag}: owner opens via teamTasks.get`, opened.startsWith("opened"), opened);
          check(`${tag}: member B opens via teamTasks.get`, await teamsB.teamTasks.get(taskId, undefined, team.id).then(() => true, () => false));
          check(`${tag}: member B's list shows it`, (await teamsB.teamTasks.list(team.id)).some((t) => t.id === taskId));
          const outsiderOpen = await teamsC.teamTasks.get(taskId, undefined, team.id).then(() => "opened", (e: unknown) => `refused ${reasonOf(e)}`);
          check(`${tag}: outsider C cannot open the task`, outsiderOpen.startsWith("refused"), outsiderOpen);
          const outsiderList = await teamsC.teamTasks.list(team.id).then(() => "listed", (e: unknown) => `refused ${reasonOf(e)}`);
          check(`${tag}: outsider C cannot list the Team tasks`, outsiderList.startsWith("refused"), outsiderList);
        }
        check(`${tag}: one task per converted item (happy 1, idem 1, withdrawn 0, wrongws 0)`, [await titleCount(kind, text("happy")), await titleCount(kind, text("idem")), await titleCount(kind, text("withdrawn")), await titleCount(kind, text("wrongws"))].join() === "1,1,0,0");
      }

      // cross-workspace action id under another meeting
      const pm = meetingsByKind.project;
      const tm = meetingsByKind.team;
      if (pm && tm) {
        const mismatch = await rawConvert(A.client, tm.meetingId, pm.ids.wrongws!);
        check("team meeting id + PROJECT meeting's action id refused (raw)", mismatch.outcome === "refused", st(mismatch));
        check("no extra task from the mismatch", (await titleCount("project", `${stamp}-project-wrongws`)) === 0 && (await titleCount("team", `${stamp}-team-wrongws`)) === 0);
      }
      say("INFO", `ids: ${JSON.stringify(created)}`);
      say("INFO", `convert POST status log:\n  ${statusLog.join("\n  ")}`);
    } finally {
      const report = `P11 A CONVERSION\n${lines.join("\n")}\n`;
      console.log(report);
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report, "utf8");
      A.end();
      B.end();
      C.end();
      vi.unstubAllGlobals();
    }
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([]);
  });
});
