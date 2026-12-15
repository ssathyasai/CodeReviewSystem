import React from 'react';
import { LogOut, PanelLeftClose, PanelLeftOpen, PlayCircle, ZoomIn, ZoomOut } from 'lucide-react';
import type { UserAccount } from '../types';

interface Props {
  currentView: string;
  isViewingResults?: boolean;
  onNavigate: (view: string, scanId?: string | null) => void;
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
  isViewingResults = false,
  onNavigate,
  user,
  onLogout,
  isNavOpen,
  onToggleNav,
  uiZoom,
  onZoomChange,
}) => {
  const getPageTitle = (view: string): string => {
    if (view === 'new-scan' && isViewingResults) return 'Scan Results';
    const titles: Record<string, string> = {
      dashboard: 'Dashboard',
      'new-scan': 'New Security Scan',
      projects: 'Projects',
      'scan-history': 'Scan History',
      reports: 'Reports',
      settings: 'Settings',
    };
    return titles[view] || 'AI Code Review System';
  };

  const title = getPageTitle(currentView);

  return (
    <header className="h-14 bg-white border-b border-[#E2E8F0] px-4 sm:px-6 flex items-center justify-between sticky top-0 z-10 gap-3 shrink-0">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onToggleNav}
          className="p-1.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-[#64748B] hover:text-[#0F172A] transition-colors cursor-pointer shrink-0"
          title={isNavOpen ? 'Collapse navigation' : 'Expand navigation'}
          aria-label={isNavOpen ? 'Collapse navigation' : 'Expand navigation'}
        >
          {isNavOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
        </button>

        <div className="flex items-center gap-2 min-w-0">
          <span className="hidden sm:inline text-xs font-medium text-[#64748B]">
            AI Code Review System
          </span>
          <span className="hidden sm:inline text-slate-300">/</span>
          <h1 className="text-sm font-semibold text-[#0F172A] truncate">{title}</h1>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {/* Compact Zoom Control */}
        <div
          className="hidden md:flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC]"
          title="Adjust interface zoom"
        >
          <button
            type="button"
            onClick={() => onZoomChange(Math.max(85, uiZoom - 5))}
            className="p-1 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-white cursor-pointer"
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onZoomChange(100)}
            className="px-1 text-[11px] font-mono font-medium text-[#0F172A] hover:text-[#2563EB] cursor-pointer"
            title="Reset zoom"
          >
            {uiZoom}%
          </button>
          <button
            type="button"
            onClick={() => onZoomChange(Math.min(125, uiZoom + 5))}
            className="p-1 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-white cursor-pointer"
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('new-scan', null)}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-medium rounded-md transition-colors cursor-pointer"
        >
          <PlayCircle className="w-3.5 h-3.5" />
          <span>New Scan</span>
        </button>

        <div className="h-5 w-px bg-[#E2E8F0] mx-0.5" />

        <div className="flex items-center gap-2">
          <div
            className="w-7 h-7 rounded-full bg-blue-50 border border-blue-200 flex items-center justify-center font-semibold text-xs text-[#2563EB]"
            title={user.email}
          >
            {getInitials(user.full_name)}
          </div>
          <div className="hidden lg:block text-left leading-tight">
            <p className="text-xs font-medium text-[#0F172A] max-w-[130px] truncate">{user.full_name}</p>
            <p className="text-[11px] text-[#64748B] max-w-[130px] truncate">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#64748B] hover:text-[#DC2626] hover:bg-red-50 border border-[#E2E8F0] rounded-md transition-colors cursor-pointer"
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
