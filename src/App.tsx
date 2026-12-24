import React, { useState, useEffect, useRef } from 'react';
import './App.css';
import Dashboard from './pages/Dashboard';
import Help from './pages/Help';
import Settings from './pages/Settings';
import FirstRunDialog from './components/FirstRunDialog';
import { IPCService } from './services/ipcService';
import type { LocalAppSnapshot } from './contracts/appSnapshot';

const pages = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'settings', label: 'Settings' },
  { id: 'help', label: 'Help' },
] as const;

type Page = (typeof pages)[number]['id'];

const App: React.FC = () => {
  const [currentPage, setCurrentPage] = useState<Page>('dashboard');
  const [isOnline, setIsOnline] = useState(true);
  const [showFirstRun, setShowFirstRun] = useState(false);
  const [loading, setLoading] = useState(true);
  const [appVersion, setAppVersion] = useState('');
  const lastOAuthMessage = useRef<string | null>(null);
  const mainContent = useRef<HTMLElement>(null);

  useEffect(() => {
    mainContent.current?.scrollTo(0, 0);
  }, [currentPage]);

  useEffect(() => {
    const applySnapshot = (snapshot: LocalAppSnapshot | null) => {
      setIsOnline(snapshot?.daemonRunning ?? false);
      setShowFirstRun(snapshot?.isFirstRun ?? false);
      if (snapshot) setAppVersion(snapshot.appVersion);
    };

    const loadAppState = async () => {
      try {
        const snapshot = await IPCService.getSetupSnapshot();
        applySnapshot(snapshot);
      } catch (err) {
        console.error('Error loading app snapshot:', err);
        applySnapshot(null);
      } finally {
        setLoading(false);
      }
    };

    void loadAppState();

    const showOAuthResult = async () => {
      const message = (await IPCService.getTokens())?.oauthMessage || null;
      if (message && message !== lastOAuthMessage.current) setCurrentPage('settings');
      lastOAuthMessage.current = message;
    };
    void showOAuthResult();

    const cleanupSnapshot = IPCService.onAppSnapshotChanged(signal => {
      void loadAppState();
      if (signal.reason === 'setup') void showOAuthResult();
    });

    return () => {
      cleanupSnapshot?.();
    };
  }, []);

  if (loading) {
    return <div className="app-loading">Loading...</div>;
  }

  if (showFirstRun) {
    return <FirstRunDialog onComplete={() => setShowFirstRun(false)} />;
  }

  return (
    <div className="app">
      <nav className="navbar" onPointerMove={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        event.currentTarget.style.setProperty('--glass-x', `${event.clientX - bounds.left}px`);
      }} onPointerLeave={event => event.currentTarget.style.removeProperty('--glass-x')}>
        <div className="navbar-brand">
          <h1>Slack Status Bot</h1>
          <span className={`status-badge ${isOnline ? 'online' : 'offline'}`}>
            {isOnline ? 'Active' : 'Inactive'}
          </span>
        </div>
        <div className="navbar-menu">
          {pages.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`nav-button ${currentPage === id ? 'active' : ''}`}
              aria-current={currentPage === id ? 'page' : undefined}
              onClick={() => setCurrentPage(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </nav>

      <main className="main-content" ref={mainContent}>
        <div hidden={currentPage !== 'dashboard'}>
          <Dashboard active={currentPage === 'dashboard'} onOpenSettings={() => setCurrentPage('settings')} />
        </div>
        {currentPage === 'settings' && <Settings appVersion={appVersion} />}
        {currentPage === 'help' && <Help appVersion={appVersion} />}
      </main>
    </div>
  );
};

export default App;
