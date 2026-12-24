import { createRequire } from 'module';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const electronPath = process.argv[2] || require('electron');

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-status-bot-smoke-'));
const userDataDir = path.join(tmpRoot, 'userData');
const debuggingPort = await findFreePort();
const stdout = [];
const stderr = [];
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
const realIngestion = process.env.SLACK_STATUS_BOT_POSTHOG_INGESTION_TEST === '1';
const connectionScenario = process.env.SLACK_STATUS_BOT_POSTHOG_CONNECTION_TEST === '1';
if (connectionScenario && !realIngestion) throw new Error('Connection ingestion requires explicit test ingestion');
const connectionResultPath = path.join(tmpRoot, 'connections.json');
const diagnosticScenario = process.env.SLACK_STATUS_BOT_POSTHOG_DIAGNOSTIC_TEST === '1';
if (diagnosticScenario && !realIngestion) throw new Error('Diagnostic ingestion requires explicit test ingestion');
const diagnosticResultPath = path.join(tmpRoot, 'diagnostics.json');
const startedAt = new Date().toISOString();

let electronProcess;
let electronClosed;
let webSocket;

try {
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(
    path.join(userDataDir, 'config.json'),
    JSON.stringify(
      {
        slackTokens: [],
        hasCompletedFirstRun: true,
        logLevel: 'ERROR',
        telemetryEnabled: realIngestion,
      },
      null,
      2
    ),
    'utf-8'
  );

  electronProcess = spawn(
    electronPath,
    [
      ...(process.argv[2] ? [] : [appDir]),
      // Chromium cannot use its sandbox when CI runs this test container as root.
      ...(process.platform === 'linux' && process.getuid() === 0 ? ['--no-sandbox'] : []),
    ],
    {
      cwd: appDir,
      env: {
        ...childEnv,
        NODE_ENV: 'production',
        SLACK_STATUS_BOT_TELEMETRY_ENVIRONMENT: 'test',
        ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
        SLACK_STATUS_BOT_REMOTE_DEBUGGING_PORT: String(debuggingPort),
        SLACK_STATUS_BOT_USER_DATA_DIR: userDataDir,
        SLACK_STATUS_BOT_DIAGNOSTIC_RESULT: diagnosticResultPath,
        SLACK_STATUS_BOT_CONNECTION_RESULT: connectionResultPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  electronClosed = new Promise(resolve => {
    electronProcess.once('close', resolve);
  });
  electronProcess.once('error', error => stderr.push(error.message));

  collectOutput(electronProcess.stdout, stdout);
  collectOutput(electronProcess.stderr, stderr);

  electronProcess.once('exit', code => {
    if (code !== 0 && webSocket === undefined) {
      console.error(formatProcessOutput('Electron exited before the renderer was reachable.'));
    }
  });

  const target = await waitForRendererTarget(debuggingPort);
  const client = await connectToDevTools(target.webSocketDebuggerUrl);
  webSocket = client.webSocket;

  await client.send('Runtime.enable');
  const evaluation = await client.send('Runtime.evaluate', {
    expression: `(
      async () => {
        const api = window.electronAPI;
        if (!api) {
          return { hasElectronAPI: false };
        }

        const [snapshot, tokens, telemetry] = await Promise.all([
          api.getAppSnapshot(),
          api.getTokens(),
          api.getTelemetrySettings(),
        ]);
        const deadline = Date.now() + 5000;
        while (!document.querySelector('h1') && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        const savedLevel = await api.setLogLevel('WARN');
        const level = await api.getLogLevel();

        return {
          hasElectronAPI: true,
          snapshotSuccess: snapshot?.success === true,
          tokensSuccess: tokens?.success === true,
          tokenCount: tokens?.data?.count ?? null,
          tokensConfigured: snapshot?.data?.setup?.tokensConfigured ?? null,
          daemonRunning: snapshot?.data?.daemon?.running ?? null,
          isFirstRun: snapshot?.data?.setup?.isFirstRun ?? null,
          renderedTitle: document.querySelector('h1')?.textContent,
          settingsRoundTrip: savedLevel?.success === true && level?.data === 'WARN',
          appVersion: snapshot?.data?.app?.version,
          telemetry: telemetry?.success ? telemetry.data : null,
        };
      }
    )()`,
    awaitPromise: true,
    returnByValue: true,
  });

  const smokeResult = evaluation.result?.value;

  assertEqual(smokeResult?.hasElectronAPI, true, 'window.electronAPI should be exposed');
  assertEqual(smokeResult?.snapshotSuccess, true, 'getAppSnapshot should resolve successfully');
  assertEqual(smokeResult?.tokensSuccess, true, 'getTokens should resolve successfully');
  assertEqual(smokeResult?.tokenCount, 0, 'isolated config should not contain tokens');
  assertEqual(smokeResult?.tokensConfigured, false, 'snapshot should report no configured tokens');
  assertEqual(smokeResult?.daemonRunning, false, 'daemon should stay stopped without tokens');
  assertEqual(smokeResult?.isFirstRun, false, 'seeded config should skip first-run state');
  assertEqual(smokeResult?.renderedTitle, 'Slack Status Bot', 'the built React UI should render');
  assertEqual(smokeResult?.settingsRoundTrip, true, 'settings should round-trip through preload and host IPC');
  assertEqual(JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).logLevel, 'WARN',
    'host IPC should persist settings in the isolated profile');
  await checkOfflineHelp(client, smokeResult.appVersion);

  const persisted = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'));
  assertEqual(smokeResult.telemetry?.enabled, realIngestion, 'collection should follow the isolated test preference');
  assertEqual(smokeResult.telemetry?.diagnosticId, persisted.installationId, 'host IPC should expose the persisted diagnostic ID');
  if (realIngestion) {
    assertEqual(smokeResult.telemetry?.environment, 'test', 'packaged ingestion must use the explicit test environment');
    // Optional diagnostics use fake Slack responses in the same isolated packaged host.
    let diagnostics;
    if (diagnosticScenario) {
      const deadline = Date.now() + 90_000;
      while (!fs.existsSync(diagnosticResultPath) && Date.now() < deadline) await delay(250);
      diagnostics = JSON.parse(fs.readFileSync(diagnosticResultPath, 'utf8'));
      if (diagnostics.error) throw new Error(diagnostics.error);
      assertEqual(diagnostics.live_slack_mutations, 0, 'diagnostics must not change live Slack state');
      assertEqual(diagnostics.original_source_frame, 'src/main/diagnosticScenario.ts',
        'packaged diagnostics should resolve original TypeScript locations');
    }
    let connections;
    if (connectionScenario) {
      const deadline = Date.now() + 90_000;
      while (!fs.existsSync(connectionResultPath) && Date.now() < deadline) await delay(250);
      connections = JSON.parse(fs.readFileSync(connectionResultPath, 'utf8'));
      if (connections.error) throw new Error(connections.error);
      assertEqual(connections.live_slack_mutations, 0, 'connections must not change live Slack state');
      assertEqual(connections.live_authorizations, 0, 'connections must not authorize with live Slack');
    }
    await delay(6500);
    const result = {
      diagnostic_id: persisted.installationId,
      distinct_id: `test:${persisted.installationId}`,
      environment: 'test',
      app_version: smokeResult.appVersion,
      event: 'app_activity', reason: 'startup', started_at: startedAt,
      ...(diagnostics ? { diagnostics } : {}),
      ...(connections ? { connections } : {}),
      finished_at: new Date().toISOString(),
      ingestion: 'pending parent verification in PostHog',
    };
    if (process.env.SLACK_STATUS_BOT_POSTHOG_TEST_RESULT) {
      fs.writeFileSync(process.env.SLACK_STATUS_BOT_POSTHOG_TEST_RESULT, JSON.stringify(result, null, 2));
    }
    console.log('[posthog test] ' + JSON.stringify(result));
  }
  const disabled = await client.send('Runtime.evaluate', {
    expression: 'window.electronAPI.setTelemetryEnabled(false)', awaitPromise: true, returnByValue: true,
  });
  assertEqual(disabled.result?.value?.data?.enabled, false, 'host opt-out should take effect');
  assertEqual(JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).telemetryEnabled, false,
    'host IPC should persist the shared opt-out');

} catch (error) {
  console.error('[smoke] Electron renderer IPC smoke test failed.');
  console.error(error instanceof Error ? error.message : String(error));
  console.error(formatProcessOutput());
  process.exitCode = 1;
} finally {
  if (webSocket) {
    webSocket.close();
  }

  if (electronProcess) {
    // Wait for Chromium to stop writing its profile before deleting it.
    const killTimer = setTimeout(() => electronProcess.kill('SIGKILL'), 5000);
    electronProcess.kill();
    await electronClosed;
    clearTimeout(killTimer);
  }

  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

if (!process.exitCode) console.log('[smoke] Electron renderer, offline Help, IPC and persisted settings passed.');

async function checkOfflineHelp(client, installedVersion) {
  await client.send('Network.enable');
  await client.send('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] });
  try {
    const evaluation = await client.send('Runtime.evaluate', {
      expression: `(${inspectHelp})(${JSON.stringify(installedVersion.split('+', 1)[0])})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (evaluation.exceptionDetails) {
      throw new Error(evaluation.exceptionDetails.exception?.description || 'Offline Help evaluation failed');
    }
    assertEqual(evaluation.result?.value, true, 'Guide, installed release notes and internal navigation should work offline');
  } finally {
    await client.send('Network.setBlockedURLs', { urls: [] });
    await client.send('Network.disable');
  }
}

async function inspectHelp(installedVersion) {
  const waitFor = async (find, description) => {
    const deadline = Date.now() + 2000;
    do {
      const element = find();
      if (element) return element;
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    throw new Error(`Offline Help did not render ${description}`);
  };
  const button = name => [...document.querySelectorAll('button')].find(item => item.textContent.trim() === name);
  const compareHeading = () => document.querySelector('[data-help-content="guide"] #choose-a-connection-method');

  (await waitFor(() => button('Help'), 'the Help button')).click();
  await waitFor(compareHeading, 'the workspace connection guide');
  (await waitFor(() => button("What's new"), 'the release notes button')).click();

  const release = await waitFor(() => document.querySelector('[data-help-content="releases"] article'),
    'the release notes');
  if (release.getAttribute('aria-current') !== 'true' || !release.querySelector('h2, h3')?.textContent.includes(installedVersion)) {
    throw new Error('Offline Help did not highlight the installed release first');
  }

  const link = await waitFor(() => document.querySelector(
    '[data-help-content="releases"] a[data-help-view="guide"][href="#choose-a-connection-method"]'),
  'the connection comparison link');
  const currentUrl = location.href;
  link.click();
  const heading = await waitFor(() => {
    const target = compareHeading();
    return target && document.activeElement === target ? target : null;
  }, 'the focused comparison heading after navigating from the changelog');
  const main = heading.closest('main');
  const { top, bottom } = main.getBoundingClientRect();
  const headingTop = heading.getBoundingClientRect().top;
  return location.href === currentUrl && main.scrollTop > 0 && headingTop >= top && headingTop < bottom;
}

function collectOutput(stream, sink) {
  stream.setEncoding('utf-8');
  stream.on('data', chunk => {
    sink.push(chunk);
    while (sink.join('').length > 4000) {
      sink.shift();
    }
  });
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function formatProcessOutput(prefix = '') {
  const output = [
    prefix,
    stdout.length > 0 ? `stdout:\n${stdout.join('')}` : '',
    stderr.length > 0 ? `stderr:\n${stderr.join('')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return output || 'No Electron process output captured.';
}

async function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') {
          resolve(address.port);
          return;
        }

        reject(new Error('Could not allocate a local debugging port.'));
      });
    });
    server.on('error', reject);
  });
}

