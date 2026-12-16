import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Columns2,
  Check,
  ShieldCheck,
  MoreHorizontal,
  Ban,
  Flag,
  RefreshCw,
  Copy,
  FileText,
  AlertTriangle,
  PanelRightClose,
  Search,
} from 'lucide-react';
import type { AiReviewItem, FileItem, Finding, FindingStatus } from '../../types';
import { SeverityBadge } from '../SeverityBadge';
import { StatusBadge } from '../StatusBadge';
import { ConfirmDialog } from '../ConfirmDialog';
import { mapOwaspCategory, normalizeWorkspacePath } from '../../utils/findingHelpers';

interface Props {
  mode: 'code-review' | 'sast';
  selectedFilePath: string;
  fileMeta?: FileItem;
  findingsInFile: Finding[];
  allModuleFindings: Finding[];
  selectedFinding: Finding | null;
  linkedReview?: AiReviewItem | null;
  diffMode: boolean;
  onToggleDiffMode: () => void;
  onSelectFinding: (f: Finding) => void;
  onApproveAndApply: (finding: Finding, rec?: AiReviewItem | null) => Promise<void>;
  onUpdateStatus: (findingId: string, status: FindingStatus) => Promise<void>;
  onSubmitFeedback: (findingId: string, reason: string) => Promise<void>;
  onRevalidate: (recId: string) => Promise<void>;
  onCollapsePanel?: () => void;
}

