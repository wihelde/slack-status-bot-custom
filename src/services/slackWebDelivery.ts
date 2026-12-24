import { randomUUID } from 'node:crypto';
import { STATUS_MESSAGES } from '../config/statusConfig';
import type { WorkspaceConnectionIssue, WorkspaceStatusSnapshot } from '../contracts/appSnapshot';
import type { SlackProfile } from './slack';
import { logger } from '../utils/logger';
import { baseSlackEmoji } from './statusDomain/constants';

export type SlackWebResult<T = undefined> =
  | { kind: 'ok'; teamId: string; value: T }
  | { kind: WorkspaceConnectionIssue | 'concurrent-status-change' };

export type SlackWebDnd = ({ kind: 'enable'; minutes: number } | { kind: 'disable' }) & { scope?: 'meeting' };

export interface SlackWebWorkspaceTransport {
  readProfile(): Promise<SlackWebResult<SlackProfile>>;
  /** Compare the current profile with expected immediately before submitting the form. */
  setProfile(target: SlackProfile, expected: SlackProfile): Promise<SlackWebResult<SlackProfile | undefined>>;
  setPresence(presence: 'auto' | 'away'): Promise<SlackWebResult>;
  setDnd(action: SlackWebDnd): Promise<SlackWebResult<'skipped' | undefined>>;
}

export interface SlackWebWorkspace extends Pick<WorkspaceStatusSnapshot, 'teamName' | 'userName'> {
  teamId: string;
  transport: SlackWebWorkspaceTransport;
}

type Delivery = keyof WorkspaceStatusSnapshot['delivery'];
type DeliveryResult = 'delivered' | 'failed' | 'skipped';
type WebOperation =
  | { kind: 'profile'; profile: SlackProfile }
  | { kind: 'presence'; presence: 'auto' | 'away' }
  | { kind: 'dnd'; action: SlackWebDnd };

type Entry = {
  connection: SlackWebWorkspace;
  reference: string;
  delivery: WorkspaceStatusSnapshot['delivery'];
  issue?: WorkspaceConnectionIssue;
  queue: Promise<unknown>;
};

interface SlackWebDeliveryOptions {
  workspaces: SlackWebWorkspace[];
  canChangeProfile(profile: SlackProfile): boolean;
  onReauthenticationRequired?: (teamId: string) => void;
  onConnectionIssueChanged?: (teamId: string, issue?: WorkspaceConnectionIssue) => void;
  onResult(reference: string, operation: Delivery, result: DeliveryResult): void;
}

const sameProfile = (actual: SlackProfile, expected: SlackProfile) =>
  actual.status_emoji === expected.status_emoji && actual.status_text === expected.status_text &&
  (actual.status_expiration ?? 0) === (expected.status_expiration ?? 0) &&
  actual.status_expiration_preset === expected.status_expiration_preset;

const matchesWebIntent = (actual: SlackProfile, intended: SlackProfile) =>
  sameProfile(actual, intended) ||
  sameProfile({ ...actual, status_emoji: baseSlackEmoji(actual.status_emoji) }, intended);

/** Use the first minute of the return day because Slack's web picker has no seconds. */
function webProfile(profile: SlackProfile): SlackProfile {
  if (profile.status_emoji !== STATUS_MESSAGES.HOLIDAY_EMOJI || !profile.status_expiration) return profile;
  const end = new Date(profile.status_expiration * 1000);
  if (end.getHours() !== 23 || end.getMinutes() !== 59 || end.getSeconds() !== 59) return profile;
  return { ...profile, status_expiration: profile.status_expiration + 1 };
}

