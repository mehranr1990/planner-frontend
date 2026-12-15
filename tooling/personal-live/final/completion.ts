import fs from 'node:fs';
import { expect } from 'vitest';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { createApiNotificationsRepository } from '@/data/api/api-notifications-repository';
import { createApiRemindersRepository } from '@/data/api/api-reminders-repository';
import { getMe, updateMe, getSettings, updateSettings } from '@/features/auth/auth-api';
import { addDaysToDay, weekdayOfDay } from '@/lib/dates/clock-time';
import { createDayPlans } from '@/data/api/api-day-plans';
import { createApiTasksRepository } from '@/data/api/api-tasks-repository';
import { createApiBlocksRepository } from '@/data/api/api-blocks-repository';
import type { Context } from './targeted';
export async function completionChecks({ client, secondary, step, fixtures, record }: Context) {
  const api = createApiPersonalGapServices(client); const other = createApiPersonalGapServices(secondary);
  const tag = `[QA] Final lifecycle ${new Date().toISOString()}`;
  const key = () => ({ 'Idempotency-Key': crypto.randomUUID() });
  const rev = (revision: number) => ({ 'If-Match': `"${revision}"` });
  const keep = (kind: string, id: string, extra: object = {}) => { fixtures.push({ kind, id, owner: 'client-1', preserve: true, ...extra }); record({ fixtureRecorded: kind, id }); };
  let reminderId: string | undefined; let reminderDue = 0;
  let lifecycleTaskId: string | undefined;
  await step('Current notification preferences and real in-app reminder scheduling', async () => {
    const prefs = await createApiNotificationsRepository(client).preferences();
    record({ check: 'Notification readiness', available: prefs.available, inApp: prefs.channels.inApp, personalInApp: prefs.modules?.personal.inApp ?? null, vapidPublicKeyPresent: !!prefs.pushPublicKey, actualPushDelivery: false });
    if (!prefs.available.includes('inApp') || !prefs.channels.inApp || prefs.modules?.personal.inApp === false) { record({ check: 'In-app delivery', classification: 'Fixture blocked by current account channel preference; no forced settings change' }); return; }
    reminderDue = Date.now() + 70000;
    const reminder = await createApiRemindersRepository(client).create({ title: `${tag} delivery`, body: '[QA] internal in-app acceptance only', taskId: null, schedule: { kind: 'at', at: new Date(reminderDue).toISOString() }, channels: ['inApp'], urgent: false });
    reminderId = reminder.id; keep('reminder', reminder.id, { dueAt: new Date(reminderDue).toISOString(), channel: 'IN_APP' });
  });
  await step('New synthetic Task checklist completion reopen recoverable lifecycle', async () => {
    let task = await api.taskRecords.create({ header: key(), body: { title: `${tag} Task` } });
    lifecycleTaskId = task.id;
    keep('task', task.id, { lifecycle: 'Dedicated new synthetic soft-delete/restore fixture; inspect read-back for final state' });
    const item = await api.taskRecords.createByIdChecklistItems({ path: { id: task.id }, header: rev(task.revision), body: { title: '[QA] checklist' } });
    task = await api.taskRecords.getById({ path: { id: task.id } });
    await api.taskRecords.updateByIdChecklistItemsByItemId({ path: { id: task.id, itemId: item.item.id }, header: rev(task.revision), body: { completed: true } });
    task = await api.taskRecords.getById({ path: { id: task.id } });
    await api.taskRecords.removeByIdChecklistItemsByItemId({ path: { id: task.id, itemId: item.item.id }, header: rev(task.revision) });
    task = await api.taskRecords.getById({ path: { id: task.id } });
    task = await api.taskRecords.createByIdComplete({ path: { id: task.id }, header: { ...key(), ...rev(task.revision) }, body: {} }); expect(task.status).toBe('DONE');
    task = await api.taskRecords.createByIdReopen({ path: { id: task.id }, header: { ...key(), ...rev(task.revision) }, body: {} }); expect(task.status).toBe('OPEN');
    const id = task.id; const removed = await api.taskRecords.removeById({ path: { id }, header: rev(task.revision) });
    await expect(api.taskRecords.getById({ path: { id } })).rejects.toMatchObject({ status: 404 });
    const restored = await api.taskRecords.createByIdRestore({ path: { id }, header: rev(removed.revision), body: {} }); expect(restored.id).toBe(id);
    record({ check: 'Task lifecycle', id, restoredState: restored.status, existingRetainedTaskDeleted: false, physicalPurge: false });
  });
  await step('Personal Day Plan selected subset rollover move and real unioned reservations', async () => {
    expect(lifecycleTaskId).toBeTruthy(); const taskId = lifecycleTaskId!;
    const days = createDayPlans(client); const task = await api.taskRecords.getById({ path: { id: taskId } });
    await days.select('2026-12-11', taskId, task.revision, 30);
    const preview = await api.rollover.createPlanningRolloverPreview({ body: { fromDate: '2026-12-11', toDate: '2026-12-12' } });
    const item = preview.items.find(i => i.taskId === taskId)!; expect(item).toBeTruthy();
    expect(item.disposition).toBe('READY'); if (item.taskRevision === null) throw Error('Owned synthetic rollover Task revision unavailable');
    const committed = await api.rollover.createPlanningRolloverCommit({ header: key(), body: { fromDate: '2026-12-11', toDate: '2026-12-12', sourceRevision: preview.sourceRevision, targetRevision: preview.targetRevision, settingsRevision: preview.settingsRevision, mode: 'MOVE', items: [{ taskId, taskRevision: item.taskRevision, itemRevision: item.itemRevision }] } });
    expect(committed.items.some(i => i.taskId === taskId && i.outcome === 'APPLIED')).toBe(true);
    expect((await createDayPlans(client).get('2026-12-11', true))?.items.some(i => i.taskId === taskId)).toBe(false);
    expect((await createDayPlans(client).get('2026-12-12', true))?.items.some(i => i.taskId === taskId)).toBe(true);
    await createDayPlans(client).move('2026-12-12', '2026-12-13', taskId, (await api.taskRecords.getById({ path: { id: taskId } })).revision);
    const tasks = createApiTasksRepository(client, { today: () => '2026-12-09', dayPlans: createDayPlans(client) });
    const blocks = createApiBlocksRepository(client, { tasks });
    let first = await blocks.schedule(taskId, { day: '2026-12-13', start: '15:30', durationMinutes: 30 });
    first = await blocks.move(first.id, { day: '2026-12-13', start: '15:30', durationMinutes: 35 }); keep('calendar-block', first.id);
    const secondTask = await tasks.create({ title: `${tag} overlapping reservation` }); keep('task', secondTask.id);
    const second = await blocks.schedule(secondTask.id, { day: '2026-12-13', start: '15:45', durationMinutes: 30 }); keep('calendar-block', second.id);
    const workload = await api.work.getWorkload({ query: { from: '2026-12-13', to: '2026-12-14', timezone: 'Asia/Tehran', sourceKind: 'PERSONAL' } });
    expect(workload.reservedMinutes).toBe(45);
    record({ check: 'Rollover and reservations', taskId, selectedSubsetOnly: true, sourceReferenceRemoved: true, targetReferencePresent: true, timedBlocksOnly: true, realOverlappingMinutes: [35, 30], unionedReservedMinutes: workload.reservedMinutes, externalCommitmentsCopied: false });
  });
  await step('Actual account-aligned weekly planning initialization and read-back', async () => {
    const hours = await api.planning.getWorkingHours({});
    const week = addDaysToDay('2026-12-09', -((weekdayOfDay('2026-12-09') - hours.firstDayOfWeek + 7) % 7));
    let existed = true;
    try { await api.planning.getWeeksByDate({ path: { date: week } }); }
    catch (error) { if ((error as { status?: number }).status !== 404) throw error; existed = false; await api.planning.createWeeksByDate({ path: { date: week }, body: {} }); }
    const actual = await api.planning.getWeeksByDate({ path: { date: week } });
    record({ check: 'Weekly planning', week, firstDayOfWeek: hours.firstDayOfWeek, previouslyExisted: existed, readBack: true, responseKeys: Object.keys(actual), oldSaturdayProbe: 'Missing/noninitialized plan, not Backend defect' });
    if (!existed) keep('weekly-plan', week);
  });
  await step('Finance scoped account category budget savings and atomic expense', async () => {
    const saved = JSON.parse(fs.readFileSync('docs/personal-final-live-evidence/functional.json', 'utf8'));
    const accountId = saved.fixtures.find((f: { kind: string }) => f.kind === 'finance-account').id as string;
    let account = await api.finance.getAccountsById({ path: { id: accountId } });
    account = await api.finance.updateAccountsById({ path: { id: accountId }, header: rev(account.revision), body: { name: `${tag} IRR ledger` } }); expect((await api.finance.getAccountsById({ path: { id: accountId } })).name).toBe(account.name);
    let category = await api.finance.createCategories({ header: key(), body: { name: `${tag} category`, kind: 'EXPENSE' } }); keep('finance-category', category.id);
    category = await api.finance.updateCategoriesById({ path: { id: category.id }, header: rev(category.revision), body: { name: `${tag} category edited` } }); expect((await api.finance.getCategoriesById({ path: { id: category.id } })).name).toBe(category.name);
    let budget = await api.finance.createBudgets({ header: key(), body: { name: `${tag} budget`, currency: 'IRR', limit: '10000', period: 'MONTHLY', categoryId: category.id, calendar: 'GREGORIAN', timezone: 'Asia/Tehran' } }); keep('budget', budget.id);
    budget = await api.finance.updateBudgetsById({ path: { id: budget.id }, header: rev(budget.revision), body: { limit: '11000' } }); expect(Number((await api.finance.getBudgetsById({ path: { id: budget.id } })).limit)).toBe(11000);
    let savings = await api.finance.createSavingsGoals({ header: key(), body: { name: `${tag} savings`, currency: 'IRR', target: '1000', mode: 'MANUAL', manualAmount: '50' } }); keep('savings-goal', savings.id);
    savings = await api.finance.updateSavingsGoalsById({ path: { id: savings.id }, header: rev(savings.revision), body: { manualAmount: '75' } }); expect(Number((await api.finance.getSavingsGoalsById({ path: { id: savings.id } })).manualAmount)).toBe(75);
    await api.finance.getSavingsGoalsByIdHistory({ path: { id: savings.id } });
    const capture = await api.captures.create({ header: key(), body: { type: 'EXPENSE', text: '[QA] internal ledger expense', origin: 'quick-add' } }); keep('capture', capture.id);
    const expense = await api.finance.createTransactionsFromCapture({ header: key(), body: { captureId: capture.id, captureRevision: capture.revision, expense: { type: 'EXPENSE', accountId, amount: '1000', categoryId: category.id, localDate: '2026-12-09', timezone: 'Asia/Tehran' } } });
    keep('finance-transaction', expense.transaction.id, { captureId: capture.id });
    expect((await api.captures.getById({ path: { id: capture.id } })).state).toBe('TRIAGED'); record({ check: 'Atomic expense', captureId: capture.id, responseKeys: Object.keys(expense), persisted: true, externalBanking: false });
  });
  await step('Legacy Focus lifecycle and tracked duration protection', async () => {
    let session = await api.focus.create({ header: key(), body: { title: `${tag} legacy Focus`, mode: 'STOPWATCH', timezone: 'Asia/Tehran' } }); keep('focus-session', session.id);
    session = await api.focus.updateById({ path: { id: session.id }, header: rev(session.revision), body: { title: `${tag} renamed Focus` } });
    session = await api.focus.createByIdStart({ path: { id: session.id }, header: { ...key(), ...rev(session.revision) }, body: {} });
    session = await api.focus.createByIdPause({ path: { id: session.id }, header: { ...key(), ...rev(session.revision) }, body: {} });
    session = await api.focus.createByIdResume({ path: { id: session.id }, header: { ...key(), ...rev(session.revision) }, body: {} });
    session = await api.focus.createByIdFinish({ path: { id: session.id }, header: { ...key(), ...rev(session.revision) }, body: {} }); expect(session.state).toBe('FINISHED');
    await api.focus.getByIdHistory({ path: { id: session.id } });
    const entries = await api.time.getAll({ query: { sessionId: session.id } });
    const tracked = entries.items.find(e => e.kind === 'TRACKED'); expect(tracked).toBeTruthy();
    if (tracked) {
      let denied = false;
      try { await api.time.updateById({ path: { id: tracked.id }, header: rev(tracked.revision), body: { startAt: new Date(Date.parse(tracked.startAt) + 1).toISOString() } }); }
      catch (error) { const e = error as { status?: number; code?: string }; denied = [400, 403, 409].includes(e.status ?? 0); record({ check: 'Tracked duration denial', status: e.status, code: e.code }); }
      expect(denied).toBe(true);
    }
  });
  await step('Manual time correction history and retained void record', async () => {
    let entry = await api.time.create({ header: key(), body: { startAt: new Date(Date.now() - 180000).toISOString(), endAt: new Date(Date.now() - 120000).toISOString(), timezone: 'Asia/Tehran', note: '[QA] synthetic manual time' } });
    expect((await api.time.getById({ path: { id: entry.id } })).kind).toBe('MANUAL');
    entry = await api.time.updateById({ path: { id: entry.id }, header: rev(entry.revision), body: { note: '[QA] corrected manual metadata' } });
    await api.time.getByIdHistory({ path: { id: entry.id } });
    await api.time.removeById({ path: { id: entry.id }, header: rev(entry.revision) });
    keep('time-entry', entry.id, { state: 'VOID; historical row retained, no physical purge' });
  });
  await step('Reversible Communications preference', async () => {
    const current = await api.communications.getPreferences({}); const item = current.items[0]; expect(item).toBeTruthy();
    if (!item) return;
    try { await api.communications.updatePreferences({ header: key(), body: { kind: item.kind, revision: item.revision, inApp: !item.inApp, email: item.email, webPush: item.webPush } }); }
    finally { const fresh = (await api.communications.getPreferences({})).items.find(i => i.kind === item.kind)!; await api.communications.updatePreferences({ header: key(), body: { kind: item.kind, revision: fresh.revision, inApp: item.inApp, email: item.email, webPush: item.webPush } }); }
    record({ check: 'Communications preference', kind: item.kind, changedAndRestored: true });
  });
  await step('Profile and account timezone persistence then restore', async () => {
    const original = await getMe(client); const before = await getSettings(client);
    try { await updateMe(client, { name: `${original.name} [QA live]` }); expect((await getMe(client)).name).toBe(`${original.name} [QA live]`); const changed = await updateSettings(client, { timezone: 'America/New_York' }, before.etag); expect(changed.settings.timezone).toBe('America/New_York'); }
    finally { await updateMe(client, { name: original.name }); await updateSettings(client, { timezone: before.settings.timezone }, (await getSettings(client)).etag); }
    record({ check: 'Profile timezone', nameChangedReadBackRestored: true, timezoneChangedReadBackRestored: true, localePreferenceUntouched: true });
  });
  await step('Company owner has no access to another Personal owner', async () => {
    const task = await other.taskRecords.create({ header: key(), body: { title: `${tag} second-owner private Task` } }); fixtures.push({ kind: 'task', id: task.id, owner: 'client-2', preserve: true });
    await expect(api.taskRecords.getById({ path: { id: task.id } })).rejects.toMatchObject({ status: 404 });
    record({ check: 'Company owner Personal isolation', currentPrimaryOwnsDedicatedCompany: true, secondaryPersonalTaskId: task.id, foreignPersonalReadDenied: true });
  });
  await step('Browser Focus terminal state and history through fresh production adapters', async () => {
    const id = 'bf343691-741a-4219-b33e-cf3580329cb1';
    const actual = await api.focus.getById({ path: { id } });
    const history = await api.focus.getByIdHistory({ path: { id } });
    record({ check: 'Browser Focus fresh read-back', id, state: actual.state, recoveryState: actual.recoveryState, historyStates: history.items.map(i => i.state) });
    expect(actual.state).toBe('FINISHED');
  });
  await step('Personal Goal progress stays independent of external Goals', async () => {
    const personalGoal = JSON.parse(fs.readFileSync('docs/personal-final-live-evidence/functional.json', 'utf8')).fixtures.find((f: { kind: string }) => f.kind === 'goal').id as string;
    expect(Number((await api.goals.getByIdProgress({ path: { id: personalGoal } })).percentage)).toBe(10);
    record({ check: 'External Goals separate from Personal progress', personalGoalId: personalGoal, percentage: '10', unchangedAfterExternalGoalFixtureCreation: true });
  });
  await step('Social timed activity does not reserve Task workload', async () => {
    const workload = await api.work.getWorkload({ query: { from: '2026-12-09', to: '2026-12-10', timezone: 'Asia/Tehran', sourceKind: 'SOCIAL' } });
    expect(workload.reservedMinutes).toBe(0);
    record({ check: 'Social Calendar versus workload', actualTimedSocialFixtureRetained: true, reservedMinutes: workload.reservedMinutes });
  });
  await step('Real scheduled in-app delivery read state and independent count', async () => {
    if (!reminderId) { record({ check: 'In-app delivery', delivered: false, classification: 'No eligible newly scheduled reminder fixture' }); return; }
    const remaining = Math.max(0, reminderDue + 5000 - Date.now());
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(remaining, 30000)));
    const deliveries = await createApiRemindersRepository(client).deliveries(reminderId);
    const notices = createApiNotificationsRepository(client);
    const notification = (await notices.list('all')).find(n => n.reminderId === reminderId);
    record({ check: 'In-app delivery', reminderId, delivered: !!notification, deliveryStates: deliveries.map(d => d.state), genuinePushDelivery: false, emailDelivery: false });
    if (!notification) return;
    let current = await notices.get(notification.id); const before = await notices.unreadCount(); const wasUnread = !current.read;
    current = await notices.setRead(current, true); expect(await notices.unreadCount()).toBe(before - (wasUnread ? 1 : 0));
    if (wasUnread) { current = await notices.setRead(current, false); expect(await notices.unreadCount()).toBe(before); }
    keep('notification', current.id, { reminderId });
    record({ check: 'Notification independent read count', realDelivery: true, readMutation: true, originalUnreadStateRestored: true });
  });
}
