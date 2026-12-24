import { BrowserWindow, session } from 'electron';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkspaceConnectionSummary } from '../contracts/ipc';
import type { WorkspaceConnectionIssue } from '../contracts/appSnapshot';
import { createInternalSlackWebConnection } from './internalSlackWebConnection';
import { continueInSlackBrowser } from './slackWebWorkspacePage';

const slackApp = 'https://app.slack.com';

interface WebRegistration {
  host: string;
  teamId: string;
}

export function parseSlackWorkspaceHost(address: string): string | undefined {
  const match = /^(?:https:\/\/)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.slack\.com)\/?$/i.exec(address.trim());
  const host = match?.[1].toLowerCase();
  if (!host || host.split('.')[0].length > 63 || /^(app|api|www|files|hooks|status|docs)\./.test(host)) return;
  return host;
}

function isRegistration(value: unknown): value is WebRegistration {
  if (!value || typeof value !== 'object' || !('host' in value) || !('teamId' in value)) return false;
  return typeof value.host === 'string' && parseSlackWorkspaceHost(value.host) === value.host &&
    typeof value.teamId === 'string' && /^T[A-Z0-9]+$/.test(value.teamId);
}

type WebConnection = ReturnType<typeof createInternalSlackWebConnection>;
type SignInStep = 'workspace-address' | 'open-in-browser';

function partitionFor(host: string) {
  return `persist:slack-web-${host}`;
}

function workspaceFromUrl(value: string) {
  try {
    const url = new URL(value);
    return url.origin === slackApp ? /^\/client\/(T[A-Z0-9]+)(?:\/|$)/.exec(url.pathname)?.[1] : undefined;
  } catch { return undefined; }
}

function createWindow(host: string, show: boolean) {
  const window = new BrowserWindow({ show, focusable: show, skipTaskbar: !show,
    title: 'Sign in to Slack', width: 900, height: 760,
    webPreferences: { partition: partitionFor(host), sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false } });
  // An explicitly opened sign-in may redirect through the workspace's HTTPS identity provider.
  const allowed = (value: string) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && (show || url.host === host || url.origin === slackApp);
    } catch { return false; }
  };
  const guard = (event: { preventDefault(): void }, url: string) => { if (!allowed(url)) event.preventDefault(); };
  window.webContents.on('will-navigate', guard);
  window.webContents.on('will-redirect', guard);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (show && allowed(url)) void window.loadURL(url).catch(() => undefined);
    return { action: 'deny' };
  });
  return window;
}

/** Stores workspace identities only. Electron keeps each workspace's session in its own partition. */
export class SlackWebConnections {
  private readonly file: string;
  private readonly entries = new Map<string, { registration: WebRegistration; connection: WebConnection }>();
  private readonly issues = new Map<string, WorkspaceConnectionIssue>();
  private loginOpen = false;

  constructor(directory: string) {
    this.file = join(directory, 'slack-web-workspaces.json');
    let records: unknown;
    try {
      records = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new Error('Slack web workspace settings could not be read');
    }
    if (!Array.isArray(records) || !records.every(isRegistration) ||
        new Set(records.map(record => record.teamId)).size !== records.length ||
        new Set(records.map(record => record.host)).size !== records.length) {
      throw new Error('Slack web workspace settings could not be read');
    }
    for (const registration of records) this.entries.set(registration.teamId, this.makeEntry(registration));
  }

  has(teamId: string) { return this.entries.has(teamId); }
  workspaces() { return [...this.entries.values()].map(entry => entry.connection.workspace); }

  list(): WorkspaceConnectionSummary[] {
    return [...this.entries.values()].map(({ connection: { workspace } }) => {
      const issue = this.issues.get(workspace.teamId);
      return { teamId: workspace.teamId, teamName: workspace.teamName, userName: workspace.userName, userId: null,
        state: issue === 'reauthentication-required' ? 'auth-required' : 'connected', canReconnect: true,
        mode: 'web', deliveryIssue: issue === 'unavailable' ? issue : issue && issue !== 'reauthentication-required' ? 'paused' : undefined };
    });
  }

  setIssue(teamId: string, issue?: WorkspaceConnectionIssue) {
    if (!this.entries.has(teamId)) return;
    if (issue) this.issues.set(teamId, issue);
    else this.issues.delete(teamId);
  }

  async connect(address: string, canConnect: (teamId: string) => boolean) {
    const host = parseSlackWorkspaceHost(address);
    if (!host) throw new Error('Enter a Slack workspace address such as workspace.slack.com');
    if ([...this.entries.values()].some(entry => entry.registration.host === host)) {
      throw new Error('This workspace already has a web connection. Use Reconnect.');
    }
    return this.login(host, undefined, canConnect);
  }

  async reconnect(teamId: string) {
    const entry = this.entries.get(teamId);
    if (!entry) throw new Error('Slack web workspace not found');
    return this.login(entry.registration.host, entry, () => true);
  }

  remove(teamId: string): string | undefined {
    const entry = this.entries.get(teamId);
    if (!entry) return;
    if (this.loginOpen) throw new Error('Finish or close the Slack sign-in window first');
    const registrations = [...this.entries.values()].map(value => value.registration).filter(value => value.teamId !== teamId);
    this.save(registrations);
    this.entries.delete(teamId);
    this.issues.delete(teamId);
    return entry.registration.host;
  }

