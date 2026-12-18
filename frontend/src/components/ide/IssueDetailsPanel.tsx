import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Check,
  ShieldCheck,
  MoreHorizontal,
  Ban,
  Flag,
  RefreshCw,
  Copy,
  FileText,
  PanelRightClose,
  Search,
} from 'lucide-react';
import type { AiReviewItem, FileItem, Finding, FindingStatus } from '../../types';
import { SeverityBadge } from '../SeverityBadge';
import { StatusBadge } from '../StatusBadge';
import { ConfirmDialog } from '../ConfirmDialog';
import { normalizeWorkspacePath } from '../../utils/findingHelpers';

interface Props {
  mode?: 'code-review' | 'sast' | 'governance';
  selectedFilePath: string;
  fileMeta?: FileItem;
  findingsInFile: Finding[];
  allModuleFindings: Finding[];
  selectedFinding: Finding | null;
  linkedReview?: AiReviewItem | null;
  runtimeEventsCount?: number;
  onSelectFinding: (f: Finding) => void;
  onApproveAndApply: (finding: Finding, rec?: AiReviewItem | null) => Promise<void>;
  onUpdateStatus: (findingId: string, status: FindingStatus) => Promise<void>;
  onSubmitFeedback: (findingId: string, reason: string) => Promise<void>;
  onRevalidate: (recId: string) => Promise<void>;
  onCollapsePanel?: () => void;
}

type RightTab = 'issues' | 'review';

function explainAutoPatchUnavailability(
  finding: Finding,
  review?: AiReviewItem | null,
  valStatus?: string
): string {
  const explicitReason = (review?.manual_review_reason || '').trim();
  if (explicitReason) {
    return explicitReason.replace(/^Manual review required:\s*/i, '');
  }
  if (valStatus === 'REJECTED') {
    return 'Generated patch failed validation; edit manually in the editor.';
  }
  if (valStatus === 'UNVERIFIED') {
    return 'Suggested patch could not be automatically verified.';
  }
  const rule = (finding.rule_id || '').toUpperCase();
  if (rule.includes('COMPLEXITY') || rule.includes('NESTING') || rule.includes('DUPLICATE')) {
    return 'Requires manual refactoring across multiple lines.';
  }
  if (!review) {
    return 'No automatic patch available; fix manually in the editor.';
  }
  return 'Manual fix required in the editor.';
}

