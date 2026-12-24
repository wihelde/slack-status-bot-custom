import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInternalSlackWebConnection, getInternalSlackWebTestConfig, type SlackWebTestWindowOptions } from '../internalSlackWebConnection';

const identity = { teamId: 'TBLOGGER', conversationId: 'DSELF' };
const profile = { status_text: 'On holiday', status_emoji: ':palm_tree:', status_expiration: 1840831200 };
const connectionOptions = { ...identity, profileDirectory: '/private/tmp/ssb-web-prototype-profile', dndLimitMinutes: 2 as const };

function browser(finalUrl: string, result: unknown) {
  const events = new EventEmitter();
  const contents = Object.assign(new EventEmitter(), {
    loadURL: vi.fn(async () => {}), getURL: () => finalUrl, isLoadingMainFrame: () => false,
    executeJavaScriptInIsolatedWorld: vi.fn(async () => result), setWindowOpenHandler: vi.fn(),
  });
  const window = Object.assign(events, {
    webContents: contents, destroy: vi.fn(), isDestroyed: () => false, isVisible: () => false, isFocused: () => false,
  });
  return { contents, window, createWindow: vi.fn((_options: SlackWebTestWindowOptions) => window) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('internal Slack web workspace transport', () => {
  it('reads a profile in the verified workspace without showing or keeping a browser window', async () => {
    const testBrowser = browser('https://app.slack.com/client/TBLOGGER/CCHANNEL', { kind: 'ok', profile });
    const connection = createInternalSlackWebConnection(connectionOptions, { createWindow: testBrowser.createWindow });
    expect(await connection.workspace.transport.readProfile()).toEqual({ kind: 'ok', teamId: identity.teamId, value: profile });
    expect(testBrowser.createWindow).toHaveBeenCalledWith(expect.objectContaining({ show: false, focusable: false,
      webPreferences: expect.objectContaining({ sandbox: true, contextIsolation: true, nodeIntegration: false,
        partition: 'persist:slack-web-prototype-bloggerbutze' }) }));
    expect(testBrowser.contents.loadURL).toHaveBeenCalledWith('https://app.slack.com/client/TBLOGGER');
    expect(testBrowser.window.destroy).toHaveBeenCalledOnce();
  });

  it.each([
    {
      label: 'confirms success on the third attempt after two confirmed mismatches',
      results: [{ kind: 'confirmed-mismatch' }, { kind: 'confirmed-mismatch' }, { kind: 'ok', presence: 'away' }],
      expected: { kind: 'ok', teamId: identity.teamId, value: undefined },
    },
    {
      label: 'reports unconfirmed delivery after three confirmed mismatches',
      results: [{ kind: 'confirmed-mismatch' }, { kind: 'confirmed-mismatch' }, { kind: 'confirmed-mismatch' }],
      expected: { kind: 'unconfirmed' },
    },
    {
      label: 'stops after the readback becomes ambiguous on a retry',
      results: [{ kind: 'confirmed-mismatch' }, { kind: 'unconfirmed' }],
      expected: { kind: 'unconfirmed' },
    },
    {
      label: 'does not retry a workspace identity mismatch',
      results: [{ kind: 'workspace-mismatch' }],
      expected: { kind: 'workspace-mismatch' },
    },
  ])('$label', async ({ results, expected }) => {
    const attempts = results.map(result => browser('https://app.slack.com/client/TBLOGGER', result));
    const createWindow = vi.fn<() => ReturnType<typeof browser>['window']>(() => {
      throw new Error('Unexpected extra presence attempt');
    });
    for (const attempt of attempts) createWindow.mockReturnValueOnce(attempt.window);
    const connection = createInternalSlackWebConnection(connectionOptions, { createWindow });

    await expect(connection.workspace.transport.setPresence('away')).resolves.toEqual(expected);
    expect(createWindow).toHaveBeenCalledTimes(attempts.length);
    for (const attempt of attempts) expect(attempt.window.destroy).toHaveBeenCalledOnce();
  });

  it('closes a slow retry when the shared presence deadline expires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const url = 'https://app.slack.com/client/TBLOGGER';
    const mismatch = browser(url, { kind: 'confirmed-mismatch' });
    mismatch.contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 12_000));
      return { kind: 'confirmed-mismatch' };
    });
    const slow = browser(url, undefined);
    slow.contents.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(new Promise(() => {}));
    const createWindow = vi.fn().mockReturnValueOnce(mismatch.window).mockReturnValueOnce(slow.window);
    const connection = createInternalSlackWebConnection(connectionOptions, { createWindow });

    const delivery = connection.workspace.transport.setPresence('away');
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(delivery).resolves.toEqual({ kind: 'unconfirmed' });
    expect(createWindow).toHaveBeenCalledTimes(2);
    expect(slow.window.destroy).toHaveBeenCalledOnce();
  });
});

