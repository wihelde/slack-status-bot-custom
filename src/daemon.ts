import type { CommandRunner } from './services/sources/probes/commandProbe';
import { randomUUID } from 'node:crypto';
import type { AxiosAdapter } from 'axios';
import type { HostTelemetry } from './main/telemetry';
import type { EntryPoint, ActionCategory } from './main/telemetryEvents';
import { actionCategory } from './main/telemetryEvents';
import { SlackService, type Operation } from './services/slack';
import { SlackStatusExecutor, type SlackStatusChange } from './services/slackStatusExecutor';
import type { SlackWebWorkspace } from './services/slackWebDelivery';
import { StatusManager } from './services/statusManager';
import { POLL_INTERVALS, CustomStatusConfig, getDefaultStatusConfiguration, getOfflineStatusConfiguration, DEFAULT_OVERRIDABLE_PATTERNS } from './config/statusConfig';
import { DEFAULT_SOURCE_ORDER, MEETING_SOURCE_NAMES, SourceName } from './config/sourceCatalog';
import { AppConfigStore, createAppConfigStore } from './config/appConfigStore';
import { SourceArbitrationEngine } from './services/sources/sourceArbitrationEngine';
import { SourceRegistry, type SubscribeMusicPlaybackChanges } from './services/sources/sourceRegistry';
import { RuntimeOrchestrator } from './services/runtimeOrchestrator';
import type { AppStatusChangedEvent } from './contracts/ipc';
import type { WorkspaceConnectionIssue, WorkspaceStatusSnapshot } from './contracts/appSnapshot';
import { logger } from './utils/logger';
import path from 'path';

export interface DaemonConfig {
  slackTokens: string | string[];
  telemetry?: HostTelemetry;
  slackAdapter?: AxiosAdapter;
  sourceCommandRunner?: CommandRunner;
  subscribeMusicPlaybackChanges?: SubscribeMusicPlaybackChanges;
  configDir?: string;
  configStore?: AppConfigStore;
  onAppStateChanged?: (statusData: AppStatusChangedEvent) => void;
  onWorkspaceDeliveryChanged?: () => void;
  webWorkspaceConnections?: SlackWebWorkspace[];
  onWorkspaceReauthenticationRequired?: (teamId: string) => void;
  onWebWorkspaceIssueChanged?: (teamId: string, issue?: WorkspaceConnectionIssue) => void;
  workspaceConnections?: Pick<WorkspaceStatusSnapshot, 'teamId' | 'teamName' | 'userName'>[];
}

export class SlackStatusBotDaemon {
  private slackService: SlackService;
  private workspaceConnections: Pick<WorkspaceStatusSnapshot, 'teamId' | 'teamName' | 'userName'>[];
  private slackExecutor: SlackStatusExecutor;
  private statusManager: StatusManager;
  private sourceRegistry: SourceRegistry;
  private sourceArbitrationEngine: SourceArbitrationEngine;
  private runtimeOrchestrator: RuntimeOrchestrator;
  private meetingDnd = true;
  private running: boolean = false;
  private intervals: NodeJS.Timeout[] = [];
  private configDir: string;
  private sourceOrder: SourceName[] = [...DEFAULT_SOURCE_ORDER];
  private onAppStateChanged?: (statusData: AppStatusChangedEvent) => void;
  private onWorkspaceDeliveryChanged?: () => void;
  private configStore: AppConfigStore;
  private isPolling: boolean = false; // Prevent concurrent polling cycles
  private pollTimeoutId: NodeJS.Timeout | null = null; // Track polling timeout for cleanup
  private statusOperations: Promise<void> = Promise.resolve();
  private stopMusicNotifications?: () => void;

