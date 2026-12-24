import { describe, it, expect, beforeEach, vi } from 'vitest';
import { expectConsoleMessages } from './helpers/expectedConsole';
import { render, screen, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import App from '../App';
import { IPCService } from '../services/ipcService';
import type { AppSnapshotRefreshSignal, LocalAppSnapshot } from '../contracts/appSnapshot';

// Mock IPCService
vi.mock('../services/ipcService');

// Mock child components to avoid complex setup
vi.mock('../components/FirstRunDialog', () => ({
  default: ({ onComplete }: { onComplete: () => void }) => (
    <div data-testid="first-run-dialog">
      <button onClick={onComplete}>Complete Setup</button>
    </div>
  ),
}));

vi.mock('../pages/Dashboard', () => ({
  default: () => <div data-testid="dashboard">Dashboard</div>,
}));

vi.mock('../pages/Settings', () => ({
  default: () => <div data-testid="settings">Settings</div>,
}));

describe('App - First Run Integration', () => {
  const createSetupSnapshot = (overrides: Partial<LocalAppSnapshot> = {}): LocalAppSnapshot => ({
    appVersion: '2.0.1',
    daemonRunning: true,
    tokensConfigured: true,
    isFirstRun: false,
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should show FirstRunDialog when isFirstRun is true', async () => {
    const mockIPCService = vi.mocked(IPCService);
    mockIPCService.getSetupSnapshot = vi.fn().mockResolvedValue(
      createSetupSnapshot({
        tokensConfigured: false,
        isFirstRun: true,
      })
    );
    mockIPCService.onAppSnapshotChanged = vi.fn(() => () => {});

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('first-run-dialog')).toBeInTheDocument();
    });

    // Dashboard sollte NICHT sichtbar sein
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();
  });

  it('should show Dashboard when isFirstRun is false', async () => {
    const mockIPCService = vi.mocked(IPCService);
    mockIPCService.getSetupSnapshot = vi.fn().mockResolvedValue(createSetupSnapshot());
    mockIPCService.onAppSnapshotChanged = vi.fn(() => () => {});

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });

    // FirstRunDialog sollte NICHT sichtbar sein
    expect(screen.queryByTestId('first-run-dialog')).not.toBeInTheDocument();
  });

  it('should hide FirstRunDialog when onComplete is called', async () => {
    const mockIPCService = vi.mocked(IPCService);
    mockIPCService.getSetupSnapshot = vi.fn().mockResolvedValue(
      createSetupSnapshot({
        tokensConfigured: false,
        isFirstRun: true,
      })
    );
    mockIPCService.onAppSnapshotChanged = vi.fn(() => () => {});

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('first-run-dialog')).toBeInTheDocument();
    });

    // Click the complete button
    const completeButton = screen.getByRole('button', { name: /Complete Setup/i });
    await act(async () => {
      completeButton.click();
    });

    await waitFor(() => {
      // FirstRunDialog sollte verschwunden sein
      expect(screen.queryByTestId('first-run-dialog')).not.toBeInTheDocument();
      // Dashboard sollte jetzt sichtbar sein
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });
  });

  it('bootstraps the app shell without reading Slack status', async () => {
    const mockIPCService = vi.mocked(IPCService);
    mockIPCService.getSetupSnapshot = vi.fn().mockResolvedValue(createSetupSnapshot());
    mockIPCService.onAppSnapshotChanged = vi.fn(() => () => {});

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('Active')).toBeInTheDocument();
      expect(IPCService.getAppSnapshot).not.toHaveBeenCalled();
    });
  });

  it('should handle app snapshot errors gracefully', async () => {
    const diagnostic = expectConsoleMessages('error', [/^Error loading app snapshot:$/],
      'Snapshot-Abfrage schlägt absichtlich fehl; Dashboard bleibt erreichbar.');
    const mockIPCService = vi.mocked(IPCService);
    mockIPCService.getSetupSnapshot = vi.fn().mockRejectedValue(new Error('snapshot failed'));
    mockIPCService.onAppSnapshotChanged = vi.fn(() => () => {});

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    }, { timeout: 3000 });
    expect(diagnostic).toHaveBeenCalledWith(
      'Error loading app snapshot:',
      expect.objectContaining({ message: 'snapshot failed' }),
    );
  });

  it('should show loading state initially', async () => {
    const mockIPCService = vi.mocked(IPCService);
    mockIPCService.getSetupSnapshot = vi.fn(() =>
      new Promise(resolve => setTimeout(() => resolve(createSetupSnapshot()), 100))
    );
    mockIPCService.onAppSnapshotChanged = vi.fn(() => () => {});

    render(<App />);

    // Loading text sollte sichtbar sein
    expect(screen.getByText(/Loading.../i)).toBeInTheDocument();

    await waitFor(() => {
      // Nach loading sollte Dashboard sichtbar sein
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });
  });

  it('should refresh first-run and daemon state from snapshot change notifications', async () => {
    const mockIPCService = vi.mocked(IPCService);
    let snapshotChangedCallback: ((signal: AppSnapshotRefreshSignal) => void) | undefined;

    mockIPCService.getSetupSnapshot = vi
      .fn()
      .mockResolvedValueOnce(createSetupSnapshot({ daemonRunning: false }))
      .mockResolvedValueOnce(
        createSetupSnapshot({
          daemonRunning: true,
          tokensConfigured: false,
          isFirstRun: true,
        })
      );
    mockIPCService.onAppSnapshotChanged = vi.fn((callback: (signal: AppSnapshotRefreshSignal) => void) => {
      snapshotChangedCallback = callback;
      return () => {};
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('Inactive')).toBeInTheDocument();
    });

    await act(async () => {
      snapshotChangedCallback?.({ reason: 'setup' });
    });

    await waitFor(() => {
      expect(screen.getByTestId('first-run-dialog')).toBeInTheDocument();
    });
  });
});
