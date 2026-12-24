import { rendererObservation, rendererErrorMessage } from '../contracts/telemetry';
import type { EntryPoint } from './telemetryEvents';
import type { CustomStatusConfig } from '../config/statusConfig';
import type { HostTelemetry } from './telemetry';
import { DEFAULT_SOURCE_ORDER, type SourceName } from '../config/sourceCatalog';
import type { AppSnapshot, AppSnapshotRefreshReason, LocalAppSnapshot } from '../contracts/appSnapshot';
import type { WorkspaceConnectionSummary } from '../contracts/ipc';
import {
  type AutoLaunchStatusPayload,
  IPC_CHANNELS,
  type IpcChannel,
  type IpcFailureResult,
  type IpcResult,
  type RendererLogLevel,
} from '../contracts/ipc';

interface IpcMainLike {
  handle: (
    channel: IpcChannel,
    handler: (_event: unknown, ...args: unknown[]) => Promise<IpcResult<unknown>>
  ) => void;
}

interface HostDaemon {
  goOnline: (entryPoint?: EntryPoint) => Promise<boolean>;
  goAway: (entryPoint?: EntryPoint) => Promise<boolean>;
  setStatus: (emoji: string, message: string, entryPoint?: EntryPoint) => Promise<boolean>;
  toggleSource: (source: SourceName, enabled: boolean) => void;
  setSourceOrder: (sourceOrder: SourceName[]) => Promise<void>;
  setMeetingDnd?: (enabled: boolean) => void;
  getSourceOrder: () => SourceName[];
  setHoliday: (returnDate: string, entryPoint?: EntryPoint) => Promise<boolean>;
  getStatusConfiguration: () => CustomStatusConfig[];
  updateStatusConfiguration: (statusConfig: CustomStatusConfig[]) => Promise<boolean>;
  resetStatusConfiguration: () => Promise<boolean>;
}

interface HostConfig {
  meetingDnd?: boolean;
  slackTokens?: string[];
  sourceOrder?: SourceName[];
  logLevel?: RendererLogLevel;
  hasCompletedFirstRun?: boolean;
}

export interface MainIpcDependencies {
  telemetry?: HostTelemetry;
  getConfig: () => HostConfig;
  getWorkspaceConnections?: () => WorkspaceConnectionSummary[];
  getWorkspaceConnectionError?: () => string | null;
  getOAuthMessage?: () => string | null;
  openSetupLink?: (link: string) => Promise<void>;
  connectWebWorkspace?: (address: string) => Promise<boolean>;
  reconnectWorkspace?: (teamId: string) => Promise<void>;
  retryWorkspaceDelivery?: (teamId: string) => Promise<boolean>;
  removeWorkspace?: (teamId: string) => Promise<void>;
  refreshConfig: () => HostConfig;
  updateMeetingDnd?: (enabled: boolean) => void;
  updateSourceOrder: (sourceOrder: SourceName[]) => void;
  getSetupSnapshot: () => LocalAppSnapshot;
  saveTokens: (tokens: string | string[]) => Promise<void>;
  deleteTokens: () => Promise<void>;
  markFirstRunComplete: () => Promise<void>;
  getDaemon: () => HostDaemon | null;
  emitAppSnapshotChanged: (reason: AppSnapshotRefreshReason) => void;
  refreshTrayMenu: () => void;
  openHolidayModal: () => void;
  getAppSnapshot: () => Promise<AppSnapshot>;
  getLogs: (lines: number) => string;
  clearLogs: () => void;
  setLogLevel: (level: RendererLogLevel) => RendererLogLevel;
  getLogLevel: () => RendererLogLevel;
  setAutoLaunch: (enabled: boolean) => Promise<AutoLaunchStatusPayload>;
  getAutoLaunch: () => Promise<AutoLaunchStatusPayload>;
  logStatusBridgeInfo: (message: string, data?: unknown) => void;
  logStatusBridgeError: (message: string, error: unknown) => void;
}

type Handler<TResult = undefined, TArgs extends unknown[] = []> = (...args: TArgs) => Promise<IpcResult<TResult>>;
type HandlerMap = Partial<Record<IpcChannel, Handler<unknown, unknown[]>>>;

function maskTokens(tokens: string[] | undefined): string[] {
  return Array.isArray(tokens)
    ? tokens.map(token => {
        if (token.length > 8) {
          return `${token.substring(0, 4)}...${token.substring(token.length - 4)}`;
        }

        return '****';
      })
    : [];
}

function toFailureResult(error: unknown): IpcFailureResult {
  return {
    success: false,
    error: error instanceof Error ? error.message : String(error),
  };
}

