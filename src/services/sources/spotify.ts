import { DelegatingSourceAdapter } from './sourceAdapter';
import { STATUS_MESSAGES } from '../../config/statusConfig';
import { readMusicPlayback } from './probes/appleScriptProbe';
import { isMacProcessRunning } from './probes/processProbe';
import { MusicDetector } from './detectors/musicDetector';

/** Detect Spotify playback without sending AppleEvents to a closed app. */
export class SpotifyAdapter extends DelegatingSourceAdapter {
  private readonly detector: MusicDetector;

  constructor() {
    const detector = new MusicDetector({
      name: 'Spotify',
      emoji: STATUS_MESSAGES.SPOTIFY_EMOJI,
      isAvailable: () => process.platform === 'darwin',
      isRunning: () => isMacProcessRunning('Spotify'),
      getPlayback: () => readMusicPlayback('Spotify'),
    });
    super({ name: 'Spotify', isAvailable: () => process.platform === 'darwin', getStatus: () => detector.getStatus() });
    this.detector = detector;
  }

  invalidatePlayback(): void { this.detector.invalidate(); }
  setPlaybackCacheLifetime(milliseconds: number): void { this.detector.setCacheLifetime(milliseconds); }

  override setEnabled(enabled: boolean): void {
    if (enabled !== this.isEnabled()) this.detector.invalidate();
    super.setEnabled(enabled);
  }
}