it('requires the private profile for development and never enables the test in a package', () => {
  const env = { NODE_ENV: 'development', SLACK_STATUS_BOT_WEB_TEST_TEAM_ID: 'TBLOGGER',
    SLACK_STATUS_BOT_WEB_TEST_SELF_DM_ID: 'DSELF', SLACK_STATUS_BOT_USER_DATA_DIR: '/a/normal/slack-profile' };
  expect(getInternalSlackWebTestConfig(env, true)).toBeUndefined();
  expect(() => getInternalSlackWebTestConfig(env, false)).toThrow('dedicated prototype profile');
});

it('never runs a status action in a different workspace or turns a sign-in redirect into a visible window', async () => {
  for (const [url, kind] of [
    ['https://app.slack.com/client/TOTHER/CCHANNEL', 'workspace-mismatch'],
    ['https://slack.com/signin', 'reauthentication-required'],
  ]) {
    const testBrowser = browser(url, { kind: 'ok', profile });
    const connection = createInternalSlackWebConnection(connectionOptions, { createWindow: testBrowser.createWindow });
    expect(await connection.workspace.transport.readProfile()).toEqual({ kind });
    expect(testBrowser.contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
    expect(testBrowser.createWindow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ show: false }));
    expect(testBrowser.window.destroy).toHaveBeenCalledOnce();
  }
});

it('recognizes the Slack workspace sign-in redirect during a hidden profile read', async () => {
  const testBrowser = browser('https://app.slack.com/client/TBLOGGER', undefined);
  const url = vi.spyOn(testBrowser.contents, 'getURL');
  testBrowser.contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(async () => {
    url.mockReturnValue('https://app.slack.com/workspace-signin');
    throw new Error('The previous renderer was destroyed by navigation');
  });
  const connection = createInternalSlackWebConnection(connectionOptions, { createWindow: testBrowser.createWindow });

  expect(await connection.workspace.transport.readProfile()).toEqual({ kind: 'reauthentication-required' });
  expect(testBrowser.createWindow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ show: false }));
  expect(testBrowser.window.destroy).toHaveBeenCalledOnce();
});

