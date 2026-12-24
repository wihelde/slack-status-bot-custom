import { describe, expect, it, vi } from 'vitest';
import { webStatusPage, type WebStatusPageInput, type WebStatusProfile, type WebStatusPageResult } from '../webStatusPage';

const original = { status_text: 'Away for lunch', status_emoji: ':broccoli:', status_expiration: 0 };
const updated = { status_text: 'Listening', status_emoji: ':pizza:', status_expiration: 0 };

function slackStatusPage({ pathname = '/client/TBLOGGER/CCHANNEL', duration = 'Don’t clear', saves = true, profile = original, storesSelectedTime = true, staleAfterSave = false } = {}) {
  const priorExecCommand = document.execCommand;
  document.body.innerHTML = `
    <button aria-label="User: Sam" id="user">Profile</button>
    <div role="menu" id="menu" hidden>
      <button role="menuitem" data-qa="main-menu-custom-status-item" aria-label="Edit status: Away for lunch" id="edit">Edit status</button>
    </div>
    <div role="dialog" aria-label="Set a status" id="dialog" hidden>
      <article role="textbox" aria-label="Status" contenteditable="true"></article>
      <button data-qa="custom_status_input_emoji_picker" id="emoji">Emoji</button>
      <button id="clear">Clear Status</button>
      <button id="save">Save</button>
      <button id="close" aria-label="Close">×</button>
      <div id="duration" role="combobox" data-qa="custom_status_duration_default-button"></div>
      <div role="option" id="unlimited" hidden><span data-qa="no_expiration">Don’t clear</span></div>
      <div role="option" id="custom-expiry" hidden>Choose a start and end time…</div>
      <div id="schedule" hidden>
        <input data-qa="date_time_picker_date_picker_input" value="Today">
        <input aria-label="Start date and time Time" id="start-time">
        <button data-qa="date_time_picker_date_picker_dropdown_trigger">Start calendar</button>
        <input data-qa="date_time_picker_date_picker_input" value="Tomorrow" id="end-date">
        <button id="end-calendar" data-qa="date_time_picker_date_picker_dropdown_trigger">End calendar</button>
        <input aria-label="End date and time Time" id="end-time" aria-controls="end-list">
      </div>
      <div id="calendar" hidden>
        <button data-qa="cal_header_next_month_btn" id="next-month">Next month</button>
        <button aria-label="Wednesday, December 23rd, 2026" id="old-date">23</button>
        <button aria-label="Monday, January 4th, 2027" id="future-date" hidden>4</button>
      </div>
    </div>
    <div role="dialog" aria-label="Emoji picker" id="picker" hidden>
      <input aria-label="Emoji name" data-qa="emoji_picker_input">
      <button id="emoji-picker-pizza">Pizza</button>
      <button id="emoji-picker-palm_tree">Palm tree</button>
      <button id="emoji-picker-muscleskin-tone-2" data-qa="emoji_list_item" data-stringify-emoji="muscle::skin-tone-2">Muscle</button>
    </div>`;
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const field = document.querySelector<HTMLElement>('article[aria-label="Status"]')!;
  const noExpiration = 'Don’t clear';
  let saved: WebStatusProfile = { ...profile };
  let savedDuration = duration;
  let stale: { profile: WebStatusProfile; duration: string } | undefined;
  const chooseEmoji = (code: string) => {
    const emoji = get('emoji');
    emoji.replaceChildren();
    emoji.setAttribute('aria-label', code ? `Status emoji: ${code.replaceAll('_', ' ')} emoji` : 'Status emoji: none');
    if (code) {
      const icon = document.createElement('img');
      icon.setAttribute('data-stringify-emoji', `:${code}:`);
      emoji.append(icon);
    }
  };
  const tomorrow = new Date();
  tomorrow.setHours(0, 0, 0, 0);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const clearDraft = () => { get('dialog').hidden = true; get('unlimited').hidden = true; get('custom-expiry').hidden = true; };

  // Model the remote app's visible response to browser-native rich editor commands.
  document.execCommand = (command, _, value) => {
    if (command !== 'insertText') return false;
    field.textContent = value ?? '';
    get('duration').hidden = false;
    return true;
  };
  get('user').onclick = () => { get('menu').hidden = false; };
  get('edit').onclick = () => {
    const observed = stale ?? { profile: saved, duration: savedDuration };
    stale = undefined;
    get('menu').hidden = true;
    get('dialog').hidden = false;
    field.textContent = observed.profile.status_text || '\n\u200b';
    const code = observed.profile.status_emoji.slice(1, -1);
    chooseEmoji(code);
    get('duration').textContent = observed.duration || 'Today';
    get('duration').hidden = !observed.profile.status_text && !observed.profile.status_emoji;
    get('schedule').hidden = !observed.profile.status_expiration;
    get<HTMLInputElement>('start-time').value = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    get<HTMLInputElement>('end-time').value = observed.profile.status_expiration
      ? new Date(observed.profile.status_expiration * 1000).getMinutes() === 0 ? '12:00 AM' : '12:30 AM' : '5:00 PM';
    get<HTMLInputElement>('end-date').value = !observed.profile.status_expiration ||
      observed.profile.status_expiration < tomorrow.getTime() / 1000 + 86400 ? 'Tomorrow' : 'January 4th, 2027';
  };
  get('duration').onclick = () => { get('unlimited').hidden = false; get('custom-expiry').hidden = false; };
  get('unlimited').onclick = () => { get('duration').textContent = noExpiration; get('unlimited').hidden = true; get('custom-expiry').hidden = true; };
  get('custom-expiry').onclick = () => {
    get('duration').textContent = 'Choose a start and end time…';
    get('schedule').hidden = false;
    get('custom-expiry').hidden = true;
    get('unlimited').hidden = true;
  };
  get('end-time').onclick = () => {
    get('end-list')?.remove();
    const list = document.createElement('div');
    list.id = 'end-list';
    list.setAttribute('role', 'listbox');
    list.innerHTML = '<div role="option" id="end-time_option_0">12:00 AM</div>';
    get('schedule').append(list);
    get('end-time_option_0').onclick = () => { get<HTMLInputElement>('end-time').value = '12:00 AM'; list.remove(); };
  };
  get('end-calendar').onclick = () => { get('calendar').hidden = false; };
  get('next-month').onclick = () => { get('old-date').hidden = true; get('future-date').hidden = false; };
  get('future-date').onclick = () => {
    get<HTMLInputElement>('end-date').value = 'January 4th, 2027';
    get('calendar').hidden = true;
  };
  get('emoji').onclick = () => { get('picker').hidden = false; };
  get('emoji-picker-pizza').onclick = () => {
    chooseEmoji('pizza');
    get('picker').hidden = true;
  };
  get('emoji-picker-palm_tree').onclick = () => {
    chooseEmoji('palm_tree');
    get('picker').hidden = true;
  };
  get('emoji-picker-muscleskin-tone-2').onclick = () => {
    chooseEmoji('muscle::skin-tone-2');
    get('picker').hidden = true;
  };
  get('save').onclick = () => {
    if (saves) {
      if (staleAfterSave) stale = { profile: saved, duration: savedDuration };
      const emoji = get('emoji').querySelector('[data-stringify-emoji]')?.getAttribute('data-stringify-emoji') ?? '';
      const endDay = get<HTMLInputElement>('end-date').value === 'Tomorrow' ? tomorrow : new Date(2027, 0, 4);
      const expiry = get('schedule').hidden ? 0 : endDay.getTime() / 1000 + (storesSelectedTime ? 0 : 1800);
      saved = { status_text: field.textContent ?? '', status_emoji: emoji, status_expiration: expiry };
      savedDuration = get('duration').textContent ?? '';
    }
    clearDraft();
  };
  get('clear').onclick = () => {
    if (saves) {
      saved = { status_text: '', status_emoji: '', status_expiration: 0 };
      savedDuration = '';
    }
    clearDraft();
  };
  get('close').onclick = clearDraft;

  type Request = { operation: 'read' | 'clear'; expected?: WebStatusProfile } |
    { operation: 'set'; profile: Extract<WebStatusPageInput, { operation: 'set' }>['profile']; expected?: WebStatusProfile };
  const invoke = new Function('location', 'input', `return (${webStatusPage})(input);`) as (location: URL, input: WebStatusPageInput) => Promise<WebStatusPageResult>;
  return {
    run: (args: Request) => invoke(new URL(pathname, 'https://app.slack.com'), { teamId: 'TBLOGGER', waitMs: 20, ...args } satisfies WebStatusPageInput),
    menuOpened: () => !get('menu').hidden,
    midnight: tomorrow.getTime() / 1000,
    close: () => { document.execCommand = priorExecCommand; document.body.replaceChildren(); },
  };
}

