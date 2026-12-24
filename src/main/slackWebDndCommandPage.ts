export interface SlackWebDndCommandRequest {
  teamId: string;
  conversationId: string;
  minutes: number;
  waitMs?: number;
}

export type SlackWebDndCommandResult =
  | { kind: 'ok'; enabled: true; pauseEnd: string }
  | { kind: 'skipped'; stage: 'existing-draft' | 'existing-pause' }
  | { kind: 'reauthentication-required' | 'workspace-mismatch' }
  | { kind: 'unrecognized-ui'; stage: string };

/** Runs in an isolated renderer world, only in the configured user's own Slack DM. */
export async function slackWebDndCommandPage({
  teamId, conversationId, minutes, waitMs = 8000,
}: SlackWebDndCommandRequest): Promise<SlackWebDndCommandResult> {
  const signedIn = () => location.origin === 'https://app.slack.com' && /^\/client\/T[A-Z0-9]+(?:\/|$)/.test(location.pathname);
  const target = () => signedIn() && location.pathname === `/client/${teamId}/${conversationId}`;
  const failure = (stage: string): SlackWebDndCommandResult => !signedIn() ? { kind: 'reauthentication-required' }
    : !target() ? { kind: 'workspace-mismatch' } : { kind: 'unrecognized-ui', stage };
  if (!target() || !/^T[A-Z0-9]+$/.test(teamId) || !/^D[A-Z0-9]+$/.test(conversationId)) return failure('conversation');
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440) return failure('duration');

  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  async function wait<T>(find: () => T | undefined): Promise<T | undefined> {
    const deadline = performance.now() + waitMs;
    do {
      if (!target()) return;
      const found = find();
      if (found) return found;
      if (performance.now() >= deadline) return;
      await delay(50);
    } while (true);
  }
  const visible = (el: HTMLElement) => !el.closest('[hidden],[aria-hidden="true"]') &&
    (!el.checkVisibility || el.checkVisibility({ checkVisibilityCSS: true }));
  const text = (el: HTMLElement) => (el.innerText ?? el.textContent ?? '').replace(/[\u200b\u200c\u200d\u2060\ufeff]/g, '').trim();
  const name = (el: HTMLElement) => (el.getAttribute('aria-label') || text(el)).trim();
  const elements = (selector: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLElement>(selector)].filter(visible);
  const only = (items: HTMLElement[]) => items.length === 1 ? items[0] : undefined;
  const profile = () => only(elements('button[aria-label^="User: "]'));
  const header = () => only(elements('strong[data-qa="member_name"]').filter(el =>
    !!el.querySelector('[data-qa="member_name__you"]') && /\(you\)$/i.test(name(el))));
  const workspaceIsSelf = () => {
    if (!target()) return false;
    const user = profile();
    const member = header();
    return !!user && !!member && name(user).slice(6).trim().toLowerCase() ===
      name(member).replace(/\s*\(you\)$/i, '').toLowerCase();
  };
  const composer = () => only(elements('[data-qa="texty_input"][contenteditable="true"][role="textbox"]'));
  const notificationItem = () => only(elements('button[role="menuitem"][data-qa="menu_item_button"]').filter(el =>
    /^Notifications(?:\s|$)/i.test(name(el)) || /^Notifications(?:\s|$)/i.test(text(el))));
  const pauseEnd = () => elements('[role="menuitem"][data-qa="menu_item_button"]')
    .map(el => /^Resume notifications[ \t]*\r?\n[ \t]*Paused until[ \t]+([^\r\n]+)$/i.exec(text(el))?.[1])
    .find(value => value?.trim())?.trim();
  const hover = (el: HTMLElement) => {
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    if (typeof PointerEvent !== 'undefined') el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
  };
  const editor = await wait(() => workspaceIsSelf() ? composer() : undefined);
  if (!editor) return failure('self-conversation');
  const user = profile();
  if (!user || !workspaceIsSelf()) return failure('self-conversation');
  if (text(editor)) return { kind: 'skipped', stage: 'existing-draft' };

  // Do not replace a pause that was already active before the meeting.
  if (!notificationItem()) user.click();
  const before = await wait(notificationItem);
  if (!before) return failure('notifications-not-on');
  if (!/^Notifications\s+On$/i.test(text(before))) {
    hover(before);
    if (await wait(pauseEnd) && workspaceIsSelf()) return { kind: 'skipped', stage: 'existing-pause' };
    return failure('notifications-not-on');
  }
  if (!workspaceIsSelf() || composer() !== editor) return failure('composer-changed');
  if (text(editor)) return { kind: 'skipped', stage: 'existing-draft' };
  user.click();

  const prefix = '/dnd';
  const command = `${prefix} for ${minutes} minutes`;
  let authored = '';
  const unchanged = () => workspaceIsSelf() && composer() === editor && text(editor) === authored;
  const selection = (atEnd: boolean) => {
    editor.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(editor);
    if (atEnd) range.collapse(false);
    const selected = document.getSelection();
    selected?.removeAllRanges();
    selected?.addRange(range);
  };
  const plainEcho = () => elements('[data-qa="message_content"],.c-message_kit__text').some(el => text(el) === command);
  try {
    if (!unchanged() || plainEcho()) return failure('composer-changed');
    selection(false);
    for (const [key, code] of [['/', 'Slash'], ['d', 'KeyD'], ['n', 'KeyN'], ['d', 'KeyD']]) {
      if (!unchanged()) return failure('draft-input');
      editor.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }));
      document.execCommand('insertText', false, key);
      authored += key;
      editor.dispatchEvent(new KeyboardEvent('keyup', { key, code, bubbles: true }));
    }
    const builtin = await wait(() => {
      const list = only(elements('[data-qa="texty_autocomplete_menu"] [role="listbox"]'));
      const item = list && only(elements('[role="option"][data-qa="tab_complete_ui_item"]', list));
      return item?.getAttribute('aria-label') === 'Pause all your notifications, Slack' ? item : undefined;
    });
    if (!builtin || !unchanged()) return failure('builtin-unverified');

    // Selecting the suggestion opens a different Slack action. Keep the known slash command in the composer.
    selection(true);
    const separator = /\s$/.test(editor.innerText ?? editor.textContent ?? '') ? '' : ' ';
    document.execCommand('insertText', false, `${separator}for ${minutes} minutes`);
    authored = command;
    const send = await wait(() => only(elements('button[data-qa="texty_send_button"]').filter(el =>
      !el.matches(':disabled,[aria-disabled="true"]') && /^Send (?:now|message)$/i.test(name(el)))));
    if (!send || !unchanged() || plainEcho()) return failure('submit-unverified');
    send.click();
    if (!await wait(() => workspaceIsSelf() && composer() === editor && !text(editor) || undefined) || plainEcho()) return failure('submit-unverified');

    if (!notificationItem()) profile()?.click();
    const after = await wait(notificationItem);
    if (!after) return failure(plainEcho() ? 'submit-unverified' : 'pause-unverified');
    hover(after);
    const confirmed = await wait(() => workspaceIsSelf() ? pauseEnd() : undefined);
    if (plainEcho()) return failure('submit-unverified');
    return confirmed ? { kind: 'ok', enabled: true, pauseEnd: confirmed } : failure('pause-unverified');
  } finally {
    // Never delete a different draft, even if the workspace changed during automation.
    if (authored && unchanged()) {
      selection(false);
      document.execCommand('delete');
    }
  }
}
