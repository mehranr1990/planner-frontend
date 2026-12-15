import { readFileSync } from "node:fs";
import { expect } from "vitest";
import type { ApiClient } from "@/api/client";
import { createDayPlans } from "@/data/api/api-day-plans";
import { createApiTasksRepository } from "@/data/api/api-tasks-repository";
import { createApiBlocksRepository } from "@/data/api/api-blocks-repository";
import { withBlockFollow } from "@/data/api/api-task-block-follow";
import { createApiBillsRepository } from "@/data/api/api-bills-repository";
import { createApiRemindersRepository } from "@/data/api/api-reminders-repository";
import { createApiNotificationsRepository } from "@/data/api/api-notifications-repository";
import { createApiBrainDumpRepository } from "@/data/api/api-brain-dump-repository";
import { createApiInboxRepository } from "@/data/api/api-inbox-repository";
import { createApiFocus } from "@/data/api/api-focus";
import { createApiRoutinesRepository } from "@/data/api/api-routines-repository";
import { createApiTaskFilesRepository } from "@/data/api/api-task-files-repository";
import { createApiFinanceRepository } from "@/data/api/api-finance-repository";
import { createApiInsightsRepository } from "@/data/api/api-insights-repository";
import { createApiGoalsRepository } from "@/data/api/api-goals-repository";
import { getSettings, updateSettings, listSessions, signIn, revokeSession } from "@/features/auth/auth-api";
import { deletionStatus } from "@/features/auth/account-lifecycle-api";
import { probeSession } from "@/api/session";
import { dayOfInstant, addDaysToDay } from "@/lib/dates/clock-time";
import { createApiInvitationFeed } from "@/data/api/api-invitation-feed";
import { jalaliMonthOf } from "@/data/mock/mock-finance";