it('waits for the sign-in URL when Slack disposes the old renderer before navigating', async () => {
  const testBrowser = browser('https://app.slack.com/client/TBLOGGER', undefined);
  const url = vi.spyOn(testBrowser.contents, 'getURL');
  testBrowser.contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(async () => {
    setTimeout(() => url.mockReturnValue('https://app.slack.com/ssb/first'), 20);
    throw new Error('Render frame was disposed before WebFrameMain could be accessed');
  });
  const connection = createInternalSlackWebConnection(connectionOptions, { createWindow: testBrowser.createWindow });

  expect(await connection.workspace.transport.readProfile()).toEqual({ kind: 'reauthentication-required' });
  expect(testBrowser.contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledOnce();
  expect(testBrowser.window.destroy).toHaveBeenCalledOnce();
});

it('keeps the approved live DND pause short and delivers the command only to the configured DM', async () => {
  const testBrowser = browser('https://app.slack.com/client/TBLOGGER/DSELF', { kind: 'ok', enabled: true });
  const connection = createInternalSlackWebConnection(connectionOptions, { createWindow: testBrowser.createWindow });
  expect(await connection.workspace.transport.setDnd({ kind: 'enable', minutes: 1440 })).toEqual({ kind: 'ok', teamId: 'TBLOGGER', value: undefined });
  expect(testBrowser.contents.loadURL).toHaveBeenCalledExactlyOnceWith('https://app.slack.com/client/TBLOGGER/DSELF');
  expect(testBrowser.contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledExactlyOnceWith(1001, [{
    code: expect.stringContaining('{"teamId":"TBLOGGER","conversationId":"DSELF","minutes":2}'),
  }]);
});

it('verifies a submitted pause in a fresh Slack window when the command menu is stale', async () => {
  const command = browser('https://app.slack.com/client/TBLOGGER/DSELF', {
    kind: 'unrecognized-ui', stage: 'pause-unverified',
  });
  const readback = browser('https://app.slack.com/client/TBLOGGER/CCHANNEL', { kind: 'ok', enabled: true });
  const createWindow = vi.fn().mockReturnValueOnce(command.window).mockReturnValueOnce(readback.window);
  const connection = createInternalSlackWebConnection(connectionOptions, { createWindow });

  expect(await connection.workspace.transport.setDnd({ kind: 'enable', minutes: 2 }))
    .toEqual({ kind: 'ok', teamId: identity.teamId, value: undefined });
  expect(createWindow).toHaveBeenCalledTimes(2);
  expect(readback.contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledExactlyOnceWith(1001, [{
    code: expect.stringContaining('{"teamId":"TBLOGGER","operation":"read"}'),
  }]);
});

it('finds the own DM before requesting the normal duration for a configured web workspace', async () => {
  const discovery = browser('https://app.slack.com/client/TBLOGGER/dms', { kind: 'ok', conversationId: 'DSELF' });
  const command = browser('https://app.slack.com/client/TBLOGGER/DSELF', { kind: 'ok', enabled: true });
  const createWindow = vi.fn().mockReturnValueOnce(discovery.window).mockReturnValueOnce(command.window);
  const connection = createInternalSlackWebConnection({
    teamId: 'TBLOGGER', teamName: 'Blog', partition: 'persist:slack-web-blog.slack.com',
  }, { createWindow });

  expect(await connection.workspace.transport.setDnd({ kind: 'enable', minutes: 1440 }))
    .toEqual({ kind: 'ok', teamId: 'TBLOGGER', value: undefined });
  expect(command.contents.loadURL).toHaveBeenCalledExactlyOnceWith('https://app.slack.com/client/TBLOGGER/DSELF');
  expect(command.contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledExactlyOnceWith(1001, [{
    code: expect.stringContaining('{"teamId":"TBLOGGER","conversationId":"DSELF","minutes":1440}'),
  }]);
});

it('keeps a manual pause intact and only tries to release a pause verified after a bot command', async () => {
  const manual = browser('https://app.slack.com/client/TBLOGGER/DSELF', { kind: 'skipped', stage: 'existing-pause' });
  const command = browser('https://app.slack.com/client/TBLOGGER/DSELF', { kind: 'ok', enabled: true, pauseEnd: '4:09 PM' });
  const release = browser('https://app.slack.com/client/TBLOGGER/CCHANNEL', { kind: 'ok', enabled: false });
  const createWindow = vi.fn().mockReturnValueOnce(manual.window).mockReturnValueOnce(command.window).mockReturnValueOnce(release.window);
  const connection = createInternalSlackWebConnection(connectionOptions, { createWindow });
  const dnd = connection.workspace.transport.setDnd;
  const skipped = { kind: 'ok', teamId: identity.teamId, value: 'skipped' };

  expect(await dnd({ kind: 'disable' })).toEqual(skipped);
  expect(await dnd({ kind: 'enable', minutes: 2 })).toEqual(skipped);
  expect(await dnd({ kind: 'disable' })).toEqual(skipped);
  expect(createWindow).toHaveBeenCalledOnce();

  expect(await dnd({ kind: 'enable', minutes: 2 })).toMatchObject({ kind: 'ok' });
  connection.resetSelfConversation();
  expect(await dnd({ kind: 'disable', scope: 'meeting' })).toEqual(skipped);
  expect(await dnd({ kind: 'disable' })).toEqual({ kind: 'ok', teamId: identity.teamId, value: undefined });
  expect(release.contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(1001, [{
    code: expect.stringContaining('{"teamId":"TBLOGGER","operation":"disable","expectedPauseEnd":"4:09 PM"}'),
  }]);
  expect(await dnd({ kind: 'disable' })).toEqual(skipped);
  expect(createWindow).toHaveBeenCalledTimes(3);
});

it('opens the Slack login explicitly and returns control when the operator closes it', async () => {
  const testBrowser = browser('https://bloggerbutze.slack.com/', undefined);
  const connection = createInternalSlackWebConnection(connectionOptions, { createWindow: testBrowser.createWindow });
  const signingIn = connection.signIn();
  expect(testBrowser.createWindow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ show: true, focusable: true }));
  expect(testBrowser.contents.loadURL).toHaveBeenCalledExactlyOnceWith('https://bloggerbutze.slack.com/');
  testBrowser.window.emit('closed');
  await expect(signingIn).resolves.toBeUndefined();
});
