import React, { useCallback, useEffect, useRef, useState } from 'react';
import '../styles/Dashboard.css';
import { IPCService } from '../services/ipcService';
import { CustomStatusConfig, getDefaultStatusConfiguration } from '../config/statusConfig';
import { buildSourceDisplayStates, SOURCE_ICONS, SOURCE_LABELS, SourceDisplayState, SourceName } from '../config/sourceCatalog';
import type { AppSnapshot, WorkspaceStatusSnapshot } from '../contracts/appSnapshot';
import HolidayModal from '../components/HolidayModal';

type ConfirmedWorkspace = {
  profile: NonNullable<WorkspaceStatusSnapshot['profile']>;
  confirmedAt: Date;
};

function workspaceAccountKey({ teamId, userName }: WorkspaceStatusSnapshot): string | null {
  return teamId ? JSON.stringify([teamId, userName]) : null;
}

function ConfirmationTime({ date }: { date: Date }) {
  return <>Last confirmed at <time dateTime={date.toISOString()} title={date.toLocaleString()}>{date.toLocaleTimeString()}</time></>;
}

const Dashboard: React.FC<{ active?: boolean; onOpenSettings?: () => void }> = ({ active = true, onOpenSettings }) => {
  const [sources, setSources] = useState<SourceDisplayState[]>(buildSourceDisplayStates());

  const [currentStatus, setCurrentStatus] = useState<{ emoji: string; text: string; confirmedAt: Date } | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceStatusSnapshot[]>([]);
  const [confirmedWorkspaces, setConfirmedWorkspaces] = useState(new Map<string, ConfirmedWorkspace>());
  const [tokensConfigured, setTokensConfigured] = useState(false);
  const [daemonRunning, setDaemonRunning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [pendingPresence, setPendingPresence] = useState<'online' | 'away' | null>(null);
  const [presenceFailed, setPresenceFailed] = useState(false);
  const presenceInFlight = useRef(false);
  const inFlight = useRef<Promise<void> | null>(null);
  const refreshPending = useRef(false);
  const [showHolidayModal, setShowHolidayModal] = useState(false);
  const [statusConfig, setStatusConfig] = useState<CustomStatusConfig[]>([]);
  const [updateAvailable, setUpdateAvailable] = useState<{ version: string; releaseDate: string } | null>(null);

  const applyAppSnapshot = useCallback((snapshot: AppSnapshot) => {
    const confirmedAt = new Date();
    const workspaces = snapshot.workspaces ?? [];
    setTokensConfigured(snapshot.setup.tokensConfigured);
    if (!snapshot.setup.tokensConfigured) {
      setCurrentStatus(null);
    } else if (snapshot.status.confirmed !== false) {
      setCurrentStatus({ emoji: snapshot.status.emoji, text: snapshot.status.text, confirmedAt });
    }
    setRefreshFailed(snapshot.setup.tokensConfigured && snapshot.status.confirmed === false);
    setWorkspaces(workspaces);
    setConfirmedWorkspaces(previous => {
      const current = new Map<string, ConfirmedWorkspace>();
      for (const workspace of workspaces) {
        const key = workspaceAccountKey(workspace);
        if (!key) continue;
        const lastConfirmed = workspace.health === 'reachable' && workspace.profile
          ? { profile: workspace.profile, confirmedAt }
          : previous.get(key);
        if (lastConfirmed) current.set(key, lastConfirmed);
      }
      return current;
    });
    setDaemonRunning(snapshot.daemon.running);
    setSources(buildSourceDisplayStates(snapshot.sources));
    setUpdateAvailable(snapshot.update);
  }, []);

  const refreshDashboardState = useCallback(() => {
    // Keep at most one read in flight, with one follow-up when a change arrives during it.
    refreshPending.current = true;
    if (inFlight.current) return inFlight.current;

    setRefreshing(true);
    const refresh = async () => {
      try {
        do {
          refreshPending.current = false;
          try {
            const snapshot = await IPCService.getAppSnapshot();
            if (!snapshot) throw new Error('App snapshot unavailable');
            applyAppSnapshot(snapshot);
          } catch (error) {
            console.error('Error loading dashboard snapshot:', error);
            setRefreshFailed(true);
          }
          setLoading(false);
        } while (refreshPending.current);
      } finally {
        inFlight.current = null;
        setRefreshing(false);
      }
    };

    inFlight.current = Promise.resolve().then(refresh);
    return inFlight.current;
  }, [applyAppSnapshot]);

  useEffect(() => {
    if (!active) {
      setShowHolidayModal(false);
      return;
    }
    void refreshDashboardState();
    loadStatusConfiguration();

    const cleanupSnapshot = IPCService.onAppSnapshotChanged((signal) => {
      console.log('[Dashboard] Refreshing renderer state from app snapshot', signal);
      void refreshDashboardState();
    });

    const cleanupHoliday = IPCService.onOpenHolidayModal(() => {
      console.log('[Dashboard] Received open-holiday-modal event from tray');
      setShowHolidayModal(true);
    });

    return () => {
      refreshPending.current = false;
      cleanupSnapshot?.();
      cleanupHoliday?.();
    };
  }, [active, refreshDashboardState]);

  const loadStatusConfiguration = async () => {
    try {
      const config = await IPCService.getStatusConfiguration();
      if (config) {
        setStatusConfig(config);
      } else {
        setStatusConfig(getDefaultStatusConfiguration());
      }
    } catch (error) {
      console.error('Error loading status configuration:', error);
      setStatusConfig(getDefaultStatusConfiguration());
    }
  };

  const getStatusById = (id: string): CustomStatusConfig | undefined => {
    const found = statusConfig.find(s => s.id === id);
    if (!found) {
      const defaults = getDefaultStatusConfiguration();
      return defaults.find(s => s.id === id);
    }
    return found;
  };

  const handleToggleSource = async (sourceName: SourceName) => {
    const source = sources.find(s => s.name === sourceName);
    if (source) {
      await IPCService.toggleSource(sourceName, !source.enabled);
      await refreshDashboardState();
    }
  };

  const handlePresenceChange = async (presence: 'online' | 'away') => {
    if (presenceInFlight.current) return;
    presenceInFlight.current = true;
    setPendingPresence(presence);
    setPresenceFailed(false);
    try {
      const success = await (presence === 'online' ? IPCService.goOnline() : IPCService.goAway());
      setPresenceFailed(!success);
    } catch {
      setPresenceFailed(true);
    } finally {
      presenceInFlight.current = false;
      setPendingPresence(null);
      void refreshDashboardState();
    }
  };

  const handleSetStatus = async (emoji: string, message: string) => {
    await IPCService.setStatus(emoji, message);
    await refreshDashboardState();
  };

  const handleSetHoliday = async (returnDate: string) => {
    await IPCService.setHoliday(returnDate);
    await refreshDashboardState();
  };

  React.useEffect(() => {
    if (!active || !updateAvailable) return;
    let observed = false;
    const observe = () => {
      if (!observed && document.visibilityState === 'visible') {
        observed = true;
        void IPCService.observe({ kind: 'update', action: 'banner_shown', target_version: updateAvailable.version });
      }
    };
    observe();
    document.addEventListener('visibilitychange', observe);
    return () => document.removeEventListener('visibilitychange', observe);
  }, [active, updateAvailable?.version]);

  if (loading) {
    return <div className="dashboard"><p>Loading...</p></div>;
  }

  return (
    <div className="dashboard">
      {updateAvailable && (
        <div className="update-banner">
          <div className="update-content">
            <span className="update-icon">🚀</span>
            <div className="update-text">
              <strong>Update available!</strong>
              <p>Version {updateAvailable.version} is ready to install</p>
            </div>
            <a 
              href={`https://gitlab.com/wihel_de/slack-status-bot-custom/-/releases/v${updateAvailable.version}`}
              target="_blank"
              rel="noopener noreferrer"
              className="update-link"
              onClick={() => void IPCService.observe({ kind: 'update', action: 'link_opened', target_version: updateAvailable.version })}
            >
              Download
            </a>
            <button 
              className="update-close"
              onClick={() => { void IPCService.observe({ kind: 'update', action: 'dismissed', target_version: updateAvailable.version }); setUpdateAvailable(null); }}
              title="Dismiss"
            >
              ✕
            </button>
          </div>
        </div>
      )}
      
      <div className="dashboard-header">
        <h1>Dashboard</h1>
      </div>

      <div className="dashboard-card">
        <h2>Current Status</h2>
        <div className="current-status-display">
          <span className="status-text">{currentStatus
            ? currentStatus.text || 'No status'
            : tokensConfigured || refreshFailed ? 'Unavailable' : 'Online'}</span>
          {currentStatus?.emoji && <span className="status-emoji">{currentStatus.emoji}</span>}
          {(refreshing || refreshFailed) && (
            <span className="status-freshness" role="status">
              {refreshing ? 'Updating…' : 'Could not refresh'}
              {currentStatus && <> · <ConfirmationTime date={currentStatus.confirmedAt} /></>}
            </span>
          )}
        </div>
        {workspaces.length > 0 && (
          <div className="workspace-section">
            <h3>Workspaces <span>{workspaces.length}</span></h3>
            <ul aria-label="Workspace statuses" className="workspace-statuses">
              {workspaces.map((workspace, index) => {
                const profile = workspace.health === 'reachable' ? workspace.profile : null;
                const accountKey = workspaceAccountKey(workspace);
                const lastConfirmed = !profile && accountKey ? confirmedWorkspaces.get(accountKey) : undefined;
                const matchesCurrent = profile && !refreshFailed && currentStatus && (currentStatus.emoji || currentStatus.text)
                  && profile.status_emoji === currentStatus.emoji
                  && profile.status_text === currentStatus.text;
                return (
                  <li key={workspace.teamId || index} className="workspace-status-row">
                    <strong className="workspace-name">{workspace.teamName || workspace.teamId || 'Unverified workspace'}</strong>
                    <span className="workspace-observation">
                      {profile
                        ? matchesCurrent
                          ? 'Same status'
                          : <><span>{profile.status_text || 'No status'}</span>{profile.status_emoji && <span className="workspace-emoji">{profile.status_emoji}</span>}</>
                        : workspace.connectionIssue === 'reauthentication-required' ? 'Reconnect in Settings'
                          : workspace.connectionIssue && workspace.connectionIssue !== 'unavailable' ? 'Delivery paused' : 'Unavailable'}
                      {!profile && onOpenSettings && workspace.connectionIssue &&
                        !['unavailable', 'reauthentication-required'].includes(workspace.connectionIssue) && (
                          <button type="button" className="workspace-settings-link" onClick={onOpenSettings}
                            aria-label={`Open Settings to retry delivery for ${workspace.teamName || workspace.teamId}`}>
                            Retry in Settings
                          </button>
                        )}
                      {lastConfirmed && (
                        <span className="workspace-confirmation">
                          <ConfirmationTime date={lastConfirmed.confirmedAt} /> · {lastConfirmed.profile.status_text || 'No status'}
                          {lastConfirmed.profile.status_emoji && <> <span className="workspace-emoji">{lastConfirmed.profile.status_emoji}</span></>}
                        </span>
                      )}
                    </span>
                    <span className="workspace-delivery">
                      {workspace.delivery.profile && <span>Profile {workspace.delivery.profile}</span>}
                      {workspace.delivery.presence && <span>Presence {workspace.delivery.presence}</span>}
                      {workspace.delivery.dnd && <span>DND {workspace.delivery.dnd}</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <div className="status-control">
          <span>Set presence</span>
          <div className="button-group" aria-live="polite">
            <button
              type="button"
              className="status-btn online"
              onClick={() => void handlePresenceChange('online')}
              disabled={pendingPresence !== null}
              title="Go Online"
            >
              {pendingPresence === 'online' ? 'Setting online…' : 'Online'}
            </button>
            <button
              type="button"
              className="status-btn away"
              onClick={() => void handlePresenceChange('away')}
              disabled={pendingPresence !== null}
              title="Go Away"
            >
              {pendingPresence === 'away' ? 'Setting away…' : 'Away'}
            </button>
          </div>
        </div>
        {presenceFailed && (
          <p className="presence-error" role="alert">
            Could not confirm the update. Check workspace delivery or{' '}
            {onOpenSettings ? (
              <button type="button" className="workspace-settings-link" onClick={onOpenSettings}>open Settings</button>
            ) : 'check connections in Settings'}.
          </p>
        )}
      </div>

      <div className={`dashboard-card ${!daemonRunning ? 'disabled-card' : ''}`}>
        <h2>Active Sources</h2>
        {!daemonRunning && (
          <div className="sources-disabled-notice">
            ⚠️ Connect a Slack workspace in Settings to enable source tracking
          </div>
        )}
        <div className={`sources-grid ${!daemonRunning ? 'disabled' : ''}`}>
          {sources.map((source) => (
            <div key={source.name} className={`source-item ${source.isActive ? 'active' : ''}`}>
              <div className="source-header">
                <h3><span className={source.name === 'spotify' || source.name === 'appleMusic' ? 'music-source-icon' : undefined}>{SOURCE_ICONS[source.name]}</span> {SOURCE_LABELS[source.name]}</h3>
                <label className={`toggle ${!daemonRunning ? 'disabled' : ''}`}>
                  <input
                    type="checkbox"
                    aria-label={`Enable ${SOURCE_LABELS[source.name]}`}
                    checked={source.enabled}
                    onChange={() => handleToggleSource(source.name)}
                    disabled={!daemonRunning}
                  />
                  <span className="slider"></span>
                </label>
              </div>
              <div className={`source-status ${source.isActive ? 'active' : 'inactive'}`}>
                {source.isActive ? '✓ Active' : '○ Inactive'}
              </div>
              {source.message && (
                <div className="source-message">{source.message}</div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="dashboard-card">
        <h2>Quick Actions</h2>
        <div className="actions-grid">
          {(() => {
            const breakStatus = getStatusById('break');
            return (
              <button
                className="action-btn break"
                onClick={() => breakStatus && handleSetStatus(breakStatus.emoji, breakStatus.message)}
                title="Take a break"
              >
                ☕ Break
              </button>
            );
          })()}
          {(() => {
            const meetingStatus = getStatusById('meeting');
            return (
              <button
                className="action-btn meeting"
                onClick={() => meetingStatus && handleSetStatus(meetingStatus.emoji, meetingStatus.message)}
                title="In a meeting"
              >
                📞 Meeting
              </button>
            );
          })()}
          {(() => {
            const focusStatus = getStatusById('focus');
            return (
              <button
                className="action-btn focus"
                onClick={() => focusStatus && handleSetStatus(focusStatus.emoji, focusStatus.message)}
                title="Focus mode"
              >
                🎯 Focus
              </button>
            );
          })()}
          {(() => {
            const travelStatus = getStatusById('travel');
            return (
              <button
                className="action-btn travel"
                onClick={() => travelStatus && handleSetStatus(travelStatus.emoji, travelStatus.message)}
                title="Traveling"
              >
                ✈️ Travel
              </button>
            );
          })()}
          {(() => {
            const sickStatus = getStatusById('sick');
            return (
              <button
                className="action-btn sick"
                onClick={() => sickStatus && handleSetStatus(sickStatus.emoji, sickStatus.message)}
                title="Out sick"
              >
                🤒 Sick
              </button>
            );
          })()}
          <button
            className="action-btn holiday"
            onClick={() => setShowHolidayModal(true)}
            title="On holiday"
          >
            🏖️ Holiday
          </button>
          {(() => {
            const remeetStatus = getStatusById('remeet');
            return (
              <button
                className="action-btn remeet"
                onClick={() => remeetStatus && handleSetStatus(remeetStatus.emoji, remeetStatus.message)}
                title="Remeet"
              >
                🔄 Remeet
              </button>
            );
          })()}
          {(() => {
            const dogStatus = getStatusById('dog');
            return (
              <button
                className="action-btn dog"
                onClick={() => dogStatus && handleSetStatus(dogStatus.emoji, dogStatus.message)}
                title="With dog"
              >
                🐕 Dog
              </button>
            );
          })()}
        </div>
      </div>

      <HolidayModal
        isOpen={active && showHolidayModal}
        onClose={() => setShowHolidayModal(false)}
        onSetHoliday={handleSetHoliday}
      />
    </div>
  );
};

export default Dashboard;
