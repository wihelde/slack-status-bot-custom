import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import axios from 'axios';
import { STATUS_MESSAGES } from '../../config/statusConfig';
import { createAppConfigStore } from '../../config/appConfigStore';
import { SlackStatusBotDaemon } from '../../daemon';
import type { SlackProfile } from '../../services/slack';
import type { SlackWebWorkspaceTransport } from '../../services/slackWebDelivery';

vi.mock('axios');

const empty: SlackProfile = { status_emoji: '', status_text: '', status_expiration: 0 };
const apiIdentity = { teamId: 'TAPI', teamName: 'API workspace', userName: 'API user' };
const webIdentity = { teamId: 'TWEB', teamName: 'Web workspace', userName: 'Web user' };

function mockApi(initial: SlackProfile = empty) {
  let profile = { ...initial };
  const post = vi.fn(async (url: string, body: { profile?: SlackProfile }) => {
    if (url === '/users.profile.set' && body.profile) profile = body.profile;
    return { data: { ok: true } };
  });
  const get = vi.fn(async () => ({ data: { ok: true, profile } }));
  vi.mocked(axios.create).mockReturnValue({ post, get } as unknown as ReturnType<typeof axios.create>);
  return post;
}

function mockWeb(initial: SlackProfile = empty, savedProfile = (profile: SlackProfile) => profile) {
  let profile = { ...initial };
  const readProfile = vi.fn<SlackWebWorkspaceTransport['readProfile']>(async () => ({ kind: 'ok', teamId: webIdentity.teamId, value: profile }));
  const setProfile = vi.fn<SlackWebWorkspaceTransport['setProfile']>(async target => {
    profile = savedProfile(target);
    return { kind: 'ok', teamId: webIdentity.teamId, value: profile };
  });
  const setPresence = vi.fn<SlackWebWorkspaceTransport['setPresence']>(async () => ({ kind: 'ok', teamId: webIdentity.teamId, value: undefined }));
  const setDnd = vi.fn<SlackWebWorkspaceTransport['setDnd']>(async () => ({ kind: 'ok', teamId: webIdentity.teamId, value: undefined }));
  return { readProfile, setProfile, setPresence, setDnd } satisfies SlackWebWorkspaceTransport;
}

function music(status: string): Awaited<ReturnType<SlackStatusBotDaemon['getSourceStatuses']>> {
  const inactive = { name: 'Inactive fixture', enabled: true, isActive: false };
  return { appleMusic: inactive, youtubeMusic: inactive, zoom: inactive, teams: inactive, huddle: inactive,
    spotify: { ...inactive, name: 'Spotify', isActive: true, emoji: STATUS_MESSAGES.SPOTIFY_EMOJI, message: status } };
}

