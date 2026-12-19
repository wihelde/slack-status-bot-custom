import { DelegatingSourceAdapter } from './sourceAdapter';
import { STATUS_MESSAGES } from '../../config/statusConfig';
import { readMusicPlayback } from './probes/appleScriptProbe';
import { isMacProcessRunning } from './probes/processProbe';
import { MusicDetector } from './detectors/musicDetector';

/** Detect Apple Music playback without sending AppleEvents to a closed app. */
export class AppleMusicAdapter extends DelegatingSourceAdapter {
  private readonly detector: MusicDetector;

  constructor() {
    const detector = new MusicDetector({
      name: 'Apple Music',
      emoji: STATUS_MESSAGES.APPLE_MUSIC_EMOJI,
      isAvailable: () => process.platform === 'darwin',
      isRunning: () => isMacProcessRunning('Music'),
      getPlayback: () => readMusicPlayback('Music'),
    });
    super({ name: 'Apple Music', isAvailable: () => process.platform === 'darwin', getStatus: () => detector.getStatus() });
    this.detector = detector;
  }

  invalidatePlayback(): void { this.detector.invalidate(); }
  setPlaybackCacheLifetime(milliseconds: number): void { this.detector.setCacheLifetime(milliseconds); }

  override setEnabled(enabled: boolean): void {
    if (enabled !== this.isEnabled()) this.detector.invalidate();
    super.setEnabled(enabled);
  }
}
