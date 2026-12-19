// Exercise the real music adapters without Slack credentials or status writes.
const { execFile, exec } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const electron = process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE ? require('electron') : undefined;

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);
const { SourceRegistry } = require(path.resolve(process.env.MUSIC_BUILD_DIR || 'dist', 'services/sources/sourceRegistry'));

async function main() {
  assert.equal(process.platform, 'darwin', 'This measurement requires macOS');
  if (electron) {
    electron.app.setName('Slack Status Bot Music Measurement');
    electron.app.setPath('userData', fs.mkdtempSync('/private/tmp/slack-music-measurement-'));
    await electron.app.whenReady();
    electron.app.dock.hide();
    await delay(2000);
  }
  const duration = Number(process.argv[2] || 90);
  const output = process.argv[3];
  const maxStarts = process.argv[4] === undefined ? Infinity : Number(process.argv[4]);
  assert.ok(Number.isFinite(duration) && duration > 0);
  const { stdout } = await execFileAsync('/usr/bin/pgrep', ['-x', 'WindowServer']);
  const windowServerPid = stdout.trim();
  assert.match(windowServerPid, /^\d+$/);
  let appleScriptStarts = 0;
  let cycles = 0;
  const states = new Set();
  const registry = new SourceRegistry(undefined, async command => {
    if (command.startsWith('osascript ')) appleScriptStarts++;
    return execAsync(command, { timeout: 10000 });
  });
  for (const source of registry.getSourceNames()) {
    registry.setEnabled(source, source === 'spotify' || source === 'appleMusic');
  }
  const notificationCounts = { spotify: 0, appleMusic: 0 };
  let stopNotifications;
  if (process.env.MUSIC_NOTIFICATIONS === '1') {
    assert.ok(electron, 'Run with Electron to measure real native music notifications');
    const { createMusicPlaybackSubscription } = require('../dist/main/musicPlaybackNotifications');
    const subscribe = createMusicPlaybackSubscription(electron.systemPreferences);
    stopNotifications = registry.watchMusicChanges(onChange => subscribe(source => {
      notificationCounts[source]++;
      onChange(source);
    }));
  }
  const started = Date.now();
  const samples = [];
  async function sample() {
    const { stdout } = await execFileAsync('/usr/bin/top', ['-l', '1', '-pid', windowServerPid, '-stats', 'pid,command,ports']);
    const row = stdout.match(new RegExp(`^\\s*${windowServerPid}\\s+WindowServer\\s+(\\d+)`, 'm'));
    assert.ok(row, 'WindowServer disappeared or its port count is unavailable');
    const point = { seconds: (Date.now() - started) / 1000, ports: Number(row[1]), appleScriptStarts, cycles };
    samples.push(point);
    console.log(JSON.stringify(point));
  }
  await sample();
  let nextSample = Date.now() + 15000;
  while (Date.now() - started < duration * 1000) {
    const statuses = await registry.getStatuses();
    states.add(JSON.stringify({ spotify: statuses.spotify.isActive, appleMusic: statuses.appleMusic.isActive }));
    cycles++;
    if (Date.now() >= nextSample) {
      await sample();
      nextSample = Date.now() + 15000;
    }
    await delay(1000);
  }
  await sample();
  const elapsed = samples.at(-1).seconds - samples[0].seconds;
  const portDelta = samples.at(-1).ports - samples[0].ports;
  const report = { startedAt: new Date(started).toISOString(), windowServerPid: Number(windowServerPid),
    durationSeconds: elapsed, cycles, appleScriptStarts, notificationCounts, appleScriptStartsPerMinute: appleScriptStarts * 60 / elapsed,
    portDelta, portsPerMinute: portDelta * 60 / elapsed, states: [...states].map(JSON.parse), samples };
  if (output) fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
  stopNotifications?.();
  assert.ok(appleScriptStarts <= maxStarts, `Repeated music polling started osascript ${appleScriptStarts} times (budget ${maxStarts})`);
}

main().then(() => electron?.app.exit(0)).catch(error => {
  console.error(error.message);
  if (electron) electron.app.exit(1);
  else process.exitCode = 1;
});
