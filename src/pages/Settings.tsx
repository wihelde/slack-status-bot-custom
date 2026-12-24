import React, { useState, useEffect } from 'react';
import '../styles/Settings.css';
import { IPCService } from '../services/ipcService';
import LogViewer from '../components/LogViewer';
import { StatusConfigEditor } from '../components/StatusConfigEditor';
import { DEFAULT_SOURCE_ORDER, SOURCE_CATALOG, SourceName } from '../config/sourceCatalog';
import type { WorkspaceConnectionSummary } from '../contracts/ipc';
import type { TelemetrySettings } from '../contracts/telemetry';
import { buildSetupLink } from '../contracts/setupLink';
import { applyThemePreference, readThemePreference, ThemePreference } from '../theme';

type WorkspaceAction = 'reconnect' | 'retry' | 'remove';

function workspaceStateLabel(connection: WorkspaceConnectionSummary): string {
  switch (connection.state) {
    case 'auth-required': return 'Reconnect required';
    case 'invalid': return 'Token invalid · Use a Setup Link to reconnect';
    case 'unverified': return 'Checking previous connection';
    case 'connected':
      if (connection.deliveryIssue === 'paused') return 'Delivery paused';
      if (connection.deliveryIssue === 'unavailable') return 'Unavailable';
      if (connection.refreshIssue === 'temporary') return 'Connection retrying';
      return connection.canReconnect ? 'Connected' : 'Setup Link needed for first reconnect';
  }
}

