import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { typedAs } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-teams";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { createApiProjectRepositories } from "./api-project-repositories";
import { createApiTeamRepositories } from "./api-team-repositories";
import { liveConfigured, liveSession } from "./live-support";

/*
 * P05 · Team completion, end to end against a LOCAL Backend with an isolated synthetic database, through the same
 * adapters the screens use. Three synthetic accounts: Olga (team Owner), Mia (Member), Vic (Viewer).
 *   API_LIVE_ORIGIN API_LIVE_TRUSTED_ORIGIN API_LIVE_EMAIL API_LIVE_PASSWORD API_LIVE_MAIL_SINK
 * Every step is recorded and the run continues; refusals are steps that must be refused.
 */

type Outcome = "PASS" | "FAIL";
const results: { op: string; outcome: Outcome; note: string }[] = [];
async function step(op: string, run: () => Promise<string | void>) {
  try {
    results.push({ op, outcome: "PASS", note: (await run()) ?? "" });
  } catch (error) {
    const e = error as { code?: string; status?: number; message?: string };
    results.push({ op, outcome: "FAIL", note: `${e.code ?? e.status ?? ""} ${e.message ?? String(error)}`.trim() });
  }
}
/** A call the role must not be allowed to make. */
async function refused(op: string, run: () => Promise<unknown>, codes: readonly string[] = ["forbidden", "not-found"]) {
  await step(op, async () => {
    try {
      await run();
    } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      if (!codes.includes(code)) throw error;
      return `refused (${code})`;
    }
    throw new Error("was allowed");
  });
}
afterAll(async () => {
  const report = "P05 TEAM LIVE RESULTS\n" + results.map((r) => `${r.outcome.padEnd(5)} ${r.op}${r.note ? " — " + r.note : ""}`).join("\n");
  if (process.env.LIVE_REPORT) (await import("node:fs")).writeFileSync(process.env.LIVE_REPORT, report + "\n");
  console.log(report);
});

const origin = process.env.API_LIVE_ORIGIN!;
const trusted = process.env.API_LIVE_TRUSTED_ORIGIN!;
const sink = process.env.API_LIVE_MAIL_SINK;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const PASSWORD = "Synthetic-Pass-2026!";

