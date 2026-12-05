import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '@/api/client';
import { fakeApi, json, err } from '@/data/api/test-support';
import { LocaleRoot } from '@/features/preferences/locale-root';
import { preferencesForLocale } from '@/features/preferences/preferences-store';
import { setMockPathname } from '@/test/setup';
import { PersonalPlatformNotice } from './platform-notice';
import { PersonalNavigationTelemetry } from './navigation-telemetry';

const runtime = vi.hoisted(() => ({ live: true, client: null as ApiClient | null }));
vi.mock('@/api/runtime', () => ({ isLiveApi: () => runtime.live, getApiClient: () => runtime.client! }));
afterEach(() => { runtime.live = true; });

describe('Personal platform bindings', () => {
  it('renders only Personal maintenance messages, as text in the account language', async () => {
    const api = fakeApi(() => json({ available: true, source: 'DATABASE', generation: '1', observedAt: '2026-12-03T00:00:00Z', items: [
      { versionId: 'personal', bindings: [{ module: 'tasks', operation: 'write' }], messages: { fa: '<b>Personal notice</b>', en: 'English' }, defaultLocale: 'en' },
      { versionId: 'company', bindings: [{ module: 'companies', operation: 'write' }], messages: { fa: 'Other scope' }, defaultLocale: 'fa' },
    ] }));
    runtime.client = api.client;
    const { container } = render(<QueryClientProvider client={new QueryClient()}><LocaleRoot preferences={{ ...preferencesForLocale('fa'), currency: 'toman' }}><PersonalPlatformNotice /></LocaleRoot></QueryClientProvider>);
    expect(await screen.findByText('<b>Personal notice</b>')).toBeInTheDocument();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.queryByText('Other scope')).not.toBeInTheDocument();
    expect(api.calls).toHaveLength(1);
  });

  it('does not claim healthy status or retry automatically after maintenance endpoint failure', async () => {
    const api = fakeApi(() => err(503)); runtime.client = api.client;
    const client = new QueryClient();
    const { container } = render(<QueryClientProvider client={client}><LocaleRoot preferences={{ ...preferencesForLocale('en'), currency: 'toman' }}><PersonalPlatformNotice /></LocaleRoot></QueryClientProvider>);
    await waitFor(() => expect(client.getQueryState(['platform-maintenance'])?.status).toBe('error'));
    expect(container).toHaveTextContent('Platform status could not be confirmed.');
    expect(api.calls).toHaveLength(1);
  });

  it('records only approved coarse navigation, skips private Journal and avoids duplicate task-detail events', async () => {
    const api = fakeApi(() => json({ accepted: true })); runtime.client = api.client;
    setMockPathname('/personal/tasks/private-task-id?secret=hidden');
    const view = render(<PersonalNavigationTelemetry />);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    setMockPathname('/personal/tasks/another-id'); view.rerender(<PersonalNavigationTelemetry />);
    expect(api.calls).toHaveLength(1);
    setMockPathname('/personal/journal/1405-09-12'); view.rerender(<PersonalNavigationTelemetry />);
    expect(api.calls).toHaveLength(1);
    setMockPathname('/personal/tasks'); view.rerender(<PersonalNavigationTelemetry />);
    await waitFor(() => expect(api.calls).toHaveLength(2));
    for (const call of api.calls) {
      expect(Object.keys(call.body).sort()).toEqual(['eventId', 'page']);
      expect(call.body.page).toBe('tasks');
      expect(call.body.eventId).toMatch(/^[a-f0-9-]{36}$/);
    }
  });

  it('never sends product telemetry from demo mode', () => {
    const api = fakeApi(() => json({ accepted: true })); runtime.client = api.client; runtime.live = false;
    setMockPathname('/personal/tasks'); render(<PersonalNavigationTelemetry />);
    expect(api.calls).toEqual([]);
  });
});
