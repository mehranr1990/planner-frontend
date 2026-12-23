import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { newIdempotencyKey } from "@/api/client";
import { createApiMessaging } from "../api/api-messaging-repository";
import { createApiProjectRepositories } from "../api/api-project-repositories";
import { createApiTeamRepositories } from "../api/api-team-repositories";
import { liveConfigured, liveSession } from "../api/live-support";
import type { MsgSource } from "../messaging-domain";

/*
 * P08 Backend-corrections live probe (items 1-4) against the scratch Backend.
 * Accounts: P08_ACCOUNTS = { accounts: [A,B,C,D,...] }.  A owner, B member, C outsider, D second member.
 * Raw API where the Client adapter has no call yet (search paging, busy-visibility read, duplicate invitations);
 * the REAL Client adapters for conversation/meeting setup and for the Project/Team task reads (item 4).
 * Lines: PASS / FAIL / INFO. Report: LIVE_REPORT.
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

type Account = { email: string; password: string; userId: string; name: string };
const accounts = process.env.P08_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P08_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
type Json = Record<string, unknown>;
type Raw = { request: (method: string, path: string, options?: unknown) => Promise<{ data: Json; etag?: string }> };
const rawOf = (client: ApiClient) => client as unknown as Raw;
async function who(client: ApiClient) {
  const { data } = await rawOf(client).request("get", "/api/v1/auth/get-session");
  return (data.user as { id: string }).id;
}
/** Status + public reason of a refused raw call ("ok" when it succeeded). */
async function attempt(run: () => Promise<{ data: Json }>): Promise<{ outcome: string; status?: number; code?: string; data?: Json }> {
  try {
    const { data } = await run();
    return { outcome: "ok", data };
  } catch (error) {
    const e = error as { status?: number; details?: { code?: string }[] };
    return { outcome: "refused", status: e.status, code: e.details?.map((d) => d.code).join("+") ?? "" };
  }
}