export function createHandlerResult<TResult, TArgs extends unknown[]>(
  callback: (...args: TArgs) => Promise<IpcResult<TResult>>,
  onError?: (error: unknown) => void
): (_event: unknown, ...args: TArgs) => Promise<IpcResult<TResult>> {
  return async (_event, ...args) => {
    try {
      return await callback(...args);
    } catch (error) {
      onError?.(error);
      return toFailureResult(error);
    }
  };
}

export function registerHandlerGroup(ipcMain: IpcMainLike, handlers: HandlerMap, telemetry?: HostTelemetry): void {
  Object.entries(handlers).forEach(([channel, handler]) => {
    if (handler) {
      ipcMain.handle(channel as IpcChannel, async (event, ...args) => {
        const epoch = telemetry?.getCaptureEpoch();
        return createHandlerResult(handler, error => {
          if (epoch != null && epoch === telemetry?.getCaptureEpoch()) telemetry.reportDiagnostic(error, { component: 'runtime', step: `ipc.${channel}` });
        })(event, ...args);
      });
    }
  });
}

export function registerSetupIpcHandlers(
  ipcMain: IpcMainLike,
  dependencies: MainIpcDependencies
): void {
  const {
    getConfig,
    saveTokens,
    deleteTokens,
    markFirstRunComplete,
    getSetupSnapshot,
  } = dependencies;

  registerHandlerGroup(ipcMain, {
    [IPC_CHANNELS.getTokens]: async () => {
      const tokens = getConfig().slackTokens || [];
      dependencies.logStatusBridgeInfo('get-tokens requested', { count: tokens.length });
      return {
        success: true,
        data: {
          tokens: maskTokens(tokens),
          count: tokens.length,
          ...(dependencies.getWorkspaceConnections ? {
            connections: dependencies.getWorkspaceConnections(),
            connectionError: dependencies.getWorkspaceConnectionError?.() || null,
            oauthMessage: dependencies.getOAuthMessage?.() || null,
          } : {}),
        },
      };
    },
    [IPC_CHANNELS.getTokenStatus]: async () => {
      const tokens = getConfig().slackTokens || [];
      dependencies.logStatusBridgeInfo('get-token-status requested', {
        configured: Array.isArray(tokens) ? tokens.length > 0 : Boolean(tokens),
        count: Array.isArray(tokens) ? tokens.length : 0,
      });
      return {
        success: true,
        data: {
          configured: Array.isArray(tokens) ? tokens.length > 0 : Boolean(tokens),
        },
      };
    },
    [IPC_CHANNELS.saveTokens]: async tokens => {
      await saveTokens(tokens as string | string[]);
      return { success: true };
    },
    [IPC_CHANNELS.deleteTokens]: async () => {
      await deleteTokens();
      return { success: true };
    },
    [IPC_CHANNELS.completeFirstRun]: async () => {
      await markFirstRunComplete();
      return { success: true };
    },
    [IPC_CHANNELS.getSetupSnapshot]: async () => ({
      success: true,
      data: getSetupSnapshot(),
    }),
    [IPC_CHANNELS.openSetupLink]: async link => {
      if (typeof link !== 'string' || !dependencies.openSetupLink) throw new Error('Invalid Setup Link');
      await dependencies.openSetupLink(link);
      return { success: true };
    },
    [IPC_CHANNELS.connectWebWorkspace]: async address => {
      if (typeof address !== 'string' || !dependencies.connectWebWorkspace) throw new Error('Slack web setup is unavailable');
      return { success: true, data: await dependencies.connectWebWorkspace(address) };
    },
    [IPC_CHANNELS.reconnectWorkspace]: async teamId => {
      if (typeof teamId !== 'string' || !dependencies.reconnectWorkspace) throw new Error('Invalid workspace');
      await dependencies.reconnectWorkspace(teamId);
      return { success: true };
    },
    [IPC_CHANNELS.retryWorkspaceDelivery]: async teamId => {
      if (typeof teamId !== 'string' || !dependencies.retryWorkspaceDelivery) throw new Error('Invalid workspace');
      return { success: true, data: await dependencies.retryWorkspaceDelivery(teamId) };
    },
    [IPC_CHANNELS.removeWorkspace]: async teamId => {
      if (typeof teamId !== 'string' || !dependencies.removeWorkspace) throw new Error('Invalid workspace');
      await dependencies.removeWorkspace(teamId);
      return { success: true };
    },
  }, dependencies.telemetry);
}

function getConfigSourceOrder(getConfig: MainIpcDependencies['getConfig']): SourceName[] {
  return getConfig().sourceOrder || [...DEFAULT_SOURCE_ORDER];
}

