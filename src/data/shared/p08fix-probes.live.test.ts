import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { newIdempotencyKey } from "@/api/client";
import { createApiMessaging } from "../api/api-messaging-repository";
import { createApiCompanyRepository } from "../api/api-company-repository";
import { createApiProjectRepositories } from "../api/api-project-repositories";
import { createApiTeamRepositories } from "../api/api-team-repositories";
import { liveConfigured, liveSession } from "../api/live-support";
import type { MsgSource } from "../messaging-domain";
import { createPoller, type Visibility } from "./sh1-polling";
import { pageFeedCursors, type FeedMessage } from "./sh1";
import { conversionKey } from "./sh4b";

/*
 * P08 correction probes (owner item 10) against the scratch Backend, through the REAL adapters (repo.shared.shN + the
 * existing repositories). Accounts: P08_ACCOUNTS = { accounts: [A..G] }
 *   A owner / organiser, B member, C outsider (owns a second team), D member (later removed from the workspace),
 *   E member (later removed from the meeting), F member / DM partner / Company member, G DM partner (blocked by A).
 * (a) revoked + blocked access to polling and receipts   (b) wrong-workspace / revoked task conversion
 * (c) COMPANY channel creation                            (d) recurring busy visibility
 * Lines: PASS / FAIL / INFO / POLICY-BLOCKED / NOT EXERCISED. Report: LIVE_REPORT.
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
  if (!error) return "none";
  const e = error as { kind?: string; reason?: string; code?: string; status?: number; details?: { code?: string }[] };
  return [e.kind ?? e.code, e.status ? `HTTP ${e.status}` : undefined, e.reason, e.details?.map((d) => d.code).join("+")].filter(Boolean).join("/") || String(error);
};
/** "ok" or the status / kind a call was refused with. */
async function outcome(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    return reasonOf(error);
  }
}
const isRefusal = (value: string) => /403|404|forbidden|not-found|not-admitted|blocked/.test(value);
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
async function waitFor(condition: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (condition()) return true;
    await sleep(200);
  }
  return condition();
}

type Account = { email: string; password: string; userId: string; name: string };
const accounts = process.env.P08_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P08_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
type Json = Record<string, unknown>;
type Raw = { request: (method: string, path: string, options?: unknown) => Promise<{ data: Json }> };
const rawOf = (client: ApiClient) => client as unknown as Raw;
async function who(client: ApiClient) {
  const { data } = await rawOf(client).request("get", "/api/v1/auth/get-session");
  return (data.user as { id: string }).id;
}
async function rawAttempt(run: () => Promise<{ data: Json }>): Promise<{ outcome: string; status?: number; code?: string; data?: Json }> {
  try {
    const { data } = await run();
    return { outcome: "ok", data };
  } catch (error) {
    const e = error as { status?: number; details?: { code?: string }[] };
    return { outcome: "refused", status: e.status, code: e.details?.map((d) => d.code).join("+") ?? "" };
  }
}
const alwaysVisible: Visibility = { visible: () => true, subscribe: () => () => undefined };

