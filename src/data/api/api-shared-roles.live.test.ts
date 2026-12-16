import { writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { MessagingError } from "../messaging-repositories";
import type { MsgSource } from "../messaging-domain";
import { RepositoryError } from "../repositories";
import { SocialError } from "../social-repositories";
import { createApiInvitationFeed } from "./api-invitation-feed";
import { createApiMessaging } from "./api-messaging-repository";
import { createApiProjectRepositories } from "./api-project-repositories";
import { createApiSocial } from "./api-social-repository";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated two-account discovery check of Shared & Cross-Context (shared-stabilization-audit.md).
 * A = API_LIVE_EMAIL, B = API_LIVE_EMAIL_2; actors are matched by user id or by construction (a fresh
 * two-member project), never by display name. Runs the Client source adapters against the configured origin
 * (not the deployed web Client). Results: PASS · FAIL · EXPECTED REFUSAL · SKIPPED (SKIPPED of a mandatory
 * step fails the run). Fixtures: one throw-away project (archived), its meeting (canceled), announcement
 * (withdrawn), channel, group conversation (left), one Social group (deleted, recoverable) and a temporary
 * A–B connection (removed again); B's discovery opt-in is restored. LIVE_REPORT=<file> keeps the step log.
 */

const second = process.env.API_LIVE_EMAIL_2 && process.env.API_LIVE_PASSWORD_2 ? { email: process.env.API_LIVE_EMAIL_2, password: process.env.API_LIVE_PASSWORD_2 } : null;
const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const codeOf = (error: unknown) =>
  error instanceof MessagingError || error instanceof SocialError || error instanceof RepositoryError ? error.code : error instanceof ApiHttpError ? String(error.status) : "?";
const detail = (error: unknown) =>
  error instanceof ApiHttpError ? `HTTP ${error.status} ${error.code ?? ""}` : error instanceof Error ? `${codeOf(error)} ${error.message}` : String(error);
const fail = (step: string, why: string) => {
  log.push({ step, result: `FAIL ${why}` });
  failures.push(`${step}: ${why}`);
};
/** Resolves to the value, or to `true` for a void success, so a successful mutation never reads as falsy. */
async function must<T>(step: string, run: () => Promise<T>, info?: (value: T) => string): Promise<T | true | undefined> {
  try {
    const value = await run();
    log.push({ step, result: `PASS${info ? ` ${info(value)}` : ""}` });
    return value === undefined ? true : value;
  } catch (error) {
    fail(step, detail(error));
    return undefined;
  }
}
async function refused(step: string, run: () => Promise<unknown>, codes = ["forbidden", "not-found", "403", "404"]) {
  try {
    await run();
    fail(step, "allowed (expected a refusal)");
  } catch (error) {
    if (codes.includes(codeOf(error))) log.push({ step, result: `EXPECTED REFUSAL ${detail(error)}` });
    else fail(step, `unexpected ${detail(error)}`);
  }
}
const skipped = (step: string, why: string) => fail(step, `SKIPPED ${why}`);
const size = (value: unknown) => (Array.isArray(value) ? `(${value.length})` : "");
const ok = <T,>(value: T | true | undefined): value is T => value !== undefined && value !== true;

async function userOf(client: ApiClient) {
  const { data } = await (client as unknown as { request: (m: "get", p: "/api/v1/auth/get-session") => Promise<{ data: { user: { id: string; name: string } } }> }).request("get", "/api/v1/auth/get-session");
  return { id: data.user.id, name: data.user.name };
}
type Raw = { request: (m: "get" | "post" | "patch", p: string, init?: object) => Promise<{ data: unknown }> };

describe.skipIf(!liveConfigured || !second)("Shared & Cross-Context (live, two accounts)", () => {
  it("messaging, channel, meeting + minutes, announcement, invitations, aggregation, revocation, Social chat", { timeout: 1_200_000 }, async () => {
    const a = await liveSession();
    const b = await liveSession(second!);
    const userA = await userOf(a.client);
    const userB = await userOf(b.client);
    const rawA = a.client as unknown as Raw;
    const rawB = b.client as unknown as Raw;
    const PA = createApiProjectRepositories(a.client, { today: () => a.today });
    const PB = createApiProjectRepositories(b.client, { today: () => b.today });
    const A = createApiMessaging(a.client, userA);
    const B = createApiMessaging(b.client, userB);
    const suffix = Date.now().toString(36).slice(-4).toUpperCase();
    const stamp = `Live SH ${suffix}`;
    let projectId: string | undefined;
    let meetingId: string | undefined;
    let announcementId: string | undefined;
    let groupConv: string | undefined;
    let socialGroup: string | undefined;
    let connected = false;
    const SA = createApiSocial(a.client, userA);
    const SB = createApiSocial(b.client, userB);
    const privacyB = (await rawB.request("get", "/api/v1/social/privacy")).data as { discoverable: boolean };
    try {
      // ── Fixture: a two-member project (A owner, B member) via the invitation feed ──
      const project = await must("fixture: A creates project", () => PA.projectCreate.create({ name: stamp, key: `S${suffix}`, startDate: a.today, endDate: a.today, template: "kanban", attemptId: crypto.randomUUID() }));
      if (!ok(project)) throw new Error("no project");
      projectId = project.id;
      await must("fixture: A invites B (member)", () => PA.memberInvites.send(projectId!, [second!.email], "member"));
      const feedB = createApiInvitationFeed(b.client);
      const feed = await must("feed (B): PROJECT invitation listed", async () => {
        const page = await feedB.list("project");
        if (!page.items.length) throw new Error("empty");
        return page;
      }, (p) => `items=${p.items.length} unread=${p.items.filter((i) => !i.readAt).length}`);
      await must("feed (B): unread count is a number", () => feedB.unreadCount!(), (n) => `total=${n}`);
      if (ok(feed) && feed.items[0]) await must("feed (B): mark read", () => feedB.markRead("project", feed.items[0]!.id), (r) => `readAt=${r.readAt ? "set" : "null"}`);
      const offers = await must("fixture: B pending project invitations", () => PB.invitations.listMine(), size);
      const offer = ok(offers) ? offers.find(() => true) : undefined;
      if (!offer) throw new Error("no offer");
      await must("fixture: B accepts → opens the project", async () => {
        if ((await PB.invitations.accept(offer.id)).projectId !== projectId) throw new Error("wrong project");
      });
      const source: MsgSource = { kind: "project", workspaceId: projectId, name: stamp };

      // ── 1–2. Direct conversation by user id ──
      const op = crypto.randomUUID();
      const dm = await must("DM create (A→B by user id) + same-intent retry", async () => {
        const id = await A.conversations.create({ personIds: [userB.id], clientOpId: op });
        if ((await A.conversations.create({ personIds: [userB.id], clientOpId: op })) !== id) throw new Error("retry created another");
        return id;
      });
      if (ok(dm)) {
        const invitation = (await B.conversations.invitations()).find((i) => i.conversationId === dm);
        if (invitation) await must("DM: B accepts invitation", () => B.conversations.respondInvitation(invitation, true));
        else log.push({ step: "DM: B invitation", result: "PASS none needed (already admitted)" });
        const sent = await must("DM: A sends", () => A.messages.send(dm, { clientOpId: crypto.randomUUID(), body: `${stamp} hello` }));
        if (ok(sent)) {
          await must("DM: B reads the message", async () => {
            if (!(await B.messages.page(dm)).items.some((m) => m.id === sent.id)) throw new Error("missing");
          });
          await must("DM: unread (B) then mark read", async () => {
            const before = await B.conversations.unreadCount();
            await B.conversations.markRead(dm);
            const after = await B.conversations.unreadCount();
            if (after > before) throw new Error(`${before} → ${after}`);
            return `${before} → ${after}`;
          }, (x) => x);
          await must("DM: B replies in thread; A reads the thread", async () => {
            await B.messages.send(dm, { clientOpId: crypto.randomUUID(), body: "reply", parentId: sent.id });
            if (!(await A.messages.thread(dm, sent.id)).replies.some((r) => r.body === "reply")) throw new Error("no reply");
          });
          await must("DM: A edits own message", () => A.messages.edit(sent.id, `${stamp} edited`));
          await refused("DM: B cannot edit A's message", () => B.messages.edit(sent.id, "x"), ["forbidden", "window-expired", "invalid"]);
        } else skipped("DM message steps", "no message");
      } else skipped("DM steps", "no DM");

      // ── 3. Group conversation membership ──
      const group = await must("group: A creates with B", () => A.conversations.create({ personIds: [userB.id], name: `${stamp} group`, clientOpId: crypto.randomUUID() }));
      if (ok(group)) {
        groupConv = group;
        const inv = (await B.conversations.invitations()).find((i) => i.conversationId === group);
        if (inv) await must("group: B accepts", () => B.conversations.respondInvitation(inv, true));
        await must("group: participants", () => A.conversations.participants(group), size);
        await must("group: B leaves", () => B.conversations.leave(group));
        await must("group: B no longer a member", async () => {
          const x = await B.conversations.get(group);
          if (!("access" in x) || x.access === "member") throw new Error("still member");
          return x.access;
        }, (x) => x);
      } else skipped("group steps", "no group");

      // ── 4. Workspace channel ──
      const ws = await must("channel: A workspace (project)", () => A.channels.workspace(projectId!), (w) => `canCreate=${w?.canCreate} members=${w?.members.length}`);
      if (ok(ws) && ws?.canCreate) {
        const ch = await must("channel: A creates (all members)", () => A.channels.create({ workspace: source, name: `${suffix.toLowerCase()}-ch`, memberIds: "all", policy: ws.defaults, clientOpId: crypto.randomUUID() }));
        await must("channel: B lists the project channels", () => B.channels.list(projectId!), (l) => `${l.length} incl. new=${ok(ch) && l.some((c) => c.id === ch)}`);
        await must("channel: B workspace view (member)", () => B.channels.workspace(projectId!), (w) => `canCreate=${w?.canCreate}`);
      } else skipped("channel create", "A cannot create");

      // ── 5–6. Meeting, invitation, RSVP, minutes review and finalization ──
      const sources = await must("meeting: A sources (bounded)", async () => { const r = await A.meetings.sources(); if (r.unavailable.length) throw new Error(`${r.unavailable.length} unavailable`); return r.sources; }, (s) => `${s.length} incl. project=${s.some((x) => x.workspaceId === projectId)}`);
      const meetingSource = ok(sources) ? sources.find((s) => s.workspaceId === projectId) : undefined;
      const invitable = meetingSource ? await must("meeting: invitable = exactly B (two-member project)", async () => {
        const list = await A.meetings.invitable(meetingSource);
        if (list.length !== 1) throw new Error(`${list.length} invitable`);
        return list;
      }) : undefined;
      const bActor = ok(invitable) ? invitable[0]!.id : undefined;
      if (meetingSource && bActor) {
        const start = new Date(Date.now() + 86_400_000);
        start.setUTCMinutes(0, 0, 0);
        const id = await must("meeting: A creates, invites B", () =>
          A.meetings.create({ title: `${stamp} meeting`, source: meetingSource, start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString(), inviteeIds: [bActor], link: null, clientOpId: crypto.randomUUID() }),
        );
        if (ok(id)) {
          meetingId = id;
          const inv = (await B.meetings.invitations()).find((i) => i.meetingId === id);
          if (inv) await must("meeting: B RSVP going", () => B.meetings.rsvp(id, "going"));
          else fail("meeting: B invitation listed", "missing");
          await must("meeting: B reads it (cold, fresh adapter)", async () => {
            const m = await createApiMessaging(b.client, userB).meetings.get(id);
            if (!m) throw new Error("null");
            return m.title;
          }, (x) => x);
          await must("minutes: A drafts summary + decision + action", () => A.minutes.save(id, { summary: "Summary", decisions: [{ id: "d", text: "Decide", proposedBy: null }], actionItems: [{ id: "x", text: "Do", assignee: null, due: null, task: null }] }));
          await must("minutes: A submits to B", () => A.minutes.submit(id, [bActor]));
          await refused("minutes: A cannot review own submission", () => A.minutes.approve(id, "ok"), ["forbidden", "invalid", "not-found"]);
          await must("minutes: B (cold) approves with reason", () => createApiMessaging(b.client, userB).minutes.approve(id, "Looks right"));
          await must("minutes: A finalizes", () => A.minutes.finalize(id));
          await must("minutes: final version visible to B", async () => {
            const m = await B.minutes.get(id);
            if (m?.status !== "final") throw new Error(String(m?.status));
            return `v${m.version} versions=${m.versions.length}`;
          }, (x) => x);
        }
      } else skipped("meeting + minutes", "no project source or invitee");

      // ── 7. Announcement ──
      const accA = await must("announcement: A access", () => A.announcements.access(projectId!, "project"), (x) => `canPublish=${x.canPublish}`);
      await must("announcement: B access", () => B.announcements.access(projectId!, "project"), (x) => `canPublish=${x.canPublish}`);
      if (ok(accA) && accA.canPublish) {
        const pub = await must("announcement: A publishes (ack required)", () =>
          A.announcements.publish({ workspace: source, title: `${stamp} notice`, body: "Body", audience: { kind: "workspace", label: "", memberIds: [] }, pinDays: null, requireAck: true, scheduleAt: null, clientOpId: crypto.randomUUID() }),
        );
        if (ok(pub)) {
          announcementId = pub;
          await must("announcement: B sees and acknowledges", async () => {
            if (!(await B.announcements.list(projectId!, "project")).some((x) => x.id === pub)) throw new Error("not visible");
            await B.announcements.ack(pub);
          });
          await must("announcement: A totals", async () => (await A.announcements.list(projectId!, "project")).find((x) => x.id === pub)?.ack, (x) => (x ? `${x.done}/${x.total}` : "null"));
        }
        await refused("announcement: B cannot publish", () =>
          B.announcements.publish({ workspace: source, title: "x", body: "x", audience: { kind: "workspace", label: "", memberIds: [] }, pinDays: null, requireAck: false, scheduleAt: null, clientOpId: crypto.randomUUID() }),
          ["forbidden", "invalid", "unavailable"],
        );
      } else skipped("announcement publish", "A cannot publish");

      // ── 8. Notifications ──
      await must("bell (B): messaging notices", () => B.conversations.notices(), size);
      await must("bell (B): announcement reminders", () => B.announcements.reminders(), size);

      // ── 9. Cross-context Calendar projection ──
      if (meetingId) {
        const from = new Date(Date.now() - 86_400_000).toISOString();
        const to = new Date(Date.now() + 3 * 86_400_000).toISOString();
        const items = async (raw: Raw) =>
          ((await raw.request("get", "/api/v1/me/calendar/aggregate", { query: { from, to, kind: "MEETING", limit: 100 } })).data as { items: { resourceId: string; occurrence?: unknown }[] }).items.filter((i) => i.resourceId === meetingId);
        await must("aggregate (B): meeting projected once", async () => {
          const rows = await items(rawB);
          if (rows.length !== 1) throw new Error(`${rows.length} rows`);
        });
        await must("aggregate (A): meeting projected once", async () => {
          const rows = await items(rawA);
          if (rows.length !== 1) throw new Error(`${rows.length} rows`);
        });
      } else skipped("calendar aggregate", "no meeting");

      // ── 10. Revocation: B leaves the project ──
      const left = await must("revocation: B leaves the project", () => PB.members.leave(projectId!));
      if (left) {
        const fresh = createApiMessaging(b.client, userB);
        await refused("revoked: announcements", () => fresh.announcements.list(projectId!, "project"), ["forbidden", "not-found", "unavailable"]);
        await must("revoked: channel list empty or refused", async () => {
          try {
            const list = await fresh.channels.list(projectId!);
            if (list.length) throw new Error(`${list.length} channels still listed`);
            return "empty";
          } catch (error) {
            if (error instanceof MessagingError && (error.code === "forbidden" || error.code === "not-found")) return `refused ${error.code}`;
            throw error;
          }
        }, (x) => x);
        if (meetingId) await must("revoked: project meeting (B)", async () => {
          try {
            const m = await fresh.meetings.get(meetingId!);
            return m ? "still readable (meeting membership is separate)" : "not shown";
          } catch (error) {
            if (error instanceof MessagingError) return `refused ${error.code}`;
            throw error;
          }
        }, (x) => x);
      }

      // ── Social group chat re-entry (ALREADY_PARTICIPATING is stripped to CONFLICT by the public API) ──
      if (!privacyB.discoverable) await must("social setup: B opts in to discovery (SO-05 seam)", () => SB.connections.setDiscoverable(true));
      await must("social setup: A requests B", () => SA.connections.request(second!.email, ""));
      const incoming = (await SB.connections.requests()).find((r) => r.direction === "incoming" && r.person.id === userA.id);
      if (incoming) connected = !!(await must("social setup: B accepts", () => SB.connections.accept(incoming.id)));
      const bPerson = (await SA.connections.list()).find((c) => c.person.id === userB.id)?.person;
      if (connected && bPerson) {
        const gid = await must("social: A creates group", () => SA.groups.create({ name: `${stamp} social`, description: "", publicSummary: "", topic: "other", currency: "irr", visibility: "private", inviteIds: [], clientOpId: crypto.randomUUID() }));
        if (ok(gid)) {
          socialGroup = gid;
          await must("social: A invites B", () => SA.invitations.send(gid, [bPerson.id]));
          const pend = (await SB.invitations.pending()).items.find((i) => i.groupId === gid);
          if (pend) await must("social: B accepts", () => SB.invitations.answerPending(pend, true));
          await must("social chat: A opens (first visit)", () => SA.groups.openChat!(gid));
          await must("social chat: A re-enters (second visit)", () => createApiSocial(a.client, userA).groups.openChat!(gid));
          await must("social chat: B enters (first visit)", () => SB.groups.openChat!(gid));
          await must("social chat: B re-enters (second visit)", () => createApiSocial(b.client, userB).groups.openChat!(gid));
        }
      } else skipped("social chat", "no connection");
    } finally {
      const cleanup = async (step: string, run: () => Promise<unknown>) => must(`cleanup: ${step}`, run);
      if (socialGroup) {
        const c = await SA.exit.check(socialGroup).catch(() => null);
        await cleanup("delete Social group (recoverable)", () => SA.exit.deleteGroup(socialGroup!, process.env.API_LIVE_PASSWORD!, c?.deletion?.confirmation ?? null));
      }
      if (connected) {
        const person = (await SA.connections.list()).find((c) => c.person.id === userB.id)?.person;
        if (person) await cleanup("remove A–B connection (as before the run)", () => SA.connections.remove(person.id));
      }
      if (!privacyB.discoverable) await cleanup("restore B discovery", () => SB.connections.setDiscoverable(false));
      if (groupConv) await cleanup("A leaves group conversation", () => A.conversations.leave(groupConv!));
      if (announcementId) await cleanup("withdraw announcement", async () => {
        const versions = ((await rawA.request("get", "/api/v1/announcements/{id}/versions", { path: { id: announcementId }, query: { limit: 50 } })).data as { items: { id: string; state: string; revision: number }[] }).items;
        for (const v of versions.filter((x) => x.state === "PUBLISHED"))
          await rawA.request("post", "/api/v1/announcements/{id}/versions/{versionId}/withdraw", { path: { id: announcementId, versionId: v.id }, header: { "If-Match": `"${v.revision}"`, "Idempotency-Key": crypto.randomUUID() }, body: {} });
      });
      if (meetingId) await cleanup("cancel meeting", async () => {
        const m = (await rawA.request("get", "/api/v1/meetings/{id}", { path: { id: meetingId } })).data as { revision: number };
        await rawA.request("patch", "/api/v1/meetings/{id}", { path: { id: meetingId }, header: { "If-Match": `"${m.revision}"`, "Idempotency-Key": crypto.randomUUID() }, body: { state: "CANCELED" } });
      });
      if (projectId) await cleanup("archive project (recoverable)", () => PA.settings.archive(projectId!));
      a.end();
      b.end();
      const report = log.map((l) => `${l.step}: ${l.result}`).join("\n");
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, `${new Date().toISOString()}\n${report}\n`, { flag: "a" });
      console.log(report);
    }
    expect(failures).toEqual([]);
  });

  // Targeted rerun of the meeting / minutes / announcement / aggregate segment (SKIPPED after two HTTP 500s in the
  // full run); every 5xx is logged with its method, path and requestId.
  it("meeting, minutes, announcement and calendar projection (targeted)", { timeout: 600_000 }, async () => {
    log.length = 0;
    failures.length = 0;
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await real(input, init);
      if (response.status >= 500) {
        const body = (await response.clone().json().catch(() => null)) as { error?: { requestId?: string } } | null;
        const path = new URL(String(input instanceof Request ? input.url : input)).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "{id}");
        log.push({ step: `HTTP ${response.status}`, result: `${init?.method ?? "GET"} ${path} requestId=${body?.error?.requestId ?? "?"}` });
      }
      return response;
    });
    const a = await liveSession();
    const b = await liveSession(second!);
    const userA = await userOf(a.client);
    const userB = await userOf(b.client);
    const rawA = a.client as unknown as Raw;
    const rawB = b.client as unknown as Raw;
    const PA = createApiProjectRepositories(a.client, { today: () => a.today });
    const PB = createApiProjectRepositories(b.client, { today: () => b.today });
    const A = createApiMessaging(a.client, userA);
    const B = createApiMessaging(b.client, userB);
    const suffix = Date.now().toString(36).slice(-4).toUpperCase();
    const stamp = `Live SH ${suffix}`;
    let projectId: string | undefined;
    let meetingId: string | undefined;
    let announcementId: string | undefined;
    try {
      if (process.env.SH_LEAVE_CGB6) {
        const rows = ((await rawB.request("get", "/api/v1/projects", { query: { limit: 100 } })).data as { items: { id: string; title: string }[] }).items.filter((r) => r.title === "Live SH CGB6");
        if (rows.length !== 1) fail("old fixture: exactly one 'Live SH CGB6' for B", `${rows.length} found`);
        else {
          const id = rows[0]!.id;
          const member = await rawB.request("get", "/api/v1/projects/{id}/access/me", { path: { id } }).then(() => true, (error: unknown) => (error instanceof ApiHttpError && (error.status === 403 || error.status === 404) ? false : Promise.reject(error)));
          if (!member) log.push({ step: "old fixture: B already left 'Live SH CGB6'", result: "PASS (not repeated)" });
          else {
            await must("old fixture: B leaves 'Live SH CGB6' (normal leave)", () => PB.members.leave(id));
            await refused("old fixture: B no longer admitted", () => rawB.request("get", "/api/v1/projects/{id}/access/me", { path: { id } }));
          }
        }
      }
      const project = await must("fixture: A creates project", () => PA.projectCreate.create({ name: stamp, key: `T${suffix}`, startDate: a.today, endDate: a.today, template: "kanban", attemptId: crypto.randomUUID() }));
      if (!ok(project)) throw new Error("no project");
      projectId = project.id;
      await must("fixture: A invites B (member)", () => PA.memberInvites.send(projectId!, [second!.email], "member"));
      const offer = (await PB.invitations.listMine()).find(() => true);
      if (!offer) throw new Error("no offer");
      await must("fixture: B accepts", () => PB.invitations.accept(offer.id));
      const source: MsgSource = { kind: "project", workspaceId: projectId, name: stamp };

      const sources = await must("meeting: A sources (bounded)", async () => { const r = await A.meetings.sources(); if (r.unavailable.length) throw new Error(`${r.unavailable.length} unavailable`); return r.sources; }, (s) => `${s.length} incl. project=${s.some((x) => x.workspaceId === projectId)}`);
      // SH-B1: sources() fans out ~50 access/me reads and the server answers some with 500; with SH_SOURCE_DIRECT=1
      // the project source is built directly (labelled) so the rest of the meeting workflow can still be verified.
      let meetingSource = ok(sources) ? sources.find((s) => s.workspaceId === projectId) : undefined;
      if (!meetingSource && process.env.SH_SOURCE_DIRECT) {
        meetingSource = source;
        log.push({ step: "meeting: source built directly (sources() bypassed, SH-B1)", result: "NOTE" });
      }
      const invitable = meetingSource
        ? await must("meeting: invitable = exactly B (two-member project)", async () => {
            const list = await A.meetings.invitable(meetingSource);
            if (list.length !== 1) throw new Error(`${list.length} invitable`);
            return list;
          })
        : undefined;
      const bActor = ok(invitable) ? invitable[0]!.id : undefined;
      if (meetingSource && bActor) {
        const start = new Date(Date.now() + 86_400_000);
        start.setUTCMinutes(0, 0, 0);
        const id = await must("meeting: A creates, invites B", () =>
          A.meetings.create({ title: `${stamp} meeting`, source: meetingSource, start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString(), inviteeIds: [bActor], link: null, clientOpId: crypto.randomUUID() }),
        );
        if (ok(id)) {
          meetingId = id;
          const inv = (await B.meetings.invitations()).find((i) => i.meetingId === id);
          if (inv) await must("meeting: B RSVP going", () => B.meetings.rsvp(id, "going"));
          else fail("meeting: B invitation listed", "missing");
          await must("meeting: B reads it (cold, fresh adapter)", async () => {
            const m = await createApiMessaging(b.client, userB).meetings.get(id);
            if (!m) throw new Error("null");
            return m.title;
          }, (x) => x);
          await must("minutes: A drafts summary + decision + action", () => A.minutes.save(id, { summary: "Summary", decisions: [{ id: "d", text: "Decide", proposedBy: null }], actionItems: [{ id: "x", text: "Do", assignee: null, due: null, task: null }] }));
          await must("minutes: A edits the draft (new version)", () => A.minutes.save(id, { summary: "Summary (edited)" }));
          await must("minutes: draft holds the edit", async () => {
            const m = await A.minutes.get(id);
            if (m?.summary !== "Summary (edited)") throw new Error(String(m?.summary));
            return `v${m.version} status=${m.status}`;
          }, (x) => x);
          await must("minutes: A submits to B", () => A.minutes.submit(id, [bActor]));
          await refused("minutes: A cannot review own submission", () => A.minutes.approve(id, "ok"), ["forbidden", "invalid", "not-found"]);
          await must("minutes: B (cold) approves with reason", () => createApiMessaging(b.client, userB).minutes.approve(id, "Looks right"));
          await refused("minutes: B (reviewer, not organiser) cannot finalize", () => B.minutes.finalize(id), ["forbidden", "invalid", "not-found"]);
          await must("minutes: A finalizes", () => A.minutes.finalize(id));
          await must("minutes: final version visible to B", async () => {
            const m = await B.minutes.get(id);
            if (m?.status !== "final") throw new Error(String(m?.status));
            return `v${m.version} versions=${m.versions.length}`;
          }, (x) => x);
          // Same query shape as the Personal Calendar (use-calendar-data.ts): local dates + the account time zone.
          const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
          const rows = async (raw: Raw, timezone: string) =>
            ((await raw.request("get", "/api/v1/me/calendar/aggregate", { query: { from: day(-1), to: day(3), timezone, kind: "MEETING", limit: 100 } })).data as { items: { resourceId: string }[] }).items.filter((i) => i.resourceId === id).length;
          await must("aggregate (B): meeting projected once", async () => {
            const n = await rows(rawB, ((await rawB.request("get", "/api/v1/me/settings")).data as { timezone: string }).timezone);
            if (n !== 1) throw new Error(`${n} rows`);
          });
          await must("aggregate (A): meeting projected once", async () => {
            const n = await rows(rawA, ((await rawA.request("get", "/api/v1/me/settings")).data as { timezone: string }).timezone);
            if (n !== 1) throw new Error(`${n} rows`);
          });
        } else skipped("meeting steps", "no meeting");
      } else skipped("meeting + minutes", "no project source or invitee");

      const skipAnnouncement = !!process.env.SH_SOURCE_DIRECT || !!process.env.SH_SKIP_ANNOUNCEMENT;
      const accA = skipAnnouncement ? undefined : await must("announcement: A access", () => A.announcements.access(projectId!, "project"), (x) => `canPublish=${x.canPublish}`);
      if (skipAnnouncement) log.push({ step: "announcement", result: "NOT REPEATED (verified in an earlier targeted run)" });
      else if (ok(accA) && accA.canPublish) {
        const pub = await must("announcement: A publishes (ack required)", () =>
          A.announcements.publish({ workspace: source, title: `${stamp} notice`, body: "Body", audience: { kind: "workspace", label: "", memberIds: [] }, pinDays: null, requireAck: true, scheduleAt: null, clientOpId: crypto.randomUUID() }),
        );
        if (ok(pub)) {
          announcementId = pub;
          await must("announcement: B (cold) sees and acknowledges", async () => {
            const fresh = createApiMessaging(b.client, userB);
            if (!(await fresh.announcements.list(projectId!, "project")).some((x) => x.id === pub)) throw new Error("not visible");
            await fresh.announcements.ack(pub);
          });
          await must("announcement: A totals", async () => (await A.announcements.list(projectId!, "project")).find((x) => x.id === pub)?.ack, (x) => (x ? `${x.done}/${x.total}` : "null"));
        } else skipped("announcement ack", "no announcement");
        await refused(
          "announcement: B cannot publish",
          () => B.announcements.publish({ workspace: source, title: "x", body: "x", audience: { kind: "workspace", label: "", memberIds: [] }, pinDays: null, requireAck: false, scheduleAt: null, clientOpId: crypto.randomUUID() }),
          ["forbidden", "invalid", "unavailable"],
        );
      } else skipped("announcement publish", "A cannot publish");

      const left = await must("revocation: B leaves the project", () => PB.members.leave(projectId!));
      if (left && meetingId)
        await must("revoked: project meeting (B)", async () => {
          try {
            const m = await createApiMessaging(b.client, userB).meetings.get(meetingId!);
            return m ? "still readable (meeting invitee)" : "not shown";
          } catch (error) {
            if (error instanceof MessagingError) return `refused ${error.code}`;
            throw error;
          }
        }, (x) => x);
    } finally {
      vi.unstubAllGlobals();
      const cleanup = async (step: string, run: () => Promise<unknown>) => must(`cleanup: ${step}`, run);
      if (announcementId)
        await cleanup("withdraw announcement", async () => {
          const versions = ((await rawA.request("get", "/api/v1/announcements/{id}/versions", { path: { id: announcementId }, query: { limit: 50 } })).data as { items: { id: string; state: string; revision: number }[] }).items;
          for (const v of versions.filter((x) => x.state === "PUBLISHED"))
            await rawA.request("post", "/api/v1/announcements/{id}/versions/{versionId}/withdraw", { path: { id: announcementId, versionId: v.id }, header: { "If-Match": `"${v.revision}"`, "Idempotency-Key": crypto.randomUUID() }, body: {} });
        });
      if (meetingId)
        await cleanup("cancel meeting", async () => {
          const m = (await rawA.request("get", "/api/v1/meetings/{id}", { path: { id: meetingId } })).data as { revision: number };
          await rawA.request("patch", "/api/v1/meetings/{id}", { path: { id: meetingId }, header: { "If-Match": `"${m.revision}"`, "Idempotency-Key": crypto.randomUUID() }, body: { state: "CANCELED" } });
        });
      if (projectId) await cleanup("archive project (recoverable)", () => PA.settings.archive(projectId!));
      a.end();
      b.end();
      const report = log.map((l) => `${l.step}: ${l.result}`).join("\n");
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, `--- targeted meeting / announcement run ---\n${new Date().toISOString()}\n${report}\n`, { flag: "a" });
      console.log(report);
    }
    expect(failures).toEqual([]);
  });
});
