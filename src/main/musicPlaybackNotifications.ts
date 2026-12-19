import type { systemPreferences } from 'electron';
import type { SubscribeMusicPlaybackChanges } from '../services/sources/sourceRegistry';

type NotificationPreferences = Pick<typeof systemPreferences,
  'subscribeNotification' | 'unsubscribeNotification' | 'subscribeWorkspaceNotification' | 'unsubscribeWorkspaceNotification'>;

/** Use notifications only as invalidation signals; metadata still comes from the player. */
export function createMusicPlaybackSubscription(preferences: NotificationPreferences): SubscribeMusicPlaybackChanges {
  return onChange => {
    const subscriptions: number[] = [];
    const workspaceSubscriptions: number[] = [];
    const unsubscribe = () => {
      subscriptions.forEach(id => preferences.unsubscribeNotification(id));
      workspaceSubscriptions.forEach(id => preferences.unsubscribeWorkspaceNotification(id));
    };
    try {
      subscriptions.push(preferences.subscribeNotification('com.spotify.client.PlaybackStateChanged', () => onChange('spotify')));
      subscriptions.push(preferences.subscribeNotification('com.apple.Music.playerInfo', () => onChange('appleMusic')));
      // Launch, termination and wake can invalidate a previously cached state too.
      for (const event of ['NSWorkspaceDidLaunchApplicationNotification', 'NSWorkspaceDidTerminateApplicationNotification', 'NSWorkspaceDidWakeNotification']) {
        workspaceSubscriptions.push(preferences.subscribeWorkspaceNotification(event, () => {
          onChange('spotify');
          onChange('appleMusic');
        }));
      }
      return unsubscribe;
    } catch (error) {
      unsubscribe();
      throw error;
    }
  };
}