async function waitForRendererTarget(port) {
  const deadline = Date.now() + 20000;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const targets = await getJson(`http://127.0.0.1:${port}/json/list`);
      const pageTarget = targets.find(
        target => target.type === 'page' && target.webSocketDebuggerUrl
      );

      if (pageTarget) {
        return pageTarget;
      }
    } catch (error) {
      lastError = error;
    }

    await delay(250);
  }

  throw new Error(
    `Timed out waiting for Electron renderer target.${
      lastError instanceof Error ? ` Last error: ${lastError.message}` : ''
    }`
  );
}

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(1000) });

  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }

  return response.json();
}

async function connectToDevTools(url) {
  const webSocket = new WebSocket(url);
  const pending = new Map();
  let nextId = 1;

  await new Promise((resolve, reject) => {
    webSocket.addEventListener('open', resolve, { once: true });
    webSocket.addEventListener('error', reject, { once: true });
  });

  webSocket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);

    if (!request) {
      return;
    }

    pending.delete(message.id);

    if (message.error) {
      request.reject(new Error(message.error.message));
      return;
    }

    request.resolve(message.result);
  });
  webSocket.addEventListener('close', () => {
    for (const request of pending.values()) request.reject(new Error('Electron DevTools connection closed'));
    pending.clear();
  });

  return {
    webSocket,
    send(method, params = {}) {
      const id = nextId;
      nextId += 1;

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Electron DevTools ${method} timed out`));
        }, 10000);
        pending.set(id, {
          resolve: result => { clearTimeout(timer); resolve(result); },
          reject: error => { clearTimeout(timer); reject(error); },
        });
        webSocket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
