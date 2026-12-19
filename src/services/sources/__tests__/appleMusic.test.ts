import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppleMusicAdapter } from '../appleMusic';
import { readMusicPlayback } from '../probes/appleScriptProbe';
import { isMacProcessRunning } from '../probes/processProbe';

vi.mock('../probes/appleScriptProbe', () => ({ readMusicPlayback: vi.fn() }));
vi.mock('../probes/processProbe', () => ({ isMacProcessRunning: vi.fn() }));

describe('AppleMusicAdapter', () => {
  const platform = process.platform;
  let adapter: AppleMusicAdapter;
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    vi.mocked(isMacProcessRunning).mockResolvedValue(true);
    adapter = new AppleMusicAdapter();
  });
  afterEach(() => { Object.defineProperty(process, 'platform', { value: platform, configurable: true }); });

  it('does not probe disabled or unavailable sources', async () => {
    adapter.setEnabled(false);
    expect((await adapter.getStatus()).isActive).toBe(false);
    adapter.setEnabled(true);
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    expect((await adapter.getStatus()).isActive).toBe(false);
    expect(readMusicPlayback).not.toHaveBeenCalled();
    expect(isMacProcessRunning).not.toHaveBeenCalled();
  });

  it('does not launch AppleScript for a closed player', async () => {
    vi.mocked(isMacProcessRunning).mockResolvedValue(false);
    expect((await adapter.getStatus()).isActive).toBe(false);
    expect(readMusicPlayback).not.toHaveBeenCalled();
  });

  it('reads playback and track together', async () => {
    vi.mocked(readMusicPlayback).mockResolvedValue({ playerState: 'playing', track: 'Artist - Song' });
    await expect(adapter.getStatus()).resolves.toEqual({ name: 'Apple Music', isActive: true,
      title: 'Artist - Song', message: 'Artist - Song', emoji: ':apple_music:' });
    expect(readMusicPlayback).toHaveBeenCalledOnce();
  });

  it.each(['paused', 'stopped'])('returns inactive when %s', async playerState => {
    vi.mocked(readMusicPlayback).mockResolvedValue({ playerState, track: null });
    expect((await adapter.getStatus()).isActive).toBe(false);
  });

  it('limits Slack messages to 100 characters', async () => {
    vi.mocked(readMusicPlayback).mockResolvedValue({ playerState: 'playing', track: 'A'.repeat(110) });
    expect((await adapter.getStatus()).message).toBe('A'.repeat(97) + '...');
  });
});
