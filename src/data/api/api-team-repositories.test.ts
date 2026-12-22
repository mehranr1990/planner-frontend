import { describe, expect, it } from "vitest";
import { createApiTeamRepositories, teamCapabilitiesOf } from "./api-team-repositories";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* Contract fakes for the Teams subset of the 864-op contract (access/me + member display names, T-M2 handover list). */

const T = "t1";
const team = (state = "ACTIVE") => ({ id: T, spaceId: T, scopeId: T, title: "Design Team", description: null, revision: 6, state, createdByActorId: "a0", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", association: { kind: "INDEPENDENT" } });
const member = (id: string, role: string | null, displayName: string | null, state = "ACTIVE", revision = 2) => ({ id, spaceId: T, scopeId: T, actorId: `a-${id}`, memberRole: role === "OWNER" ? null : role, role, state, generation: 1, revision, displayName });
const ROSTER = [member("m1", "OWNER", "Mehran Raeeszade"), member("m2", "LEAD", "Sara Karimi"), member("m3", "MEMBER", null), member("m4", "MEMBER", "Gone", "LEFT")];
const ME = { accessId: "m1", actorId: "a-m1", role: "OWNER", generation: 1, capabilities: ["task.read", "membership.admin", "membership.manager", "membership.member", "custody.archive", "custody.handover"] };

function teamApi(extra: (call: FakeCall, parts: string[]) => Response | null = () => null) {
  return fakeApi((call, parts) => {
    const answer = extra(call, parts);
    if (answer) return answer;
    if (call.method !== "GET") return err(500);
    if (parts.length === 1) return json({ items: [team(), { ...team("CLOSED"), id: "t2" }], nextCursor: null });
    if (parts[1] !== T) return err(404);
    if (parts.length === 2) return json(team(), 200, '"team-6"');
    if (parts[2] === "access") return json(ME);
    if (parts[2] === "memberships") return json({ items: ROSTER, nextCursor: null });
    if (parts[2] === "member-profiles") return json({ items: [{ member: { accessId: "m2", generation: 1 }, jobTitle: "Designer", revision: 1 }], nextCursor: null });
    if (parts[2] === "tasks")
      return json({ items: [{ status: "OPEN", deletedAt: null }, { status: "IN_PROGRESS", deletedAt: null }, { status: "DONE", deletedAt: null }, { status: "OPEN", deletedAt: "x" }], nextCursor: null });
    if (parts[2] === "projects") return json({ items: [{ link: { teamId: T, projectId: "p1", revision: 3, active: true }, project: {} }], nextCursor: null });
    return err(404);
  });
}

describe("live Teams repositories", () => {
  it("directory and access gate: role, names, counts and capabilities from the API (closed teams hidden)", async () => {
    const api = teamApi();
    const { teams } = createApiTeamRepositories(api.client);
    const directory = await teams.listAccessible();
    expect(directory.teams.map((entry) => entry.id)).toEqual([T]);
    expect(directory.teams[0]).toMatchObject({
      name: "Design Team",
      role: "owner",
      lifecycle: "active",
      memberCount: 3,
      lead: { id: "m2", name: "Sara Karimi", initials: "SK" },
      openTasks: 2,
      projectCount: 1,
      forYou: 0,
    });
    // A member without a display name stays blank (never invented).
    expect(directory.teams[0].members[2]).toEqual({ id: "m3", name: "", initials: "" });
    const access = await teams.access(T);
    expect(access.status).toBe("ok");
    if (access.status !== "ok") return;
    // Capabilities follow the backend grants: membership.admin → invite; no task.create → no task creation; check-ins off without settings.
    expect(access.capabilities).toMatchObject({ archive: true, restore: false, ownTeam: true, invite: true, inviteAdmin: true, inviteLead: true, createTask: false, setOwnStatus: false });
    expect(access.capabilities.modules).toMatchObject({ overview: true, people: true, calendar: true, settings: true, work: true, files: true, goals: true, planning: true, checkins: false });
    await expect(teams.access("other")).resolves.toEqual({ status: "not-available" });
    expect(api.writes()).toEqual([]);
  });

  it("access carries the team's own planning mode (sprint teams reach the Sprint screen); no setting reads as weekly", async () => {
    const sprints = createApiTeamRepositories(teamApi((call, parts) => (parts[2] === "settings" && call.method === "GET" ? json({ planningMode: "SPRINTS", estimateUnit: "POINTS", checkinsEnabled: false, statusEnabled: false, revision: 1 }) : null)).client);
    const answer = await sprints.teams.access(T);
    expect(answer.status === "ok" && answer.team.planningMode).toBe("sprints");
    const weekly = createApiTeamRepositories(teamApi().client);
    const plain = await weekly.teams.access(T);
    expect(plain.status === "ok" && plain.team.planningMode).toBe("weekly");
  });

  it("members: rows with per-row rights; role change and removal PATCH the membership with its revision", async () => {
    const api = teamApi((call) => (call.method === "PATCH" ? json({ ...member("m3", call.body.memberRole as string, null, call.body.state as string), revision: 3 }) : null));
    const { teamMembers } = createApiTeamRepositories(api.client);
    const rows = await teamMembers.list(T);
    expect(rows.map((row) => [row.person.id, row.role, row.can.changeRole, row.can.remove])).toEqual([
      ["m1", "owner", false, false],
      ["m2", "lead", true, true],
      ["m3", "member", true, true],
    ]);
    await teamMembers.setRole(T, "m3", "lead");
    await teamMembers.remove(T, "m3");
    expect(api.calls.filter((call) => call.method === "PATCH").map((call) => [call.path, call.ifMatch, call.body])).toEqual([
      [`/teams/${T}/memberships/m3`, '"2"', { state: "ACTIVE", memberRole: "LEAD" }],
      [`/teams/${T}/memberships/m3`, '"2"', { state: "REVOKED", memberRole: "MEMBER" }],
    ]);
  });

  it("revokes a sent invitation with its revision; an invitation not in my recipient list has no proof to fetch", async () => {
    const api = teamApi((call, parts) => {
      if (call.method === "GET" && parts[2] === "invitations") return json({ id: "i1", spaceId: T, scopeId: T, kind: "MEMBERSHIP", memberRole: "MEMBER", state: "PENDING", revision: 4, expiresAt: "2026-12-01T00:00:00Z", acceptedAccessId: null });
      if (call.method === "POST") return json({ id: "i1", revision: 5 }, 201);
      return null;
    });
    const repos = createApiTeamRepositories(api.client);
    await repos.teamMembers.cancelInvite(T, "i1");
    expect(api.writes()).toEqual([`POST /teams/${T}/invitations/i1/revoke`]);
    expect(api.calls.at(-1)!.ifMatch).toBe('"4"');
    await expect(repos.teamInvitations.accept("i1")).rejects.toMatchObject({ code: "not-found" });
  });

  it("sent invitations: PENDING rows with the authorized email (withheld → blank); resend with If-Match + Idempotency-Key", async () => {
    let sentAt = "2026-11-10T08:00:00Z";
    const row = (id: string, email: string | null, revision: number) => ({ id, spaceId: T, scopeId: T, kind: "MEMBERSHIP", memberRole: "LEAD", state: "PENDING", revision, expiresAt: "2026-11-20T00:00:00Z", acceptedAccessId: null, recipientEmail: email, createdAt: "2026-11-10T08:00:00Z", sentAt });
    const api = teamApi((call, parts) => {
      if (parts[2] === "sent-invitations") return json({ items: [row("i1", "sara@example.com", 4), row("i2", null, 1)], nextCursor: null });
      if (call.method === "POST" && parts[4] === "resend") {
        sentAt = "2026-11-17T09:00:00Z";
        return json({ ...row("i1", null, 5), recipientEmail: undefined });
      }
      return null;
    });
    const repos = createApiTeamRepositories(api.client);
    const pending = await repos.teamMembers.invitations(T);
    expect(api.calls[0]!.query).toMatchObject({ state: "PENDING", limit: "100" });
    expect(pending).toEqual([
      { id: "i1", email: "sara@example.com", role: "lead", sentAt: "2026-11-10T08:00:00Z", expiresAt: "2026-11-20T00:00:00Z" },
      { id: "i2", email: "", role: "lead", sentAt: "2026-11-10T08:00:00Z", expiresAt: "2026-11-20T00:00:00Z" },
    ]);
    const resent = await repos.teamMembers.resendInvite(T, "i1");
    const post = api.calls.find((call) => call.method === "POST")!;
    expect(post.path).toBe(`/teams/${T}/invitations/i1/resend`);
    expect(post.ifMatch).toBe('"4"');
    expect(post.key).toBeTruthy();
    expect(post.body).toEqual({});
    // The new offer time comes from a fresh read, never from the client clock.
    expect(resent.sentAt).toBe("2026-11-17T09:00:00Z");
  });

  it("weekly capacity: no template = UNKNOWN; save splits hours over the chosen days (others 0) with If-Match", async () => {
    let template: { timezone: string; effectiveFrom: string; weekdays: (number | null)[] } | null = null;
    const api = teamApi((call, parts) => {
      if (parts[4] !== "weekly-capacity") return null;
      if (call.method === "PUT") {
        template = call.body as typeof template;
        return json({ member: { accessId: "m2", generation: 1 }, template, revision: 2 });
      }
      return json({ member: { accessId: "m2", generation: 1 }, template, revision: 1 });
    });
    const repos = createApiTeamRepositories(api.client);
    await expect(repos.teamCapacity.get(T, "m2")).resolves.toEqual({ personId: "m2", hours: null, days: [] });
    // 10 h over Sat, Sun, Mon = 200 + 200 + 200 minutes.
    const saved = await repos.teamCapacity.set(T, "m2", { hours: 10, days: [6, 0, 1] });
    const put = api.calls.find((call) => call.method === "PUT")!;
    expect(put.ifMatch).toBe('"1"');
    expect((put.body as { weekdays: number[] }).weekdays).toEqual([200, 200, 0, 0, 0, 0, 200]);
    expect(saved).toEqual({ personId: "m2", hours: 10, days: [0, 1, 6] });
    // More than 24 h on one day is refused before a request.
    await expect(repos.teamCapacity.set(T, "m2", { hours: 30, days: [6] })).rejects.toMatchObject({ code: "invalid" });
    expect(api.writes()).toHaveLength(1);
  });

  it("link requests: pending LINK rows, request with the association revision, approve the remembered request", async () => {
    const association = (request: { id: string; state: string } | null, revision = 1) => ({
      teamId: T,
      projectId: "p9",
      revision,
      active: false,
      request: request && { ...request, action: "LINK", requestedAt: "2026-11-16T10:00:00Z", reviewedAt: null },
      implications: { grantsProjectMembership: false, changesCustody: false, changesRetention: false },
    });
    const api = teamApi((call, parts) => {
      if (parts[2] === "project-association-requests") return json({ items: [association({ id: "r1", state: "PENDING" }, 2), association({ id: "r0", state: "REJECTED" })], nextCursor: null });
      if (parts[4] === "association-request" && parts.length === 5) return json(association(call.path.includes("p9") ? { id: "r1", state: "PENDING" } : null, 2));
      if (call.method === "POST" && parts[4] === "association-requests") return json(association({ id: "r2", state: "PENDING" }, 2), 201);
      if (call.method === "POST" && parts[5] === "decision") return json(association({ id: "r1", state: "APPROVED" }, 3));
      return null;
    });
    const repos = createApiTeamRepositories(api.client);
    const requests = await repos.projectAssociations.requests(T);
    // The project name comes from my Projects directory (unreadable here → blank, never invented).
    expect(requests).toEqual([{ id: "r1", projectId: "p9", projectName: "", requestedAt: "2026-11-16T10:00:00Z", requestedBy: null }]);
    await expect(repos.projectAssociations.request(T, "p9")).rejects.toMatchObject({ code: "conflict" });
    await repos.projectAssociations.approve("r1");
    const decision = api.calls.find((call) => call.path.endsWith("/decision"))!;
    expect(decision.ifMatch).toBe('"2"');
    expect(decision.body).toEqual({ decision: "APPROVE" });
    expect(api.writes()).toEqual([`POST /teams/${T}/projects/p9/association-request/decision`]);
    // A project without a link or request: POST {LINK} with the current revision and a fresh key.
    await expect(repos.projectAssociations.request(T, "p8")).resolves.toMatchObject({ id: "r2", requestedBy: null });
    const post = api.calls.find((call) => call.path.endsWith("/p8/association-requests"))!;
    expect(post.ifMatch).toBe('"2"');
    expect(post.key).toBeTruthy();
    expect(post.body).toMatchObject({ action: "LINK" });
  });

  it("calendar: active events of the range (to inclusive), task blocks and cancelled items left out", async () => {
    const api = teamApi((call, parts) =>
      parts[2] === "calendar"
        ? json({
            from: call.query.from,
            to: call.query.to,
            timezone: "UTC",
            items: [
              { identity: "e1", kind: "EVENT", status: "ACTIVE", title: "Retro", schedule: { kind: "ALL_DAY", timezone: "UTC", startDate: "2026-11-14", endDate: "2026-11-15" } },
              { identity: "e2", kind: "EVENT", status: "CANCELED", title: "Old", schedule: { kind: "ALL_DAY", timezone: "UTC", startDate: "2026-11-14", endDate: "2026-11-15" } },
              { identity: "b1", kind: "TIME_BLOCK", status: "ACTIVE", title: "Block", schedule: { kind: "ALL_DAY", timezone: "UTC", startDate: "2026-11-14", endDate: "2026-11-15" } },
            ],
            nextCursor: null,
          })
        : null,
    );
    const events = await createApiTeamRepositories(api.client).teamCalendar.range(T, "2026-11-14", "2026-11-20");
    expect(events).toEqual([{ id: "e1", title: "Retro", kind: "meeting", day: "2026-11-14", time: null }]);
    expect(api.calls.at(-1)!.query).toMatchObject({ from: "2026-11-14", to: "2026-11-21" });
  });

  it("archive, deletion request (typed name first), handover request and project unlink", async () => {
    const api = teamApi((call) => {
      if (call.method === "POST" && call.path.endsWith("ownership-handovers"))
        return json({ id: "h1", spaceId: T, scopeId: T, fromAccessId: "m1", toAccessId: "m2", state: "PENDING", revision: 1, expiresAt: "x", expectedCustodyRevision: 1, acceptedAt: null }, 201);
      if (call.method === "POST") return json({ id: "j1", teamId: T, revision: 7 });
      if (call.method === "DELETE") return json(null, 204);
      return null;
    });
    const { teamSettings, projectAssociations } = createApiTeamRepositories(api.client);
    await teamSettings.archive(T);
    await expect(teamSettings.remove(T, { name: "Other", password: "pw" })).rejects.toMatchObject({ code: "invalid" });
    await teamSettings.remove(T, { name: " Design Team ", password: "pw" });
    await expect(teamSettings.requestTransfer(T, "m2")).resolves.toEqual({ successor: { id: "m2", name: "Sara Karimi", initials: "SK" }, accepted: false });
    await projectAssociations.unlink(T, "p1");
    expect(api.calls.filter((call) => call.method !== "GET").map((call) => [call.method, call.path, call.ifMatch, call.body])).toEqual([
      ["POST", `/teams/${T}/archive`, '"team-6"', {}],
      ["POST", `/teams/${T}/delete`, '"team-6"', { password: "pw" }],
      ["POST", `/teams/${T}/ownership-handovers`, null, { successorAccessId: "m2" }],
      ["DELETE", `/teams/${T}/projects/p1`, '"3"', {}],
    ]);
    expect(api.calls.find((call) => call.path.endsWith("ownership-handovers"))!.key).toBeTruthy();
  });

  it("T-M2: the current transfer is the unexpired PENDING handover from the Owner list; cancel revokes it with If-Match", async () => {
    const handover = (id: string, state: string, expiresAt: string, toAccessId = "m2") => ({ id, spaceId: T, scopeId: T, fromAccessId: "m1", toAccessId, state, revision: 4, expiresAt, expectedCustodyRevision: 1, acceptedAt: null });
    const future = new Date(Date.now() + 86_400_000).toISOString();
    let items = [handover("h0", "DECLINED", future), handover("h1", "PENDING", "2020-01-01T00:00:00Z", "m3"), handover("h2", "PENDING", future)];
    const api = teamApi((call, parts) => {
      if (parts[2] !== "ownership-handovers") return null;
      if (call.method === "GET") return json({ items, nextCursor: null });
      return json(handover("h2", "REVOKED", future), 201);
    });
    const { teamSettings } = createApiTeamRepositories(api.client);
    await expect(teamSettings.transfer(T)).resolves.toEqual({ successor: { id: "m2", name: "Sara Karimi", initials: "SK" }, accepted: false });
    await teamSettings.cancelTransfer(T);
    expect(api.calls.filter((call) => call.method !== "GET").map((call) => [call.method, call.path, call.ifMatch])).toEqual([["POST", `/teams/${T}/ownership-handovers/h2/revoke`, '"4"']]);
    items = [];
    await expect(teamSettings.transfer(T)).resolves.toBeNull();
    await expect(teamSettings.confirmTransfer(T, "pw")).rejects.toMatchObject({ code: "unsupported" });
  });

  it("refuses unsupported modules without a request (never mock data)", async () => {
    const api = fakeApi(() => err(500));
    const repos = createApiTeamRepositories(api.client);
    await expect(repos.teamTasks.addComment("k1", "x")).rejects.toMatchObject({ code: "unsupported" });
    await expect(repos.teamMembers.move(T, "m1", "t2")).rejects.toMatchObject({ code: "unsupported" });
    expect(api.calls).toEqual([]);
  });
});

describe("teamCapabilitiesOf · TM-06 Create / Link project", () => {
  const apiTeam = team() as unknown as Parameters<typeof teamCapabilitiesOf>[1];
  const me = (capabilities: string[]) => ({ ...ME, capabilities }) as unknown as Parameters<typeof teamCapabilitiesOf>[0];

  it("offers New team project and Link project only with the team's settings.manage on an active team", () => {
    expect(teamCapabilitiesOf(me(["task.read", "settings.manage"]), apiTeam)).toMatchObject({ createProject: true, linkProjects: true });
    expect(teamCapabilitiesOf(me(["task.read", "work.manage"]), apiTeam)).toMatchObject({ createProject: false, linkProjects: false });
    const archived = { ...team("ARCHIVED") } as unknown as Parameters<typeof teamCapabilitiesOf>[1];
    expect(teamCapabilitiesOf(me(["task.read", "settings.manage"]), archived)).toMatchObject({ createProject: false, linkProjects: false });
  });

  it("TW-02 / TW-04: a Lead invites Members and Viewers (not Leads or Admins) and opens Settings for Planning only", () => {
    const lead = { ...ME, role: "LEAD", capabilities: ["task.read", "task.create", "work.manage", "goal.manage", "membership.member", "membership.leave"] } as unknown as Parameters<typeof teamCapabilitiesOf>[0];
    expect(teamCapabilitiesOf(lead, apiTeam)).toMatchObject({ invite: true, inviteLead: false, inviteAdmin: false, editPlanning: true, editGeneral: false, archive: false, ownTeam: false });
    expect(teamCapabilitiesOf(lead, apiTeam).modules.settings).toBe(true);
    const plain = { ...ME, role: "MEMBER", capabilities: ["task.read", "task.create", "membership.leave"] } as unknown as Parameters<typeof teamCapabilitiesOf>[0];
    expect(teamCapabilitiesOf(plain, apiTeam)).toMatchObject({ invite: false, inviteLead: false, linkProjects: false, editPlanning: false });
    expect(teamCapabilitiesOf(plain, apiTeam).modules.settings).toBe(false);
  });
});

describe("TW-03 leave team", () => {
  const asMember = (extra: (call: FakeCall, parts: string[]) => Response | null = () => null) =>
    fakeApi((call, parts) => {
      const answer = extra(call, parts);
      if (answer) return answer;
      if (parts[2] === "access") return json({ ...ME, accessId: "m3", actorId: "a-m3", role: "MEMBER", capabilities: ["task.read", "membership.leave"] });
      if (parts[2] === "memberships") return json({ items: ROSTER, nextCursor: null });
      if (parts[2] === "member-profiles") return json({ items: [], nextCursor: null });
      return err(404);
    });

  it("only my own non-Owner row can leave; leave posts with my membership revision", async () => {
    const api = asMember((call) => (call.method === "POST" ? json({ id: "m3", revision: 3 }, 201) : null));
    const { teamMembers } = createApiTeamRepositories(api.client);
    const rows = await teamMembers.list(T);
    expect(rows.map((row) => [row.person.id, row.can.leave, row.can.remove])).toEqual([
      ["m1", false, false],
      ["m2", false, false],
      ["m3", true, false],
    ]);
    await teamMembers.leave(T);
    expect(api.calls.filter((call) => call.method !== "GET").map((call) => [call.method, call.path, call.ifMatch])).toEqual([["POST", `/teams/${T}/leave`, '"2"']]);
  });

  it("the Owner is refused without a request (ownership changes by transfer)", async () => {
    const api = teamApi();
    const { teamMembers } = createApiTeamRepositories(api.client);
    await expect(teamMembers.leave(T)).rejects.toMatchObject({ code: "invalid" });
    expect(api.writes()).toEqual([]);
  });
});