export const IssueDetailsPanel: React.FC<Props> = ({
  mode,
  selectedFilePath,
  fileMeta,
  findingsInFile,
  allModuleFindings,
  selectedFinding,
  linkedReview,
  diffMode,
  onToggleDiffMode,
  onSelectFinding,
  onApproveAndApply,
  onUpdateStatus,
  onSubmitFeedback,
  onRevalidate,
  onCollapsePanel,
}) => {
  const [busy, setBusy] = useState(false);
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [fpDrawerOpen, setFpDrawerOpen] = useState(false);
  const [fpNote, setFpNote] = useState('');
  const [copiedSuggestion, setCopiedSuggestion] = useState(false);

  // Right-side "All Issues" list state
  const [issuesListExpanded, setIssuesListExpanded] = useState(true);
  const [issueScope, setIssueScope] = useState<'all' | 'file'>('all');
  const [issueSearch, setIssueSearch] = useState('');

  const moreRef = useRef<HTMLDivElement>(null);
  const activeIssueBtnRef = useRef<HTMLButtonElement | null>(null);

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

  useEffect(() => {
    setMoreOpen(false);
    setFpDrawerOpen(false);
    setFpNote('');
    if (selectedFinding?.id && issuesListExpanded) {
      const timer = window.setTimeout(() => {
        activeIssueBtnRef.current?.scrollIntoView({ block: 'nearest' });
      }, 20);
      return () => window.clearTimeout(timer);
    }
  }, [selectedFinding?.id, issuesListExpanded]);

  const displayedIssues = useMemo(() => {
    const base =
      issueScope === 'file' && selectedFilePath
        ? allModuleFindings.filter(
            (f) => normalizeWorkspacePath(f.file_path) === normalizeWorkspacePath(selectedFilePath)
          )
        : allModuleFindings;
    const q = issueSearch.trim().toLowerCase();
    if (!q) return base;
    return base.filter((f) =>
      `${f.title} ${f.file_path || ''} ${f.rule_id} ${f.severity} ${f.status}`.toLowerCase().includes(q)
    );
  }, [allModuleFindings, issueScope, selectedFilePath, issueSearch]);

  const navList = allModuleFindings.length > 0 ? allModuleFindings : findingsInFile;
  const currentIdx = selectedFinding ? navList.findIndex((f) => f.id === selectedFinding.id) : -1;
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < navList.length - 1;

  const patch = linkedReview?.patch;
  const valStatus = linkedReview?.validation_status || patch?.validation_status || 'MANUAL_REVIEW_REQUIRED';
  const sourceType = linkedReview?.suggestion_source || patch?.suggestion_source || 'MANUAL_REVIEW_REQUIRED';
  const hasPatchPayload = Boolean(patch && (patch.suggested_code || patch.allow_deletion) && valStatus !== 'REJECTED');
  const isPatchValidated = Boolean(patch && (patch.suggested_code || patch.allow_deletion) && valStatus === 'VALIDATED');
  const isVerifiedAlready = Boolean(
    selectedFinding && (selectedFinding.status === 'VERIFIED' || selectedFinding.status === 'RESOLVED')
  );

  // Confidence display: use documented numeric/categorical score or 'Unknown' when unavailable
  const rawConf = (selectedFinding?.confidence || '').toUpperCase();
  const confidenceDisplay =
    linkedReview?.confidence_score !== undefined &&
    linkedReview?.confidence_score !== null &&
    linkedReview.confidence_score > 0
      ? `${Math.round(linkedReview.confidence_score * 100)}%`
      : rawConf && rawConf !== 'UNKNOWN'
      ? rawConf
      : 'Unknown';

  const explanationText = selectedFinding
    ? (selectedFinding.description || linkedReview?.explanation_simple || '').trim() ||
      'Issue detected by static analyzer.'
    : '';
  const rootCauseText = (linkedReview?.root_cause || '').trim();
  const combinedExplanation =
    rootCauseText &&
    rootCauseText.toLowerCase() !== explanationText.toLowerCase() &&
    !explanationText.toLowerCase().includes(rootCauseText.toLowerCase())
      ? `${explanationText} (${rootCauseText})`
      : explanationText;

  const whyWorksRaw = (patch?.explanation || linkedReview?.explanation_simple || '').trim();
  const showWhyWorks = Boolean(
    hasPatchPayload &&
      whyWorksRaw &&
      whyWorksRaw.toLowerCase() !== explanationText.toLowerCase() &&
      whyWorksRaw.toLowerCase() !== rootCauseText.toLowerCase()
  );

  const originalSnippet = (patch?.original_code || selectedFinding?.code_snippet || '').trim();
  const suggestedSnippet = patch?.allow_deletion ? '# (Remove unused line)' : (patch?.suggested_code || '').trim();

  const handleCopySuggestion = () => {
    if (!patch?.suggested_code && !patch?.allow_deletion) return;
    navigator.clipboard.writeText(patch?.allow_deletion ? '' : (patch?.suggested_code || ''));
    setCopiedSuggestion(true);
    window.setTimeout(() => setCopiedSuggestion(false), 1500);
    setMoreOpen(false);
  };

  return (
    <div className="h-full flex flex-col bg-white overflow-hidden">
      {/* Top Bar: All Issues Count + Prev / Next + Collapse */}
      <div className="px-3 py-1.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={() => setIssuesListExpanded((e) => !e)}
          className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F172A] hover:text-[#2563EB] cursor-pointer"
          title={issuesListExpanded ? 'Collapse all issues list' : 'Expand all issues list'}
        >
          {issuesListExpanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[#64748B]" />
          )}
          <span>All Issues ({allModuleFindings.length})</span>
        </button>

        <div className="flex items-center gap-1">
          {navList.length > 0 && (
            <>
              <span className="text-[11px] font-mono text-[#64748B] mr-1">
                {currentIdx >= 0 ? `${currentIdx + 1}/${navList.length}` : `${navList.length}`}
              </span>
              <button
                type="button"
                disabled={!hasPrev}
                onClick={() => hasPrev && onSelectFinding(navList[currentIdx - 1])}
                className="inline-flex items-center px-1.5 py-0.5 text-xs bg-white border border-[#E2E8F0] rounded hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                title="Previous issue"
                aria-label="Previous issue"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!hasNext}
                onClick={() => hasNext && onSelectFinding(navList[currentIdx + 1])}
                className="inline-flex items-center px-1.5 py-0.5 text-xs bg-white border border-[#E2E8F0] rounded hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                title="Next issue"
                aria-label="Next issue"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          {onCollapsePanel && (
            <button
              type="button"
              onClick={onCollapsePanel}
              className="hidden lg:inline-flex p-1 ml-0.5 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-slate-200/70 cursor-pointer"
              title="Collapse right panel"
              aria-label="Collapse right panel"
            >
              <PanelRightClose className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Collapsible All-Issues Navigator Inside Right Panel */}
      {issuesListExpanded && (
        <div className="border-b border-[#E2E8F0] bg-[#F8FAFC]/50 flex flex-col max-h-[34%] min-h-[110px] shrink-0">
          {/* Compact Search & Scope Filter */}
          <div className="px-2.5 py-1.5 border-b border-[#E2E8F0] bg-white flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3 h-3 text-[#64748B] absolute left-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={issueSearch}
                onChange={(e) => setIssueSearch(e.target.value)}
                placeholder="Search issues..."
                aria-label="Search issues in panel"
                className="w-full pl-6 pr-2 py-0.5 text-[12px] bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[#0F172A] placeholder-[#64748B] focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <div className="inline-flex rounded border border-[#E2E8F0] bg-[#F8FAFC] p-0.5 text-[11px] shrink-0">
              <button
                type="button"
                onClick={() => setIssueScope('all')}
                className={`px-1.5 py-0.5 rounded cursor-pointer ${
                  issueScope === 'all' ? 'bg-white text-[#2563EB] font-semibold shadow-2xs' : 'text-[#64748B]'
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setIssueScope('file')}
                className={`px-1.5 py-0.5 rounded cursor-pointer ${
                  issueScope === 'file' ? 'bg-white text-[#2563EB] font-semibold shadow-2xs' : 'text-[#64748B]'
                }`}
              >
                File
              </button>
            </div>
          </div>

          {/* Scrollable List of All Findings */}
          <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0]">
            {displayedIssues.length === 0 ? (
              <div className="p-3 text-center text-xs text-[#64748B]">
                No issues in {issueScope === 'file' ? 'selected file' : 'this module'}.
              </div>
            ) : (
              displayedIssues.map((f) => {
                const isSelected = selectedFinding?.id === f.id;
                return (
                  <button
                    key={f.id}
                    ref={isSelected ? activeIssueBtnRef : undefined}
                    type="button"
                    onClick={() => onSelectFinding(f)}
                    className={`w-full px-3 py-1.5 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-blue-50/90 border-l-2 border-l-[#2563EB]'
                        : 'bg-white hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <SeverityBadge severity={f.severity} size="sm" />
                        <span className="text-[12.5px] font-medium text-[#0F172A] truncate">
                          {f.title}
                        </span>
                      </div>
                      <StatusBadge status={f.status} />
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] font-mono text-[#64748B]">
                      <span className="truncate">{f.file_path || 'Workspace'}</span>
                      <span className="shrink-0">Line {f.line_number || 1}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Selected Issue Details OR Clean File Summary */}
      {!selectedFinding ? (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-[14px]">
          <div className="border-b border-[#E2E8F0] pb-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              <FileText className="w-3.5 h-3.5" />
              <span>File Summary</span>
            </div>
            <p className="font-mono text-[13px] font-semibold text-[#0F172A] mt-1 break-all">
              {selectedFilePath || 'No file selected'}
            </p>
          </div>

          {selectedFilePath && (
            <>
              <div className="grid grid-cols-2 gap-2 text-[13px]">
                <div className="p-2 rounded border border-[#E2E8F0] bg-[#F8FAFC]">
                  <div className="text-[#64748B] text-xs">Analysis Status</div>
                  <div className="mt-1">
                    <StatusBadge status={fileMeta?.analysis_status || 'ANALYZED'} />
                  </div>
                </div>
                <div className="p-2 rounded border border-[#E2E8F0] bg-[#F8FAFC]">
                  <div className="text-[#64748B] text-xs">Lines</div>
                  <div className="mt-0.5 font-mono font-semibold text-[#0F172A]">
                    {fileMeta?.lines ?? '—'}
                  </div>
                </div>
              </div>

              {fileMeta?.skip_reason && (
                <div className="p-2.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] text-[13px] text-[#64748B]">
                  Skip reason:{' '}
                  <strong className="text-[#0F172A]">{fileMeta.skip_reason.replace(/_/g, ' ')}</strong>
                </div>
              )}

              <p className="text-[13px] text-[#64748B]">
                No findings in this file. Click any issue in <strong>All Issues</strong> above to inspect it.
              </p>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-[14px]">
            {/* 1. Severity and status */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <SeverityBadge severity={selectedFinding.severity} size="sm" />
              <StatusBadge status={selectedFinding.status} />
              <span className="font-mono text-xs px-1.5 py-0.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[#0F172A]">
                {selectedFinding.rule_id}
              </span>
            </div>

            {/* 2. Issue title */}
            <h3 className="text-[15px] font-semibold text-[#0F172A] leading-snug">
              {selectedFinding.title}
            </h3>

            {/* 3. File path and line (+ Confidence & grouped analyzers) */}
            <div className="text-xs font-mono text-[#64748B] space-y-0.5">
              <div>
                {selectedFinding.file_path || 'Workspace'}:{selectedFinding.line_number || 1} &bull; Confidence:{' '}
                <span className="font-semibold text-[#0F172A]">{confidenceDisplay}</span>
              </div>
              {selectedFinding.detected_by && selectedFinding.detected_by.length > 1 && (
                <div className="text-[11px] font-sans text-[#64748B]">
                  Grouped analyzers: {selectedFinding.detected_by.join(', ')}
                </div>
              )}
            </div>

            {/* SAST CWE / OWASP mapping */}
            {mode === 'sast' && (
              <div className="grid grid-cols-2 gap-2 text-xs bg-[#F8FAFC] p-2 rounded border border-[#E2E8F0]">
                <div>
                  <div className="text-[#64748B]">CWE</div>
                  <div className="font-mono font-medium text-[#0F172A] mt-0.5">
                    {selectedFinding.cwe_ids?.length ? selectedFinding.cwe_ids.join(', ') : 'Unknown'}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">OWASP</div>
                  <div className="font-medium text-[#0F172A] mt-0.5">{mapOwaspCategory(selectedFinding)}</div>
                </div>
              </div>
            )}

            {/* 4. Explanation */}
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1">
                Explanation
              </div>
              <p className="text-[13.5px] text-[#0F172A] leading-relaxed">{combinedExplanation}</p>
            </div>

            {/* 5. Original code */}
            {originalSnippet && (
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1">
                  Original Code
                </div>
                <pre className="p-2 rounded border border-red-200/80 bg-red-50/40 font-mono text-[12px] text-[#0F172A] overflow-x-auto">
                  {originalSnippet}
                </pre>
              </div>
            )}

            {/* 6. Suggested correction */}
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1">
                Suggested Correction
              </div>
              {hasPatchPayload ? (
                <pre className="p-2 rounded border border-emerald-200/80 bg-emerald-50/40 font-mono text-[12px] text-[#0F172A] overflow-x-auto">
                  {suggestedSnippet}
                </pre>
              ) : (
                <div className="p-2.5 rounded border border-amber-200 bg-amber-50 text-[13px] text-[#0F172A] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Manual review required</div>
                    <p className="text-[#64748B] mt-0.5 text-[12.5px]">
                      {linkedReview?.manual_review_reason ||
                        selectedFinding.remediation_guidance ||
                        'No validated automated replacement patch is available.'}
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* 7. Why the correction works */}
            {showWhyWorks && (
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1">
                  Why This Correction Works
                </div>
                <p className="text-[13px] text-[#0F172A] leading-relaxed">{whyWorksRaw}</p>
              </div>
            )}

            {/* 8. Validation status */}
            <div className="pt-2 border-t border-[#E2E8F0] space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                Validation Status
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <StatusBadge status={valStatus} />
                <StatusBadge status={sourceType} />
              </div>
              {linkedReview?.validation_details && linkedReview.validation_details.length > 0 && (
                <p className="text-[12px] text-[#64748B] pt-0.5">
                  {linkedReview.validation_details.join(' ')}
                </p>
              )}
            </div>

            {/* Optional inline False Positive feedback box */}
            {fpDrawerOpen && (
              <div className="p-2.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] space-y-2">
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
                    className="px-2 py-1 text-xs rounded border border-[#E2E8F0] bg-white text-[#64748B] hover:text-[#0F172A] cursor-pointer"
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
                          fpNote || 'Marked as false positive from IDE issue panel.'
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

          {/* Primary Action Footer: View Diff | Approve & Apply | More Options */}
          <div className="px-3 py-2 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-1.5 shrink-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                disabled={!hasPatchPayload}
                onClick={onToggleDiffMode}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  diffMode
                    ? 'bg-blue-50 border-[#2563EB] text-[#2563EB]'
                    : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-slate-50'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>{diffMode ? 'Hide Diff' : 'View Diff'}</span>
              </button>

              <button
                type="button"
                disabled={!isPatchValidated || isVerifiedAlready || busy}
                onClick={() => setConfirmApplyOpen(true)}
                title={
                  !isPatchValidated
                    ? 'Patch must pass validation before explicit approval and application'
                    : isVerifiedAlready
                    ? 'Fix already applied and verified'
                    : 'Explicitly approve and apply validated fix inside isolated workspace copy'
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded bg-[#2563EB] hover:bg-blue-700 text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{isVerifiedAlready ? 'Verified' : 'Approve & Apply'}</span>
              </button>
            </div>

            {/* More Options Dropdown */}
            <div className="relative" ref={moreRef}>
              <button
                type="button"
                onClick={() => setMoreOpen((o) => !o)}
                aria-expanded={moreOpen}
                aria-haspopup="menu"
                className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium rounded border border-[#E2E8F0] bg-white hover:bg-slate-50 text-[#0F172A] cursor-pointer"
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
                    disabled={!hasPatchPayload}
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

                  <div className="my-1 border-t border-[#E2E8F0]" />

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
                    <span>Ignore</span>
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
                </div>
              )}
            </div>
          </div>

          <ConfirmDialog
            isOpen={confirmApplyOpen}
            title="Explicit Patch Approval & Apply"
            description={`Confirm explicit approval for "${selectedFinding.title}" in ${selectedFinding.file_path || 'workspace'}:${selectedFinding.line_number || 1}. Only validated fixes are applied to the isolated remediated workspace copy; the original repository remains untouched.`}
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
        </>
      )}
    </div>
  );
};
