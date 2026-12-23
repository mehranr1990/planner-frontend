import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiMessaging } from "../api/api-messaging-repository";
import { createApiProjectRepositories } from "../api/api-project-repositories";
import { createApiTeamRepositories } from "../api/api-team-repositories";
import { liveConfigured, liveSession } from "../api/live-support";
import type { Sh6Repository, Sh6Source } from "./sh6";

/*
 * P08 SH-6 live journey (scratch Backend): channel creation with roster actor ids and roster invitations,
 * through the REAL adapter the UI uses (repo.shared.sh6). Accounts: P08_ACCOUNTS = { accounts: [A,B,C,D] }.
 *  A = Team/Project owner, B = member, D = member (invited later), C = outsider.
 * Lines: PASS / FAIL / INFO / POLICY-BLOCKED. Report: LIVE_REPORT.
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
const reasonOf = (error: unknown) => (error as { reason?: string; code?: string; status?: number }).reason ?? (error as { code?: string }).code ?? String(error);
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
async function refused(step: string, run: () => Promise<unknown>, reasons: string[]) {
  try {
    const value = await run();
    say("FAIL", `${step} — allowed (expected ${reasons.join("/")}): ${JSON.stringify(value)}`);
  } catch (error) {
    const reason = reasonOf(error);
    say(reasons.includes(reason) ? "PASS" : "FAIL", `${step} — refused as ${reason}${reasons.includes(reason) ? "" : ` (expected ${reasons.join("/")})`}`);
  }
}

type Account = { email: string; password: string; userId: string; name: string };
const accounts = process.env.P08_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P08_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;

const login = (account: Account) => ({ email: account.email, password: account.password });
async function who(client: ApiClient) {
  const { data } = await (client as unknown as { request: (m: "get", p: string) => Promise<{ data: { user: { id: string; name: string } } }> }).request("get", "/api/v1/auth/get-session");
  return { id: data.user.id, name: data.user.name };
}

describe.skipIf(!liveConfigured || !accounts || accounts.length < 4)("SH-6 channel creation and roster invitations (live)", () => {
  it("team + project: create with roster, retry, invite, refusals", { timeout: 1_200_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB, accC, accD] = accounts!;
    const A = await liveSession(login(accA!));
    const B = await liveSession(login(accB!));
    const C = await liveSession(login(accC!));
    const D = await liveSession(login(accD!));
    const make = async (session: { client: ApiClient }, account: Account) => createApiMessaging(session.client, { id: (await who(session.client)).id, name: account.name });
    const [mA, mB, mC, mD] = [await make(A, accA!), await make(B, accB!), await make(C, accC!), await make(D, accD!)];
    const sh = (repo: typeof mA): Sh6Repository => {
      if (!repo.shared) throw new Error("no shared repository");
      return repo.shared.sh6;
    };
    const stamp = `sh6-${Date.now().toString(36).slice(-5)}`;
    const teamsA = createApiTeamRepositories(A.client);
    const projA = createApiProjectRepositories(A.client, { today: () => A.today });
    const seen = new Set<string>();

    try {
      // ── Fixtures: a Team and a Project, A owner, B and D members, C outsider ──
      const team = await ok("fixture: A creates team", () => teamsA.teams.create({ name: `${stamp} team`, planningMode: "weekly" }), (t) => t.id.slice(0, 8));
      const project = await ok("fixture: A creates project", () => projA.projectCreate.create({ name: `${stamp} project`, key: `S${stamp.slice(-4).toUpperCase()}`, startDate: A.today, endDate: A.today, template: "kanban", attemptId: crypto.randomUUID() }), (p) => p.id.slice(0, 8));
      if (!team || !project) throw new Error("fixtures missing");
      for (const [session, account] of [[B, accB!], [D, accD!]] as const) {
        const teamB = createApiTeamRepositories(session.client);
        const projB = createApiProjectRepositories(session.client, { today: () => session.today });
        const before = new Set((await teamB.teamInvitations.listMine()).map((entry) => entry.id));
        await ok(`fixture: invite ${account.name} to team + project`, async () => {
          await teamsA.teamInvitations.send(team.id, { emails: [account.email], role: "member" });
          await projA.memberInvites.send(project.id, [account.email], "member");
        });
        await ok(`fixture: ${account.name} accepts team`, async () => {
          const offer = (await teamB.teamInvitations.listMine()).find((entry) => !before.has(entry.id));
          if (!offer) throw new Error("no team offer");
          await teamB.teamInvitations.accept(offer.id);
        });
        await ok(`fixture: ${account.name} accepts project`, async () => {
          const offer = (await projB.invitations.listMine())[0];
          if (!offer) throw new Error("no project offer");
          await projB.invitations.accept(offer.id);
        });
      }

      const sources: Record<"team" | "project", Sh6Source> = { team: { kind: "team", workspaceId: team.id }, project: { kind: "project", workspaceId: project.id } };
      for (const kind of ["team", "project"] as const) {
        const source = sources[kind];
        // ── Workspace hint + roster ──
        const wsA = await ok(`${kind}: owner A workspace hint + roster`, () => sh(mA).workspace(source), (w) => `canCreate=${w.canCreate} roster=${w.roster.map((p) => p.name).join(",")}`);
        const wsB = await ok(`${kind}: member B workspace hint`, () => sh(mB).workspace(source), (w) => `canCreate=${w.canCreate}`);
        if (wsA && !wsA.canCreate) say("FAIL", `${kind}: owner should be able to create`);
        if (wsB?.canCreate) say("FAIL", `${kind}: plain member should not be offered create`);
        await refused(`${kind}: outsider C workspace roster`, () => sh(mC).workspace(source), ["not-found", "forbidden"]);
        const bActor = wsA?.roster.find((p) => p.name === accB!.name)?.actorId;
        const dActor = wsA?.roster.find((p) => p.name === accD!.name)?.actorId;
        if (!bActor || !dActor) {
          say("FAIL", `${kind}: roster lacks B or D (names: ${wsA?.roster.map((p) => p.name).join(",")})`);
          continue;
        }

        // ── Create with roster + idempotent retry ──
        const clientOpId = crypto.randomUUID();
        const created = await ok(`${kind}: A creates channel with B (actor id)`, () => sh(mA).createChannel({ source, title: `${stamp}-${kind}`, actorIds: [bActor], clientOpId }), (r) => `id=${r.id.slice(0, 8)} invited=${r.invited}`);
        if (!created) continue;
        await ok(`${kind}: same clientOpId retry returns the same channel (no second channel)`, async () => {
          const again = await sh(mA).createChannel({ source, title: `${stamp}-${kind}`, actorIds: [bActor], clientOpId });
          if (again.id !== created.id) throw new Error(`second channel ${again.id}`);
        });
        // A fresh adapter instance (page reload) loses the in-memory ids; the server must still not duplicate on identical id/key — INFO only.
        await ok(`${kind}: A sees exactly one channel with that title`, async () => {
          const list = (await mA.channels.list(source.workspaceId)).filter((c) => c.title.includes(`${stamp}-${kind}`));
          if (list.length !== 1) throw new Error(`${list.length} channels`);
        });
        await ok(`${kind}: B has a pending invitation and accepts`, async () => {
          const invitation = (await mB.conversations.invitations()).find((i) => i.conversationId === created.id);
          if (!invitation) throw new Error("no invitation for B");
          await mB.conversations.respondInvitation(invitation, true);
        });
        await ok(`${kind}: B lists the channel after accepting`, async () => {
          if (!(await mB.channels.list(source.workspaceId)).some((c) => c.id === created.id)) throw new Error("not listed");
        });

        // ── Create refusals ──
        await refused(`${kind}: member B cannot create`, () => sh(mB).createChannel({ source, title: `${stamp}-x`, actorIds: [], clientOpId: crypto.randomUUID() }), ["forbidden"]);
        await refused(`${kind}: outsider C cannot create`, () => sh(mC).createChannel({ source, title: `${stamp}-x`, actorIds: [], clientOpId: crypto.randomUUID() }), ["forbidden", "not-found"]);
        await refused(`${kind}: unknown roster actor id`, () => sh(mA).createChannel({ source, title: `${stamp}-x`, actorIds: [crypto.randomUUID()], clientOpId: crypto.randomUUID() }), ["not-found", "forbidden", "invalid"]);
        const other = sources[kind === "team" ? "project" : "team"];
        const otherRoster = await sh(mA).workspace(other);
        const foreign = otherRoster.roster.find((p) => p.name === accB!.name)?.actorId;
        if (foreign) await refused(`${kind}: actor id from the OTHER workspace's roster`, () => sh(mA).createChannel({ source, title: `${stamp}-x`, actorIds: [foreign], clientOpId: crypto.randomUUID() }), ["not-found", "forbidden", "invalid"]);

        // ── Invitations to the existing channel ──
        const inv = await ok(`${kind}: invitable = D only (B already in)`, () => sh(mA).invitable(created.id, source), (i) => `candidates=${i.candidates.map((p) => p.name).join(",")} pending=${i.pending}`);
        if (inv && (inv.candidates.length !== 1 || inv.candidates[0]!.actorId !== dActor)) say("FAIL", `${kind}: invitable should be exactly D`);
        const invited = await ok(`${kind}: A invites D by actorId`, () => sh(mA).invite(created.id, dActor), (i) => `state=${i.state}`);
        if (invited) seen.add(invited.id);
        await ok(`${kind}: D sees the invitation and pending count is 1`, async () => {
          if (!(await mD.conversations.invitations()).some((i) => i.conversationId === created.id)) throw new Error("D has no invitation");
          const after = await sh(mA).invitable(created.id, source);
          if (after.pending !== 1) throw new Error(`pending=${after.pending}`);
        });
        // Duplicate invite while pending (new operation key): the server decides.
        try {
          const dup = await sh(mA).invite(created.id, dActor);
          say("INFO", `${kind}: duplicate invite of D while pending was ACCEPTED by the server as ${dup.state} (new invitation ${seen.has(dup.id) ? "same id" : "different id"})`);
        } catch (error) {
          say("INFO", `${kind}: duplicate invite of D while pending refused as ${reasonOf(error)}`);
        }
        await refused(`${kind}: member B (not channel admin) cannot invite`, () => sh(mB).invite(created.id, dActor), ["forbidden", "not-found"]);
        await refused(`${kind}: outsider C cannot invite`, () => sh(mC).invite(created.id, dActor), ["forbidden", "not-found"]);
        await refused(`${kind}: invite with a random actor id`, () => sh(mA).invite(created.id, crypto.randomUUID()), ["not-found", "forbidden", "invalid"]);
        if (foreign) await refused(`${kind}: invite with an actor id from another workspace`, () => sh(mA).invite(created.id, foreign), ["not-found", "forbidden", "invalid"]);
        await refused(`${kind}: invite a person already in the channel (B)`, () => sh(mA).invite(created.id, bActor), ["conflict", "invalid", "forbidden"]);
        await ok(`${kind}: D accepts; invitable now empty`, async () => {
          const invitation = (await mD.conversations.invitations()).find((i) => i.conversationId === created.id);
          if (!invitation) throw new Error("none");
          await mD.conversations.respondInvitation(invitation, true);
          const after = await sh(mA).invitable(created.id, source);
          if (after.candidates.length !== 0) throw new Error(`${after.candidates.length} candidates`);
        });
      }

      // Blocks are per direct conversation (api-messaging-repository `settings.block`), not a channel invite rule: not exercised here.
      say("INFO", "blocked users: the API blocks per DM; no channel-level block refusal exists to exercise, so none is claimed");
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
