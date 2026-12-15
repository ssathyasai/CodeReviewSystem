import React, { useEffect, useRef, useState } from 'react';
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, X } from 'lucide-react';

interface Props {
  leftTitle: string;
  rightTitle: string;
  topToolbar?: React.ReactNode;
  leftPanel: React.ReactNode;
  centerPanel: React.ReactNode;
  rightPanel: React.ReactNode;
  bottomPanel?: React.ReactNode;
}

export const IdeWorkspaceShell: React.FC<Props> = ({
  leftTitle,
  rightTitle,
  topToolbar,
  leftPanel,
  centerPanel,
  rightPanel,
  bottomPanel,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [leftPct, setLeftPct] = useState(20);
  const [rightPct, setRightPct] = useState(30);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const draggingRef = useRef<'left' | 'right' | null>(null);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;

      if (draggingRef.current === 'left') {
        const pct = ((e.clientX - rect.left) / rect.width) * 100;
        setLeftPct(Math.max(14, Math.min(35, pct)));
      } else if (draggingRef.current === 'right') {
        const pct = ((rect.right - e.clientX) / rect.width) * 100;
        setRightPct(Math.max(20, Math.min(45, pct)));
      }
    };
    const onUp = () => {
      draggingRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const centerPct = Math.max(25, 100 - (leftOpen ? leftPct : 0) - (rightOpen ? rightPct : 0));

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-white">
      {/* Compact Sub-bar for Panel Toggles + Optional Module Filter Pills */}
      <div className="px-3 py-1.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setLeftOpen((o) => !o)}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium bg-white border border-[#E2E8F0] rounded text-[#0F172A] hover:bg-slate-50 cursor-pointer"
            title={leftOpen ? `Hide ${leftTitle}` : `Show ${leftTitle}`}
          >
            {leftOpen ? <PanelLeftClose className="w-3.5 h-3.5 text-[#64748B]" /> : <PanelLeftOpen className="w-3.5 h-3.5 text-[#2563EB]" />}
            <span>{leftTitle}</span>
          </button>
          {topToolbar}
        </div>

        <div className="flex items-center gap-2">
          {/* Desktop Right Panel Toggle */}
          <button
            type="button"
            onClick={() => setRightOpen((o) => !o)}
            className="hidden lg:inline-flex items-center gap-1 px-2 py-1 text-xs font-medium bg-white border border-[#E2E8F0] rounded text-[#0F172A] hover:bg-slate-50 cursor-pointer"
          >
            <span>{rightTitle}</span>
            {rightOpen ? <PanelRightClose className="w-3.5 h-3.5 text-[#64748B]" /> : <PanelRightOpen className="w-3.5 h-3.5 text-[#2563EB]" />}
          </button>
          {/* Mobile / Tablet Drawer Toggle */}
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            className="lg:hidden inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#2563EB] text-white rounded cursor-pointer"
          >
            <PanelRightOpen className="w-3.5 h-3.5" />
            <span>{rightTitle}</span>
          </button>
        </div>
      </div>

      {/* Main Three-Panel Row */}
      <div ref={containerRef} className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* LEFT PANEL */}
        {leftOpen && (
          <div
            style={{ width: `${leftPct}%` }}
            className="hidden md:flex flex-col min-w-[180px] max-w-[380px] border-r border-[#E2E8F0] overflow-hidden shrink-0"
          >
            {leftPanel}
          </div>
        )}
        {leftOpen && (
          <div className="md:hidden fixed inset-y-0 left-0 z-50 w-72 bg-white border-r border-[#E2E8F0] shadow-xl flex flex-col">
            <div className="px-3 py-2 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0F172A]">{leftTitle}</span>
              <button
                type="button"
                onClick={() => setLeftOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0F172A] rounded cursor-pointer"
                aria-label={`Close ${leftTitle}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-hidden">{leftPanel}</div>
          </div>
        )}

        {/* Left Resize Handle */}
        {leftOpen && (
          <div
            onMouseDown={() => {
              draggingRef.current = 'left';
            }}
            className="hidden md:block w-1 cursor-col-resize hover:bg-[#2563EB]/40 transition-colors shrink-0"
            title="Drag to resize explorer"
          />
        )}

        {/* CENTER PANEL */}
        <div
          style={{ width: `${centerPct}%` }}
          className="flex-1 flex flex-col min-w-0 overflow-hidden"
        >
          {centerPanel}
        </div>

        {/* Right Resize Handle */}
        {rightOpen && (
          <div
            onMouseDown={() => {
              draggingRef.current = 'right';
            }}
            className="hidden lg:block w-1 cursor-col-resize hover:bg-[#2563EB]/40 transition-colors shrink-0"
            title="Drag to resize details panel"
          />
        )}

        {/* RIGHT PANEL (Desktop inline) */}
        {rightOpen && (
          <div
            style={{ width: `${rightPct}%` }}
            className="hidden lg:flex flex-col min-w-[260px] max-w-[560px] border-l border-[#E2E8F0] overflow-hidden shrink-0"
          >
            {rightPanel}
          </div>
        )}
      </div>

      {/* BOTTOM PROBLEMS PANEL */}
      {bottomPanel}

      {/* Mobile / Smaller Screen Right Panel Drawer */}
      {mobileDrawerOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex justify-end bg-slate-900/30"
          onClick={() => setMobileDrawerOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white h-full border-l border-[#E2E8F0] shadow-xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-3.5 py-2 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0F172A]">{rightTitle}</span>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0F172A] rounded cursor-pointer"
                aria-label="Close drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-hidden">{rightPanel}</div>
          </div>
        </div>
      )}
    </div>
  );
};
