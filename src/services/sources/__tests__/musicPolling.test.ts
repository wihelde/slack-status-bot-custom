import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SourceRegistry, type MusicSource } from '../sourceRegistry';
import { expectConsoleMessages } from '../../../__tests__/helpers/expectedConsole';

describe('macOS music polling', () => {
  const platform = process.platform;
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    vi.useRealTimers();
  });

  it('does not start AppleScript for closed music apps', async () => {
    const scripts: string[] = [];
    const registry = new SourceRegistry(undefined, async command => {
      if (command.startsWith('pgrep')) throw Object.assign(new Error('No process'), { code: 1 });
      scripts.push(command);
      return { stdout: '', stderr: '' };
    });
    for (const source of registry.getSourceNames()) registry.setEnabled(source, source === 'spotify' || source === 'appleMusic');

    await registry.getStatuses();
    await registry.getStatuses();

    expect(scripts).toEqual([]);
  });

  it('refreshes start, pause and track changes on notifications without repeated idle scripts', async () => {
    vi.useFakeTimers();
    let spotify = 'paused';
    let appleMusic = 'paused';
    const scripts: string[] = [];
    const registry = new SourceRegistry(undefined, async command => {
      if (command.startsWith('pgrep')) return { stdout: '123', stderr: '' };
      scripts.push(command);
      return { stdout: command.includes('"Spotify"') ? spotify : appleMusic, stderr: '' };
    });
    for (const source of registry.getSourceNames()) registry.setEnabled(source, source === 'spotify' || source === 'appleMusic');
    let changed!: (source: MusicSource) => void;
    const unsubscribe = vi.fn();
    const stop = registry.watchMusicChanges(listener => { changed = listener; return unsubscribe; });

    expect((await registry.getStatuses()).spotify.isActive).toBe(false);
    for (let second = 0; second < 59; second++) {
      await vi.advanceTimersByTimeAsync(1000);
      await registry.getStatuses();
    }
    expect(scripts).toHaveLength(2);

    for (const source of ['spotify', 'appleMusic'] as const) {
      for (const playback of ['playing\nArtist - First', 'playing\nArtist - Second', 'paused']) {
        if (source === 'spotify') spotify = playback;
        else appleMusic = playback;
        changed(source);
        const status = (await registry.getStatuses())[source];
        expect(status.isActive).toBe(playback !== 'paused');
        expect(status.message).toBe(playback.split('\n')[1]);
      }
    }
    expect(scripts).toHaveLength(8);
    // A missed notification still converges after the safety interval.
    spotify = 'playing\nArtist - Missed';
    await vi.advanceTimersByTimeAsync(60000);
    expect((await registry.getStatuses()).spotify.message).toBe('Artist - Missed');
    stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('bounds script starts and still detects playback if native subscription fails', async () => {
    vi.useFakeTimers();
    expectConsoleMessages('error', [/^Could not subscribe to music playback changes:$/],
      'Native Registrierung schlägt absichtlich fehl; Musikerkennung verwendet langsamere Kontrollabfragen.');
    let playback = 'paused';
    const scripts = vi.fn(async () => ({ stdout: playback, stderr: '' }));
    const registry = new SourceRegistry(undefined, async command =>
      command.startsWith('pgrep') ? { stdout: '123', stderr: '' } : scripts());
    for (const source of registry.getSourceNames()) registry.setEnabled(source, source === 'spotify');
    const stop = registry.watchMusicChanges(() => { throw new Error('Rejected'); });
    await registry.getStatuses();
    playback = 'playing\nArtist - Song';
    for (let second = 0; second < 4; second++) {
      await vi.advanceTimersByTimeAsync(1000);
      await registry.getStatuses();
    }
    expect(scripts).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect((await registry.getStatuses()).spotify.isActive).toBe(true);
    expect(scripts).toHaveBeenCalledTimes(2);
    stop();
  });
});
