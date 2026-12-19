import { expectConsoleMessages } from '../../../__tests__/helpers/expectedConsole';
import { describe, expect, it, vi } from 'vitest';
import { MusicDetector } from '../detectors/musicDetector';

describe('MusicDetector', () => {
  it('returns inactive when the platform is unsupported', async () => {
    const detector = new MusicDetector({
      name: 'Spotify',
      emoji: ':spotify_2:',
      isAvailable: () => false,
      isRunning: vi.fn(),
      getPlayback: vi.fn(),
    });

    await expect(detector.getStatus()).resolves.toEqual({
      name: 'Spotify',
      isActive: false,
    });
  });

  it('returns inactive when the app is not running', async () => {
    const isRunning = vi.fn().mockResolvedValue(false);
    const detector = new MusicDetector({
      name: 'Spotify',
      emoji: ':spotify_2:',
      isAvailable: () => true,
      isRunning,
      getPlayback: vi.fn(),
    });

    await expect(detector.getStatus()).resolves.toEqual({
      name: 'Spotify',
      isActive: false,
    });
    expect(isRunning).toHaveBeenCalledOnce();
  });

  it('returns active status when playback is running and a track is available', async () => {
    const detector = new MusicDetector({
      name: 'Spotify',
      emoji: ':spotify_2:',
      isAvailable: () => true,
      isRunning: vi.fn().mockResolvedValue(true),
      getPlayback: vi.fn().mockResolvedValue({ playerState: 'playing', track: 'Artist - Song' }),
    });

    await expect(detector.getStatus()).resolves.toEqual({
      name: 'Spotify',
      isActive: true,
      title: 'Artist - Song',
      emoji: ':spotify_2:',
      message: 'Artist - Song',
    });
  });

  it('falls back to inactive when playback is paused', async () => {
    const detector = new MusicDetector({
      name: 'Spotify',
      emoji: ':spotify_2:',
      isAvailable: () => true,
      isRunning: vi.fn().mockResolvedValue(true),
      getPlayback: vi.fn().mockResolvedValue({ playerState: 'paused', track: null }),
    });

    await expect(detector.getStatus()).resolves.toEqual({
      name: 'Spotify',
      isActive: false,
    });
  });

  it('falls back to inactive when a probe throws', async () => {
    const errorSpy = expectConsoleMessages('error', [/^Error getting Spotify status:$/],
      'Spotify-Abfrage schlägt absichtlich fehl; Quelle bleibt inaktiv.');
    const detector = new MusicDetector({
      name: 'Spotify',
      emoji: ':spotify_2:',
      isAvailable: () => true,
      isRunning: vi.fn().mockResolvedValue(true),
      getPlayback: vi.fn().mockRejectedValue(new Error('boom')),
    });

    await expect(detector.getStatus()).resolves.toEqual({
      name: 'Spotify',
      isActive: false,
    });
    expect(errorSpy).toHaveBeenCalledWith(
      'Error getting Spotify status:',
      expect.objectContaining({ message: 'boom' }),
    );
  });

  it('does not activate a playing source without track metadata', async () => {
    const detector = new MusicDetector({
      name: 'Apple Music', isAvailable: () => true,
      isRunning: async () => true,
      getPlayback: async () => ({ playerState: 'playing', track: null }),
    });
    expect((await detector.getStatus()).isActive).toBe(false);
  });

  it('coalesces overlapping reads and preserves an invalidation received during a read', async () => {
    let finish!: (playback: { playerState: string; track: string }) => void;
    const getPlayback = vi.fn(() => new Promise<{ playerState: string; track: string }>(resolve => { finish = resolve; }));
    const detector = new MusicDetector({ name: 'Spotify', isAvailable: () => true,
      isRunning: async () => true, getPlayback });
    detector.setCacheLifetime(60000);
    const first = detector.getStatus();
    const concurrent = detector.getStatus();
    await Promise.resolve();
    expect(getPlayback).toHaveBeenCalledOnce();
    detector.invalidate();
    finish({ playerState: 'playing', track: 'First' });
    await Promise.all([first, concurrent]);
    const refreshed = detector.getStatus();
    await Promise.resolve();
    finish({ playerState: 'playing', track: 'Second' });
    expect((await refreshed).message).toBe('Second');
    expect(getPlayback).toHaveBeenCalledTimes(2);
  });

  it('clears cached playback on quit and reads fresh metadata after relaunch', async () => {
    const isRunning = vi.fn().mockResolvedValue(true);
    const getPlayback = vi.fn().mockResolvedValue({ playerState: 'playing', track: 'First' });
    const detector = new MusicDetector({ name: 'Spotify', isAvailable: () => true, isRunning, getPlayback });
    detector.setCacheLifetime(60000);
    expect((await detector.getStatus()).isActive).toBe(true);
    isRunning.mockResolvedValue(false);
    expect((await detector.getStatus()).isActive).toBe(false);
    isRunning.mockResolvedValue(true);
    getPlayback.mockResolvedValue({ playerState: 'paused', track: null });
    expect((await detector.getStatus()).isActive).toBe(false);
    expect(getPlayback).toHaveBeenCalledTimes(2);
  });
});
