/** Continue through Slack's public workspace chooser or desktop-app handoff. */
export async function continueInSlackBrowser(host: string) {
  if (location.origin === 'https://app.slack.com' && /^\/workspace-signin\/?$/.test(location.pathname)) {
    const input = document.querySelector<HTMLInputElement>('input[data-qa="signin_domain_input"]');
    const submit = document.querySelector<HTMLButtonElement>('button[data-qa="submit_team_domain_button"]');
    const name = host.slice(0, -'.slack.com'.length);
    if (!input?.checkVisibility() || !submit?.checkVisibility() || !input.form || input.form !== submit.form ||
        (input.value.trim() && input.value.trim().toLowerCase() !== name)) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 50));
    if (!input.isConnected || input.value !== name || submit.disabled) return false;
    submit.click();
    return true;
  }
  if (location.protocol !== 'https:' || location.hostname !== host) return false;
  const link = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].find(item =>
    item.checkVisibility() && /^(?:use slack in your browser|slack im browser verwenden|slack in deinem browser verwenden)$/i
      .test(item.textContent?.trim() ?? '') &&
    new URL(item.href).hostname === host && new URL(item.href).protocol === 'https:');
  if (!link) return false;
  link.click();
  return true;
}

/** Use the own-account label and Slack's self-conversation marker before targeting a DM. */
export async function findSlackSelfConversation({ teamId }: { teamId: string }) {
  const valid = () => location.origin === 'https://app.slack.com' && location.pathname.split('/')[2] === teamId;
  const visible = (el: HTMLElement) => el.checkVisibility() && !el.closest('[aria-hidden="true"]');
  const wait = async <T>(read: () => T | undefined): Promise<T | undefined> => {
    const until = Date.now() + 5_000;
    do {
      if (!valid()) return;
      const result = read();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 75));
    } while (Date.now() < until);
  };
  const rendered = <T extends HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)].filter(visible);
  const ownName = await wait(() => rendered('button[aria-label^="User: "]')[0]?.getAttribute('aria-label')?.slice(6).trim().toLowerCase());
  if (!ownName) return { kind: 'unrecognized-ui', stage: 'self-profile' };
  const ownLabel = (el: HTMLElement) => [el.textContent, el.getAttribute('aria-label'), el.getAttribute('title')].some(value =>
    !!value && /\(you\)\s*$/i.test(value) && value.replace(/\s*\(you\)\s*$/i, '').trim().toLowerCase() === ownName);
  const readRoute = () => {
    const id = location.pathname.split('/')[3];
    return /^D[A-Z0-9]+$/.test(id ?? '') &&
      rendered('strong[data-qa="member_name"]').some(el => el.querySelector('[data-qa="member_name__you"]') && ownLabel(el))
      ? id : undefined;
  };
  if (readRoute()) return { kind: 'ok', conversationId: readRoute() };
  const readSelfItem = () => {
    const ids = new Set(rendered('[data-qa="channel_sidebar_name_you"]').flatMap(marker => {
      const row = marker.closest<HTMLElement>('[data-qa="channel-sidebar-channel"], [data-qa="dms_channel"]');
      const key = row?.closest('[data-item-key]')?.getAttribute('data-item-key');
      return key && /^D[A-Z0-9]+$/.test(key) ? [key] : [];
    }));
    return ids.size === 1 ? [...ids][0] : undefined;
  };
  let conversationId = readSelfItem();
  if (!conversationId) {
    rendered('[data-qa="tab_rail_dms_button"]')[0]?.click();
    conversationId = await wait(readSelfItem);
  }
  return conversationId ? { kind: 'ok', conversationId } : { kind: 'unrecognized-ui', stage: 'self-conversation' };
}