describe.skipIf(!liveConfigured || !accounts || accounts.length < 7)("P08 corrections: focused live probes (polling/receipts, conversion, Company channel, busy)", () => {
  it("probes", { timeout: 2_400_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const acc = accounts!;
    const [accA, accB, accC, accD, accE, accF, accG] = acc as [Account, Account, Account, Account, Account, Account, Account];
    const sessions = [];
    for (const account of acc.slice(0, 7)) sessions.push(await liveSession(login(account)));
    const [A, B, C, D, E, F, G] = sessions as [(typeof sessions)[number], ...(typeof sessions)[number][]] as [
      (typeof sessions)[number], (typeof sessions)[number], (typeof sessions)[number], (typeof sessions)[number], (typeof sessions)[number], (typeof sessions)[number], (typeof sessions)[number],
    ];
    say("INFO", "7 accounts signed in once each");
    const make = async (session: { client: ApiClient }, account: Account) => createApiMessaging(session.client, { id: await who(session.client), name: account.name });
    const [mA, mB, mC, mD, mE, mF, mG] = [await make(A, accA), await make(B, accB), await make(C, accC), await make(D, accD), await make(E, accE), await make(F, accF), await make(G, accG)];
    const sh = (repo: typeof mA) => {
      if (!repo.shared) throw new Error("no shared repository");
      return repo.shared;
    };
    const stamp = `pr-${Date.now().toString(36).slice(-5)}`;
    const send = (m: typeof mA, conversationId: string, body: string) => m.messages.send(conversationId, { clientOpId: crypto.randomUUID(), body });
    const accept = async (m: typeof mA, conversationId: string) => {
      const offer = (await m.conversations.invitations()).find((entry) => entry.conversationId === conversationId);
      if (!offer) throw new Error("no offer");
      await m.conversations.respondInvitation(offer, true);
    };
    const actorOf = async (m: typeof mA, conversationId: string, name: string) => (await m.conversations.participants(conversationId)).find((p) => p.name === name)?.id;

    /* ══════════════ (a) revoked / blocked access to polling and receipts ══════════════ */
    const section = async (name: string, run: () => Promise<void>) => {
      say("INFO", `──────── ${name} ────────`);
      try {
        await run();
      } catch (error) {
        say("FAIL", `${name} aborted — ${reasonOf(error)} ${(error as Error).message}`);
      }
    };

    const watch = (m: typeof mA, conversationId: string) => {
      const state = { stopped: null as { reason: string; status: number } | null, updates: 0 };
      const poller = createPoller<FeedMessage>({
        source: sh(m).sh1.source(conversationId),
        visibility: alwaysVisible,
        onUpdate: () => void (state.updates += 1),
        onStop: (reason, status) => (state.stopped = { reason, status }),
        onReload: () => undefined,
        intervalMs: 400,
        maxIntervalMs: 800,
        backoffBaseMs: 500,
        backoffMaxMs: 2_000,
      });
      return { poller, state };
    };
    const reads = async (m: typeof mA, conversationId: string, cursor: string) => ({
      recovery: await outcome(() => sh(m).sh1.recovery(conversationId)),
      mediaTimeline: await outcome(() => sh(m).sh1.mediaTimeline(conversationId)),
      mediaChanges: await outcome(() => sh(m).sh1.mediaChanges(conversationId, cursor)),
    });

    await section("(a1) REMOVED MEMBER: polling + receipts", async () => {
      const group = await mA.conversations.create({ personIds: [accB.userId, accD.userId], name: `${stamp} grp`, clientOpId: crypto.randomUUID() });
      await accept(mB, group);
      await accept(mD, group);
      const m1 = await send(mA, group, `${stamp} from A`);
      const mB1 = await send(mB, group, `${stamp} from B`);
      const pageB = await mB.messages.page(group);
      const startCursor = pageFeedCursors.get(pageB) ?? (await sh(mB).sh1.recovery(group)).changeCursor;
      const bCursor = (await sh(mB).sh1.recovery(group)).changeCursor;

      // success cases (member)
      const before = await reads(mB, group, bCursor);
      check("member B: recovery / media-timeline / media-changes allowed", Object.values(before).every((v) => v === "ok"), JSON.stringify(before));
      await ok("member B: receipt settings read", () => sh(mB).sh3.receipts.preference(group), (p) => `shareReceipts ${p.shareReceipts}`);
      await ok("sender A reads receipts of own message (counts)", () => sh(mA).sh3.receipts.detail(group, m1.id), (d) => JSON.stringify(d));
      await ok("sender B reads receipts of own message", () => sh(mB).sh3.receipts.detail(group, mB1.id), (d) => JSON.stringify(d));
      const nonSender = await outcome(() => sh(mD).sh3.receipts.detail(group, m1.id));
      check("member D (not the sender) is refused A's receipts", isRefusal(nonSender), nonSender);

      const { poller, state } = watch(mB, group);
      poller.start(startCursor);
      await sleep(1_500);
      check("B's poller runs while a member", !poller.state.stopped && poller.state.requests > 0, `requests ${poller.state.requests}`);

      const bActor = await actorOf(mA, group, accB.name);
      if (!bActor) throw new Error("B not in roster");
      await ok("A removes B", () => mA.conversations.removePerson(group, bActor));
      check("B's poller stops on its own", await waitFor(() => state.stopped !== null, 20_000), JSON.stringify(state.stopped));
      check("stop reason is a revocation (403/404)", state.stopped?.status === 403 || state.stopped?.status === 404, `status ${state.stopped?.status}`);
      const frozen = poller.state.requests;
      await sleep(4_000);
      check("request count frozen after the stop", poller.state.requests === frozen, `${frozen} -> ${poller.state.requests}`);
      poller.poke();
      poller.start(startCursor);
      await sleep(1_500);
      check("poke()/start() on the stopped poller send nothing", poller.state.requests === frozen, `requests ${poller.state.requests}`);

      const after = await reads(mB, group, bCursor);
      for (const [name, value] of Object.entries(after)) check(`removed B: ${name} refused`, isRefusal(value), value);
      const regroup = await outcome(() => sh(mB).sh1.recovery(group));
      say("INFO", `removed B: recovery again -> ${regroup}`);
      const pref = await outcome(() => sh(mB).sh3.receipts.preference(group));
      check("removed B: receipt-settings (progress) read refused", isRefusal(pref), pref);
      const set = await outcome(() => sh(mB).sh3.receipts.setSharing(group, false));
      check("removed B: receipt-settings change refused", isRefusal(set), set);
      const own = await outcome(() => sh(mB).sh3.receipts.detail(group, mB1.id));
      check("removed B: receipts of B's OWN earlier message refused", isRefusal(own), own);
      const other = await outcome(() => sh(mB).sh3.receipts.detail(group, m1.id));
      check("removed B: receipts of A's message refused", isRefusal(other), other);
      const cvs = await mB.conversations.get(group).then((c) => `access=${(c as { access?: string }).access}`, (e: unknown) => reasonOf(e));
      say("INFO", `removed B: conversations.get -> ${cvs}`);
      // controls: the still-present member keeps access
      const ctlD = await reads(mD, group, (await sh(mD).sh1.recovery(group)).changeCursor);
      check("control: member D still reads recovery/timeline/changes", Object.values(ctlD).every((v) => v === "ok"), JSON.stringify(ctlD));
      await ok("control: sender A still reads receipts after B's removal", () => sh(mA).sh3.receipts.detail(group, m1.id), (d) => JSON.stringify(d));
      poller.stop();
    });

    const dmCase = async (label: string, blocker: typeof mA, blocked: typeof mA, blockerName: string, blockedName: string, blockerAcc: Account, blockedAcc: Account) => {
      // the blocker opens the DM with the other party so both directions are exercised through one helper
      const dm = await mA.conversations.create({ personIds: [blocker === mA ? blockedAcc.userId : blockerAcc.userId], clientOpId: crypto.randomUUID() });
      const other = blocker === mA ? blocked : blocker;
      await accept(other, dm).catch(() => undefined);
      const aMsg = await send(mA, dm, `${stamp} ${label} A->`);
      const oMsg = await send(other, dm, `${stamp} ${label} <-other`);
      await other.conversations.markRead(dm).catch(() => undefined);
      await mA.conversations.markRead(dm).catch(() => undefined);
      const cursors = { A: (await sh(mA).sh1.recovery(dm)).changeCursor, O: (await sh(other).sh1.recovery(dm)).changeCursor };
      say("INFO", `${label}: baseline (before block) ${blockerName} blocks ${blockedName}`);
      const base = await sh(mA).sh3.receipts.detail(dm, aMsg.id).then((d) => JSON.stringify(d), (e: unknown) => reasonOf(e));
      say("INFO", `${label}: baseline A receipts of A's message -> ${base}`);
      const wA = watch(mA, dm);
      const wO = watch(other, dm);
      wA.poller.start(cursors.A);
      wO.poller.start(cursors.O);
      await sleep(1_500);
      check(`${label}: both pollers run before the block`, wA.poller.state.requests > 0 && wO.poller.state.requests > 0 && !wA.state.stopped && !wO.state.stopped, `A ${wA.poller.state.requests}, other ${wO.poller.state.requests}`);

      const blockerActor = blocker === mA ? ((await mA.conversations.get(dm)) as { other?: { id: string } }).other?.id : ((await blocker.conversations.get(dm)) as { other?: { id: string } }).other?.id;
      if (!blockerActor) throw new Error("no actor to block");
      // blocker's settings.block takes the OTHER person's actor id as seen in that DM
      await ok(`${label}: ${blockerName} blocks ${blockedName}`, () => blocker.settings.block(blockerActor));
      await sleep(3_000);
      const liveA = `A: stopped=${JSON.stringify(wA.state.stopped)} requests=${wA.poller.state.requests}`;
      const liveO = `other: stopped=${JSON.stringify(wO.state.stopped)} requests=${wO.poller.state.requests}`;
      say("INFO", `${label}: after block, poller states -> ${liveA}; ${liveO}`);
      const requestsA = wA.poller.state.requests;
      const requestsO = wO.poller.state.requests;
      await sleep(3_000);
      say("INFO", `${label}: request growth in 3 s after block: A +${wA.poller.state.requests - requestsA}, other +${wO.poller.state.requests - requestsO}`);
      say("INFO", `${label}: A reads -> ${JSON.stringify(await reads(mA, dm, cursors.A))}; other reads -> ${JSON.stringify(await reads(other, dm, cursors.O))}`);
      say("INFO", `${label}: receipts A(sender) of A's message -> ${await sh(mA).sh3.receipts.detail(dm, aMsg.id).then((d) => JSON.stringify(d), (e: unknown) => reasonOf(e))}`);
      say("INFO", `${label}: receipts other(sender) of its message -> ${await sh(other).sh3.receipts.detail(dm, oMsg.id).then((d) => JSON.stringify(d), (e: unknown) => reasonOf(e))}`);
      say("INFO", `${label}: receipt settings A -> ${await sh(mA).sh3.receipts.preference(dm).then((p) => JSON.stringify(p), (e: unknown) => reasonOf(e))}; other -> ${await sh(other).sh3.receipts.preference(dm).then((p) => JSON.stringify(p), (e: unknown) => reasonOf(e))}`);
      say("INFO", `${label}: A sends after the block -> ${await outcome(() => send(mA, dm, `${stamp} ${label} A after`))}; other sends -> ${await outcome(() => send(other, dm, `${stamp} ${label} other after`))}`);
      const newestA = await mA.messages.page(dm).then((p) => `${p.items.length} items`, (e: unknown) => reasonOf(e));
      say("INFO", `${label}: A history after block -> ${newestA}; other history -> ${await other.messages.page(dm).then((p) => `${p.items.length} items`, (e: unknown) => reasonOf(e))}`);
      const stoppedAny = Boolean(wA.state.stopped || wO.state.stopped);
      say("INFO", `${label}: RESULT a block ${stoppedAny ? "STOPS" : "does NOT stop"} polling (${stoppedAny ? "a poller received a refusal" : "both pollers kept reading with 200"})`);
      wA.poller.stop();
      wO.poller.stop();
      await blocker.settings.unblock(blockerActor).catch(() => undefined);
      void blocked;
    };

    await section("(a2) DM BLOCK, A is blocked by F (F is the blocker)", async () => {
      await dmCase("blockF", mF, mA, accF.name, accA.name, accF, accA);
    });
    await section("(a3) DM BLOCK, A blocks G (A is the blocker)", async () => {
      await dmCase("blockG", mA, mG, accA.name, accG.name, accA, accG);
    });

    /* ══════════════ (b) task conversion ══════════════ */
    const teamsA = createApiTeamRepositories(A.client);
    const projA = createApiProjectRepositories(A.client, { today: () => A.today });
    let team: { id: string } | undefined;
    let project: { id: string } | undefined;
    const kinds: { kind: "team" | "project"; source: MsgSource; meetingId: string; items: { id: string; text: string }[]; ids: Record<string, string> }[] = [];

    await section("(b0) fixtures: team + project, members B D E F, outsider C with its own team", async () => {
      team = await ok("A creates team", () => teamsA.teams.create({ name: `${stamp} team`, planningMode: "weekly" }), (t) => t.id.slice(0, 8));
      project = await ok("A creates project", () => projA.projectCreate.create({ name: `${stamp} project`, key: `P${stamp.slice(-4).toUpperCase()}`, startDate: A.today, endDate: A.today, template: "kanban", attemptId: crypto.randomUUID() }), (p) => p.id.slice(0, 8));
      if (!team || !project) throw new Error("fixtures missing");
      for (const [session, account] of [[B, accB], [D, accD], [E, accE], [F, accF]] as const) {
        const teamS = createApiTeamRepositories(session.client);
        const projS = createApiProjectRepositories(session.client, { today: () => session.today });
        const before = new Set((await teamS.teamInvitations.listMine()).map((entry) => entry.id));
        await teamsA.teamInvitations.send(team.id, { emails: [account.email], role: "member" });
        await projA.memberInvites.send(project.id, [account.email], "member");
        const offer = (await teamS.teamInvitations.listMine()).find((entry) => !before.has(entry.id));
        if (!offer) throw new Error(`no team offer for ${account.name}`);
        await teamS.teamInvitations.accept(offer.id);
        const pOffer = (await projS.invitations.listMine())[0];
        if (!pOffer) throw new Error(`no project offer for ${account.name}`);
        await projS.invitations.accept(pOffer.id);
      }
      say("PASS", "B, D, E, F are members of the team and the project");
      const teamsC = createApiTeamRepositories(C.client);
      const ownTeam = await ok("C (outsider to A's workspace) creates its OWN team (C can create tasks THERE)", () => teamsC.teams.create({ name: `${stamp} C-team`, planningMode: "weekly" }), (t) => t.id.slice(0, 8));
      if (ownTeam) await ok("C creates a task in its own team (proves write rights elsewhere)", () => teamsC.teamTasks.create(ownTeam.id, { title: `${stamp} c-own` } as never), (t) => (t as { id: string }).id.slice(0, 8));
    });

    const titleCount = async (kind: "team" | "project", title: string): Promise<number> => {
      if (kind === "team") return (await teamsA.teamTasks.list(team!.id)).filter((task) => task.title === title).length;
      return (await projA.projectTasks.list(project!.id)).tasks.filter((task) => task.title === title).length;
    };
    const rawConvert = async (client: ApiClient, meetingId: string, actionId: string) =>
      rawAttempt(() => rawOf(client).request("post", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: meetingId, actionId }, header: { "Idempotency-Key": newIdempotencyKey() }, body: {} }));
    const status = (r: { outcome: string; status?: number; code?: string }) => (r.outcome === "ok" ? "SERVER CREATED A LINK" : `HTTP ${r.status} ${r.code}`);

    if (team && project) {
      for (const kind of ["team", "project"] as const) {
        await section(`(b) ${kind.toUpperCase()} destination`, async () => {
          const source: MsgSource = kind === "team" ? { kind: "team", workspaceId: team!.id, name: `${stamp} team` } : { kind: "project", workspaceId: project!.id, name: `${stamp} project` };
          const people = await mA.meetings.invitable(source);
          const idOf = (name: string) => people.find((p) => p.name === name)?.id;
          const [bId, dId, eId] = [idOf(accB.name), idOf(accD.name), idOf(accE.name)];
          if (!bId || !dId || !eId) throw new Error("roster lacks B/D/E");
          const start = new Date(Date.now() + 3_600_000).toISOString();
          const end = new Date(Date.now() + 7_200_000).toISOString();
          const meetingId = await mA.meetings.create({ title: `${stamp}-${kind} sync`, source, start, end, inviteeIds: [bId, dId, eId], link: null, clientOpId: crypto.randomUUID() });
          for (const m of [mB, mD, mE]) await m.meetings.rsvp(meetingId, "going");
          const labels = ["happy", "wrongws", "revoked", "removed", "withdrawn"];
          await mA.minutes.save(meetingId, { summary: "s", decisions: [], actionItems: labels.map((label) => ({ id: crypto.randomUUID(), text: `${stamp}-${kind}-${label}`, assignee: null, due: null, task: null })) });
          await mA.minutes.submit(meetingId, [bId]);
          await mB.minutes.approve(meetingId, "ok");
          await mA.minutes.finalize(meetingId);
          const minutes = await mA.minutes.get(meetingId);
          const items = minutes?.actionItems ?? [];
          check(`${kind}: minutes FINAL with 5 items`, minutes?.status === "final" && items.length === 5, `${minutes?.status} ${items.length}`);
          const ids: Record<string, string> = {};
          for (const label of labels) ids[label] = items.find((i) => i.text.endsWith(`-${label}`))?.id ?? "";
          for (const label of labels) {
            const rev = (await sh(mA).sh4b.releaseState(meetingId, ids[label]!)).revision;
            await sh(mA).sh4b.setRelease(meetingId, ids[label]!, true, rev);
          }
          kinds.push({ kind, source, meetingId, items: items.map((i) => ({ id: i.id, text: i.text })), ids });
          const text = (label: string) => `${stamp}-${kind}-${label}`;

          // WRONG WORKSPACE: C is writer in its own team, outsider to this meeting/workspace
          const cDest = await sh(mC).sh4b.destination(meetingId).then((d) => JSON.stringify(d), (e: unknown) => `refused ${reasonOf(e)}`);
          say("INFO", `${kind}: C destination -> ${cDest}`);
          const cConv = await sh(mC).sh4b.convert(meetingId, [ids.wrongws!]).then((r) => r.map((x) => `${x.status}:${reasonOf(x.error)}`).join(","), (e: unknown) => `threw ${reasonOf(e)}`);
          check(`${kind}: wrong-workspace user C refused by the adapter, nothing created`, !cConv.startsWith("converted") && (await titleCount(kind, text("wrongws"))) === 0, cConv);
          const cRaw = await rawConvert(C.client, meetingId, ids.wrongws!);
          check(`${kind}: server itself refuses wrong-workspace C (raw POST)`, cRaw.outcome === "refused" && (await titleCount(kind, text("wrongws"))) === 0, status(cRaw));

          // REVOKED from the meeting (E): removed from the meeting by the organiser
          const members = await sh(mA).sh4a.members(meetingId);
          const eRow = members.find((row) => row.name === accE.name);
          if (!eRow) say("FAIL", `${kind}: E not in the meeting roster`);
          else {
            await ok(`${kind}: organiser A removes E from the meeting`, () => sh(mA).sh4a.removeMember(meetingId, { memberId: eRow.memberId, revision: eRow.revision }));
            const eConv = await sh(mE).sh4b.convert(meetingId, [ids.removed!]).then((r) => r.map((x) => `${x.status}:${reasonOf(x.error)}`).join(","), (e: unknown) => `threw ${reasonOf(e)}`);
            check(`${kind}: meeting-removed E refused by the adapter, no task`, !eConv.startsWith("converted") && (await titleCount(kind, text("removed"))) === 0, eConv);
            const eRaw = await rawConvert(E.client, meetingId, ids.removed!);
            check(`${kind}: server refuses meeting-removed E (raw POST), no task`, eRaw.outcome === "refused" && (await titleCount(kind, text("removed"))) === 0, status(eRaw));
          }

          // REVOKED from the workspace (D): removed from team / project, still on the meeting roster
          const dRow = kind === "team" ? (await teamsA.teamMembers.list(team!.id)).find((row) => row.person.name === accD.name)?.person.id : (await projA.members.list(project!.id)).find((row) => row.person.name === accD.name)?.person.id;
          if (!dRow) say("FAIL", `${kind}: D not in the workspace roster`);
          else {
            const dBefore = await sh(mD).sh4b.destination(meetingId).then((d) => `canCreate=${d.canCreateTasks} blocked=${d.blocked}`, (e: unknown) => `refused ${reasonOf(e)}`);
            say("INFO", `${kind}: D destination BEFORE removal -> ${dBefore}`);
            await ok(`${kind}: A removes D from the ${kind}`, () => (kind === "team" ? teamsA.teamMembers.remove(team!.id, dRow) : projA.members.remove(project!.id, dRow)));
            const dAfter = await sh(mD).sh4b.destination(meetingId).then((d) => `canCreate=${d.canCreateTasks} blocked=${d.blocked}`, (e: unknown) => `refused ${reasonOf(e)}`);
            say("INFO", `${kind}: D destination AFTER removal -> ${dAfter}`);
            const dConv = await sh(mD).sh4b.convert(meetingId, [ids.revoked!]).then((r) => r.map((x) => `${x.status}:${reasonOf(x.error)}`).join(","), (e: unknown) => `threw ${reasonOf(e)}`);
            check(`${kind}: workspace-removed D refused by the adapter, no task`, !dConv.startsWith("converted") && (await titleCount(kind, text("revoked"))) === 0, dConv);
            const dRaw = await rawConvert(D.client, meetingId, ids.revoked!);
            const dCount = await titleCount(kind, text("revoked"));
            check(`${kind}: server refuses workspace-removed D (raw POST bypassing the client pre-check), no task`, dRaw.outcome === "refused" && dCount === 0, `${status(dRaw)}; tasks ${dCount}`);
            if (dRaw.outcome === "ok") say("INFO", `${kind}: BACKEND observation: a member removed from the ${kind} but still on the meeting roster could convert through the server (the Client pre-check is the only guard)`);
          }

          // WITHDRAWN release
          const wRev = (await sh(mA).sh4b.releaseState(meetingId, ids.withdrawn!)).revision;
          await ok(`${kind}: organiser withdraws the release of the 'withdrawn' item`, () => sh(mA).sh4b.setRelease(meetingId, ids.withdrawn!, false, wRev));
          const wConv = await sh(mB).sh4b.convert(meetingId, [ids.withdrawn!]).then((r) => r.map((x) => `${x.status}:${r[0]?.error?.reason ?? ""}`).join(","), (e: unknown) => `threw ${reasonOf(e)}`);
          check(`${kind}: withdrawn release -> convert refused (not-released), no task`, wConv.startsWith("failed") && (await titleCount(kind, text("withdrawn"))) === 0, wConv);
          const wRaw = await rawConvert(B.client, meetingId, ids.withdrawn!);
          check(`${kind}: server refuses a withdrawn release (raw POST)`, wRaw.outcome === "refused" && (await titleCount(kind, text("withdrawn"))) === 0, status(wRaw));

          // SUCCESS: B converts, retry no duplicate, openable through the normal Project/Team reads
          const first = await sh(mB).sh4b.convert(meetingId, [ids.happy!]);
          check(`${kind}: member B converts the released item`, first[0]?.status === "converted", `${first[0]?.status}:${reasonOf(first[0]?.error)}`);
          const retry = await sh(mB).sh4b.convert(meetingId, [ids.happy!]);
          check(`${kind}: retry by B reports already-converted`, retry[0]?.status === "already", `${retry[0]?.status}`);
          const viaA = await sh(mA).sh4b.convert(meetingId, [ids.happy!]);
          check(`${kind}: another authorized user (A) converting the same item gets already-converted`, viaA[0]?.status === "already", `${viaA[0]?.status}`);
          const replay = await rawAttempt(() => rawOf(A.client).request("post", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: meetingId, actionId: ids.happy! }, header: { "Idempotency-Key": conversionKey(meetingId, ids.happy!) }, body: {} }));
          say("INFO", `${kind}: raw replay with the conversion key -> ${replay.outcome === "ok" ? "same link" : status(replay)}`);
          const count = await titleCount(kind, text("happy"));
          check(`${kind}: exactly ONE task in the ${kind} task list after convert + retry + A + replay`, count === 1, `${count}`);
          const taskId = first[0]?.link?.task?.id;
          if (taskId) {
            if (kind === "team") {
              const got = await teamsA.teamTasks.get(taskId, undefined, team!.id).then((t) => `title ok=${(t as { title?: string }).title === text("happy")}`, (e: unknown) => `FAILED ${reasonOf(e)}`);
              check("team: teamTasks.get opens the created task", got === "title ok=true", got);
              const asB = await createApiTeamRepositories(B.client).teamTasks.get(taskId, undefined, team!.id).then(() => "ok", (e: unknown) => `FAILED ${reasonOf(e)}`);
              check("team: member B (not creator-only) opens it too", asB === "ok", asB);
            } else {
              const got = await projA.projectTasks.get(project!.id, taskId).then((t) => `title ok=${t.title === text("happy")}; phase ${t.phaseId ?? "none"}`, (e: unknown) => `FAILED ${reasonOf(e)}`);
              check("project: projectTasks.get opens the created task", got.startsWith("title ok=true"), got);
              const asB = await createApiProjectRepositories(B.client, { today: () => B.today }).projectTasks.get(project!.id, taskId).then(() => "ok", (e: unknown) => `FAILED ${reasonOf(e)}`);
              check("project: member B opens it too", asB === "ok", asB);
              const listed = (await projA.projectTasks.list(project!.id)).tasks.some((t) => t.id === taskId);
              check("project: projectTasks.list shows the created task", listed);
            }
          } else say("FAIL", `${kind}: no task id on the converted link`);
        });
      }

      // cross-workspace action item: a member of both meetings uses the OTHER workspace's meeting id
      if (kinds.length === 2) {
        await section("(b) action item of a meeting in ANOTHER workspace", async () => {
          const [t, p] = [kinds.find((k) => k.kind === "team")!, kinds.find((k) => k.kind === "project")!];
          const spare = `${stamp}-team-happy`;
          void spare;
          const mismatch = await sh(mA).sh4b.convert(t.meetingId, [p.ids.happy!]).then((r) => r.map((x) => `${x.status}:${reasonOf(x.error)}`).join(","), (e: unknown) => `threw ${reasonOf(e)}`);
          check("team meeting id + PROJECT meeting's action item is refused / not created", !mismatch.startsWith("converted") && !mismatch.startsWith("already"), mismatch);
          const mismatchRaw = await rawAttempt(() => rawOf(A.client).request("post", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: t.meetingId, actionId: p.ids.happy! }, header: { "Idempotency-Key": newIdempotencyKey() }, body: {} }));
          check("server refuses a foreign action id under another meeting (raw POST)", mismatchRaw.outcome === "refused", status(mismatchRaw));
          const counts = [await titleCount("team", `${stamp}-team-happy`), await titleCount("project", `${stamp}-project-happy`)];
          check("no extra tasks from the mismatch (team 1, project 1)", counts.join() === "1,1", counts.join());
          const outsider = await sh(mC).sh4b.convert(p.meetingId, [t.ids.happy!]).then((r) => r.map((x) => x.status).join(","), (e: unknown) => `threw ${reasonOf(e)}`);
          check("outsider C with an action item of another workspace's meeting: not converted", !outsider.startsWith("converted"), outsider);
        });
      }
    }

    /* ══════════════ (d) busy visibility / recurrence ══════════════ */
    await section("(d) busy visibility", async () => {
      if (!team) throw new Error("no team");
      const source: MsgSource = { kind: "team", workspaceId: team.id, name: `${stamp} team` };
      const people = await mA.meetings.invitable(source);
      const bId = people.find((p) => p.name === accB.name)?.id;
      if (!bId) throw new Error("no B");
      const mk = (title: string) => mA.meetings.create({ title, source, start: new Date(Date.now() + 86_400_000).toISOString(), end: new Date(Date.now() + 90_000_000).toISOString(), inviteeIds: [bId], link: null, clientOpId: crypto.randomUUID() });
      const shown = `${stamp}-busy-SHOWN-secret-title`;
      const hidden = `${stamp}-busy-HIDDEN-secret-title`;
      const meetingShown = await mk(shown);
      const meetingHidden = await mk(hidden);
      const control = await sh(mA).sh4a.control(meetingShown);
      check("A (organiser) reads the busy setting + revision from access/me", control?.busy !== null && control?.busy !== undefined, JSON.stringify(control?.busy));
      const none = await sh(mF).sh4a.busy(source);
      check("default HIDDEN: non-member source member F sees no busy block", none.length === 0, `${none.length} block(s)`);
      const bAttempt = await sh(mB).sh4a.setBusyVisibility(meetingShown, "SOURCE", control?.busy?.revision ?? 1).then(() => "ok", (e: unknown) => reasonOf(e));
      check("participant B (not the organiser) cannot set it", bAttempt !== "ok", bAttempt);
      const set = await ok("A sets SOURCE", () => sh(mA).sh4a.setBusyVisibility(meetingShown, "SOURCE", control?.busy?.revision ?? 1), (r) => JSON.stringify(r));
      const stale = await sh(mA).sh4a.setBusyVisibility(meetingShown, "NONE", control?.busy?.revision ?? 1).then(() => "ok", (e: unknown) => reasonOf(e));
      check("stale revision -> conflict", /conflict|409/.test(stale), stale);
      const reread = await sh(mA).sh4a.control(meetingShown);
      check("setting + revision survive a reload", reread?.busy?.visibility === "SOURCE" && reread.busy.revision === set?.revision, JSON.stringify(reread?.busy));
      const blocks = await sh(mF).sh4a.busy(source);
      check("F (non-member) sees exactly the one SOURCE meeting as a busy block", blocks.length === 1, JSON.stringify(blocks));
      const rawF = await rawOf(F.client).request("get", "/api/v1/meeting-busy", { query: { sourceKind: "TEAM", sourceId: team.id } });
      const items = rawF.data.items as Json[];
      const flat = JSON.stringify(rawF.data);
      check("raw items carry ONLY schedule + recurrence", items.length === 1 && items.every((i) => Object.keys(i).sort().join() === "recurrence,schedule"), items.map((i) => Object.keys(i).join("+")).join(" | "));
      check("no title, no description, no meeting id anywhere in the payload", !flat.includes("secret-title") && !flat.includes(meetingShown) && !flat.includes(meetingHidden) && !/"(title|description|meetingId|id)"/.test(flat), flat.slice(0, 160));
      say("INFO", `busy block as the Client reports it: ${JSON.stringify(blocks[0])} (recurring=${blocks[0]?.recurring}; raw recurrence=${JSON.stringify(items[0]?.recurrence)})`);
      const bBlocks = await sh(mB).sh4a.busy(source);
      check("B (participant of the meetings) does not get its own meeting as a busy block", bBlocks.length === 0, `${bBlocks.length}`);
      const cBusy = await sh(mC).sh4a.busy(source).then((b) => `ok ${b.length}`, (e: unknown) => reasonOf(e));
      check("outsider C refused the busy list", cBusy !== "ok 0" && !cBusy.startsWith("ok"), cBusy);
      await ok("A flips it back to HIDDEN", async () => sh(mA).sh4a.setBusyVisibility(meetingShown, "NONE", (await sh(mA).sh4a.control(meetingShown))!.busy!.revision));
      check("HIDDEN again: F sees nothing", (await sh(mF).sh4a.busy(source)).length === 0);

      // recurrence
      const bodyBase = { id: crypto.randomUUID(), kind: "TEAM", sourceId: team.id, event: { title: `${stamp} rec`, schedule: { kind: "TIMED", timezone: "UTC", localStart: "2027-02-01T10:00", localEnd: "2027-02-01T11:00" } } };
      const withRec = await rawAttempt(() => rawOf(A.client).request("post", "/api/v1/meetings", { header: { "Idempotency-Key": newIdempotencyKey() }, body: { ...bodyBase, event: { ...bodyBase.event, recurrence: { frequency: "WEEKLY", interval: 1 } } } }));
      say("INFO", `POST /meetings with event.recurrence -> ${withRec.outcome === "ok" ? "ACCEPTED" : `refused HTTP ${withRec.status} ${withRec.code}`}`);
      const withoutRec = await rawAttempt(() => rawOf(A.client).request("post", "/api/v1/meetings", { header: { "Idempotency-Key": newIdempotencyKey() }, body: { ...bodyBase, id: crypto.randomUUID() } }));
      say("INFO", `control: the same POST without recurrence -> ${withoutRec.outcome === "ok" ? "accepted" : `refused HTTP ${withoutRec.status} ${withoutRec.code}`}`);
      const patched = await rawAttempt(() => rawOf(A.client).request("patch", "/api/v1/meetings/{id}", { path: { id: meetingShown }, header: { "If-Match": `"${reread?.revision ?? 1}"`, "Idempotency-Key": newIdempotencyKey() }, body: { event: { recurrence: { frequency: "WEEKLY", interval: 1 } } } }));
      say("INFO", `PATCH /meetings/{id} with event.recurrence -> ${patched.outcome === "ok" ? "ACCEPTED" : `refused HTTP ${patched.status} ${patched.code}`}`);
      if (withRec.outcome === "ok") say("INFO", "recurrence accepted: a recurring busy meeting COULD be exercised (extend this probe)");
      else say("NOT EXERCISED", "recurring busy visibility: POST/PATCH /meetings accept no recurrence (strict schema; the Backend serves `recurrence` from the calendar event, which meetings cannot set). The Client maps recurring = recurrence !== null (src/data/shared/sh4a.ts busy mapper) and never expands a series; verified only for the non-recurring case (recurrence null -> recurring=false).");
    });

    /* ══════════════ (c) Company channel creation ══════════════ */
    await section("(c) COMPANY channel creation", async () => {
      const company = createApiCompanyRepository(A.client);
      let created: { id: string } | undefined;
      try {
        created = await company.create({ name: `${stamp} Co`, legalName: `${stamp} Co LLC`, currency: "toman", fiscalStartMonth: 1, departments: ["Ops"] });
        say("PASS", `Company created by A (owner) — ${created.id.slice(0, 8)}`);
      } catch (error) {
        const e = error as { status?: number; code?: string; message?: string; details?: unknown };
        say("POLICY-BLOCKED", `Company create refused — ${reasonOf(error)} ${e.message ?? ""} ${JSON.stringify(e.details ?? "").slice(0, 200)}`);
        say("NOT EXERCISED", "COMPANY channel creation (no Company can be created locally; no policy data was seeded or altered)");
        return;
      }
      const companyId = created.id;
      const csource = { kind: "company" as const, workspaceId: companyId };
      try {
        const departments = await company.departments(companyId);
        const dept = departments[0];
        await ok("A invites F as MEMBER", () => company.invite(companyId, { email: accF.email, role: "member", departmentId: dept?.id ?? "", position: "Tester", supervisorId: null }));
        const fCompany = createApiCompanyRepository(F.client);
        const offer = (await fCompany.invitations()).find((entry) => (entry as { companyId?: string }).companyId === companyId) ?? (await fCompany.invitations())[0];
        if (offer) await ok("F accepts the Company invitation", () => fCompany.acceptInvitation(offer.id));
        else say("FAIL", "F has no Company invitation");

        const wsA = await ok("owner A: sh6.workspace(company)", () => sh(mA).sh6.workspace(csource), (w) => `canCreate ${w.canCreate}, roster ${w.roster.length}`);
        const wsF = await sh(mF).sh6.workspace(csource).then((w) => `canCreate ${w.canCreate}, roster ${w.roster.length}`, (e: unknown) => `refused ${reasonOf(e)}`);
        say("INFO", `member F: workspace -> ${wsF}`);
        const wsC = await sh(mC).sh6.workspace(csource).then((w) => `canCreate ${w.canCreate}, roster ${w.roster.length}`, (e: unknown) => `refused ${reasonOf(e)}`);
        say("INFO", `outsider C: workspace -> ${wsC}`);
        const fActor = wsA?.roster.find((person) => person.name === accF.name)?.actorId;
        const opId = crypto.randomUUID();
        const channel = await ok("owner A creates a Company channel with F on the roster", () => sh(mA).sh6.createChannel({ source: csource, title: `${stamp} company channel`, actorIds: fActor ? [fActor] : [], clientOpId: opId }), (c) => `${c.id.slice(0, 8)} invited ${c.invited}`);
        if (channel) {
          const replay = await sh(mA).sh6.createChannel({ source: csource, title: `${stamp} company channel`, actorIds: fActor ? [fActor] : [], clientOpId: opId }).then((c) => c.id, (e: unknown) => `err ${reasonOf(e)}`);
          check("retry with the same operation id returns the same channel", replay === channel.id, replay);
          const opened = await mA.conversations.get(channel.id).then((c) => `kind=${(c as { kind?: string }).kind}`, (e: unknown) => reasonOf(e));
          say("INFO", `A opens the channel -> ${opened}`);
          const fInvites = await mF.conversations.invitations().then((rows) => rows.filter((r) => r.conversationId === channel.id).length, () => -1);
          check("F received exactly one invitation to the channel", fInvites === 1, `${fInvites}`);
        }
        const fCreate = await outcome(() => sh(mF).sh6.createChannel({ source: csource, title: `${stamp} member channel`, actorIds: [], clientOpId: crypto.randomUUID() }));
        check("Company member F cannot create a channel (refused)", isRefusal(fCreate) || /forbidden/.test(fCreate), fCreate);
        const cCreate = await outcome(() => sh(mC).sh6.createChannel({ source: csource, title: `${stamp} outsider channel`, actorIds: [], clientOpId: crypto.randomUUID() }));
        check("outsider C cannot create a channel (refused)", isRefusal(cCreate) || /forbidden/.test(cCreate), cCreate);
        const invalid = await outcome(() => sh(mA).sh6.createChannel({ source: csource, title: `${stamp} bad roster`, actorIds: [crypto.randomUUID()], clientOpId: crypto.randomUUID() }));
        say("INFO", `owner A with an actor id outside the roster -> ${invalid}`);
      } finally {
        await company.archive(companyId).then(
          (s) => say("INFO", `cleanup: Company archived (${s.lifecycle})`),
          (e: unknown) => say("INFO", `cleanup: Company archive failed ${reasonOf(e)}`),
        );
      }
    });

    for (const session of sessions) session.end();
    vi.unstubAllGlobals();
    const report = `P08 CORRECTION PROBES (polling/receipts, conversion, Company channel, busy)\n${lines.join("\n")}\n`;
    if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report, "utf8");
    console.log(report);
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([]);
  });
});