  constructor(private readonly config: DaemonConfig) {
    this.slackService = new SlackService(config.slackTokens, config.telemetry, config.slackAdapter);
    this.workspaceConnections = config.workspaceConnections || [];
    this.slackExecutor = new SlackStatusExecutor(this.slackService);
    this.statusManager = new StatusManager(this.slackService, undefined, config.telemetry ? () => this.automationContext() : undefined);
    if (config.webWorkspaceConnections?.length) {
      this.checkWorkspaceModes(this.workspaceConnections);
      this.slackService.configureWebDelivery(config.webWorkspaceConnections,
        profile => this.statusManager.canChangeWebProfile(profile), config.onWorkspaceReauthenticationRequired,
        config.onWebWorkspaceIssueChanged ?? config.onWorkspaceDeliveryChanged);
    }
    this.sourceRegistry = new SourceRegistry(config.telemetry, config.sourceCommandRunner);
    this.sourceArbitrationEngine = new SourceArbitrationEngine();
    this.runtimeOrchestrator = new RuntimeOrchestrator({
      isMeetingDndEnabled: () => this.meetingDnd,
      recordDecision: reason => this.slackService.recordDecision(reason),
      statusManager: this.statusManager,
      slackExecutor: this.slackExecutor,
      sourceArbitrationEngine: this.sourceArbitrationEngine,
    });
    this.onAppStateChanged = config.onAppStateChanged;
    this.onWorkspaceDeliveryChanged = config.onWorkspaceDeliveryChanged;

    this.configDir = config.configDir || this.getDefaultConfigDir();
    this.configStore = config.configStore || createAppConfigStore({ configDir: this.configDir });
    this.loadConfig();
    
    // Listen for status changes from StatusManager and forward them via IPC callback
    this.statusManager.on('statusChanged', (statusData) => {
      logger.info(`[daemon] Status changed event`, statusData);
      if (this.onAppStateChanged) {
        this.onAppStateChanged(statusData);
      }
    });
  }

  /**
   * Start the daemon
   */
  async start(): Promise<void> {
    if (this.running) {
      console.log('Daemon is already running');
      return;
    }

    this.running = true;
    console.log('🚀 Starting Slack Status Bot Daemon...');

    await this.runStatusOperation(() => this.statusManager.restoreProtectedStatusFromSlack());
    if (!this.running) return;

    if (this.config.subscribeMusicPlaybackChanges) {
      this.stopMusicNotifications = this.sourceRegistry.watchMusicChanges(this.config.subscribeMusicPlaybackChanges);
    }

    // Start polling loops
    this.startSourcePolling();
    this.startStatusCorrection();

    console.log('✅ Daemon started successfully');
  }

  /**
   * Stop the daemon
   */
  async stop(): Promise<void> {
    if (!this.running) {
      console.log('Daemon is not running');
      return;
    }

    this.running = false;
    this.stopMusicNotifications?.();
    this.stopMusicNotifications = undefined;
    console.log('Stopping daemon...');

    // Clear all intervals
    this.intervals.forEach(interval => clearInterval(interval));
    this.intervals = [];
    
    // Clear polling timeout
    if (this.pollTimeoutId) {
      clearTimeout(this.pollTimeoutId);
      this.pollTimeoutId = null;
    }

    await this.statusOperations;
    this.saveConfig();
    console.log('✅ Daemon stopped');
  }

  /**
   * Check if daemon is running
   */
  isRunning(): boolean {
    return this.running;
  }

  /**
   * Get current source statuses
   */
  async getSourceStatuses(operationId?: string) {
    return this.sourceRegistry.getStatuses(operationId);
  }

  /**
   * Get current Slack status
   */
  async getSlackStatus() {
    const profile = await this.slackExecutor.getProfile();
    return {
      emoji: profile?.status_emoji || '',
      text: profile?.status_text || '',
      stateCheckValue: this.statusManager.getStatusCheckState().value,
      confirmed: Boolean(profile),
    };
  }

  async getWorkspaceStatuses(): Promise<WorkspaceStatusSnapshot[]> {
    const observations = await this.slackService.observeWorkspaces();
    const api = observations.map((observation, index) => ({
      teamId: this.workspaceConnections[index]?.teamId || null,
      teamName: this.workspaceConnections[index]?.teamName || null,
      userName: this.workspaceConnections[index]?.userName || null,
      ...observation,
    }));
    return this.config.webWorkspaceConnections?.length ? [...api, ...await this.slackService.observeWebWorkspaces()] : api;
  }

  async runCorrectionCycle(): Promise<void> {
    return this.runStatusOperation(() => this.performCorrectionCycle());
  }

