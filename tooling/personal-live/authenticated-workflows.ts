import { expect } from "vitest";
import type { ApiClient } from "@/api/client";
import { createApiTasksRepository } from "@/data/api/api-tasks-repository";
import { createDayPlans } from "@/data/api/api-day-plans";
import { createApiBlocksRepository } from "@/data/api/api-blocks-repository";
import { withBlockFollow } from "@/data/api/api-task-block-follow";
import { createApiHabitsRepository } from "@/data/api/api-habits-repository";
import { createApiGoalsRepository, withGoalLinks } from "@/data/api/api-goals-repository";
import { createApiPlanRepository } from "@/data/api/api-plan-repository";
import { createApiInboxRepository } from "@/data/api/api-inbox-repository";
import { createApiBrainDumpRepository } from "@/data/api/api-brain-dump-repository";
import { createApiJournalRepository } from "@/data/api/api-journal-repository";
import { createApiFinanceRepository } from "@/data/api/api-finance-repository";
import { createApiReviewRepository } from "@/data/api/api-review-repository";
import { createApiInsightsRepository } from "@/data/api/api-insights-repository";
import { createApiFocus } from "@/data/api/api-focus";
import { createApiNotificationsRepository } from "@/data/api/api-notifications-repository";
import { createApiRemindersRepository } from "@/data/api/api-reminders-repository";
import { createApiRoutinesRepository } from "@/data/api/api-routines-repository";
import { createApiWorkingHoursRepository } from "@/data/api/api-working-hours-repository";
import { createApiTaskFilesRepository } from "@/data/api/api-task-files-repository";
import { createApiBillsRepository, createApiFinanceReportsRepository } from "@/data/api/api-bills-repository";
import { deletionStatus, startExport, exportStatus, downloadExport } from "@/features/auth/account-lifecycle-api";
import { getMe, getSettings, updateSettings, updateMe, listSessions } from "@/features/auth/auth-api";
import { addDaysToDay, dayOfInstant, weekdayOfDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone, setPlannerTimeZone } from "@/lib/dates/zone";
import { jalaliMonthOf } from "@/data/mock/mock-finance";

type Context = {
  client: ApiClient;
  secondary?: ApiClient;
  step: (name: string, run: () => Promise<void>) => Promise<void>;
  fixtures: Record<string, unknown>[];
};