async function register(email: string, name: string) {
  const headers = { "Content-Type": "application/json", Origin: trusted };
  let up: Response;
  for (let attempt = 0; ; attempt += 1) {
    up = await fetch(`${origin}/api/v1/auth/sign-up/email`, { method: "POST", headers, body: JSON.stringify({ name, email, password: PASSWORD, callbackURL: `${trusted}/verify-email` }) });
    if (up.status !== 429 || attempt > 4) break;
    await sleep((Number(up.headers.get("Retry-After")) || 10) * 1000 + 500);
  }
  if (up.status >= 300) throw new Error("sign-up " + up.status);
  await sleep(400);
  const files = readdirSync(sink!).map((file) => join(sink!, file)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  const mail = files.map((file) => JSON.parse(readFileSync(file, "utf8")) as { to: string; url?: string; kind: string }).find((item) => item.to === email && item.kind === "verify-email");
  if (!mail?.url) throw new Error("no verification mail");
  const response = await fetch(mail.url, { redirect: "manual", headers: { Origin: trusted } });
  if (response.status >= 400) throw new Error("verify " + response.status);
}

describe.skipIf(!liveConfigured || !sink)("P05 Team completion (live, local)", () => {
  it("TM-1 task editing, TM-2 planning and interactions, TM-3 manual reminders, with authorized and unauthorized roles", async () => {
    const stamp = Date.now().toString(36);
    const emails = { owner: `p05-olga-${stamp}@example.test`, member: `p05-mia-${stamp}@example.test`, viewer: `p05-vic-${stamp}@example.test` };
    await register(emails.owner, "Olga Owner");
    await register(emails.member, "Mia Member");
    await register(emails.viewer, "Vic Viewer");
    const session = async (email: string) => {
      await sleep(11_000);
      return liveSession({ email, password: PASSWORD });
    };
    const owner = await session(emails.owner);
    const member = await session(emails.member);
    const viewer = await session(emails.viewer);
    const A = createApiTeamRepositories(owner.client);
    const B = createApiTeamRepositories(member.client);
    const C = createApiTeamRepositories(viewer.client);
    const api = typedAs<paths>(owner.client);
    const today = owner.today;
    const tomorrow = addDaysToDay(today, 1);
    let teamId = "";
    let mia = "";
    let ownTask = "";
    let otherTask = "";
    let predecessor = "";
    let sprintId = "";
    let meetingId = "";
    let viewerInvitation = "";

    await step("setup: a sprint team with points, three members of three roles", async () => {
      teamId = (await A.teams.create({ name: `P05 ${stamp}`, planningMode: "sprints" })).id;
      const settings = await A.teamSettings.get(teamId);
      await A.teamSettings.update(teamId, { estimateUnit: "points" }, settings.revision);
      for (const [client, repos, email, role] of [[member.client, B, emails.member, "member"], [viewer.client, C, emails.viewer, "viewer"]] as const) {
        void client;
        const before = new Set((await repos.teamInvitations.listMine()).map((entry) => entry.id));
        await A.teamInvitations.send(teamId, { emails: [email], role });
        const offer = (await repos.teamInvitations.listMine()).find((entry) => !before.has(entry.id));
        if (!offer) throw new Error("no offer for " + role);
        await repos.teamInvitations.accept(offer.id);
      }
      const rows = await A.teamMembers.list(teamId);
      mia = rows.find((row) => row.person.name === "Mia Member")!.person.id;
      expect(rows.map((row) => row.role).sort()).toEqual(["member", "owner", "viewer"]);
      return `team ${teamId.slice(0, 8)}, estimate unit points`;
    });

    await step("setup: three tasks (one assigned to Mia and accepted), a sprint", async () => {
      predecessor = (await A.teamTasks.create(teamId, { title: "Predecessor", planned: false })).id;
      otherTask = (await A.teamTasks.create(teamId, { title: "Olga's task", planned: false })).id;
      ownTask = (await A.teamTasks.create(teamId, { title: "Mia's task", assigneeId: mia, planned: false })).id;
      const mine = (await B.teamTasks.list(teamId, { includeProjects: false })).find((task) => task.id === ownTask)!;
      await B.teamTasks.accept(ownTask, mine.revision);
      await A.teamSprints.start(teamId, { goal: "Ship P05" });
      sprintId = (await A.teamSprints.current(teamId)).sprint!.id;
    });

    // ── TM-1 ───────────────────────────────────────────────────────────
    await step("TM-1 owner edits title and priority (PATCH tasks), dates (GET+PUT schedule), estimate, points", async () => {
      await A.teamWork.update(teamId, otherTask, { title: "Olga's task (renamed)", priority: "urgent" });
      await A.teamWork.setSchedule(teamId, otherTask, { start: today, due: addDaysToDay(today, 5) });
      await A.teamWork.setEstimate(teamId, otherTask, 2.5);
      await A.teamWork.setPoints(teamId, otherTask, 8);
      const task = (await A.teamTasks.list(teamId, { includeProjects: false })).find((entry) => entry.id === otherTask)!;
      expect(task).toMatchObject({ title: "Olga's task (renamed)", priority: "urgent", due: addDaysToDay(today, 5), estimateHours: 2.5 });
      const editing = await A.teamWork.editing(teamId, otherTask);
      expect(editing).toMatchObject({ unit: "points", points: 8, schedule: { start: today, due: addDaysToDay(today, 5) }, can: { edit: true, dependencies: true } });
      await A.teamWork.setPoints(teamId, otherTask, null);
      expect((await A.teamWork.editing(teamId, otherTask)).points).toBeNull();
      await A.teamWork.setPoints(teamId, otherTask, 3);
    });
    await step("TM-1 checklist: add, tick, remove (task revision as If-Match)", async () => {
      const added = await A.teamWork.addChecklistItem(teamId, otherTask, "Outline");
      expect(added.total).toBe(1);
      const ticked = await A.teamWork.setChecklistItem(teamId, otherTask, added.items[0]!.id, { completed: true });
      expect(ticked.done).toBe(1);
      expect((await A.teamTasks.list(teamId, { includeProjects: false })).find((entry) => entry.id === otherTask)!.progress).toBe(100);
      const removed = await A.teamWork.removeChecklistItem(teamId, otherTask, added.items[0]!.id);
      expect(removed.total).toBe(0);
    });
    await step("TM-1 dependency: create (Needs), shown on the task, retire", async () => {
      await A.teamWork.addNeed(teamId, otherTask, predecessor);
      const editing = await A.teamWork.editing(teamId, otherTask);
      expect(editing.needs).toHaveLength(1);
      expect(editing.needs[0]).toMatchObject({ taskId: predecessor, title: "Predecessor" });
      expect((await A.teamTasks.list(teamId, { includeProjects: false })).find((entry) => entry.id === otherTask)!.blockedBy).toEqual([predecessor]);
      await A.teamWork.retireNeed(teamId, editing.needs[0]!.id);
      expect((await A.teamWork.editing(teamId, otherTask)).needs).toHaveLength(0);
    });
    await step("TM-1 Member edits own accepted task", async () => {
      await B.teamWork.update(teamId, ownTask, { priority: "high" });
      await B.teamWork.setPoints(teamId, ownTask, 5);
      await B.teamWork.setEstimate(teamId, ownTask, 1);
      await B.teamWork.addChecklistItem(teamId, ownTask, "Mia's item");
      const editing = await B.teamWork.editing(teamId, ownTask);
      expect(editing).toMatchObject({ points: 5, can: { edit: true, dependencies: false } });
    });
    await refused("TM-1 Member cannot change another person's task: title / priority", () => B.teamWork.update(teamId, otherTask, { priority: "low" }));
    await refused("TM-1 Member cannot change another person's task: dates", () => B.teamWork.setSchedule(teamId, otherTask, { start: null, due: addDaysToDay(today, 9) }));
    await refused("TM-1 Member cannot change another person's task: estimate", () => B.teamWork.setEstimate(teamId, otherTask, 9));
    await refused("TM-1 Member cannot change another person's task: points", () => B.teamWork.setPoints(teamId, otherTask, 9));
    await refused("TM-1 Member cannot change another person's task: checklist", () => B.teamWork.addChecklistItem(teamId, otherTask, "nope"));
    await step("TM-1 Member editing own and assigned tasks: dates too; the manager edits the Member's task", async () => {
      await B.teamWork.setSchedule(teamId, ownTask, { start: today, due: addDaysToDay(today, 3) });
      await A.teamWork.update(teamId, ownTask, { priority: "urgent" });
      await A.teamWork.addChecklistItem(teamId, ownTask, "Manager item");
    });
    await step("TM-1 Member edits a task they created (unassigned); the manager may too", async () => {
      const made = (await B.teamTasks.create(teamId, { title: "Mia made this", planned: false })).id;
      await B.teamWork.update(teamId, made, { title: "Mia made this (edited)" });
      await B.teamWork.setPoints(teamId, made, 2);
      await A.teamWork.update(teamId, made, { title: "Mia made this (manager)" });
    });
    await refused("TM-1 Member cannot add a dependency (work.manage)", () => B.teamWork.addNeed(teamId, ownTask, predecessor));
    await refused("TM-1 Viewer cannot edit a task", () => C.teamWork.update(teamId, otherTask, { title: "nope" }));
    await refused("TM-1 Viewer cannot change points", () => C.teamWork.setPoints(teamId, otherTask, 1));
    await refused("TM-1 Viewer cannot add a checklist item", () => C.teamWork.addChecklistItem(teamId, otherTask, "nope"));
    await step("TM-1 Viewer's editing read: capabilities are read-only", async () => {
      const editing = await C.teamWork.editing(teamId, otherTask);
      expect(editing.can).toEqual({ edit: false, dependencies: false });
    });

    await step("TM-1 sprint point capacity: unset reads null, owner sets, history records it, Member and Viewer refused", async () => {
      const before = await A.teamWork.pointCapacity(teamId, sprintId);
      expect(before.capacityPoints).toBeNull();
      expect(before.remainingPoints).toBeNull();
      const saved = await A.teamWork.setPointCapacity(teamId, sprintId, 30);
      expect(saved.capacityPoints).toBe(30);
      expect((await A.teamWork.pointCapacity(teamId, sprintId)).capacityPoints).toBe(30);
      const history = await A.teamWork.planHistory(teamId, sprintId);
      expect(history.some((entry) => entry.action.includes("capacity"))).toBe(true);
      expect(history.some((entry) => entry.actor?.name === "Olga Owner")).toBe(true);
    });
    await refused("TM-1 Member cannot set point capacity", () => B.teamWork.setPointCapacity(teamId, sprintId, 99));
    await refused("TM-1 Viewer cannot set point capacity", () => C.teamWork.setPointCapacity(teamId, sprintId, 99));

    await step("TM-1 visible tasks: a linked Project's tasks appear for the Owner (read-only, named), not for a non-member", async () => {
      const repos = createApiProjectRepositories(owner.client, { today: () => today });
      const suffix = stamp.slice(-4).toUpperCase();
      const project = await repos.projectCreate.create({ name: `P05 link ${suffix}`, key: `L${suffix}`, startDate: today, endDate: "2027-12-31", template: "blank" });
      const phase = await repos.milestones.createPhase(project.id, { name: "Build", start: null, end: null });
      const projectTask = await repos.projectTasks.create(project.id, { title: "Project work item", phaseId: phase.id });
      const request = await A.projectAssociations.request(teamId, project.id);
      await A.projectAssociations.approve(request.id);
      const all = await A.teamTasks.list(teamId);
      const shown = all.find((task) => task.id === projectTask.id);
      expect(shown).toMatchObject({ source: { kind: "project", projectId: project.id, projectName: `P05 link ${suffix}` }, can: { edit: false, status: false } });
      expect((await A.teamTasks.list(teamId, { includeProjects: false })).some((task) => task.id === projectTask.id)).toBe(false);
      expect((await B.teamTasks.list(teamId)).some((task) => task.id === projectTask.id)).toBe(false);
      return "project task shown to the Owner with its project name; hidden from the non-member";
    });

    // ── TM-2 ───────────────────────────────────────────────────────────
    await step("TM-2 meeting with agenda; RSVP summary; agenda edit", async () => {
      const event = await A.teamEvents.create(teamId, { kind: "meeting", title: "Planning sync", day: tomorrow, time: "10:00", end: "11:00", agenda: "Review scope\nAssign owners" });
      const detail = (await A.teamEvents.range(teamId, tomorrow, tomorrow)).find((entry) => entry.title === "Planning sync")!;
      meetingId = detail.meeting!.id;
      expect(detail.agenda.map((item) => item.title)).toEqual(["Review scope", "Assign owners"]);
      expect(detail.can.edit).toBe(true);
      viewerInvitation = detail.invitees.find((invitee) => invitee.person.name === "Vic Viewer")!.invitationId!;
      expect(viewerInvitation).toBeTruthy();
      expect(await A.teamWork.rsvpSummary(teamId, meetingId)).toEqual({ accepted: 0, declined: 0, maybe: 0, pending: 2 });
      await A.teamEvents.update(event.id, { kind: "meeting", title: "Planning sync", day: tomorrow, time: "10:00", end: "11:00", agenda: "Review scope\nAssign owners\nNext steps" });
      expect((await A.teamEvents.range(teamId, tomorrow, tomorrow)).find((entry) => entry.title === "Planning sync")!.agenda).toHaveLength(3);
      await A.teamWork.setAgenda(teamId, meetingId, "Only item");
      expect((await A.teamEvents.range(teamId, tomorrow, tomorrow)).find((entry) => entry.title === "Planning sync")!.agenda.map((item) => item.title)).toEqual(["Only item"]);
    });
    await step("TM-2 Member answers; the server summary counts it", async () => {
      const mine = (await B.teamEvents.range(teamId, tomorrow, tomorrow)).find((entry) => entry.title === "Planning sync")!;
      expect(mine.invitees.map((invitee) => invitee.person.name)).toEqual(["Mia Member"]);
      const asOwner = (await A.teamEvents.range(teamId, tomorrow, tomorrow)).find((entry) => entry.title === "Planning sync")!;
      expect(asOwner.invitees.length).toBe(2);
      const asViewer = (await C.teamEvents.range(teamId, tomorrow, tomorrow)).find((entry) => entry.title === "Planning sync")!;
      expect(asViewer.invitees.map((invitee) => invitee.person.name)).toEqual(["Vic Viewer"]);
      expect(await B.teamWork.rsvpSummary(teamId, meetingId)).toMatchObject({ pending: 2 });
      expect(await C.teamWork.rsvpSummary(teamId, meetingId)).toMatchObject({ pending: 2 });
      await B.teamEvents.rsvp(mine.id, "going");
      expect(await A.teamWork.rsvpSummary(teamId, meetingId)).toEqual({ accepted: 1, declined: 0, maybe: 0, pending: 1 });
    });
    await refused("TM-2 Member (not organizer, no work.manage) cannot revoke an invitation", () => B.teamWork.revokeInvitation(teamId, meetingId, viewerInvitation));
    await refused("TM-2 Member cannot change the agenda", () => B.teamWork.setAgenda(teamId, meetingId, "hijack"));
    await step("TM-2 organizer revokes the Viewer's invitation; the summary drops it", async () => {
      await A.teamWork.revokeInvitation(teamId, meetingId, viewerInvitation);
      expect(await A.teamWork.rsvpSummary(teamId, meetingId)).toMatchObject({ accepted: 1, pending: 0 });
    });

    await step("TM-2 recurring meeting: cancel this and future removes later occurrences only", async () => {
      // Created the way the Team event dialog does: a timed meeting with Repeat = every day.
      await A.teamEvents.create(teamId, { kind: "meeting", title: "Daily stand-up", day: tomorrow, time: "09:00", end: "09:15", repeat: "daily" });
      const to = addDaysToDay(tomorrow, 5);
      const before = (await A.teamEvents.range(teamId, tomorrow, to)).filter((entry) => entry.title === "Daily stand-up");
      expect(before.length).toBeGreaterThanOrEqual(5);
      const third = before[2]!;
      expect(third.can.cancelFuture).toBe(true);
      expect(third.can.cancel).toBe(false);
      await A.teamWork.cancelFuture(teamId, third.meeting!.eventId, third.meeting!.recurrenceKey!);
      const after = (await A.teamEvents.range(teamId, tomorrow, to)).filter((entry) => entry.title === "Daily stand-up");
      expect(after.map((entry) => entry.day)).toEqual(before.slice(0, 2).map((entry) => entry.day));
      return `${before.length} occurrences → ${after.length} (earlier kept)`;
    });
    await refused("TM-2 Viewer cannot cancel a series", async () => {
      const mine = (await C.teamEvents.range(teamId, tomorrow, addDaysToDay(tomorrow, 5))).find((entry) => entry.title === "Daily stand-up");
      if (!mine) throw Object.assign(new Error("not visible"), { code: "not-found" });
      await C.teamWork.cancelFuture(teamId, mine.meeting?.eventId ?? "x", mine.meeting?.recurrenceKey ?? "x");
    });

    await step("TM-2 time off: the requester edits a pending request; the Owner cannot edit someone else's", async () => {
      await B.teamEvents.create(teamId, { kind: "time-off", title: "Trip", day: addDaysToDay(today, 10), time: null, end: null });
      const request = (await B.teamEvents.timeOff(teamId)).find((entry) => entry.mine)!;
      expect(request.state).toBe("pending");
      await B.teamWork.editTimeOff(teamId, request.id, { startDate: addDaysToDay(today, 10), endDate: addDaysToDay(today, 12), reason: "Family trip" });
      const edited = (await A.teamEvents.timeOff(teamId)).find((entry) => entry.id === request.id)!;
      expect(edited).toMatchObject({ startDate: addDaysToDay(today, 10), endDate: addDaysToDay(today, 12), reason: "Family trip" });
      expect((await A.teamEvents.timeOffHistory(teamId, request.id)).some((entry) => entry.action === "edited")).toBe(true);
      await expect(A.teamWork.editTimeOff(teamId, request.id, { startDate: addDaysToDay(today, 10), endDate: addDaysToDay(today, 11), reason: null })).rejects.toBeTruthy();
    });

    await step("TM-2 occupancy: counts only, unknown intervals reported", async () => {
      const occupancy = await A.teamWork.occupancy(teamId, tomorrow, addDaysToDay(tomorrow, 1));
      expect(occupancy.visibleEvents).toBeGreaterThanOrEqual(1);
      expect(occupancy.occupiedMinutes).toBeGreaterThan(0);
      expect(Object.keys(occupancy).sort()).toEqual(["from", "occupiedMinutes", "to", "unknownIntervals", "visibleEvents"]);
      return JSON.stringify(occupancy);
    });
    await step("TM-2 velocity: served as the server records it (unknown stays null)", async () => {
      const rows = await A.teamWork.velocity(teamId);
      expect(Array.isArray(rows)).toBe(true);
      for (const row of rows) if (!row.known) expect(row.completedPoints).toBeNull();
      return `${rows.length} closed sprints`;
    });
    await step("TM-2 recorded activity: named actors, action filter, Owner can read", async () => {
      const page = await A.teamWork.recordedActivity(teamId, {});
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.items.some((entry) => entry.actor?.name === "Olga Owner")).toBe(true);
      const filtered = await A.teamWork.recordedActivity(teamId, { action: "team.plan.capacity" });
      expect(filtered.items.length).toBeGreaterThan(0);
      expect(filtered.items.every((entry) => entry.action === "team.plan.capacity")).toBe(true);
      return `${page.items.length} entries on the first page`;
    });
    await step("TM-2 recorded activity for a Member (recorded: allowed or refused)", async () => {
      try {
        const page = await B.teamWork.recordedActivity(teamId, {});
        return `allowed, ${page.items.length} entries`;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code !== "forbidden" && code !== "not-found") throw error;
        return `refused (${code})`;
      }
    });
    await step("TM-2 export: the Owner downloads the server snapshot", async () => {
      const file = await A.teamWork.exportTeam(teamId);
      const snapshot = JSON.parse(file.content) as { tasks: { title: string }[]; plans: unknown[]; members: unknown[] };
      expect(snapshot.tasks.some((task) => task.title === "Olga's task (renamed)")).toBe(true);
      expect(snapshot.members.length).toBe(3);
      return `${file.filename}, ${snapshot.tasks.length} tasks`;
    });
    await refused("TM-2 Member cannot export", () => B.teamWork.exportTeam(teamId));
    await refused("TM-2 Viewer cannot export", () => C.teamWork.exportTeam(teamId));

    // ── TM-3 ───────────────────────────────────────────────────────────
    await step("TM-3 check-in windows opening on every weekday read and reply on their own opening day", async () => {
      const enabling = await A.teamSettings.get(teamId);
      if (!enabling.checkinsOn) await A.teamSettings.update(teamId, { checkinsOn: true }, enabling.revision);
      const day = (value: string) => new Date(`${value}T12:00:00Z`).getUTCDay();
      for (const opensDay of [0, 1, 2, 3, 4, 5, 6] as const) {
        const at = (what: string) => (error: unknown) => Promise.reject(new Error(`opensDay ${opensDay} ${what}: ${(error as { code?: string; message?: string }).code ?? ""} ${(error as Error).message}`));
        await A.teamCheckins.setSchedule(teamId, { opensDay, opensTime: "00:00", closesDay: ((opensDay + 2) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6, closesTime: "23:59" }).catch(at("setSchedule"));
        const week = await A.teamCheckins.week(teamId).catch(at("week"));
        expect(day(week.week), `opens on ${opensDay}`).toBe(opensDay);
        expect(week.previous.every((entry) => day(entry.week) === opensDay)).toBe(true);
        await A.teamCheckins.week(teamId, week.previous[0]!.week).catch(at("previous week"));
      }
    });
    await step("TM-3 setup: a window opening on today's weekday (a day other than Saturday) that is open now", async () => {
      const todayDay = new Date(`${today}T12:00:00Z`).getUTCDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6;
      await A.teamCheckins.setSchedule(teamId, { opensDay: todayDay, opensTime: "00:00", closesDay: ((todayDay + 2) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6, closesTime: "23:59" });
      const settings = await A.teamSettings.get(teamId);
      if (!settings.checkinsOn) await A.teamSettings.update(teamId, { checkinsOn: true }, settings.revision);
      expect((await A.teamSettings.get(teamId)).checkinsOn).toBe(true);
    });
    const readReminders = async () => (await typedAs<paths>(member.client).request("get", "/api/v1/teams/{id}/notifications", { path: { id: teamId }, query: { limit: 100 } })).data.items.filter((item) => item.kind === "CHECKIN_REMINDER").length;
    await step("TM-3 a Member reading notifications (twice) creates no check-in reminder", async () => {
      const before = await readReminders();
      await readReminders();
      const after = await readReminders();
      expect(after).toBe(before);
      expect(after).toBe(0);
      return `${after} reminders after three reads`;
    });
    await step("TM-3 the manual reminder is delivered once; a replay delivers none", async () => {
      const week = (await A.teamCheckins.week(teamId)).week;
      const first = await A.teamCheckins.remind(teamId, week).catch(async (error) => {
        // Name the server's own reason (the adapter reports every 400 as "invalid").
        const raw = await api.request("post", "/api/v1/teams/{id}/checkins/{period}/remind", { path: { id: teamId, period: week }, body: {} }).then(() => "ok", (e: { status?: number; code?: string; message?: string }) => `${e.status} ${e.code} ${e.message}`);
        throw new Error(`${String(error)} / raw: ${raw}`);
      });
      expect(first.reminded).toBeGreaterThanOrEqual(1);
      expect(await readReminders()).toBe(1);
      const replay = await A.teamCheckins.remind(teamId, week);
      expect(replay.reminded).toBe(0);
      return `manual: ${first.reminded} delivered, replay ${replay.reminded}`;
    });
    await refused("TM-3 a Member cannot send the manual reminder", async () => {
      const week = (await B.teamCheckins.week(teamId)).week;
      await B.teamCheckins.remind(teamId, week);
    });

    if (process.env.LIVE_IDS) (await import("node:fs")).writeFileSync(process.env.LIVE_IDS, JSON.stringify({ ...emails, teamId, otherTask, ownTask, sprintId, tomorrow }));
    owner.end();
    member.end();
    viewer.end();
    const failed = results.filter((r) => r.outcome === "FAIL");
    expect(failed.map((r) => `${r.op}: ${r.note}`)).toEqual([]);
  }, 600_000);
});
