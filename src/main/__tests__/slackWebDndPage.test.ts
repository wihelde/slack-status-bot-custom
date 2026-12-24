import { afterEach, expect, it, vi } from 'vitest';
import { slackWebDndPage } from '../slackWebDndPage';

const teamId = 'TWORK';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('leaves notifications untouched when the Slack web session is on a different workspace', async () => {
  vi.stubGlobal('location', new URL('https://app.slack.com/client/TOTHER'));
  document.body.innerHTML = '<button aria-label="User: Local user"></button>';
  const profile = document.querySelector('button')!;
  const onClick = vi.fn();
  profile.addEventListener('click', onClick);

  await expect(slackWebDndPage({ teamId, operation: 'disable', waitMs: 20 }))
    .resolves.toEqual({ kind: 'workspace-mismatch' });
  expect(onClick).not.toHaveBeenCalled();
});

function renderWorkspace(paused: boolean, delayMs = 0, pauseDeadline?: string) {
  vi.stubGlobal('location', new URL(`https://app.slack.com/client/${teamId}`));
  document.body.innerHTML = '<button aria-label="User: Local user"></button>';
  const profile = document.querySelector('button')!;
  let isPaused = paused;
  const onResume = vi.fn();
  const onPause = vi.fn();
  function openMenu() {
    document.querySelector('[role=menu]')?.remove();
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.innerHTML = '<button role="menuitem" aria-haspopup="menu">Notifications</button>';
    function openNotifications() {
      if (menu.querySelector('[aria-label="Notification options"]')) return;
      menu.insertAdjacentHTML('beforeend', `<div role="menu" aria-label="Notification options">
        ${isPaused ? `<button role="menuitem" aria-label="Resume notifications" data-qa="menu_item_button">Resume notifications${pauseDeadline ? `\n<span>Paused until ${pauseDeadline}</span>` : ''}</button>` : ''}
        <button role="menuitem" data-qa="snooze_btn_custom">Custom…</button>
      </div>`);
      menu.querySelector('[aria-label="Notification options"]')!.addEventListener('click', event => {
        const label = (event.target as HTMLElement).closest('button')?.textContent?.split('\n')[0];
        switch (label) {
          case 'Resume notifications':
            onResume();
            const resume = () => { isPaused = false; menu.remove(); };
            if (delayMs) setTimeout(resume, delayMs);
            else resume();
            break;
          case 'Custom…':
            menu.remove();
            openCustomEditor();
            break;
        }
      });
    }
    menu.querySelector('button')!.addEventListener('mouseover', openNotifications);
    document.body.append(menu);
  }
  function openCustomEditor() {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', 'Pause notifications until…');
    dialog.innerHTML = `
      <button id="dnd_dialog_date_button">December 23rd, 2026</button>
      <div id="dnd_dialog_time_select"><input data-qa="select_input" aria-label="Filter for option list" /></div>
      <button data-qa="dialog_go" aria-label="Pause Notifications">Pause Notifications</button>
    `;
    dialog.querySelector('#dnd_dialog_date_button')!.addEventListener('click', () => {
      dialog.insertAdjacentHTML('beforeend', '<button aria-label="December 24, 2026">24</button>');
      dialog.querySelector('[aria-label="December 24, 2026"]')!.addEventListener('click', () => {
        dialog.querySelector('#dnd_dialog_date_button')!.textContent = 'December 24th, 2026';
        dialog.querySelector('[aria-label="December 24, 2026"]')!.remove();
      });
    });
    const time = dialog.querySelector('input')!;
    let confirmedTime: string | undefined;
    time.addEventListener('input', () => {
      dialog.querySelector('[role=option]')?.remove();
      dialog.insertAdjacentHTML('beforeend', '<div role="option" id="dnd_dialog_time_select_15:30">3:30 PM</div>');
      dialog.querySelector('[role=option]')!.addEventListener('click', () => {
        if (time.value === '3:30 PM') {
          confirmedTime = time.value;
          time.parentElement!.insertAdjacentHTML('beforeend', '<div data-qa="select_selected_option">3:30 PM</div>');
        }
        dialog.querySelector('[role=option]')!.remove();
      });
    });
    dialog.querySelector('[data-qa=dialog_go]')!.addEventListener('click', () => {
      onPause({ date: dialog.querySelector('#dnd_dialog_date_button')!.textContent, confirmedTime });
      if (confirmedTime) isPaused = true;
      dialog.remove();
    });
    document.body.append(dialog);
  }
  profile.addEventListener('click', openMenu);
  return { onResume, onPause };
}

