import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import Dashboard from '../Dashboard';
import { IPCService } from '../../services/ipcService';
import type { AppSnapshot, AppSnapshotRefreshSignal } from '../../contracts/appSnapshot';
import type { SourceName } from '../../config/sourceCatalog';

vi.mock('../../services/ipcService');

type StatusPayload = {
  emoji: string;
  text: string;
  stateCheckValue: string;
};

type SourceStatusesPayload = Record<
  SourceName,
  { enabled?: boolean; isActive?: boolean; message?: string }
>;

describe('Dashboard', () => {
  const mockIPCService = IPCService as any;

  const createSourceStatuses = (
    overrides: Partial<SourceStatusesPayload> = {}
  ): SourceStatusesPayload => ({
    spotify: { enabled: true, isActive: true, message: 'Playing Music' },
    appleMusic: { enabled: true, isActive: false },
    youtubeMusic: { enabled: true, isActive: false },
    zoom: { enabled: true, isActive: false },
    teams: { enabled: true, isActive: false },
    huddle: { enabled: true, isActive: false },
    ...overrides,
  });

  const createStatus = (overrides: Partial<StatusPayload> = {}): StatusPayload => ({
    emoji: ':spotify_2:',
    text: 'Playing Music',
    stateCheckValue: 'spotify',
    ...overrides,
  });

  const createAppSnapshot = (
    overrides: Partial<AppSnapshot> = {}
  ): AppSnapshot => ({
    app: {
      version: '2.0.1',
    },
    status: createStatus(),
    daemon: { running: true },
    sources: {
      spotify: { name: 'spotify', enabled: true, isActive: true, message: 'Playing Music' },
      appleMusic: { name: 'appleMusic', enabled: true, isActive: false },
      youtubeMusic: { name: 'youtubeMusic', enabled: true, isActive: false },
      zoom: { name: 'zoom', enabled: true, isActive: false },
      teams: { name: 'teams', enabled: true, isActive: false },
      huddle: { name: 'huddle', enabled: true, isActive: false },
    },
    update: null,
    setup: {
      tokensConfigured: true,
      isFirstRun: false,
    },
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();

    mockIPCService.getAppSnapshot = vi.fn().mockResolvedValue(createAppSnapshot());
    mockIPCService.getStatusConfiguration = vi.fn().mockResolvedValue(null);

    mockIPCService.goOnline = vi.fn().mockResolvedValue(true);
    mockIPCService.goAway = vi.fn().mockResolvedValue(true);
    mockIPCService.setStatus = vi.fn().mockResolvedValue(true);
    mockIPCService.setHoliday = vi.fn().mockResolvedValue(true);
    mockIPCService.toggleSource = vi.fn().mockResolvedValue(true);

    mockIPCService.onAppSnapshotChanged = vi.fn(() => () => {});
    mockIPCService.onOpenHolidayModal = vi.fn(() => () => {});
  });

  it('bootstraps the dashboard from the current IPC-backed renderer state', async () => {
    render(<Dashboard />);

    await waitFor(() => {
      expect(mockIPCService.getAppSnapshot).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByText(':spotify_2:')).toBeInTheDocument();
    expect(screen.getAllByText('Playing Music')).toHaveLength(2);
    expect(screen.getByRole('heading', { name: /spotify/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /youtube music/i })).toBeInTheDocument();
    expect(screen.getByText('✓ Active')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /holiday/i })).toBeInTheDocument();
  });

  it('keeps the previous status on return and applies the refreshed status as soon as it arrives', async () => {
    let finishRefresh!: (value: AppSnapshot) => void;
    const refresh = new Promise<AppSnapshot>(resolve => { finishRefresh = resolve; });
    const getSnapshot = vi.mocked(IPCService.getAppSnapshot);
    getSnapshot.mockResolvedValueOnce(createAppSnapshot({
      status: createStatus({ text: 'Previous track' }),
    })).mockReturnValueOnce(refresh);

    const view = render(<Dashboard />);
    expect(await screen.findByText('Previous track')).toBeVisible();
    view.rerender(<Dashboard active={false} />);
    expect(getSnapshot).toHaveBeenCalledTimes(1);
    view.rerender(<Dashboard active />);
    expect(screen.getByText('Previous track')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Updating…');
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();

    await act(async () => finishRefresh(createAppSnapshot({
      status: createStatus({ text: 'Current track' }),
    })));
    expect(screen.getByText('Current track')).toBeVisible();
    expect(screen.queryByText('Previous track')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('labels failed status reads with the last confirmation and still offers workspace recovery', async () => {
    const workspace = {
      teamId: 'T-A', teamName: 'Alpha', userName: 'Alice', health: 'reachable',
      profile: { status_text: 'Workspace track', status_emoji: ':notes:' }, delivery: {},
    } as const;
    const getSnapshot = vi.mocked(IPCService.getAppSnapshot);
    getSnapshot.mockResolvedValueOnce(createAppSnapshot({
      status: createStatus({ text: 'Previous track' }),
      workspaces: [workspace],
    })).mockResolvedValueOnce(createAppSnapshot({
      status: { ...createStatus({ emoji: '', text: '' }), confirmed: false },
      workspaces: [{
        ...workspace, health: 'unavailable', profile: null,
        connectionIssue: 'unconfirmed', delivery: { profile: 'failed' },
      }],
    }));

    const openSettings = vi.fn();
    const view = render(<Dashboard onOpenSettings={openSettings} />);
    expect(await screen.findByText('Workspace track')).toBeVisible();
    view.rerender(<Dashboard active={false} onOpenSettings={openSettings} />);
    view.rerender(<Dashboard active onOpenSettings={openSettings} />);

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Could not refresh.*Last confirmed at/));
    expect(screen.getByText('Previous track')).toBeVisible();
    const row = screen.getByRole('listitem');
    expect(row).toHaveTextContent(/Delivery paused.*Last confirmed at.*Workspace track/);
    fireEvent.click(within(row).getByRole('button', { name: /retry delivery for Alpha/ }));
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it('refreshes the visible dashboard state after an action-driven status change', async () => {
    mockIPCService.getAppSnapshot = vi
      .fn()
      .mockResolvedValueOnce(createAppSnapshot())
      .mockResolvedValueOnce(
        createAppSnapshot({
          status: createStatus({
            emoji: ':palm_tree:',
            text: 'strong vacationing (back on 24.11.2025)',
            stateCheckValue: 'not working',
          }),
          sources: {
            spotify: { name: 'spotify', enabled: true, isActive: false },
            appleMusic: { name: 'appleMusic', enabled: true, isActive: false },
            youtubeMusic: { name: 'youtubeMusic', enabled: true, isActive: false },
            zoom: { name: 'zoom', enabled: true, isActive: false },
            teams: { name: 'teams', enabled: true, isActive: false },
            huddle: { name: 'huddle', enabled: true, isActive: false },
          },
        })
      );

    render(<Dashboard />);

    await screen.findAllByText('Playing Music');

    fireEvent.click(screen.getByRole('button', { name: /away/i }));

    await waitFor(() => {
      expect(mockIPCService.goAway).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(mockIPCService.getAppSnapshot).toHaveBeenCalledTimes(2);
      expect(screen.getByText(':palm_tree:')).toBeInTheDocument();
      expect(
        screen.getByText('strong vacationing (back on 24.11.2025)')
      ).toBeInTheDocument();
    });
  });

  it('shows pending presence, blocks both presence buttons and offers connection recovery on failure', async () => {
    let finishAway!: (success: boolean) => void;
    vi.mocked(IPCService.goAway).mockReturnValueOnce(new Promise(resolve => { finishAway = resolve; }));
    const openSettings = vi.fn();
    render(<Dashboard onOpenSettings={openSettings} />);

    const away = await screen.findByRole('button', { name: 'Away' });
    const online = screen.getByRole('button', { name: 'Online' });
    fireEvent.click(away);
    expect(away).toHaveTextContent('Setting away…');
    expect(away).toBeDisabled();
    expect(online).toBeDisabled();
    fireEvent.click(away);
    fireEvent.click(online);
    expect(IPCService.goAway).toHaveBeenCalledOnce();
    expect(IPCService.goOnline).not.toHaveBeenCalled();

    await act(async () => finishAway(false));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Could not confirm the update');
    fireEvent.click(within(alert).getByRole('button', { name: 'open Settings' }));
    expect(openSettings).toHaveBeenCalledOnce();
    expect(away).toBeEnabled();
    expect(online).toBeEnabled();
  });

  it('applies event-driven status changes and refreshes sources through the same renderer model', async () => {
    let snapshotChangedCallback: ((signal: AppSnapshotRefreshSignal) => void) | undefined;

    mockIPCService.onAppSnapshotChanged = vi.fn((callback: (signal: AppSnapshotRefreshSignal) => void) => {
      snapshotChangedCallback = callback;
      return () => {};
    });

    mockIPCService.getAppSnapshot = vi
      .fn()
      .mockResolvedValueOnce(createAppSnapshot())
      .mockResolvedValueOnce(
        createAppSnapshot({
          status: createStatus({
            emoji: ':zoom:',
            text: 'In a meeting',
            stateCheckValue: 'zoom',
          }),
          sources: {
            spotify: { name: 'spotify', enabled: true, isActive: false },
            appleMusic: { name: 'appleMusic', enabled: true, isActive: false },
            youtubeMusic: { name: 'youtubeMusic', enabled: true, isActive: false },
            zoom: { name: 'zoom', enabled: true, isActive: true, message: 'In a meeting' },
            teams: { name: 'teams', enabled: true, isActive: false },
            huddle: { name: 'huddle', enabled: true, isActive: false },
          },
        })
      );

    render(<Dashboard />);

    await screen.findAllByText('Playing Music');

    await act(async () => {
      snapshotChangedCallback?.({ reason: 'daemon-status' });
    });

    await waitFor(() => {
      expect(mockIPCService.getAppSnapshot).toHaveBeenCalledTimes(2);
      expect(screen.getByText(':zoom:')).toBeInTheDocument();
      expect(screen.getAllByText('In a meeting')).toHaveLength(2);
    });

    const activeLabels = screen.getAllByText('✓ Active');
    expect(activeLabels).toHaveLength(1);
  });

  it('opens the holiday modal when the tray event arrives', async () => {
    let openHolidayModalCallback: (() => void) | undefined;

    mockIPCService.onOpenHolidayModal = vi.fn((callback: () => void) => {
      openHolidayModalCallback = callback;
      return () => {};
    });

    render(<Dashboard />);

    await waitFor(() => {
      expect(mockIPCService.onOpenHolidayModal).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      openHolidayModalCallback?.();
    });

    expect(screen.getByText(/set holiday status/i)).toBeInTheDocument();
  });

  it('shows each workspace observation and partial delivery without inventing an online state', async () => {
    mockIPCService.getAppSnapshot = vi.fn().mockResolvedValue(createAppSnapshot({
      status: createStatus({ emoji: '', text: '', stateCheckValue: '' }),
      workspaces: [
        { teamId: 'T-A', teamName: 'Alpha', userName: 'Alice', health: 'unavailable',
          profile: null, delivery: { profile: 'failed' } },
        { teamId: 'T-B', teamName: 'Beta', userName: 'Bob', health: 'reachable',
          profile: { status_emoji: ':coffee:', status_text: 'Working' },
          delivery: { profile: 'delivered' } },
      ],
    }));

    render(<Dashboard />);

    const rows = await screen.findAllByRole('listitem');
    const alpha = rows.find(row => within(row).queryByText('Alpha'));
    const beta = rows.find(row => within(row).queryByText('Beta'));
    expect(alpha).toBeDefined();
    expect(beta).toBeDefined();
    expect(within(alpha!).getByText('Unavailable')).toBeInTheDocument();
    expect(within(alpha!).getByText('Profile failed')).toBeInTheDocument();
    expect(within(beta!).getByText('Working')).toBeInTheDocument();
    expect(within(beta!).getByText('Profile delivered')).toBeInTheDocument();
    expect(screen.queryByText('Online', { selector: '.status-text' })).not.toBeInTheDocument();
  });

  it('summarizes matching workspace statuses and keeps differing statuses visible', async () => {
    mockIPCService.getAppSnapshot = vi.fn().mockResolvedValue(createAppSnapshot({
      status: createStatus({ emoji: ':coffee:', text: 'A very long status message' }),
      workspaces: [
        { teamId: 'T-A', teamName: 'Alpha', userName: 'Alice', health: 'reachable',
          profile: { status_emoji: ':coffee:', status_text: 'A very long status message' },
          delivery: { profile: 'delivered' } },
        { teamId: 'T-B', teamName: 'Beta', userName: 'Bob', health: 'reachable',
          profile: { status_emoji: ':phone:', status_text: 'In a call' },
          delivery: { profile: 'failed' } },
      ],
    }));

    render(<Dashboard />);

    const rows = await screen.findAllByRole('listitem');
    expect(within(rows[0]).getByText('Same status')).toBeInTheDocument();
    expect(within(rows[0]).queryByText('A very long status message')).not.toBeInTheDocument();
    expect(within(rows[1]).getByText('In a call')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Profile failed')).toBeInTheDocument();
  });
});
