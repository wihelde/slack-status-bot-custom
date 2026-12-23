import { afterEach, expect, it, vi } from 'vitest';
import { slackWebDndCommandPage } from '../slackWebDndCommandPage';

const teamId = 'TWORK';
const conversationId = 'DSELF';
const route = `https://app.slack.com/client/${teamId}/${conversationId}`;
const originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');

afterEach(() => {
  if (originalExecCommand) Object.defineProperty(document, 'execCommand', originalExecCommand);
  else Reflect.deleteProperty(document, 'execCommand');
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderSelfDm({ initialDraft = '', address = route, recognized = true, applies = true, person = 'Sam', alreadyPaused = false } = {}) {
  vi.stubGlobal('location', new URL(address));
  document.body.innerHTML = `
    <header><strong data-qa="member_name">${person} <span data-qa="member_name__you">(you)</span></strong></header>
    <button aria-label="User: Sam" id="profile">Profile</button>
    <div data-qa="texty_input" contenteditable="true" role="textbox" id="composer"></div>
    <button data-qa="texty_send_button" aria-label="Send now" id="send">Send</button>`;
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const editor = get('composer');
  editor.textContent = initialDraft;
  let notifications = alreadyPaused ? 'Paused' : 'On';
  const messages: string[] = [];
  let command: string | undefined;
  const execCommand = vi.fn((name: string, _?: boolean, value?: string) => {
    if (name === 'delete') editor.textContent = '';
    if (name === 'insertText') editor.textContent += value ?? '';
    document.querySelector('[data-qa="texty_autocomplete_menu"]')?.remove();
    if (recognized && editor.textContent === '/dnd') {
      editor.insertAdjacentHTML('afterend', '<div data-qa="texty_autocomplete_menu"><ul role="listbox"><li role="option" data-qa="tab_complete_ui_item" aria-label="Pause all your notifications, Slack"></li></ul></div>');
    }
    return true;
  });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
  get('profile').onclick = () => {
    const existing = document.querySelector('[role=menu]');
    if (existing) { existing.remove(); return; }
    get('profile').insertAdjacentHTML('afterend', `<div role="menu"><button role="menuitem" data-qa="menu_item_button">Notifications\n${notifications}</button></div>`);
    document.querySelector('button[role=menuitem]')!.addEventListener('mouseover', event => {
      if (notifications === 'Paused') (event.target as HTMLElement).insertAdjacentHTML('afterend', '<button role="menuitem" data-qa="menu_item_button">Resume notifications\nPaused until 4:09 PM</button>');
    });
  };
  get('send').onclick = () => {
    const draft = editor.textContent!;
    editor.textContent = '';
    if (recognized && draft === '/dnd for 7 minutes') {
      command = draft;
      if (applies) notifications = 'Paused';
    } else {
      messages.push(draft);
    }
  };
  const run = new Function('input', `return (${slackWebDndCommandPage})(input);`) as typeof slackWebDndCommandPage;
  return { run: () => run({ teamId, conversationId, minutes: 7, waitMs: 120 }), draft: () => editor.textContent, notifications: () => notifications, messages, command: () => command };
}

it('takes the Slack built-in path for the requested duration and confirms the pause', async () => {
  const slack = renderSelfDm();
  await expect(slack.run()).resolves.toEqual({ kind: 'ok', enabled: true });
  expect(slack.command()).toBe('/dnd for 7 minutes');
  expect(slack.notifications()).toBe('Paused');
  expect(slack.messages).toEqual([]);
});


it('leaves a pre-existing draft untouched and sends nothing', async () => {
  const slack = renderSelfDm({ initialDraft: 'Unfinished note' });
  await expect(slack.run()).resolves.toEqual({ kind: 'unrecognized-ui', stage: 'existing-draft' });
  expect(slack.draft()).toBe('Unfinished note');
  expect(slack.command()).toBeUndefined();
  expect(slack.messages).toEqual([]);
});

it('will not send to a conversation other than the verified self-DM', async () => {
  const slack = renderSelfDm({ address: `https://app.slack.com/client/${teamId}/DOTHER` });
  await expect(slack.run()).resolves.toEqual({ kind: 'workspace-mismatch' });
  expect(slack.command()).toBeUndefined();
  expect(slack.messages).toEqual([]);
});

it('will not use the send control if the self marker does not identify the signed-in member', async () => {
  const slack = renderSelfDm({ person: 'Alex' });
  await expect(slack.run()).resolves.toEqual({ kind: 'unrecognized-ui', stage: 'self-conversation' });
  expect(slack.command()).toBeUndefined();
  expect(slack.messages).toEqual([]);
});

it('removes its own draft without sending when Slack does not recognize the built-in command', async () => {
  const slack = renderSelfDm({ recognized: false });
  await expect(slack.run()).resolves.toEqual({ kind: 'unrecognized-ui', stage: 'builtin-unverified' });
  expect(slack.draft()).toBe('');
  expect(slack.command()).toBeUndefined();
  expect(slack.messages).toEqual([]);
});

it('does not report success when the command was submitted but Slack still shows notifications on', async () => {
  const slack = renderSelfDm({ applies: false });
  await expect(slack.run()).resolves.toEqual({ kind: 'unrecognized-ui', stage: 'pause-unverified' });
  expect(slack.command()).toBe('/dnd for 7 minutes');
  expect(slack.notifications()).toBe('On');
});

it('preserves a pause that was active before the command', async () => {
  const slack = renderSelfDm({ alreadyPaused: true });
  await expect(slack.run()).resolves.toEqual({ kind: 'unrecognized-ui', stage: 'notifications-not-on' });
  expect(slack.notifications()).toBe('Paused');
  expect(slack.command()).toBeUndefined();
});
