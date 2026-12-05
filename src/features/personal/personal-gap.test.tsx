import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DataProvider } from '@/data/provider';
import { createMockRepositories } from '@/data/mock';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { fakeApi, json, err } from '@/data/api/test-support';
import { QuickNote } from '@/features/sheets/quick-note';
import { CommandPalette } from '@/components/shell/command-palette';
import { NotificationsPopover } from '@/components/shell/notifications-popover';
import { renderWithProviders } from '@/test/render';
import { routerPush, setMockPathname } from '@/test/setup';
import { useInvitationUnreadCount, useMarkInvitationRead } from '@/data/personal-services-queries';
import { createApiClient } from '@/api/client';
import { DEFAULT_PLANNER_SETTINGS } from '@/features/planner-settings/planner-settings';
import { createApiInboxRepository } from '@/data/api/api-inbox-repository';
import { useInboxActions } from '@/features/inbox/use-inbox-actions';
import { resetToasts } from '@/components/ui/toast';

describe('existing Personal surfaces connected to actual adapters (unit transport only)', () => {
  it('Inbox uses atomic triage, never separately creates a task or offers an impossible Undo, and acknowledges a failed duration write', async () => {
    resetToasts();
    const dto = { id: 'capture', revision: 1, type: 'DRAFT', text: 'Follow up tomorrow', state: 'INBOX', targetTaskId: null as string | null, targetNoteId: null, targetJournalId: null, createdAt: '2026-12-03T00:00:00Z' };
    const api = fakeApi(call => {
      if (call.path === '/capture/capture/triage') { dto.state = 'TRIAGED'; dto.targetTaskId = 'server-target'; dto.revision++; }
      return json(dto);
    });
    const repos = createMockRepositories(); repos.inbox = createApiInboxRepository(api.client);
    const create = vi.spyOn(repos.tasks, 'create');
    vi.spyOn(repos.tasks, 'update').mockRejectedValue(new Error('duration unavailable'));
    const outcome = vi.fn();
    function Probe() {
      const actions = useInboxActions({ today: '2026-12-03', onOutcome: outcome });
      return <button onClick={() => void actions.send([{ id: 'capture', text: dto.text, source: 'quick-add', state: 'untriaged', capturedAt: dto.createdAt }], 'task')}>Convert</button>;
    }
    renderWithProviders(<DataProvider repositories={repos}><Probe /></DataProvider>);
    await userEvent.click(screen.getByRole('button', { name: 'Convert' }));
    expect(await screen.findByText('Task created. Its duration could not be saved; review it in Tasks.')).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    expect(api.writes()).toEqual(['POST /capture/capture/triage']);
    expect(outcome).toHaveBeenCalledWith(['capture'], 'task');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });
  it('Quick Note retries the same command after an uncertain response, without creating an archived capture', async () => {
    let failed = false;
    const api = fakeApi(call => {
      if (call.path !== '/notes') return err(404);
      if (!failed) { failed = true; return err(503); }
      return json({ id: 'note', ...call.body });
    });
    const repos = createMockRepositories();
    repos.personalGap = createApiPersonalGapServices(api.client);
    const capture = vi.spyOn(repos.inbox, 'capture');
    const close = vi.fn();
    renderWithProviders(<DataProvider repositories={repos}><QuickNote onClose={close} /></DataProvider>);
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'Remember this\nSecond line');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('alert')).not.toBeEmptyDOMElement());
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveValue('Remember this\nSecond line');
    expect(close).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(api.calls).toHaveLength(2);
    expect(api.calls[0].key).toBe(api.calls[1].key);
    expect(api.calls[1].body).toMatchObject({ title: 'Remember this', content: { format: 'MARKDOWN', content: 'Remember this\nSecond line' } });
    expect(capture).not.toHaveBeenCalled();
  });

  it('palette searches content with privacy exclusions, pages results and uses the existing task route', async () => {
    const api = fakeApi(call => json({ items: [{ kind: 'TASK', id: call.query.cursor ? 'task2' : 'task1', title: call.query.cursor ? 'Other task' : 'Found task', snippet: 'actual content', revision: 1, createdAt: '2026-12-03T00:00:00Z' }], nextCursor: call.query.cursor ? null : 'next' }));
    const repos = createMockRepositories(); repos.personalGap = createApiPersonalGapServices(api.client);
    setMockPathname('/personal/tasks');
    renderWithProviders(<DataProvider repositories={repos}><CommandPalette open onOpenChange={() => {}} /></DataProvider>);
    const user = userEvent.setup();
    await user.type(screen.getByRole('combobox'), 'lease');
    expect(screen.getByRole('combobox')).toHaveAttribute('maxlength', '200');
    expect(await screen.findByRole('option', { name: /Found task/ })).toBeInTheDocument();
    expect(api.calls[0].query).toMatchObject({ q: 'lease', includeJournal: 'false', includeMood: 'false', types: 'TASK,NOTE,GOAL,CAPTURE' });
    await user.click(screen.getByRole('button', { name: /more/i }));
    expect(await screen.findByRole('option', { name: /Other task/ })).toBeInTheDocument();
    expect(api.calls[1].query.cursor).toBe('next');
    await user.click(screen.getByRole('option', { name: /Found task/ }));
    expect(routerPush).toHaveBeenCalledWith('/personal/tasks/task1');
  });

  it('a search failure keeps the navigation commands usable and does not invent local content results', async () => {
    const api = fakeApi(() => err(503));
    const repos = createMockRepositories(); repos.personalGap = createApiPersonalGapServices(api.client);
    setMockPathname('/personal/tasks');
    renderWithProviders(<DataProvider repositories={repos}><CommandPalette open onOpenChange={() => {}} /></DataProvider>);
    await userEvent.type(screen.getByRole('combobox'), 'tasks');
    expect(await screen.findByText(/Content search is unavailable/i)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /^Tasks/ })).toBeInTheDocument();
    expect(api.calls).toHaveLength(1);
  });

  it('closing the palette cancels its private in-flight search; hidden Goals are excluded', async () => {
    let searchSignal: AbortSignal | undefined;
    let searchQuery = '';
    const client = createApiClient({ origin: 'http://api.test', fetch: async (url, init) => {
      searchSignal = init?.signal ?? undefined; searchQuery = String(url);
      return new Promise<Response>((_resolve, reject) => searchSignal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    } });
    const repos = createMockRepositories(); repos.personalGap = createApiPersonalGapServices(client);
    setMockPathname('/personal/tasks');
    const view = renderWithProviders(<DataProvider repositories={repos}><CommandPalette open onOpenChange={() => {}} /></DataProvider>, { plannerSettings: { ...DEFAULT_PLANNER_SETTINGS, modules: { ...DEFAULT_PLANNER_SETTINGS.modules, goals: false } } });
    await userEvent.type(screen.getByRole('combobox'), 'private');
    await waitFor(() => expect(searchSignal).toBeDefined());
    expect(new URL(searchQuery).searchParams.get('types')).toBe('TASK,NOTE,CAPTURE');
    view.rerender(<DataProvider repositories={repos}><CommandPalette open={false} onOpenChange={() => {}} /></DataProvider>);
    await waitFor(() => expect(searchSignal?.aborted).toBe(true));
  });

  it('refreshes authoritative invitation count after mark-read, independently of loaded invitation pages', async () => {
    const repos = createMockRepositories();
    let total = 137;
    repos.invitationFeed.unreadCount = async () => total;
    repos.invitationFeed.markRead = async () => { total = 0; return { readAt: '2026-12-03T00:00:00Z' }; };
    function Probe() {
      const count = useInvitationUnreadCount(); const read = useMarkInvitationRead();
      return <><output data-testid="total">{count.data}</output><button onClick={() => read.mutate({ kind: 'project', id: 'one' })}>Read</button></>;
    }
    renderWithProviders(<DataProvider repositories={repos}><Probe /></DataProvider>);
    await waitFor(() => expect(screen.getByTestId('total')).toHaveTextContent('137'));
    await userEvent.click(screen.getByRole('button', { name: 'Read' }));
    await waitFor(() => expect(screen.getByTestId('total')).toHaveTextContent('0'));
  });

  it('bell uses the server invitation count even when all loaded invitation pages are empty', async () => {
    const repos = createMockRepositories();
    repos.invitationFeed.unreadCount = async () => 137;
    repos.invitationFeed.list = async () => ({ items: [], next: null });
    repos.notifications.unreadCount = async () => 0;
    renderWithProviders(<DataProvider repositories={repos}><NotificationsPopover /></DataProvider>);
    await waitFor(() => expect(screen.getByRole('button', { name: /99/ })).toBeInTheDocument());
  });
});
