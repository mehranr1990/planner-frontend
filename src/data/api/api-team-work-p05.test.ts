import { describe, expect, it } from "vitest";
import { typedAs } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-teams";
import { createApiTeamWork } from "./api-team-work-p05";
import { createApiTeamCheckins } from "./api-team-work-repositories";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* P05 Team completion adapter against in-memory fakes of its endpoints (no network). */

const TEAM = "t1";
const TASK = "k1";
const member = (id: string, actorId: string, displayName: string) => ({ id, actorId, displayName, role: "MEMBER", state: "ACTIVE", generation: 1 });
const task = (over: Record<string, unknown> = {}) => ({ id: TASK, title: "Write spec", status: "OPEN", priority: "LOW", revision: 4, deletedAt: null, completedAt: null, ...over });

type Handler = (call: FakeCall, parts: string[]) => Response | undefined;

function setup(handler?: Handler) {
  const state = { taskRevision: 4, scheduleRevision: 2, checklistRevision: 4 };
  const api = fakeApi((call, parts) => {
    const custom = handler?.(call, parts);
    if (custom) return custom;
    if (parts[2] === "memberships") return json({ items: [member("a1", "act1", "Sara")], nextCursor: null });
    if (call.method === "GET" && parts[2] === "tasks" && parts.length === 4) return json(task({ revision: state.taskRevision }));
    if (call.method === "GET" && parts[4] === "schedule") return json({ id: TASK, revision: state.scheduleRevision, plannedStartAt: null, dueAt: null, scheduledDate: "2026-11-20" });
    if (call.method === "GET" && parts[4] === "checklist") return json({ taskId: TASK, revision: state.checklistRevision, items: [], done: 0, total: 0 });
    if (parts[2] === "task-points") return json({ items: [{ taskId: "other", points: 5, revision: 3, updatedAt: "x" }], nextCursor: null });
    return err(404);
  });
  return { ...api, state, work: createApiTeamWork(typedAs<paths>(api.client)) };
}