  removeAll(): string[] {
    if (this.loginOpen) throw new Error('Finish or close the Slack sign-in window first');
    const hosts = [...this.entries.values()].map(entry => entry.registration.host);
    if (!hosts.length) return [];
    this.save([]);
    this.entries.clear();
    this.issues.clear();
    return hosts;
  }

  async clearSession(host: string) {
    const isolated = session.fromPartition(partitionFor(host));
    await isolated.clearStorageData();
    await isolated.clearCache();
    isolated.flushStorageData();
  }

  private save(registrations: WebRegistration[]) {
    const pending = `${this.file}.tmp`;
    writeFileSync(pending, JSON.stringify(registrations), { mode: 0o600 });
    renameSync(pending, this.file);
  }

  private makeEntry(registration: WebRegistration) {
    const connection = createInternalSlackWebConnection({ teamId: registration.teamId,
      teamName: registration.host.slice(0, -'.slack.com'.length), partition: partitionFor(registration.host) },
      { createWindow: options => new BrowserWindow(options) });
    return { registration, connection };
  }

  private async verifyAddress(registration: WebRegistration) {
    const hidden = createWindow(registration.host, false);
    try {
      // Confirm how Slack routes the exact tenant address in this authenticated partition.
      // The visible login can also offer other workspaces belonging to the signed-in user.
      void hidden.loadURL(`https://${registration.host}/`).catch(() => undefined);
      const deadline = Date.now() + 8_000;
      const completed = new Set<SignInStep>(['workspace-address']);
      while (!hidden.isDestroyed() && Date.now() < deadline) {
        const contents = hidden.webContents;
        const candidate = workspaceFromUrl(contents.getURL());
        if (candidate) return candidate === registration.teamId;
        if (!contents.isLoadingMainFrame()) {
          const step = await this.continueSignIn(contents, registration.host, completed);
          if (step) completed.add(step);
        }
        await new Promise(resolve => setTimeout(resolve, 125));
      }
      return false;
    }
    finally { if (!hidden.isDestroyed()) hidden.destroy(); }
  }

  private async continueSignIn(contents: BrowserWindow['webContents'], host: string,
    completed: ReadonlySet<SignInStep>): Promise<SignInStep | undefined> {
    try {
      const url = new URL(contents.getURL());
      const step = url.origin === `https://${host}` ? 'open-in-browser' :
        url.origin === slackApp && /^\/workspace-signin\/?$/.test(url.pathname) ? 'workspace-address' : undefined;
      if (!step || completed.has(step)) return;
      const advanced = await contents.executeJavaScriptInIsolatedWorld(1001, [{
        code: `(${continueInSlackBrowser})(${JSON.stringify(host)})`,
      }]);
      return advanced === true ? step : undefined;
    } catch { return undefined; }
  }

  private async login(host: string, existing: ReturnType<SlackWebConnections['makeEntry']> | undefined,
    canConnect: (teamId: string) => boolean): Promise<string | undefined> {
    if (this.loginOpen) throw new Error('A Slack sign-in window is already open');
    this.loginOpen = true;
    let visible: BrowserWindow | undefined;
    let connected = false;
    try {
      visible = createWindow(host, true);
      visible.on('page-title-updated', event => event.preventDefault());
      // The confirmed workspace ID lets reconnect start directly in the web client.
      const start = existing ? `${slackApp}/client/${existing.registration.teamId}` : `https://${host}/signin`;
      void visible.loadURL(start).catch(() => undefined);
      const deadline = Date.now() + 10 * 60_000;
      const completed = new Set<SignInStep>();
      let checkedTeam: string | undefined;
      let lastCheck = 0;
      while (!visible.isDestroyed() && Date.now() < deadline) {
        const contents = visible.webContents;
        const candidate = workspaceFromUrl(contents.getURL());
        if (!candidate && !contents.isLoadingMainFrame()) {
          const step = await this.continueSignIn(contents, host, completed);
          if (step) completed.add(step);
        }
        if (candidate && (candidate !== checkedTeam || Date.now() - lastCheck >= 3_000) &&
            (!existing || candidate === existing.registration.teamId)) {
          checkedTeam = candidate;
          const registration = { host, teamId: candidate };
          const entry = existing ?? this.makeEntry(registration);
          const correctAddress = existing || await this.verifyAddress(registration);
          if (!visible.isDestroyed() && correctAddress && (await entry.connection.workspace.transport.readProfile()).kind === 'ok' &&
              !visible.isDestroyed() && workspaceFromUrl(visible.webContents.getURL()) === candidate) {
            const authenticated = session.fromPartition(partitionFor(host));
            authenticated.flushStorageData();
            await authenticated.cookies.flushStore();
            if (visible.isDestroyed() || workspaceFromUrl(visible.webContents.getURL()) !== candidate) return;
            if (!existing) {
              if (this.entries.has(candidate) || !canConnect(candidate)) {
                throw new Error('This workspace is already connected. Remove the existing connection before changing modes.');
              }
              this.save([...this.entries.values()].map(value => value.registration).concat(registration));
              this.entries.set(candidate, entry);
            }
            if (existing) existing.connection.resetSelfConversation();
            this.setIssue(candidate);
            connected = true;
            return candidate;
          }
          lastCheck = Date.now();
        }
        await new Promise(resolve => setTimeout(resolve, 350));
      }
      if (!visible.isDestroyed()) throw new Error('Slack sign-in timed out. Try connecting again.');
    } finally {
      if (visible && !visible.isDestroyed()) visible.destroy();
      if (!existing && !connected) await this.clearSession(host).catch(() => undefined);
      this.loginOpen = false;
    }
  }
}
