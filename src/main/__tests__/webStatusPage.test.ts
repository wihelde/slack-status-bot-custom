import { describe, expect, it } from 'vitest';
import { webStatusPage, type WebStatusPageInput, type WebStatusProfile, type WebStatusPageResult } from '../webStatusPage';

const original = { status_text: 'Away for lunch', status_emoji: ':broccoli:', status_expiration: 0 };
const updated = { status_text: 'Listening', status_emoji: ':pizza:', status_expiration: 0 };

function slackStatusPage({ pathname = '/client/TBLOGGER/CCHANNEL', duration = 'Don’t clear', saves = true, profile = original } = {}) {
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
    </div>
    <div role="dialog" aria-label="Emoji picker" id="picker" hidden>
      <input aria-label="Emoji name" data-qa="emoji_picker_input">
      <button id="emoji-picker-pizza">Pizza</button>
    </div>`;
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const field = document.querySelector<HTMLElement>('article[aria-label="Status"]')!;
  const noExpiration = 'Don’t clear';
  let saved: WebStatusProfile = { ...profile };
  let savedDuration = duration;
  const clearDraft = () => { get('dialog').hidden = true; get('unlimited').hidden = true; };

  // Model the remote app's visible response to browser-native rich editor commands.
  document.execCommand = (command, _, value) => {
    if (command !== 'insertText') return false;
    field.textContent = value ?? '';
    get('duration').hidden = false;
    return true;
  };
  get('user').onclick = () => { get('menu').hidden = false; };
  get('edit').onclick = () => {
    get('menu').hidden = true;
    get('dialog').hidden = false;
    field.textContent = saved.status_text || '\n\u200b';
    const code = saved.status_emoji.slice(1, -1);
    get('emoji').setAttribute('aria-label', code ? `Status emoji: ${code} emoji` : 'Status emoji: none');
    get('duration').textContent = savedDuration || 'Today';
    get('duration').hidden = !saved.status_text && !saved.status_emoji;
  };
  get('duration').onclick = () => { get('unlimited').hidden = false; };
  get('unlimited').onclick = () => { get('duration').textContent = noExpiration; get('unlimited').hidden = true; };
  get('emoji').onclick = () => { get('picker').hidden = false; };
  get('emoji-picker-pizza').onclick = () => {
    get('emoji').setAttribute('aria-label', 'Status emoji: pizza emoji');
    get('picker').hidden = true;
  };
  get('save').onclick = () => {
    if (saves) {
      const emoji = get('emoji').getAttribute('aria-label')?.match(/Status emoji: (.+) emoji/)?.[1] ?? '';
      saved = { status_text: field.textContent ?? '', status_emoji: `:${emoji}:`, status_expiration: 0 };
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

  type Request = { operation: 'read' | 'clear'; expected?: WebStatusProfile } | { operation: 'set'; profile: WebStatusProfile; expected?: WebStatusProfile };
  const invoke = new Function('location', 'input', `return (${webStatusPage})(input);`) as (location: URL, input: WebStatusPageInput) => Promise<WebStatusPageResult>;
  return {
    run: (args: Request) => invoke(new URL(pathname, 'https://app.slack.com'), { teamId: 'TBLOGGER', waitMs: 20, ...args } satisfies WebStatusPageInput),
    menuOpened: () => !get('menu').hidden,
    close: () => { document.execCommand = priorExecCommand; document.body.replaceChildren(); },
  };
}

describe('Slack web workspace status', () => {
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

  it('does not interpret a relative duration as a non-expiring status', async () => {
    const page = slackStatusPage({ duration: 'Today' });
    try {
      expect(await page.run({ operation: 'read' })).toEqual({ kind: 'unsupported-expiration' });
      expect(await page.run({ operation: 'clear', expected: original })).toEqual({ kind: 'unsupported-expiration' });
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
