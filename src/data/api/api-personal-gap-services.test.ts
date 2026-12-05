import { describe, expect, it } from 'vitest';
import { createApiPersonalGapServices } from './api-personal-gap-services';
import { err, fakeApi, json } from './test-support';

describe('Personal gap services use the actual credentialed typed client', () => {
  it('creates a General Note directly with its content and caller-owned idempotency key', async () => {
    const api = fakeApi(call => json({ id: 'note', ...call.body }));
    const services = createApiPersonalGapServices(api.client);
    const body = { title: 'Private note', content: { format: 'MARKDOWN' as const, version: 1 as const, content: '**text**\nsecond line' } };
    expect(await services.notes.create({ header: { 'Idempotency-Key': 'stable-command' }, body })).toMatchObject(body);
    expect(api.calls).toEqual([expect.objectContaining({ method: 'POST', path: '/notes', body, key: 'stable-command' })]);
  });

  it('passes search privacy exclusions, cursor and literal user query without URL interpolation', async () => {
    const api = fakeApi(() => json({ items: [], nextCursor: 'opaque-next' }));
    const service = createApiPersonalGapServices(api.client).search;
    const query = { q: 'a & b / ?', types: 'TASK,NOTE,CAPTURE', includeMood: 'false' as const, includeJournal: 'false' as const, limit: '25', cursor: 'opaque-prev' };
    expect(await service.personal({ query })).toEqual({ items: [], nextCursor: 'opaque-next' });
    expect(api.calls[0].query).toEqual(query);
  });

  it('preserves server conflict and forbidden errors without replaying, returning demo data or mutating another object', async () => {
    for (const status of [403, 409]) {
      const api = fakeApi(() => err(status));
      await expect(createApiPersonalGapServices(api.client).folders.updateById({ path: { id: 'folder' }, header: { 'If-Match': '"3"' }, body: { title: 'changed' } })).rejects.toMatchObject({ status });
      expect(api.calls).toHaveLength(1);
      expect(api.calls[0]).toMatchObject({ ifMatch: '"3"', path: '/notes/folders/folder' });
    }
  });

  it('does not swallow public maintenance failures or substitute a successful response', async () => {
    const api = fakeApi(() => err(503));
    await expect(createApiPersonalGapServices(api.client).platform.getMaintenance({})).rejects.toMatchObject({ status: 503 });
    expect(api.calls).toHaveLength(1);
  });

  it('sends only an approved coarse page and event ID for product navigation', async () => {
    const api = fakeApi(() => json({ accepted: true }));
    await createApiPersonalGapServices(api.client).telemetry.createAnalyticsNavigation({ body: { eventId: '00000000-0000-4000-8000-000000000001', page: 'tasks' } });
    expect(api.calls[0].body).toEqual({ eventId: '00000000-0000-4000-8000-000000000001', page: 'tasks' });
  });
});
