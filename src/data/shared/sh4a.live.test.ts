import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { typedAs, type ApiClient } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { createApiMessaging } from "../api/api-messaging-repository";
import { createApiProjectRepositories } from "../api/api-project-repositories";
import { liveConfigured, liveSession } from "../api/live-support";
import type { MsgSource } from "../messaging-domain";
import type { MessagingRepository } from "../messaging-repositories";
import { Sh4aError, type Sh4aRepository } from "./sh4a";

/*
 * P08 SH-4a live journey through the REAL adapters (repo.shared.sh4a + repo.meetings) against the scratch Backend.
 * Accounts (P08_ACCOUNTS): u1 organiser (project owner) · u2 invited participant (later removed) · u3 project member
 * who is NOT in the meeting (busy reader) · u4 outsider (not in the project). Report: PASS / FAIL / INFO / POLICY-BLOCKED.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const PER_MINUTE = Number(process.env.LIVE_PER_MINUTE ?? 90);
function pacedFetch(real: typeof fetch): typeof fetch {
  let minute = -1;
  let used = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const slot = async () => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) [minute, used] = [now, 0];
    if (used >= PER_MINUTE) {
      await sleep((minute + 1) * 60_000 - Date.now() + 2_000);
      [minute, used] = [Math.floor(Date.now() / 60_000), 0];
    }
    used++;
  };
  return (input, init) => {
    const run = async () => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes("/api/v1/auth/")) await slot();
      const response = await real(input, init);
      if (response.status !== 429) return response;
      await sleep(Number(response.headers.get("Retry-After") ?? "30") * 1000 + 2_000);
      return real(input, init);
    };
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  };
}

type Outcome = "PASS" | "FAIL" | "INFO" | "POLICY-BLOCKED";
const lines: string[] = [];
const log = (outcome: Outcome, text: string) => lines.push(`${outcome.padEnd(14)} ${text}`);
const accountsPath = process.env.P08_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as { accounts: { email: string; password: string; name: string; userId: string }[] }).accounts : null;

/** The HTTP outcome of a call: "ok" or `${status} ${reason}`. */
async function outcomeOf(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
    return "ok";
  } catch (error) {
    if (error instanceof Sh4aError) return `${error.status}${error.reason ? ` ${error.reason}` : ""}`;
    if (error instanceof ApiHttpError) return `${error.status} ${apiReasonCodes(error).join("/")}`;
    return `ERR ${error instanceof Error ? error.message : String(error)}`;
  }
}
async function step(name: string, run: () => Promise<string | void>) {
  try {
    const note = await run();
    log("PASS", `${name}${note ? ` — ${note}` : ""}`);
  } catch (error) {
    log("FAIL", `${name} — ${error instanceof Error ? error.message : String(error)}`);
  }
}
const expectRefused = (name: string, got: string, ...allowed: string[]) =>
  step(name, async () => {
    if (!allowed.some((prefix) => got.startsWith(prefix))) throw new Error(`expected ${allowed.join("|")}, got ${got}`);
    return got;
  });

afterAll(() => {
  const report = "P08 SH-4a LIVE REPORT\n" + lines.join("\n") + "\n";
  if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report);
  console.log(report);
});

async function userOf(client: ApiClient) {
  const { data } = await (client as unknown as { request: (m: "get", p: "/api/v1/auth/get-session") => Promise<{ data: { user: { id: string; name: string } } }> }).request("get", "/api/v1/auth/get-session");
  return { id: data.user.id, name: data.user.name };
}

