import { lstatSync, realpathSync } from 'node:fs';
import type { SlackWebDnd, SlackWebResult, SlackWebWorkspace } from '../services/slackWebDelivery';
import type { WebStatusProfile } from './webStatusPage';
import { webStatusPage } from './webStatusPage';
import { slackWebPresencePage } from './slackWebPresencePage';
import { slackWebDndPage } from './slackWebDndPage';
import { slackWebDndCommandPage } from './slackWebDndCommandPage';
import { findSlackSelfConversation } from './slackWebWorkspacePage';
import { logger } from '../utils/logger';

const workspaceUrl = 'https://bloggerbutze.slack.com/';
const slackAppOrigin = 'https://app.slack.com';
const profileDirectory = '/private/tmp/ssb-web-prototype-profile';
const partition = 'persist:slack-web-prototype-bloggerbutze';

interface SlackWebTestConfig {
  teamId: string;
  conversationId: string;
  profileDirectory: string;
  dndLimitMinutes: 2;
}

interface SlackWebTransportConfig {
  teamId: string;
  conversationId?: string;
  teamName?: string;
  userName?: string | null;
  partition?: string;
  dndLimitMinutes?: 2;
}

/** Enable the live-test connection only in a local development build and the private prototype profile. */
export function getInternalSlackWebTestConfig(env: NodeJS.ProcessEnv, packaged: boolean): SlackWebTestConfig | undefined {
  const teamId = env.SLACK_STATUS_BOT_WEB_TEST_TEAM_ID;
  const conversationId = env.SLACK_STATUS_BOT_WEB_TEST_SELF_DM_ID;
  if (packaged || env.NODE_ENV !== 'development' || (!teamId && !conversationId)) return;
  if (!teamId || !/^T[A-Z0-9]+$/.test(teamId) || !conversationId || !/^D[A-Z0-9]+$/.test(conversationId)) {
    throw new Error('The Slack web test requires both a valid workspace ID and an explicit self-DM ID');
  }
  if (env.SLACK_STATUS_BOT_USER_DATA_DIR !== profileDirectory) {
    throw new Error('The Slack web test requires its dedicated prototype profile');
  }
  const profile = lstatSync(profileDirectory);
  if (!profile.isDirectory() || realpathSync(profileDirectory) !== profileDirectory ||
    profile.uid !== process.getuid?.() || (profile.mode & 0o077) !== 0) {
    throw new Error('The Slack web test profile must be private and owned by the current user');
  }
  return { teamId, conversationId, profileDirectory, dndLimitMinutes: 2 };
}

export interface SlackWebTestWindowOptions {
  show: boolean;
  focusable: boolean;
  skipTaskbar: boolean;
  webPreferences: {
    partition: string;
    sandbox: true;
    contextIsolation: true;
    nodeIntegration: false;
    backgroundThrottling: false;
  };
}

interface SlackWebTestWindow {
  on(event: 'show' | 'focus', callback: () => void): unknown;
  once(event: 'closed', callback: () => void): unknown;
  isVisible(): boolean;
  isFocused(): boolean;
  isDestroyed(): boolean;
  destroy(): void;
  webContents: {
    loadURL(url: string): Promise<void>;
    getURL(): string;
    isLoadingMainFrame(): boolean;
    executeJavaScriptInIsolatedWorld(world: number, scripts: { code: string }[]): Promise<unknown>;
    on(event: 'will-navigate' | 'will-redirect', callback: (event: { preventDefault(): void }, url: string) => void): unknown;
    setWindowOpenHandler(callback: (details: { url: string }) => { action: 'deny' }): void;
  };
}

type PageResult = { kind: string; profile?: WebStatusProfile; presence?: 'auto' | 'away'; enabled?: boolean; pauseEnd?: string; stage?: string; conversationId?: string };

interface Dependencies {
  createWindow(options: SlackWebTestWindowOptions): SlackWebTestWindow;
}

const unsignedSlackPage = (url: URL) => /(?:^|\/)signin(?:\/|$)/.test(url.pathname) ||
  (url.origin === slackAppOrigin && /^\/(?:workspace-signin|ssb\/first)\/?$/.test(url.pathname));
const slackOrigin = (value: string): URL | undefined => {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && (url.hostname === 'slack.com' || url.hostname.endsWith('.slack.com'))) return url;
  } catch { /* an unloaded browser has no URL */ }
};

async function bounded<T>(promise: Promise<T>, delay: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Slack browser operation timed out')), delay);
    })]);
  } finally { clearTimeout(timeout); }
}

