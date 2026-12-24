import type { CustomStatusConfig } from '../config/statusConfig';
import type { SourceName } from '../config/sourceCatalog';
import type { AppSnapshot, AppSnapshotRefreshSignal, AppStatusSnapshot, LocalAppSnapshot } from './appSnapshot';
import type { RendererObservation, TelemetrySettings } from './telemetry';

export type RendererLogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export const IPC_CHANNELS = {
  observeRenderer: 'observe-renderer',
  getTelemetrySettings: 'get-telemetry-settings',
  setTelemetryEnabled: 'set-telemetry-enabled',
  saveTokens: 'save-tokens',
  getTokens: 'get-tokens',
  deleteTokens: 'delete-tokens',
  getAppSnapshot: 'get-app-snapshot',
  setStatus: 'set-status',
  goOnline: 'go-online',
  goAway: 'go-away',
  toggleSource: 'toggle-source',
  setSourceOrder: 'set-source-order',
  getMeetingDnd: 'get-meeting-dnd',
  setMeetingDnd: 'set-meeting-dnd',
  getSourceOrder: 'get-source-order',
  getTokenStatus: 'get-token-status',
  getLogs: 'get-logs',
  clearLogs: 'clear-logs',
  setLogLevel: 'set-log-level',
  getLogLevel: 'get-log-level',
  getStatusConfiguration: 'get-status-configuration',
  updateStatusConfiguration: 'update-status-configuration',
  resetStatusConfiguration: 'reset-status-configuration',
  setHoliday: 'set-holiday',
  openHolidayModal: 'open-holiday-modal',
  setAutoLaunch: 'set-auto-launch',
  getAutoLaunch: 'get-auto-launch',
  completeFirstRun: 'complete-first-run',
  getSetupSnapshot: 'get-setup-snapshot',
  openSetupLink: 'open-setup-link',
  connectWebWorkspace: 'connect-web-workspace',
  reconnectWorkspace: 'reconnect-workspace',
  retryWorkspaceDelivery: 'retry-workspace-delivery',
  removeWorkspace: 'remove-workspace',
} as const;

export const IPC_RENDERER_EVENTS = {
  appSnapshotChanged: 'app-snapshot-changed',
  openHolidayModal: 'open-holiday-modal',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export type StatusChangeEventStateValue =
  | AppStatusSnapshot['stateCheckValue']
  | 'activeSource'
  | 'sourceInactive';

export interface AppStatusChangedEvent {
  emoji: string;
  message: string;
  stateValue: StatusChangeEventStateValue;
}

export interface IpcSuccessResult<T> {
  success: true;
  data?: T;
  error?: string;
}

export interface IpcFailureResult {
  success: false;
  error?: string;
}

export type IpcResult<T = undefined> = IpcSuccessResult<T> | IpcFailureResult;

export interface TokenStatusPayload {
  configured: boolean;
}

export interface TokensPayload {
  tokens: string[];
  count: number;
  connections?: WorkspaceConnectionSummary[];
  connectionError?: string | null;
  oauthMessage?: string | null;
}

export interface WorkspaceConnectionSummary {
  mode?: 'api' | 'web';
  teamId: string | null;
  teamName: string | null;
  userId: string | null;
  userName: string | null;
  state: 'connected' | 'unverified' | 'invalid' | 'auth-required';
  canReconnect?: boolean;
  refreshIssue?: 'temporary';
  deliveryIssue?: 'paused' | 'unavailable';
}

export interface AutoLaunchStatusPayload {
  enabled: boolean;
  verified?: boolean;
}

export interface ElectronAPI {
  observeRenderer: (observation: RendererObservation) => Promise<IpcResult>;
  getTelemetrySettings: () => Promise<IpcResult<TelemetrySettings>>;
  setTelemetryEnabled: (enabled: boolean) => Promise<IpcResult<TelemetrySettings>>;
  saveTokens: (tokens: string | string[]) => Promise<IpcResult>;
  getTokens: () => Promise<IpcResult<TokensPayload>>;
  deleteTokens: () => Promise<IpcResult>;
  getAppSnapshot: () => Promise<IpcResult<AppSnapshot>>;
  getSetupSnapshot: () => Promise<IpcResult<LocalAppSnapshot>>;
  onAppSnapshotChanged: (
    callback: (signal: AppSnapshotRefreshSignal) => void
  ) => () => void;
  setStatus: (emoji: string, message: string) => Promise<IpcResult<boolean>>;
  goOnline: () => Promise<IpcResult<boolean>>;
  goAway: () => Promise<IpcResult<boolean>>;
  toggleSource: (source: SourceName, enabled: boolean) => Promise<IpcResult>;
  setSourceOrder: (sourceOrder: SourceName[]) => Promise<IpcResult>;
  getMeetingDnd: () => Promise<IpcResult<boolean>>;
  setMeetingDnd: (enabled: boolean) => Promise<IpcResult>;
  getSourceOrder: () => Promise<IpcResult<SourceName[]>>;
  getTokenStatus: () => Promise<IpcResult<TokenStatusPayload>>;
  getLogs: (lines?: number) => Promise<IpcResult<string>>;
  clearLogs: () => Promise<IpcResult>;
  setLogLevel: (level: RendererLogLevel) => Promise<IpcResult<RendererLogLevel>>;
  getLogLevel: () => Promise<IpcResult<RendererLogLevel>>;
  getStatusConfiguration: () => Promise<IpcResult<CustomStatusConfig[]>>;
  updateStatusConfiguration: (config: CustomStatusConfig[]) => Promise<IpcResult>;
  resetStatusConfiguration: () => Promise<IpcResult>;
  setHoliday: (returnDate: string) => Promise<IpcResult<boolean>>;
  onOpenHolidayModal: (callback: () => void) => () => void;
  setAutoLaunch: (enabled: boolean) => Promise<IpcResult<AutoLaunchStatusPayload>>;
  getAutoLaunch: () => Promise<IpcResult<AutoLaunchStatusPayload>>;
  completeFirstRun: () => Promise<IpcResult>;
  openSetupLink: (link: string) => Promise<IpcResult>;
  connectWebWorkspace: (address: string) => Promise<IpcResult<boolean>>;
  reconnectWorkspace: (teamId: string) => Promise<IpcResult>;
  retryWorkspaceDelivery: (teamId: string) => Promise<IpcResult<boolean>>;
  removeWorkspace: (teamId: string) => Promise<IpcResult>;
}