describe("team work adapter · TM-1 task editing", () => {
  it("title / priority go through PATCH with the task revision and an idempotency key; priority null clears it", async () => {
    const t = setup((call) => (call.method === "PATCH" ? json(task({ title: "New", priority: "NONE" })) : undefined));
    await t.work.update(TEAM, TASK, { title: "  New  ", priority: null });
    const patch = t.calls.find((call) => call.method === "PATCH")!;
    expect(patch).toMatchObject({ path: `/teams/${TEAM}/tasks/${TASK}`, ifMatch: '"4"', body: { title: "New", priority: "NONE" } });
    expect(patch.key).toBeTruthy();
    await expect(t.work.update(TEAM, TASK, { title: "   " })).rejects.toMatchObject({ code: "invalid" });
  });

  it("a stale revision is re-read and sent once more, then reported as a conflict", async () => {
    let attempts = 0;
    const t = setup((call) => {
      if (call.method !== "PATCH") return undefined;
      attempts += 1;
      return err(409, "STALE_REVISION");
    });
    await expect(t.work.update(TEAM, TASK, { priority: "high" })).rejects.toMatchObject({ code: "conflict" });
    expect(attempts).toBe(2);
  });

  it("schedule keeps the server's scheduled date, writes start and due at the schedule revision and refuses an inverted window", async () => {
    const t = setup((call) => (call.method === "PUT" ? json({ id: TASK, revision: 3, plannedStartAt: null, dueAt: null, scheduledDate: "2026-11-20" }) : undefined));
    await t.work.setSchedule(TEAM, TASK, { start: "2026-11-18", due: "2026-11-25" });
    const put = t.calls.find((call) => call.method === "PUT")!;
    expect(put).toMatchObject({ path: `/teams/${TEAM}/tasks/${TASK}/schedule`, ifMatch: '"2"' });
    expect(put.body).toMatchObject({ scheduledDate: "2026-11-20" });
    expect(put.body.plannedStartAt).toEqual(expect.any(String));
    expect(put.body.dueAt).toEqual(expect.any(String));
    await expect(t.work.setSchedule(TEAM, TASK, { start: "2026-11-25", due: "2026-11-18" })).rejects.toMatchObject({ code: "invalid" });
    await t.work.setSchedule(TEAM, TASK, { start: null, due: null });
    expect(t.calls.filter((call) => call.method === "PUT").at(-1)!.body).toMatchObject({ plannedStartAt: null, dueAt: null });
  });

  it("estimate is hours → minutes at the task revision; blank clears it; out-of-range is refused before any request", async () => {
    const t = setup((call) => (call.method === "PUT" ? json({ task: task() }) : undefined));
    await t.work.setEstimate(TEAM, TASK, 1.5);
    expect(t.calls.find((call) => call.method === "PUT")).toMatchObject({ path: `/teams/${TEAM}/tasks/${TASK}/estimate`, ifMatch: '"4"', body: { estimatedMinutes: 90 } });
    await t.work.setEstimate(TEAM, TASK, null);
    expect(t.calls.filter((call) => call.method === "PUT").at(-1)!.body).toEqual({ estimatedMinutes: null });
    const before = t.calls.length;
    await expect(t.work.setEstimate(TEAM, TASK, -1)).rejects.toMatchObject({ code: "invalid" });
    expect(t.calls.length).toBe(before);
  });

  it("points: a task with no entry is written at revision 1; a whole number from 0 to 1000 only", async () => {
    const t = setup((call) => (call.method === "PUT" ? json({ taskId: TASK, points: 8, revision: 2, updatedAt: "x" }) : undefined));
    await t.work.setPoints(TEAM, TASK, 8);
    expect(t.calls.find((call) => call.method === "PUT")).toMatchObject({ path: `/teams/${TEAM}/tasks/${TASK}/points`, ifMatch: '"1"', body: { points: 8 } });
    await expect(t.work.setPoints(TEAM, TASK, 2.5)).rejects.toMatchObject({ code: "invalid" });
    await expect(t.work.setPoints(TEAM, TASK, 1001)).rejects.toMatchObject({ code: "invalid" });
  });

  it("checklist add / tick / remove use the task revision and return the server's state", async () => {
    const item = { id: "c1", title: "Draft", completed: false, position: 0 };
    const t = setup((call) => (call.method === "POST" ? json({ taskId: TASK, revision: 5, items: [item], done: 0, total: 1 }) : undefined));
    const added = await t.work.addChecklistItem(TEAM, TASK, "  Draft ");
    const post = t.calls.find((call) => call.method === "POST")!;
    expect(post).toMatchObject({ path: `/teams/${TEAM}/tasks/${TASK}/checklist`, ifMatch: '"4"', body: { kind: "ADD", title: "Draft" } });
    expect(added).toEqual({ items: [{ id: "c1", title: "Draft", completed: false }], done: 0, total: 1 });
    await t.work.setChecklistItem(TEAM, TASK, "c1", { completed: true });
    expect(t.calls.filter((call) => call.method === "POST").at(-1)!.body).toEqual({ kind: "UPDATE", id: "c1", completed: true });
    await t.work.removeChecklistItem(TEAM, TASK, "c1");
    expect(t.calls.filter((call) => call.method === "POST").at(-1)!.body).toEqual({ kind: "DELETE", id: "c1" });
    await expect(t.work.addChecklistItem(TEAM, TASK, "  ")).rejects.toMatchObject({ code: "invalid" });
  });

  it("dependencies: add is finish-to-start with a client id; retire uses the edge revision; a task cannot wait for itself", async () => {
    const edge = { id: "e1", predecessorId: "k0", successorId: TASK, kind: "FS", lagMinutes: 0, spaceId: "s", scopeId: "t1", revision: 6, retiredAt: null };
    const t = setup((call, parts) => {
      if (call.method === "GET" && parts[2] === "dependencies") return json({ revision: 1, edges: [edge] });
      if (call.method === "POST" && parts[2] === "dependencies" && parts.length === 3) return json(edge, 201);
      if (call.method === "POST" && parts[4] === "retire") return json({ ...edge, retiredAt: "2026-11-20T00:00:00.000Z" });
      return undefined;
    });
    await t.work.addNeed(TEAM, TASK, "k0");
    expect(t.calls.find((call) => call.method === "POST")).toMatchObject({ path: `/teams/${TEAM}/dependencies`, body: { predecessorId: "k0", successorId: TASK, kind: "FS", lagMinutes: 0 } });
    await t.work.retireNeed(TEAM, "e1");
    expect(t.calls.find((call) => call.path.endsWith("/retire"))).toMatchObject({ path: `/teams/${TEAM}/dependencies/e1/retire`, ifMatch: '"6"' });
    await expect(t.work.addNeed(TEAM, TASK, TASK)).rejects.toMatchObject({ code: "invalid" });
  });

  it("editing reads one pass: unit, dates as local days, points (null = not estimated), checklist, needs and the capabilities", async () => {
    const t = setup((call, parts) => {
      if (parts[2] === "access" && parts[3] === "me") return json({ accessId: "a1", role: "MEMBER", capabilities: ["task.update"] });
      if (parts[2] === "settings") return json({ planningMode: "SPRINTS", estimateUnit: "POINTS" });
      if (parts[2] === "dependencies") return json({ revision: 1, edges: [{ id: "e1", predecessorId: "k0", successorId: TASK, kind: "FS", lagMinutes: 0, spaceId: "s", scopeId: "t1", revision: 1, retiredAt: null }] });
      if (call.method === "GET" && parts[2] === "tasks" && parts.length === 3) return json({ items: [task({ id: "k0", title: "Design", status: "IN_PROGRESS" })], nextCursor: null });
      return undefined;
    });
    const editing = await t.work.editing(TEAM, TASK);
    expect(editing).toMatchObject({
      unit: "points",
      schedule: { start: null, due: null },
      points: null,
      checklist: { done: 0, total: 0 },
      needs: [{ id: "e1", taskId: "k0", title: "Design", status: "in-progress" }],
      can: { edit: true, dependencies: false },
    });
  });

  it("point capacity: reads the plan revision, writes it as If-Match and returns the server's figures (null stays null)", async () => {
    const figures = { capacityPoints: null, sourceBasis: "TEAM_OWNED_TASKS", planId: "p1", revision: 7, committedPoints: 5, unestimatedTasks: 1, remainingPoints: null };
    const t = setup((call, parts) => {
      if (parts[4] === "point-capacity") return call.method === "PUT" ? json({ ...figures, capacityPoints: 20, revision: 8, unestimatedTasks: 0, remainingPoints: 15 }) : json(figures);
      return undefined;
    });
    expect(await t.work.pointCapacity(TEAM, "p1")).toMatchObject({ capacityPoints: null, remainingPoints: null });
    const saved = await t.work.setPointCapacity(TEAM, "p1", 20);
    expect(t.calls.find((call) => call.method === "PUT")).toMatchObject({ path: `/teams/${TEAM}/plans/p1/point-capacity`, ifMatch: '"7"', body: { capacityPoints: 20 } });
    expect(saved).toEqual({ capacityPoints: 20, committedPoints: 5, unestimatedTasks: 0, remainingPoints: 15 });
    await expect(t.work.setPointCapacity(TEAM, "p1", -3)).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("team work adapter · TM-2 planning and interactions", () => {
  it("velocity keeps a sprint without evidence unknown (null), never 0", async () => {
    const t = setup((call, parts) =>
      parts[2] === "sprint-velocity"
        ? json({
            sourceBasis: "TEAM_OWNED_TASKS",
            basis: "RECORDED_CLOSED_SPRINT_EVIDENCE_NO_TIME_CONVERSION",
            items: [
              { planId: "p1", closedAt: "2026-11-10T00:00:00.000Z", completedPoints: 13, completedTasks: 4, unestimatedTasks: 1, state: "KNOWN", scopePolicy: "COMPLETED_IN_SPRINT_AND_PRESENT_AT_CLOSE" },
              { planId: "p0", closedAt: null, completedPoints: null, completedTasks: null, unestimatedTasks: null, state: "INSUFFICIENT_HISTORY", scopePolicy: "COMPLETED_IN_SPRINT_AND_PRESENT_AT_CLOSE" },
            ],
          })
        : undefined,
    );
    const rows = await t.work.velocity(TEAM);
    expect(rows[0]).toMatchObject({ known: true, completedPoints: 13, completedTasks: 4 });
    expect(rows[1]).toMatchObject({ known: false, completedPoints: null, completedTasks: null, unestimatedTasks: null });
  });

  it("plan history and recorded activity name the actor from the roster (actor id), newest first; an unknown actor has no name", async () => {
    const row = (id: string, at: string, actorId: string | null) => ({ id, actorId, at, action: "team.plan.capacity", resourceId: null, changedFields: ["capacityPoints"], detailsBasis: "RECORDED_METADATA_ONLY", observation: null });
    const t = setup((call, parts) => {
      if (parts[4] === "history") return json({ items: [row("h1", "2026-11-01T00:00:00.000Z", "act1"), row("h2", "2026-11-02T00:00:00.000Z", null)], nextCursor: null });
      if (parts[2] === "recorded-activity") return json({ items: [row("r1", "2026-11-01T00:00:00.000Z", "act1")], nextCursor: "next" });
      return undefined;
    });
    const history = await t.work.planHistory(TEAM, "p1");
    expect(history.map((entry) => [entry.id, entry.actor?.name ?? null])).toEqual([["h2", null], ["h1", "Sara"]]);
    const page = await t.work.recordedActivity(TEAM, { action: "team.plan.capacity" });
    expect(t.calls.find((call) => call.path.endsWith("/recorded-activity"))!.query).toMatchObject({ action: "team.plan.capacity" });
    expect(page).toMatchObject({ nextCursor: "next", items: [{ id: "r1", actor: { name: "Sara" }, changedFields: ["capacityPoints"] }] });
  });

  it("RSVP summary passes the occurrence key; occupancy sends an exclusive end and returns counts only", async () => {
    const t = setup((call, parts) => {
      if (parts[4] === "rsvp-summary") return json({ meetingId: "m1", recurrenceKey: "2026-11-20T10:00", accepted: 2, declined: 1, maybe: 0, pending: 3 });
      if (parts[3] === "occupancy") return json({ from: "2026-11-14", to: "2026-11-21", timezone: "Asia/Tehran", asOf: "x", basis: "UNION_OF_AUTHORIZED_ACTIVE_CALENDAR_OCCURRENCES", visibleEvents: 3, unknownIntervals: 1, occupiedMinutes: 180 });
      return undefined;
    });
    expect(await t.work.rsvpSummary(TEAM, "m1", "2026-11-20T10:00")).toEqual({ accepted: 2, declined: 1, maybe: 0, pending: 3 });
    expect(t.calls.find((call) => call.path.endsWith("/rsvp-summary"))!.query).toMatchObject({ recurrenceKey: "2026-11-20T10:00" });
    expect(await t.work.occupancy(TEAM, "2026-11-14", "2026-11-20")).toEqual({ from: "2026-11-14", to: "2026-11-20", visibleEvents: 3, occupiedMinutes: 180, unknownIntervals: 1 });
    expect(t.calls.find((call) => call.path.endsWith("/occupancy"))!.query).toMatchObject({ from: "2026-11-14", to: "2026-11-21" });
  });

  it("agenda uses the meeting revision; revoke uses the invitation revision; cancel-future uses the event revision and the occurrence key", async () => {
    const t = setup((call, parts) => {
      if (call.method === "GET" && parts[2] === "meetings" && parts.length === 4) return json({ id: "m1", revision: 3 });
      if (call.method === "PATCH" && parts[2] === "meetings") return json({ id: "m1", revision: 4 });
      if (call.method === "GET" && parts[4] === "invitations") return json({ items: [{ id: "i1", revision: 9, state: "PENDING" }], nextCursor: null });
      if (parts[6] === "revoke") return json({ id: "i1", state: "REVOKED", revision: 10 }, 201);
      if (call.method === "GET" && parts[2] === "calendar" && parts[3] === "events") return json({ id: "ev1", revision: 12 });
      if (parts[5] === "series") return json({ event: {} }, 201);
      return undefined;
    });
    await t.work.setAgenda(TEAM, "m1", "Item one\nItem two");
    expect(t.calls.find((call) => call.method === "PATCH")).toMatchObject({ path: `/teams/${TEAM}/meetings/m1`, ifMatch: '"3"', body: { agenda: "Item one\nItem two" } });
    await t.work.revokeInvitation(TEAM, "m1", "i1");
    expect(t.calls.find((call) => call.path.endsWith("/revoke"))).toMatchObject({ path: `/teams/${TEAM}/meetings/m1/invitations/i1/revoke`, ifMatch: '"9"' });
    await t.work.cancelFuture(TEAM, "ev1", "2026-11-20T10:00");
    const series = t.calls.find((call) => call.path.endsWith("/series"))!;
    expect(series).toMatchObject({ ifMatch: '"12"', body: { scope: "CANCEL_FUTURE", recurrenceKey: "2026-11-20T10:00" } });
    expect(series.key).toBeTruthy();
  });

  it("time-off edit keeps the request's own minutes per day, sends its revision and the id in the body", async () => {
    const row = { id: "o1", member: { accessId: "a1", generation: 1 }, startDate: "2026-11-20", endDate: "2026-11-21", minutesPerDay: 240, reason: "x", state: "PENDING", decisionNote: null, decidedAt: null, revision: 5, createdAt: "x", can: { decide: false, cancel: true } };
    const t = setup((call, parts) => {
      if (call.method === "GET" && parts[2] === "time-off") return json({ items: [row], nextCursor: null });
      if (call.method === "PATCH") return json({ ...row, revision: 6 });
      return undefined;
    });
    await t.work.editTimeOff(TEAM, "o1", { startDate: "2026-11-22", endDate: "2026-11-23", reason: "  Trip " });
    expect(t.calls.find((call) => call.method === "PATCH")).toMatchObject({ path: `/teams/${TEAM}/time-off/o1`, ifMatch: '"5"', body: { id: "o1", startDate: "2026-11-22", endDate: "2026-11-23", minutesPerDay: 240, reason: "Trip" } });
    await expect(t.work.editTimeOff(TEAM, "o1", { startDate: "2026-11-23", endDate: "2026-11-22", reason: null })).rejects.toMatchObject({ code: "invalid" });
  });

  it("export returns the server's snapshot as JSON text for saving", async () => {
    const snapshot = { teamId: TEAM, title: "Design", generatedAt: "2026-11-20T10:00:00.000Z", members: [], tasks: [], plans: [], goals: [] };
    const t = setup((call) => (call.method === "POST" ? json(snapshot) : undefined));
    const file = await t.work.exportTeam(TEAM);
    expect(file).toMatchObject({ filename: "team-export-2026-11-20.json", mimeType: "application/json" });
    expect(JSON.parse(file.content)).toEqual(snapshot);
  });
});

describe("check-in periods follow the team's own window", () => {
  const settings = (schedule: unknown) => json({ planningMode: "WEEKLY", estimateUnit: "HOURS", checkinsEnabled: true, statusEnabled: false, checkinSchedule: schedule, revision: 1 });
  const checkin = (period: string, schedule: unknown) => json({ period, status: "OPEN", closesAt: "2026-12-30T20:00:00.000Z", schedule, replies: [], notYet: [], mine: { state: "MISSING", reply: null }, can: { reply: true, comment: true, remind: true } });
  const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

  for (const opensDay of [0, 2, 4, 6]) {
    it(`a weekly window opening on weekday ${opensDay} reads, replies and reminds on that opening day (never a fixed Saturday)`, async () => {
      const schedule = { cadence: "WEEKLY", opensDay, opensTime: "09:00", closesDay: (opensDay + 2) % 7, closesTime: "17:00", timezone: "Asia/Tehran" };
      const api = fakeApi((call, parts) => {
        if (parts[2] === "settings") return settings(schedule);
        if (parts[2] === "access") return json({ accessId: "a1", role: "OWNER", capabilities: ["work.manage", "task.create"] });
        if (parts[2] === "memberships") return json({ items: [member("a1", "act1", "Sara")], nextCursor: null });
        if (parts[2] === "checkins" && call.method === "GET") return checkin(parts[3]!, schedule);
        if (parts[2] === "checkins" && parts[4] === "remind") return json({ delivered: 1 }, 201);
        if (parts[2] === "checkins" && parts[4] === "reply") return json({ id: "r1" });
        return err(404);
      });
      const checkins = createApiTeamCheckins(typedAs<paths>(api.client));
      const week = await checkins.week(TEAM);
      expect(weekday(week.week)).toBe(opensDay);
      expect(week.previous.every((entry) => weekday(entry.week) === opensDay)).toBe(true);
      expect(week.schedule).toMatchObject({ opensDay });
      const earlier = week.previous[0]!.week;
      await checkins.week(TEAM, earlier);
      expect(api.calls.filter((call) => call.method === "GET" && call.path.includes("/checkins/")).at(-1)!.path).toBe(`/teams/${TEAM}/checkins/${earlier}`);
      await checkins.remind(TEAM, week.week);
      expect(api.calls.find((call) => call.path.endsWith("/remind"))!.path).toBe(`/teams/${TEAM}/checkins/${week.week}/remind`);
    });
  }

  it("a daily window uses today as its period", async () => {
    const schedule = { cadence: "DAILY", opensTime: "09:00", closesTime: "17:00", timezone: "Asia/Tehran" };
    const api = fakeApi((call, parts) => {
      if (parts[2] === "settings") return settings(schedule);
      if (parts[2] === "access") return json({ accessId: "a1", role: "OWNER", capabilities: [] });
      if (parts[2] === "memberships") return json({ items: [member("a1", "act1", "Sara")], nextCursor: null });
      if (parts[2] === "checkins") return checkin(parts[3]!, schedule);
      return err(404);
    });
    const week = await createApiTeamCheckins(typedAs<paths>(api.client)).week(TEAM);
    expect(week.week).toBe(week.current.week);
    expect(week.previous[0]!.week < week.week).toBe(true);
  });
});
