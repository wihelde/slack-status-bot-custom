/** Runs in an isolated renderer world. The Slack UI is the only status interface. */
async function pageAction({ teamId, operation, status, expected, waitMs = 8000 }) {
  const workspaceId = () => /^\/client\/(T[A-Z0-9]+)(?:\/|$)/.exec(location.pathname)?.[1];
  if (location.origin !== 'https://app.slack.com' || !workspaceId()) return { kind: 'reauthentication-required' };
  if (workspaceId() !== teamId) return { kind: 'workspace-mismatch' };

  const controls = 'button,[role="button"],[role="menuitem"]';
  const name = element => (element.getAttribute('aria-label') || element.textContent || '').trim();
  const visible = element => (!element.checkVisibility || element.checkVisibility()) && !element.closest('[hidden],[aria-hidden="true"]') &&
    getComputedStyle(element).visibility !== 'hidden' && getComputedStyle(element).display !== 'none';
  const find = (root, selector, matches) => Array.from(root.querySelectorAll(selector)).find(element => visible(element) && matches(element));
  const control = (root, matches) => find(root, controls, element => matches(name(element), element));
  const wait = async lookup => {
    const deadline = Date.now() + waitMs;
    do {
      if (workspaceId() !== teamId) return undefined;
      const result = lookup();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 65));
    } while (Date.now() < deadline);
  };
  const click = element => {
    if (!element || workspaceId() !== teamId || element.disabled || element.getAttribute('aria-disabled') === 'true') return false;
    element.click();
    return true;
  };
  const field = (root, label) => find(root, 'input,textarea,[role="textbox"][contenteditable="true"]', element => name(element) === label || element.placeholder === label);
  const dialog = () => find(document, '[role="dialog"],dialog', element => name(element) === 'Set a status' || !!field(element, 'Status') || !!field(element, "What's your status?"));
  const textField = editor => field(editor, 'Status') || field(editor, "What's your status?");
  const emojiButton = editor => control(editor, (value, element) => element.getAttribute('data-qa') === 'custom_status_input_emoji_picker' || /^(?:Status emoji:|Choose an emoji|Select an emoji)/i.test(value));
  const fieldValue = element => element.value ?? element.innerText ?? element.textContent;
  const setField = (element, value) => {
    if (!element || workspaceId() !== teamId) return false;
    if (element.getAttribute('contenteditable') === 'true') {
      element.focus({ preventScroll: true });
      const selection = document.getSelection();
      const range = document.createRange();
      range.selectNodeContents(element);
      selection.removeAllRanges();
      selection.addRange(range);
      if (typeof document.execCommand === 'function') document.execCommand('insertText', false, value);
      return fieldValue(element) === value;
    }
    // Use the native setter so Slack's controlled input sees the input event.
    const prototype = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  };
  const fail = stage => ({ kind: 'unrecognized-ui', stage });

  let editor = dialog();
  if (!editor) {
    const profile = await wait(() => control(document, (value, element) => /^User: /i.test(value) || element.getAttribute('data-qa') === 'user-button'));
    if (!click(profile)) {
      return find(document, 'form input[type="email"]', () => true) ? { kind: 'reauthentication-required' } : fail('profile');
    }
    if (operation === 'availability') {
      const availability = await wait(() => control(document, value => /^Set yourself as (away|active)$/i.test(value)));
      if (!availability) return fail('availability');
      return { kind: 'ok', presence: /as active$/i.test(name(availability)) ? 'away' : 'active' };
    }
    const edit = await wait(() => control(document, (value, element) => element.getAttribute('data-qa') === 'main-menu-custom-status-item' || /^(Edit status(?::.*)?|Update your status|Set a status|Set your status)$/i.test(value)));
    if (!click(edit)) return fail('edit');
    editor = await wait(dialog);
  }
  if (!editor) return fail('dialog');
  const close = () => click(control(editor, (value, element) => element.getAttribute('data-qa') === 'sk_close_modal_button' || /^(Close|Cancel)$/i.test(value)));
  const durationControl = () => find(editor, '[role="combobox"],select,button', element => name(element) === 'Duration' || element.id === 'custom_status_duration_default_button' || element.getAttribute('data-qa') === 'custom_status_duration_default-button');
  const readDuration = () => {
    const control = durationControl();
    return control?.value || control?.getAttribute('aria-valuetext') || control?.textContent.trim() || '';
  };
  const noExpiration = value => /^Don[’']t clear$/i.test(value);
  function readStatus() {
    const emojiControl = emojiButton(editor);
    if (!emojiControl) return;
    const label = name(emojiControl);
    const emoji = label.match(/^Status emoji:\s+(.+?)\s+emoji$/i)?.[1]?.toLowerCase();
    if (emoji === undefined && !/^(?:Choose an emoji|Select an emoji|Status emoji: none)$/i.test(label)) return;
    const text = textField(editor);
    if (!text) return;
    const value = fieldValue(text);
    // Slack's empty rich editor can still render whitespace or zero-width marks.
    const emptyDraft = emoji === undefined && /^[\s\u200b\u200c\u200d\u2060\ufeff]*$/u.test(value);
    return { text: emptyDraft ? '' : value, emoji: emoji ?? '', duration: readDuration() };
  }
  if (operation === 'read') {
    const value = await wait(readStatus);
    if (!close()) return fail('close');
    return value ? { kind: 'ok', status: value } : fail('read-status');
  }
  if (expected) {
    const actual = await wait(readStatus);
    if (!actual || ['text', 'emoji', 'duration'].some(key => actual[key] !== expected[key])) {
      close();
      return { kind: 'concurrent-status-change' };
    }
  }
  if (operation === 'clear') {
    const clear = control(editor, value => /^Clear status$/i.test(value));
    if (!click(clear)) return fail('clear');
  } else if (operation === 'set' || operation === 'check-emoji') {
    if (!click(emojiButton(editor))) return fail('emoji-picker');
    const emojiSearch = await wait(() => find(document, 'input[data-qa="emoji_picker_input"]', () => true) || field(document, 'Emoji name'));
    if (!setField(emojiSearch, status.emoji)) return fail('emoji-search');
    const emojiCell = await wait(() => find(document, '[id],[data-testid],[data-qa]', element =>
      ['id', 'data-testid', 'data-qa'].some(attribute => element.getAttribute(attribute) === `emoji-picker-${status.emoji}`)));
    if (!click(emojiCell)) return fail('emoji-option');
    if (!await wait(() => name(emojiButton(editor) ?? editor).toLowerCase() === `status emoji: ${status.emoji} emoji`)) return fail('emoji-readback');
    if (operation === 'check-emoji') return close() ? { kind: 'ok' } : fail('close');
    if (!setField(textField(editor), status.text) || fieldValue(textField(editor)) !== status.text) return fail('status-text');
    if (noExpiration(status.duration ?? '') && !noExpiration(readDuration())) {
      if (!click(await wait(durationControl))) return fail('duration');
      const option = await wait(() => find(document, '[role="option"],[role="menuitem"],button', element => element.querySelector('[data-qa="no_expiration"]') || noExpiration(name(element))));
      if (!click(option) || !await wait(() => noExpiration(readDuration()))) return fail('duration-selection');
    }
    const save = await wait(() => control(editor, value => /^Save$/i.test(value)));
    if (!click(save)) return fail('save');
  } else {
    return fail('operation');
  }
  return await wait(() => !dialog()) ? { kind: 'ok' } : fail('submit');
}

module.exports = { pageAction };