const Settings: React.FC<{ appVersion?: string }> = ({ appVersion }) => {
  const [activeTab, setActiveTab] = useState<'workspaces' | 'automation' | 'logs'>('workspaces');
  const [setupLink, setSetupLink] = useState('');
  const [webAddress, setWebAddress] = useState('');
  const [webConnecting, setWebConnecting] = useState(false);
  const [webError, setWebError] = useState('');
  const [clientId, setClientId] = useState('');
  const [workspaceId, setWorkspaceId] = useState('');
  const [generatedLink, setGeneratedLink] = useState('');
  const [showLinkGenerator, setShowLinkGenerator] = useState(false);
  const [linkGeneratorError, setLinkGeneratorError] = useState('');
  const [oauthMessage, setOAuthMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [tokens, setTokens] = useState<string[]>([]);
  const [connections, setConnections] = useState<WorkspaceConnectionSummary[]>([]);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [pendingWorkspaceAction, setPendingWorkspaceAction] = useState<{ teamId: string; action: WorkspaceAction } | null>(null);
  const [workspaceError, setWorkspaceError] = useState<{ teamId: string; message: string } | null>(null);
  const [confirmRemoval, setConfirmRemoval] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [sourceOrder, setSourceOrder] = useState<SourceName[]>([...DEFAULT_SOURCE_ORDER]);
  const [draggedSource, setDraggedSource] = useState<SourceName | null>(null);
  const [logLevel, setLogLevelState] = useState<'DEBUG' | 'INFO' | 'WARN' | 'ERROR'>('ERROR');
  const [logLevelSaving, setLogLevelSaving] = useState(false);
  const [meetingDnd, setMeetingDnd] = useState(true);
  const [meetingDndSaving, setMeetingDndSaving] = useState(false);
  const [autoLaunch, setAutoLaunch] = useState(false);
  const [autoLaunchLoading, setAutoLaunchLoading] = useState(false);
  const [telemetry, setTelemetry] = useState<TelemetrySettings | null>(null);
  const [telemetrySaving, setTelemetrySaving] = useState(false);
  const [telemetryMessage, setTelemetryMessage] = useState('');
  const [themePreference, setThemePreference] = useState<ThemePreference>(readThemePreference);

  useEffect(() => {
    loadConfig();
    return IPCService.onAppSnapshotChanged(signal => {
      if (signal.reason === 'setup') void loadConfig();
    });
  }, []);

  const loadConfig = async () => {
    try {
      const tokenData = await IPCService.getTokens();
      if (tokenData) {
        setTokens(tokenData.tokens || []);
        setConnections(tokenData.connections);
        setConnectionError(tokenData.connectionError);
        setOAuthMessage(tokenData.oauthMessage);
      }

      setMeetingDnd((await IPCService.getMeetingDnd()) ?? true);
      setTelemetry(await IPCService.getTelemetrySettings());

      // Load source order
      const order = await IPCService.getSourceOrder();
      if (order) {
        console.log('[Settings] Source order loaded:', order);
        setSourceOrder(order);
      }

      // Load log level
      const levelResult = await IPCService.getLogLevel();
      if (levelResult?.success && levelResult?.logLevel) {
        console.log('[Settings] Log level loaded:', levelResult.logLevel);
        setLogLevelState(levelResult.logLevel);
      }

      // Load auto-launch setting
      const autoLaunchStatus = await IPCService.getAutoLaunch();
      if (autoLaunchStatus !== null) {
        console.log('[Settings] Auto-launch status loaded:', autoLaunchStatus);
        setAutoLaunch(autoLaunchStatus);
      }

      setLoading(false);
    } catch (err) {
      console.error('[Settings] Error loading config:', err);
      setLoading(false);
    }
  };

  const handleOpenSetupLink = async () => {
    try {
      setError('');
      const result = await IPCService.openSetupLink(setupLink.trim());
      if (result) setError(result);
      else setSetupLink('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open Setup Link');
    }
  };

  const runWorkspaceAction = async (teamId: string, action: WorkspaceAction,
    execute: () => Promise<string | null>, fallback: string) => {
    if (pendingWorkspaceAction || webConnecting) return;
    setWorkspaceError(null);
    setPendingWorkspaceAction({ teamId, action });
    try {
      const message = await execute();
      if (message) setWorkspaceError({ teamId, message });
      else if (action === 'remove') setConfirmRemoval(null);
    } catch (error) {
      setWorkspaceError({ teamId, message: error instanceof Error ? error.message : fallback });
    } finally {
      await loadConfig();
      setPendingWorkspaceAction(null);
    }
  };

  const handleReconnect = (teamId: string) =>
    runWorkspaceAction(teamId, 'reconnect', () => IPCService.reconnectWorkspace(teamId), 'Could not reconnect workspace');

  const handleRetryDelivery = (teamId: string) =>
    runWorkspaceAction(teamId, 'retry', async () => await IPCService.retryWorkspaceDelivery(teamId)
      ? null
      : 'Delivery could not resume. If Slack requires sign-in, select Reconnect.', 'Could not retry workspace delivery');

  const handleRemoveWorkspace = (teamId: string) =>
    runWorkspaceAction(teamId, 'remove', () => IPCService.removeWorkspace(teamId), 'Could not remove workspace');

  const handleConnectWeb = async (event: React.FormEvent) => {
    event.preventDefault();
    if (webConnecting || pendingWorkspaceAction?.action === 'reconnect') return;
    setError('');
    setWebError('');
    setWebConnecting(true);
    try {
      if (await IPCService.connectWebWorkspace(webAddress.trim())) {
        setWebAddress('');
        await loadConfig();
      }
    } catch (error) {
      setWebError(error instanceof Error ? error.message : 'Could not connect Slack in the browser');
    } finally {
      setWebConnecting(false);
    }
  };

  const handleGenerateLink = () => {
    try {
      setLinkGeneratorError('');
      setGeneratedLink(buildSetupLink({ clientId: clientId.trim(), expectedTeamId: workspaceId.trim() || undefined }));
      void IPCService.observe({ kind: 'setup', outcome: 'accepted', reason: 'valid_link' });
    } catch (err) {
      void IPCService.observe({ kind: 'setup', outcome: 'rejected', reason: 'invalid_registration' });
      setLinkGeneratorError(err instanceof Error ? err.message : 'Invalid Slack registration');
    }
  };

  const handleDeleteTokens = async () => {
    try {
      setError('');
      const success = await IPCService.deleteTokens();
      if (success) {
        setTokens([]);
        setConnections([]);
        setSaved(true);
        setShowDeleteConfirm(false);
        setTimeout(() => setSaved(false), 3000);
      } else {
        setError('Failed to delete tokens');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error deleting tokens');
    }
  };

  const handleDragStart = (source: SourceName) => {
    setDraggedSource(source);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDrop = (targetSource: SourceName) => {
    if (!draggedSource || draggedSource === targetSource) return;

    const newOrder = [...sourceOrder];
    const draggedIndex = newOrder.indexOf(draggedSource);
    const targetIndex = newOrder.indexOf(targetSource);

    [newOrder[draggedIndex], newOrder[targetIndex]] = [newOrder[targetIndex], newOrder[draggedIndex]];

    setSourceOrder(newOrder);
    setDraggedSource(null);
  };

  const handleSaveSourceOrder = async () => {
    try {
      const success = await IPCService.setSourceOrder(sourceOrder);
      if (success) {
        setSaved(true);
        console.log('[Settings] Source order saved:', sourceOrder);
        setTimeout(() => setSaved(false), 3000);
      } else {
        setError('Failed to save source order');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error saving source order');
    }
  };

  const handleLogLevelChange = async (newLevel: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR') => {
    try {
      setLogLevelSaving(true);
      const result = await IPCService.setLogLevel(newLevel);
      if (result?.success) {
        setLogLevelState(newLevel);
        console.log('[Settings] Log level changed to:', newLevel);
      } else {
        setError('Failed to change log level');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error changing log level');
    } finally {
      setLogLevelSaving(false);
    }
  };

  const handleAutoLaunchChange = async (enabled: boolean) => {
    setAutoLaunchLoading(true);
    try {
      const success = await IPCService.setAutoLaunch(enabled);
      if (success) {
        setAutoLaunch(enabled);
        console.log('[Settings] Auto-launch changed to:', enabled);
      } else {
        console.error('[Settings] Failed to set auto-launch');
      }
    } catch (err) {
      console.error('[Settings] Error changing auto-launch:', err);
    } finally {
      setAutoLaunchLoading(false);
    }
  };

  const sourceLabels: Record<string, { name: string; emoji: string }> = Object.fromEntries(
    SOURCE_CATALOG.map(source => [source.id, { name: source.displayName, emoji: source.icon }])
  );

  const selectTab = (tab: typeof activeTab) => {
    setActiveTab(tab);
    document.querySelector('.main-content')?.scrollTo(0, 0);
  };

  if (loading) {
    return <div className="settings"><p>Loading...</p></div>;
  }

  return (
    <div className="settings">
      <div className="settings-header">
        <h1>Settings</h1>
        <div className="settings-tabs">
          <button 
            className={`tab-btn ${activeTab === 'workspaces' ? 'active' : ''}`}
            aria-pressed={activeTab === 'workspaces'}
            onClick={() => selectTab('workspaces')}
          >
            🔑 Workspaces
          </button>
          <button 
            className={`tab-btn ${activeTab === 'automation' ? 'active' : ''}`}
            aria-pressed={activeTab === 'automation'}
            onClick={() => selectTab('automation')}
          >
            ⚙️ Automation
          </button>
          <button 
            className={`tab-btn ${activeTab === 'logs' ? 'active' : ''}`}
            aria-pressed={activeTab === 'logs'}
            onClick={() => { if (activeTab !== 'logs') void IPCService.observe({ kind: 'ui', action: 'logs_opened' }); selectTab('logs'); }}
          >
            📋 Logs
          </button>
        </div>
      </div>

      {activeTab === 'workspaces' && (
      <>
      <div className="settings-card slack-config">
        <h2>🔑 Slack workspaces <span className="workspace-count">{connections.length || tokens.length}</span></h2>
        
        {connectionError && <p className="error-message">Slack connection storage: {connectionError}</p>}
        {oauthMessage && <p className="connection-message" role="status">{oauthMessage}</p>}
        {(connections.length > 0 || tokens.length > 0) && (
          <div className="token-display">
            <div className="token-list">
              {connections.length > 0
                ? connections.map((connection, index) => {
                    const { teamId } = connection;
                    const action = pendingWorkspaceAction?.teamId === teamId ? pendingWorkspaceAction.action : null;
                    const busy = pendingWorkspaceAction !== null || webConnecting;
                    return (
                      <div key={connection.teamId || `unverified-${index}`} className="token-item">
                        <div className="workspace-details">
                          <div className="workspace-name">{connection.state === 'invalid'
                            ? 'Previous connection'
                            : connection.teamName || connection.teamId || 'Unknown workspace'}</div>
                          <div className="workspace-meta">
                            <span>{connection.mode === 'web' ? 'Web' : 'Slack app'}</span>
                            {connection.userName && <span>{connection.userName}</span>}
                            <span className={connection.state === 'auth-required' || connection.state === 'invalid' ||
                              connection.refreshIssue === 'temporary' || connection.deliveryIssue
                              ? 'workspace-state needs-attention'
                              : 'workspace-state'}>
                              {workspaceStateLabel(connection)}
                            </span>
                          </div>
                          {workspaceError?.teamId === teamId && (
                            <p className="help-text" role="alert">{workspaceError.message}</p>
                          )}
                          {teamId && confirmRemoval === teamId && (
                            <div className="delete-confirm">
                              <p>Remove {connection.teamName || teamId} and its web sign-in from this device?</p>
                              <div className="confirm-buttons">
                                <button type="button" className="confirm-delete-btn" disabled={busy}
                                  onClick={() => void handleRemoveWorkspace(teamId)}>
                                  {action === 'remove' ? 'Removing…' : 'Remove workspace'}
                                </button>
                                <button type="button" className="cancel-btn" disabled={busy}
                                  onClick={() => setConfirmRemoval(null)}>Cancel</button>
                              </div>
                            </div>
                          )}
                        </div>
                        {teamId && confirmRemoval !== teamId && <div className="workspace-actions">
                          {connection.mode === 'web' && (connection.deliveryIssue === 'paused' || action === 'retry') && (
                            <button className="secondary-action" disabled={busy}
                              aria-label={`Retry delivery for ${connection.teamName || teamId}`}
                              onClick={() => void handleRetryDelivery(teamId)}
                            >{action === 'retry' ? 'Retrying…' : 'Retry delivery'}</button>
                          )}
                          {(action === 'reconnect' || (connection.canReconnect && connection.deliveryIssue !== 'unavailable')) && (
                            <button className="secondary-action" disabled={busy} onClick={() => void handleReconnect(teamId)}>
                              {action === 'reconnect' ? 'Reconnecting…' : 'Reconnect'}
                            </button>
                          )}
                          <button className="subtle-action danger-action" disabled={busy}
                            aria-label={`Remove ${connection.teamName || teamId} locally`}
                            onClick={() => {
                              if (connection.mode === 'web') setConfirmRemoval(teamId);
                              else void handleRemoveWorkspace(teamId);
                            }}>Remove locally</button>
                        </div>}
                      </div>
                    );
                  })
                : tokens.map((token, index) => (
                    <div key={index} className="token-item"><code>{token}</code></div>
                  ))}
            </div>
            {!showDeleteConfirm ? (
              <button className="delete-btn" onClick={() => setShowDeleteConfirm(true)}>
                Remove all connections
              </button>
            ) : (
              <div className="delete-confirm">
                <p>Remove all Slack connections from this device?</p>
                <div className="confirm-buttons">
                  <button className="confirm-delete-btn" onClick={handleDeleteTokens}>
                    Remove all
                  </button>
                  <button className="cancel-btn" onClick={() => setShowDeleteConfirm(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        
        <p className="connection-method-intro">Choose one connection method per workspace.</p>
        <section className="form-group connection-method" aria-labelledby="slack-app-method">
          <h3 id="slack-app-method">Slack app</h3>
          <p className="connection-method-description">
            Use a Setup Link from your Slack app administrator. If you manage the Slack app, select{' '}
            <button type="button" className="setup-link-toggle" aria-expanded={showLinkGenerator}
              aria-controls="setup-link-generator" onClick={() => setShowLinkGenerator(value => !value)}>Create Setup Link</button>.
          </p>
          <div id="setup-link-generator" className="setup-link-generator" hidden={!showLinkGenerator}>
            <div className="setup-link-fields">
              <div>
                <label htmlFor="client-id">Slack Client ID</label>
                <input id="client-id" className="input-field" value={clientId} aria-describedby="client-id-help"
                  onChange={event => setClientId(event.target.value)} />
                <small className="help-text" id="client-id-help">
                  Open <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">Your Apps in Slack</a>,
                  select your app, then look under <strong>Basic Information → App Credentials</strong>.
                </small>
              </div>
              <div>
                <label htmlFor="workspace-id">Workspace ID (optional)</label>
                <input id="workspace-id" className="input-field" value={workspaceId} aria-describedby="workspace-id-help"
                  onChange={event => setWorkspaceId(event.target.value)} placeholder="TXXXXXXX" />
                <small className="help-text" id="workspace-id-help">
                  Open your workspace in a browser and copy the ID starting with <code>T</code> after <code>/client/</code>.
                  This limits the link to that workspace. <a href="https://slack.com/help/articles/221769328-Locate-your-Slack-URL-or-ID"
                    target="_blank" rel="noreferrer">Find your Slack ID</a>.
                </small>
              </div>
            </div>
            <button className="secondary-action" onClick={handleGenerateLink}>Generate link</button>
            {linkGeneratorError && <div className="error-message" role="alert">{linkGeneratorError}</div>}
            {generatedLink && <div className="setup-link-output">
              <label htmlFor="generated-setup-link">Generated Setup Link</label>
              <div className="setup-link-controls">
                <input id="generated-setup-link" className="input-field" readOnly value={generatedLink} />
                <button className="secondary-action" onClick={() => void navigator.clipboard.writeText(generatedLink)
                  .catch(() => setLinkGeneratorError('Copy failed; select the link above instead'))}>Copy link</button>
              </div>
            </div>}
          </div>
          <label htmlFor="setup-link">Setup Link</label>
          <div className="setup-link-controls">
            <input id="setup-link" className="input-field" value={setupLink}
              onChange={event => setSetupLink(event.target.value)}
              placeholder="Paste a Setup Link" />
            <button className="save-btn" disabled={!setupLink.trim()}
              onClick={() => void handleOpenSetupLink()}>Connect workspace</button>
          </div>
          {error && <div className="error-message" role="alert">{error}</div>}
          {saved && <div className="success-message">✓ Connections updated</div>}
        </section>
        <form className="form-group connection-method" aria-labelledby="slack-web-method" onSubmit={handleConnectWeb}>
          <h3 id="slack-web-method">Slack web</h3>
          <p className="connection-method-description">Use your workspace address and sign in with your Slack account.</p>
          <label htmlFor="slack-web-address">Slack workspace address</label>
          <div className="setup-link-controls">
            <input id="slack-web-address" className="input-field" value={webAddress}
              onChange={event => setWebAddress(event.target.value)} placeholder="workspace.slack.com"
              autoCapitalize="none" spellCheck={false} disabled={webConnecting} />
            <button type="submit" className="secondary-action"
              disabled={!webAddress.trim() || webConnecting || pendingWorkspaceAction?.action === 'reconnect'}>
              {webConnecting ? 'Waiting for Slack sign-in…' : 'Connect with Slack web'}
            </button>
          </div>
          {webError && <div className="error-message" role="alert">{webError}</div>}
        </form>
      </div>
      </>
      )}

      {activeTab === 'automation' && (
      <>
      {error && <div className="error-message" role="alert">{error}</div>}
      <div className="settings-card appearance-setting">
        <h2>🌓 Appearance</h2>
        <label htmlFor="theme-preference">Theme</label>
        <select id="theme-preference" value={themePreference} onChange={event => {
          const preference = event.target.value as ThemePreference;
          setThemePreference(preference);
          applyThemePreference(preference);
        }}>
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </div>
      <div className="settings-card">
        <h2>Meetings</h2>
        <label className="setting-label">
          <input type="checkbox" className="checkbox-input" checked={meetingDnd} disabled={meetingDndSaving} onChange={async event => {
            const enabled = event.target.checked;
            setMeetingDndSaving(true);
            setError('');
            if (await IPCService.setMeetingDnd(enabled)) setMeetingDnd(enabled);
            else setError('Could not save meeting preference. Please try again.');
            setMeetingDndSaving(false);
          }} />
          <span className="checkbox-text">Automatically enable Do Not Disturb during meetings</span>
        </label>
      </div>
      <div className="settings-card">
        <h2>🎵 Source Priority</h2>
        <p className="priority-info">
          Drag sources to choose which status wins when several are active.
        </p>
        <div className="source-priority-list">
          {sourceOrder.map((source) => (
            <div
              key={source}
              className={`priority-item ${draggedSource === source ? 'dragging' : ''}`}
              draggable
              onDragStart={() => handleDragStart(source)}
              onDragOver={handleDragOver}
              onDrop={() => handleDrop(source)}
            >
              <span className="drag-handle">⋮⋮</span>
              <span className={`source-emoji ${source === 'spotify' || source === 'appleMusic' ? 'music-source-icon' : ''}`}>{sourceLabels[source]?.emoji}</span>
              <span className="source-name">{sourceLabels[source]?.name}</span>
            </div>
          ))}
        </div>
        <button className="save-btn" onClick={handleSaveSourceOrder}>
          💾 Save Priority
        </button>
      </div>

      <div className="settings-card">
        <h2>📝 Status Configuration</h2>
        <StatusConfigEditor />
      </div>

        <div className="settings-card">
          <h2>🚀 Startup</h2>
          <div className="system-setting">
            <label htmlFor="auto-launch" className="setting-label">
              <input 
                id="auto-launch"
                type="checkbox"
                checked={autoLaunch}
                onChange={(e) => handleAutoLaunchChange(e.target.checked)}
                disabled={autoLaunchLoading}
                className="checkbox-input"
              />
              <span className="checkbox-text">Start App when computer boots</span>
            </label>
          </div>
        </div>
        <section className="settings-card telemetry-settings" aria-labelledby="telemetry-heading">
          <h2 id="telemetry-heading">Usage and diagnostics</h2>
          <label className="setting-label">
            <input type="checkbox" className="checkbox-input" aria-describedby="telemetry-description"
              checked={telemetry?.enabled ?? false}
              disabled={!telemetry || telemetrySaving} onChange={async event => {
                const enabled = event.target.checked;
                setTelemetrySaving(true);
                setTelemetryMessage('');
                const result = await IPCService.setTelemetryEnabled(enabled);
                if (result) setTelemetry(result);
                else setTelemetryMessage('Could not save collection preference. Please try again.');
                setTelemetrySaving(false);
              }} />
            <span className="checkbox-text">Share usage statistics and error diagnostics</span>
          </label>
          <p id="telemetry-description" className="setting-description">
            Help improve the app via PostHog. No Slack identities, status text or song details are sent.
          </p>
          {telemetry ? <div className="form-group telemetry-reference">
            <label htmlFor="diagnostic-id">Diagnostic ID</label>
            <div className="setup-link-controls">
              <input id="diagnostic-id" className="input-field" readOnly value={telemetry.diagnosticId} />
              <button className="secondary-action" aria-label="Copy diagnostic ID" onClick={async () => {
                try {
                  await navigator.clipboard.writeText(telemetry.diagnosticId);
                  setTelemetryMessage('Diagnostic ID copied');
                  void IPCService.observe({ kind: 'ui', action: 'diagnostic_id_copied' });
                } catch {
                  setTelemetryMessage('Copy failed; select the diagnostic ID instead.');
                }
              }}>Copy</button>
            </div>
          </div> : <p className="help-text">Collection settings unavailable. Please reopen Settings.</p>}
          {telemetryMessage && <p className="help-text" role="status">{telemetryMessage}</p>}
        </section>
        <p className="settings-about">Slack Status Bot{appVersion ? ` v${appVersion}` : ''} · <a href="mailto:slackbot@wihel.de" onClick={() => void IPCService.observe({ kind: 'ui', action: 'support_opened' })}>Support</a></p>
        </>
      )}

      {activeTab === 'logs' && (
        <>
        <div className="settings-card">
          <h2>🔍 Log Level</h2>
          <div className="log-level-selector">
            <div className="log-levels">
              <button 
                className={`log-level-btn ${logLevel === 'DEBUG' ? 'active' : ''}`}
                onClick={() => handleLogLevelChange('DEBUG')}
                disabled={logLevelSaving}
              >
                🔧 DEBUG
                <small>Show all messages</small>
              </button>
              <button 
                className={`log-level-btn ${logLevel === 'INFO' ? 'active' : ''}`}
                onClick={() => handleLogLevelChange('INFO')}
                disabled={logLevelSaving}
              >
                ℹ️ INFO
                <small>Normal operations</small>
              </button>
              <button 
                className={`log-level-btn ${logLevel === 'WARN' ? 'active' : ''}`}
                onClick={() => handleLogLevelChange('WARN')}
                disabled={logLevelSaving}
              >
                ⚠️ WARN
                <small>Warnings & errors only</small>
              </button>
              <button 
                className={`log-level-btn ${logLevel === 'ERROR' ? 'active' : ''}`}
                onClick={() => handleLogLevelChange('ERROR')}
                disabled={logLevelSaving}
              >
                ❌ ERROR
                <small>Errors only (default)</small>
              </button>
            </div>
          </div>
        </div>

        <div className="settings-card logs-card">
          <LogViewer />
        </div>
        </>
      )}
    </div>
  );
};

export default Settings;
