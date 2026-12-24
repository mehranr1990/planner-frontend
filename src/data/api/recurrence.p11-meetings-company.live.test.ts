import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { newIdempotencyKey } from "@/api/client";
import { createApiProjectRepositories } from "./api-project-repositories";
import { createApiTeamRepositories } from "./api-team-repositories";
import { liveConfigured, liveSession } from "./live-support";

/*
 * P11 item B: recurrence is NOT invented. Verifies the recurrence that already exists (Team meetings = POST /teams/{id}/meetings
 * + the Team calendar series operations) and documents which SHARED meeting operations (POST/PATCH /meetings) reject
 * event.recurrence. Accounts: P11_ACCOUNTS = { accounts: [A team owner, B member, C outsider] }. Raw HTTP so that every request body
 * and status can be recorded. Lines: PASS / FAIL / INFO / MATRIX. Report: LIVE_REPORT.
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
const say = (tag: string, text: string) => lines.push(`${tag.padEnd(6)} ${text}`);
const check = (step: string, condition: boolean, detail = "") => say(condition ? "PASS" : "FAIL", `${step}${detail ? ` — ${detail}` : ""}`);
type Account = { email: string; password: string; name: string };
const accounts = process.env.P11_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P11_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
type Json = Record<string, unknown>;
type Raw = { request: (method: string, path: string, options?: unknown) => Promise<{ data: Json; etag?: string }> };
const rawOf = (client: ApiClient) => client as unknown as Raw;
type Res = { ok: boolean; status?: number; code?: string; detail?: string; data?: Json; etag?: string };
const short = (value: unknown, n = 300) => JSON.stringify(value).slice(0, n);
async function call(client: ApiClient, method: string, path: string, options?: Json): Promise<Res> {
  try {
    const { data, etag } = await rawOf(client).request(method, path, options);
    return { ok: true, data, etag };
  } catch (error) {
    const e = error as { status?: number; details?: { code?: string; path?: unknown; message?: string }[]; code?: string; message?: string };
    return { ok: false, status: e.status, code: e.details?.map((d) => d.code).filter(Boolean).join("+") || e.code || "", detail: short(e.details ?? e.message, 240) };
  }
}
const st = (r: Res) => (r.ok ? "OK" : `HTTP ${r.status} ${r.code ?? ""} ${r.detail ?? ""}`.trim());
const tag = (revision: unknown) => `"${String(revision)}"`;
const hdr = (extra: Json = {}) => ({ "Idempotency-Key": newIdempotencyKey(), ...extra });
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!liveConfigured || !accounts || accounts.length < 3)("P11 B: recurrence as it exists (live, fresh DB)", () => {
  it("probe", { timeout: 900_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB, accC] = accounts!;
    const A = await liveSession(login(accA!));
    const B = await liveSession(login(accB!));
    const C = await liveSession(login(accC!));
    const stamp = `p11b-${Date.now().toString(36).slice(-5)}`;
    const teamsA = createApiTeamRepositories(A.client);
    const teamsB = createApiTeamRepositories(B.client);
    const projA = createApiProjectRepositories(A.client, { today: () => A.today });
    const tz = "Asia/Tehran";
    const matrix: string[] = [];
    const row = (operation: string, supports: "yes" | "no" | "n/a", evidence: string) => matrix.push(`${supports.padEnd(4)} | ${operation} | ${evidence}`);

    try {
      const team = await teamsA.teams.create({ name: `${stamp} team`, planningMode: "weekly" });
      const project = await projA.projectCreate.create({ name: `${stamp} project`, key: `R${stamp.slice(-4).toUpperCase()}`, startDate: A.today, endDate: A.today, template: "kanban", attemptId: crypto.randomUUID() });
      say("INFO", `fixtures: team ${team.id}, project ${project.id}`);
      const before = new Set((await teamsB.teamInvitations.listMine()).map((entry) => entry.id));
      await teamsA.teamInvitations.send(team.id, { emails: [accB!.email], role: "member" });
      const offer = (await teamsB.teamInvitations.listMine()).find((entry) => !before.has(entry.id));
      if (!offer) throw new Error("no team offer for B");
      await teamsB.teamInvitations.accept(offer.id);
      say("PASS", "fixture: B is a Team member (role member); C is an outsider");

      const day0 = addDays(A.today, 2);
      const sched = (day: string, from = "10:00", to = "11:00") => ({ kind: "TIMED", timezone: tz, localStart: `${day}T${from}`, localEnd: `${day}T${to}` });
      const recurrence = { version: 1, startDate: day0, endDate: null, localTime: "10:00", timezone: tz, rule: { kind: "WEEKLY", interval: 1 }, exclusionDates: [] };

      /* ── team recurring meeting: create ── */
      const meetingId = crypto.randomUUID();
      const createBody = { id: meetingId, event: { title: `${stamp} weekly`, description: null, schedule: sched(day0), recurrence }, agenda: "weekly agenda" };
      const created = await call(A.client, "post", "/api/v1/teams/{id}/meetings", { path: { id: team.id }, header: hdr(), body: createBody });
      check("TEAM recurring meeting create (owner A)", created.ok, `${st(created)}; body ${short(createBody, 520)}`);
      row("POST /teams/{id}/meetings (event.recurrence WEEKLY, owner)", created.ok ? "yes" : "no", `${st(created)}`);
      if (!created.ok) throw new Error("recurring team meeting not created");
      const meeting = created.data as { id: string; revision: number; event: { id: string; seriesId: string | null; recurrence: unknown; revision: number } };
      check("created meeting serves event.recurrence and a series id", meeting.event.recurrence !== null && typeof meeting.event.recurrence === "object", `seriesId ${String(meeting.event.seriesId)}; recurrence ${short(meeting.event.recurrence, 200)}`);
      const replay = await call(A.client, "post", "/api/v1/teams/{id}/meetings", { path: { id: team.id }, header: { "Idempotency-Key": "p11b-replay-" + stamp }, body: { ...createBody, id: crypto.randomUUID(), event: { ...createBody.event, title: `${stamp} weekly-replay` } } });
      const key2 = "p11b-replay-" + stamp;
      const replay2 = await call(A.client, "post", "/api/v1/teams/{id}/meetings", { path: { id: team.id }, header: { "Idempotency-Key": key2 }, body: { ...createBody, id: replay.ok ? (replay.data as { id: string }).id : crypto.randomUUID(), event: { ...createBody.event, title: `${stamp} weekly-replay` } } });
      say("INFO", `idempotent create replay with the same key + body: first ${st(replay)}; second ${st(replay2)}; same id: ${replay.ok && replay2.ok && (replay.data as { id: string }).id === (replay2.data as { id: string }).id}`);
      const listed = await call(A.client, "get", "/api/v1/teams/{id}/meetings", { path: { id: team.id }, query: { limit: 100 } });
      const listedItems = ((listed.data?.items ?? []) as { id: string }[]).filter((m) => m.id === meeting.id);
      check("GET /teams/{id}/meetings lists the series meeting once", listed.ok && listedItems.length === 1, st(listed));
      row("GET /teams/{id}/meetings, GET /teams/{id}/meetings/{meetingId} (serve event.recurrence)", "yes", `list ${st(listed)}`);

      /* ── occurrence expansion ── */
      const view = async (client: ApiClient, from = day0, to = addDays(day0, 29)) =>
        call(client, "get", "/api/v1/teams/{id}/calendar", { path: { id: team.id }, query: { from, to, timezone: tz, limit: 100 } });
      const calA = await view(A.client);
      const occ = ((calA.data?.items ?? []) as { resourceId: string; seriesId: string | null; recurrenceKey: string | null; identity: string; status: string; title: string; exceptionRevision: number }[]).filter((o) => o.resourceId === meeting.event.id || o.seriesId === meeting.event.id);
      check("GET /teams/{id}/calendar expands the series into occurrences (30 days, weekly -> 4-5)", calA.ok && occ.length >= 4 && occ.length <= 5, `${occ.length} occurrences; keys ${occ.map((o) => o.recurrenceKey).join(", ")}`);
      row("GET /teams/{id}/calendar (occurrence expansion)", "yes", `${st(calA)}; ${occ.length} occurrences in ${day0}..${addDays(day0, 29)}`);
      const [o1, o2, o3] = occ;
      const calB = await view(B.client);
      check("member B sees the occurrences too", calB.ok && ((calB.data?.items ?? []) as { resourceId: string; seriesId: string | null }[]).filter((o) => o.resourceId === meeting.event.id || o.seriesId === meeting.event.id).length === occ.length, st(calB));
      const calC = await view(C.client);
      check("outsider C refused the Team calendar", !calC.ok && (calC.status === 403 || calC.status === 404), st(calC));
      row("GET /teams/{id}/calendar by outsider", "n/a", st(calC));

      /* ── permissions: member B ── */
      const bBody = { id: crypto.randomUUID(), event: { title: `${stamp} by-member`, schedule: sched(addDays(day0, 1)), recurrence }, agenda: "" };
      const bCreate = await call(B.client, "post", "/api/v1/teams/{id}/meetings", { path: { id: team.id }, header: hdr(), body: bBody });
      say("INFO", `member B (role member) creating a recurring team meeting -> ${st(bCreate)}`);
      row("POST /teams/{id}/meetings by role member", bCreate.ok ? "yes" : "no", `${st(bCreate)} (work.manage decides, not recurrence)`);
      const cBody = { ...bBody, id: crypto.randomUUID() };
      const cCreate = await call(C.client, "post", "/api/v1/teams/{id}/meetings", { path: { id: team.id }, header: hdr(), body: cBody });
      check("outsider C cannot create a team meeting", !cCreate.ok && (cCreate.status === 403 || cCreate.status === 404), st(cCreate));
      row("POST /teams/{id}/meetings by outsider", "n/a", st(cCreate));

      /* ── per-occurrence: invitations and RSVP ── */
      if (o1?.recurrenceKey) {
        const members = (await call(A.client, "get", "/api/v1/teams/{id}/memberships", { path: { id: team.id }, query: { limit: 100 } })).data?.items as { id: string; generation: number; userId?: string; state: string; role: string }[];
        const bAccess = (await call(B.client, "get", "/api/v1/teams/{id}/access/me", { path: { id: team.id } })).data as { accessId?: string; generation?: number } | undefined;
        const member = members?.find((m) => m.id === bAccess?.accessId) ?? members?.find((m) => m.role === "MEMBER" || m.role === "member");
        if (member) {
          const inviteId = crypto.randomUUID();
          const inv = await call(A.client, "post", "/api/v1/teams/{id}/meetings/{meetingId}/invitations", {
            path: { id: team.id, meetingId: meeting.id },
            header: hdr({ "If-Match": tag(meeting.revision) }),
            body: { id: inviteId, member: { accessId: member.id, generation: member.generation }, recurrenceKey: o1.recurrenceKey, expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() },
          });
          check("invite B to ONE occurrence (recurrenceKey)", inv.ok, st(inv));
          row("POST /teams/{id}/meetings/{meetingId}/invitations with recurrenceKey (per occurrence)", inv.ok ? "yes" : "no", st(inv));
          const dup = await call(A.client, "post", "/api/v1/teams/{id}/meetings/{meetingId}/invitations", {
            path: { id: team.id, meetingId: meeting.id },
            header: hdr({ "If-Match": tag(meeting.revision) }),
            body: { id: crypto.randomUUID(), member: { accessId: member.id, generation: member.generation }, recurrenceKey: o1.recurrenceKey, expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() },
          });
          say("INFO", `second invitation of B to the same occurrence -> ${st(dup)}`);
          const bad = await call(A.client, "post", "/api/v1/teams/{id}/meetings/{meetingId}/invitations", {
            path: { id: team.id, meetingId: meeting.id },
            header: hdr({ "If-Match": tag(meeting.revision) }),
            body: { id: crypto.randomUUID(), member: { accessId: member.id, generation: member.generation }, recurrenceKey: "2031-01-01T10:00", expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() },
          });
          check("invitation to a non-existent occurrence is refused (OCCURRENCE_UNAVAILABLE)", !bad.ok && bad.status === 409, st(bad));
          if (inv.ok) {
            const mine = (await call(B.client, "get", "/api/v1/teams/{id}/meetings/{meetingId}/invitations", { path: { id: team.id, meetingId: meeting.id }, query: { limit: 50 } })).data?.items as { id: string; revision: number; state: string; recurrenceKey?: string | null }[];
            const own = mine?.find((i) => i.id === inviteId);
            check("B sees only its own invitation, bound to the occurrence key", Boolean(own) && own!.recurrenceKey === o1.recurrenceKey, `${mine?.length} visible`);
            const resp = own ? await call(B.client, "post", "/api/v1/teams/{id}/meetings/{meetingId}/invitations/{invitationId}/respond", { path: { id: team.id, meetingId: meeting.id, invitationId: own.id }, header: hdr({ "If-Match": tag(own.revision) }), body: { decision: "ACCEPTED" } }) : undefined;
            check("B accepts the occurrence invitation", Boolean(resp?.ok), resp ? st(resp) : "no invitation");
            const sum = await call(A.client, "get", "/api/v1/teams/{id}/meetings/{meetingId}/rsvp-summary", { path: { id: team.id, meetingId: meeting.id }, query: { recurrenceKey: o1.recurrenceKey } });
            say("INFO", `rsvp-summary for occurrence 1 -> ${st(sum)} ${sum.ok ? short(sum.data, 200) : ""}`);
            const sum2 = await call(A.client, "get", "/api/v1/teams/{id}/meetings/{meetingId}/rsvp-summary", { path: { id: team.id, meetingId: meeting.id }, query: { recurrenceKey: o2?.recurrenceKey ?? "" } });
            say("INFO", `rsvp-summary for occurrence 2 (no invitation) -> ${st(sum2)} ${sum2.ok ? short(sum2.data, 200) : ""}`);
            row("GET /teams/{id}/meetings/{meetingId}/rsvp-summary?recurrenceKey= (per occurrence)", sum.ok ? "yes" : "no", st(sum));
          }
        } else say("FAIL", "could not resolve B's Team member reference");
      }

      /* ── series agenda edit ── */
      const patchAgenda = await call(A.client, "patch", "/api/v1/teams/{id}/meetings/{meetingId}", { path: { id: team.id, meetingId: meeting.id }, header: { "If-Match": tag(meeting.revision) }, body: { agenda: "edited agenda" } });
      check("PATCH /teams/{id}/meetings/{meetingId} edits the series agenda", patchAgenda.ok, st(patchAgenda));
      row("PATCH /teams/{id}/meetings/{meetingId} {agenda} (series)", "yes", st(patchAgenda));
      const patchRec = await call(A.client, "patch", "/api/v1/teams/{id}/meetings/{meetingId}", { path: { id: team.id, meetingId: meeting.id }, header: { "If-Match": tag((patchAgenda.data as { revision?: number } | undefined)?.revision ?? meeting.revision) }, body: { event: { recurrence } } });
      say("INFO", `PATCH /teams/{id}/meetings/{meetingId} with {event:{recurrence}} -> ${st(patchRec)} (TeamMeetingPatchSchema is {agenda} only)`);
      row("PATCH /teams/{id}/meetings/{meetingId} {event:{recurrence}}", patchRec.ok ? "yes" : "no", `${st(patchRec)}; body {"event":{"recurrence":{...}}}`);

      /* ── edit / cancel ONE occurrence and future ── */
      const evRev = async () => (await call(A.client, "get", "/api/v1/teams/{id}/calendar/events/{eventId}", { path: { id: team.id, eventId: meeting.event.id } })).data as { revision: number; seriesId: string | null; recurrence: unknown } | undefined;
      const ev = await evRev();
      say("INFO", `series event revision ${ev?.revision}`);
      if (o2?.recurrenceKey && ev) {
        const edit = await call(A.client, "post", "/api/v1/teams/{id}/calendar/events/{eventId}/series", {
          path: { id: team.id, eventId: meeting.event.id },
          header: hdr({ "If-Match": tag(ev.revision) }),
          body: { scope: "THIS_OCCURRENCE", recurrenceKey: o2.recurrenceKey, exceptionRevision: o2.exceptionRevision ?? 0, patch: { title: `${stamp} weekly (edited occurrence)` } },
        });
        check("edit ONE occurrence (series scope THIS_OCCURRENCE)", edit.ok, st(edit));
        row("POST /teams/{id}/calendar/events/{eventId}/series scope THIS_OCCURRENCE (edit one occurrence)", edit.ok ? "yes" : "no", st(edit));
        const calAfterEdit = await view(A.client);
        const mapped = ((calAfterEdit.data?.items ?? []) as { resourceId: string; seriesId: string | null; recurrenceKey: string | null; title: string }[]).filter((o) => o.resourceId === meeting.event.id || o.seriesId === meeting.event.id || o.title.includes(stamp));
        check("only occurrence 2 carries the edited title; the others keep the series title", mapped.filter((o) => o.title.includes("edited occurrence")).length === 1 && mapped.some((o) => o.recurrenceKey === o2.recurrenceKey && o.title.includes("edited")), mapped.map((o) => `${o.recurrenceKey}:${o.title.slice(-18)}`).join(" | "));
      }
      if (o2?.recurrenceKey) {
        const evB = await evRev();
        const bEdit = await call(B.client, "post", "/api/v1/teams/{id}/calendar/events/{eventId}/series", {
          path: { id: team.id, eventId: meeting.event.id },
          header: hdr({ "If-Match": tag(evB?.revision ?? 1) }),
          body: { scope: "CANCEL_FUTURE", recurrenceKey: o2.recurrenceKey },
        });
        say("INFO", `member B (role member) CANCEL_FUTURE at occurrence 2 -> ${st(bEdit)}`);
        row("POST .../series CANCEL_FUTURE by role member", bEdit.ok ? "yes" : "no", st(bEdit));
        const cEdit = await call(C.client, "post", "/api/v1/teams/{id}/calendar/events/{eventId}/series", {
          path: { id: team.id, eventId: meeting.event.id },
          header: hdr({ "If-Match": tag(evB?.revision ?? 1) }),
          body: { scope: "CANCEL_FUTURE", recurrenceKey: o2.recurrenceKey },
        });
        check("outsider C cannot cancel a series", !cEdit.ok && (cEdit.status === 403 || cEdit.status === 404), st(cEdit));
        row("POST .../series by outsider", "n/a", st(cEdit));
      }
      const cancelEv = await evRev();
      if (o3?.recurrenceKey && cancelEv) {
        const cancel = await call(A.client, "post", "/api/v1/teams/{id}/calendar/events/{eventId}/series", {
          path: { id: team.id, eventId: meeting.event.id },
          header: hdr({ "If-Match": tag(cancelEv.revision) }),
          body: { scope: "CANCEL_FUTURE", recurrenceKey: o3.recurrenceKey },
        });
        check("owner A cancels occurrence 3 and later (CANCEL_FUTURE)", cancel.ok, st(cancel));
        row("POST .../series scope CANCEL_FUTURE (cancel this and later)", cancel.ok ? "yes" : "no", st(cancel));
        const after = await view(A.client);
        const left = ((after.data?.items ?? []) as { resourceId: string; seriesId: string | null; recurrenceKey: string | null; status: string }[]).filter((o) => (o.resourceId === meeting.event.id || o.seriesId === meeting.event.id) && o.status === "ACTIVE");
        check("after CANCEL_FUTURE only occurrences 1 and 2 remain ACTIVE in the series", left.length === 2 && left.every((o) => (o.recurrenceKey ?? "") < o3.recurrenceKey!), `${left.length}: ${left.map((o) => o.recurrenceKey).join(", ")}`);
        const cancelReplay = await call(A.client, "post", "/api/v1/teams/{id}/calendar/events/{eventId}/series", {
          path: { id: team.id, eventId: meeting.event.id },
          header: hdr({ "If-Match": tag(cancelEv.revision) }),
          body: { scope: "CANCEL_FUTURE", recurrenceKey: o3.recurrenceKey },
        });
        say("INFO", `second CANCEL_FUTURE at the same key with the OLD revision -> ${st(cancelReplay)}`);
        const inviteCanceled = await call(A.client, "get", "/api/v1/teams/{id}/meetings/{meetingId}/rsvp-summary", { path: { id: team.id, meetingId: meeting.id }, query: { recurrenceKey: o3.recurrenceKey } });
        say("INFO", `rsvp-summary of a canceled occurrence -> ${st(inviteCanceled)}`);
      }
      const delEv = await call(A.client, "delete", "/api/v1/teams/{id}/calendar/events/{eventId}", { path: { id: team.id, eventId: meeting.event.id }, header: { "If-Match": tag((await evRev())?.revision ?? 1) }, body: {} });
      say("INFO", `DELETE /teams/{id}/calendar/events/{eventId} on the recurring event -> ${st(delEv)} (the Client does not offer plain cancel for a series)`);
      row("DELETE /teams/{id}/calendar/events/{eventId} on a series", delEv.ok ? "yes" : "no", st(delEv));

      /* ── SHARED meeting operations: event.recurrence ── */
      const catalog = await call(A.client, "get", "/api/v1/retention-policies", { query: { context: "MEETING" } });
      const policy = ((catalog.data?.items ?? []) as { version: string }[]).map((p) => p.version).sort().pop() ?? "";
      say("INFO", `MEETING retention catalog -> ${st(catalog)}; newest version ${policy}`);
      const rec = { version: 1, startDate: addDays(A.today, 3), endDate: null, localTime: "09:00", timezone: "UTC", rule: { kind: "WEEKLY", interval: 1 }, exclusionDates: [] };
      const event = (title: string, withRecurrence: boolean) => ({ title, schedule: { kind: "TIMED", timezone: "UTC", localStart: `${addDays(A.today, 3)}T09:00`, localEnd: `${addDays(A.today, 3)}T10:00` }, ...(withRecurrence ? { recurrence: rec } : {}) });
      const createShared = async (kind: "INDEPENDENT" | "PROJECT" | "TEAM" | "COMPANY", withRecurrence: boolean) => {
        const body: Json = { id: crypto.randomUUID(), kind, event: event(`${stamp} ${kind} ${withRecurrence ? "recurring" : "control"}`, withRecurrence), ...(kind === "INDEPENDENT" ? { retentionPolicyVersion: policy } : { sourceId: kind === "PROJECT" ? project.id : kind === "TEAM" ? team.id : crypto.randomUUID() }) };
        const r = await call(A.client, "post", "/api/v1/meetings", { header: hdr(), body });
        return { r, body };
      };
      for (const kind of ["INDEPENDENT", "PROJECT", "TEAM", "COMPANY"] as const) {
        const withRec = await createShared(kind, true);
        const control = await createShared(kind, false);
        const rejected = !withRec.r.ok && withRec.r.status === 400;
        check(`POST /meetings kind ${kind} with event.recurrence rejected with 400`, rejected, st(withRec.r));
        say("INFO", `POST /meetings ${kind}: control without recurrence -> ${st(control.r)}${kind === "COMPANY" ? " (random sourceId: refusal expected for the control, the 400 for the recurring body is schema validation)" : ""}`);
        row(`POST /meetings kind=${kind} with event.recurrence`, withRec.r.ok ? "yes" : "no", `${st(withRec.r)}; control without recurrence ${st(control.r)}; request body ${short(withRec.body, 700)}`);
        if (kind === "PROJECT" && control.r.ok) created_ids.project = (control.r.data as { id: string; revision: number }).id;
        if (kind === "TEAM" && control.r.ok) created_ids.team = (control.r.data as { id: string }).id;
      }
      const sharedId = created_ids.project ?? created_ids.team;
      if (sharedId) {
        const read = await call(A.client, "get", "/api/v1/meetings/{id}", { path: { id: sharedId } });
        const patchBody = { event: { recurrence: rec } };
        const patched = await call(A.client, "patch", "/api/v1/meetings/{id}", { path: { id: sharedId }, header: hdr({ "If-Match": tag((read.data as { revision?: number } | undefined)?.revision ?? 1) }), body: patchBody });
        check("PATCH /meetings/{id} with event.recurrence rejected with 400", !patched.ok && patched.status === 400, st(patched));
        row("PATCH /meetings/{id} {event:{recurrence}}", patched.ok ? "yes" : "no", `${st(patched)}; request body ${short(patchBody, 400)}`);
        const patchTitle = await call(A.client, "patch", "/api/v1/meetings/{id}", { path: { id: sharedId }, header: hdr({ "If-Match": tag((read.data as { revision?: number } | undefined)?.revision ?? 1) }), body: { event: { title: `${stamp} renamed` } } });
        say("INFO", `control: PATCH /meetings/{id} {event:{title}} -> ${st(patchTitle)}`);
        const served = (read.data as { event?: { recurrence?: unknown; seriesId?: unknown } } | undefined)?.event;
        say("INFO", `GET /meetings/{id} of a non-recurring shared meeting serves event.recurrence=${short(served?.recurrence)} seriesId=${short(served?.seriesId)}`);
        row("GET /meetings/{id}, GET /meetings (serve event.recurrence read-only)", "n/a", `read serves recurrence=${short(served?.recurrence)}; no create/patch path (see rows above)`);
      }
      const busy = await call(A.client, "get", "/api/v1/meeting-busy", { query: { sourceKind: "TEAM", sourceId: team.id } });
      say("INFO", `GET /meeting-busy for the Team (recurring series is part of Team calendar, not /meetings) -> ${st(busy)} ${busy.ok ? short(busy.data, 300) : ""}`);
      row("GET /meeting-busy (busy blocks carry schedule + recurrence)", "n/a", `${st(busy)}`);
    } catch (error) {
      say("FAIL", `aborted: ${(error as Error).message}`);
    } finally {
      const report = `P11 B RECURRENCE (no recurrence invented)\n${lines.join("\n")}\n\nMATRIX operation -> supports recurrence -> evidence\n${matrix.join("\n")}\n`;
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
const created_ids: { project?: string; team?: string } = {};