export function registerStatusIpcHandlers(
  ipcMain: IpcMainLike,
  dependencies: MainIpcDependencies
): void {
  const {
    getDaemon,
    logStatusBridgeInfo,
    emitAppSnapshotChanged,
    refreshTrayMenu,
  } = dependencies;

  const requireDaemon = (action: 'set_status' | 'online' | 'away' | 'holiday' | 'source' | 'configuration_read' | 'configuration_update' | 'configuration_reset'): HostDaemon | null => {
    const daemon = getDaemon();
    if (!daemon) {
      dependencies.telemetry?.capture('action_rejected', { action, reason: 'daemon_unavailable', entry_point: 'dashboard' });
      return null;
    }

    return daemon;
  };

  registerHandlerGroup(ipcMain, {
    [IPC_CHANNELS.setStatus]: async (emoji, message) => {
      const daemon = requireDaemon('set_status');
      if (!daemon) {
        return { success: false, error: 'Daemon not initialized' };
      }

      logStatusBridgeInfo('Manual status update requested', { emoji, message });
      const success = await daemon.setStatus(emoji as string, message as string, 'dashboard');
      return { success, data: success };
    },
    [IPC_CHANNELS.goOnline]: async () => {
      const daemon = requireDaemon('online');
      if (!daemon) {
        return { success: false, error: 'Daemon not initialized' };
      }

      logStatusBridgeInfo('Go-online requested');
      const success = await daemon.goOnline('dashboard');
      return { success, data: success };
    },
    [IPC_CHANNELS.goAway]: async () => {
      const daemon = requireDaemon('away');
      if (!daemon) {
        return { success: false, error: 'Daemon not initialized' };
      }

      logStatusBridgeInfo('Go-away requested');
      const success = await daemon.goAway('dashboard');
      return { success, data: success };
    },
    [IPC_CHANNELS.toggleSource]: async (source, enabled) => {
      const daemon = requireDaemon('source');
      if (!daemon) {
        return { success: false, error: 'Daemon not initialized' };
      }

      daemon.toggleSource(source as SourceName, enabled as boolean);
      emitAppSnapshotChanged('source-status');
      return { success: true };
    },
    [IPC_CHANNELS.setSourceOrder]: async sourceOrder => {
      const daemon = getDaemon();
      if (daemon) {
        await daemon.setSourceOrder(sourceOrder as SourceName[]);
      } else {
        dependencies.updateSourceOrder(sourceOrder as SourceName[]);
      }

      dependencies.refreshConfig();
      return { success: true };
    },
    [IPC_CHANNELS.getMeetingDnd]: async () => ({ success: true, data: dependencies.getConfig().meetingDnd !== false }),
    [IPC_CHANNELS.setMeetingDnd]: async enabled => {
      if (typeof enabled !== 'boolean') return { success: false, error: 'Invalid meeting DND preference' };
      const daemon = getDaemon();
      if (daemon?.setMeetingDnd) daemon.setMeetingDnd(enabled);
      else if (dependencies.updateMeetingDnd) dependencies.updateMeetingDnd(enabled);
      else return { success: false, error: 'Settings unavailable' };
      dependencies.refreshConfig();
      return { success: true };
    },
    [IPC_CHANNELS.getSourceOrder]: async () => ({
      success: true,
      data: getDaemon()?.getSourceOrder() || getConfigSourceOrder(dependencies.getConfig),
    }),
    [IPC_CHANNELS.setHoliday]: async returnDate => {
      const daemon = requireDaemon('holiday');
      if (!daemon) {
        return { success: false, error: 'Daemon not initialized' };
      }

      logStatusBridgeInfo('Holiday status requested', { returnDate });
      const success = await daemon.setHoliday(returnDate as string, 'dashboard');
      return { success, data: success };
    },
    [IPC_CHANNELS.getStatusConfiguration]: async () => {
      const daemon = requireDaemon('configuration_read');
      if (!daemon) {
        return { success: false, error: 'Daemon not initialized' };
      }

      return { success: true, data: daemon.getStatusConfiguration() };
    },
    [IPC_CHANNELS.updateStatusConfiguration]: async statusConfig => {
      const daemon = requireDaemon('configuration_update');
      if (!daemon) {
        return { success: false, error: 'Daemon not initialized' };
      }

      const success = await daemon.updateStatusConfiguration(statusConfig as CustomStatusConfig[]);
      refreshTrayMenu();
      return { success };
    },
    [IPC_CHANNELS.resetStatusConfiguration]: async () => {
      const daemon = requireDaemon('configuration_reset');
      if (!daemon) {
        return { success: false, error: 'Daemon not initialized' };
      }

      const success = await daemon.resetStatusConfiguration();
      refreshTrayMenu();
      return { success };
    },
    [IPC_CHANNELS.openHolidayModal]: async () => {
      dependencies.openHolidayModal();
      return { success: true };
    },
  }, dependencies.telemetry);
}

