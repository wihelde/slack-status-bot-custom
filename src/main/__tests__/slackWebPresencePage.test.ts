import { afterEach, describe, expect, it, vi } from 'vitest';
import { slackWebPresencePage } from '../slackWebPresencePage';

const teamId = 'TBLOGGER';

function mockSlack(initial: 'auto' | 'away', acknowledge = true) {
  vi.stubGlobal('location', new URL(`https://app.slack.com/client/${teamId}/C123`));
  document.body.innerHTML = '<button aria-label="User: Local fixture"></button><div id="profile-menu"></div>';
  const profile = document.querySelector('button')!;
  const menu = document.getElementById('profile-menu')!;
  let presence = initial;
  const select = vi.fn();
  profile.addEventListener('click', () => {
    menu.innerHTML = `<button role="menuitem">Set yourself as ${presence === 'away' ? 'active' : 'away'}</button>`;
    menu.querySelector('button')!.addEventListener('click', () => {
      select();
      if (acknowledge) presence = presence === 'away' ? 'auto' : 'away';
      menu.replaceChildren();
    });
  });
  return select;
}

// Evaluate the actual serialized entry point as the isolated renderer will.
const run: typeof slackWebPresencePage = new Function(`return (${slackWebPresencePage.toString()})`)();

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('Slack web workspace availability', () => {
  it('sets Online and confirms the changed availability through Slack’s reopened profile menu', async () => {
    const select = mockSlack('away');

    expect(await run({ teamId, presence: 'auto', waitMs: 200 })).toEqual({ kind: 'ok', presence: 'auto' });
    expect(select).toHaveBeenCalledOnce();
  });
  it('sets Away once and treats a repeated Away action as already delivered', async () => {
    const select = mockSlack('auto');

    expect(await run({ teamId, presence: 'away', waitMs: 200 })).toEqual({ kind: 'ok', presence: 'away' });
    expect(await run({ teamId, presence: 'away', waitMs: 200 })).toEqual({ kind: 'ok', presence: 'away' });
    expect(select).toHaveBeenCalledOnce();
  });

  it('reports an unconfirmed update when the reopened menu still shows the previous availability', async () => {
    const select = mockSlack('auto', false);

    expect(await run({ teamId, presence: 'away', waitMs: 100 })).toEqual({ kind: 'unconfirmed' });
    expect(select).toHaveBeenCalledOnce();
  });

  it('does not open a profile menu in a different workspace or when signed out', async () => {
    mockSlack('auto');
    const profile = document.querySelector('button')!;
    const open = vi.fn();
    profile.addEventListener('click', open);
    vi.stubGlobal('location', new URL('https://app.slack.com/client/TOTHER'));
    expect(await run({ teamId, presence: 'away' })).toEqual({ kind: 'workspace-mismatch' });
    vi.stubGlobal('location', new URL('https://slack.com/signin'));
    expect(await run({ teamId, presence: 'away' })).toEqual({ kind: 'reauthentication-required' });
    expect(open).not.toHaveBeenCalled();
  });
});
