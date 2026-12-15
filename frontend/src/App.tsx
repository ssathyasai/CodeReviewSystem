import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import './index.css';
import { Sidebar } from './components/Sidebar';
import { TopNav } from './components/TopNav';
import { AuthView } from './views/AuthView';
import { NewScanView } from './views/NewScanView';
import { ReportsView } from './views/ReportsView';
import { SettingsView } from './views/SettingsView';
import { ApiService, getAuthToken, setAuthToken } from './services/api';
import type { UserAccount } from './types';

type ViewId = 'new-scan' | 'reports' | 'settings';

function App() {
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [currentView, setCurrentView] = useState<ViewId>('new-scan');
  const [activeScanId, setActiveScanId] = useState<string | null>(null);
  const [isNavOpen, setIsNavOpen] = useState<boolean>(true);
  const [uiZoom, setUiZoom] = useState<number>(105);

  useEffect(() => {
    ApiService.setUnauthorizedHandler(() => {
      setCurrentUser(null);
      setActiveScanId(null);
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
    setCurrentView('new-scan');
  };

  const handleLogout = async () => {
    await ApiService.logout();
    setCurrentUser(null);
    setActiveScanId(null);
    setCurrentView('new-scan');
  };

  const handleNavigate = (view: string, scanId?: string) => {
    setCurrentView(view as ViewId);
    if (scanId) setActiveScanId(scanId);
  };

  const handleSelectScanFromReports = (scanId: string) => {
    setActiveScanId(scanId);
    setCurrentView('new-scan');
  };

  if (authChecking) {
    return (
      <div className="h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-600">
          <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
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
      case 'new-scan':
        return (
          <NewScanView
            key={currentUser.id}
            activeScanId={activeScanId}
            onScanChange={(scanId) => setActiveScanId(scanId || null)}
          />
        );
      case 'reports':
        return (
          <ReportsView
            key={`${currentUser.id}-reports`}
            activeScanId={activeScanId}
            onSelectScan={handleSelectScanFromReports}
          />
        );
      case 'settings':
        return <SettingsView key={`${currentUser.id}-settings`} />;
      default:
        return (
          <NewScanView
            activeScanId={activeScanId}
            onScanChange={(scanId) => setActiveScanId(scanId)}
          />
        );
    }
  };

  return (
    <div className="flex h-screen overflow-hidden bg-[#F8FAFC]">
      {/* Collapsible Sidebar - Only 3 views: New Scan, Reports, Settings */}
      <Sidebar
        currentView={currentView}
        onNavigate={handleNavigate}
        activeScanId={activeScanId}
        isOpen={isNavOpen}
        onClose={() => setIsNavOpen(false)}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <TopNav
          currentView={currentView}
          onNavigate={handleNavigate}
          user={currentUser}
          onLogout={handleLogout}
          isNavOpen={isNavOpen}
          onToggleNav={() => setIsNavOpen((open) => !open)}
          uiZoom={uiZoom}
          onZoomChange={setUiZoom}
        />

        {/* Scrollable Page Content */}
        <main className="flex-1 overflow-y-auto">
          <div style={{ zoom: uiZoom / 100 }}>{renderContent()}</div>
        </main>
      </div>
    </div>
  );
}

export default App;