describe('Shared Status delivery through API and Slack web connections', () => {
  let configDir: string;
  beforeEach(() => {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-web-delivery-'));
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  it('resumes an unchanged Spotify track in a healthy API workspace after Online reaches it', async () => {
    mockApi({ ...empty, status_emoji: STATUS_MESSAGES.OFF_EMOJI, status_text: 'Away' });
    const web = mockWeb();
    web.readProfile.mockResolvedValue({ kind: 'reauthentication-required' });
    const daemon = new SlackStatusBotDaemon({
      configDir, slackTokens: 'api-token', workspaceConnections: [apiIdentity],
      webWorkspaceConnections: [{ ...webIdentity, transport: web }],
    });
    vi.spyOn(daemon, 'getSourceStatuses').mockResolvedValue(music('Already playing'));

    await daemon.start();
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect((await daemon.getSlackStatus()).text).toBe('Away');

      const online = daemon.goOnline();
      await vi.advanceTimersByTimeAsync(10_000);

      expect(await online).toBe(false);
      expect(await daemon.getWorkspaceStatuses()).toEqual([
        expect.objectContaining({ teamId: 'TAPI', profile: expect.objectContaining({ status_text: 'Already playing' }) }),
        expect.objectContaining({ teamId: 'TWEB', connectionIssue: 'reauthentication-required' }),
      ]);
    } finally {
      daemon.stop();
    }
  });

  it('preserves a Slack expiry preset during automation and lets Online replace it', async () => {
    const configStore = createAppConfigStore({ configDir });
    const dayMessage = 'Day status';
    const profile = { status_emoji: ':muscle:', status_text: dayMessage, status_expiration_preset: '1 hour' };
    configStore.updateDaemonSettings({ statusConfiguration: {
      customStatuses: [{ id: 'day', emoji: ':muscle:', message: dayMessage, days: [0, 1, 2, 3, 4, 5, 6],
        enableDND: false, presence: 'auto', category: 'day_based' }],
      offlineMessages: [], overridablePatterns: [],
    } });
    const web = mockWeb(profile);
    const daemon = new SlackStatusBotDaemon({ configStore, configDir, slackTokens: [],
      webWorkspaceConnections: [{ ...webIdentity, transport: web }] });
    vi.spyOn(daemon, 'getSourceStatuses').mockResolvedValue(music('New song'));

    await daemon.setSourceOrder(daemon.getSourceOrder());
    expect(web.setProfile).not.toHaveBeenCalled();
    expect(await daemon.getWorkspaceStatuses()).toContainEqual(expect.objectContaining({ health: 'reachable', profile }));

    const replacement = { status_emoji: ':muscle:', status_text: dayMessage, status_expiration: 0 };
    expect(await daemon.goOnline()).toBe(true);
    expect(web.setProfile).toHaveBeenCalledExactlyOnceWith(replacement, profile);
    expect(await daemon.getWorkspaceStatuses()).toContainEqual(expect.objectContaining({ health: 'reachable', profile: replacement }));
  });

  it('resumes Spotify after the web workspace resets to a day status with a skin tone', async () => {
    const configStore = createAppConfigStore({ configDir });
    const dayMessage = 'Day status';
    configStore.updateDaemonSettings({ statusConfiguration: {
      customStatuses: [{ id: 'day', emoji: ':muscle:', message: dayMessage, days: [0, 1, 2, 3, 4, 5, 6],
        enableDND: false, presence: 'auto', category: 'day_based' }],
      offlineMessages: [], overridablePatterns: [],
    } });
    const web = mockWeb({ ...empty, status_emoji: STATUS_MESSAGES.SPOTIFY_EMOJI, status_text: 'Old song' }, profile =>
      profile.status_emoji === ':muscle:' ? { ...profile, status_emoji: ':muscle::skin-tone-2:' } : profile);
    const daemon = new SlackStatusBotDaemon({ configStore, configDir, slackTokens: [],
      webWorkspaceConnections: [{ ...webIdentity, transport: web }] });

    expect(await daemon.goOnline()).toBe(true);
    expect(await daemon.getWorkspaceStatuses()).toContainEqual(expect.objectContaining({
      health: 'reachable', profile: expect.objectContaining({ status_emoji: ':muscle::skin-tone-2:' }),
    }));
    expect(await daemon.goOnline()).toBe(true);
    expect(web.setProfile).toHaveBeenCalledOnce();

    vi.spyOn(daemon, 'getSourceStatuses').mockResolvedValue(music('New song'));
    await daemon.setSourceOrder(daemon.getSourceOrder());
    expect(await daemon.getWorkspaceStatuses()).toContainEqual(expect.objectContaining({
      health: 'reachable', profile: expect.objectContaining({
        status_text: 'New song', status_emoji: STATUS_MESSAGES.SPOTIFY_EMOJI,
      }), delivery: expect.objectContaining({ profile: 'delivered' }),
    }));
  });

  it('updates both connections using their own transport and reports verified web delivery', async () => {
    const api = mockApi();
    const web = mockWeb();
    const daemon = new SlackStatusBotDaemon({
      configDir, slackTokens: 'api-token', workspaceConnections: [apiIdentity],
      webWorkspaceConnections: [{ ...webIdentity, transport: web }],
    });
    const delivery = daemon.setStatus(':coffee:', 'Coffee break');
    await vi.advanceTimersByTimeAsync(3000);

    expect(await delivery).toBe(true);
    expect(api.mock.calls.filter(([url]) => url === '/users.profile.set')).toHaveLength(1);
    expect(web.setProfile).toHaveBeenCalledWith({ status_emoji: ':coffee:', status_text: 'Coffee break', status_expiration: 0 }, empty);
    expect(await daemon.getWorkspaceStatuses()).toEqual([
      expect.objectContaining({ teamId: 'TAPI', health: 'reachable', delivery: expect.objectContaining({ profile: 'delivered' }) }),
      expect.objectContaining({ teamId: 'TWEB', health: 'reachable', delivery: expect.objectContaining({ profile: 'delivered' }) }),
    ]);
  });

  it('adds and removes web workspaces without resetting the existing connection state', async () => {
    const api = mockApi();
    const web = mockWeb();
    web.readProfile.mockResolvedValue({ kind: 'reauthentication-required' });
    const notify = vi.fn();
    const first = { ...webIdentity, transport: web };
    const daemon = new SlackStatusBotDaemon({
      configDir, slackTokens: 'api-token', workspaceConnections: [apiIdentity],
      onWorkspaceReauthenticationRequired: notify,
    });
    await daemon.updateWebConnections([first]);
    expect(await daemon.getWorkspaceStatuses()).toContainEqual(
      expect.objectContaining({ teamId: 'TWEB', connectionIssue: 'reauthentication-required' }),
    );
    const second = { teamId: 'TOTHER', teamName: 'Second web workspace', userName: null, transport: mockWeb() };
    await daemon.updateWebConnections([first, second]);
    await daemon.updateWebConnections([first]);

    const delivery = daemon.setStatus(':coffee:', 'API continues while web is signed out');
    await vi.advanceTimersByTimeAsync(3000);
    expect(await delivery).toBe(false);
    expect(notify).toHaveBeenCalledExactlyOnceWith('TWEB');
    expect(second.transport.readProfile).not.toHaveBeenCalled();
    expect(api.mock.calls.filter(([url]) => url === '/users.profile.set')).toHaveLength(1);
    expect(await daemon.getWorkspaceStatuses()).toHaveLength(2);
  });

  it('keeps Holiday active through the last day in both connection modes', async () => {
    vi.setSystemTime(new Date(2026, 11, 23, 12));
    const api = mockApi();
    const web = mockWeb();
    const daemon = new SlackStatusBotDaemon({
      configDir, slackTokens: 'api-token', workspaceConnections: [apiIdentity],
      webWorkspaceConnections: [{ ...webIdentity, transport: web }],
    });
    const delivery = daemon.setHoliday('24.12.2026');
    await vi.advanceTimersByTimeAsync(3000);

    const midnight = new Date(2026, 11, 25).getTime() / 1000;
    expect(await delivery).toBe(true);
    expect(api.mock.calls.find(([url]) => url === '/users.profile.set')?.[1].profile).toMatchObject({
      status_emoji: STATUS_MESSAGES.HOLIDAY_EMOJI, status_expiration: midnight - 1,
    });
    expect(web.setProfile).toHaveBeenCalledWith(expect.objectContaining({
      status_emoji: STATUS_MESSAGES.HOLIDAY_EMOJI, status_expiration: midnight,
    }), empty);
    expect(await daemon.getWorkspaceStatuses()).toContainEqual(expect.objectContaining({ teamId: 'TWEB',
      delivery: expect.objectContaining({ profile: 'delivered' }), profile: expect.objectContaining({ status_expiration: midnight }),
    }));
  });
  it('pauses only an expired workspace, requests reauthentication once, and never retries its writes over the API', async () => {
    const api = mockApi();
    const web = mockWeb();
    web.readProfile.mockResolvedValue({ kind: 'reauthentication-required' });
    const reauthenticate = vi.fn();
    const daemon = new SlackStatusBotDaemon({
      configDir, slackTokens: 'api-token', workspaceConnections: [apiIdentity],
      webWorkspaceConnections: [{ ...webIdentity, transport: web }], onWorkspaceReauthenticationRequired: reauthenticate,
    });

    for (const text of ['First manual change', 'Second manual change']) {
      const delivery = daemon.setStatus(':coffee:', text);
      await vi.advanceTimersByTimeAsync(3000);
      expect(await delivery).toBe(false);
    }

    expect(reauthenticate).toHaveBeenCalledExactlyOnceWith(webIdentity.teamId);
    expect(web.readProfile).toHaveBeenCalledOnce();
    expect(web.setProfile).not.toHaveBeenCalled();
    expect(api.mock.calls.filter(([url]) => url === '/users.profile.set')).toHaveLength(2);
    expect(await daemon.getWorkspaceStatuses()).toEqual([
      expect.objectContaining({ teamId: 'TAPI', health: 'reachable', delivery: expect.objectContaining({ profile: 'delivered' }) }),
      expect.objectContaining({ teamId: 'TWEB', health: 'unavailable', profile: null, connectionIssue: 'reauthentication-required',
        delivery: expect.objectContaining({ profile: 'failed' }) }),
    ]);
  });

  it('reports an acknowledged write without matching readback as failed and pauses further web writes', async () => {
    const web = mockWeb();
    web.setProfile.mockResolvedValue({ kind: 'ok', teamId: webIdentity.teamId, value: undefined });
    const daemon = new SlackStatusBotDaemon({ configDir, slackTokens: [], webWorkspaceConnections: [{ ...webIdentity, transport: web }] });

    expect(await daemon.setStatus(':coffee:', 'First change')).toBe(false);
    expect(await daemon.setStatus(':coffee:', 'New change')).toBe(false);
    expect(web.setProfile).toHaveBeenCalledOnce();
    expect(await daemon.getWorkspaceStatuses()).toEqual([
      expect.objectContaining({ teamId: 'TWEB', health: 'unavailable', connectionIssue: 'unconfirmed',
        delivery: expect.objectContaining({ profile: 'failed' }) }),
    ]);
  });

  it('does not retry after an acknowledged write whose verification becomes unavailable', async () => {
    const web = mockWeb();
    web.readProfile.mockResolvedValueOnce({ kind: 'ok', teamId: webIdentity.teamId, value: empty });
    web.readProfile.mockRejectedValueOnce(new Error('Simulated readback disconnection'));
    const daemon = new SlackStatusBotDaemon({ configDir, slackTokens: [], webWorkspaceConnections: [{ ...webIdentity, transport: web }] });

    expect(await daemon.setStatus(':coffee:', 'Unverified delivery')).toBe(false);
    expect(await daemon.setStatus(':coffee:', 'Avoid another unverified update')).toBe(false);
    expect(web.setProfile).toHaveBeenCalledOnce();
    expect(await daemon.getWorkspaceStatuses()).toEqual([
      expect.objectContaining({ teamId: 'TWEB', connectionIssue: 'unconfirmed' }),
    ]);
  });

  it('rejects a response from a different workspace before any profile mutation', async () => {
    const web = mockWeb();
    web.readProfile.mockResolvedValue({ kind: 'ok', teamId: 'TWRONG', value: empty });
    const daemon = new SlackStatusBotDaemon({ configDir, slackTokens: [], webWorkspaceConnections: [{ ...webIdentity, transport: web }] });

    expect(await daemon.setStatus(':coffee:', 'Do not write this elsewhere')).toBe(false);
    expect(web.setProfile).not.toHaveBeenCalled();
    expect(await daemon.getWorkspaceStatuses()).toEqual([
      expect.objectContaining({ teamId: 'TWEB', health: 'unavailable', connectionIssue: 'workspace-mismatch' }),
    ]);
  });

  it('protects a manually set status in the web workspace while allowing automatic delivery to the API workspace', async () => {
    const api = mockApi();
    const profile = { status_emoji: STATUS_MESSAGES.HOLIDAY_EMOJI, status_text: 'On holiday', status_expiration: 2_000_000_000 };
    const web = mockWeb(profile);
    const daemon = new SlackStatusBotDaemon({ configDir, slackTokens: 'api-token', workspaceConnections: [apiIdentity],
      webWorkspaceConnections: [{ ...webIdentity, transport: web }] });
    vi.spyOn(daemon, 'getSourceStatuses').mockResolvedValue(music('Song while working'));

    const delivery = daemon.setSourceOrder(daemon.getSourceOrder());
    await vi.advanceTimersByTimeAsync(3000);
    await delivery;

    expect(api.mock.calls.filter(([url]) => url === '/users.profile.set')).toHaveLength(1);
    expect(web.setProfile).not.toHaveBeenCalled();
    expect(await daemon.getWorkspaceStatuses()).toContainEqual(expect.objectContaining({ teamId: 'TWEB', profile }));
  });

  it('after explicit reauthentication re-evaluates the latest source for only the web workspace', async () => {
    const api = mockApi();
    const web = mockWeb();
    web.readProfile.mockResolvedValueOnce({ kind: 'reauthentication-required' });
    const daemon = new SlackStatusBotDaemon({ configDir, slackTokens: 'api-token', workspaceConnections: [apiIdentity],
      webWorkspaceConnections: [{ ...webIdentity, transport: web }] });
    const getSources = vi.spyOn(daemon, 'getSourceStatuses').mockResolvedValue(music('Old song'));
    const pending = daemon.setSourceOrder(daemon.getSourceOrder());
    await vi.advanceTimersByTimeAsync(3000);
    await pending;
    expect(web.setProfile).not.toHaveBeenCalled();

    getSources.mockResolvedValue(music('Current song'));
    expect(await daemon.resumeWebWorkspace('TWEB')).toBe(true);
    expect(web.setProfile).toHaveBeenCalledExactlyOnceWith({ status_emoji: STATUS_MESSAGES.SPOTIFY_EMOJI,
      status_text: 'Current song', status_expiration: 0 }, empty);
    expect(api.mock.calls.filter(([url]) => url === '/users.profile.set')).toHaveLength(1);
  });

  it('lets the user retry a paused workspace and applies the current track only there', async () => {
    const api = mockApi();
    const web = mockWeb();
    web.setProfile.mockResolvedValueOnce({ kind: 'unrecognized-ui' });
    const daemon = new SlackStatusBotDaemon({
      configDir, slackTokens: 'api-token', workspaceConnections: [apiIdentity],
      webWorkspaceConnections: [{ ...webIdentity, transport: web }],
    });
    const getSources = vi.spyOn(daemon, 'getSourceStatuses').mockResolvedValue(music('Old song'));
    const initial = daemon.setSourceOrder(daemon.getSourceOrder());
    await vi.advanceTimersByTimeAsync(3000);
    await initial;
    expect(await daemon.getWorkspaceStatuses()).toContainEqual(
      expect.objectContaining({ teamId: 'TWEB', connectionIssue: 'unrecognized-ui' }),
    );

    getSources.mockResolvedValue(music('Current song'));
    web.setProfile.mockResolvedValueOnce({ kind: 'unrecognized-ui' });
    expect(await daemon.resumeWebWorkspace('TWEB')).toBe(false);
    expect(await daemon.resumeWebWorkspace('TWEB')).toBe(true);
    expect(await daemon.getWorkspaceStatuses()).toContainEqual(expect.objectContaining({
      teamId: 'TWEB', health: 'reachable', profile: expect.objectContaining({ status_text: 'Current song' }),
      delivery: expect.objectContaining({ profile: 'delivered' }),
    }));
    expect(api.mock.calls.filter(([url]) => url === '/users.profile.set')).toHaveLength(1);
  });

  it('continues delivering after Slack skips DND because a draft or manual pause is protected', async () => {
    const web = mockWeb();
    web.setDnd.mockResolvedValue({ kind: 'ok', teamId: webIdentity.teamId, value: 'skipped' });
    const daemon = new SlackStatusBotDaemon({
      configDir, slackTokens: [], webWorkspaceConnections: [{ ...webIdentity, transport: web }],
    });
    const sources = vi.spyOn(daemon, 'getSourceStatuses').mockResolvedValue({
      ...music('Music'), spotify: { enabled: true, isActive: false, name: 'Spotify' },
      zoom: { enabled: true, isActive: true, name: 'Zoom', emoji: STATUS_MESSAGES.MEETING_EMOJI, message: 'Meeting' },
    });

    expect(await daemon.resumeWebWorkspace('TWEB')).toBe(true);
    expect(web.setDnd).toHaveBeenCalledWith({ kind: 'enable', minutes: 1440, scope: 'meeting' });
    expect(await daemon.getWorkspaceStatuses()).toEqual([expect.objectContaining({
      health: 'reachable', delivery: expect.objectContaining({ profile: 'delivered', dnd: 'skipped' }),
    })]);

    sources.mockResolvedValue(music('Another song'));
    await daemon.setSourceOrder(daemon.getSourceOrder());
    expect(await daemon.getWorkspaceStatuses()).toEqual([expect.objectContaining({
      health: 'reachable', profile: expect.objectContaining({ status_text: 'Another song' }),
    })]);
  });

  it.each([true, false])('releases meeting DND after reauthentication during Spotify playback with the preference set to %s', async meetingDnd => {
    const web = mockWeb();
    const daemon = new SlackStatusBotDaemon({
      configDir, slackTokens: [], webWorkspaceConnections: [{ ...webIdentity, transport: web }],
    });
    const sources = vi.spyOn(daemon, 'getSourceStatuses').mockResolvedValue({
      ...music('Music'), spotify: { enabled: true, isActive: false, name: 'Spotify' },
      zoom: { enabled: true, isActive: true, name: 'Zoom', emoji: STATUS_MESSAGES.MEETING_EMOJI, message: 'Meeting' },
    });
    expect(await daemon.resumeWebWorkspace('TWEB')).toBe(true);
    expect(web.setDnd).toHaveBeenLastCalledWith({ kind: 'enable', minutes: 1440, scope: 'meeting' });

    web.readProfile.mockResolvedValueOnce({ kind: 'reauthentication-required' });
    expect(await daemon.getWorkspaceStatuses()).toEqual([expect.objectContaining({
      connectionIssue: 'reauthentication-required',
    })]);
    sources.mockResolvedValue(music('Music after meeting'));
    daemon.setMeetingDnd(meetingDnd);

    expect(await daemon.resumeWebWorkspace('TWEB')).toBe(true);
    expect(web.setDnd).toHaveBeenLastCalledWith({ kind: 'disable', scope: 'meeting' });
    expect(await daemon.getWorkspaceStatuses()).toEqual([expect.objectContaining({
      health: 'reachable', profile: expect.objectContaining({ status_text: 'Music after meeting' }),
    })]);
  });
});