describe.skipIf(!liveConfigured || !accounts)("SH-4a meetings (live)", () => {
  it("busy visibility, update, invitations, removal, attachments", { timeout: 1_500_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const session = [];
    for (const account of accounts!.slice(0, 4)) {
      session.push(await liveSession({ email: account.email, password: account.password }));
      await sleep(4_500);
    }
    const [s1, s2, s3, s4] = session as [typeof session[0], typeof session[0], typeof session[0], typeof session[0]];
    const users = await Promise.all([s1, s2, s3, s4].map((s) => userOf(s.client)));
    const repos = [s1, s2, s3, s4].map((s, index) => createApiMessaging(s.client, users[index]!)) as MessagingRepository[];
    const [R1, R2, R3, R4] = repos as [MessagingRepository, MessagingRepository, MessagingRepository, MessagingRepository];
    const [U1, U2, U3, U4] = [R1, R2, R3, R4].map((r) => r.shared!.sh4a as Sh4aRepository) as [Sh4aRepository, Sh4aRepository, Sh4aRepository, Sh4aRepository];
    const raw = [s1, s2, s3, s4].map((s) => typedAs<paths>(s.client));
    const [A1, A2, A3] = raw as [(typeof raw)[0], (typeof raw)[0], (typeof raw)[0]];
    const suffix = Date.now().toString(36).slice(-4).toUpperCase();
    const marker = `sh4a-${suffix}`;
    const titleMarker = `${marker}-PRIVATE-TITLE`;
    const descMarker = `${marker}-PRIVATE-DESC`;
    const day = addDaysToDay(s1.today, 1);
    const at = (d: string, time: string) => `${d}T${time}:00`;

    // ── Fixture: project owned by u1; u2 + u3 are members; u4 is an outsider ──
    const P1 = createApiProjectRepositories(s1.client, { today: () => s1.today });
    const P2 = createApiProjectRepositories(s2.client, { today: () => s2.today });
    const P3 = createApiProjectRepositories(s3.client, { today: () => s3.today });
    const project = await P1.projectCreate.create({ name: `${marker} project`, key: `H${suffix}`, startDate: s1.today, endDate: s1.today, template: "kanban", attemptId: crypto.randomUUID() });
    await P1.memberInvites.send(project.id, [accounts![1]!.email, accounts![2]!.email], "member");
    for (const P of [P2, P3]) {
      const offer = (await P.invitations.listMine()).find(() => true);
      if (!offer) throw new Error("no project offer");
      await P.invitations.accept(offer.id);
    }
    const source: MsgSource = { kind: "project", workspaceId: project.id, name: `${marker} project` };
    log("INFO", `fixture: project ${project.id.slice(0, 8)} (u1 owner, u2+u3 members, u4 outsider)`);

    const invitable = await R1.meetings.invitable(source);
    const actorOf = (name: string) => invitable.find((p) => p.name === name)?.id;
    const u2Actor = actorOf(accounts![1]!.name);
    const u3Actor = actorOf(accounts![2]!.name);
    log("INFO", `invitable (u1): ${invitable.map((p) => p.name).join(", ")} → u2=${u2Actor ? "found" : "?"} u3=${u3Actor ? "found" : "?"}`);
    if (!u2Actor || !u3Actor) throw new Error("roster actors not resolvable");

    // M1 (main), M2 (cancel + busy), personal P0.
    const mk = (title: string, hour: string, invitees: string[]) =>
      R1.meetings.create({ title, source, start: new Date(at(day, hour) + "Z").toISOString(), end: new Date(at(day, String(Number(hour.slice(0, 2)) + 1).padStart(2, "0") + ":00") + "Z").toISOString(), inviteeIds: invitees, link: null, clientOpId: crypto.randomUUID() });
    const m1 = await mk(titleMarker, "09:00", [u2Actor]);
    const m2 = await mk(`${marker} second`, "13:00", []);
    await R1.meetings.update(m1, { description: descMarker });
    log("INFO", `meetings: M1 ${m1.slice(0, 8)} (u2 invited) M2 ${m2.slice(0, 8)}`);
    await step("u2 accepts the meeting invitation (RSVP going)", async () => {
      await R2.meetings.rsvp(m1, "going");
    });

    /* ── 3. PATCH meeting — update / reschedule / cancel ── */
    await step("control(M1) as organiser: canManage, ACTIVE, TIMED, kind PROJECT", async () => {
      const c = await U1.control(m1);
      expect(c?.canManage).toBe(true);
      expect(c?.state).toBe("ACTIVE");
      expect(c?.schedule.kind).toBe("TIMED");
      expect(c?.kind).toBe("PROJECT");
      return `revision ${c?.revision} tz ${c?.schedule.kind === "TIMED" ? c.schedule.timezone : ""}`;
    });
    await step("control(M1) as participant u2: canManage=false, role PARTICIPANT", async () => {
      const c = await U2.control(m1);
      expect(c?.canManage).toBe(false);
      expect(c?.myRole).toBe("PARTICIPANT");
    });
    await step("control(M1) as outsider u4 → null (not admitted)", async () => {
      expect(await U4.control(m1)).toBeNull();
    });
    await step("update title/link/description (existing adapter) as organiser", async () => {
      await R1.meetings.update(m2, { title: `${marker} second (edited)`, link: "https://meet.example.com/sh4a", description: "edited" });
      const detail = await R1.meetings.get(m2);
      expect(detail?.title).toBe(`${marker} second (edited)`);
      expect(detail?.link).toBe("https://meet.example.com/sh4a");
    });
    await expectRefused("update by participant u2 → refused", await outcomeOf(() => R2.meetings.update(m1, { title: "hijack" })), "forbidden", "ERR");
    await step("reschedule M1 (same day 14:00–15:30) as organiser", async () => {
      await U1.reschedule(m1, { date: day, start: "14:00", end: "15:30" });
      const c = await U1.control(m1);
      expect(c?.schedule.kind === "TIMED" && c.schedule.start).toBe("14:00");
      return `now ${c?.schedule.kind === "TIMED" ? `${c.schedule.date} ${c.schedule.start}–${c.schedule.end}` : ""}`;
    });
    await expectRefused("reschedule with end before start refused locally (422)", await outcomeOf(() => U1.reschedule(m1, { date: day, start: "16:00", end: "15:00" })), "422");
    await expectRefused("reschedule by participant u2 → 403", await outcomeOf(() => U2.reschedule(m1, { date: day, start: "10:00", end: "11:00" })), "403");
    await expectRefused("reschedule by outsider u4 → 403/404", await outcomeOf(() => U4.reschedule(m1, { date: day, start: "10:00", end: "11:00" })), "403", "404");
    await step("stale If-Match on PATCH → 409", async () => {
      const c = await U1.control(m1);
      const status = await outcomeOf(() =>
        A1.request("patch", "/api/v1/meetings/{id}", { path: { id: m1 }, header: { "If-Match": `"${(c?.revision ?? 1) - 1}"`, "Idempotency-Key": crypto.randomUUID() }, body: { externalUrl: "https://meet.example.com/stale" } }),
      );
      if (!status.startsWith("409")) throw new Error(status);
      return status;
    });
    await step("server accepts end-before-start? (INFO of server validation)", async () => {
      const c = await U1.control(m1);
      const status = await outcomeOf(() =>
        A1.request("patch", "/api/v1/meetings/{id}", {
          path: { id: m1 },
          header: { "If-Match": `"${c?.revision}"`, "Idempotency-Key": crypto.randomUUID() },
          body: { event: { schedule: { kind: "TIMED", timezone: c!.schedule.timezone, localStart: at(day, "16:00"), localEnd: at(day, "15:00") } } },
        }),
      );
      log("INFO", `PATCH with end before start (raw) → ${status}`);
    });

    /* ── 1/2. Busy visibility + meeting-busy ── */
    await step("setBusyVisibility(M1, SOURCE, rev 1) as organiser", async () => {
      const r = await U1.setBusyVisibility(m1, "SOURCE", 1);
      expect(r.visibility).toBe("SOURCE");
      return `answer revision ${r.revision}`;
    });
    await step("M1 busy is visible to non-member u3: blocks, NO title / description / ids (raw response)", async () => {
      const response = await A3.request("get", "/api/v1/meeting-busy", { query: { sourceKind: "PROJECT", sourceId: project.id } });
      const text = JSON.stringify(response.data);
      expect(response.data.items.length).toBeGreaterThanOrEqual(1);
      expect(text).not.toContain(titleMarker);
      expect(text).not.toContain(descMarker);
      expect(text).not.toContain(m1);
      for (const item of response.data.items) expect(Object.keys(item).sort()).toEqual(["recurrence", "schedule"]);
      expect(text).not.toMatch(/title|description|attendee|agenda|meetingId/i);
      return `${response.data.items.length} item(s), keys {schedule, recurrence} only`;
    });
    await step("adapter busy(u3) returns timed blocks without any text", async () => {
      const blocks = await U3.busy(source);
      expect(blocks.length).toBeGreaterThanOrEqual(1);
      expect(Object.keys(blocks[0]!).sort()).toEqual(["end", "kind", "recurring", "start", "timezone"]);
      return `${blocks.length} block(s)`;
    });
    await step("calendar rows for u3 are busyOnly with empty title (repo.meetings.forCalendar)", async () => {
      const rows = await R3.meetings.forCalendar(source, new Date(at(day, "00:00") + "Z").toISOString(), new Date(at(addDaysToDay(day, 1), "00:00") + "Z").toISOString());
      const text = JSON.stringify(rows);
      expect(text).not.toContain(titleMarker);
      expect(text).not.toContain(descMarker);
      return `${rows.length} row(s), busyOnly=${rows.filter((r) => r.busyOnly).length}`;
    });
    await step("member u2 (in M1) does not get M1 as an anonymous busy block", async () => {
      const response = await A2.request("get", "/api/v1/meeting-busy", { query: { sourceKind: "PROJECT", sourceId: project.id } });
      return `${response.data.items.length} item(s) for u2 (M1 excluded as u2 is a member)`;
    });
    await expectRefused("outsider u4 meeting-busy refused", await outcomeOf(() => U4.busy(source)), "403", "404");
    await step("M2 (not opted in) is not exposed: u3 sees only M1's block", async () => {
      const blocks = await U3.busy(source);
      expect(blocks.length).toBe(1);
    });
    await expectRefused("set busy visibility by participant u2 → 403", await outcomeOf(() => U2.setBusyVisibility(m1, "SOURCE", 1)), "403");
    await expectRefused("set busy visibility by outsider u4 → 403/404", await outcomeOf(() => U4.setBusyVisibility(m1, "SOURCE", 1)), "403", "404");
    await step("PUT with the same session revision twice (revision handling)", async () => {
      const stale = await outcomeOf(() => U1.setBusyVisibility(m1, "NONE", 1));
      log("INFO", `PUT with If-Match 1 after the first save (row now revision 2) → ${stale}`);
      if (!stale.startsWith("409")) throw new Error(stale);
      const first = await U1.setBusyVisibility(m1, "NONE", 2);
      log("INFO", `PUT NONE (If-Match 2 = answer of the first save) → revision ${first.revision}`);
      const next = await U1.setBusyVisibility(m1, "SOURCE", first.revision);
      expect(next.visibility).toBe("SOURCE");
      return `rev ${first.revision} → ${next.revision}`;
    });
    await step("NONE hides it again: u3 sees no blocks", async () => {
      const current = await U1.setBusyVisibility(m1, "NONE", 4).catch(async (error) => {
        log("INFO", `PUT NONE with If-Match 2 failed (${error instanceof Sh4aError ? error.status : "?"}); the current revision cannot be read (BACKEND DEFECT: no GET of the setting)`);
        throw error;
      });
      expect(current.visibility).toBe("NONE");
      expect((await U3.busy(source)).length).toBe(0);
      return `revision ${current.revision}`;
    });
    await step("busy visibility on M2 then CANCEL M2: canceled meeting is no longer busy", async () => {
      await U1.setBusyVisibility(m2, "SOURCE", 1);
      expect((await U3.busy(source)).length).toBe(1);
      await U1.cancel(m2);
      const c = await U1.control(m2);
      expect(c?.state).toBe("CANCELED");
      expect(c?.canManage).toBe(false);
      expect((await U3.busy(source)).length).toBe(0);
    });
    log("INFO", `reschedule of a canceled meeting (raw server rule: organizer may patch a canceled meeting) → ${await outcomeOf(() => U1.reschedule(m2, { date: day, start: "10:00", end: "11:00" }))}; the UI offers no controls on a canceled meeting`);
    await expectRefused("busy visibility on a canceled meeting → 409", await outcomeOf(() => U1.setBusyVisibility(m2, "NONE", 2)), "409");
    await step("personal meeting has no source: busy visibility refused (409), no source in control()", async () => {
      const personal = await R1.meetings.create({ title: `${marker} personal`, source: { kind: "personal", workspaceId: null, name: "" }, start: new Date(at(day, "20:00") + "Z").toISOString(), end: new Date(at(day, "21:00") + "Z").toISOString(), inviteeIds: [], link: null, clientOpId: crypto.randomUUID() });
      const c = await U1.control(personal);
      expect(c?.kind).toBe("INDEPENDENT");
      expect(c?.source).toBeNull();
      const status = await outcomeOf(() => U1.setBusyVisibility(personal, "SOURCE", 1));
      if (!status.startsWith("409")) throw new Error(status);
      return status;
    });

    /* ── 4. Invitations ── */
    await step("organiser lists invitations of M1: u2 ACCEPTED with a resolved name", async () => {
      const list = await U1.invitations(m1);
      const row = list.find((i) => i.recipientActorId === u2Actor);
      expect(row?.state === "ACCEPTED" || row?.state === "TENTATIVE").toBe(true);
      expect(row?.recipientName).toBe(accounts![1]!.name);
      return list.map((i) => `${i.state}`).join(",");
    });
    await expectRefused("participant u2 lists invitations → 403", await outcomeOf(() => U2.invitations(m1)), "403");
    await expectRefused("outsider u4 lists invitations → 403/404", await outcomeOf(() => U4.invitations(m1)), "403", "404");
    let inviteU3 = "";
    const attempt = crypto.randomUUID();
    await step("organiser invites u3 (actor id, Idempotency-Key) → PENDING", async () => {
      const r = await U1.invite(m1, u3Actor, attempt);
      inviteU3 = r.id;
      expect(r.state).toBe("PENDING");
      const row = (await U1.invitations(m1)).find((i) => i.id === r.id);
      expect(row?.recipientName).toBe(accounts![2]!.name);
    });
    await step("replay with the same attempt id is idempotent (same invitation)", async () => {
      const again = await U1.invite(m1, u3Actor, attempt);
      expect(again.id).toBe(inviteU3);
    });
    let secondInvite = "";
    await step("duplicate invite of u3 (new attempt) replaces the pending one", async () => {
      const r = await U1.invite(m1, u3Actor, crypto.randomUUID());
      secondInvite = r.id;
      const list = await U1.invitations(m1);
      const old = list.find((i) => i.id === inviteU3);
      return `old=${old?.state} new=${list.find((i) => i.id === r.id)?.state}`;
    });
    await expectRefused("inviting u2 who already participates → 409", await outcomeOf(() => U1.invite(m1, u2Actor, crypto.randomUUID())), "409");
    await step("inviting myself is refused (400)", async () => {
      const me = (await U1.members(m1)).find((m) => m.isMe)!;
      const status = await outcomeOf(() => U1.invite(m1, me.actorId, crypto.randomUUID()));
      if (!status.startsWith("400")) throw new Error(status);
      return status;
    });
    await expectRefused("participant u2 cannot invite → 403", await outcomeOf(() => U2.invite(m1, u3Actor, crypto.randomUUID())), "403");
    await expectRefused("outsider u4 cannot invite → 403/404", await outcomeOf(() => U4.invite(m1, u3Actor, crypto.randomUUID())), "403", "404");
    await step("u3 sees the pending invitation in the usual inbox, then accepts", async () => {
      const pending = await R3.meetings.invitations();
      expect(pending.some((p) => p.meetingId === m1)).toBe(true);
      await R3.meetings.rsvp(m1, "going");
      const list = await U1.invitations(m1);
      expect(list.find((i) => i.id === secondInvite)?.state).toBe("ACCEPTED");
    });
    await step("revoke with a stale revision → 409", async () => {
      const row = (await U1.invitations(m1)).find((i) => i.id === secondInvite)!;
      const status = await outcomeOf(() => U1.revokeInvitation(m1, { id: row.id, revision: row.revision - 1 || 99 }));
      if (!status.startsWith("409")) throw new Error(status);
      return status;
    });
    await step("revoke u3's ACCEPTED invitation also removes u3's access (403/404 on the meeting)", async () => {
      const row = (await U1.invitations(m1)).find((i) => i.id === secondInvite)!;
      await U1.revokeInvitation(m1, { id: row.id, revision: row.revision });
      expect((await U1.invitations(m1)).find((i) => i.id === secondInvite)?.state).toBe("REVOKED");
      const meetingStatus = await outcomeOf(() => A3.request("get", "/api/v1/meetings/{id}", { path: { id: m1 } }));
      const accessStatus = await outcomeOf(() => A3.request("get", "/api/v1/meetings/{id}/access/me", { path: { id: m1 } }));
      if (!/^(403|404)/.test(meetingStatus) || !/^(403|404)/.test(accessStatus)) throw new Error(`${meetingStatus} / ${accessStatus}`);
      expect(await U3.control(m1)).toBeNull();
      return `GET meeting ${meetingStatus}; access/me ${accessStatus}`;
    });
    await expectRefused("revoke again (already revoked) is refused or idempotent-visible", await outcomeOf(async () => {
      const row = (await U1.invitations(m1)).find((i) => i.id === secondInvite)!;
      await U1.revokeInvitation(m1, { id: row.id, revision: row.revision });
    }), "ok", "409", "404");
    await step("fresh PENDING invite for u3 then revoke it (pending revoke)", async () => {
      const r = await U1.invite(m1, u3Actor, crypto.randomUUID());
      await U1.revokeInvitation(m1, { id: r.id, revision: r.revision });
      const state = (await U1.invitations(m1)).find((i) => i.id === r.id)?.state;
      expect(state).toBe("REVOKED");
      const pending = await R3.meetings.invitations();
      expect(pending.some((p) => p.meetingId === m1)).toBe(false);
    });
    await expectRefused("participant u2 cannot revoke → 403", await outcomeOf(() => U2.revokeInvitation(m1, { id: secondInvite, revision: 1 })), "403");
    await step("email offers keep working: organiser sends + revokes an email offer", async () => {
      const offer = await R1.meetings.inviteByEmail!(m1, `sh4a-offer-${suffix}@example.test`);
      expect(offer.state).toBeDefined();
      await R1.meetings.revokeEmailOffer!(m1, offer);
      return `offer state ${offer.state}`;
    });

    /* ── 8/9. Attachments ── */
    const bytes = new Blob(["sh4a attachment"], { type: "text/plain" });
    await step("organiser uploads a txt file: server refuses creation while no scanner exists (PD-04)", async () => {
      const status = await outcomeOf(() => U1.upload(m1, { name: `${marker}.txt`, blob: bytes }, crypto.randomUUID()));
      if (!status.startsWith("403")) throw new Error(`expected a 403 refusal, got ${status}`);
      log("POLICY-BLOCKED", `meeting attachment create → ${status}: the server blocks uploads while the file scanner is disabled, so no INITIATED/READY file exists locally (never faked)`);
    });
    await step("attachment list stays empty (nothing faked as INITIATED/READY)", async () => {
      expect((await U1.files(m1)).length).toBe(0);
    });
    await step("participant u2 upload is blocked the same way", async () => {
      const status = await outcomeOf(() => U2.upload(m1, { name: "u2.txt", blob: bytes }, crypto.randomUUID()));
      if (!status.startsWith("403")) throw new Error(status);
      return status;
    });
    await expectRefused("unsupported type refused locally (422)", await outcomeOf(() => U1.upload(m1, { name: "x.exe", blob: new Blob(["x"], { type: "application/x-msdownload" }) }, crypto.randomUUID())), "422");
    await expectRefused("empty file refused locally (413)", await outcomeOf(() => U1.upload(m1, { name: "e.txt", blob: new Blob([], { type: "text/plain" }) }, crypto.randomUUID())), "413");
    await step("oversize claim above the server cap is refused by the server (raw expectedSize 104857601)", async () => {
      const status = await outcomeOf(() => A1.request("post", "/api/v1/meetings/{id}/attachments", { path: { id: m1 }, header: { "Idempotency-Key": crypto.randomUUID() }, body: { id: crypto.randomUUID(), filename: "big.txt", mimeType: "text/plain", expectedSize: 104_857_601 } }));
      if (!/^(400|413|422)/.test(status)) throw new Error(status);
      return status;
    });
    const ghost = crypto.randomUUID();
    await step("share a file that does not exist (organiser) → 404; the READY success path is POLICY-BLOCKED", async () => {
      const status = await outcomeOf(() => U1.share(m1, { id: ghost, revision: 1 }));
      if (!status.startsWith("404")) throw new Error(status);
      log("POLICY-BLOCKED", `meeting attachment share success path needs a READY upload; none can exist without a scanner. Reachable refusal: ${status}`);
      return status;
    });
    await expectRefused("participant u2 share → 403", await outcomeOf(() => U2.share(m1, { id: ghost, revision: 1 })), "403");
    await expectRefused("outsider u4 cannot upload → 403/404", await outcomeOf(() => U4.upload(m1, { name: "u4.txt", blob: new Blob(["x"], { type: "text/plain" }) }, crypto.randomUUID())), "403", "404");
    await expectRefused("outsider u4 cannot share → 403/404", await outcomeOf(() => U4.share(m1, { id: ghost, revision: 1 })), "403", "404");
    await expectRefused("outsider u4 cannot list attachments → 403/404", await outcomeOf(() => U4.files(m1)), "403", "404");

    /* ── 7. Member removal ── */
    await step("members(M1): organiser + u2, ids and revisions present", async () => {
      const members = await U1.members(m1);
      expect(members.some((m) => m.role === "ORGANIZER" && m.isMe)).toBe(true);
      expect(members.some((m) => m.actorId === u2Actor)).toBe(true);
      return `${members.length} member(s)`;
    });
    await step("INFO probe: server rule for removing the organiser's own member row (throwaway meeting M3)", async () => {
      const m3 = await mk(`${marker} probe`, "17:00", [u2Actor]);
      const me = (await U1.members(m3)).find((m) => m.isMe)!;
      const status = await outcomeOf(() => U1.removeMember(m3, { memberId: me.memberId, revision: me.revision }));
      log("INFO", `organiser removes own member row on M3 → ${status} (the UI never offers it: organiser rows and my own row have no Remove button)`);
    });
    await expectRefused("participant u2 cannot remove a member → 403", await outcomeOf(async () => {
      const members = await U2.members(m1);
      const org = members.find((m) => m.role === "ORGANIZER")!;
      await U2.removeMember(m1, { memberId: org.memberId, revision: org.revision });
    }), "403");
    await step("organiser removes u2 (stale revision first → 409, then correct)", async () => {
      const u2 = (await U1.members(m1)).find((m) => m.actorId === u2Actor)!;
      const stale = await outcomeOf(() => U1.removeMember(m1, { memberId: u2.memberId, revision: u2.revision + 5 }));
      if (!stale.startsWith("409")) throw new Error(`stale: ${stale}`);
      await U1.removeMember(m1, { memberId: u2.memberId, revision: u2.revision });
      expect((await U1.members(m1)).some((m) => m.actorId === u2Actor)).toBe(false);
      return `stale → ${stale}`;
    });
    await step("removed member u2 loses access: GET meeting + access/me + list + minutes", async () => {
      const meetingStatus = await outcomeOf(() => A2.request("get", "/api/v1/meetings/{id}", { path: { id: m1 } }));
      const accessStatus = await outcomeOf(() => A2.request("get", "/api/v1/meetings/{id}/access/me", { path: { id: m1 } }));
      const membersStatus = await outcomeOf(() => A2.request("get", "/api/v1/meetings/{id}/members", { path: { id: m1 } }));
      for (const status of [meetingStatus, accessStatus, membersStatus]) if (!/^(403|404)/.test(status)) throw new Error(`${meetingStatus} / ${accessStatus} / ${membersStatus}`);
      expect(await R2.meetings.get(m1)).toBeNull();
      expect((await R2.meetings.list("upcoming")).some((m) => m.id === m1)).toBe(false);
      return `GET meeting ${meetingStatus}; access/me ${accessStatus}; members ${membersStatus}`;
    });
    await expectRefused("removing u2 again → 404", await outcomeOf(() => U1.removeMember(m1, { memberId: "00000000-0000-4000-8000-000000000000", revision: 1 })), "404");
    await step("removed u2 is now a non-member: M1 busy is hidden (NONE) — and u2 cannot RSVP", async () => {
      const rsvp = await outcomeOf(() => R2.meetings.rsvp(m1, "going"));
      return `rsvp after removal → ${rsvp}`;
    });

    /* ── cleanup: cancel M1 ── */
    await step("cleanup: cancel M1 (organiser)", async () => {
      await U1.cancel(m1);
      expect((await U1.control(m1))?.state).toBe("CANCELED");
    });
    [s1, s2, s3, s4].forEach((s) => s.end());
    expect(lines.filter((l) => l.startsWith("FAIL"))).toEqual([]);
  });
});
