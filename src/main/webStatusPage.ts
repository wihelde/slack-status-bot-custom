export interface WebStatusProfile {
  status_text: string;
  status_emoji: string;
  status_expiration?: number;
  status_expiration_preset?: string;
}

type WritableWebStatusProfile = Omit<WebStatusProfile, 'status_expiration_preset'> & {
  status_expiration: number;
  status_expiration_preset?: never;
};

export type WebStatusPageInput = {
  teamId: string;
  expected?: WebStatusProfile;
  waitMs?: number;
} & ({ operation: 'read' } | { operation: 'clear' } | { operation: 'set'; profile: WritableWebStatusProfile });

export type WebStatusPageResult =
  | { kind: 'ok'; profile: WebStatusProfile }
  | { kind: 'reauthentication-required' | 'workspace-mismatch' | 'concurrent-status-change' | 'readback-mismatch' | 'unsupported-expiration' }
  | { kind: 'unrecognized-ui'; stage: 'profile' | 'read' | 'close' | 'draft' | 'submit' };

/** Operate on Slack's visible status controls from the workspace's isolated renderer world. */
export async function webStatusPage(input: WebStatusPageInput): Promise<WebStatusPageResult> {
  const { teamId, operation, expected, waitMs = 8000 } = input;
  const currentWorkspace = () => /^\/client\/(T[A-Z0-9]+)(?:\/|$)/.exec(location.pathname)?.[1];
  const workspaceMatches = () => location.origin === 'https://app.slack.com' && currentWorkspace() === teamId;
  const notAuthenticated = () => location.origin !== 'https://app.slack.com' || !currentWorkspace();
  if (notAuthenticated()) return { kind: 'reauthentication-required' };
  if (!workspaceMatches()) return { kind: 'workspace-mismatch' };

  const controls = 'button,[role="button"],[role="menuitem"]';
  const label = (element: HTMLElement) => (element.getAttribute('aria-label') || element.textContent || '').trim();
  const visible = (element: HTMLElement) => (!element.checkVisibility || element.checkVisibility()) &&
    !element.closest('[hidden],[aria-hidden="true"]') && getComputedStyle(element).visibility !== 'hidden' && getComputedStyle(element).display !== 'none';
  const find = (root: ParentNode, selector: string, matches: (element: HTMLElement) => boolean = () => true) =>
    [...root.querySelectorAll<HTMLElement>(selector)].find(element => visible(element) && matches(element));
  const wait = async <T>(lookup: () => T | undefined | false): Promise<T | undefined> => {
    const deadline = Date.now() + waitMs;
    do {
      if (!workspaceMatches()) return;
      const result = lookup();
      if (result) return result;
      if (Date.now() >= deadline) return;
      await new Promise(resolve => setTimeout(resolve, 65));
    } while (true);
  };
  const click = (element?: HTMLElement) => {
    if (!element || !workspaceMatches() || element.matches(':disabled,[aria-disabled="true"]')) return false;
    element.click();
    return true;
  };
  const fieldSelector = 'input[aria-label="Status"],textarea[aria-label="Status"],[role="textbox"][aria-label="Status"][contenteditable="true"]';
  const dialog = () => find(document, '[role="dialog"],dialog', element => label(element) === 'Set a status' || !!find(element, fieldSelector));
  const statusField = (editor: HTMLElement) => find(editor, fieldSelector);
  const emojiButton = (editor: HTMLElement) => find(editor, '[data-qa="custom_status_input_emoji_picker"]');
  const emojiCode = (button: HTMLElement) => {
    const shortcode = button.querySelector('[data-stringify-emoji]')?.getAttribute('data-stringify-emoji');
    if (shortcode && /^:[a-z0-9_+-]+(?:::skin-tone-[2-6])?:$/i.test(shortcode)) return shortcode.toLowerCase();
    const code = /^Status emoji:\s+([a-z0-9_+-]+)\s+emoji$/i.exec(label(button))?.[1];
    return code ? `:${code.toLowerCase()}:` : undefined;
  };
  const durationButton = (editor: HTMLElement) => find(editor, '[data-qa="custom_status_duration_default-button"],#custom_status_duration_default_button');
  const noExpiration = (value: string) => /^Don[’']t clear$/i.test(value);
  const customDuration = /^Choose a start and end time(?:…|\.\.\.)?$/i;
  const expirationPreset = /^(?:30 minutes|1 hour|4 hours|today|this week)$/;
  const dateFields = (editor: HTMLElement) => [...editor.querySelectorAll<HTMLInputElement>('input[data-qa="date_time_picker_date_picker_input"]')];
  const endTime = (editor: HTMLElement) => editor.querySelector<HTMLInputElement>('input[aria-label="End date and time Time"]');
  const calendarLabel = (date: Date) => new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).format(date);
  const standardDateLabel = (value: string) => value.replace(/^\w+,\s*/, '').replace(/(\d)(?:st|nd|rd|th)\b/g, '$1');
  function parseDate(value: string) {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    if (/^Today$/i.test(value)) return date;
    if (/^Tomorrow$/i.test(value)) { date.setDate(date.getDate() + 1); return date; }
    const normalized = standardDateLabel(value);
    if (!/^[a-z]{3,9}\s+\d{1,2},?\s+\d{4}$/i.test(normalized)) return;
    const parsed = new Date(normalized);
    return Number.isFinite(parsed.valueOf()) ? parsed : undefined;
  }
  function readScheduledEnd(editor: HTMLElement) {
    const fields = dateFields(editor);
    const date = fields.length === 2 ? parseDate(fields[1].value) : undefined;
    const time = /^(1[0-2]|[1-9]):([0-5]\d)\s*([AP])M$/i.exec(endTime(editor)?.value.trim() ?? '');
    if (!date || !time) return;
    date.setHours(Number(time[1]) % 12 + (time[3].toUpperCase() === 'P' ? 12 : 0), Number(time[2]), 0, 0);
    return date.getTime() / 1000;
  }
  const empty = { status_text: '', status_emoji: '', status_expiration: 0 };
  const whitespace = /^[\s\u200b\u200c\u200d\u2060\ufeff]*$/u;
  const fieldValue = (element: HTMLElement) => element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
    ? element.value : (element.innerText ?? element.textContent ?? '');
  const same = (left: WebStatusProfile, right: WebStatusProfile) => left.status_text === right.status_text &&
    left.status_emoji === right.status_emoji && left.status_expiration === right.status_expiration &&
    left.status_expiration_preset === right.status_expiration_preset;
  const fail = (stage: Extract<WebStatusPageResult, { kind: 'unrecognized-ui' }>['stage']): WebStatusPageResult => {
    if (notAuthenticated()) return { kind: 'reauthentication-required' };
    return workspaceMatches() ? { kind: 'unrecognized-ui', stage } : { kind: 'workspace-mismatch' };
  };

  async function openEditor() {
    const current = dialog();
    if (current) return current;
    const profileButton = await wait(() => find(document, controls, element => /^User: /i.test(label(element)) || element.getAttribute('data-qa') === 'user-button'));
    if (!click(profileButton)) return;
    const edit = await wait(() => find(document, '[data-qa="main-menu-custom-status-item"]'));
    if (!click(edit)) return;
    return wait(dialog);
  }
  function readDraft(editor: HTMLElement): { kind: 'read'; profile: WebStatusProfile } | { kind: 'unsupported-expiration' } | undefined {
    const emoji = emojiButton(editor);
    const text = statusField(editor);
    if (!emoji || !text) return;
    const value = fieldValue(text);
    const code = emojiCode(emoji);
    const noEmoji = /^Status emoji: none$|^Choose an emoji$|^Select an emoji$/i.test(label(emoji));
    if (noEmoji && whitespace.test(value)) return { kind: 'read', profile: empty };
    if (!code && !noEmoji) return;
    const duration = durationButton(editor);
    if (!duration) return;
    const durationLabel = label(duration);
    const preset = durationLabel.toLowerCase().replace(/\s+/g, ' ');
    const profile = { status_text: value, status_emoji: code ?? '' };
    // Slack shows the selected preset without exposing when its countdown started.
    if (expirationPreset.test(preset)) return { kind: 'read', profile: { ...profile, status_expiration_preset: preset } };
    if (!noExpiration(durationLabel) && !customDuration.test(durationLabel)) return { kind: 'unsupported-expiration' };
    const expiration = noExpiration(durationLabel) ? 0 : readScheduledEnd(editor);
    if (expiration === undefined) return;
    return { kind: 'read', profile: { ...profile, status_expiration: expiration } };
  }
  const closeEditor = (editor: HTMLElement) => click(find(editor, controls, element => element.getAttribute('data-qa') === 'sk_close_modal_button' || /^Close$|^Cancel$/i.test(label(element))));
  function setText(field: HTMLElement, value: string) {
    if (!workspaceMatches()) return false;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return fieldValue(field) === value;
    }
    field.focus({ preventScroll: true });
    const selection = document.getSelection();
    if (!selection || typeof document.execCommand !== 'function') return false;
    const range = document.createRange();
    range.selectNodeContents(field);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand(value ? 'insertText' : 'delete', false, value);
    return value ? fieldValue(field) === value : whitespace.test(fieldValue(field));
  }

  async function selectMidnight(editor: HTMLElement, duration: HTMLElement, timestamp: number) {
    if (!customDuration.test(label(duration))) {
      if (!click(duration) || !click(await wait(() => find(document, '[role="option"]',
        element => customDuration.test(label(element)))))) return false;
    }
    const target = new Date(timestamp * 1000);
    const dateInputs = await wait(() => dateFields(editor).length === 2 && dateFields(editor));
    if (!dateInputs) return false;
    const endDate = parseDate(dateInputs[1].value);
    if (!endDate) return false;
    if (endDate.getTime() !== target.getTime()) {
      const triggers = [...editor.querySelectorAll<HTMLElement>('[data-qa="date_time_picker_date_picker_dropdown_trigger"]')];
      if (triggers.length !== 2 || !click(triggers[1])) return false;
      const day = () => find(document, 'button[aria-label]', element => standardDateLabel(label(element)) === calendarLabel(target));
      const months = (target.getFullYear() - endDate.getFullYear()) * 12 + target.getMonth() - endDate.getMonth();
      if (Math.abs(months) > 24) return false;
      const direction = months < 0 ? 'previous' : 'next';
      const datesShown = () => [...document.querySelectorAll<HTMLElement>('button[aria-label]')]
        .filter(element => visible(element) && /^\w+,\s+\w+\s+\d/.test(label(element))).map(label).join('|');
      for (let month = 0; month < Math.abs(months) && !day(); month++) {
        const nav = await wait(() => find(document, `[data-qa="cal_header_${direction}_month_btn"]`));
        const previous = datesShown();
        if (!click(nav) || !await wait(() => datesShown() !== previous)) return false;
      }
      if (!click(await wait(day)) || !await wait(() => parseDate(dateFields(editor)[1]?.value ?? '')?.getTime() === target.getTime())) return false;
    }
    const time = await wait(() => endTime(editor) ?? undefined);
    if (!time) return false;
    if (readScheduledEnd(editor) !== timestamp) {
      time.focus({ preventScroll: true });
      if (!click(time)) return false;
      const list = await wait(() => {
        const id = time.getAttribute('aria-controls');
        return id ? document.getElementById(id) ?? undefined : undefined;
      });
      if (!list) return false;
      const firstOption = await wait(() => find(list, '[role="option"]'));
      if (!firstOption) return false;
      // The scroll container is nested inside Slack's virtualized listbox.
      for (let node = firstOption.parentElement; node && list.contains(node); node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight) node.scrollTop = 0;
      }
      const midnight = await wait(() => find(list, '[role="option"]', element => /^12:00\s*AM$/i.test(label(element))));
      if (!click(midnight)) return false;
    }
    return !!await wait(() => readScheduledEnd(editor) === timestamp);
  }

  if (operation === 'set' && input.profile.status_expiration !== 0) {
    const timestamp = input.profile.status_expiration;
    const date = new Date(timestamp * 1000);
    if (!Number.isSafeInteger(timestamp) || timestamp * 1000 <= Date.now() ||
        date.getHours() !== 0 || date.getMinutes() !== 0 || date.getSeconds() !== 0) return { kind: 'unsupported-expiration' };
  }
  const editor = await openEditor();
  if (!editor) return fail('profile');
  const initial = await wait(() => readDraft(editor));
  if (!initial) { closeEditor(editor); return fail('read'); }
  if (initial.kind === 'unsupported-expiration') { closeEditor(editor); return initial; }
  if (operation === 'read') return closeEditor(editor) ? { kind: 'ok', profile: initial.profile } : fail('close');
  if (expected && !same(expected, initial.profile)) {
    closeEditor(editor);
    return { kind: 'concurrent-status-change' };
  }
  const intended = operation === 'clear' ? empty : input.profile;
  let appliedEmoji = intended.status_emoji;
  if (same(intended, initial.profile)) return closeEditor(editor) ? { kind: 'ok', profile: initial.profile } : fail('close');

  if (operation === 'clear') {
    if (!click(find(editor, controls, element => /^Clear status$/i.test(label(element))))) return fail('submit');
  } else {
    const code = /^:([a-z0-9_+-]+):$/i.exec(intended.status_emoji)?.[1];
    const emojiUnchanged = initial.profile.status_emoji === intended.status_emoji;
    if (!emojiUnchanged) {
      if (!code || !click(emojiButton(editor))) { closeEditor(editor); return fail('draft'); }
      const search = await wait(() => find(document, 'input[data-qa="emoji_picker_input"],input[aria-label="Emoji name"]'));
      if (!search || !setText(search, code)) { closeEditor(editor); return fail('draft'); }
      const choice = await wait(() => {
        const exact = find(document, `[id="emoji-picker-${code}"],[data-testid="emoji-picker-${code}"]`);
        if (exact) return { element: exact, emoji: intended.status_emoji };
        // Slack may expose only the user's preferred skin tone in search.
        const variants = [...document.querySelectorAll<HTMLElement>('[data-qa="emoji_list_item"][data-stringify-emoji]')]
          .filter(element => visible(element) && [2, 3, 4, 5, 6].some(tone =>
            element.getAttribute('data-stringify-emoji') === `${code}::skin-tone-${tone}`));
        if (variants.length === 1) return { element: variants[0], emoji: `:${variants[0].getAttribute('data-stringify-emoji')}:` };
      });
      if (!choice || !click(choice.element) || !await wait(() => {
        const button = emojiButton(editor);
        return !!button && emojiCode(button) === choice.emoji;
      })) { closeEditor(editor); return fail('draft'); }
      appliedEmoji = choice.emoji;
    }
    const field = statusField(editor);
    if (!field || !setText(field, intended.status_text)) { closeEditor(editor); return fail('draft'); }
    const duration = await wait(() => durationButton(editor));
    if (!duration) { closeEditor(editor); return fail('draft'); }
    if (intended.status_expiration) {
      if (!await selectMidnight(editor, duration, intended.status_expiration)) { closeEditor(editor); return { kind: 'unsupported-expiration' }; }
    } else if (!noExpiration(label(duration))) {
      if (!click(duration)) { closeEditor(editor); return fail('draft'); }
      const unlimited = await wait(() => find(document, '[role="option"],[role="menuitem"]', element =>
        !!element.querySelector('[data-qa="no_expiration"]') || noExpiration(label(element))));
      if (!click(unlimited) || !await wait(() => noExpiration(label(durationButton(editor) ?? duration)))) {
        closeEditor(editor);
        return fail('draft');
      }
    }
    const save = await wait(() => find(editor, controls, element => /^Save$/i.test(label(element)) && !element.matches(':disabled')));
    if (!click(save)) { closeEditor(editor); return fail('submit'); }
  }

  if (!await wait(() => !dialog())) return fail('submit');
  // Slack can open the first readback from its old profile while the save propagates.
  // Retry the read once without resubmitting the profile or creating another schedule.
  for (let attempt = 0; attempt < 2; attempt++) {
    const verification = await openEditor();
    if (!verification) return fail('read');
    const actual = await wait(() => readDraft(verification));
    if (!closeEditor(verification)) return fail('close');
    if (actual?.kind === 'read' && same(actual.profile, { ...intended, status_emoji: appliedEmoji })) {
      return { kind: 'ok', profile: actual.profile };
    }
    if (!await wait(() => !dialog())) return fail('close');
  }
  return { kind: 'readback-mismatch' };
}