describe.skipIf(!liveConfigured || !accounts || accounts.length < 4)("P08 backend corrections: search cursor, busy visibility, duplicate invitations, project task association (live)", () => {
  it("journey", { timeout: 1_500_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB, accC, accD] = accounts!;
    const A = await liveSession(login(accA!));
    const B = await liveSession(login(accB!));
    const C = await liveSession(login(accC!));
    const D = await liveSession(login(accD!));
    const idOf = { A: await who(A.client), B: await who(B.client), C: await who(C.client), D: await who(D.client) };
    const make = (session: { client: ApiClient }, account: Account, id: string) => createApiMessaging(session.client, { id, name: account.name });
    const [mA, mB, mC, mD] = [make(A, accA!, idOf.A), make(B, accB!, idOf.B), make(C, accC!, idOf.C), make(D, accD!, idOf.D)];
    const stamp = `fixbe-${Date.now().toString(36).slice(-5)}`;
    const teamsA = createApiTeamRepositories(A.client);
    const projA = createApiProjectRepositories(A.client, { today: () => A.today });
    const rawA = rawOf(A.client);
    const send = (m: typeof mA, conversationId: string, body: string) => m.messages.send(conversationId, { clientOpId: crypto.randomUUID(), body });
    const accept = async (m: typeof mA, conversationId: string) => {
      const offer = (await m.conversations.invitations()).find((entry) => entry.conversationId === conversationId);
      if (!offer) throw new Error("no offer");
      await m.conversations.respondInvitation(offer, true);
    };

    try {
      // ───────────────── Item 1: search cursor ─────────────────
      const token = `quokka${Date.now().toString(36).slice(-6)}`;
      const conv1 = await ok("1: A creates group 1 with B", () => mA.conversations.create({ personIds: [idOf.B], name: `${stamp} s1`, clientOpId: crypto.randomUUID() }));
      if (conv1) {
        await ok("1: B accepts", () => accept(mB, conv1));
        const sent1: string[] = [];
        for (let i = 0; i < 7; i++) {
          const message = await send(mA, conv1, `s1 ${token} ${i}`);
          sent1.push(message.id);
        }
        const pageThrough = async (client: ApiClient, extra: Json, limit: number) => {
          const ids: string[] = [];
          let cursor: string | undefined;
          let pages = 0;
          do {
            const { data } = await rawOf(client).request("get", "/api/v1/messaging/search", { query: { q: token, limit, ...extra, ...(cursor ? { cursor } : {}) } });
            ids.push(...(data.items as { message: { id: string } }[]).map((item) => item.message.id));
            cursor = (data.nextCursor as string | null) ?? undefined;
            pages += 1;
          } while (cursor && pages < 20);
          return { ids, pages };
        };
        const one = await pageThrough(A.client, { conversationId: conv1 }, 3);
        check("1: single conversation, 7 hits, limit 3 → 3 pages (3+3+1), cursor ends", one.pages === 3 && one.ids.length === 7, `pages ${one.pages} ids ${one.ids.length}`);
        check("1: no duplicate, none missing (single conversation)", new Set(one.ids).size === 7 && sent1.every((id) => one.ids.includes(id)));
        const exact = (await rawA.request("get", "/api/v1/messaging/search", { query: { q: token, limit: 7, conversationId: conv1 } })).data;
        check("1: exactly limit hits → no next cursor", (exact.items as unknown[]).length === 7 && exact.nextCursor === null, `cursor ${String(exact.nextCursor)}`);
        const big = await attempt(() => rawA.request("get", "/api/v1/messaging/search", { query: { q: token, limit: 100 } }));
        say("INFO", `1: raw search with limit=100 (what the Client adapter sends: PAGE=100 in api-messaging-repository.ts) → ${big.outcome} HTTP ${big.status ?? 200}`);
        const adapterHits = await mA.messages.search(token, { in: conv1 }).then((hits) => `${hits.length} hits`, (e: unknown) => `FAILED ${reasonOf(e)}`);
        say("INFO", `1: REAL adapter search of one conversation → ${adapterHits}`);

        const conv2 = await ok("1: A creates group 2 with B", () => mA.conversations.create({ personIds: [idOf.B], name: `${stamp} s2`, clientOpId: crypto.randomUUID() }));
        if (conv2) {
          await ok("1: B accepts group 2", () => accept(mB, conv2));
          const sent2: string[] = [];
          for (let i = 0; i < 5; i++) sent2.push((await send(mA, conv2, `s2 ${token} ${i}`)).id);
          const both = await pageThrough(A.client, {}, 4);
          const expected = [...sent1, ...sent2];
          check("1: two conversations, 12 hits, limit 4 → all paged without gaps/duplicates", both.ids.length === 12 && new Set(both.ids).size === 12 && expected.every((id) => both.ids.includes(id)), `pages ${both.pages} ids ${both.ids.length}`);
          const tie = await pageThrough(A.client, {}, 1);
          check("1: limit 1 across both conversations walks all 12", tie.ids.length === 12 && new Set(tie.ids).size === 12, `${tie.ids.length}`);
          const outsider = await pageThrough(C.client, {}, 3);
          check("1: outsider C gets nothing", outsider.ids.length === 0);
          const outsiderOne = await pageThrough(C.client, { conversationId: conv1 }, 3);
          check("1: outsider C asking for conversation 1 gets nothing", outsiderOne.ids.length === 0);
          const bBefore = await pageThrough(B.client, { conversationId: conv2 }, 3);
          check("1: member B reads conversation 2 hits", bBefore.ids.length === 5, `${bBefore.ids.length}`);
          const bPerson = (await mA.conversations.participants(conv2)).find((p) => p.name === accB!.name);
          await ok("1: A removes B from group 2", () => mA.conversations.removePerson(conv2, bPerson!.id));
          const bAfter = await pageThrough(B.client, { conversationId: conv2 }, 3);
          check("1: removed B gets nothing from group 2", bAfter.ids.length === 0, `${bAfter.ids.length}`);
          const bAll = await pageThrough(B.client, {}, 3);
          check("1: removed B still sees only group 1 (7)", bAll.ids.length === 7 && bAll.ids.every((id) => sent1.includes(id)), `${bAll.ids.length}`);
        }
      }

      // ───────────────── fixtures: team + project with B and D as members ─────────────────
      const team = await ok("fixture: A creates team", () => teamsA.teams.create({ name: `${stamp} team`, planningMode: "weekly" }), (t) => t.id.slice(0, 8));
      const project = await ok("fixture: A creates project", () => projA.projectCreate.create({ name: `${stamp} project`, key: `F${stamp.slice(-4).toUpperCase()}`, startDate: A.today, endDate: A.today, template: "kanban", attemptId: crypto.randomUUID() }), (p) => p.id.slice(0, 8));
      if (!team || !project) throw new Error("fixtures missing");
      for (const [session, account] of [[B, accB!], [D, accD!]] as const) {
        const teamS = createApiTeamRepositories(session.client);
        const projS = createApiProjectRepositories(session.client, { today: () => session.today });
        const before = new Set((await teamS.teamInvitations.listMine()).map((entry) => entry.id));
        await ok(`fixture: invite ${account.name} to team + project`, async () => {
          await teamsA.teamInvitations.send(team.id, { emails: [account.email], role: "member" });
          await projA.memberInvites.send(project.id, [account.email], "member");
        });
        await ok(`fixture: ${account.name} accepts team`, async () => {
          const offer = (await teamS.teamInvitations.listMine()).find((entry) => !before.has(entry.id));
          if (!offer) throw new Error("no team offer");
          await teamS.teamInvitations.accept(offer.id);
        });
        await ok(`fixture: ${account.name} accepts project`, async () => {
          const offer = (await projS.invitations.listMine())[0];
          if (!offer) throw new Error("no project offer");
          await projS.invitations.accept(offer.id);
        });
      }
      const projectSource: MsgSource = { kind: "project", workspaceId: project.id, name: `${stamp} project` };
      const teamSource: MsgSource = { kind: "team", workspaceId: team.id, name: `${stamp} team` };
      const people = await mA.meetings.invitable(projectSource);
      const bActor = people.find((p) => p.name === accB!.name)?.id;
      const dActor = people.find((p) => p.name === accD!.name)?.id;
      if (!bActor || !dActor) throw new Error("roster lacks B or D");
      const start = new Date(Date.now() + 3_600_000).toISOString();
      const end = new Date(Date.now() + 7_200_000).toISOString();

      // ───────────────── Item 2: busy visibility read + revision ─────────────────
      const meetingId = await ok("2: A creates project meeting (B invited)", () => mA.meetings.create({ title: `${stamp} busy`, source: projectSource, start, end, inviteeIds: [bActor], link: null, clientOpId: crypto.randomUUID() }), (id) => id.slice(0, 8));
      if (meetingId) {
        const access = (client: ApiClient) => rawOf(client).request("get", "/api/v1/meetings/{id}/access/me", { path: { id: meetingId } }).then((r) => r.data);
        const fresh = await liveSession(login(accA!));
        const first = (await access(fresh.client)).busyVisibility as { visibility: string; revision: number } | undefined;
        check("2: fresh sign-in reads setting + revision (never saved → NONE, revision 1)", first?.visibility === "NONE" && first.revision === 1, JSON.stringify(first));
        const put = (client: ApiClient, visibility: string, revision: number) =>
          attempt(() => rawOf(client).request("put", "/api/v1/meetings/{id}/busy-visibility", { path: { id: meetingId }, header: { "If-Match": `"${revision}"` }, body: { visibility } }));
        const set = await put(fresh.client, "SOURCE", first?.revision ?? 1);
        check("2: update with the SERVED revision succeeds", set.outcome === "ok" && set.data?.visibility === "SOURCE", JSON.stringify(set.data ?? set));
        const after = (await access(A.client)).busyVisibility as { visibility: string; revision: number } | undefined;
        check("2: another session sees the new value and revision after reload", after?.visibility === "SOURCE" && after.revision === Number(set.data?.revision), JSON.stringify(after));
        const stale = await put(A.client, "NONE", first?.revision ?? 1);
        check("2: stale revision → 409", stale.status === 409, JSON.stringify(stale));
        const [r1, r2] = await Promise.all([put(A.client, "NONE", after?.revision ?? 2), put(fresh.client, "NONE", after?.revision ?? 2)]);
        const statuses = [r1.outcome === "ok" ? 200 : r1.status, r2.outcome === "ok" ? 200 : r2.status].sort();
        check("2: concurrent changes with one revision → exactly one 200 and one 409", statuses.join() === "200,409", statuses.join());
        const final = (await access(A.client)).busyVisibility as { visibility: string; revision: number } | undefined;
        check("2: refetch after the 409 serves the winner's revision", final !== undefined && final.revision === (after?.revision ?? 0) + 1, JSON.stringify(final));
        await ok("2: B RSVPs going (becomes a member)", () => mB.meetings.rsvp(meetingId, "going"));
        const bAccess = (await access(B.client)).busyVisibility;
        check("2: participant B (not organizer) is not served the setting", bAccess === undefined);
        const bPut = await put(B.client, "SOURCE", 1);
        check("2: participant B cannot update (403)", bPut.status === 403, JSON.stringify(bPut));
        const cAccess = await attempt(() => rawOf(C.client).request("get", "/api/v1/meetings/{id}/access/me", { path: { id: meetingId } }));
        check("2: outsider C cannot read the meeting access (403/404)", cAccess.status === 403 || cAccess.status === 404, JSON.stringify(cAccess));
        say("INFO", "2: recurring busy visibility not probed (the setting is per meeting, no recurrence-specific behaviour in this change)");
        fresh.end();
      }

      // ───────────────── Item 3: duplicate invitations (meeting) ─────────────────
      const dupMeeting = await ok("3: A creates project meeting with B invited", () => mA.meetings.create({ title: `${stamp} dup`, source: projectSource, start, end, inviteeIds: [bActor], link: null, clientOpId: crypto.randomUUID() }), (id) => id.slice(0, 8));
      if (dupMeeting) {
        const meetingRevision = async () => { const read = await rawA.request("get", "/api/v1/meetings/{id}", { path: { id: dupMeeting } }); return `"${String(read.data.revision)}"`; };
        const invite = (actorId: string, id: string, key: string, tag: string) =>
          attempt(() => rawA.request("post", "/api/v1/meetings/{id}/invitations", { path: { id: dupMeeting }, header: { "If-Match": tag, "Idempotency-Key": key }, body: { id, actorId } }));
        const pendingOf = async (actorId: string) => (await mA.shared!.sh4a.invitations(dupMeeting)).filter((row) => row.recipientActorId === actorId && row.state === "PENDING").length;
        check("3m: B has exactly one pending invitation from creation", (await pendingOf(bActor)) === 1);
        const dupB = await invite(bActor, crypto.randomUUID(), newIdempotencyKey(), await meetingRevision());
        check("3m: second active invite to B refused with 409 INVITATION_ALREADY_PENDING", dupB.status === 409 && dupB.code === "INVITATION_ALREADY_PENDING", JSON.stringify(dupB));
        check("3m: still exactly one pending for B", (await pendingOf(bActor)) === 1);

        const key = newIdempotencyKey();
        const id = crypto.randomUUID();
        const tag = await meetingRevision();
        const firstD = await invite(dActor, id, key, tag);
        check("3m: first invite to D succeeds", firstD.outcome === "ok", JSON.stringify(firstD));
        const replay = await invite(dActor, id, key, tag);
        check("3m: replay with the same key/id/body returns the same invitation", replay.outcome === "ok" && replay.data?.id === firstD.data?.id, JSON.stringify(replay.data ?? replay));
        check("3m: one pending for D after replay", (await pendingOf(dActor)) === 1);
        const row = (await mA.shared!.sh4a.invitations(dupMeeting)).find((entry) => entry.id === firstD.data?.id);
        if (row) {
          await ok("3m: revoke D", () => mA.shared!.sh4a.revokeInvitation(dupMeeting, { id: row.id, revision: row.revision }));
          check("3m: no pending for D after revoke", (await pendingOf(dActor)) === 0);
        }
        const raceTag = await meetingRevision();
        const race = await Promise.all([0, 1, 2].map(() => invite(dActor, crypto.randomUUID(), newIdempotencyKey(), raceTag)));
        const winners = race.filter((entry) => entry.outcome === "ok").length;
        check("3m: three parallel submissions to D → exactly one succeeds, others refused 409", winners === 1 && race.filter((entry) => entry.status === 409).length === 2, race.map((entry) => `${entry.outcome}:${entry.status ?? ""}:${entry.code ?? ""}`).join(" | "));
        check("3m: exactly one pending for D after the race", (await pendingOf(dActor)) === 1);
        await ok("3m: D declines", () => mD.meetings.rsvp(dupMeeting, "not-going"));
        const afterDecline = await invite(dActor, crypto.randomUUID(), newIdempotencyKey(), await meetingRevision());
        check("3m: re-invite after decline works", afterDecline.outcome === "ok", JSON.stringify(afterDecline));
        check("3m: exactly one pending for D after re-invite", (await pendingOf(dActor)) === 1);
      }

      // ───────────────── Item 3: duplicate invitations (conversation) ─────────────────
      const chan = await ok("3c: A creates group with B invited (pending)", () => mA.conversations.create({ personIds: [idOf.B], name: `${stamp} inv`, clientOpId: crypto.randomUUID() }));
      if (chan) {
        const tagOf = async () => { const read = await rawA.request("get", "/api/v1/conversations/{id}", { path: { id: chan } }); return `"${String(read.data.revision)}"`; };
        const invite = (userId: string, id: string, key: string, tag: string) =>
          attempt(() => rawA.request("post", "/api/v1/conversations/{id}/invitations", { path: { id: chan }, header: { "If-Match": tag, "Idempotency-Key": key }, body: { id, userId } }));
        const sent = async () => (await rawA.request("get", "/api/v1/conversations/{id}/invitations", { path: { id: chan }, query: { limit: 50 } })).data.items as { id: string; revision: number; state: string; recipientActorId?: string; expiresAt: string }[];
        const livePending = async () => (await sent()).filter((row) => row.state === "PENDING" && Date.parse(row.expiresAt) > Date.now());
        check("3c: one pending (B) from creation", (await livePending()).length === 1);
        const dupB = await invite(idOf.B, crypto.randomUUID(), newIdempotencyKey(), await tagOf());
        check("3c: second active invite to B refused with 409 INVITATION_ALREADY_PENDING", dupB.status === 409 && dupB.code === "INVITATION_ALREADY_PENDING", JSON.stringify(dupB));
        check("3c: still one pending", (await livePending()).length === 1);
        const key = newIdempotencyKey();
        const id = crypto.randomUUID();
        const tag = await tagOf();
        const firstD = await invite(idOf.D, id, key, tag);
        check("3c: first invite to D succeeds", firstD.outcome === "ok", JSON.stringify(firstD));
        const replay = await invite(idOf.D, id, key, tag);
        check("3c: replay with the same key returns the same invitation", replay.outcome === "ok" && replay.data?.id === firstD.data?.id, JSON.stringify(replay.data ?? replay));
        check("3c: two pending (B, D) after replay", (await livePending()).length === 2);
        const dRow = (await livePending()).find((row) => row.id === firstD.data?.id);
        if (dRow) {
          await ok("3c: revoke D", () => mA.conversations.revokeInvitation(chan, { id: dRow.id, revision: dRow.revision, inviterName: null, expiresAt: dRow.expiresAt }));
          check("3c: one pending after revoke", (await livePending()).length === 1);
        }
        const raceTag = await tagOf();
        const race = await Promise.all([0, 1, 2].map(() => invite(idOf.D, crypto.randomUUID(), newIdempotencyKey(), raceTag)));
        check("3c: three parallel submissions to D → exactly one succeeds, others refused 409", race.filter((entry) => entry.outcome === "ok").length === 1 && race.filter((entry) => entry.status === 409).length === 2, race.map((entry) => `${entry.outcome}:${entry.status ?? ""}:${entry.code ?? ""}`).join(" | "));
        check("3c: two pending (B, D) after the race", (await livePending()).length === 2);
        const dOffer = (await mD.conversations.invitations()).find((entry) => entry.conversationId === chan);
        if (dOffer) await ok("3c: D declines", () => mD.conversations.respondInvitation(dOffer, false));
        const again = await invite(idOf.D, crypto.randomUUID(), newIdempotencyKey(), await tagOf());
        check("3c: re-invite after decline works", again.outcome === "ok", JSON.stringify(again));
        check("3c: two pending again", (await livePending()).length === 2);
      }
      void mC;

      // ───────────────── Item 4: converted tasks open through the Project / Team adapters ─────────────────
      const projB = createApiProjectRepositories(B.client, { today: () => B.today });
      const teamsB = createApiTeamRepositories(B.client);
      for (const kind of ["project", "team"] as const) {
        const source = kind === "project" ? projectSource : teamSource;
        const tag = `4${kind[0]}:`;
        const people4 = await mA.meetings.invitable(source);
        const bId = people4.find((p) => p.name === accB!.name)?.id;
        if (!bId) {
          say("FAIL", `${tag} roster lacks B`);
          continue;
        }
        const meeting = await ok(`${tag} A creates ${kind} meeting (B invited)`, () => mA.meetings.create({ title: `${stamp}-${kind} conv`, source, start, end, inviteeIds: [bId], link: null, clientOpId: crypto.randomUUID() }), (id) => id.slice(0, 8));
        if (!meeting) continue;
        await ok(`${tag} B RSVPs going`, () => mB.meetings.rsvp(meeting, "going"));
        await ok(`${tag} A drafts minutes with 2 action items`, () => mA.minutes.save(meeting, { summary: "s", decisions: [], actionItems: ["One", "Two"].map((text) => ({ id: crypto.randomUUID(), text: `${stamp}-${kind}-${text}`, assignee: null, due: null, task: null })) }));
        await ok(`${tag} submit, approve, finalize`, async () => {
          await mA.minutes.submit(meeting, [bId]);
          await mB.minutes.approve(meeting, "ok");
          await mA.minutes.finalize(meeting);
        });
        const items = (await mA.minutes.get(meeting))?.actionItems ?? [];
        check(`${tag} minutes FINAL with 2 items`, items.length === 2);
        for (const item of items) {
          await ok(`${tag} A releases "${item.text.slice(-6)}"`, async () => mA.shared!.sh4b.setRelease(meeting, item.id, true, (await mA.shared!.sh4b.releaseState(meeting, item.id)).revision));
          const converted = await ok(`${tag} A converts "${item.text.slice(-6)}"`, () => mA.shared!.sh4b.convert(meeting, [item.id]), (r) => r.map((x) => x.status).join(","));
          if (converted?.[0]?.status !== "converted") continue;
          const link = (await mA.shared!.sh4b.taskLinks(meeting, item.id)).find((candidate) => candidate.task);
          const taskId = link?.task?.id;
          check(`${tag} link carries the created task`, Boolean(taskId), taskId?.slice(0, 8));
          if (!taskId) continue;
          if (kind === "project") {
            const opened = await projA.projectTasks.get(project.id, taskId).then((task) => `opened "${task.title}" status ${task.statusId} phase ${String(task.phaseId)}`, (e: unknown) => `FAILED ${reasonOf(e)}`);
            check(`${tag} owner opens it with the normal projectTasks.get`, opened.startsWith("opened"), opened);
            const list = await projA.projectTasks.list(project.id);
            check(`${tag} owner's Project task list shows it`, list.tasks.some((task) => task.id === taskId), `${list.tasks.length} rows`);
            const openedB = await projB.projectTasks.get(project.id, taskId).then((task) => `opened "${String((task as unknown as { title?: string; task?: { title?: string } }).title ?? (task as unknown as { task?: { title?: string } }).task?.title)}"`, (e: unknown) => `FAILED ${reasonOf(e)}`);
            check(`${tag} member B opens it`, openedB.startsWith("opened"), openedB);
            const listB = await projB.projectTasks.list(project.id);
            check(`${tag} member B's list shows it`, listB.tasks.some((task) => task.id === taskId));
            const assoc = await attempt(() => rawA.request("get", "/api/v1/projects/{id}/tasks/{taskId}/association", { path: { id: project.id, taskId } }));
            check(`${tag} raw association read is served (no section yet)`, assoc.outcome === "ok", JSON.stringify(assoc.data ?? assoc));
            const replay = await mA.shared!.sh4b.convert(meeting, [item.id]);
            check(`${tag} retry is "already" and creates no duplicate`, replay[0]?.status === "already" && (await projA.projectTasks.list(project.id)).tasks.filter((task) => task.title === item.text).length === 1);
          } else {
            const listed = await teamsA.teamTasks.list(team.id);
            check(`${tag} owner's Team task list shows it`, listed.some((task) => task.id === taskId), `${listed.length} rows`);
            const opened = await teamsA.teamTasks.get(taskId, undefined, team.id).then((task) => `opened "${String((task as unknown as { title?: string; task?: { title?: string } }).title ?? (task as unknown as { task?: { title?: string } }).task?.title)}"`, (e: unknown) => `FAILED ${reasonOf(e)}`);
            check(`${tag} owner opens it with teamTasks.get`, opened.startsWith("opened"), opened);
            const openedB = await teamsB.teamTasks.get(taskId, undefined, team.id).then((task) => `opened "${String((task as unknown as { title?: string; task?: { title?: string } }).title ?? (task as unknown as { task?: { title?: string } }).task?.title)}"`, (e: unknown) => `FAILED ${reasonOf(e)}`);
            check(`${tag} member B opens it`, openedB.startsWith("opened"), openedB);
            const outsiderOpen = await createApiTeamRepositories(C.client).teamTasks.get(taskId, undefined, team.id).then(() => "opened", (e: unknown) => `refused ${reasonOf(e)}`);
            check(`${tag} outsider C cannot open it`, outsiderOpen.startsWith("refused"), outsiderOpen);
          }
        }
        if (kind === "project") {
          const outsiderList = await createApiProjectRepositories(C.client, { today: () => C.today }).projectTasks.list(project.id).then(() => "listed", (e: unknown) => `refused ${reasonOf(e)}`);
          check(`${tag} outsider C cannot list the Project tasks`, outsiderList.startsWith("refused"), outsiderList);
        }
      }
    } finally {
      const report = lines.join("\n");
      console.log(report);
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report + "\n");
      A.end();
      B.end();
      C.end();
      D.end();
    }
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([]);
  });
});
