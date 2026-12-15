import fs from 'node:fs';
import { expect } from 'vitest';
import type { ApiClient } from '@/api/client';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { createApiInsightsRepository } from '@/data/api/api-insights-repository';
import { getPersonalSpace } from '@/features/auth/auth-api';

export type Context = {
  client: ApiClient; secondary: ApiClient;
  step: (name: string, run: () => Promise<void>) => Promise<void>;
  fixtures: Record<string, unknown>[];
  record: (fact: object) => void;
};
export async function targetedChecks({ client, step, record }: Context) {
  const api = createApiPersonalGapServices(client);
  const historical = JSON.parse(fs.readFileSync('docs/personal-live-evidence/workflows.json', 'utf8'));
  const capture = historical.fixtures.find((f: { kind: string }) => f.kind === 'capture');
  await step('C01 approved Personal retention catalog', async () => {
    const result = await api.retention.getAll({ query: { context: 'PERSONAL' } });
    expect(result.items).toHaveLength(1);
    record({ check: 'C01 catalog', count: result.items.length, sevenDayGrace: 'accountDeletionGraceDays' in result.items[0] && result.items[0].accountDeletionGraceDays === 7 });
  });
  await step('C01 effective Personal policy', async () => {
    const space = await getPersonalSpace(client);
    const result = await api.personalRetention.getAll({ path: { spaceId: space!.id } });
    expect(result.kind).toBe('PERSONAL'); expect(result.canChange).toBe(false);
    record({ check: 'C01 effective', kind: result.kind, canChange: result.canChange, revision: result.revision, policy: result.policy });
  });
  await step('C02 effective configuration and five required keys', async () => {
    const result = await api.platform.getConfiguration({ query: { clientVersion: 1 } });
    const keys = ['tasks.defaultPriority', 'modules.tasks.enabled', 'modules.files.enabled', 'platform.locale', 'uploads.maxBytes'];
    record({ check: 'C02', items: result.items.filter(i => keys.includes(i.key)).map(i => ({ key: i.key, value: i.value, nextChangeAt: i.nextChangeAt })) });
  });
  await step('Public maintenance production adapter', async () => {
    const result = await api.platform.getMaintenance({});
    expect(typeof result.available).toBe('boolean'); record({ check: 'Maintenance', available: result.available, source: result.source, items: result.items.length });
  });
  await step('C03 deployed Label metadata contract', async () => {
    const result = await api.labels.getAll({ query: { limit: '1', archived: 'false' } });
    record({ check: 'C03 metadata', count: result.items.length, colorExposed: result.items.every(i => 'color' in i), archivedAtExposed: result.items.every(i => 'archivedAt' in i) });
    if (result.items.length) { expect(result.items[0]).toHaveProperty('color'); expect(result.items[0]).toHaveProperty('archivedAt'); }
  });
  await step('C04 Support queue and active category catalog', async () => {
    const queues = await api.support.getQueues({}); const queue = queues.items.find(q => q.active);
    record({ check: 'C04 queue', activeQueues: queues.items.filter(q => q.active).length });
    expect(queue).toBeTruthy();
    if (!queue) return;
    const result = await api.support.getCategories({ query: { queueId: queue.id, limit: 25 } });
    record({ check: 'C04 categories', count: result.items.length, emptyCatalog: result.items.length === 0, continuation: !!result.nextCursor });
  });
  await step('C05 target-specific Moderation reason catalog', async () => {
    const result = await api.moderation.getReasons({ query: { kind: 'TASK', limit: 25 } });
    record({ check: 'C05 reasons', count: result.items.length, emptyCatalog: result.items.length === 0 });
  });
  await step('C06 retained Support evidence state', async () => {
    const ticket = await api.support.getTicketsById({ path: { id: 'ec7e67d6-25dc-40ca-8cdc-aa6202d6518b' } });
    record({ check: 'C06 Support', state: ticket.state, category: ticket.category, evidence: ticket.evidence.map(e => ({ id: e.id, status: e.status ?? null, downloadEligible: e.downloadEligible ?? null })) });
    expect(ticket.evidence.every(e => typeof e.downloadEligible === 'boolean' && ['AVAILABLE', 'UNAVAILABLE', 'PROCESSING', 'SCAN_PENDING'].includes(e.status))).toBe(true);
  });
  await step('C06 retained Moderation evidence state', async () => {
    const report = await api.moderation.getReportsById({ path: { id: '9a47ef66-794c-447f-980c-69b14442f2cf' } });
    record({ check: 'C06 Moderation', state: report.state, evidence: report.evidence.map(e => ({ id: e.id, status: e.status ?? null, downloadEligible: e.downloadEligible ?? null })) });
    expect(report.evidence.every(e => typeof e.downloadEligible === 'boolean' && ['AVAILABLE', 'UNAVAILABLE', 'PROCESSING', 'SCAN_PENDING'].includes(e.status))).toBe(true);
  });
  for (const kind of ['SYSTEM', 'DIRECT', 'GROUP', 'GLOBAL'] as const) await step(`C07 Communications ${kind} kind`, async () => {
    const result = await api.communications.getInbox({ query: { kind, limit: 1 } });
    record({ check: 'C07', kind, count: result.items.length, kindFields: result.items.map(i => i.kind ?? null), nextFilterCursorExposed: 'nextFilterCursor' in result });
    expect(result).toHaveProperty('nextFilterCursor'); expect(result.items.every(i => i.kind === kind)).toBe(true);
  });
  await step('C08 durable Voice cleanup GET on retained Capture', async () => {
    expect(capture?.id).toBeTruthy();
    const result = await api.captures.getByIdVoiceCleanup({ path: { id: capture.id } });
    record({ check: 'C08', captureId: capture.id, operations: result.items.map(i => ({ id: i.id, state: i.state, attempts: i.attempts })), truncated: result.truncated });
  });
  await step('C09-C12 Work aggregate', async () => {
    const result = await api.work.getAggregate({ query: { resourceKind: 'TASK', limit: 1, timezone: 'Asia/Tehran' } });
    record({ check: 'Work aggregate', count: result.items.length, sources: [...new Set(result.items.map(i => i.source.kind))], nextCursor: !!result.nextCursor });
  });
  await step('C09-C12 Calendar aggregate and My Day commitments', async () => {
    const result = await api.sharedCalendar.getAggregate({ query: { from: '2026-12-09', to: '2026-12-10', timezone: 'Asia/Tehran', limit: 1 } });
    record({ check: 'Calendar aggregate', count: result.items.length, sources: [...new Set(result.items.map(i => i.source.kind))] });
  });
  await step('C09-C12 source-authoritative Workload', async () => {
    const result = await api.work.getWorkload({ query: { from: '2026-12-09', to: '2026-12-10', timezone: 'Asia/Tehran' } });
    record({ check: 'Workload', eligible: result.eligibleTaskCount, estimated: result.estimatedMinutes, reservations: result.reservedMinutes });
  });
  const insights = createApiInsightsRepository(client);
  for (const day of ['2026-12-01', '2026-12-09']) for (const pattern of ['focus', 'time', 'signals', 'estimates', 'habits'] as const) await step(`Insights ${pattern} ${day}`, async () => {
    const result = await insights.pattern(pattern, day, '4w');
    expect(['ready', 'collecting', 'unavailable']).toContain(result.status);
    record({ check: 'Insights', pattern, day, status: result.status });
  });
}
