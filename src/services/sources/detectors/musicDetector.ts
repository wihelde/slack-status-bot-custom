import { reportDetectorFailure, reportParseFailure, recoverProbe } from '../probes/probeContext';
import type { MusicPlayback } from '../probes/appleScriptProbe';
import { SourceStatus } from '../sourceAdapter';

export interface MusicDetectorDefinition {
  name: string;
  emoji?: string;
  isAvailable: () => boolean;
  isRunning: () => Promise<boolean>;
  getPlayback: () => Promise<MusicPlayback | null>;
}

/** Notifications invalidate the cache; a minute-long lifetime catches missed events. */
export class MusicDetector {
  private cacheLifetimeMs = 0;
  private cached?: { status: SourceStatus; expiresAt: number };
  private pending?: Promise<SourceStatus>;
  private generation = 0;

  constructor(private readonly definition: MusicDetectorDefinition) {}

  setCacheLifetime(milliseconds: number): void {
    this.cacheLifetimeMs = milliseconds;
    this.invalidate();
  }

  invalidate(): void {
    this.generation++;
    this.cached = undefined;
  }

  async getStatus(): Promise<SourceStatus> {
    try {
      if (!this.definition.isAvailable()) return this.createInactiveStatus();
      // Check even cached players so quit/relaunch never leaves an active stale status.
      if (!await this.definition.isRunning()) {
        this.invalidate();
        return this.createInactiveStatus();
      }
      if (this.cached && performance.now() < this.cached.expiresAt) return this.cached.status;
      if (this.pending) return await this.pending;

      const generation = this.generation;
      this.pending = this.readStatus(generation);
      try { return await this.pending; }
      finally { this.pending = undefined; }
    } catch (error) {
      reportDetectorFailure(error);
      console.error(`Error getting ${this.definition.name} status:`, error);
      return this.createInactiveStatus();
    }
  }

  private async readStatus(generation: number): Promise<SourceStatus> {
    const playback = await this.definition.getPlayback();
    const valid = playback !== null && ['playing', 'paused', 'stopped', 'fast forwarding', 'rewinding'].includes(playback.playerState);
    if (playback && !valid) reportParseFailure('playback.parse');
    if (valid) recoverProbe('playback.parse');

    let status = this.createInactiveStatus();
    if (valid && playback.playerState === 'playing' && playback.track) {
      const track = playback.track.length > 100 ? `${playback.track.substring(0, 97)}...` : playback.track;
      status = { name: this.definition.name, isActive: true, title: track, emoji: this.definition.emoji, message: track };
    }
    if (this.cacheLifetimeMs > 0 && generation === this.generation) {
      // A failed read clears playback and retries sooner; events can always trigger an immediate retry.
      const complete = valid && (playback.playerState !== 'playing' || playback.track !== null);
      const lifetime = complete ? this.cacheLifetimeMs : Math.min(this.cacheLifetimeMs, 5000);
      this.cached = { status, expiresAt: performance.now() + lifetime };
    }
    return status;
  }

  private createInactiveStatus(): SourceStatus {
    return { name: this.definition.name, isActive: false };
  }
}