it('resumes paused notifications and verifies that the Pause control is back', async () => {
  const { onResume } = renderWorkspace(true);

  await expect(slackWebDndPage({ teamId, operation: 'disable', waitMs: 20 }))
    .resolves.toEqual({ kind: 'ok', enabled: false });
  expect(onResume).toHaveBeenCalledOnce();
});

it('does not open Slack controls for a retry whose original pause already expired', async () => {
  vi.stubGlobal('location', new URL(`https://app.slack.com/client/${teamId}`));
  document.body.innerHTML = '<button aria-label="User: Local user"></button>';
  const onClick = vi.fn();
  document.querySelector('button')!.addEventListener('click', onClick);

  await expect(slackWebDndPage({ teamId, operation: 'enable', until: Date.now() - 1, waitMs: 20 }))
    .resolves.toEqual({ kind: 'invalid-deadline' });
  expect(onClick).not.toHaveBeenCalled();
});


it('pauses until the requested next-day deadline and verifies notifications are paused', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 11, 23, 16, 0).valueOf());
  const { onPause } = renderWorkspace(false);
  // The 24-hour intent was originally set at 15:29:25 and is retried at 16:00.
  const until = new Date(2026, 11, 24, 15, 29, 25).valueOf();

  await expect(slackWebDndPage({ teamId, operation: 'enable', until, waitMs: 20 }))
    .resolves.toEqual({ kind: 'ok', enabled: true });
  expect(onPause).toHaveBeenCalledWith({ date: 'December 24th, 2026', confirmedTime: '3:30 PM' });
});


it('does not save a pause if the web control cannot represent the original deadline', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 11, 23, 16, 0).valueOf());
  const { onPause } = renderWorkspace(false);
  const until = new Date(2026, 11, 24, 15, 43).valueOf();

  await expect(slackWebDndPage({ teamId, operation: 'enable', until, waitMs: 20 }))
    .resolves.toEqual({ kind: 'unsupported-deadline' });
  expect(onPause).not.toHaveBeenCalled();
});


it('waits for Slack to confirm a resume that completes asynchronously', async () => {
  const { onResume } = renderWorkspace(true, 5);

  await expect(slackWebDndPage({ teamId, operation: 'disable', waitMs: 200 }))
    .resolves.toEqual({ kind: 'ok', enabled: false });
  expect(onResume).toHaveBeenCalledOnce();
});

it('sees and resumes a pause whose menu item includes its deadline', async () => {
  const { onResume } = renderWorkspace(true, 0, '4:09 PM');

  await expect(slackWebDndPage({ teamId, operation: 'read', waitMs: 200 }))
    .resolves.toEqual({ kind: 'ok', enabled: true, pauseEnd: '4:09 PM' });
  await expect(slackWebDndPage({ teamId, operation: 'disable', expectedPauseEnd: '4:09 PM', waitMs: 200 }))
    .resolves.toEqual({ kind: 'ok', enabled: false });
  expect(onResume).toHaveBeenCalledOnce();
});

it('preserves a pause whose deadline no longer matches the bot’s last confirmed pause', async () => {
  const { onResume } = renderWorkspace(true, 0, '5:09 PM');

  await expect(slackWebDndPage({ teamId, operation: 'disable', expectedPauseEnd: '4:09 PM', waitMs: 20 }))
    .resolves.toEqual({ kind: 'skipped', stage: 'pause-changed' });
  expect(onResume).not.toHaveBeenCalled();
});
