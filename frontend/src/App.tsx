import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import './index.css';
import { Sidebar } from './components/Sidebar';
import { TopNav } from './components/TopNav';
import { ToastProvider } from './components/Toast';
import { AuthView } from './views/AuthView';
import { DashboardView } from './views/DashboardView';
import { NewScanView } from './views/NewScanView';
import { ProjectsView } from './views/ProjectsView';
import { ScanHistoryView } from './views/ScanHistoryView';
import { ReportsView } from './views/ReportsView';
import { SettingsView } from './views/SettingsView';
import { ApiService, getAuthToken, setAuthToken } from './services/api';
import type { UserAccount } from './types';

type ViewId = 'dashboard' | 'new-scan' | 'projects' | 'scan-history' | 'reports' | 'settings';

function App() {
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [currentView, setCurrentView] = useState<ViewId>('new-scan');
  const [activeScanId, setActiveScanId] = useState<string | null>(null);
  const [scanPhase, setScanPhase] = useState<'input' | 'running' | 'results'>('input');
  const [isNavOpen, setIsNavOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [uiZoom, setUiZoom] = useState<number>(100);
  const isViewingResults = currentView === 'new-scan' && scanPhase === 'results';

  useEffect(() => {
    if (isViewingResults) {
      setIsNavOpen(false);
    }
  }, [isViewingResults]);

  useEffect(() => {
    ApiService.setUnauthorizedHandler(() => {
      setCurrentUser(null);
      setActiveScanId(null);
      setScanPhase('input');
      setCurrentView('new-scan');
    });

    const token = getAuthToken();
    if (!token) {
      setAuthChecking(false);
      return () => ApiService.setUnauthorizedHandler(null);
    }

    ApiService.getMe()
      .then((user) => setCurrentUser(user))
      .catch(() => {
        setAuthToken(null);
        setCurrentUser(null);
      })
      .finally(() => setAuthChecking(false));

    return () => ApiService.setUnauthorizedHandler(null);
  }, []);

  const handleAuthenticated = (user: UserAccount) => {
    setCurrentUser(user);
    setActiveScanId(null);
    setScanPhase('input');
    setCurrentView('new-scan');
  };

  const handleLogout = async () => {
    await ApiService.logout();
    setCurrentUser(null);
    setActiveScanId(null);
    setScanPhase('input');
    setCurrentView('new-scan');
  };

  const handleNavigate = (view: string, scanId?: string | null) => {
    setCurrentView(view as ViewId);
    if (scanId !== undefined) {
      setActiveScanId(scanId);
      if (!scanId) setScanPhase('input');
    }
  };

  const handleOpenScanResults = (scanId: string) => {
    setActiveScanId(scanId);
    setCurrentView('new-scan');
  };

  const handleScansDeleted = (deletedIds: string[]) => {
    if (activeScanId && deletedIds.includes(activeScanId)) {
      setActiveScanId(null);
      setScanPhase('input');
    }
  };

  if (authChecking) {
    return (
      <div className="h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm font-semibold text-[#64748B]">
          <Loader2 className="w-5 h-5 animate-spin text-[#2563EB]" />
          <span>Verifying session...</span>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return <AuthView onAuthenticated={handleAuthenticated} />;
  }

  const renderContent = () => {
    switch (currentView) {
      case 'dashboard':
        return (
          <DashboardView
            key={`${currentUser.id}-dashboard`}
            onSelectScan={handleOpenScanResults}
            onStartNewScan={() => handleNavigate('new-scan', null)}
          />
        );
      case 'new-scan':
        return (
          <NewScanView
            key={currentUser.id}
            activeScanId={activeScanId}
            onScanChange={(scanId) => setActiveScanId(scanId || null)}
            onNavigateView={handleNavigate}
            onPhaseChange={setScanPhase}
          />
        );
      case 'projects':
        return (
          <ProjectsView
            key={`${currentUser.id}-projects`}
            onSelectScan={handleOpenScanResults}
            onStartNewScan={() => handleNavigate('new-scan', null)}
            onProjectDeleted={handleScansDeleted}
          />
        );
      case 'scan-history':
        return (
          <ScanHistoryView
            key={`${currentUser.id}-history`}
            activeScanId={activeScanId}
            onSelectScan={handleOpenScanResults}
            onScanDeleted={(scanId) => handleScansDeleted([scanId])}
          />
        );
      case 'reports':
        return (
          <ReportsView
            key={`${currentUser.id}-reports`}
            activeScanId={activeScanId}
            onSelectScan={handleOpenScanResults}
            onScanDeleted={(scanId) => handleScansDeleted([scanId])}
          />
        );
      case 'settings':
        return <SettingsView key={`${currentUser.id}-settings`} />;
      default:
        return (
          <NewScanView
            activeScanId={activeScanId}
            onScanChange={(scanId) => setActiveScanId(scanId)}
            onNavigateView={handleNavigate}
            onPhaseChange={setScanPhase}
          />
        );
    }
  };

  return (
    <ToastProvider>
      <div className="flex h-screen overflow-hidden bg-[#F8FAFC]">
        <Sidebar
          currentView={currentView}
          onNavigate={handleNavigate}
          activeScanId={activeScanId}
          isOpen={isNavOpen}
          iconOnly={isViewingResults}
          onClose={() => setIsNavOpen(false)}
          onExpand={() => setIsNavOpen(true)}
        />

        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <TopNav
            currentView={currentView}
            isViewingResults={isViewingResults}
            onNavigate={handleNavigate}
            user={currentUser}
            onLogout={handleLogout}
            isNavOpen={isNavOpen}
            onToggleNav={() => setIsNavOpen((open) => !open)}
            uiZoom={uiZoom}
            onZoomChange={setUiZoom}
          />

          <main className={`flex-1 min-h-0 ${isViewingResults ? 'flex flex-col overflow-hidden' : 'overflow-y-auto'}`}>
            <div
              className={isViewingResults ? 'flex-1 flex flex-col min-h-0 w-full' : undefined}
              style={uiZoom !== 100 ? { zoom: uiZoom / 100 } : undefined}
            >
              {renderContent()}
            </div>
          </main>
        </div>
      </div>
    </ToastProvider>
  );
}

export default App;