function failed(kind: string): SlackWebResult<never> {
  switch (kind) {
    case 'workspace-mismatch': case 'reauthentication-required': case 'concurrent-status-change': case 'unrecognized-ui':
    case 'unconfirmed': case 'unavailable': return { kind };
    case 'readback-mismatch': return { kind: 'unconfirmed' };
    default: return { kind: 'unrecognized-ui' };
  }
}

/** Create a dedicated browser transport for one deliberately configured Slack workspace. */
export function createInternalSlackWebConnection(config: SlackWebTransportConfig, dependencies: Dependencies) {
  const { teamId } = config;
  let conversationId = config.conversationId;
  let ownedPause: { label: string; expiresAt: number; scope: SlackWebDnd['scope'] } | undefined;
  const clientPath = `/client/${teamId}`;
  const selfPath = () => `${clientPath}/${conversationId}`;
  let loginWindow: SlackWebTestWindow | undefined;

  function open(show: boolean) {
    const window = dependencies.createWindow({ show, focusable: show, skipTaskbar: !show,
      webPreferences: { partition: config.partition ?? partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    const guard = (event: { preventDefault(): void }, url: string) => {
      if (!slackOrigin(url)) event.preventDefault();
    };
    window.webContents.on('will-navigate', guard);
    window.webContents.on('will-redirect', guard);
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (show && slackOrigin(url)) void window.webContents.loadURL(url).catch(() => undefined);
      return { action: 'deny' };
    });
    return window;
  }

  function checkLocation(url: string, selfDm: boolean): string | undefined {
    const page = slackOrigin(url);
    if (!page) return 'unavailable';
    if (unsignedSlackPage(page)) return 'reauthentication-required';
    if (page.origin !== slackAppOrigin || (page.pathname !== clientPath && !page.pathname.startsWith(`${clientPath}/`))) return 'workspace-mismatch';
    if (selfDm && page.pathname !== selfPath()) return 'workspace-mismatch';
  }

  async function run<I>(
    action: (input: I) => Promise<PageResult>,
    input: I,
    { selfDm = false, deadline = Infinity }: { selfDm?: boolean; deadline?: number } = {},
  ): Promise<PageResult> {
    if (loginWindow) return { kind: 'reauthentication-required' };
    const remaining = () => deadline - performance.now();
    if (remaining() <= 0) return { kind: 'unavailable' };
    const window = open(false);
    let activated = window.isVisible() || window.isFocused();
    const markActivated = () => { activated = true; };
    window.on('show', markActivated);
    window.on('focus', markActivated);
    const contents = window.webContents;
    try {
      try { await bounded(contents.loadURL(`${slackAppOrigin}${selfDm ? selfPath() : clientPath}`), Math.min(20_000, remaining())); }
      catch (error) {
        if (!/ERR_ABORTED/.test(String(error))) return { kind: checkLocation(contents.getURL(), selfDm) ?? 'unavailable' };
        await bounded((async () => {
          while (!window.isDestroyed() && contents.isLoadingMainFrame()) await new Promise(resolve => setTimeout(resolve, 125));
        })(), Math.min(10_000, remaining()));
      }
      const locationFailure = checkLocation(contents.getURL(), selfDm);
      if (locationFailure) return { kind: locationFailure };
      if (activated || remaining() <= 0) return { kind: 'unavailable' };
      const code = `(${action})(${JSON.stringify(input)})`;
      const result = await bounded(contents.executeJavaScriptInIsolatedWorld(1001, [{ code }]), Math.min(45_000, remaining()));
      if (activated || window.isVisible() || window.isFocused()) return { kind: 'unavailable' };
      const finalLocationFailure = checkLocation(contents.getURL(), selfDm);
      if (finalLocationFailure) return { kind: finalLocationFailure };
      return result && typeof result === 'object' && 'kind' in result && typeof result.kind === 'string'
        ? result as PageResult : { kind: 'unrecognized-ui' };
    } catch (error) {
      if (window.isDestroyed() || activated) return { kind: 'unavailable' };
      let locationFailure = checkLocation(contents.getURL(), selfDm);
      if (!locationFailure && /disposed|destroyed|navigated/i.test(String(error))) {
        // Slack can tear down the old renderer before committing its sign-in redirect.
        // Observe navigation only. Replaying a write here could apply it twice.
        const redirectDeadline = Math.min(deadline, performance.now() + 2_500);
        while (!locationFailure && performance.now() < redirectDeadline) {
          await new Promise(resolve => setTimeout(resolve, Math.min(125, redirectDeadline - performance.now())));
          if (window.isDestroyed() || activated) return { kind: 'unavailable' };
          locationFailure = checkLocation(contents.getURL(), selfDm);
        }
      }
      return { kind: locationFailure ?? 'unavailable' };
    }
    finally { if (!window.isDestroyed()) window.destroy(); }
  }

  const verified = <T>(value: T): SlackWebResult<T> => ({ kind: 'ok', teamId, value });
  const workspace: SlackWebWorkspace = {
    teamId, teamName: config.teamName ?? 'bloggerbutze (web test)', userName: config.userName ?? null,
    transport: {
      async readProfile() {
        const result = await run(webStatusPage, { teamId, operation: 'read' });
        return result.kind === 'ok' && result.profile ? verified(result.profile) : failed(result.kind);
      },
      async setProfile(profile, expected) {
        const proposed = {
          status_text: profile.status_text, status_emoji: profile.status_emoji, status_expiration: profile.status_expiration ?? 0,
        };
        const previous = expected.status_expiration_preset ? expected : { ...expected, status_expiration: expected.status_expiration ?? 0 };
        const result = await run(webStatusPage, !proposed.status_text && !proposed.status_emoji
          ? { teamId, operation: 'clear', expected: previous }
          : { teamId, operation: 'set', profile: proposed, expected: previous });
        return result.kind === 'ok' ? verified(result.profile) : failed(result.kind);
      },
      async setPresence(presence) {
        const maxAttempts = 3;
        // All attempts share one budget so a slow web session does not hold up the status queue indefinitely.
        const deadline = performance.now() + 30_000;
        // A fresh window checks the state before every toggle. Retry only after a stable mismatch.
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          if (performance.now() >= deadline) break;
          const result = await run(slackWebPresencePage, { teamId, presence }, { deadline });
          if (result.kind === 'ok' && result.presence === presence) {
            logger.info('[slack-web] Presence confirmed', { presence, attempt });
            return verified(undefined);
          }
          if (result.kind === 'confirmed-mismatch') continue;
          if (result.kind === 'unavailable' && performance.now() >= deadline) break;
          return failed(result.kind === 'ok' ? 'unconfirmed' : result.kind);
        }
        return failed('unconfirmed');
      },
      async setDnd(action) {
        let result: PageResult;
        if (action.kind === 'disable') {
          // Keep manual and changed pauses intact, even after this workspace signs in again.
          if (!ownedPause || ownedPause.expiresAt <= Date.now()) {
            ownedPause = undefined;
            return verified('skipped' as const);
          }
          if (action.scope && ownedPause.scope !== action.scope) return verified('skipped' as const);
          result = await run(slackWebDndPage, { teamId, operation: 'disable', expectedPauseEnd: ownedPause.label });
          if (result.kind === 'skipped' || (result.kind === 'ok' && result.enabled === false)) ownedPause = undefined;
        } else {
          if (!conversationId) {
            const ownConversation = await run(findSlackSelfConversation, { teamId });
            if (ownConversation.kind !== 'ok' || !ownConversation.conversationId) return failed(ownConversation.kind);
            conversationId = ownConversation.conversationId;
          }
          const minutes = Math.min(action.minutes, config.dndLimitMinutes ?? action.minutes);
          const expiresAt = Date.now() + minutes * 60_000;
          result = await run(slackWebDndCommandPage, { teamId, conversationId, minutes }, { selfDm: true });
          // The command can clear the composer before the current menu reflects the pause.
          // Read a fresh workspace window without sending the command again.
          if (result.kind === 'unrecognized-ui' && result.stage === 'pause-unverified') {
            result = await run(slackWebDndPage, { teamId, operation: 'read' });
          }
          if (result.kind === 'ok' && result.enabled) {
            ownedPause = result.pauseEnd ? { label: result.pauseEnd, expiresAt, scope: action.scope } : undefined;
          }
        }
        if (result.kind === 'skipped') {
          logger.info('[slack-web] Notification pause left unchanged', { action: action.kind, reason: result.stage });
          return verified('skipped' as const);
        }
        if (result.kind !== 'ok') {
          logger.info('[slack-web] Internal notification pause not confirmed', {
            action: action.kind, reason: result.kind, stage: result.stage,
          });
        }
        return result.kind === 'ok' && result.enabled === (action.kind === 'enable')
          ? verified(undefined) : failed(result.kind === 'ok' ? 'unconfirmed' : result.kind);
      },
    },
  };

  async function signIn() {
    if (loginWindow) throw new Error('The Slack sign-in window is already open');
    const window = loginWindow = open(true);
    try {
      const closed = new Promise<void>(resolve => window.once('closed', resolve));
      await window.webContents.loadURL(workspaceUrl);
      await closed;
    } finally {
      loginWindow = undefined;
      if (!window.isDestroyed()) window.destroy();
    }
  }

  return {
    workspace,
    signIn,
    resetSelfConversation: () => { conversationId = config.conversationId; },
  };
}