export const IssueDetailsPanel: React.FC<Props> = ({
  selectedFilePath,
  fileMeta,
  findingsInFile,
  allModuleFindings,
  selectedFinding,
  linkedReview,
  onSelectFinding,
  onApproveAndApply,
  onUpdateStatus,
  onSubmitFeedback,
  onRevalidate,
  onCollapsePanel,
}) => {
  const [rightTab, setRightTab] = useState<RightTab>(() => (selectedFinding ? 'review' : 'issues'));
  const [search, setSearch] = useState('');
  const [sevFilter, setSevFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'file'>('all');

  const [busy, setBusy] = useState(false);
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [fpDrawerOpen, setFpDrawerOpen] = useState(false);
  const [fpNote, setFpNote] = useState('');
  const [copiedSuggestion, setCopiedSuggestion] = useState(false);

  const moreRef = useRef<HTMLDivElement>(null);
  const activeIssueBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFindingIdRef = useRef<string | null>(selectedFinding?.id || null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // Reset transient inputs when active finding changes, and ensure initial auto-selected finding opens AI Review
  useEffect(() => {
    setMoreOpen(false);
    setFpDrawerOpen(false);
    setFpNote('');
    const nextId = selectedFinding?.id || null;
    if (nextId && !prevFindingIdRef.current) {
      setRightTab('review');
    }
    prevFindingIdRef.current = nextId;
  }, [selectedFinding?.id]);

  // Keep selected issue visible when viewing Issues tab
  useEffect(() => {
    if (rightTab === 'issues' && selectedFinding?.id) {
      const timer = window.setTimeout(() => {
        activeIssueBtnRef.current?.scrollIntoView({ block: 'nearest' });
      }, 25);
      return () => window.clearTimeout(timer);
    }
  }, [rightTab, selectedFinding?.id]);

  const filteredIssues = useMemo(() => {
    const q = search.trim().toLowerCase();
    const normSelectedFile = normalizeWorkspacePath(selectedFilePath);
    return allModuleFindings.filter((f) => {
      if (scopeFilter === 'file' && normSelectedFile && normalizeWorkspacePath(f.file_path) !== normSelectedFile) {
        return false;
      }
      if (sevFilter !== 'ALL' && (f.severity || '').toUpperCase() !== sevFilter) {
        return false;
      }
      if (statusFilter !== 'ALL' && (f.status || '').toUpperCase() !== statusFilter) {
        return false;
      }
      if (q) {
        const hay = `${f.title} ${f.file_path || ''} ${f.rule_id} ${f.severity} ${f.status}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allModuleFindings, scopeFilter, selectedFilePath, sevFilter, statusFilter, search]);

  const navList = allModuleFindings.length > 0 ? allModuleFindings : findingsInFile;
  const currentIdx = selectedFinding ? navList.findIndex((f) => f.id === selectedFinding.id) : -1;
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < navList.length - 1;

  const patch = linkedReview?.patch;
  const valStatus = linkedReview?.validation_status || patch?.validation_status || 'MANUAL_REVIEW_REQUIRED';

  const hasSuggestedCode = Boolean(patch && (patch.suggested_code || patch.allow_deletion));
  const isValidatedPatch = Boolean(hasSuggestedCode && valStatus === 'VALIDATED');
  const isVerifiedAlready = Boolean(
    selectedFinding && (selectedFinding.status === 'VERIFIED' || selectedFinding.status === 'RESOLVED')
  );

  const summaryText = selectedFinding
    ? (linkedReview?.explanation_simple || selectedFinding.description || '').trim() ||
      'Issue identified during repository analysis.'
    : '';

  const suggestedCodeText = patch?.allow_deletion
    ? '# Remove unused/flagged line'
    : (patch?.suggested_code || '').trim();

  const unavailabilityExplanation = selectedFinding
    ? explainAutoPatchUnavailability(selectedFinding, linkedReview, valStatus)
    : '';

  const handleClickIssueRow = (finding: Finding) => {
    onSelectFinding(finding);
    setRightTab('review');
  };

  const handleCopySuggestion = () => {
    if (!hasSuggestedCode) return;
    navigator.clipboard.writeText(patch?.allow_deletion ? '' : (patch?.suggested_code || ''));
    setCopiedSuggestion(true);
    window.setTimeout(() => setCopiedSuggestion(false), 1500);
    setMoreOpen(false);
  };

  const displayFilePath = selectedFinding?.file_path || selectedFilePath || 'Workspace';
  const displayFileName = displayFilePath.split('/').pop() || displayFilePath;

  return (
    <div className="h-full flex flex-col bg-white overflow-hidden text-[14px]">
      {/* STICKY INTERNAL TABS: Issues (count) | AI Review */}
      <div className="bg-white border-b border-[#E2E8F0] px-3 flex items-center justify-between gap-2 shrink-0 sticky top-0 z-10">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setRightTab('issues')}
            className={`py-2 text-[13.5px] font-medium border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
              rightTab === 'issues'
                ? 'border-[#2563EB] text-[#2563EB] font-semibold'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <span>Issues</span>
            <span
              className={`px-1.5 py-0.2 text-[11px] font-mono rounded ${
                rightTab === 'issues' ? 'bg-blue-50 text-[#2563EB]' : 'bg-slate-100 text-[#64748B]'
              }`}
            >
              {allModuleFindings.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setRightTab('review')}
            className={`py-2 text-[13.5px] font-medium border-b-2 transition-colors cursor-pointer ${
              rightTab === 'review'
                ? 'border-[#2563EB] text-[#2563EB] font-semibold'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            Summary
          </button>
        </div>

        {onCollapsePanel && (
          <button
            type="button"
            onClick={onCollapsePanel}
            className="hidden lg:inline-flex p-1 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 cursor-pointer"
            title="Collapse right panel"
            aria-label="Collapse right panel"
          >
            <PanelRightClose className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* ============================================================
          TAB 1: ISSUES LIST (FULL HEIGHT, SINGLE SCROLL)
         ============================================================ */}
      {rightTab === 'issues' ? (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* Compact Search & Filters */}
          <div className="p-2.5 border-b border-[#E2E8F0] bg-[#F8FAFC] space-y-2 shrink-0">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search issues..."
                aria-label="Search issues"
                className="w-full pl-8 pr-2.5 py-1.5 text-[13px] bg-white border border-[#E2E8F0] rounded text-[#0F172A] placeholder-[#64748B] focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <select
                value={sevFilter}
                onChange={(e) => setSevFilter(e.target.value)}
                aria-label="Filter by severity"
                className="flex-1 min-w-[90px] px-2 py-1 text-[12px] bg-white border border-[#E2E8F0] rounded text-[#0F172A] cursor-pointer"
              >
                <option value="ALL">All Severity</option>
                {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'].map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="Filter by status"
                className="flex-1 min-w-[90px] px-2 py-1 text-[12px] bg-white border border-[#E2E8F0] rounded text-[#0F172A] cursor-pointer"
              >
                <option value="ALL">All Status</option>
                {[
                  'OPEN',
                  'FIX_SUGGESTED',
                  'APPROVED',
                  'APPLIED',
                  'VERIFIED',
                  'FAILED',
                  'IGNORED',
                  'FALSE_POSITIVE',
                ].map((st) => (
                  <option key={st} value={st}>
                    {st.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-1 bg-white p-0.5 rounded border border-[#E2E8F0] text-[12px]">
              <button
                type="button"
                onClick={() => setScopeFilter('all')}
                className={`py-1 rounded font-medium cursor-pointer ${
                  scopeFilter === 'all'
                    ? 'bg-blue-50 text-[#2563EB] font-semibold'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                All Files ({allModuleFindings.length})
              </button>
              <button
                type="button"
                onClick={() => setScopeFilter('file')}
                className={`py-1 rounded font-medium cursor-pointer ${
                  scopeFilter === 'file'
                    ? 'bg-blue-50 text-[#2563EB] font-semibold'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                Current File ({findingsInFile.length})
              </button>
            </div>
          </div>

          {/* Single Scrollable Issue List */}
          <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0]">
            {filteredIssues.length === 0 ? (
              <div className="p-6 text-center text-[13.5px] text-[#64748B]">
                No issues match the selected filters.
              </div>
            ) : (
              filteredIssues.map((f) => {
                const isSelected = selectedFinding?.id === f.id;
                const fp = normalizeWorkspacePath(f.file_path) || 'Workspace';
                const fname = fp.split('/').pop() || fp;
                return (
                  <button
                    key={f.id}
                    ref={isSelected ? activeIssueBtnRef : undefined}
                    type="button"
                    onClick={() => handleClickIssueRow(f)}
                    className={`w-full px-3.5 py-2.5 text-left transition-colors cursor-pointer space-y-1 ${
                      isSelected
                        ? 'bg-blue-50/90 border-l-2 border-l-[#2563EB]'
                        : 'bg-white hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <SeverityBadge severity={f.severity} size="sm" />
                      <StatusBadge status={f.status} />
                    </div>
                    <div className="text-[13.5px] font-medium text-[#0F172A] leading-snug">
                      {f.title}
                    </div>
                    <div
                      className="flex items-center justify-between gap-2 text-[12px] font-mono text-[#64748B]"
                      title={fp}
                    >
                      <span className="truncate">{fname}</span>
                      <span className="shrink-0">Line {f.line_number || 1}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : !selectedFinding ? (
        /* ============================================================
           TAB 2 EMPTY STATE WHEN NO ISSUE SELECTED (CLEAN FILE)
           ============================================================ */
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div className="px-3.5 py-2 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between shrink-0">
            <button
              type="button"
              onClick={() => setRightTab('issues')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Issues</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div className="border-b border-[#E2E8F0] pb-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                <FileText className="w-3.5 h-3.5" />
                <span>File Summary</span>
              </div>
              <p className="font-mono text-[13px] font-semibold text-[#0F172A] mt-1 break-all">
                {selectedFilePath || 'No file selected'}
              </p>
            </div>

            {selectedFilePath && (
              <div className="grid grid-cols-2 gap-2 text-[13px]">
                <div className="p-2.5 rounded border border-[#E2E8F0] bg-[#F8FAFC]">
                  <div className="text-[#64748B] text-xs">Analysis Status</div>
                  <div className="mt-1">
                    <StatusBadge status={fileMeta?.analysis_status || 'ANALYZED'} />
                  </div>
                </div>
                <div className="p-2.5 rounded border border-[#E2E8F0] bg-[#F8FAFC]">
                  <div className="text-[#64748B] text-xs">Lines</div>
                  <div className="mt-0.5 font-mono font-semibold text-[#0F172A]">
                    {fileMeta?.lines ?? '—'}
                  </div>
                </div>
              </div>
            )}

            <p className="text-[14px] text-[#64748B]">
              No issues reported for the selected file. Open the <strong>Issues</strong> tab to inspect all findings across the repository.
            </p>
          </div>
        </div>
      ) : (
        /* ============================================================
           TAB 2: AI REVIEW DETAILS (SINGLE SCROLL + FIXED BOTTOM BAR)
           ============================================================ */
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* 1. Back to Issues button & 2. Previous / Next navigation */}
          <div className="px-3.5 py-2 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setRightTab('issues')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Issues</span>
            </button>

            <div className="flex items-center gap-1.5">
              <span className="text-xs font-mono text-[#64748B]">
                {currentIdx >= 0 ? `${currentIdx + 1} / ${navList.length}` : `${navList.length}`}
              </span>
              <button
                type="button"
                disabled={!hasPrev}
                onClick={() => hasPrev && onSelectFinding(navList[currentIdx - 1])}
                className="inline-flex items-center gap-0.5 px-2 py-1 text-xs bg-white border border-[#E2E8F0] rounded hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                aria-label="Previous issue"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <button
                type="button"
                disabled={!hasNext}
                onClick={() => hasNext && onSelectFinding(navList[currentIdx + 1])}
                className="inline-flex items-center gap-0.5 px-2 py-1 text-xs bg-white border border-[#E2E8F0] rounded hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                aria-label="Next issue"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Concise Issue Summary Body */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4 text-[14px]">
            <div className="flex items-center gap-1.5 flex-wrap">
              <SeverityBadge severity={selectedFinding.severity} size="sm" />
              <StatusBadge status={selectedFinding.status} />
            </div>

            <div className="space-y-1 border-b border-[#E2E8F0] pb-3">
              <h3 className="text-[15px] font-semibold text-[#0F172A] leading-snug">
                {selectedFinding.title}
              </h3>
              <div className="text-[12.5px] font-mono text-[#64748B]" title={displayFilePath}>
                {displayFileName} <span className="text-[#0F172A]">Line {selectedFinding.line_number || 1}</span>
              </div>
            </div>

            <section className="space-y-1.5">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                Summary
              </h4>
              <p className="text-[14px] text-[#0F172A] leading-relaxed">{summaryText}</p>
            </section>

            {hasSuggestedCode ? (
              <section className="space-y-1.5">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                  Suggested Fix
                </h4>
                <pre
                  className={`p-3 rounded border font-mono text-[12.5px] text-[#0F172A] whitespace-pre-wrap break-words ${
                    isValidatedPatch
                      ? 'border-emerald-200 bg-emerald-50/40'
                      : 'border-amber-200 bg-amber-50/40'
                  }`}
                >
                  {suggestedCodeText}
                </pre>
              </section>
            ) : selectedFinding.remediation_guidance ? (
              <section className="space-y-1.5">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                  Recommended Fix
                </h4>
                <p className="text-[13.5px] text-[#0F172A] leading-relaxed">
                  {selectedFinding.remediation_guidance}
                </p>
              </section>
            ) : (
              <p className="text-[13px] text-[#64748B] leading-relaxed">
                {unavailabilityExplanation}
              </p>
            )}

            {/* Inline False Positive feedback input when requested from More Options */}
            {fpDrawerOpen && (
              <div className="p-3 rounded border border-[#E2E8F0] bg-[#F8FAFC] space-y-2">
                <label className="block text-xs font-medium text-[#0F172A]">
                  False Positive Reason (optional)
                </label>
                <input
                  type="text"
                  value={fpNote}
                  onChange={(e) => setFpNote(e.target.value)}
                  placeholder="Explain why this finding does not apply..."
                  className="w-full px-2.5 py-1.5 text-[13px] bg-white border border-[#E2E8F0] rounded text-[#0F172A] focus:outline-none focus:border-[#2563EB]"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFpDrawerOpen(false)}
                    className="px-2.5 py-1 text-xs rounded border border-[#E2E8F0] bg-white text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onSubmitFeedback(
                          selectedFinding.id,
                          fpNote || 'Marked as false positive from IDE AI Review panel.'
                        );
                        setFpDrawerOpen(false);
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="px-2.5 py-1 text-xs font-medium rounded bg-[#D97706] hover:bg-amber-700 text-white cursor-pointer"
                  >
                    Confirm False Positive
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* FIXED BOTTOM ACTION BAR: Fix | More Options */}
          <div className="px-3.5 py-2.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              disabled={!isValidatedPatch || isVerifiedAlready || busy}
              onClick={() => setConfirmApplyOpen(true)}
              title={
                !isValidatedPatch
                  ? 'No validated auto-fix patch is available for this issue'
                  : isVerifiedAlready
                  ? 'Fix already applied and verified'
                  : 'Apply fix to isolated workspace copy'
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded bg-[#2563EB] hover:bg-blue-700 text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{isVerifiedAlready ? 'Verified' : busy ? 'Fixing...' : 'Fix'}</span>
            </button>

            {/* More Options: Ignore Issue | Mark False Positive | Revalidate | Copy Suggestion */}
            <div className="relative" ref={moreRef}>
              <button
                type="button"
                onClick={() => setMoreOpen((o) => !o)}
                aria-expanded={moreOpen}
                aria-haspopup="menu"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-[#E2E8F0] bg-white hover:bg-slate-50 text-[#0F172A] cursor-pointer"
              >
                <MoreHorizontal className="w-3.5 h-3.5 text-[#64748B]" />
                <span>More Options</span>
              </button>

              {moreOpen && (
                <div
                  role="menu"
                  className="absolute right-0 bottom-full mb-1 w-48 bg-white border border-[#E2E8F0] rounded-md shadow-lg py-1 z-50 text-xs"
                >
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy || selectedFinding.status === 'IGNORED'}
                    onClick={async () => {
                      setMoreOpen(false);
                      setBusy(true);
                      try {
                        await onUpdateStatus(selectedFinding.id, 'IGNORED');
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 cursor-pointer"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>Ignore Issue</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy || selectedFinding.status === 'FALSE_POSITIVE'}
                    onClick={() => {
                      setMoreOpen(false);
                      setFpDrawerOpen(true);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-[#D97706] hover:bg-amber-50 disabled:opacity-40 cursor-pointer"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span>Mark False Positive</span>
                  </button>

                  <div className="my-1 border-t border-[#E2E8F0]" />

                  <button
                    type="button"
                    role="menuitem"
                    disabled={!linkedReview || busy}
                    onClick={async () => {
                      if (!linkedReview) return;
                      setMoreOpen(false);
                      setBusy(true);
                      try {
                        await onRevalidate(linkedReview.id);
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-[#64748B]" />
                    <span>Revalidate</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    disabled={!hasSuggestedCode}
                    onClick={handleCopySuggestion}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 cursor-pointer"
                  >
                    {copiedSuggestion ? (
                      <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-[#64748B]" />
                    )}
                    <span>{copiedSuggestion ? 'Copied' : 'Copy Suggestion'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          <ConfirmDialog
            isOpen={confirmApplyOpen}
            title="Explicit Patch Approval & Apply"
            description={`Confirm explicit approval for "${selectedFinding.title}" in ${displayFileName}:${selectedFinding.line_number || 1}. Only validated fixes are applied to the isolated remediated workspace copy; the original repository remains untouched.`}
            confirmLabel="Approve & Apply Fix"
            busy={busy}
            onCancel={() => setConfirmApplyOpen(false)}
            onConfirm={async () => {
              setConfirmApplyOpen(false);
              setBusy(true);
              try {
                await onApproveAndApply(selectedFinding, linkedReview);
              } finally {
                setBusy(false);
              }
            }}
          />
        </div>
      )}
    </div>
  );
};
