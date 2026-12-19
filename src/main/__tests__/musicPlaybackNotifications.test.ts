import type { systemPreferences } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { createMusicPlaybackSubscription } from '../musicPlaybackNotifications';

function preferences() {
  let id = 0;
  return {
    subscribeNotification: vi.fn<typeof systemPreferences.subscribeNotification>(() => ++id),
    unsubscribeNotification: vi.fn<typeof systemPreferences.unsubscribeNotification>(),
    subscribeWorkspaceNotification: vi.fn<typeof systemPreferences.subscribeWorkspaceNotification>(() => ++id),
    unsubscribeWorkspaceNotification: vi.fn<typeof systemPreferences.unsubscribeWorkspaceNotification>(),
  };
}

describe('music playback notifications', () => {
  it('routes player changes and wake signals and releases every subscription', () => {
    const native = preferences();
    const onChange = vi.fn();
    const stop = createMusicPlaybackSubscription(native)(onChange);
    for (const [event, callback] of native.subscribeNotification.mock.calls) callback(event!, {}, '');
    expect(onChange.mock.calls).toEqual([['spotify'], ['appleMusic']]);
    const [event, callback] = native.subscribeWorkspaceNotification.mock.calls.at(-1)!;
    callback(event!, {}, '');
    expect(onChange.mock.calls.slice(-2)).toEqual([['spotify'], ['appleMusic']]);
    stop();
    expect(native.unsubscribeNotification.mock.calls).toEqual([[1], [2]]);
    expect(native.unsubscribeWorkspaceNotification.mock.calls).toEqual([[3], [4], [5]]);
  });

  it('releases partial subscriptions when macOS rejects registration', () => {
    const native = preferences();
    native.subscribeNotification.mockImplementationOnce(() => 1).mockImplementationOnce(() => { throw new Error('Rejected'); });
    expect(() => createMusicPlaybackSubscription(native)(vi.fn())).toThrow('Rejected');
    expect(native.unsubscribeNotification).toHaveBeenCalledWith(1);
  });
});