  private async performCorrectionCycle(): Promise<void> {
    if (this.slackService.hasExpiredProfileIntent()) {
      const observed = await this.slackExecutor.getProfile();
      this.slackService.refreshReferenceProfile(
        observed && this.statusManager.isTrustedSharedProfile(observed) ? observed : null);
    }
    if (await this.slackService.synchronizeMissed()) this.onWorkspaceDeliveryChanged?.();
    await this.statusManager.runCorrectionCycle();
  }

  async updateConnections(tokens: string[], connections: DaemonConfig['workspaceConnections'] = []): Promise<void> {
    return this.runStatusOperation(() => this.performConnectionUpdate(tokens, connections));
  }

  async updateWebConnections(workspaces: SlackWebWorkspace[]): Promise<void> {
    await this.runStatusOperation(async () => {
      if (workspaces.some(web => this.workspaceConnections.some(api => api.teamId === web.teamId))) {
        throw new Error('Each Slack workspace can use only one delivery mode');
      }
      this.slackService.configureWebDelivery(workspaces, profile => this.statusManager.canChangeWebProfile(profile),
        this.config.onWorkspaceReauthenticationRequired, this.config.onWebWorkspaceIssueChanged ?? this.config.onWorkspaceDeliveryChanged);
      this.config.webWorkspaceConnections = workspaces;
    });
  }

  private async performConnectionUpdate(tokens: string[], connections: NonNullable<DaemonConfig['workspaceConnections']>): Promise<void> {
    this.checkWorkspaceModes(connections);
    const observed = await this.slackExecutor.getProfile();
    const reference = observed && this.statusManager.isTrustedSharedProfile(observed) ? observed : null;
    if (observed && !reference && !this.slackService.matchesIntendedProfile(observed)) {
      this.slackService.forgetIntendedStatus();
    }
    this.slackService.reconfigure(tokens, this.workspaceConnections.map(connection => connection.teamId),
      connections.map(connection => connection.teamId), reference);
    this.workspaceConnections = connections;
    await this.slackService.synchronizeMissed();
  }

  private checkWorkspaceModes(connections: NonNullable<DaemonConfig['workspaceConnections']>): void {
    if (this.config.webWorkspaceConnections?.some(web => connections.some(api => api.teamId === web.teamId))) {
      throw new Error('Each Slack workspace can use only one delivery mode');
    }
  }

  /** Recheck a web session and reconcile current sources after an explicit user action. */
  async resumeWebWorkspace(teamId: string): Promise<boolean> {
    return this.runStatusOperation(async () => {
      try {
        const holiday = this.statusManager.getActiveHolidayProfile();
        if (!await this.slackService.resumeWebWorkspace(teamId, holiday)) return false;
        const state = this.statusManager.getStatusCheckState();
        if (state.userOwned || state.value === 'not working') return true;
        const sources = await this.getSourceStatuses();
        const winner = this.sourceArbitrationEngine.pickWinner(this.sourceOrder, sources);
        const meetingActive = this.sourceArbitrationEngine.listActiveSources(MEETING_SOURCE_NAMES, sources).length > 0;
        const winnerIsMeeting = winner && MEETING_SOURCE_NAMES.includes(winner.sourceName);
        const dndAction = this.meetingDnd && meetingActive
          ? winnerIsMeeting ? 'enable' : 'ignore'
          : 'disable';
        const change: SlackStatusChange = winner?.status.message ? {
          emoji: winner.status.emoji || '', text: winner.status.message, dndAction, dndScope: 'meeting',
        } : this.statusManager.getCurrentDayStatusChange();
        await this.slackService.reconcileWebWorkspace(teamId, change);
        return !this.slackService.webWorkspaceIssue(teamId);
      } finally { this.onWorkspaceDeliveryChanged?.(); }
    });
  }

  /**
   * Manually set status
   */
  async setStatus(emoji: string, message: string, entryPoint: EntryPoint = 'unknown'): Promise<boolean> {
    const status = this.statusManager.getCustomStatuses().find(status => status.emoji === emoji);
    const category = actionCategory.safeParse(status?.id);
    return this.runManualOperation(category.success ? category.data : 'custom', entryPoint,
      () => this.statusManager.setCustomStatus(emoji, message));
  }

  async setExternalStatus(emoji: string, message: string, presence: 'auto' | 'away' = 'auto'): Promise<boolean> {
    return this.runManualOperation('external', 'external', () => this.statusManager.setExternalStatus(emoji, message, presence));
  }

