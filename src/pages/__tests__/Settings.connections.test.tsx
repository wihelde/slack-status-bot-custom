import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import Settings from '../Settings';
import type { ElectronAPI, TokensPayload } from '../../contracts/ipc';

describe('Slack Workspace settings', () => {
  const getTokens = vi.fn<() => Promise<{ success: true; data: TokensPayload }>>();
  const openSetupLink = vi.fn(async (_link: string) => ({ success: true as const }));
  const connectWebWorkspace = vi.fn<(address: string) => Promise<{ success: true; data: boolean }>>();
  const retryWorkspaceDelivery = vi.fn<(teamId: string) => Promise<{ success: true; data: boolean }>>();
  const reconnectWorkspace = vi.fn<ElectronAPI['reconnectWorkspace']>();
  const removeWorkspace = vi.fn(async (_teamId: string) => ({ success: true as const }));

  beforeEach(() => {
    vi.resetAllMocks();
    window.electronAPI = {
      getTokens,
      openSetupLink,
      connectWebWorkspace,
      retryWorkspaceDelivery,
      reconnectWorkspace,
      removeWorkspace,
      onAppSnapshotChanged: () => () => {},
      getMeetingDnd: async () => ({ success: true, data: false }),
      setMeetingDnd: vi.fn(async () => ({ success: true })),
      getSourceOrder: async () => ({ success: false }),
      getLogLevel: async () => ({ success: false }),
      getAutoLaunch: async () => ({ success: false }),
      getStatusConfiguration: async () => ({ success: true, data: [] }),
    } as unknown as ElectronAPI;
  });

  it('loads and saves the meeting DND preference', async () => {
    getTokens.mockResolvedValue({ success: true, data: { tokens: [], count: 0, connectionError: null, oauthMessage: null, connections: [] } });
    render(<Settings appVersion="2.5.0" />);
    fireEvent.click(await screen.findByRole('button', { name: /Automation/ }));
    expect(screen.getByText(/Slack Status Bot v2.5.0/)).toBeVisible();
    const toggle = screen.getByRole('checkbox', { name: /Automatically enable Do Not Disturb/ });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(window.electronAPI.setMeetingDnd).toHaveBeenCalledWith(true);
  });

  it('shows verified workspace identities and an invalid legacy connection without displaying tokens', async () => {
    getTokens.mockResolvedValue({ success: true, data: {
      tokens: ['xoxp...1234'], count: 1, connectionError: null, oauthMessage: null,
      connections: [
        { teamId: 'T-A', teamName: 'Alpha', userId: 'U-A', userName: 'Alice', state: 'connected' },
        { teamId: null, teamName: null, userId: null, userName: null, state: 'invalid' },
      ],
    } });

    render(<Settings />);

    const alpha = (await screen.findByText('Alpha')).closest<HTMLElement>('.token-item')!;
    expect(within(alpha).getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('Token invalid · Use a Setup Link to reconnect')).toBeInTheDocument();
    expect(screen.queryByText('xoxp...1234')).not.toBeInTheDocument();
  });

  it('lets an administrator generate a credential-free link and a user open it', async () => {
    getTokens.mockResolvedValue({ success: true, data: {
      tokens: [], count: 0, connectionError: null, oauthMessage: null, connections: [],
    } });
    render(<Settings />);

    const create = await screen.findByRole('button', { name: 'Create Setup Link' });
    expect(create.closest('p')).toHaveTextContent('If you manage the Slack app, select Create Setup Link.');
    expect(screen.queryByRole('textbox', { name: 'Slack Client ID' })).not.toBeInTheDocument();
    fireEvent.click(create);
    expect(create).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Slack Client ID').compareDocumentPosition(screen.getByLabelText('Setup Link')))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByRole('link', { name: 'Your Apps in Slack' })).toHaveAttribute('href', 'https://api.slack.com/apps');
    expect(screen.getByLabelText('Slack Client ID')).toHaveAccessibleDescription(/Basic Information → App Credentials/);
    expect(screen.getByLabelText('Workspace ID (optional)')).toHaveAccessibleDescription(/starting with T after \/client\//);
    fireEvent.change(screen.getByLabelText('Slack Client ID'), { target: { value: '123.456' } });
    fireEvent.change(screen.getByLabelText('Workspace ID (optional)'), { target: { value: 'T-ALPHA' } });
    fireEvent.click(screen.getByText('Generate link'));
    const link = screen.getByLabelText('Generated Setup Link') as HTMLInputElement;
    expect(link.value).toBe('slack-status-bot://connect?client_id=123.456&team_id=T-ALPHA');
    expect(link.value).not.toContain('secret');

    fireEvent.change(screen.getByLabelText('Setup Link'), { target: { value: link.value } });
    fireEvent.click(screen.getByText('Connect workspace'));
    expect(openSetupLink).toHaveBeenCalledWith(link.value);
    await waitFor(() => expect(screen.getByLabelText('Setup Link')).toHaveValue(''));
  });

  it('keeps API setup available while adding an independent web workspace', async () => {
    const api = { teamId: 'TAPI', teamName: 'Existing', state: 'connected' as const, userId: 'U1', userName: 'Alice' };
    const payload = { tokens: [], count: 1, connectionError: null, oauthMessage: null, connections: [api] };
    getTokens.mockResolvedValue({ success: true, data: payload });
    connectWebWorkspace.mockResolvedValueOnce({ success: true, data: false }).mockImplementationOnce(async () => {
      getTokens.mockResolvedValue({ success: true, data: {
        ...payload, count: 2, connections: [...payload.connections, {
          teamId: 'TWEB', teamName: 'Browser', state: 'connected', userId: 'U1', userName: 'Alice',
          canReconnect: true, mode: 'web',
        }],
      } });
      return { success: true, data: true };
    });
    render(<Settings />);
    const address = await screen.findByLabelText('Slack workspace address');
    expect(screen.getByText('Choose one connection method per workspace.')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Slack app' })).getByLabelText('Setup Link')).toBeInTheDocument();
    expect(within(screen.getByRole('form', { name: 'Slack web' })).getByLabelText('Slack workspace address')).toBe(address);
    fireEvent.change(address, { target: { value: 'browser.slack.com' } });
    const connect = screen.getByRole('button', { name: 'Connect with Slack web' });
    fireEvent.click(connect);
    await waitFor(() => expect(connect).toBeEnabled());
    expect(address).toHaveValue('browser.slack.com');
    fireEvent.click(connect);
    expect(await screen.findByText('Browser')).toBeInTheDocument();
    expect(screen.getByText('Existing')).toBeInTheDocument();
    expect(screen.getByLabelText('Setup Link')).toBeInTheDocument();
    expect(connectWebWorkspace).toHaveBeenLastCalledWith('browser.slack.com');
    expect(openSetupLink).not.toHaveBeenCalled();
  });

  it('rejects a Slack App ID entered as the workspace ID', async () => {
    getTokens.mockResolvedValue({ success: true, data: {
      tokens: [], count: 0, connectionError: null, oauthMessage: null, connections: [],
    } });
    render(<Settings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Create Setup Link' }));
    fireEvent.change(screen.getByLabelText('Slack Client ID'), { target: { value: '123.456' } });
    fireEvent.change(screen.getByLabelText('Workspace ID (optional)'), { target: { value: 'A0C4A9QNWAX' } });
    fireEvent.click(screen.getByText('Generate link'));

    expect(screen.getByText('Workspace ID must start with T; A identifies a Slack app')).toBeInTheDocument();
    expect(screen.queryByLabelText('Generated Setup Link')).not.toBeInTheDocument();
  });

  it('removes the selected workspace row while leaving the other visible', async () => {
    const alpha = { teamId: 'T-A', teamName: 'Alpha', userId: 'U-A', userName: 'Alice', state: 'connected' as const };
    const beta = { teamId: 'T-B', teamName: 'Beta', userId: 'U-B', userName: 'Bob', state: 'connected' as const };
    getTokens.mockResolvedValue({ success: true, data: {
      tokens: [], count: 2, connections: [alpha, beta], connectionError: null, oauthMessage: null,
    } });
    removeWorkspace.mockImplementation(async () => {
      getTokens.mockResolvedValue({ success: true, data: {
        tokens: [], count: 1, connections: [beta], connectionError: null, oauthMessage: null,
      } });
      return { success: true };
    });
    render(<Settings />);
    const row = (await screen.findByText('Alpha')).closest('.token-item')!;

    fireEvent.click(row.querySelector('button[aria-label="Remove Alpha locally"]')!);

    expect(removeWorkspace).toHaveBeenCalledWith('T-A');
    expect(await screen.findByText('Beta')).toBeInTheDocument();
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument();
  });

  it('keeps a workspace-specific Reconnect action visible after authorization expires', async () => {
    getTokens.mockResolvedValue({ success: true, data: {
      tokens: [], count: 1, connectionError: null, oauthMessage: null,
      connections: [
        { teamId: 'T-A', teamName: 'Alpha', userId: 'U-A', userName: 'Alice', state: 'auth-required', canReconnect: true },
        { teamId: 'T-B', teamName: 'Beta', userId: 'U-B', userName: 'Bob', state: 'connected', canReconnect: true },
      ],
    } });
    render(<Settings />);

    const alpha = (await screen.findByText('Alpha')).closest<HTMLElement>('.token-item')!;
    expect(within(alpha).getByText('Reconnect required')).toBeInTheDocument();
    expect(within(alpha).getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('disables duplicate reconnects and shows a failure in the affected workspace row', async () => {
    getTokens.mockResolvedValue({ success: true, data: {
      tokens: [], count: 0, connections: [
        { teamId: 'TWEB', teamName: 'Browser', userId: null, userName: null,
          state: 'auth-required', canReconnect: true, mode: 'web' },
      ],
    } });
    let finishReconnect!: (result: { success: false; error: string }) => void;
    reconnectWorkspace.mockImplementation(() => new Promise(resolve => { finishReconnect = resolve; }));
    render(<Settings />);
    const row = (await screen.findByText('Browser')).closest<HTMLElement>('.token-item')!;

    fireEvent.click(within(row).getByRole('button', { name: 'Reconnect' }));
    const pending = within(row).getByRole('button', { name: 'Reconnecting…' });
    expect(pending).toBeDisabled();
    fireEvent.click(pending);
    expect(reconnectWorkspace).toHaveBeenCalledExactlyOnceWith('TWEB');

    await act(async () => finishReconnect({ success: false, error: 'Slack sign-in timed out' }));
    expect(within(row).getByRole('alert')).toHaveTextContent('Slack sign-in timed out');
    expect(within(row).getByRole('button', { name: 'Reconnect' })).toBeEnabled();
  });

  it('requires explicit confirmation before removing a saved web session', async () => {
    getTokens.mockResolvedValue({ success: true, data: {
      tokens: [], count: 0, connections: [
        { teamId: 'TWEB', teamName: 'Browser', userId: null, userName: null,
          state: 'connected', canReconnect: true, mode: 'web' },
      ],
    } });
    render(<Settings />);
    const row = (await screen.findByText('Browser')).closest<HTMLElement>('.token-item')!;

    fireEvent.click(within(row).getByRole('button', { name: 'Remove Browser locally' }));
    expect(within(row).getByText('Remove Browser and its web sign-in from this device?')).toBeVisible();
    expect(removeWorkspace).not.toHaveBeenCalled();
    fireEvent.click(within(row).getByRole('button', { name: 'Cancel' }));
    expect(removeWorkspace).not.toHaveBeenCalled();

    fireEvent.click(within(row).getByRole('button', { name: 'Remove Browser locally' }));
    await act(async () => fireEvent.click(within(row).getByRole('button', { name: 'Remove workspace' })));
    expect(removeWorkspace).toHaveBeenCalledExactlyOnceWith('TWEB');
  });

  it('lets a paused web workspace retry and offers reconnect if the session has expired', async () => {
    const workspace = { teamId: 'TWEB', teamName: 'Browser', userId: null, userName: null,
      mode: 'web' as const, state: 'connected' as const, canReconnect: true, deliveryIssue: 'paused' as const };
    const response = { tokens: [], count: 0 };
    getTokens.mockResolvedValue({ success: true, data: { ...response, connections: [workspace] } });
    retryWorkspaceDelivery.mockImplementation(async () => {
      getTokens.mockResolvedValue({ success: true, data: { ...response, connections: [
        { ...workspace, deliveryIssue: undefined, state: 'auth-required' },
      ] } });
      return { success: true, data: false };
    });

    render(<Settings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry delivery for Browser' }));
    expect(retryWorkspaceDelivery).toHaveBeenCalledExactlyOnceWith('TWEB');
    expect(await screen.findByText('Reconnect required')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry delivery for Browser' })).not.toBeInTheDocument();
  });

  it('reports a transient web problem as unavailable while automatic checks continue', async () => {
    getTokens.mockResolvedValue({ success: true, data: {
      tokens: [], count: 0, connections: [
        { teamId: 'TWEB', teamName: 'Browser', userId: null, userName: null, state: 'connected',
          canReconnect: true, mode: 'web', deliveryIssue: 'unavailable' },
      ],
    } });
    render(<Settings />);
    const row = (await screen.findByText('Browser')).closest<HTMLElement>('.token-item')!;
    expect(within(row).getByText('Unavailable')).toBeVisible();
    expect(within(row).queryByRole('button', { name: /Retry delivery|Reconnect/ })).not.toBeInTheDocument();
  });

  it('labels a temporary renewal problem without asking the user to reconnect', async () => {
    getTokens.mockResolvedValue({ success: true, data: {
      tokens: [], count: 1, connectionError: null, oauthMessage: null,
      connections: [{ teamId: 'T-A', teamName: 'Alpha', userId: 'U-A', userName: 'Alice',
        state: 'connected', canReconnect: true, refreshIssue: 'temporary' }],
    } });
    render(<Settings />);

    const alpha = (await screen.findByText('Alpha')).closest<HTMLElement>('.token-item')!;
    expect(within(alpha).getByText('Connection retrying')).toBeInTheDocument();
    expect(screen.queryByText('Reconnect required')).not.toBeInTheDocument();
  });

  it('opens automation at the top with startup alongside status settings', async () => {
    getTokens.mockResolvedValue({ success: true, data: {
      tokens: [], count: 0, connections: [], connectionError: null, oauthMessage: null,
    } });
    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo });
    render(<main className="main-content"><Settings /></main>);

    const automation = await screen.findByRole('button', { name: /Automation/ });
    await act(async () => {
      fireEvent.click(automation);
    });

    expect(screen.getByRole('heading', { name: /Source Priority/ })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Start App when computer boots/ })).toBeInTheDocument();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });
});
