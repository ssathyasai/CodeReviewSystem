import React from 'react';
import { LogOut, PlayCircle } from 'lucide-react';
import type { UserAccount } from '../types';

interface Props {
  currentView: string;
  onNavigate: (view: string) => void;
  user: UserAccount;
  onLogout: () => void;
}

const getInitials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

export const TopNav: React.FC<Props> = ({ currentView, onNavigate, user, onLogout }) => {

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
    <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between sticky top-0 z-10">
      {/* Title & Breadcrumbs */}
      <div>
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">AI Code Review</span>
          <span className="text-slate-300">/</span>
          <h2 className="text-base font-bold text-slate-900">{currentInfo.title}</h2>
        </div>
      </div>

      {/* Action Controls */}
      <div className="flex items-center gap-3">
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
