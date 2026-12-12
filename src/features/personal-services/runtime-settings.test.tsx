import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeApi, json } from '@/data/api/test-support';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { createMockRepositories } from '@/data/mock';
import { DataProvider } from '@/data/provider';
import type { NotificationPreferences } from '@/data/personal-services';
import { renderWithProviders } from '@/test/render';
import { TestNotification } from './runtime-settings';

const prefs: NotificationPreferences = {
  channels: { inApp: true, email: false, webPush: false }, available: ['inApp'],
  reactivateOnReopen: false, quietStart: null, quietEnd: null, pushPublicKey: null, modules: null,
};
function mount() {
  const api = fakeApi(() => json({ accepted: true }));
  const repositories = { ...createMockRepositories(), personalGap: createApiPersonalGapServices(api.client) };
  renderWithProviders(<DataProvider repositories={repositories}><TestNotification prefs={prefs} /></DataProvider>);
  return api;
}
afterEach(() => vi.unstubAllEnvs());
describe('notification diagnostic environment boundary', () => {
  it('explains the production restriction without offering an unsupported send action', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const api = mount();
    expect(screen.getByText('Test notifications are unavailable on the live service.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send test notification' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(api.calls).toEqual([]);
  });
  it('retains the supported nonproduction diagnostic and distinguishes acceptance from delivery', async () => {
    const api = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Send test notification' }));
    await waitFor(() => expect(api.writes()).toEqual(['POST /notifications/test']));
    expect(api.calls[0].body).toEqual({ channel: 'IN_APP' });
    expect(api.calls[0].key).toBeTruthy();
    expect(await screen.findByText('Test accepted by the API. External delivery is not confirmed.')).toBeInTheDocument();
  });
});