export async function recheck(client: ApiClient, isolated: ApiClient, step: (name: string, run: () => Promise<void>) => Promise<void>, fixtures: Record<string, unknown>[]) {
  const previous = JSON.parse(readFileSync("docs/personal-live-evidence/workflows.json", "utf8"));
  const find = (kind: string) => previous.fixtures.find((f: { kind: string }) => f.kind === kind);
  const taskId = find("task").id as string;
  const today = dayOfInstant(new Date().toISOString());
  const tomorrow = addDaysToDay(today, 1);
  const deps = { today: () => today };
  const build = () => {
    const days = createDayPlans(client);
    const raw = createApiTasksRepository(client, { ...deps, dayPlans: days });
    const blocks = createApiBlocksRepository(client, { tasks: raw });
    return { tasks: withBlockFollow(raw, blocks.followTask), raw, blocks, days };
  };
  await step("LOCAL FIX RECHECK: stale Day selection refreshes before task reschedule", async () => {
    const a = build();
    await a.tasks.update(taskId, { date: today, time: "14:00" });
    await a.days.select(today, taskId, a.raw.revisionOf(taskId), 35);
    await a.tasks.update(taskId, { priority: "high" }); // deliberately stale selection
    await a.tasks.update(taskId, { date: tomorrow, time: "15:00" });
    const fresh = build();
    expect(await fresh.tasks.get(taskId)).toMatchObject({ date: tomorrow, time: "15:00" });
    expect((await fresh.days.get(today, true))?.items.some(i => i.taskId === taskId)).toBe(false);
    expect((await fresh.days.get(tomorrow, true))?.items.some(i => i.taskId === taskId)).toBe(true);
    expect((await fresh.blocks.listForDay(tomorrow)).some(b => b.taskId === taskId)).toBe(true);
    // Undating removes only the plan reference; the task is then restored to tomorrow.
    await a.tasks.update(taskId, { date: null });
    expect((await build().days.get(tomorrow, true))?.items.some(i => i.taskId === taskId)).toBe(false);
    await a.tasks.update(taskId, { date: tomorrow, time: "15:00" });
  });
  await step("Remaining task CRUD, label removal, bulk and recurrence adapters", async () => {
    const a = build();
    const temp = await a.tasks.create({ title: `[QA] Personal CRUD ${Date.now()}`, date: today, labels: ["[QA] temporary label"] });
    await a.tasks.update(temp.id, { labels: [] });
    const extra = await a.tasks.create({ title: `[QA] Personal bulk ${Date.now()}`, date: today });
    await a.tasks.bulkUpdate([temp.id, extra.id], { priority: "high" });
    const removed = await a.tasks.remove([temp.id]); await a.tasks.restore(removed.restore);
    expect(await build().tasks.get(temp.id)).not.toBeNull();
    await a.tasks.remove([temp.id, extra.id]);
    const repeated = await a.tasks.create({ title: `[QA] Personal recurring ${Date.now()}`, date: today, recurring: true });
    const current = await a.tasks.update(repeated.id, { priority: "medium" });
    const stopped = await a.tasks.update(current.id, { recurring: false });
    await a.tasks.remove([stopped.id]);
  });
  await step("Bills corrected test boundary: effective date is not before its initial version", async () => {
    const bills = createApiBillsRepository(client);
    let bill = (await bills.list(false)).find(b => b.id === find("bill")?.id)!;
    expect(bill).toBeTruthy();
    const effective = bill.effectiveFrom > today ? bill.effectiveFrom : today;
    bill = await bills.update(bill, { amountRial: "1305" }, effective);
    expect((await bills.history(bill.id)).some(v => v.amount === "1305")).toBe(true);
    const occurrences = await bills.preview(bill.id, today, addDaysToDay(today, 10));
    expect(occurrences).toBeInstanceOf(Array);
    // Payment only when the server offers a due occurrence; never backdate time.
    const due = occurrences.find(o => o.dueDay <= today && o.state === "unpaid");
    if (due) await bills.recordPayment(bill, due.key);
    await bills.setArchived(bill, true, effective);
    fixtures.push({ kind: "bill", id: bill.id, owner: "client-1", state: "archived", preserve: true });
  });
  await step("Unchanged independent finance budget and manual focus adapters", async () => {
    const finance = createApiFinanceRepository(client, deps);
    // A separate QA future month avoids changing an existing personal budget.
    const { start } = jalaliMonthOf(addDaysToDay(today, 400));
    const prior = await finance.month(start);
    if (prior.budgetToman !== null) throw new Error("BLOCKED: QA budget month already configured");
    await finance.setBudget(start, 1000);
    expect((await createApiFinanceRepository(client, deps).month(start)).budgetToman).toBe(1000);
    await finance.setBudget(start, 1100);
    expect((await finance.month(start)).budgetToman).toBe(1100);
    fixtures.push({ kind: "budget", month: start, owner: "client-1", amountToman: 1100, preserve: true });
    const focus = createApiFocus(client);
    const before = await focus.focusToday(today);
    const span = { endAt: Date.now() - 1500, ms: 1000 };
    await focus.recordFocusSessions(today, { count: 1, cycle: 2, spans: [span] });
    expect((await createApiFocus(client).focusToday(today)).sessionsCompleted).toBe(before.sessionsCompleted + 1);
  });
  await step("Safe file removal on a newly uploaded temporary file", async () => {
    const files = createApiTaskFilesRepository(client);
    const temporary = await files.upload(taskId, new File(["[QA] temporary deletion fixture"], "[QA] temporary.txt", { type: "text/plain" }));
    await files.remove(taskId, temporary.fileId);
    expect((await files.list(taskId)).some(f => f.fileId === temporary.fileId)).toBe(false);
  });
  await step("Brain Dump save uses its existing page and preserves unrelated lines", async () => {
    const inbox = createApiInboxRepository(client);
    const dump = createApiBrainDumpRepository(client, { ...deps, inbox });
    const page = await dump.page(today);
    const line = { id: crypto.randomUUID(), text: "[QA] persisted draft save" };
    await dump.save(today, [...page.lines, line]);
    expect((await dump.page(today)).lines.some(l => l.id === line.id)).toBe(true);
    await dump.remove(today, [line.id]);
    await createApiRoutinesRepository(client).list();
  });
  await step("Reminders independently of the failing notification-preferences read", async () => {
    const reminders = createApiRemindersRepository(client);
    let reminder = await reminders.create({ title: `[QA] Personal delivery ${Date.now()}`, body: "[QA] in-app only", taskId, schedule: { kind: "at", at: new Date(Date.now() + 70_000).toISOString() }, channels: ["inApp"], urgent: false });
    reminder = await reminders.update(reminder, { body: "[QA] updated" });
    reminder = await reminders.setPaused(reminder, true); reminder = await reminders.setPaused(reminder, false);
    expect((await createApiRemindersRepository(client).list()).some(r => r.id === reminder.id)).toBe(true);
    await reminders.deliveries(reminder.id);
    fixtures.push({ kind: "reminder", id: reminder.id, title: reminder.title, owner: "client-1", preserve: true });
    const notices = createApiNotificationsRepository(client);
    await notices.unreadCount(); await notices.list("all"); await notices.pushDevices();
  });
  await step("Independent account settings and deletion readiness; restore timezone/language", async () => {
    const settings = await getSettings(client);
    let changed = false;
    try {
      const next = await updateSettings(client, { timezone: "America/New_York", locale: "en" }, settings.etag); changed = true;
      expect((await getSettings(client)).settings.timezone).toBe("America/New_York");
      await updateSettings(client, { timezone: "Asia/Tehran", locale: "fa" }, next.etag);
      expect((await getSettings(client)).settings.locale).toBe("fa");
    } finally { if (changed) await updateSettings(client, { timezone: settings.settings.timezone, locale: settings.settings.locale }, (await getSettings(client)).etag); }
  });
  await step("Account deletion readiness only; no deletion request", async () => { await deletionStatus(client); });
  await step("Session revocation and expiration handling on an isolated runner session", async () => {
    await signIn(isolated, { email: process.env.API_LIVE_EMAIL!, password: process.env.API_LIVE_PASSWORD!, rememberMe: false });
    const session = await probeSession(isolated);
    const handles = await listSessions(client);
    const target = handles.find(s => s.id === session?.sessionId)!;
    expect(target).toBeTruthy();
    await revokeSession(client, target.token);
    expect(await probeSession(isolated)).toBeNull();
    await expect(getSettings(isolated)).rejects.toMatchObject({ status: 401 });
  });
  await step("Shared invitation feed available without creating workspaces or invitations", async () => { await createApiInvitationFeed(client).list("project"); });
  for (const id of ["time", "signals", "estimates", "habits"] as const) {
    await step(`Independent Insights pattern ${id}; failing focus pattern is not retried`, async () => { await createApiInsightsRepository(client).pattern(id, today, "4w"); });
  }
  await step("Goal metric removal and life area binding", async () => {
    const tasks = build().raw;
    const goals = createApiGoalsRepository(client, { ...deps, tasks });
    const goal = await goals.create({ title: `[QA] Personal metric ${Date.now()}`, area: "[QA] Personal life", measure: { current: 1, target: 2, unit: "count" } });
    await goals.update(goal.id, { measure: null });
    expect((await goals.get(goal.id))?.measure).toBeNull();
    await goals.setLifecycle(goal.id, "archived");
  });
}