export function registerSnapshotIpcHandlers(
  ipcMain: IpcMainLike,
  dependencies: MainIpcDependencies
): void {
  registerHandlerGroup(ipcMain, {
    [IPC_CHANNELS.getAppSnapshot]: async () => {
      const snapshot = await dependencies.getAppSnapshot();
      dependencies.logStatusBridgeInfo('get-app-snapshot requested', {
        daemonRunning: snapshot.daemon?.running,
        tokensConfigured: snapshot.setup?.tokensConfigured,
        isFirstRun: snapshot.setup?.isFirstRun,
      });
      return { success: true, data: snapshot };
    },
  }, dependencies.telemetry);
}

export function registerLoggingIpcHandlers(
  ipcMain: IpcMainLike,
  dependencies: MainIpcDependencies
): void {
  registerHandlerGroup(ipcMain, {
    [IPC_CHANNELS.getLogs]: async (lines = 200) => ({
      success: true,
      data: dependencies.getLogs(lines as number),
    }),
    [IPC_CHANNELS.clearLogs]: async () => {
      dependencies.clearLogs();
      return { success: true };
    },
    [IPC_CHANNELS.setLogLevel]: async level => {
      const nextLevel = dependencies.setLogLevel(level as RendererLogLevel);
      return { success: true, data: nextLevel };
    },
    [IPC_CHANNELS.getLogLevel]: async () => ({
      success: true,
      data: dependencies.getLogLevel(),
    }),
  }, dependencies.telemetry);
}

export function registerPlatformIpcHandlers(
  ipcMain: IpcMainLike,
  dependencies: Pick<MainIpcDependencies, 'telemetry' | 'setAutoLaunch' | 'getAutoLaunch'>
): void {
  registerHandlerGroup(ipcMain, {
    [IPC_CHANNELS.setAutoLaunch]: async enabled => {
      if (typeof enabled !== 'boolean') return { success: false, error: 'Invalid autostart preference' };
      const data = await dependencies.setAutoLaunch(enabled);
      dependencies.telemetry?.setAutostartContext(data.enabled);
      dependencies.telemetry?.capture('settings_changed', { setting: 'autostart', enabled: data.enabled });
      return { success: true, data };
    },
    [IPC_CHANNELS.getAutoLaunch]: async () => ({
      success: true,
      data: await dependencies.getAutoLaunch(),
    }),
  }, dependencies.telemetry);
}

export function registerMainIpcHandlers(
  ipcMain: IpcMainLike,
  dependencies: MainIpcDependencies
): void {
  const observedIpc: IpcMainLike = { handle(channel, handler) {
    ipcMain.handle(channel, async (event, ...args) => {
      const epoch = dependencies.telemetry?.getCaptureEpoch();
      const result = await handler(event, ...args);
      // Handler wrappers return exceptions as failures. Only a fixed category is safe here;
      // the underlying service owns the actionable diagnostic and its sensitive values.
      if (!result.success && epoch != null && epoch === dependencies.telemetry?.getCaptureEpoch()) {
        dependencies.telemetry.capture('ipc_failure', { channel });
      }
      return result;
    });
  } };
  registerSetupIpcHandlers(observedIpc, dependencies);
  registerStatusIpcHandlers(observedIpc, dependencies);
  registerSnapshotIpcHandlers(observedIpc, dependencies);
  registerLoggingIpcHandlers(observedIpc, dependencies);
  registerPlatformIpcHandlers(observedIpc, dependencies);
}

export function registerTelemetryIpcHandlers(ipcMain: IpcMainLike, telemetry: HostTelemetry): void {
  registerHandlerGroup(ipcMain, {
    [IPC_CHANNELS.observeRenderer]: async input => {
      const parsed = rendererObservation.safeParse(input);
      if (!parsed.success) return { success: false, error: 'Invalid observation' };
      const observation = parsed.data;
      if (observation.kind === 'ui') telemetry.capture('ui_interaction', observation);
      else if (observation.kind === 'update') telemetry.capture('update_interaction', { ...observation, entry_point: 'dashboard' });
      else if (observation.kind === 'setup') telemetry.capture('setup_input', { ...observation, entry_point: 'generator' });
      else telemetry.reportDiagnostic({ name: observation.type, message: rendererErrorMessage(observation.message), stack: observation.stack },
        { component: 'renderer', step: observation.step, code: observation.type });
      return { success: true };
    },
    [IPC_CHANNELS.getTelemetrySettings]: async () => ({ success: true, data: telemetry.getSettings() }),
    [IPC_CHANNELS.setTelemetryEnabled]: async enabled => {
      if (typeof enabled !== 'boolean') return { success: false, error: 'Invalid telemetry preference' };
      return { success: true, data: telemetry.setEnabled(enabled) };
    },
  }, telemetry);
}
