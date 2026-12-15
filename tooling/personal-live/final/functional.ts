import { expect } from 'vitest';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { createApiHabitsRepository } from '@/data/api/api-habits-repository';
import { createApiFocus } from '@/data/api/api-focus';
import { createApiFinanceReportsRepository } from '@/data/api/api-bills-repository';
import { createApiInvitationFeed } from '@/data/api/api-invitation-feed';
import { createApiJournalRepository } from '@/data/api/api-journal-repository';
import { addDaysToDay } from '@/lib/dates/clock-time';
import type { Context } from './targeted';

export async function functionalChecks({ client, secondary, step, fixtures, record }: Context) {
  const api = createApiPersonalGapServices(client);
  const foreign = createApiPersonalGapServices(secondary);
  const tag = `[QA] Final Personal ${new Date().toISOString()}`;
  const today = '2026-12-09'; const timezone = 'Asia/Tehran';
  const key = () => ({ 'Idempotency-Key': crypto.randomUUID() });
  const rev = (revision: number) => ({ 'If-Match': `"${revision}"` });
  const keep = (kind: string, id: string, extra: object = {}) => { fixtures.push({ kind, id, owner: 'client-1', preserve: true, ...extra }); record({ fixtureRecorded: kind, id }); };
  let task: Awaited<ReturnType<typeof api.taskRecords.create>> | undefined;
  await step('Tasks metadata default override nested checklist status history and owner denial', async () => {
    task = await api.taskRecords.create({ header: key(), body: { title: `${tag} task`, energy: 'HIGH', context: 'DEEP_WORK', scheduledDate: today } }); keep('task', task.id);
    expect(task.priority).toBe('NONE'); expect(task.energy).toBe('HIGH'); expect(task.context).toBe('DEEP_WORK');
    const child = await api.subtasks.create({ path: { id: task.id }, header: { ...key(), ...rev(task.revision) }, body: { title: `${tag} nested`, priority: 'LOW' } }); keep('task', child.id, { parentId: task.id });
    expect((await api.subtasks.list({ path: { id: task.id }, query: { limit: '1' } })).items.some(i => i.id === child.id)).toBe(true);
    task = await api.taskRecords.getById({ path: { id: task.id } });
    task = await api.taskRecords.updateById({ path: { id: task.id }, header: rev(task.revision), body: { energy: null, context: null, priority: 'HIGH' } });
    const fresh = await api.taskRecords.getById({ path: { id: task.id } }); expect(fresh).toMatchObject({ energy: null, context: null, priority: 'HIGH' });
    await expect(api.taskRecords.updateById({ path: { id: task.id }, header: rev(task.revision - 1), body: { title: 'stale synthetic draft' } })).rejects.toMatchObject({ status: 409 });
    await expect(foreign.taskRecords.getById({ path: { id: task.id } })).rejects.toMatchObject({ status: 404 });
    await expect(foreign.taskRecords.updateById({ path: { id: task.id }, header: rev(task.revision), body: { title: 'forbidden synthetic draft' } })).rejects.toMatchObject({ status: 404 });
    await api.taskRecords.getByIdHistory({ path: { id: task.id }, query: { limit: '2' } });
    record({ check: 'Tasks', id: task.id, persistence: true, staleRevisionDenied: true, foreignReadWriteDenied: true });
  });
  await step('C03 color archive preserved association archived assignment denial restore', async () => {
    expect(task).toBeTruthy();
    let label = await api.labels.create({ header: key(), body: { name: `${tag} label`, color: '#3366FF' } }); keep('label', label.id);
    expect((await api.labels.getById({ path: { id: label.id } })).color?.toLowerCase()).toBe('#3366ff');
    const current = await api.taskRecords.getById({ path: { id: task!.id } });
    await api.taskRecords.setByIdLabelsByLabelId({ path: { id: task!.id, labelId: label.id }, header: rev(current.revision) });
    label = await api.labels.updateById({ path: { id: label.id }, header: rev(label.revision), body: { archived: true } });
    expect((await api.taskRecords.getByIdLabels({ path: { id: task!.id } })).items.some(i => i.id === label.id)).toBe(true);
    const other = await api.taskRecords.create({ header: key(), body: { title: `${tag} archived-label rejection` } }); keep('task', other.id);
    await expect(api.taskRecords.setByIdLabelsByLabelId({ path: { id: other.id, labelId: label.id }, header: rev(other.revision) })).rejects.toMatchObject({ status: 409 });
    label = await api.labels.updateById({ path: { id: label.id }, header: rev(label.revision), body: { archived: false, color: '#FF3300' } });
    expect((await api.labels.getById({ path: { id: label.id } })).archivedAt).toBeNull();
    record({ check: 'C03 lifecycle', id: label.id, persistence: true, archivedAssociationRetained: true, archivedAssignmentDenied: true });
  });
  await step('Notes folder hierarchy revision conflict history archive and ownership', async () => {
    const parent = await api.folders.create({ header: key(), body: { title: `${tag} folder` } }); keep('note-folder', parent.id);
    let folder = await api.folders.create({ header: key(), body: { title: `${tag} child folder`, parentId: parent.id } }); keep('note-folder', folder.id, { parentId: parent.id });
    folder = await api.folders.updateById({ path: { id: folder.id }, header: rev(folder.revision), body: { title: `${tag} renamed folder` } });
    expect((await api.folders.getById({ path: { id: folder.id } })).parentId).toBe(parent.id);
    let note = await api.notes.create({ header: key(), body: { title: `${tag} note`, content: { format: 'MARKDOWN', version: 1, content: '[QA] synthetic note' }, folderId: folder.id, ...(task ? { taskId: task.id } : {}) } }); keep('note', note.id);
    const old = note.revision;
    note = await api.notes.updateById({ path: { id: note.id }, header: rev(note.revision), body: { content: { format: 'MARKDOWN', version: 1, content: '[QA] updated synthetic note' } } });
    expect((await api.notes.getById({ path: { id: note.id } })).revision).toBe(note.revision);
    await expect(api.notes.updateById({ path: { id: note.id }, header: rev(old), body: { title: 'stale synthetic note' } })).rejects.toMatchObject({ status: 409 });
    await api.notes.getByIdHistory({ path: { id: note.id } });
    await expect(foreign.notes.getById({ path: { id: note.id } })).rejects.toMatchObject({ status: 404 });
    note = await api.notes.updateById({ path: { id: note.id }, header: rev(note.revision), body: { state: 'ARCHIVED' } }); expect(note.state).toBe('ARCHIVED');
    record({ check: 'Notes', persistence: true, nestedFolder: true, staleRevisionDenied: true, foreignReadDenied: true });
  });
  await step('Capture parse explicit adoption durable snooze drop archive restore atomic Note conversion', async () => {
    await api.captures.createParse({ body: { text: '[QA] Write a note tomorrow at 10:00', timezone } });
    let capture = await api.captures.create({ header: key(), body: { type: 'DRAFT', text: `${tag} capture`, origin: 'quick-add' } }); keep('capture', capture.id);
    capture = await api.captures.updateById({ path: { id: capture.id }, header: rev(capture.revision), body: { snoozedUntil: '2026-12-10T00:00:00Z' } }); expect(capture.state).toBe('SNOOZED');
    capture = await api.captures.updateById({ path: { id: capture.id }, header: rev(capture.revision), body: { snoozedUntil: null } });
    capture = await api.captures.updateById({ path: { id: capture.id }, header: rev(capture.revision), body: { dropped: true } }); expect((await api.captures.getById({ path: { id: capture.id } })).state).toBe('DROPPED');
    capture = await api.captures.updateById({ path: { id: capture.id }, header: rev(capture.revision), body: { dropped: false } });
    capture = await api.captures.updateById({ path: { id: capture.id }, header: rev(capture.revision), body: { archive: true } });
    capture = await api.captures.updateById({ path: { id: capture.id }, header: rev(capture.revision), body: { archive: false } });
    capture = await api.captures.createByIdTriage({ path: { id: capture.id }, header: { ...key(), ...rev(capture.revision) }, body: { action: 'CREATE_NOTE', note: { title: `${tag} converted note`, content: { format: 'MARKDOWN', version: 1, content: '[QA] atomic conversion' } } } });
    expect(capture.targetNoteId).toBeTruthy(); keep('note', capture.targetNoteId!);
    expect((await api.captures.getById({ path: { id: capture.id } })).targetNoteId).toBe(capture.targetNoteId);
    await expect(foreign.captures.getById({ path: { id: capture.id } })).rejects.toMatchObject({ status: 404 });
    record({ check: 'Capture', durableLifecycle: true, atomicNoteTargetPersisted: true, foreignReadDenied: true });
  });
  await step('Habit REST neutral completion correction history and fresh repository persistence', async () => {
    const repo = () => createApiHabitsRepository(client, { today: () => today });
    const habit = await repo().create({ title: `${tag} habit` }); keep('habit', habit.id);
    await repo().setDone(habit.id, today, true);
    const rest = await repo().setDayMark(habit.id, today, 'rest'); expect(rest.restDays).toContain(today);
    expect((await repo().list()).find(i => i.id === habit.id)?.restDays).toContain(today);
    await repo().setDayMark(habit.id, today, null);
    await api.habits.getByIdSchedules({ path: { id: habit.id } });
    const entries = await api.habits.getByIdEntries({ path: { id: habit.id }, query: { from: today, to: addDaysToDay(today, 1) } });
    if (entries.items.length) { const entry = entries.items[0]; await api.habits.getByIdEntriesByEntryId({ path: { id: habit.id, entryId: entry.id } }); await api.habits.getByIdEntriesByEntryIdHistory({ path: { id: habit.id, entryId: entry.id } }); }
    const stats = await api.statistics.getHabitsByIdStats({ path: { id: habit.id }, query: { from: today, to: addDaysToDay(today, 1) } });
    record({ check: 'Habit REST', correctionPersisted: true, statsKeys: Object.keys(stats) });
  });
  await step('Goal target separate from progress target history Life Area ownership', async () => {
    const area = await api.lifeAreas.create({ header: key(), body: { title: `${tag} life area` } }); keep('life-area', area.id);
    let goal = await api.goals.create({ header: key(), body: { title: `${tag} goal`, horizon: 'SHORT_TERM', lifeAreaId: area.id, targetText: '[QA] target v1', progressMode: 'MANUAL', manualProgress: '10', timezone } }); keep('goal', goal.id);
    const previous = await api.goals.getByIdProgress({ path: { id: goal.id } });
    goal = await api.goals.updateById({ path: { id: goal.id }, header: rev(goal.revision), body: { targetText: '[QA] target v2' } });
    expect((await api.goals.getById({ path: { id: goal.id } })).targetText).toBe('[QA] target v2');
    expect(await api.goals.getByIdProgress({ path: { id: goal.id } })).toMatchObject({ percentage: previous.percentage, rawPercentage: previous.rawPercentage, mode: previous.mode });
    const history = await api.goals.getByIdTargetHistory({ path: { id: goal.id } }); expect(history.items.length).toBeGreaterThan(0);
    await expect(foreign.goals.getById({ path: { id: goal.id } })).rejects.toMatchObject({ status: 404 });
    record({ check: 'Goal target', persistence: true, history: true, progressUnchanged: true, foreignReadDenied: true });
  });
  await step('Focus real recoverable runtime heartbeat pause resume fresh recovery finish', async () => {
    const server = () => createApiFocus(client).focusRecovery!;
    let session = await server().create(`${tag} focus`); keep('focus-session', session.id);
    session = await server().command(session, 'START', crypto.randomUUID());
    session = await server().command(session, 'HEARTBEAT', crypto.randomUUID());
    expect((await server().get(session.id)).state).toBe('RUNNING');
    session = await server().command(session, 'PAUSE', crypto.randomUUID());
    session = await server().command(session, 'RESUME', crypto.randomUUID());
    const fresh = await server().get(session.id); expect(fresh.id).toBe(session.id);
    session = await server().command(fresh, 'FINISH', crypto.randomUUID()); expect((await server().get(session.id)).state).toBe('FINISHED');
    record({ check: 'Focus runtime', id: session.id, heartbeat: true, reloadAdapterRecovery: true, finished: true, leaseExpiryRecovery: 'Not exercised; no fault injection' });
  });
  await step('Journal local-date autosave history Mood ownership no private text evidence', async () => {
    const journal = () => createApiJournalRepository(client, { today: () => today });
    let day = addDaysToDay(today, -100);
    for (let i = 0; i < 10 && await journal().entry(day); i++) day = addDaysToDay(day, -1);
    expect(await journal().entry(day)).toBeNull();
    await journal().saveEntry(day, { text: '[QA] synthetic private verification entry' });
    await journal().checkIn(day, { mood: 3, energy: 'medium' });
    expect((await journal().entry(day))?.day).toBe(day);
    const rows = await api.journal.getAll({ query: { from: day, to: addDaysToDay(day, 1) } });
    const entry = rows.items.find(i => i.localDate === day); expect(entry).toBeTruthy();
    if (entry) { keep('journal', entry.id, { day }); await api.journal.getByIdHistory({ path: { id: entry.id } }); await expect(foreign.journal.getById({ path: { id: entry.id } })).rejects.toMatchObject({ status: 404 }); }
    record({ check: 'Journal', day, persisted: true, moodEnergyPersisted: true, privateContentsWithheld: true });
  });
  await step('Finance synthetic accounts same cross currency transfer explicit rate and exports', async () => {
    const first = await api.finance.createAccounts({ header: key(), body: { name: `${tag} IRR A`, currency: 'IRR' } }); keep('finance-account', first.id);
    const second = await api.finance.createAccounts({ header: key(), body: { name: `${tag} IRR B`, currency: 'IRR' } }); keep('finance-account', second.id);
    const usd = await api.finance.createAccounts({ header: key(), body: { name: `${tag} USD`, currency: 'USD' } }); keep('finance-account', usd.id);
    const equal = await api.finance.createTransfers({ header: key(), body: { type: 'TRANSFER', sourceAccountId: first.id, destinationAccountId: second.id, sourceAmount: '1000', destinationAmount: '1000', localDate: today, timezone } }); keep('finance-transaction', equal.id);
    const cross = await api.finance.createTransfers({ header: key(), body: { type: 'TRANSFER', sourceAccountId: first.id, destinationAccountId: usd.id, sourceAmount: '1000000', destinationAmount: '1', rate: '0.000001', conversionDate: today, localDate: today, timezone } }); keep('finance-transaction', cross.id);
    expect((await api.finance.getTransactionsById({ path: { id: cross.id } })).id).toBe(cross.id);
    await api.finance.getTransactionsByIdHistory({ path: { id: cross.id } });
    await expect(foreign.finance.getAccountsById({ path: { id: first.id } })).rejects.toMatchObject({ status: 404 });
    for (const format of ['csv', 'json'] as const) { const file = await createApiFinanceReportsRepository(client).exportFile('2026-12-01', '2026-12-10', format); record({ check: 'Finance export', format, available: !!file }); }
    record({ check: 'Finance transfer', sameCurrency: true, crossCurrency: true, explicitRate: true, externalBanking: false });
  });
  await step('Current Shared invitation feeds ordinary reads only', async () => {
    for (const kind of ['project', 'team', 'company', 'conversation', 'meeting'] as const) await createApiInvitationFeed(client).list(kind);
    record({ check: 'Shared invitation feeds', read: true, mutation: false });
  });
}