describe('Slack web workspace status', () => {
  it('resets from Spotify using the Slack picker’s preferred skin tone', async () => {
    const spotify = { ...original, status_emoji: ':spotify_2:' };
    const target = { ...updated, status_emoji: ':muscle:' };
    const applied = { ...target, status_emoji: ':muscle::skin-tone-2:' };
    const page = slackStatusPage({ profile: spotify });
    try {
      expect(await page.run({ operation: 'set', profile: target, expected: spotify })).toEqual({ kind: 'ok', profile: applied });
      expect(await page.run({ operation: 'read' })).toEqual({ kind: 'ok', profile: applied });
      expect(await page.run({ operation: 'set', profile: target, expected: { ...applied, status_emoji: ':muscle::skin-tone-3:' } }))
        .toEqual({ kind: 'concurrent-status-change' });
    } finally { page.close(); }
  });
  it('sets an immediate non-expiring status and reads it back through Slack', async () => {
    const page = slackStatusPage({ profile: { status_text: '', status_emoji: '', status_expiration: 0 }, duration: '' });
    try {
      expect(await page.run({ operation: 'set', profile: updated })).toEqual({ kind: 'ok', profile: updated });
      expect(await page.run({ operation: 'read' })).toEqual({ kind: 'ok', profile: updated });
    } finally { page.close(); }
  });

  it('refuses an unavailable exact expiry before interacting with the workspace', async () => {
    const page = slackStatusPage();
    try {
      const expiring = { ...updated, status_expiration: 1893455999 };
      expect(await page.run({ operation: 'set', profile: expiring })).toEqual({ kind: 'unsupported-expiration' });
      expect(page.menuOpened()).toBe(false);
      expect(await page.run({ operation: 'read' })).toEqual({ kind: 'ok', profile: original });
    } finally { page.close(); }
  });

  it.each(['30 minutes', '1 hour', '4 hours', 'Today', 'This week'])(
    'can replace a status with the Slack expiry preset %s',
    async duration => {
      const observed = { status_text: original.status_text, status_emoji: original.status_emoji, status_expiration_preset: duration.toLowerCase() };
      const page = slackStatusPage({ duration });
      try {
        expect(await page.run({ operation: 'read' })).toEqual({ kind: 'ok', profile: observed });
        expect(await page.run({ operation: 'set', profile: updated, expected: observed })).toEqual({ kind: 'ok', profile: updated });
      } finally { page.close(); }
    }
  );

  it('does not clear a status whose expiry preset changed after it was observed', async () => {
    const observed = { status_text: original.status_text, status_emoji: original.status_emoji, status_expiration_preset: 'today' };
    const page = slackStatusPage({ duration: '1 hour' });
    try {
      expect(await page.run({ operation: 'clear', expected: observed })).toEqual({ kind: 'concurrent-status-change' });
      expect(await page.run({ operation: 'clear', expected: original })).toEqual({ kind: 'concurrent-status-change' });
      expect(await page.run({ operation: 'read' })).toEqual({ kind: 'ok', profile: { ...observed, status_expiration_preset: '1 hour' } });
    } finally { page.close(); }
  });

  it('continues to reject an unrecognized duration before changing a status', async () => {
    const page = slackStatusPage({ duration: 'Duration is unavailable' });
    try {
      expect(await page.run({ operation: 'read' })).toEqual({ kind: 'unsupported-expiration' });
      expect(await page.run({ operation: 'clear', expected: original })).toEqual({ kind: 'unsupported-expiration' });
    } finally { page.close(); }
  });

  it('selects midnight in Slack and reads back the expiry of the active status', async () => {
    const page = slackStatusPage();
    try {
      const holiday = { status_text: 'On holiday', status_emoji: ':palm_tree:', status_expiration: page.midnight };
      expect(await page.run({ operation: 'set', profile: holiday, expected: original })).toEqual({ kind: 'ok', profile: holiday });
      expect(await page.run({ operation: 'read' })).toEqual({ kind: 'ok', profile: holiday });
      expect(await page.run({ operation: 'clear', expected: holiday })).toEqual({ kind: 'ok', profile: { status_text: '', status_emoji: '', status_expiration: 0 } });
    } finally { page.close(); }
  });

  it('reports a mismatch when Slack saves a different expiry', async () => {
    const page = slackStatusPage({ storesSelectedTime: false });
    try {
      expect(await page.run({ operation: 'set', profile: { ...updated, status_expiration: page.midnight } })).toEqual({ kind: 'readback-mismatch' });
    } finally { page.close(); }
  });

  it('uses the calendar to select a return date in the following year', async () => {
    vi.setSystemTime(new Date(2026, 11, 23, 16, 30));
    const page = slackStatusPage();
    try {
      const holiday = { ...updated, status_expiration: new Date(2027, 0, 4).getTime() / 1000 };
      expect(await page.run({ operation: 'set', profile: holiday })).toEqual({ kind: 'ok', profile: holiday });
    } finally { page.close(); vi.useRealTimers(); }
  });

  it('reopens the editor when Slack initially shows a stale status after saving', async () => {
    const page = slackStatusPage({ staleAfterSave: true });
    try {
      const holiday = { ...updated, status_expiration: page.midnight };
      expect(await page.run({ operation: 'set', profile: holiday })).toEqual({ kind: 'ok', profile: holiday });
    } finally { page.close(); }
  });

  it('does not report a write as delivered when the opened editor shows the old profile', async () => {
    const page = slackStatusPage({ saves: false });
    try {
      expect(await page.run({ operation: 'set', profile: updated })).toEqual({ kind: 'readback-mismatch' });
      expect(await page.run({ operation: 'read' })).toEqual({ kind: 'ok', profile: original });
    } finally { page.close(); }
  });

  it('clears only a status that still matches the expected profile', async () => {
    const page = slackStatusPage();
    try {
      expect(await page.run({ operation: 'clear', expected: updated })).toEqual({ kind: 'concurrent-status-change' });
      expect(await page.run({ operation: 'clear', expected: original })).toEqual({ kind: 'ok', profile: { status_text: '', status_emoji: '', status_expiration: 0 } });
    } finally { page.close(); }
  });

  it('does not operate on a different Slack workspace', async () => {
    const page = slackStatusPage({ pathname: '/client/TOTHER/CC' });
    try {
      expect(await page.run({ operation: 'set', profile: updated })).toEqual({ kind: 'workspace-mismatch' });
      expect(page.menuOpened()).toBe(false);
    } finally { page.close(); }
  });
});
