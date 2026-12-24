export type SlackWebPresence = 'auto' | 'away';

export type SlackWebPresenceResult =
  | { kind: 'ok'; presence: SlackWebPresence }
  | { kind: 'confirmed-mismatch' }
  | { kind: 'reauthentication-required' | 'workspace-mismatch' | 'unrecognized-ui' | 'unconfirmed' };

interface SlackWebPresenceRequest {
  teamId: string;
  presence?: SlackWebPresence;
  waitMs?: number;
  observationMs?: number;
  settleMs?: number;
}

/** Read or change workspace availability via Slack’s visible profile menu in an isolated renderer. */
export async function slackWebPresencePage({
  teamId,
  presence,
  waitMs = 8000,
  observationMs = 4000,
  settleMs = 1000,
}: SlackWebPresenceRequest): Promise<SlackWebPresenceResult> {
  const workspaceError = () => {
    const actual = /^\/client\/(T[A-Z0-9]+)(?:\/|$)/.exec(location.pathname)?.[1];
    if (location.origin !== 'https://app.slack.com' || !actual) return 'reauthentication-required' as const;
    if (actual !== teamId) return 'workspace-mismatch' as const;
  };
  const name = (element: HTMLElement) => (element.getAttribute('aria-label') || element.textContent || '').trim();
  const visible = (element: HTMLElement) => !element.closest('[hidden],[aria-hidden="true"]') &&
    (!element.checkVisibility || element.checkVisibility({ checkVisibilityCSS: true }));
  const find = (selector: string, match: (element: HTMLElement) => boolean) => {
    const matches = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(element => visible(element) && match(element));
    return matches.length === 1 ? matches[0] : undefined;
  };
  const profile = () => find('button,[role="button"]', element => /^User: /i.test(name(element)));
  const availability = () => find('[role="menuitem"]', element => /^Set yourself as (active|away)$/i.test(name(element)));
  // The menu offers the opposite of the current availability.
  const current = (item: HTMLElement): SlackWebPresence => /as active$/i.test(name(item)) ? 'away' : 'auto';
  const click = (element?: HTMLElement) => {
    if (!element || workspaceError() || element.matches(':disabled,[aria-disabled="true"]')) return false;
    element.click();
    return true;
  };
  const wait = async <T>(lookup: (finalSample: boolean) => T | undefined, timeoutMs = waitMs): Promise<T | undefined> => {
    const deadline = performance.now() + timeoutMs;
    do {
      if (workspaceError()) return;
      const remaining = deadline - performance.now();
      const result = lookup(remaining <= 0);
      if (result !== undefined || remaining <= 0) return result;
      await new Promise(resolve => setTimeout(resolve, Math.min(65, remaining)));
    } while (true);
  };

  /** Observe the whole window so a stale initial value or a delayed rollback can invalidate it. */
  const observeAvailability = (lookup: () => HTMLElement | undefined) => {
    let lastObserved: SlackWebPresence | undefined;
    let observedSince = performance.now();
    return wait(finalSample => {
      const item = lookup();
      const observed = item && current(item);
      const now = performance.now();
      if (observed !== lastObserved) {
        lastObserved = observed;
        observedSince = now;
      }
      if (finalSample && now - observedSince >= settleMs) return item;
    }, observationMs);
  };

  const failure = workspaceError();
  if (failure) return { kind: failure };

  if (!availability() && !click(await wait(profile))) {
    return { kind: workspaceError() ?? 'unrecognized-ui' };
  }
  if (!await wait(availability)) return { kind: workspaceError() ?? 'unrecognized-ui' };
  const item = await observeAvailability(availability);
  if (!item) return { kind: workspaceError() ?? 'unconfirmed' };
  const observed = current(item);
  if (!presence || presence === observed) return { kind: 'ok', presence: observed };
  if (!click(item)) return { kind: workspaceError() ?? 'unconfirmed' };

  let reopened = false;
  const verified = await observeAvailability(() => {
    const updated = availability();
    if (!updated && !reopened) reopened = click(profile());
    return updated;
  });
  if (!verified) return { kind: workspaceError() ?? 'unconfirmed' };
  return current(verified) === presence ? { kind: 'ok', presence } : { kind: 'confirmed-mismatch' };
}
