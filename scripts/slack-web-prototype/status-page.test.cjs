const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { pageAction } = require('./status-page.cjs');

function slackPage(url = 'https://app.slack.com/client/TBLOGGER/CGROUP', { text = 'Lunch', rich = false } = {}) {
  const dom = new JSDOM(`
    <button aria-label="User: Sam" id="user">Profile</button>
    <div role="menu" id="menu" hidden><button role="menuitem" id="edit">Edit status</button></div>
    <div role="dialog" aria-label="Set a status" id="status-dialog" hidden>
      ${rich ? '<article role="textbox" aria-label="Status" contenteditable="true"></article>' : '<input aria-label="Status">'}
      <button aria-label="Status emoji: broccoli emoji" id="emoji">Emoji</button>
      <button id="clear">Clear Status</button>
      <button id="save">Save</button>
      <button id="close" aria-label="Close">×</button>
      <button id="duration" role="combobox" aria-label="Duration">Don’t clear</button>
      <div role="option" id="no-expiration" hidden><span data-qa="no_expiration">Don’t clear</span></div>
    </div>
    <div role="dialog" aria-label="Emoji picker" id="picker" hidden>
      <input aria-label="Emoji name">
      <button data-testid="emoji-picker-pizza" id="pizza">Pizza</button>
      <button data-testid="emoji-picker-broccoli" id="broccoli">Broccoli</button>
    </div>`, { url, runScripts: 'outside-only' });
  const { document } = dom.window;
  const get = id => document.getElementById(id);
  const statusField = document.querySelector('[aria-label="Status"]');
  const setText = value => { if (rich) statusField.textContent = value; else statusField.value = value; };
  if (rich) {
    // jsdom has no rich text editing API. Simulate the editor's visible response to the native edit.
    document.execCommand = (command, _, value) => {
      assert.equal(command, 'insertText');
      setText(value);
      get('duration').hidden = false;
    };
  }
  let saved = { text, emoji: text ? 'broccoli' : '', duration: text ? 'Don’t clear' : '' };
  get('duration').onclick = () => { get('no-expiration').hidden = false; };
  get('no-expiration').onclick = () => { get('duration').textContent = 'Don’t clear'; get('no-expiration').hidden = true; };
  get('user').onclick = () => { get('menu').hidden = false; };
  get('edit').onclick = () => {
    get('menu').hidden = true;
    get('status-dialog').hidden = false;
    setText(saved.text || (rich ? '\n\u200b' : ''));
    get('duration').textContent = saved.duration || 'Today';
    get('emoji').setAttribute('aria-label', saved.emoji ? `Status emoji: ${saved.emoji} emoji` : 'Status emoji: none');
    get('clear').hidden = !saved.text && !saved.emoji;
    get('duration').hidden = !saved.text && !saved.emoji;
  };
  get('emoji').onclick = () => { get('picker').hidden = false; };
  for (const id of ['pizza', 'broccoli']) get(id).onclick = () => {
    get('emoji').setAttribute('aria-label', `Status emoji: ${id} emoji`);
    get('picker').hidden = true;
  };
  get('save').onclick = () => {
    saved = { text: rich ? statusField.textContent : statusField.value, emoji: get('emoji').getAttribute('aria-label').split(' ')[2], duration: get('duration').textContent };
    get('status-dialog').hidden = true;
  };
  get('clear').onclick = () => {
    saved = { text: '', emoji: '', duration: '' };
    get('status-dialog').hidden = true;
  };
  get('close').onclick = () => { get('status-dialog').hidden = true; };
  return { dom, status: () => saved, menuOpened: () => !get('menu').hidden };
}

function run(dom, operation, status) {
  return dom.window.eval(`(${pageAction})(${JSON.stringify({ teamId: 'TBLOGGER', operation, status, waitMs: 21 })})`);
}

test('a different workspace receives no profile interaction', async () => {
  const page = slackPage('https://app.slack.com/client/TOTHER/CGROUP');
  assert.deepEqual(JSON.parse(JSON.stringify(await run(page.dom, 'read'))), { kind: 'workspace-mismatch' });
  assert.equal(page.menuOpened(), false);
});

test('reads, sets and clears the profile through the visible Slack controls', async () => {
  const page = slackPage();
  const read = () => run(page.dom, 'read').then(value => JSON.parse(JSON.stringify(value)));
  assert.deepEqual(await read(), { kind: 'ok', status: { text: 'Lunch', emoji: 'broccoli', duration: 'Don’t clear' } });
  assert.equal((await run(page.dom, 'set', { text: 'Listening', emoji: 'pizza' })).kind, 'ok');
  assert.deepEqual(page.status(), { text: 'Listening', emoji: 'pizza', duration: 'Don’t clear' });
  assert.deepEqual(await read(), { kind: 'ok', status: { text: 'Listening', emoji: 'pizza', duration: 'Don’t clear' } });
  assert.equal((await run(page.dom, 'clear')).kind, 'ok');
  assert.deepEqual(page.status(), { text: '', emoji: '', duration: '' });
  assert.deepEqual(await read(), { kind: 'ok', status: { text: '', emoji: '', duration: '' } });
});

test('a status changed elsewhere is left alone', async () => {
  const page = slackPage();
  const options = { teamId: 'TBLOGGER', operation: 'clear', expected: { text: 'Previous', emoji: 'broccoli', duration: 'Don’t clear' }, waitMs: 21 };
  const result = await page.dom.window.eval(`(${pageAction})(${JSON.stringify(options)})`);
  assert.equal(result.kind, 'concurrent-status-change');
  assert.deepEqual(page.status(), { text: 'Lunch', emoji: 'broccoli', duration: 'Don’t clear' });
});

test('a sign-in page is reported without showing login or touching profile controls', async () => {
  const page = slackPage('https://slack.com/signin');
  assert.equal((await run(page.dom, 'read')).kind, 'reauthentication-required');
  assert.equal(page.menuOpened(), false);
});


test('restoring an empty profile uses the rich editor and reapplies no expiration', async () => {
  const page = slackPage(undefined, { text: '', rich: true });
  const restored = { text: 'Previous status', emoji: 'broccoli', duration: 'Don’t clear' };
  assert.equal((await run(page.dom, 'set', restored)).kind, 'ok');
  assert.deepEqual(page.status(), restored);
});


test('Slack rich editor placeholder marks read back as a cleared status', async () => {
  const page = slackPage(undefined, { text: '', rich: true });
  const value = await run(page.dom, 'read');
  assert.deepEqual(JSON.parse(JSON.stringify(value)), { kind: 'ok', status: { text: '', emoji: '', duration: '' } });
});
