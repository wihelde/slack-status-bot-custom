import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { slackWebPresencePage } from '../slackWebPresencePage';

const teamId = 'TBLOGGER';

function mockSlack(initial: 'auto' | 'away', options: {
  acknowledge?: boolean;
  hydrationDelay?: number;
  rollbackDelay?: number;
} = {}) {
  vi.stubGlobal('location', new URL(`https://app.slack.com/client/${teamId}/C123`));
  document.body.innerHTML = '<button aria-label="User: Local fixture"></button><div id="profile-menu"></div>';
  const profile = document.querySelector('button')!;
  const menu = document.getElementById('profile-menu')!;
  let presence = initial;
  const select = vi.fn();
  const showMenu = () => {
    menu.innerHTML = `<button role="menuitem">Set yourself as ${presence === 'away' ? 'active' : 'away'}</button>`;
    menu.querySelector('button')!.addEventListener('click', () => {
      select();
      const previous = presence;
      if (options.acknowledge !== false) presence = presence === 'away' ? 'auto' : 'away';
      menu.replaceChildren();
      if (options.rollbackDelay !== undefined) {
        setTimeout(() => {
          presence = previous;
          if (menu.childElementCount) showMenu();
        }, options.rollbackDelay);
      }
    });
  };
  profile.addEventListener('click', showMenu);
  const { hydrationDelay } = options;
  if (hydrationDelay !== undefined) {
    profile.addEventListener('click', () => {
      setTimeout(() => {
        presence = 'auto';
        if (menu.childElementCount) showMenu();
      }, hydrationDelay);
    }, { once: true });
  }
  return select;
}

// Evaluate the actual serialized entry point as the isolated renderer will.
const run: typeof slackWebPresencePage = new Function(`return (${slackWebPresencePage.toString()})`)();

async function observe(options: Parameters<typeof run>[0]) {
  const result = run({ observationMs: options.waitMs, ...options });
  await vi.runAllTimersAsync();
  return result;
}

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('Slack web workspace availability', () => {
  it('sets Online and confirms the changed availability through Slack’s reopened profile menu', async () => {
    const select = mockSlack('away');

    expect(await observe({ teamId, presence: 'auto', waitMs: 200, settleMs: 0 })).toEqual({ kind: 'ok', presence: 'auto' });
    expect(select).toHaveBeenCalledOnce();
  });
  it('sets Away once and treats a repeated Away action as already delivered', async () => {
    const select = mockSlack('auto');

    expect(await observe({ teamId, presence: 'away', waitMs: 200, settleMs: 0 })).toEqual({ kind: 'ok', presence: 'away' });
    expect(await observe({ teamId, presence: 'away', waitMs: 200, settleMs: 0 })).toEqual({ kind: 'ok', presence: 'away' });
    expect(select).toHaveBeenCalledOnce();
  });

  it('sets Away when the newly opened Slack menu initially shows stale Away and then loads Active', async () => {
    const select = mockSlack('away', { hydrationDelay: 225 });

    expect(await observe({ teamId, presence: 'away', waitMs: 650, settleMs: 45 })).toEqual({ kind: 'ok', presence: 'away' });
    expect(select).toHaveBeenCalledOnce();
  });

  it('rejects an optimistic Away update when Slack rolls it back to Active', async () => {
    const select = mockSlack('auto', { rollbackDelay: 120 });

    expect(await observe({ teamId, presence: 'away', waitMs: 650, settleMs: 45 })).toEqual({ kind: 'confirmed-mismatch' });
    expect(select).toHaveBeenCalledOnce();
  });

  it('reports a confirmed mismatch when the reopened menu still shows the previous availability', async () => {
    const select = mockSlack('auto', { acknowledge: false });

    expect(await observe({ teamId, presence: 'away', waitMs: 100, settleMs: 0 })).toEqual({ kind: 'confirmed-mismatch' });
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