  /**
   * Go online
   */
  async goOnline(entryPoint: EntryPoint = 'unknown'): Promise<boolean> {
    return this.runManualOperation('online', entryPoint, async () => {
      const success = await this.statusManager.goOnline();
      // Online releases the local manual status even when some workspaces did not receive it.
      this.sourceArbitrationEngine.resetTrackingState(this.sourceRegistry.getSourceNames());
      return success;
    });
  }

  /**
   * Go away
   */
  async goAway(entryPoint: EntryPoint = 'unknown'): Promise<boolean> {
    return this.runManualOperation('away', entryPoint, () => this.statusManager.goAway());
  }

  /**
   * Set holiday status with return date
   */
  async setHoliday(returnDate: string, entryPoint: EntryPoint = 'unknown'): Promise<boolean> {
    return this.runManualOperation('holiday', entryPoint, () => this.statusManager.setHoliday(returnDate));
  }

  /**
   * Get current status configuration
   */
  getStatusConfiguration(): CustomStatusConfig[] {
    return this.statusManager.getCustomStatuses();
  }

  private runManualOperation(action: ActionCategory, entry_point: EntryPoint, work: () => Promise<boolean>) {
    if (!this.config.telemetry && !this.config.webWorkspaceConnections?.length) return this.runStatusOperation(work);
    const observation = { id: randomUUID(), epoch: this.config.telemetry?.getCaptureEpoch() ?? null, startedAt: Date.now() };
    return this.runStatusOperation(() => this.slackService.runOperation({ trigger: 'manual', action, entry_point,
      meeting_dnd: this.meetingDnd, custom_status_count: this.statusManager.getCustomStatuses().length,
      protected_status: this.statusManager.getStatusCheckState().value === 'not working' }, work, observation));
  }

  private automationContext() {
    const state = this.statusManager.getStatusCheckState();
    return { enabled_sources: this.sourceRegistry.getSourceNames().filter(source => this.sourceRegistry.getAdapter(source).isEnabled()),
      source_priority: this.getSourceOrder(), meeting_dnd: this.meetingDnd,
      custom_status_count: this.statusManager.getCustomStatuses().length,
      protected_status: state.value === 'not working', user_owned: state.userOwned === true };
  }

  private async runAutomaticOperation(context: Operation, work: () => Promise<void>, observation?: { id: string; epoch: number | null; startedAt?: number; readyAt?: number }): Promise<void> {
    if (!this.config.telemetry) return work();
    await this.slackService.runOperation({ ...this.automationContext(), ...context }, async () => { await work(); return true; }, observation);
  }

