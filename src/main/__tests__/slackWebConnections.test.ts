import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSlackWorkspaceHost, SlackWebConnections } from '../slackWebConnections';

const browser = vi.hoisted(() => ({ windows: [] as Array<{ visible: boolean; partition: string; closed: boolean }>,
  slackRoute: 'https://app.slack.com/client/TBLOGGER', matchesHost: true, clear: vi.fn() }));

vi.mock('electron', () => ({
  BrowserWindow: class {
    private readonly state: (typeof browser.windows)[number];
    readonly webContents = {
      on: vi.fn(), setWindowOpenHandler: vi.fn(),
      getURL: () => browser.slackRoute,
      isLoadingMainFrame: () => false,
      executeJavaScriptInIsolatedWorld: async () => browser.matchesHost,
    };
    constructor(options: { show: boolean; webPreferences: { partition: string } }) {
      this.state = { visible: options.show, partition: options.webPreferences.partition, closed: false };
      browser.windows.push(this.state);
    }
    loadURL = vi.fn(async () => {});
    on = vi.fn();
    isDestroyed = () => this.state.closed;
    destroy = () => { this.state.closed = true; };
  },
  session: { fromPartition: (partition: string) => ({
    clearStorageData: async () => browser.clear(partition), clearCache: vi.fn(), flushStorageData: vi.fn(),
    cookies: { flushStore: vi.fn(async () => {}) },
  }) },
}));

vi.mock('../internalSlackWebConnection', () => ({
  createInternalSlackWebConnection: (config: { teamId: string; teamName: string }) => ({
    workspace: { teamId: config.teamId, teamName: config.teamName, userName: null,
      transport: { readProfile: async () => ({ kind: 'ok' }) } },
    resetSelfConversation: vi.fn(),
  }),
}));

describe('Slack web workspace setup', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'slack-web-connections-'));
    browser.windows.length = 0;
    browser.clear.mockClear();
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('accepts only a workspace address and normalizes its HTTPS host', () => {
    expect(parseSlackWorkspaceHost(' https://My-Workspace.slack.com/ ')).toBe('my-workspace.slack.com');
    for (const address of ['http://name.slack.com', 'https://name.slack.com.evil.test',
      'https://name.slack.com@evil.test', 'https://name.slack.com:443', 'https://app.slack.com',
      'https://name.slack.com/?team=TABC']) {
      expect(parseSlackWorkspaceHost(address)).toBeUndefined();
    }
  });

  it('closes the explicit login after validation and restores the connection on restart', async () => {
    const store = new SlackWebConnections(directory);
    expect(await store.connect('bloggerbutze.slack.com', () => true)).toBe('TBLOGGER');
    expect(browser.windows).toEqual([
      { visible: true, partition: 'persist:slack-web-bloggerbutze.slack.com', closed: true },
      { visible: false, partition: 'persist:slack-web-bloggerbutze.slack.com', closed: true },
    ]);
    const restored = new SlackWebConnections(directory);
    expect(restored.list()).toMatchObject([{ teamId: 'TBLOGGER', mode: 'web', canReconnect: true }]);
    restored.setIssue('TBLOGGER', 'reauthentication-required');
    expect(await restored.reconnect('TBLOGGER')).toBe('TBLOGGER');
    expect(restored.list()).toMatchObject([{ teamId: 'TBLOGGER', state: 'connected' }]);
    expect(browser.windows.at(-1)).toMatchObject({ visible: true, closed: true,
      partition: 'persist:slack-web-bloggerbutze.slack.com' });
    expect(restored.remove('TBLOGGER')).toBe('bloggerbutze.slack.com');
    expect(new SlackWebConnections(directory).list()).toEqual([]);
  });

  it('does not replace a workspace connected through the API', async () => {
    const store = new SlackWebConnections(directory);
    await expect(store.connect('bloggerbutze.slack.com', () => false)).rejects.toThrow('already connected');
    expect(store.list()).toEqual([]);
    expect(browser.clear).toHaveBeenCalledWith('persist:slack-web-bloggerbutze.slack.com');
    expect(browser.windows.every(window => window.closed)).toBe(true);
  });

  it('refuses to rewrite stored workspace metadata that cannot be validated', () => {
    const file = join(directory, 'slack-web-workspaces.json');
    const invalid = '[{"host":"fake.test","teamId":"TBLOGGER"}]';
    writeFileSync(file, invalid);
    expect(() => new SlackWebConnections(directory)).toThrow('could not be read');
    expect(readFileSync(file, 'utf8')).toBe(invalid);
  });
});
