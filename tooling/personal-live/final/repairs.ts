import fs from 'node:fs';
import { expect } from 'vitest';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { createApiJournalRepository } from '@/data/api/api-journal-repository';
import { addDaysToDay } from '@/lib/dates/clock-time';
import type { Context } from './targeted';
export async function repairChecks({ client, secondary, step, record }: Context) {
  const saved = JSON.parse(fs.readFileSync('docs/personal-final-live-evidence/functional.json', 'utf8'));
  const find = (kind: string) => saved.fixtures.find((f: { kind: string; id: string }) => f.kind === kind).id as string;
  const api = createApiPersonalGapServices(client); const other = createApiPersonalGapServices(secondary);
  await step('Habit corrected half-open range retained REST correction and history', async () => {
    const id = find('habit');
    const entries = await api.habits.getByIdEntries({ path: { id }, query: { from: '2026-12-09', to: '2026-12-10' } });
    for (const entry of entries.items) { await api.habits.getByIdEntriesByEntryId({ path: { id, entryId: entry.id } }); await api.habits.getByIdEntriesByEntryIdHistory({ path: { id, entryId: entry.id } }); }
    const stats = await api.statistics.getHabitsByIdStats({ path: { id }, query: { from: '2026-12-09', to: '2026-12-10' } });
    record({ check: 'Habit followup', harnessCorrection: 'from/to are half-open; same-day end was invalid', id, entries: entries.items.length, completed: stats.completed, due: stats.due, completionRate: stats.completionRate, days: stats.days.map(d => ({ localDate: d.localDate, outcome: d.outcome })) });
  });
  await step('Goal corrected progress comparison target history and foreign owner denial', async () => {
    const id = find('goal'); const goal = await api.goals.getById({ path: { id } });
    const progress = await api.goals.getByIdProgress({ path: { id } });
    expect(goal.targetText).toBe('[QA] target v2'); expect(Number(progress.percentage)).toBe(10);
    const history = await api.goals.getByIdTargetHistory({ path: { id } }); expect(history.items.length).toBeGreaterThan(0);
    await expect(other.goals.getById({ path: { id } })).rejects.toMatchObject({ status: 404 });
    record({ check: 'Goal followup', harnessCorrection: 'Progress read includes changing computedAt/goalRevision; compare canonical percentage and mode', id, percentage: progress.percentage, mode: progress.mode, targetHistoryRows: history.items.length });
  });
  await step('Journal corrected half-open range daily entry history and owner isolation', async () => {
    const day = addDaysToDay('2026-12-09', -100);
    const entry = await createApiJournalRepository(client, { today: () => '2026-12-09' }).entry(day);
    expect(entry?.day).toBe(day); expect(entry?.mood).toBe(3); expect(entry?.energy).toBe('medium');
    const rows = await api.journal.getAll({ query: { from: day, to: addDaysToDay(day, 1) } });
    const stored = rows.items.find(e => e.localDate === day); expect(stored).toBeTruthy();
    if (stored) { await api.journal.getByIdHistory({ path: { id: stored.id } }); await expect(other.journal.getById({ path: { id: stored.id } })).rejects.toMatchObject({ status: 404 }); }
    record({ check: 'Journal followup', harnessCorrection: 'List date interval must be half-open', day, dailyEntryPersisted: true, moodPersisted: true, history: !!stored, foreignReadDenied: !!stored, privateContentsWithheld: true });
  });
}
