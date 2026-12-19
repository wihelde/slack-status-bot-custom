import type { HostTelemetry } from '../../main/telemetry';
import type { CommandRunner } from './probes/commandProbe';
import { observeSource } from './probes/probeContext';
import { DEFAULT_SOURCE_ORDER, SourceName } from '../../config/sourceCatalog';
import { AppleMusicAdapter } from './appleMusic';
import { ZoomAdapter, TeamsAdapter, HuddleAdapter } from './meetings';
import { ISourceAdapter, SourceStatus } from './sourceAdapter';
import { SpotifyAdapter } from './spotify';
import { YouTubeMusicAdapter } from './youtubeMusic';

export type RegisteredSourceStatus = SourceStatus & { enabled: boolean };
export type MusicSource = 'spotify' | 'appleMusic';
export type SubscribeMusicPlaybackChanges = (onChange: (source: MusicSource) => void) => () => void;

export class SourceRegistry {
  private readonly adapters: Record<SourceName, ISourceAdapter> & { spotify: SpotifyAdapter; appleMusic: AppleMusicAdapter };

  constructor(private readonly telemetry?: HostTelemetry, private readonly commandRunner?: CommandRunner) {
    this.adapters = {
      spotify: new SpotifyAdapter(),
      appleMusic: new AppleMusicAdapter(),
      youtubeMusic: new YouTubeMusicAdapter(),
      zoom: new ZoomAdapter(),
      teams: new TeamsAdapter(),
      huddle: new HuddleAdapter(),
    };
  }

  getSourceNames(): SourceName[] {
    return [...DEFAULT_SOURCE_ORDER];
  }

  /** Refresh on native events, with slower polling if notification registration fails. */
  watchMusicChanges(subscribe: SubscribeMusicPlaybackChanges): () => void {
    let unsubscribe = () => {};
    let cacheLifetimeMs = 60000;
    try {
      unsubscribe = subscribe(source => this.adapters[source].invalidatePlayback());
    } catch (error) {
      // Registration failure must not bring back a new osascript process every second.
      cacheLifetimeMs = 5000;
      console.error('Could not subscribe to music playback changes:', error);
      this.telemetry?.reportDiagnostic(error, { component: 'runtime', step: 'music_notifications.start' });
    }
    for (const source of ['spotify', 'appleMusic'] as const) this.adapters[source].setPlaybackCacheLifetime(cacheLifetimeMs);
    return () => {
      try { unsubscribe(); }
      finally {
        for (const source of ['spotify', 'appleMusic'] as const) this.adapters[source].setPlaybackCacheLifetime(0);
      }
    };
  }

  getAdapter(sourceName: SourceName): ISourceAdapter {
    return this.adapters[sourceName];
  }

  setEnabled(sourceName: SourceName, enabled: boolean): void {
    this.adapters[sourceName].setEnabled(enabled);
  }

  async getStatuses(operationId?: string): Promise<Record<SourceName, RegisteredSourceStatus>> {
    const statuses = await Promise.all(
      this.getSourceNames().map(async sourceName => {
        const status = await observeSource(this.telemetry, sourceName, this.commandRunner, operationId, () => this.adapters[sourceName].getStatus(), this.adapters[sourceName].isEnabled());
        return [
          sourceName,
          {
            ...status,
            enabled: this.adapters[sourceName].isEnabled(),
          },
        ] as const;
      })
    );

    return Object.fromEntries(statuses) as Record<SourceName, RegisteredSourceStatus>;
  }

  applyEnabledConfig(config: Partial<Record<SourceName, boolean>>): void {
    for (const sourceName of this.getSourceNames()) {
      this.adapters[sourceName].setEnabled(config[sourceName] !== false);
    }
  }

  getEnabledConfig(): Record<SourceName, boolean> {
    return Object.fromEntries(
      this.getSourceNames().map(sourceName => [sourceName, this.adapters[sourceName].isEnabled()])
    ) as Record<SourceName, boolean>;
  }
}