/** Owns web connection health and delivery without adding web updates to the API retry queue. */
export class SlackWebDelivery {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly options: SlackWebDeliveryOptions) {
    this.reconfigure(options.workspaces);
  }

  reconfigure(workspaces: SlackWebWorkspace[]): void {
    const previous = new Map(this.entries);
    const ids = new Set(workspaces.map(workspace => workspace.teamId));
    if (ids.has('') || ids.size !== workspaces.length) throw new Error('Duplicate or missing web workspace identity');
    this.entries.clear();
    for (const connection of workspaces) {
      const entry = previous.get(connection.teamId);
      this.entries.set(connection.teamId, entry?.connection === connection ? entry :
        { connection, reference: randomUUID(), delivery: {}, queue: Promise.resolve() });
    }
  }

  get references(): string[] { return [...this.entries.values()].map(entry => entry.reference); }

  async referenceProfile(): Promise<SlackProfile | null> {
    for (const entry of this.entries.values()) {
      const profile = await this.enqueue(entry, () => this.read(entry));
      if (profile) return profile;
    }
    return null;
  }

  async observe(): Promise<WorkspaceStatusSnapshot[]> {
    return Promise.all([...this.entries.values()].map(entry => this.enqueue<WorkspaceStatusSnapshot>(entry, async () => {
      const profile = await this.read(entry);
      const { teamId, teamName, userName } = entry.connection;
      return { teamId, teamName, userName, profile, health: profile ? 'reachable' : 'unavailable',
        delivery: { ...entry.delivery }, ...(entry.issue && { connectionIssue: entry.issue }) };
    })));
  }

  async deliver(operation: WebOperation, manual: boolean, teamId?: string): Promise<boolean> {
    const selected = teamId ? [this.entries.get(teamId)].filter((entry): entry is Entry => !!entry) : [...this.entries.values()];
    const results = await Promise.all(selected.map(entry => this.enqueue(entry, async () => {
      const outcome = await this.apply(entry, operation, manual);
      if (outcome === 'skipped') {
        entry.delivery.dnd = 'skipped';
        this.options.onResult(entry.reference, 'dnd', 'skipped');
        return true;
      }
      const result = outcome ? 'delivered' : 'failed';
      entry.delivery[operation.kind] = result;
      this.options.onResult(entry.reference, operation.kind, result);
      return outcome;
    })));
    return selected.length > 0 && results.every(Boolean);
  }

  async resume(teamId: string, holiday?: SlackProfile): Promise<boolean> {
    const entry = this.entries.get(teamId);
    if (!entry) return false;
    return this.enqueue(entry, async () => {
      const current = await this.read(entry, true);
      if (!current) return false;

      // Only retry the failed Away change for the same, still-active Holiday.
      if (!holiday || entry.delivery.profile !== 'delivered' || entry.delivery.presence !== 'failed') return true;
      const expected = webProfile(holiday);
      if (!expected.status_expiration || expected.status_expiration * 1000 <= Date.now() ||
          !matchesWebIntent(current, expected)) return true;

      const confirmed = await this.request(entry, () => entry.connection.transport.setPresence('away'));
      const result = confirmed ? 'delivered' : 'failed';
      entry.delivery.presence = result;
      this.options.onResult(entry.reference, 'presence', result);
      return !!confirmed;
    });
  }

  issueFor(teamId: string): WorkspaceConnectionIssue | undefined {
    return this.entries.get(teamId)?.issue;
  }

  private enqueue<T>(entry: Entry, work: () => Promise<T>): Promise<T> {
    const result = entry.queue.then(work);
    entry.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private setIssue(entry: Entry, issue: WorkspaceConnectionIssue): void {
    if (entry.issue === issue || (entry.issue && issue === 'unavailable')) return;
    entry.issue = issue;
    logger.warn('[slack-web] Workspace delivery unavailable', { connectionRef: entry.reference, reason: issue });
    this.emitConnectionIssueChange(entry);
    if (issue === 'reauthentication-required') {
      try { this.options.onReauthenticationRequired?.(entry.connection.teamId); }
      catch { logger.warn('[slack-web] Could not dispatch reauthentication notification'); }
    }
  }

  private emitConnectionIssueChange(entry: Entry): void {
    try { this.options.onConnectionIssueChanged?.(entry.connection.teamId, entry.issue); }
    catch { logger.warn('[slack-web] Could not dispatch connection health change'); }
  }

  private async request<T>(entry: Entry, action: () => Promise<SlackWebResult<T>>): Promise<{ value: T } | null> {
    try {
      const result = await action();
      if (result.kind === 'ok') {
        if (result.teamId === entry.connection.teamId) return { value: result.value };
        this.setIssue(entry, 'workspace-mismatch');
      } else if (result.kind !== 'concurrent-status-change') {
        this.setIssue(entry, result.kind);
      }
    } catch { this.setIssue(entry, 'unavailable'); }
    return null;
  }

  private async read(entry: Entry, force = false): Promise<SlackProfile | null> {
    if (!force && entry.issue && entry.issue !== 'unavailable') return null;
    const result = await this.request(entry, () => entry.connection.transport.readProfile());
    if (!result) return null;
    if (entry.issue && (force || entry.issue === 'unavailable')) {
      entry.issue = undefined;
      this.emitConnectionIssueChange(entry);
    }
    return result.value;
  }

  private async apply(entry: Entry, operation: WebOperation, manual: boolean): Promise<boolean | 'skipped'> {
    const current = await this.read(entry);
    if (!current) return false;
    const target = operation.kind === 'profile' ? webProfile(operation.profile) : undefined;
    if (target && matchesWebIntent(current, target)) return true;
    if (!manual && !this.options.canChangeProfile(current)) return false;

    const transport = entry.connection.transport;
    if (operation.kind === 'presence') return !!await this.request(entry, () => transport.setPresence(operation.presence));
    if (operation.kind === 'dnd') {
      const result = await this.request(entry, () => transport.setDnd(operation.action));
      return result?.value === 'skipped' ? 'skipped' : Boolean(result);
    }

    const intended = target ?? operation.profile;
    const saved = await this.request(entry, () => transport.setProfile(intended, { ...current }));
    if (!saved) return false;
    const applied = saved.value ?? intended;
    const actual = await this.read(entry);
    if (matchesWebIntent(applied, intended) && actual && sameProfile(actual, applied)) return true;
    if (!entry.issue || entry.issue === 'unavailable') this.setIssue(entry, 'unconfirmed');
    return false;
  }
}
