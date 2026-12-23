import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { newIdempotencyKey } from "@/api/client";
import { createApiMessaging } from "../api/api-messaging-repository";
import { createApiProjectRepositories } from "../api/api-project-repositories";
import { createApiTeamRepositories } from "../api/api-team-repositories";
import { liveConfigured, liveSession } from "../api/live-support";
import type { MsgSource } from "../messaging-domain";
import { conversionKey, type Sh4bRepository } from "./sh4b";

/*
 * P08 SH-4b live journey (scratch Backend) through the REAL adapters the UI uses (repo.shared.sh4b).
 * Accounts: P08_ACCOUNTS = { accounts: [A,B,C,D] }.  A organiser/owner, B member (reviewer), C outsider, D viewer.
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
const reasonOf = (error: unknown) => {
  if (!error) return "none";
  const e = error as { kind?: string; reason?: string; code?: string };
  return [e.kind ?? e.code, e.reason].filter(Boolean).join("/") || String(error);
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
async function refused(step: string, run: () => Promise<unknown>, kinds: string[]) {
  try {
    const value = await run();
    say("FAIL", `${step} — allowed (expected ${kinds.join("/")}): ${JSON.stringify(value)}`);
  } catch (error) {
    const kind = (error as { kind?: string; code?: string }).kind ?? (error as { code?: string }).code ?? "";
    say(kinds.includes(kind) ? "PASS" : "FAIL", `${step} — refused as ${reasonOf(error)}${kinds.includes(kind) ? "" : ` (expected ${kinds.join("/")})`}`);
  }
}
const check = (step: string, condition: boolean, detail = "") => say(condition ? "PASS" : "FAIL", `${step}${detail ? ` — ${detail}` : ""}`);

type Account = { email: string; password: string; userId: string; name: string };
const accounts = process.env.P08_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P08_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
async function who(client: ApiClient) {
  const { data } = await (client as unknown as { request: (m: "get", p: string) => Promise<{ data: { user: { id: string } } }> }).request("get", "/api/v1/auth/get-session");
  return data.user.id;
}

describe.skipIf(!liveConfigured || !accounts || accounts.length < 4)("SH-4b agenda history/summary, release, task conversion (live)", () => {
  it("team + project journey", { timeout: 1_500_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB, accC, accD] = accounts!;
    const A = await liveSession(login(accA!));
    const B = await liveSession(login(accB!));
    const C = await liveSession(login(accC!));
    const D = await liveSession(login(accD!));
    const make = async (session: { client: ApiClient }, account: Account) => createApiMessaging(session.client, { id: await who(session.client), name: account.name });
    const [mA, mB, mC, mD] = [await make(A, accA!), await make(B, accB!), await make(C, accC!), await make(D, accD!)];
    const sh = (repo: typeof mA): Sh4bRepository => {
      if (!repo.shared) throw new Error("no shared repository");
      return repo.shared.sh4b;
    };
    const stamp = `sh4b-${Date.now().toString(36).slice(-5)}`;
    const teamsA = createApiTeamRepositories(A.client);
    const projA = createApiProjectRepositories(A.client, { today: () => A.today });

    try {
      const team = await ok("fixture: A creates team", () => teamsA.teams.create({ name: `${stamp} team`, planningMode: "weekly" }), (t) => t.id.slice(0, 8));
      const project = await ok("fixture: A creates project", () => projA.projectCreate.create({ name: `${stamp} project`, key: `S${stamp.slice(-4).toUpperCase()}`, startDate: A.today, endDate: A.today, template: "kanban", attemptId: crypto.randomUUID() }), (p) => p.id.slice(0, 8));
      if (!team || !project) throw new Error("fixtures missing");
      for (const [session, account, role] of [[B, accB!, "member"], [D, accD!, "viewer"]] as const) {
        const teamS = createApiTeamRepositories(session.client);
        const projS = createApiProjectRepositories(session.client, { today: () => session.today });
        const before = new Set((await teamS.teamInvitations.listMine()).map((entry) => entry.id));
        await ok(`fixture: invite ${account.name} (${role}) to team + project`, async () => {
          await teamsA.teamInvitations.send(team.id, { emails: [account.email], role });
          await projA.memberInvites.send(project.id, [account.email], role);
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

      const actionOf = new Map<string, string>();
      const meetingIdOf = { value: "" };
      const taskTitles = async (kind: "team" | "project", title: string) => {
        if (kind === "team") return (await teamsA.teamTasks.list(team.id)).filter((task) => task.title === title).length;
        // Project list views skip phase-less tasks; count the tasks the server's links point at, read by id.
        const actionId = actionOf.get(title);
        if (!actionId) return 0;
        const links = await sh(mA).taskLinks(meetingIdOf.value, actionId);
        let n = 0;
        const raw = A.client as unknown as { request: (m: string, p: string, o: unknown) => Promise<{ data: { title?: string; items?: { task?: { id: string; title: string } }[] } }> };
        for (const link of links) {
          if (!link.task) continue;
          const read = await raw.request("get", "/api/v1/projects/{id}/tasks/{taskId}", { path: { id: project.id, taskId: link.task.id } }).then((r) => r.data.title ?? "?", (e: unknown) => `HTTP ${(e as { status?: number }).status}`);
          if (read === title) n++;
          else say("INFO", `project task raw read of linked task → ${read}`);
        }
        const listed = await raw.request("get", "/api/v1/projects/{id}/tasks", { path: { id: project.id }, query: { limit: 100 } }).then((r) => (r.data.items ?? []).filter((i) => i.task?.title === title).length, () => -1);
        say("INFO", `project raw task LIST rows titled ${title.slice(-12)}: ${listed}`);
        return n;
      };

      for (const kind of ["team", "project"] as const) {
        const source: MsgSource = kind === "team" ? { kind: "team", workspaceId: team.id, name: `${stamp} team` } : { kind: "project", workspaceId: project.id, name: `${stamp} project` };
        const tag = `${kind}:`;
        const people = await mA.meetings.invitable(source);
        const bId = people.find((p) => p.name === accB!.name)?.id;
        const dId = people.find((p) => p.name === accD!.name)?.id;
        if (!bId || !dId) {
          say("FAIL", `${tag} roster lacks B or D`);
          continue;
        }
        const start = new Date(Date.now() + 3_600_000).toISOString();
        const end = new Date(Date.now() + 7_200_000).toISOString();
        const meetingId = await ok(`${tag} A creates meeting (B, D invited)`, () => mA.meetings.create({ title: `${stamp}-${kind} sync`, source, start, end, inviteeIds: [bId, dId], link: null, clientOpId: crypto.randomUUID() }), (id) => id.slice(0, 8));
        if (!meetingId) continue;
        await ok(`${tag} B and D RSVP going`, async () => {
          await mB.meetings.rsvp(meetingId, "going");
          await mD.meetings.rsvp(meetingId, "going");
        });

        // ── Agenda: history + summary ──
        await ok(`${tag} A adds two agenda entries (10 + 20 min)`, async () => {
          await mA.meetings.addAgenda(meetingId, `${stamp} intro`, 10);
          await mA.meetings.addAgenda(meetingId, `${stamp} budget`, 20);
        });
        const detail = await mA.meetings.get(meetingId);
        const entry = detail?.agenda.find((a) => a.title.endsWith("intro"));
        if (!entry) {
          say("FAIL", `${tag} agenda entry not found`);
          continue;
        }
        const summary = await ok(`${tag} summary (participant B)`, () => sh(mB).agendaSummary(meetingId), (s) => JSON.stringify(s));
        if (summary) check(`${tag} summary total is the accepted minutes (30)`, summary.totalPlannedMinutes === 30, `${summary.totalPlannedMinutes}; meeting ${summary.meetingMinutes}; exceeds ${summary.exceedsMeetingLength}`);
        const h0 = await ok(`${tag} history before edits (participant D)`, () => sh(mD).agendaHistory(meetingId, entry.id), (h) => `${h.items.length} rows`);
        await ok(`${tag} A toggles completion twice (two edits)`, async () => {
          await mA.meetings.toggleAgenda(meetingId, entry.id);
          await mA.meetings.toggleAgenda(meetingId, entry.id);
        });
        const h1 = await ok(`${tag} history after edits`, () => sh(mA).agendaHistory(meetingId, entry.id), (h) => h.items.map((r) => `r${r.revision}:${r.completed ? "done" : "open"}:${r.updatedBy}`).join(" "));
        if (h0 && h1) check(`${tag} history grew by exactly the two edits, oldest first, names from the roster`, h1.items.length === h0.items.length + 2 && h1.items.at(-1)?.updatedBy === accA!.name, `${h0.items.length} -> ${h1.items.length}`);
        await refused(`${tag} outsider C history`, () => sh(mC).agendaHistory(meetingId, entry.id), ["not-found", "forbidden"]);
        await refused(`${tag} outsider C summary`, () => sh(mC).agendaSummary(meetingId), ["not-found", "forbidden"]);
        await refused(`${tag} history of an unknown entry`, () => sh(mA).agendaHistory(meetingId, crypto.randomUUID()), ["not-found"]);

        // ── Minutes → FINAL with action items ──
        await ok(`${tag} A drafts minutes with 3 action items`, () => mA.minutes.save(meetingId, { summary: "s", decisions: [], actionItems: ["Alpha", "Beta", "Gamma"].map((text) => ({ id: crypto.randomUUID(), text: `${stamp}-${kind}-${text}`, assignee: null, due: null, task: null })) }));
        await ok(`${tag} A submits to reviewer B, B approves, A finalizes`, async () => {
          await mA.minutes.submit(meetingId, [bId]);
          await mB.minutes.approve(meetingId, "ok");
          await mA.minutes.finalize(meetingId);
        });
        const minutes = await mA.minutes.get(meetingId);
        const items = minutes?.actionItems ?? [];
        check(`${tag} minutes FINAL with 3 items`, minutes?.status === "final" && items.length === 3, `${minutes?.status} ${items.length}`);
        if (items.length !== 3) continue;
        const [i1, i2, i3] = items.map((i) => i.id) as [string, string, string];
        for (const i of items) actionOf.set(i.text, i.id);
        meetingIdOf.value = meetingId;
        const title = (id: string) => items.find((i) => i.id === id)!.text;

        // ── Release ──
        const r0 = await ok(`${tag} release read (participant B)`, () => sh(mB).releaseState(meetingId, i1), (r) => JSON.stringify(r));
        if (r0) check(`${tag} default release is inactive`, !r0.active);
        await refused(`${tag} non-organiser B cannot release`, () => sh(mB).setRelease(meetingId, i1, true, r0?.revision ?? 1), ["forbidden"]);
        await refused(`${tag} outsider C cannot read release`, () => sh(mC).releaseState(meetingId, i1), ["not-found", "forbidden"]);
        await refused(`${tag} outsider C cannot release`, () => sh(mC).setRelease(meetingId, i1, true, 1), ["not-found", "forbidden"]);
        await refused(`${tag} release of an unknown action`, () => sh(mA).releaseState(meetingId, crypto.randomUUID()), ["not-found"]);

        // convert before release → not released, no task
        const preReleaseDest = await ok(`${tag} destination for B (member)`, () => sh(mB).destination(meetingId), (d) => JSON.stringify(d));
        const early = await ok(`${tag} B converts unreleased item`, () => sh(mB).convert(meetingId, [i1]), (r) => r.map((x) => `${x.status}:${x.error?.reason}`).join(","));
        if (early) check(`${tag} unreleased item is refused, no task created`, early[0]!.status === "failed" && (await taskTitles(kind, title(i1))) === 0);
        // Raw POST (bypassing the client guard) shows what the server itself does for an unreleased action.
        try {
          await (B.client as unknown as { request: (m: string, p: string, o: unknown) => Promise<unknown> }).request("post", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: meetingId, actionId: i1 }, header: { "Idempotency-Key": newIdempotencyKey() }, body: {} });
          say("FAIL", `${tag} server created a task for an UNRELEASED item`);
        } catch (error) {
          say("PASS", `${tag} server itself refuses an unreleased item — HTTP ${(error as { status?: number }).status}`);
        }

        const rel = await ok(`${tag} A releases item 1 (If-Match from the read)`, async () => sh(mA).setRelease(meetingId, i1, true, (await sh(mA).releaseState(meetingId, i1)).revision), (r) => JSON.stringify(r));
        await refused(`${tag} stale If-Match is a conflict (no silent retry)`, () => sh(mA).setRelease(meetingId, i1, false, 1), ["conflict"]);
        const relRead = await sh(mD).releaseState(meetingId, i1).catch(() => undefined);
        check(`${tag} participant D reads the released state`, relRead?.active === true && relRead.revision === rel?.revision, JSON.stringify(relRead));
        await ok(`${tag} A releases item 3`, async () => sh(mA).setRelease(meetingId, i3, true, (await sh(mA).releaseState(meetingId, i3)).revision));

        // ── Destination the actor cannot write to ──
        const destD = await ok(`${tag} destination for D (${kind} viewer)`, () => sh(mD).destination(meetingId), (d) => JSON.stringify(d));
        const dConvert = await ok(`${tag} D tries to convert released item 1`, () => sh(mD).convert(meetingId, [i1]), (r) => r.map((x) => `${x.status}:${reasonOf(x.error)}`).join(","));
        if (dConvert) check(`${tag} viewer D refused, still no task`, dConvert[0]!.status === "failed" && (await taskTitles(kind, title(i1))) === 0, destD ? `blocked=${destD.blocked}` : "");
        const cConvert = await sh(mC).convert(meetingId, [i1]).then((r) => r.map((x) => `${x.status}:${reasonOf(x.error)}`).join(","), (e: unknown) => `threw ${reasonOf(e)}`);
        check(`${tag} outsider C refused, no task`, !cConvert.startsWith("converted") && (await taskTitles(kind, title(i1))) === 0, cConvert);

        // ── Conversion: once, retried, partial ──
        void preReleaseDest;
        const first = await ok(`${tag} B converts item 1`, () => sh(mB).convert(meetingId, [i1]), (r) => r.map((x) => `${x.status}:${reasonOf(x.error)}`).join(","));
        if (first && first[0]!.status !== "converted") say("INFO", `${tag} member B conversion outcome ${first[0]!.status} ${reasonOf(first[0]!.error)} — see destination caps above`);
        const converter = first?.[0]?.status === "converted" ? mB : mA;
        if (converter === mA) {
          const viaA = await ok(`${tag} A converts item 1 instead`, () => sh(mA).convert(meetingId, [i1]), (r) => r.map((x) => `${x.status}:${reasonOf(x.error)}`).join(","));
          check(`${tag} item 1 converted by the owner`, viaA?.[0]?.status === "converted");
        }
        const retry = await ok(`${tag} retry of item 1`, () => sh(converter).convert(meetingId, [i1]), (r) => r[0]!.status);
        if (retry) check(`${tag} retry reports already-converted`, retry[0]!.status === "already");
        // The retry that arrives as a raw replay with the SAME Idempotency-Key (lost response) must return the same link.
        const replay = await (A.client as unknown as { request: (m: string, p: string, o: unknown) => Promise<{ data: { id: string; task: { id: string } | null } }> })
          .request("post", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: meetingId, actionId: i1 }, header: { "Idempotency-Key": conversionKey(meetingId, i1) }, body: {} })
          .then((r) => `${r.data.id.slice(0, 8)}/${r.data.task?.id.slice(0, 8)}`, (e: unknown) => `refused ${(e as { status?: number }).status}`);
        say("INFO", `${tag} raw replay with the conversion key → ${replay}`);
        const count1 = await taskTitles(kind, title(i1));
        check(`${tag} exactly ONE task exists for item 1 after convert + retry + replay`, count1 === 1, `${count1}`);

        const batch = await ok(`${tag} A converts [1,2,3] (1 done, 2 unreleased, 3 released)`, () => sh(mA).convert(meetingId, [i1, i2, i3]), (r) => r.map((x) => `${x.status}:${x.error?.reason ?? ""}`).join(","));
        if (batch) {
          check(`${tag} per-item results: already / failed(not-released) / converted`, batch[0]!.status === "already" && batch[1]!.status === "failed" && batch[1]!.error?.reason === "not-released" && batch[2]!.status === "converted");
          const counts = [await taskTitles(kind, title(i1)), await taskTitles(kind, title(i2)), await taskTitles(kind, title(i3))];
          check(`${tag} tasks per item are 1 / 0 / 1`, counts.join() === "1,0,1", counts.join());
        }
        await ok(`${tag} A releases item 2`, async () => sh(mA).setRelease(meetingId, i2, true, (await sh(mA).releaseState(meetingId, i2)).revision));
        const retryFailed = await ok(`${tag} retry only the failed item 2`, () => sh(mA).convert(meetingId, [i2]), (r) => r.map((x) => x.status).join(","));
        if (retryFailed) {
          check(`${tag} item 2 converted`, retryFailed[0]!.status === "converted");
          const counts = [await taskTitles(kind, title(i1)), await taskTitles(kind, title(i2)), await taskTitles(kind, title(i3))];
          check(`${tag} no duplicate anywhere: 1 / 1 / 1`, counts.join() === "1,1,1", counts.join());
        }
        const links = await sh(mD).taskLinks(meetingId, i1).catch((e: unknown) => `refused ${reasonOf(e)}`);
        say("INFO", `${tag} viewer D reads links of item 1 → ${typeof links === "string" ? links : `${links.length} link(s), task ${links[0]?.task ? "readable" : "not readable"}`}`);
        await refused(`${tag} outsider C reads links`, () => sh(mC).taskLinks(meetingId, i1), ["not-found", "forbidden"]);

        // Withdrawing the release after conversion does not delete the task (server-side link stays).
        const afterWithdraw = await sh(mA).setRelease(meetingId, i1, false, (await sh(mA).releaseState(meetingId, i1)).revision).then(() => "withdrawn", (e: unknown) => `refused ${reasonOf(e)}`);
        say("INFO", `${tag} A withdraws release of converted item 1 → ${afterWithdraw}; tasks now ${await taskTitles(kind, title(i1))}`);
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