  /**
   * Update status configuration and persist to file
   */
  async updateStatusConfiguration(config: CustomStatusConfig[]): Promise<boolean> {
    try {
      this.statusManager.setCustomStatuses(config);
      this.saveConfig();
      
      this.config.telemetry?.capture('settings_changed', { setting: 'custom_statuses', custom_status_count: config.length, reset: false });
      logger.info('[daemon] Status configuration updated', { count: config.length });
      return true;
    } catch (error) {
      logger.error('[daemon] Failed to update status configuration', { error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  /**
   * Reset status configuration to defaults
   */
  async resetStatusConfiguration(): Promise<boolean> {
    try {
      this.statusManager.setCustomStatuses(getDefaultStatusConfiguration());
      this.saveConfig();
      
      this.config.telemetry?.capture('settings_changed', { setting: 'custom_statuses', custom_status_count: this.statusManager.getCustomStatuses().length, reset: true });
      logger.info('[daemon] Status configuration reset to defaults');
      return true;
    } catch (error) {
      logger.error('[daemon] Failed to reset status configuration', { error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  /**
   * Toggle source enable/disable
   */
  toggleSource(source: SourceName, enabled: boolean): void {
    const changed = this.sourceRegistry.getAdapter(source).isEnabled() !== enabled;
    this.sourceRegistry.setEnabled(source, enabled);
    this.saveConfig();
    if (changed) this.config.telemetry?.capture('settings_changed', { setting: 'source', source, enabled });
  }

  /** Persist and apply the meeting DND preference. */
  setMeetingDnd(enabled: boolean): void {
    const changed = this.meetingDnd !== enabled;
    this.configStore.updateDaemonSettings({ meetingDnd: enabled });
    this.meetingDnd = enabled;
    this.statusManager.setMeetingDnd(enabled);
    if (changed) this.config.telemetry?.capture('settings_changed', { setting: 'meeting_dnd', enabled });
    logger.info('[daemon] Meeting DND preference updated', { enabled });
  }

  getSourceOrder(): SourceName[] {
    return [...this.sourceOrder];
  }

  /**
   * Update source priority order at runtime
   */
  async setSourceOrder(newOrder: SourceName[]): Promise<void> {
    return this.runStatusOperation(() => this.performSourceOrderUpdate(newOrder));
  }

  private async performSourceOrderUpdate(newOrder: SourceName[]): Promise<void> {
    const changed = newOrder.join(',') !== this.sourceOrder.join(',');
    this.sourceOrder = [...newOrder];
    this.saveConfig();
    if (changed) this.config.telemetry?.capture('settings_changed', { setting: 'source_priority', source_priority: this.getSourceOrder() });
    console.log('[Daemon] Source order updated at runtime:', this.sourceOrder);
    
    // Re-evaluate current status based on new priority order
    try {
      const observation = { id: randomUUID(), epoch: this.config.telemetry?.getCaptureEpoch() ?? null, startedAt: Date.now(), readyAt: Date.now() };
      const sourceStatuses = await this.getSourceStatuses(observation.id);
      observation.readyAt = Date.now();
      const winner = this.sourceArbitrationEngine.pickWinner(this.sourceOrder, sourceStatuses);
      await this.runAutomaticOperation({ trigger: 'automatic', decision: 'reprioritized',
        source: winner?.sourceName, winner: winner?.sourceName,
        active_sources: this.sourceArbitrationEngine.listActiveSources(this.sourceOrder, sourceStatuses) },
        () => this.runtimeOrchestrator.handleReprioritization({ sourceOrder: this.sourceOrder, sourceStatuses }), observation);
      this.config.telemetry?.observeSourceDecision({ active: this.sourceArbitrationEngine.listActiveSources(this.sourceOrder, sourceStatuses),
        winner: winner?.sourceName, protected: this.statusManager.getObservedProtection() }, observation.epoch);
    } catch (error) {
      console.error('[Daemon] Error re-evaluating status after priority change:', error);
    }
  }

  // Private helpers

  /** Serialize complete status operations, including their checks and state updates. */
  private runStatusOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.statusOperations.then(operation);
    // A failed operation is reported to its caller without blocking subsequent actions.
    this.statusOperations = result.then(() => undefined, () => undefined);
    return result;
  }

  private startSourcePolling(): void {
    this.sourceArbitrationEngine.resetTrackingState(this.sourceRegistry.getSourceNames());

    // Poll all sources - use recursive setTimeout instead of setInterval to ensure
    // no concurrent polling cycles (setInterval doesn't wait for async operations to complete)
    const poll = async (): Promise<void> => {
      if (this.isPolling) {
        logger.debug('[polling] Polling already in progress, skipping this cycle');
        return;
      }

      this.isPolling = true;

      try {
        const observation = { id: randomUUID(), epoch: this.config.telemetry?.getCaptureEpoch() ?? null, startedAt: Date.now(), readyAt: Date.now() };
        const sourceStatuses = await this.getSourceStatuses(observation.id);
        observation.readyAt = Date.now();
        await this.runStatusOperation(async () => {
          if (!this.running) return;
          const arbitrationSnapshot = this.sourceArbitrationEngine.evaluate(this.sourceOrder, sourceStatuses);
          const { winningSource, activeSources: activeSourcesDebug, changes, trackingState } = arbitrationSnapshot;
          if (activeSourcesDebug.length > 0) {
            logger.debug(`[polling] Active sources: ${activeSourcesDebug.join(', ')}`);
          }
          const change = changes.find(change => change.sourceName === winningSource?.sourceName) ?? changes[0];
          const work = () => this.runtimeOrchestrator.handlePollingSnapshot({
            sourceOrder: this.sourceOrder, sourceStatuses, snapshot: arbitrationSnapshot,
          });
          if (change) await this.runAutomaticOperation({ trigger: 'automatic',
            source: winningSource?.sourceName ?? change.sourceName, winner: winningSource?.sourceName,
            active_sources: activeSourcesDebug,
            source_changes: changes.map(change => ({ source: change.sourceName,
              change: change.type === 'message-changed' ? 'message_changed' : change.type === 'deactivated' ? 'deactivated' : 'activated' })),
            decision: change.type === 'message-changed' ? 'message_changed' : change.type === 'deactivated' ? 'deactivated' : 'activated',
          }, async () => {
            if (winningSource && !changes.some(change => change.sourceName === winningSource.sourceName)) this.slackService.recordDecision('priority');
            await work();
          }, observation);
          else await work();
          this.config.telemetry?.observeSourceDecision({ active: activeSourcesDebug, winner: winningSource?.sourceName,
            protected: this.statusManager.getObservedProtection() }, observation.epoch);

          const anyActive = !!winningSource;
          const anyWasActive = Object.values(trackingState).some(s => s.wasActive);

          logger.debug(`[polling] Polling cycle end`, {
            anyActive,
            anyWasActive,
            currentState: Object.entries(trackingState).reduce(
              (acc, [name, state]) => ({ ...acc, [name]: state.wasActive }),
              {}
            ),
          });

          if (!anyActive && anyWasActive) {
            // This is handled above when each source transitions to inactive
          }
        });
      } catch (error) {
        console.error('Error polling sources:', error);
      } finally {
        this.isPolling = false;
      }

      // Schedule next poll only after this one completes
      // This prevents concurrent polling cycles
      if (this.running) {
        this.pollTimeoutId = setTimeout(poll, POLL_INTERVALS.SPOTIFY);
      }
    };

    // Start first poll
    poll();
  }

  private startStatusCorrection(): void {
    // Correct status every 60 seconds
    const interval = setInterval(async () => {
      try {
        await this.runCorrectionCycle();
      } catch (error) {
        console.error('Error correcting status:', error);
      }
    }, POLL_INTERVALS.STATUS_CORRECTION);

    this.intervals.push(interval);
  }

  private getDefaultConfigDir(): string {
    if (process.platform === 'darwin') {
      return path.join(process.env.HOME || '~', 'Library', 'Application Support', 'slack-status-bot');
    } else if (process.platform === 'win32') {
      return path.join(process.env.APPDATA || 'C:\\Users\\Default\\AppData\\Roaming', 'slack-status-bot');
    } else {
      return path.join(process.env.HOME || '~', '.config', 'slack-status-bot');
    }
  }

  private loadConfig(): void {
    const config = this.configStore.getDaemonSettings();

    this.meetingDnd = config.meetingDnd;
    this.statusManager.setMeetingDnd(config.meetingDnd);
    this.sourceRegistry.applyEnabledConfig(config.sources);
    this.sourceOrder = [...config.sourceOrder];
    this.statusManager.setCustomStatuses([
      ...config.statusConfiguration.customStatuses,
      ...getOfflineStatusConfiguration(config.statusConfiguration.offlineMessages),
    ]);
    this.statusManager.setOverridablePatterns(
      config.statusConfiguration.overridablePatterns || DEFAULT_OVERRIDABLE_PATTERNS
    );
  }

  private saveConfig(): void {
    const statuses = this.statusManager.getCustomStatuses();
    this.configStore.updateDaemonSettings({
      sources: this.sourceRegistry.getEnabledConfig(),
      sourceOrder: this.sourceOrder,
      statusConfiguration: {
        customStatuses: statuses.filter(status => status.category !== 'offline'),
        offlineMessages: statuses
          .filter(status => status.category === 'offline')
          .map(status => status.message),
        overridablePatterns: this.statusManager.getOverridablePatterns(),
      },
    });
  }

  /**
   * Set the log level for the daemon's logger
   */
  setLogLevel(level: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'): void {
    logger.setLogLevel(level);
  }

}

let daemonInstance: SlackStatusBotDaemon | null = null;

export function createDaemon(config: DaemonConfig): SlackStatusBotDaemon {
  daemonInstance = new SlackStatusBotDaemon(config);
  return daemonInstance;
}
