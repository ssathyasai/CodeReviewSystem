import React from 'react';
import {
  LayoutDashboard,
  PlayCircle,
  FolderGit2,
  History,
  FileText,
  Settings,
  ShieldCheck,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';

interface Props {
  currentView: string;
  onNavigate: (view: string) => void;
  activeScanId?: string | null;
  isOpen?: boolean;
  iconOnly?: boolean;
  onClose?: () => void;
  onExpand?: () => void;
}

export const Sidebar: React.FC<Props> = ({
  currentView,
  onNavigate,
  activeScanId,
  isOpen = true,
  iconOnly = false,
  onClose,
  onExpand,
}) => {
  const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'new-scan', label: 'New Scan', icon: PlayCircle },
    { id: 'projects', label: 'Projects', icon: FolderGit2 },
    { id: 'scan-history', label: 'Scan History', icon: History },
    { id: 'reports', label: 'Reports', icon: FileText },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const isCollapsedRail = !isOpen && iconOnly;

  return (
    <>
      {isOpen && onClose && (
        <div
          onClick={onClose}
          className="fixed inset-0 bg-slate-900/30 z-30 lg:hidden"
          aria-hidden="true"
        />
      )}
      <aside
        aria-label="Primary sidebar navigation"
        className={`bg-white flex flex-col h-screen select-none z-40 transition-all duration-200 overflow-hidden shrink-0 ${
          isOpen
            ? 'fixed inset-y-0 left-0 lg:static w-[220px] border-r border-[#E2E8F0]'
            : isCollapsedRail
            ? 'w-0 lg:w-14 border-r-0 lg:border-r lg:border-[#E2E8F0]'
            : 'w-0 border-r-0'
        }`}
      >
        {isCollapsedRail ? (
          <div className="hidden lg:flex flex-col items-center h-full py-3 gap-2">
            <button
              type="button"
              onClick={onExpand}
              className="w-9 h-9 rounded-md flex items-center justify-center text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition-colors cursor-pointer"
              title="Expand sidebar"
              aria-label="Expand sidebar"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>

            <div className="w-7 h-px bg-[#E2E8F0] my-1" />

            <nav className="flex-1 flex flex-col items-center gap-1.5 w-full px-2">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = currentView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigate(item.id)}
                    title={item.label}
                    aria-label={item.label}
                    aria-current={isActive ? 'page' : undefined}
                    className={`w-9 h-9 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-blue-50 text-[#2563EB]'
                        : 'text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100/70'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </button>
                );
              })}
            </nav>

            <div
              className="w-8 h-8 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-center text-[#2563EB]"
              title={activeScanId ? `Active Scan: ${activeScanId}` : 'No active scan'}
            >
              <ShieldCheck className="w-4 h-4" />
            </div>
          </div>
        ) : (
          <>
            {/* Brand Header */}
            <div className="h-14 px-4 border-b border-[#E2E8F0] flex items-center justify-between gap-2 min-w-[220px]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-md bg-[#2563EB] flex items-center justify-center text-white shrink-0">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <span className="text-sm font-semibold text-[#0F172A] tracking-tight block truncate">
                    AI Code Review
                  </span>
                </div>
              </div>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="p-1 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
                  title="Collapse sidebar"
                  aria-label="Collapse sidebar"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Navigation Links */}
            <nav className="flex-1 px-2.5 py-4 space-y-0.5 overflow-y-auto min-w-[220px]">
              <div className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                Workspace
              </div>
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = currentView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigate(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] font-medium transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-blue-50 text-[#2563EB] font-semibold'
                        : 'text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100/70'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isActive ? 'text-[#2563EB]' : 'text-[#64748B]'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>

            {/* Active Scan Footer */}
            <div className="p-3 border-t border-[#E2E8F0] bg-[#F8FAFC] min-w-[220px]">
              <div className="px-2.5 py-2 bg-white border border-[#E2E8F0] rounded-md">
                <div className="text-[11px] font-medium text-[#64748B]">Active Scan</div>
                <div className="text-xs font-mono font-medium text-[#0F172A] truncate mt-0.5">
                  {activeScanId || 'None selected'}
                </div>
              </div>
            </div>
          </>
        )}
      </aside>
    </>
  );
};
