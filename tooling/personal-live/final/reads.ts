import fs from 'node:fs';
import { expect } from 'vitest';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { createApiProjectDirectory } from '@/data/api/api-project-directory-repository';
import { createApiTeamRepositories } from '@/data/api/api-team-repositories';
import { createApiCompanyRepository } from '@/data/api/api-company-repository';
import { createApiSocial } from '@/data/api/api-social-repository';
import { getMe } from '@/features/auth/auth-api';
import type { Context } from './targeted';

export async function readChecks({ client, secondary, step, record }: Context) {
  const api = createApiPersonalGapServices(client);
  const inventory = JSON.parse(fs.readFileSync('docs/personal-c01-c12-evidence/acceptance-inventory.json', 'utf8'));
  const manifest = JSON.parse(fs.readFileSync('docs/personal-c01-c12-evidence/service-bindings.json', 'utf8'));
  const spec = JSON.parse(fs.readFileSync('frontend-handoff/openapi.json', 'utf8'));
  const saved = ['targeted', 'functional', 'repairs'].map(n => JSON.parse(fs.readFileSync(`docs/personal-final-live-evidence/${n}.json`, 'utf8')));
  const successful = new Set(saved.flatMap(j => j.requests.filter((r: { status: number; responseSchema?: { valid?: boolean } }) => r.status >= 200 && r.status < 300 && r.responseSchema?.valid === true).map((r: { operation: string }) => r.operation)));
  const fixtures = saved.flatMap(j => j.fixtures);
  const ids = new Map<string, string>();
  for (const f of fixtures) if (!ids.has(f.kind)) ids.set(f.kind, f.id);
  const kindFor = (path: string) => path.startsWith('/api/v1/finance/') ? ({ accounts: 'finance-account', categories: 'finance-category', budgets: 'budget', bills: 'bill', 'savings-goals': 'savings-goal', transactions: 'finance-transaction' } as Record<string, string>)[path.split('/')[4]] : ({ tasks: 'task', habits: 'habit', goals: 'goal', 'life-areas': 'life-area', capture: 'capture', notes: path.includes('/folders') ? 'note-folder' : 'note', moods: 'mood', journal: 'journal', focus: 'focus-session', reminders: 'reminder' } as Record<string, string>)[path.split('/')[3]];
  const serviceMap = api as unknown as Record<string, Record<string, (init: object) => Promise<unknown>>>;
  for (const [family, entries] of Object.entries(manifest) as [string, { method: string; path: string; name: string }[]][]) for (const binding of entries) {
    const operation = `${binding.method.toUpperCase()} ${binding.path}`;
    const row = inventory.operations.find((o: { method: string; path: string }) => `${o.method} ${o.path}` === operation);
    if (binding.method !== 'get' || !row?.uiConnected || row.historicalEvidenceRetained || successful.has(operation) || binding.path.includes('/search')) continue;
    const parameters = spec.paths[binding.path].get.parameters ?? [];
    const path: Record<string, string> = {}; const query: Record<string, unknown> = {};
    let blocked: string | null = null;
    for (const p of parameters) {
      if (p.in === 'header') continue;
      if (p.in === 'path') {
        const value = p.name === 'date' ? (binding.path.includes('/weeks/') ? '2026-12-05' : '2026-12-09') : p.name === 'period' ? '2026-12-09' : p.name === 'id' ? ids.get(kindFor(binding.path)) : undefined;
        if (value) path[p.name] = value; else blocked = `No authorized retained ${p.name} fixture`;
      } else if (p.in === 'query') {
        const known: Record<string, unknown> = { from: '2026-12-09', to: '2026-12-10', fromAt: '2026-12-09T00:00:00Z', toAt: '2026-12-10T00:00:00Z', timezone: 'Asia/Tehran', date: '2026-12-09', weekStartDate: '2026-12-05', grouping: 'DAY', limit: p.schema.type === 'string' ? '1' : 1, clientVersion: 1 };
        if (p.required && !(p.name in known)) blocked = `Requires supported ${p.name} selection`;
        if (p.required || ['limit', 'from', 'to', 'timezone', 'grouping'].includes(p.name)) if (p.name in known) query[p.name] = known[p.name];
      }
    }
    if (blocked) { record({ operation, classification: 'Fixture blocked', reason: blocked, actualAdapter: `${family}.${binding.name}`, executed: false }); continue; }
    await step(`Remaining production read: ${operation}`, async () => {
      const value = await serviceMap[family][binding.name]({ path, query }) as { id?: string; items?: { id?: string }[] } | null;
      expect(value).not.toBeUndefined();
      if (value && Array.isArray(value.items) && value.items[0]?.id) { const kind = kindFor(binding.path); if (kind && !ids.has(kind)) ids.set(kind, value.items[0].id); }
      record({ check: 'Remaining read', operation, actualAdapter: `${family}.${binding.name}`, input: { pathParameterNames: Object.keys(path), query }, itemCount: value && Array.isArray(value.items) ? value.items.length : null, contentsRetained: false });
    });
  }
  for (const sourceKind of ['PERSONAL', 'PROJECT', 'TEAM', 'COMPANY', 'SOCIAL'] as const) await step(`Unified actual source filter ${sourceKind}`, async () => {
    const goals = await api.work.getAggregate({ query: { resourceKind: 'GOAL', sourceKind, limit: 1, timezone: 'Asia/Tehran' } });
    expect(goals.items.every(i => i.source.kind === sourceKind)).toBe(true);
    record({ check: 'Source filter', sourceKind, goalCount: goals.items.length, positiveProjection: goals.items.length > 0 });
  });
  await step('Unified opaque continuation source and actor isolation', async () => {
    const query = { resourceKind: 'GOAL' as const, limit: 1, timezone: 'Asia/Tehran' };
    const first = await api.work.getAggregate({ query });
    if (!first.nextCursor) { record({ check: 'Aggregate pagination', result: 'Fixture blocked: no second page' }); return; }
    const next = await api.work.getAggregate({ query: { ...query, cursor: first.nextCursor } });
    const identities = [...first.items, ...next.items].map(i => `${i.resourceType}:${i.id}`);
    expect(new Set(identities).size).toBe(identities.length);
    await expect(api.work.getAggregate({ query: { ...query, sourceKind: 'PROJECT', cursor: first.nextCursor } })).rejects.toMatchObject({ status: 400 });
    await expect(createApiPersonalGapServices(secondary).work.getAggregate({ query: { ...query, cursor: first.nextCursor } })).rejects.toMatchObject({ status: 400 });
    record({ check: 'Aggregate pagination', continued: true, compositeDistinct: true, changedFilterRejected: true, changedActorRejected: true });
  });
  const me = await getMe(client);
  const summary = (value: object) => Object.fromEntries(Object.entries(value).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, (v as { id?: string }[]).map(i => ({ id: i.id ?? null }))]));
  await step('Existing authorized Project fixture directory', async () => record({ check: 'Project directory', directory: summary(await createApiProjectDirectory(client).listAccessible()) }));
  await step('Existing authorized Team fixture directory', async () => record({ check: 'Team directory', directory: summary(await createApiTeamRepositories(client).teams.listAccessible()) }));
  await step('Existing authorized Company fixture directory', async () => record({ check: 'Company directory', directory: summary(await createApiCompanyRepository(client).list()) }));
  await step('Existing authorized Social fixture directory', async () => record({ check: 'Social directory', directory: summary(await createApiSocial(client, { id: me.id, name: me.name }).groups.directory()) }));
  for (const context of ['PROJECT', 'TEAM', 'COMPANY', 'SOCIAL_GROUP'] as const) await step(`Existing ordinary ${context} fixture creation policy`, async () => {
    const catalog = await api.retention.getAll({ query: { context } });
    record({ check: 'Source fixture prerequisite', context, policies: catalog.items.length, uniquePolicyAvailable: catalog.items.length === 1 });
  });
}
