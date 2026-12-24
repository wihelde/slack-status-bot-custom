const { app, BrowserWindow, session } = require('electron');
const { lstatSync, mkdirSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { isAbsolute } = require('node:path');
const { parseArgs } = require('node:util');
const { pageAction } = require('./status-page.cjs');
const { roundtrip } = require('./roundtrip.cjs');

const partition = 'persist:slack-web-prototype-bloggerbutze';
const workspaceUrl = 'https://bloggerbutze.slack.com/';
const { values, positionals } = parseArgs({ options: { team: { type: 'string' }, 'profile-dir': { type: 'string', default: '/private/tmp/ssb-web-prototype-profile' } }, allowPositionals: true });
const profileDirectory = values['profile-dir'];
const [command] = positionals;
const teamId = values.team;
if (!isAbsolute(profileDirectory) || positionals.length !== 1 || !['login', 'read', 'presence', 'probe-signed-out', 'roundtrip'].includes(command) || (command !== 'login' && !/^T[A-Z0-9]+$/.test(teamId ?? ''))) {
  console.error('Usage: electron scripts/slack-web-prototype/electron.cjs login | read --team T… | presence --team T… | probe-signed-out --team T… | roundtrip --team T… [--profile-dir /absolute/path]');
  process.exit(2);
}

mkdirSync(profileDirectory, { recursive: true, mode: 0o700 });
const profile = lstatSync(profileDirectory);
if (!profile.isDirectory() || profile.uid !== process.getuid() || profile.mode & 0o077) {
  console.error('The prototype browser profile must be a private directory owned by the current user.');
  process.exit(2);
}
app.setPath('userData', profileDirectory);
if (!app.requestSingleInstanceLock()) process.exit(2);
app.on('window-all-closed', () => {});

function openWindow(show) {
  const window = new BrowserWindow({
    show,
    focusable: show,
    skipTaskbar: !show,
    webPreferences: { partition: command === 'probe-signed-out' ? 'slack-web-prototype-empty-session' : partition, nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (show && new URL(url).protocol === 'https:') void window.loadURL(url).catch(() => undefined);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).protocol !== 'https:') event.preventDefault();
  });
  return window;
}

async function login() {
  const window = openWindow(true);
  const closed = new Promise(resolve => window.once('closed', resolve));
  await window.loadURL(workspaceUrl);
  console.log('Complete the Slack login in the visible window, then close it.');
  await closed;
  session.fromPartition(partition).flushStorageData();
}

async function withTimeout(promise, milliseconds) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('timeout')), milliseconds);
    })]);
  } finally {
    clearTimeout(timeout);
  }
}

async function waitForPage(contents) {
  const deadline = Date.now() + 10000;
  do {
    if (!contents.isLoadingMainFrame() && contents.getURL().startsWith('https://')) return true;
    await new Promise(resolve => setTimeout(resolve, 125));
  } while (Date.now() < deadline);
  return false;
}

const automationWindows = { total: 0, activated: 0 };

async function runOperation(contents, operation, status, expected) {
  try {
    await withTimeout(contents.loadURL(`https://app.slack.com/client/${teamId}`), 20000);
  } catch (error) {
    // Slack can redirect to a sign-in page while the initial load is pending.
    if (!/ERR_ABORTED/.test(String(error)) && error?.code !== 'ERR_ABORTED' && error?.errno !== -3) {
      return { kind: 'browser-unavailable', stage: 'workspace-load' };
    }
  }
  if (!await waitForPage(contents)) return { kind: 'browser-unavailable', stage: 'navigation' };
  const code = `(${pageAction})(${JSON.stringify({ teamId, operation, status, expected })})`;
  try {
    return await withTimeout(contents.executeJavaScriptInIsolatedWorld(1001, [{ code }]), 45000);
  } catch {
    const current = new URL(contents.getURL());
    const slackOrigin = current.hostname === 'slack.com' || current.hostname.endsWith('.slack.com');
    if (slackOrigin && /(?:^|\/)signin(?:\/|$)/.test(current.pathname)) return { kind: 'reauthentication-required' };
    return { kind: 'browser-unavailable', stage: 'renderer' };
  }
}

async function operate(operation, status, expected) {
  const window = openWindow(false);
  automationWindows.total++;
  let activated = window.isVisible() || window.isFocused();
  const recordActivation = () => { activated = true; };
  window.on('show', recordActivation);
  window.on('focus', recordActivation);
  try {
    const result = await runOperation(window.webContents, operation, status, expected);
    activated ||= window.isVisible() || window.isFocused();
    return activated ? { kind: 'automation-window-activated' } : result;
  } finally {
    if (activated) automationWindows.activated++;
    if (!window.isDestroyed()) window.destroy();
  }
}

app.whenReady().then(async () => {
  if (command === 'login') return login();
  if (process.platform === 'darwin') app.setActivationPolicy('accessory');
  if (command === 'roundtrip') {
    const run = randomUUID().slice(0, 8);
    const testStatuses = [
      { text: `Slack Status Bot test ${run} track 1`, emoji: 'pizza' },
      { text: `Slack Status Bot test ${run} track 2`, emoji: 'broccoli' },
      { text: `Slack Status Bot test ${run} track 3`, emoji: 'pizza' },
    ];
    const result = await roundtrip(operate, testStatuses);
    console.log(JSON.stringify({ ...result, automationWindows }));
    if (result.kind !== 'ok') process.exitCode = 1;
    return;
  }
  const result = await operate(command === 'presence' ? 'availability' : 'read');
  // Never print profile text or Slack account data.
  console.log(JSON.stringify({ kind: result.kind, stage: result.stage, presence: result.presence, automationWindows }));
  const expected = command === 'probe-signed-out' ? 'reauthentication-required' : 'ok';
  if (result.kind !== expected) process.exitCode = 1;
}).catch(() => {
  console.error('Slack prototype could not complete its browser operation.');
  process.exitCode = 1;
}).finally(() => app.exit(process.exitCode ?? 0));
