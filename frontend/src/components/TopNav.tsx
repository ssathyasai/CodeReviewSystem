import React from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';

interface Props {
  currentView: string;
  isViewingResults?: boolean;
  isNavOpen: boolean;
  onToggleNav: () => void;
}

export const TopNav: React.FC<Props> = ({
  currentView,
  isViewingResults = false,
  isNavOpen,
  onToggleNav,
}) => {
  const getPageTitle = (view: string): string => {
    if (view === 'new-scan' && isViewingResults) return 'Scan Results';
    const titles: Record<string, string> = {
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
    </header>
  );
};