export async function authenticatedWorkflows({ client, secondary, step, fixtures }: Context) {
  const tag = `[QA] Personal ${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const today = dayOfInstant(new Date().toISOString());
  const tomorrow = addDaysToDay(today, 1);
  const deps = { today: () => today };
  const build = (c = client) => {
    const days = createDayPlans(c);
    const raw = createApiTasksRepository(c, { ...deps, dayPlans: days });
    const blocks = createApiBlocksRepository(c, { tasks: raw });
    const goals = createApiGoalsRepository(c, { ...deps, tasks: raw });
    const tasks = withGoalLinks(withBlockFollow(raw, blocks.followTask), goals);
    return { tasks, blocks, goals, plan: createApiPlanRepository(days, raw, createApiFocus(c)) };
  };
  let taskId: string | undefined;
  let attachmentId: string | undefined;
  await step("Tasks: create/edit/checklist/notes/category/conflict/complete/reopen", async () => {
    const repo = build().tasks;
    const task = await repo.create({ title: `${tag} task`, date: today, time: "10:00", priority: "high", durationMinutes: 25, labels: [`${tag} label`] });
    taskId = task.id;
    fixtures.push({ kind: "task", id: task.id, title: task.title, owner: "client-1", preserve: true });
    expect(await build().tasks.get(task.id)).toMatchObject({ title: task.title, priority: "high", date: today, time: "10:00" });
    const changed = await repo.update(task.id, { description: "[QA] integration verification", category: "writing", checklist: [{ title: "[QA] child", done: false }, { title: "[QA] second", done: true }] });
    expect(changed.subtasks).toEqual({ done: 1, total: 2 });
    await repo.addNote(task.id, `${tag} note`);
    expect((await build().tasks.get(task.id))?.notes?.some(n => n.body === `${tag} note`)).toBe(true);
    const fresh = await build().tasks.get(task.id);
    const checks = fresh!.checklist!;
    await repo.update(task.id, { checklist: [{ ...checks[0], done: true }] });
    expect((await build().tasks.get(task.id))?.checklist).toHaveLength(1);
    const stale = build().tasks;
    await stale.get(task.id);
    await build().tasks.update(task.id, { priority: "low" });
    expect(await stale.update(task.id, { title: `${tag} edited` })).toMatchObject({ priority: "low", title: `${tag} edited` });
    expect((await repo.setDone(task.id, true)).status).toBe("done");
    expect((await build().tasks.get(task.id))?.status).toBe("done");
    await repo.setDone(task.id, false);
    expect((await build().tasks.list({ search: tag })).some(t => t.id === task.id)).toBe(true);
    await repo.counts();
  });
  await step("My Day Top 3/order, calendar scheduling, reschedule and recoverable delete", async () => {
    expect(taskId).toBeTruthy();
    const a = build();
    const second = await a.tasks.create({ title: `${tag} order`, date: today });
    await a.plan.setPriorities(today, [{ kind: "task", id: second.id }, { kind: "task", id: taskId! }]);
    expect((await build().plan.priorities(today)).slice(0, 2).map(p => p.id)).toEqual([second.id, taskId]);
    const block = await a.blocks.schedule(taskId!, { day: today, start: "11:00", durationMinutes: 30 });
    expect((await build().blocks.listForDay(today)).some(b => b.id === block.id)).toBe(true);
    await a.blocks.move(block.id, { day: today, start: "12:00", durationMinutes: 35 });
    await a.blocks.setDone(block.id, true); await a.blocks.setDone(block.id, false);
    await a.tasks.update(taskId!, { date: tomorrow, time: "13:00" });
    expect((await build().tasks.get(taskId!))?.date).toBe(tomorrow);
    const moved = (await build().blocks.listForDay(tomorrow)).find(b => b.taskId === taskId);
    expect(moved).toBeTruthy();
    await a.blocks.unschedule(moved!.id);
    await a.tasks.bulkUpdate([taskId!, second.id], { date: tomorrow, priority: "medium" });
    expect((await build().tasks.list({ view: "today", day: tomorrow })).map(t => t.id)).toEqual(expect.arrayContaining([taskId, second.id]));
    const removed = await a.tasks.remove([second.id]);
    expect(await build().tasks.get(second.id)).toBeNull();
    await a.tasks.restore(removed.restore);
    expect(await build().tasks.get(second.id)).not.toBeNull();
    await a.tasks.remove([second.id]);
  });
  await step("Attachments: harmless upload/list/download/detach with reusable artifact retained", async () => {
    expect(taskId).toBeTruthy();
    const files = createApiTaskFilesRepository(client);
    const bytes = `${tag}\nSynthetic evidence only. No private user content.\n`;
    const made = await files.upload(taskId!, new File([bytes], "[QA] personal-admin-evidence.txt", { type: "text/plain" }));
    attachmentId = made.fileId;
    fixtures.push({ kind: "file", id: made.fileId, taskId, owner: "client-1", state: "READY", preserve: true });
    expect((await createApiTaskFilesRepository(client).list(taskId!)).map(f => f.fileId)).toContain(made.fileId);
    expect(await (await files.download(made.fileId)).text()).toBe(bytes);
    const temporary = await files.upload(taskId!, new File(["[QA] detach-only fixture"], "[QA] detached.txt", { type: "text/plain" }));
    await files.detach(taskId!, temporary.fileId);
    fixtures.push({ kind: "file", id: temporary.fileId, owner: "client-1", state: "READY, detached", preserve: true });
    expect((await files.list(taskId!)).some(f => f.fileId === temporary.fileId)).toBe(false);
  });
  await step("Personal Space isolation: second account cannot read/change primary task or attachment", async () => {
    if (!secondary) throw new Error("BLOCKED: verified second identity required");
    expect(taskId).toBeTruthy();
    const foreign = build(secondary).tasks;
    expect(await foreign.get(taskId!)).toBeNull();
    await expect(foreign.update(taskId!, { title: "[QA] forbidden" })).rejects.toMatchObject({ code: "not-found" });
    expect((await foreign.list({ search: tag })).some(t => t.id === taskId)).toBe(false);
    if (attachmentId) await expect(createApiTaskFilesRepository(secondary).download(attachmentId)).rejects.toMatchObject({ code: "not-found" });
    expect((await build().tasks.get(taskId!))?.title).toBe(`${tag} edited`);
  });
  await step("Habits: completion/undo/skip/amount, metadata, revisions and archive/restore", async () => {
    const buildHabits = () => createApiHabitsRepository(client, deps);
    const h = await buildHabits().create({ title: `${tag} habit`, target: { amount: 8, unit: "glass" } });
    fixtures.push({ kind: "habit", id: h.id, owner: "client-1", preserve: true });
    expect((await buildHabits().setDone(h.id, today, true)).doneDays).toContain(today);
    expect((await buildHabits().list()).find(row => row.id === h.id)?.doneDays).toContain(today);
    await buildHabits().setDone(h.id, today, false);
    await buildHabits().setDayMark(h.id, today, "skip");
    await buildHabits().setDayMark(h.id, today, null);
    expect((await buildHabits().logAmount(h.id, today, 3)).amounts?.[today]).toBe(3);
    await buildHabits().logAmount(h.id, today, 8);
    await buildHabits().update(h.id, { title: `${tag} habit edited` });
    const routines = createApiRoutinesRepository(client);
    let routine = await routines.create({ title: `${tag} routine`, habitIds: [h.id] });
    fixtures.push({ kind: "routine", id: routine.id, owner: "client-1", preserve: true });
    routine = await routines.update(routine, { title: `${tag} routine edited` });
    routine = await routines.setSchedule(routine, { kind: "DAILY", startDate: addDaysToDay(today, -2), endDate: null, weekdays: [], startTime: "00:00", expectedMinutes: 5, reminder: false, timezone: getPlannerTimeZone() });
    expect((await routines.schedule(routine.id))?.startTime).toBe("00:00");
    const occurrence = (await routines.occurrences(routine.id, today, tomorrow)).find(o => o.date === today)!;
    const started = await routines.execute(occurrence, "START");
    await routines.execute(started, "COMPLETE");
    expect((await routines.occurrences(routine.id, today, tomorrow))[0]?.state).toBe("COMPLETED");
    await routines.setSchedule(routine, null);
    await routines.remove(routine);
    await buildHabits().setArchived(h.id, true); await buildHabits().setArchived(h.id, false); await buildHabits().setArchived(h.id, true);
  });
  await step("Goals: measure/milestone insertion, linked tasks, lifecycle persistence", async () => {
    const repo = build().goals;
    const goal = await repo.create({ title: `${tag} goal`, dueDay: addDaysToDay(today, 30), measure: { current: 2, target: 10, unit: "km" }, milestones: [{ title: "[QA] First", dueDay: null }, { title: "[QA] Second", dueDay: null }], notes: "[QA] reason" });
    fixtures.push({ kind: "goal", id: goal.id, owner: "client-1", preserve: true });
    await repo.update(goal.id, { measure: { current: 5, target: 10, unit: "km" }, notes: "[QA] updated" });
    await repo.setMilestoneDone(goal.id, goal.milestones![0].id, true);
    await repo.addMilestone(goal.id, { title: "[QA] Middle", dueDay: null }, 1);
    expect((await build().goals.get(goal.id))?.milestones?.map(m => m.title)).toEqual(["[QA] First", "[QA] Middle", "[QA] Second"]);
    if (taskId) { await build().tasks.update(taskId, { goalId: goal.id }); expect((await build().goals.tasks(goal.id)).map(t => t.id)).toContain(taskId); await build().tasks.update(taskId, { goalId: null }); }
    await repo.setLifecycle(goal.id, "completed");
    expect((await build().goals.list("completed")).map(g => g.id)).toContain(goal.id);
    await repo.setLifecycle(goal.id, "active"); await repo.setLifecycle(goal.id, "archived");
  });
  await step("Inbox/Brain Dump: persistence, strikes, sorting, unsorting and recoverable remove", async () => {
    const inbox = createApiInboxRepository(client);
    const item = await inbox.capture({ text: `${tag} capture`, source: "note" });
    fixtures.push({ kind: "capture", id: item.id, owner: "client-1", preserve: true });
    expect((await createApiInboxRepository(client).list()).some(x => x.id === item.id)).toBe(true);
    await inbox.archive([item.id]); await inbox.restore([item.id]);
    const dump = () => createApiBrainDumpRepository(client, { ...deps, inbox });
    const a = await dump().add(today, `${tag} thought`);
    expect((await dump().page(today)).lines.map(l => l.id)).toContain(a.id);
    await dump().strike(today, [a.id], true); await dump().strike(today, [a.id], false);
    await dump().sendToInbox(today, [a.id]);
    expect((await dump().page(today)).lines.find(l => l.id === a.id)?.inboxItemId).toBeTruthy();
    await dump().unsort(today, [a.id]);
    if (taskId) { await dump().sort(today, [a.id], { to: "task", day: today, taskId }); await dump().unsort(today, [a.id]); }
    const removed = await dump().remove(today, [a.id]); await dump().restore(removed.restore);
    expect((await dump().page(today)).lines.some(l => l.id === a.id)).toBe(true);
    await dump().pages(); await dump().remove(today, [a.id]); await inbox.drop(item.id);
  });
  await step("Journal/Mood/Energy and daily shutdown reflection: persist and recover", async () => {
    const journal = () => createApiJournalRepository(client, deps);
    // Choose an empty past day; never overwrite an existing journal entry.
    let day = addDaysToDay(today, -80);
    for (let offset = 0; offset < 8 && await journal().entry(day); offset++) day = addDaysToDay(day, -1);
    expect(await journal().entry(day)).toBeNull();
    await journal().saveEntry(day, { text: `${tag} journal\n## Went well\nescaped`, wentWell: "[QA] persisted", tags: ["qa"] });
    await journal().checkIn(day, { mood: 4, energy: "high", note: "[QA] check-in" });
    await journal().append(day, "[QA] appended");
    await journal().saveReflection(day, { mood: 2, energy: "low", wentWell: "[QA] shutdown", note: "[QA] closing" });
    expect(await journal().entry(day)).toMatchObject({ mood: 2, energy: "low", wentWell: "[QA] shutdown" });
    expect((await journal().moods(day, day))[0]?.mood).toBe(2);
    expect((await journal().entries(day, day)).map(e => e.day)).toContain(day);
    const removed = await journal().removeEntry(day); expect(await journal().entry(day)).toBeNull();
    await journal().restoreEntry(removed); expect((await journal().entry(day))?.text).toBe(removed.text);
    await journal().removeEntry(day);
  });
  await step("Finance: exact Rial/Toman expense correction/reversal/readback and reports", async () => {
    const finance = () => createApiFinanceRepository(client, deps);
    const { start } = jalaliMonthOf(today);
    const before = await finance().month(start);
    const tx = await finance().addTransaction({ kind: "expense", amountToman: 125.5, category: "food", title: `${tag} expense`, day: today, time: "09:30", note: "[QA] 1255 IRR" });
    expect(await finance().transaction(tx.id)).toMatchObject({ amountToman: 125.5 });
    expect((await finance().month(start)).spentToman).toBe(before.spentToman + 125.5);
    const edited = await finance().updateTransaction(tx.id, { amountToman: 130.5, category: "transport" });
    expect((await finance().transactions(today, today)).some(t => t.id === edited.id)).toBe(true);
    const removed = await finance().removeTransaction(edited.id);
    const restored = await finance().restoreTransaction(removed);
    await finance().removeTransaction(restored.id);
    expect((await finance().month(start)).spentToman).toBe(before.spentToman);
    await finance().monthSummary(today); await finance().upcomingBills(today);
    const reports = createApiFinanceReportsRepository(client);
    await reports.report(today, today);
    for (const format of ["csv", "json"] as const) { const result = await reports.exportFile(today, today, format); expect(result).toBeTruthy(); }
    const bills = createApiBillsRepository(client);
    let bill = await bills.create({ name: `${tag} bill`, kind: "expense", amountRial: "1255", dueDay: tomorrow, repeat: null });
    fixtures.push({ kind: "bill", id: bill.id, owner: "client-1", preserve: true });
    bill = await bills.update(bill, { amountRial: "1305" }, today);
    await bills.list(false); await bills.preview(bill.id, today, addDaysToDay(today, 10)); await bills.history(bill.id);
    await bills.setArchived(bill, true, today);
  });
  await step("Working hours/capacity: account-zone totals and original configuration restored", async () => {
    const hours = createApiWorkingHoursRepository(client);
    const before = await hours.get();
    try {
      await hours.update(current => ({ intervalsByWeekday: Array.from({ length: 7 }, () => [{ start: "09:00", end: "17:00" }]), exceptions: current?.exceptions ?? [] }));
      expect((await createApiWorkingHoursRepository(client).get()).workingHours?.intervalsByWeekday[0]).toEqual([{ start: "09:00", end: "17:00" }]);
      expect((await hours.capacity({ date: today }))?.availableMinutes).toBe(480);
      const settings = (await getSettings(client)).settings;
      const week = addDaysToDay(today, -((weekdayOfDay(today) - settings.firstDayOfWeek + 7) % 7));
      expect((await hours.capacity({ weekStartDate: week }))?.days).toHaveLength(7);
      await hours.update(() => null);
      expect((await hours.capacity({ date: today }))?.availableMinutes).toBeNull();
    } finally { await hours.update(() => before.workingHours); }
  });
  await step("Weekly review: empty past week draft and completion persist", async () => {
    const settings = (await getSettings(client)).settings;
    let week = addDaysToDay(today, -((weekdayOfDay(today) - settings.firstDayOfWeek + 7) % 7) - 7 * 30);
    const review = () => createApiReviewRepository(client);
    for (let tries = 0; tries < 8 && await review().get(week); tries++) week = addDaysToDay(week, -7);
    expect(await review().get(week)).toBeNull();
    await review().save(week, { step: "reflect", wentWell: `${tag} weekly reflection`, wins: [] });
    expect((await review().get(week))?.wentWell).toBe(`${tag} weekly reflection`);
    await review().save(week, { completedAt: new Date().toISOString() });
    expect((await review().get(week))?.completedAt).toBeTruthy();
    fixtures.push({ kind: "weekly-review", week, owner: "client-1", state: "completed", preserve: true });
  });
  await step("Focus: recoverable server session and no duplicated manual entry", async () => {
    const focus = createApiFocus(client);
    const server = focus.focusRecovery!;
    let session = await server.create(`${tag} focus`);
    session = await server.command(session, "START", crypto.randomUUID());
    session = await server.command(session, "PAUSE", crypto.randomUUID());
    session = await server.command(session, "RESUME", crypto.randomUUID());
    session = await server.command(session, "FINISH", crypto.randomUUID());
    expect((await server.get(session.id)).state).toBe("FINISHED");
    const span = { endAt: Date.now(), ms: 1000 };
    server.claim(span.endAt);
    await focus.recordFocusSessions(today, { count: 1, cycle: 2, spans: [span] });
    await focus.focusToday(today);
    fixtures.push({ kind: "focus-session", id: session.id, owner: "client-1", state: "FINISHED", preserve: true });
  });
  await step("Insights: real summary and all five pattern responses", async () => {
    const insights = createApiInsightsRepository(client);
    expect((await insights.summary(today, "4w")).headline).toBeNull();
    for (const pattern of ["focus", "time", "signals", "estimates", "habits"] as const) expect(await insights.pattern(pattern, today, "4w")).toHaveProperty("status");
  });
  await step("Reminders/preferences/notifications: persisted settings, delivery and unread mutation", async () => {
    const notices = createApiNotificationsRepository(client);
    const prefs = await notices.preferences();
    await notices.updatePreferences({ reactivateOnReopen: !prefs.reactivateOnReopen });
    expect((await createApiNotificationsRepository(client).preferences()).reactivateOnReopen).toBe(!prefs.reactivateOnReopen);
    await notices.updatePreferences({ reactivateOnReopen: prefs.reactivateOnReopen });
    await notices.pushDevices();
    const reminders = createApiRemindersRepository(client);
    let reminder = await reminders.create({ title: `${tag} reminder`, body: "[QA] synthetic in-app", taskId: taskId ?? null, schedule: { kind: "at", at: new Date(Date.now() + 70_000).toISOString() }, channels: ["inApp"], urgent: false });
    fixtures.push({ kind: "reminder", id: reminder.id, owner: "client-1", preserve: true });
    reminder = await reminders.update(reminder, { body: "[QA] edited in-app" });
    reminder = await reminders.setPaused(reminder, true); reminder = await reminders.setPaused(reminder, false);
    await reminders.list(); await reminders.deliveries(reminder.id);
    await notices.unreadCount(); await notices.list("all");
    // Polling is left to a separate bounded follow-up after the other workflows have run.
  });
  await step("Profile/timezone/language/security: readback then restore", async () => {
    const before = await getMe(client);
    const settings = await getSettings(client);
    try {
      await updateMe(client, { name: `${tag} profile` });
      expect((await getMe(client)).name).toBe(`${tag} profile`);
      const next = await updateSettings(client, { timezone: "America/New_York", locale: "en" }, settings.etag);
      expect((await getSettings(client)).settings).toMatchObject({ timezone: "America/New_York", locale: "en" });
      await updateSettings(client, { timezone: "Asia/Tehran", locale: "fa" }, next.etag);
      expect((await getSettings(client)).settings).toMatchObject({ timezone: "Asia/Tehran", locale: "fa" });
      await listSessions(client); await deletionStatus(client);
    } finally {
      await updateMe(client, { name: before.name });
      await updateSettings(client, { timezone: settings.settings.timezone, locale: settings.settings.locale }, (await getSettings(client)).etag);
      setPlannerTimeZone(settings.settings.timezone);
    }
  });
  await step("Account export: accepted request, persisted state and download only when ready", async () => {
    const job = await startExport(client, process.env.API_LIVE_PASSWORD!, crypto.randomUUID());
    fixtures.push({ kind: "export", id: job.id, owner: "client-1", state: job.state, preserve: true });
    const current = await exportStatus(client, job.id);
    expect(current.id).toBe(job.id);
    if (current.state === "READY" && current.downloadProof) expect((await downloadExport(client, current.id, current.downloadProof)).size).toBeGreaterThan(0);
  });
}
