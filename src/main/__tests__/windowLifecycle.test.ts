import { describe, expect, it, vi } from 'vitest';
import { createWindowLifecycle } from '../windowLifecycle';

describe('windowLifecycle', () => {
  function createHarness() {
    const webContents = {
      send: vi.fn(),
      openDevTools: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    };
    const windowInstance = {
      show: vi.fn(),
      focus: vi.fn(),
      hide: vi.fn(),
      loadURL: vi.fn(),
      on: vi.fn<(event: string, callback: (...args: unknown[]) => unknown) => void>(),
      once: vi.fn(),
      webContents,
    };
    const BrowserWindow = vi.fn().mockImplementation(function () {
      return windowInstance;
    });

    const shell = { openExternal: vi.fn() };
    const dock = { show: vi.fn().mockResolvedValue(undefined), hide: vi.fn() };
    const lifecycle = createWindowLifecycle({
      app: { dock },
      BrowserWindow,
      shell,
      isDev: false,
      preloadPath: '/runtime/dist/preload.js',
      getStartUrl: () => 'file:///runtime/build/index.html',
      hasTray: () => true,
      onClosed: vi.fn(),
    });

    const emit = (event: string, ...args: unknown[]) => {
      for (const [name, callback] of windowInstance.on.mock.calls) {
        if (name === event) callback(...args);
      }
    };
    return { lifecycle, BrowserWindow, windowInstance, shell, dock, emit };
  }

  it('creates the renderer window with a preload-compatible security configuration', () => {
    const { lifecycle, BrowserWindow, windowInstance } = createHarness();

    lifecycle.createWindow();

    expect(BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        webPreferences: {
          preload: '/runtime/dist/preload.js',
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: false,
          enableRemoteModule: false,
        },
      })
    );
    expect(windowInstance.loadURL).toHaveBeenCalledWith('file:///runtime/build/index.html');
  });

  it('can create the renderer window without showing it when ready', () => {
    const { lifecycle, windowInstance } = createHarness();

    lifecycle.createWindow({ showOnReady: false });

    expect(windowInstance.once).not.toHaveBeenCalledWith('ready-to-show', expect.any(Function));
  });

  it('opens documentation links through the system and denies renderer popups', () => {
    const { lifecycle, windowInstance, shell } = createHarness();
    lifecycle.createWindow();
    const [open] = windowInstance.webContents.setWindowOpenHandler.mock.calls[0];
    const links = ['https://example.com/guide', 'http://example.com/guide', 'mailto:support@example.com'];

    for (const url of [...links, 'file:///local', 'javascript:void(0)']) {
      expect(open({ url })).toEqual({ action: 'deny' });
    }
    expect(shell.openExternal.mock.calls).toEqual(links.map(url => [url]));
  });

  it('only removes the macOS Dock icon when closing the window to the menu bar', async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      const { lifecycle, windowInstance, dock, emit } = createHarness();
      windowInstance.hide.mockImplementation(() => emit('hide'));
      lifecycle.createWindow();
      await lifecycle.showWindow();

      emit('blur');
      emit('hide');
      const minimize = { preventDefault: vi.fn() };
      emit('minimize', minimize);
      expect(minimize.preventDefault).not.toHaveBeenCalled();
      expect(windowInstance.hide).not.toHaveBeenCalled();
      expect(dock.hide).not.toHaveBeenCalled();

      const close = { preventDefault: vi.fn() };
      emit('close', close);
      expect(close.preventDefault).toHaveBeenCalledOnce();
      expect(windowInstance.hide).toHaveBeenCalledOnce();
      expect(dock.hide).toHaveBeenCalledOnce();

      await lifecycle.showWindow();
      expect(dock.show).toHaveBeenCalledTimes(2);
      expect(windowInstance.show).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
    }
  });
});
