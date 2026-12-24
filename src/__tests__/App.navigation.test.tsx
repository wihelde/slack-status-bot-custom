import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import App from '../App';
import { IPCService } from '../services/ipcService';

vi.mock('../services/ipcService');
vi.mock('../pages/Dashboard', () => ({ default: () => <div>Dashboard content</div> }));
vi.mock('../pages/Settings', () => ({ default: () => <div>Settings content</div> }));
vi.mock('../pages/Help', () => ({ default: ({ appVersion }: { appVersion: string }) => <div>Help for {appVersion}</div> }));

describe('App navigation', () => {
  it('starts the next page at the top after switching from scrolled content', async () => {
    vi.mocked(IPCService.getSetupSnapshot).mockResolvedValue(null);
    vi.mocked(IPCService.getTokens).mockResolvedValue(null);
    vi.mocked(IPCService.onAppSnapshotChanged).mockReturnValue(() => {});
    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo });

    render(<App />);
    const dashboard = await screen.findByText('Dashboard content');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));

    expect(await screen.findByText('Settings content')).toBeInTheDocument();
    expect(dashboard).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    expect(dashboard).toBeVisible();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('opens Help with the installed version and marks it as the current page', async () => {
    vi.mocked(IPCService.getSetupSnapshot).mockResolvedValue({
      appVersion: '2.5.0', daemonRunning: false, isFirstRun: false, tokensConfigured: false,
    });
    vi.mocked(IPCService.getTokens).mockResolvedValue(null);
    vi.mocked(IPCService.onAppSnapshotChanged).mockReturnValue(() => {});

    render(<App />);
    const help = await screen.findByRole('button', { name: 'Help' });
    fireEvent.click(help);

    expect(help).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Help for 2.5.0')).toBeVisible();
    expect(screen.getByText('Dashboard content')).not.toBeVisible();
  });
});
