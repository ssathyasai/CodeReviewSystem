import React from 'react';
import { LogOut, PanelLeftClose, PanelLeftOpen, PlayCircle, ZoomIn, ZoomOut } from 'lucide-react';
import type { UserAccount } from '../types';

interface Props {
  currentView: string;
  onNavigate: (view: string) => void;
  user: UserAccount;
  onLogout: () => void;
  isNavOpen: boolean;
  onToggleNav: () => void;
  uiZoom: number;
  onZoomChange: (zoom: number) => void;
}

const getInitials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

export const TopNav: React.FC<Props> = ({
  currentView,
  onNavigate,
  user,
  onLogout,
  isNavOpen,
  onToggleNav,
  uiZoom,
  onZoomChange,
}) => {
  const getPageTitle = (view: string) => {
    const titles: Record<string, { title: string; subtitle: string }> = {
      'new-scan': { title: 'New Security Scan', subtitle: 'Submit a project via ZIP archive or GitHub repository.' },
      reports: { title: 'Security Reports & Exports', subtitle: 'Download executive compliance reports in PDF and JSON.' },
      settings: { title: 'System Configuration', subtitle: 'Scanner settings, AI model provider, and safety limits.' },
    };
    return titles[view] || { title: 'Security Pipeline', subtitle: 'AI Code Review & Quality Assurance Platform' };
  };

  const currentInfo = getPageTitle(currentView);

  return (
    <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between sticky top-0 z-10 gap-3">
      {/* Navigation Toggle + Title & Breadcrumbs */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onToggleNav}
          className="p-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 hover:text-slate-900 transition-colors cursor-pointer shrink-0"
          title={isNavOpen ? 'Close navigation' : 'Open navigation'}
          aria-label={isNavOpen ? 'Close navigation' : 'Open navigation'}
        >
          {isNavOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
        </button>

        <div className="flex items-center gap-2 min-w-0">
          <span className="hidden sm:inline text-xs font-semibold text-slate-400 uppercase tracking-wider">
            AI Code Review
          </span>
          <span className="hidden sm:inline text-slate-300">/</span>
          <h2 className="text-base font-bold text-slate-900 truncate">{currentInfo.title}</h2>
        </div>
      </div>

      {/* Action Controls */}
      <div className="flex items-center gap-2.5 shrink-0">
        {/* Global Workspace Zoom */}
        <div
          className="hidden md:flex items-center gap-1 px-2 py-1 rounded-xl border border-slate-200 bg-slate-50"
          title="Adjust workspace zoom"
        >
          <button
            type="button"
            onClick={() => onZoomChange(Math.max(85, uiZoom - 5))}
            className="p-1 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-white transition-colors cursor-pointer"
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onZoomChange(105)}
            className="px-1.5 text-[11px] font-bold font-mono text-slate-700 hover:text-blue-600 cursor-pointer"
            title="Reset zoom"
          >
            {uiZoom}%
          </button>
          <button
            type="button"
            onClick={() => onZoomChange(Math.min(135, uiZoom + 5))}
            className="p-1 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-white transition-colors cursor-pointer"
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* New Scan Button */}
        {currentView !== 'new-scan' && (
          <button
            type="button"
            onClick={() => onNavigate('new-scan')}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl shadow-xs shadow-blue-200 transition-colors cursor-pointer"
          >
            <PlayCircle className="w-3.5 h-3.5" />
            <span>New Scan</span>
          </button>
        )}

        <div className="h-6 w-px bg-slate-200 mx-1" />
        <div className="flex items-center gap-2.5 pl-1">
          <div
            className="w-8 h-8 rounded-full bg-blue-50 border border-blue-200 flex items-center justify-center font-bold text-xs text-blue-700"
            title={user.email}
          >
            {getInitials(user.full_name)}
          </div>
          <div className="hidden sm:block text-left leading-tight">
            <p className="text-xs font-bold text-slate-800 max-w-[140px] truncate">{user.full_name}</p>
            <p className="text-[11px] text-slate-400 max-w-[140px] truncate">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-red-600 hover:bg-red-50 border border-slate-200 hover:border-red-200 rounded-xl transition-colors cursor-pointer"
            title="Sign out"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Sign Out</span>
          </button>
        </div>
      </div>
    </header>
  );
};
