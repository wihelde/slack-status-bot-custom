export type SlackWebDndRequest = { teamId: string; waitMs?: number } & (
  | { operation: 'read' }
  | { operation: 'disable'; expectedPauseEnd?: string }
  | { operation: 'enable'; until: number }
);

export type SlackWebDndResult =
  | { kind: 'ok'; enabled: boolean; pauseEnd?: string }
  | { kind: 'skipped'; stage: 'pause-changed' }
  | { kind: 'workspace-mismatch' | 'reauthentication-required' | 'invalid-deadline' | 'unsupported-deadline' }
  | { kind: 'unrecognized-ui'; stage: string };

/** Runs in an isolated renderer world and uses Slack's notification controls. */
export async function slackWebDndPage(request: SlackWebDndRequest): Promise<SlackWebDndResult> {
  const activeTeam = () => /^\/client\/(T[A-Z0-9]+)(?:\/|$)/.exec(location.pathname)?.[1];
  if (location.origin !== 'https://app.slack.com' || !activeTeam()) return { kind: 'reauthentication-required' };
  if (activeTeam() !== request.teamId) return { kind: 'workspace-mismatch' };
  const deadline = request.operation === 'enable' ? new Date(Math.ceil(request.until / 60_000) * 60_000) : undefined;
  if (request.operation === 'enable') {
    if (!deadline || !Number.isFinite(deadline.valueOf()) || request.until <= Date.now()) return { kind: 'invalid-deadline' };
    // Slack's custom pause editor offers only half-hour time slots.
    if (deadline.getMinutes() % 30 !== 0) return { kind: 'unsupported-deadline' };
  }
  const ready = () => location.origin === 'https://app.slack.com' && activeTeam() === request.teamId;
  const wait = async <T>(find: () => T | undefined) => {
    const deadline = performance.now() + (request.waitMs ?? 8000);
    do {
      if (!ready()) return;
      const found = find();
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (performance.now() < deadline);
  };
  const visible = (element: HTMLElement) => !element.closest('[hidden],[aria-hidden="true"]') &&
    getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden';
  const name = (element: HTMLElement) => (element.getAttribute('aria-label') || element.innerText || element.textContent || '').trim();
  const find = (selector: string, matches: (element: HTMLElement) => boolean) =>
    Array.from(document.querySelectorAll<HTMLElement>(selector)).find(element => visible(element) && matches(element));
  const menuItem = (label: RegExp) => find('[role="menuitem"],[role="menuitemradio"]', element => label.test(name(element)));
  const click = (element?: HTMLElement | null) => {
    if (!element || !ready() || element.matches(':disabled,[aria-disabled="true"]')) return false;
    element.click();
    return true;
  };
  const error = (stage: string): SlackWebDndResult => {
    if (location.origin !== 'https://app.slack.com' || !activeTeam()) return { kind: 'reauthentication-required' };
    return ready() ? { kind: 'unrecognized-ui', stage } : { kind: 'workspace-mismatch' };
  };
  const resume = () => find('[role="menuitem"],[role="menuitemradio"]', element => {
    const label = name(element);
    // Slack appends the currently scheduled end time on a separate line.
    return /^Resume notifications$/i.test(label) ||
      (element.getAttribute('data-qa') === 'menu_item_button' &&
        /^Resume notifications[ \t]*\r?\n[ \t]*Paused until[ \t]+\S[^\r\n]*$/i.test(label));
  });
  const custom = () => find('[role="menuitem"][data-qa="snooze_btn_custom"]', () => true) || menuItem(/^Custom(?:…|\.\.\.)?$/i);
  const readMenu = () => {
    const paused = resume();
    if (paused) {
      const label = (paused.innerText || paused.textContent || name(paused)).trim();
      const pauseEnd = /\r?\n[ \t]*Paused until[ \t]+([^\r\n]+)$/i.exec(label)?.[1].trim();
      return { enabled: true, ...(pauseEnd && { pauseEnd }) };
    }
    return custom() ? { enabled: false } : undefined;
  };
  async function openNotifications() {
    if (readMenu()) return readMenu();
    const profile = await wait(() => find('button,[role="button"]', element => /^User: /i.test(name(element))));
    if (!profile) return;
    let notifications = menuItem(/^Notifications(?:\s|$)/i);
    if (!notifications && click(profile)) notifications = await wait(() => menuItem(/^Notifications(?:\s|$)/i));
    if (!notifications || !ready()) return;
    notifications.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    if (typeof PointerEvent !== 'undefined') {
      notifications.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    }
    return wait(readMenu);
  }

  async function verify(enabled: boolean) {
    // Slack may leave the old menu open while it submits the change, then dismiss it.
    const result = await wait(() => {
      const current = readMenu();
      return !current || current.enabled === enabled ? { current } : undefined;
    });
    if (!result) return false;
    if (!result.current && !(await openNotifications())) return false;
    return !!await wait(() => readMenu()?.enabled === enabled || undefined);
  }

  const before = await openNotifications();
  if (!before) return error('notifications-menu');
  if (request.operation === 'read') return { kind: 'ok', ...before };
  if (request.operation === 'disable') {
    if (!before.enabled) return { kind: 'ok', enabled: false };
    if (request.expectedPauseEnd && before.pauseEnd !== request.expectedPauseEnd) {
      return { kind: 'skipped', stage: 'pause-changed' };
    }
    if (!click(resume())) return error('resume');
    return await verify(false) ? { kind: 'ok', enabled: false } : error('verify-resume');
  }
  if (request.operation !== 'enable' || !deadline || !click(custom())) return error('open-custom-pause');
  const dialog = await wait(() => find('[role="dialog"]', element => /^Pause notifications until/i.test(name(element))));
  if (!dialog) return error('custom-pause-dialog');
  const dateButton = () => dialog.querySelector<HTMLElement>('#dnd_dialog_date_button');
  const dateLabel = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).format(deadline);
  const normalizeDate = (value: string) => value.replace(/^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s*/i, '')
    .replace(/(\d)(?:st|nd|rd|th)\b/g, '$1').replace(/,?\s+/g, ' ').toLowerCase();
  const sameDate = (value: string) => normalizeDate(value) === normalizeDate(dateLabel);
  const selectedDate = await wait(() => dateButton() ?? undefined);
  if (!selectedDate) return error('pause-date');
  if (!sameDate(selectedDate.textContent ?? '')) {
    if (!click(selectedDate)) return error('open-pause-calendar');
    const calendarDay = () => find('button[aria-label]', element => sameDate(name(element)) && !element.matches(':disabled,[aria-disabled="true"]'));
    // Meeting DND spans one day. The next date can belong to the following calendar month.
    const nextMonth = () => find('button[data-qa="cal_header_next_month_btn"]', () => true);
    if (!await wait(() => calendarDay() || nextMonth())) return error('pause-calendar-day');
    if (!calendarDay() && !click(nextMonth())) return error('pause-calendar-day');
    if (!click(await wait(calendarDay))) return error('pause-calendar-day');
    if (!await wait(() => sameDate(dateButton()?.textContent ?? '') || undefined)) return error('verify-pause-date');
  }
  const timeLabel = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }).format(deadline);
  const comparableTime = (value: string) => value.replace(/\s/g, '').toLowerCase();
  const sameTime = (value: string) => comparableTime(value) === comparableTime(timeLabel);
  const select = dialog.querySelector<HTMLElement>('#dnd_dialog_time_select');
  const time = select?.querySelector<HTMLInputElement>('input[data-qa="select_input"]');
  if (!time || !ready()) return error('pause-time');
  const chosenTime = () => select?.querySelector<HTMLElement>('[data-qa="select_selected_option"]')?.textContent ?? '';
  if (!sameTime(chosenTime())) {
    time.focus();
    if (!click(time)) return error('open-pause-time');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(time, timeLabel);
    time.dispatchEvent(new Event('input', { bubbles: true }));
    const timeOption = await wait(() => find('[role="option"][id^="dnd_dialog_time_select_"]', element => sameTime(name(element))));
    if (!click(timeOption)) return error('pause-time-choice');
    if (!await wait(() => sameTime(chosenTime()) || undefined)) return error('verify-pause-time');
  }
  if (!sameDate(dateButton()?.textContent ?? '')) return error('verify-pause-date');
  if (request.until <= Date.now()) return { kind: 'invalid-deadline' };
  const save = dialog.querySelector<HTMLElement>('button[data-qa="dialog_go"]');
  if (!click(save)) return error('save-pause');
  if (!await wait(() => !dialog.isConnected || undefined)) return error('submit-pause');
  return await verify(true) ? { kind: 'ok', enabled: true } : error('verify-pause');
}
