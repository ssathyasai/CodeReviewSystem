import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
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
} from 'lucide-react';
import type { AiReviewItem, FileItem, Finding, FindingStatus } from '../../types';
import { SeverityBadge } from '../SeverityBadge';
import { StatusBadge } from '../StatusBadge';
import { ConfirmDialog } from '../ConfirmDialog';
import { mapOwaspCategory } from '../../utils/findingHelpers';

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
  const moreRef = useRef<HTMLDivElement>(null);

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
  }, [selectedFinding?.id]);

  // No issue selected -> display selected file's analysis summary
  if (!selectedFinding) {
    const bySev = findingsInFile.reduce(
      (acc, f) => {
        acc[f.severity] = (acc[f.severity] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>
    );

    return (
      <div className="h-full overflow-y-auto bg-white p-4 space-y-4 text-[14px]">
        <div className="border-b border-[#E2E8F0] pb-2.5 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              <FileText className="w-3.5 h-3.5" />
              <span>File Summary</span>
            </div>
            <p className="font-mono text-[13px] font-semibold text-[#0F172A] mt-1 break-all">
              {selectedFilePath || 'No file selected'}
            </p>
          </div>
          {onCollapsePanel && (
            <button
              type="button"
              onClick={onCollapsePanel}
              className="hidden lg:inline-flex p-1 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 cursor-pointer shrink-0"
              title="Collapse AI Review panel"
              aria-label="Collapse AI Review panel"
            >
              <PanelRightClose className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {selectedFilePath && (
          <>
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

            {fileMeta?.skip_reason && (
              <div className="p-2.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] text-[13px] text-[#64748B]">
                Skip reason: <strong className="text-[#0F172A]">{fileMeta.skip_reason.replace(/_/g, ' ')}</strong>
              </div>
            )}

            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                Findings in File ({findingsInFile.length})
              </div>
              {findingsInFile.length === 0 ? (
                <p className="text-[13px] text-[#64748B]">
                  No findings reported for this file in the current module.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(bySev).map(([sev, count]) => (
                      <span
                        key={sev}
                        className="px-2 py-0.5 text-xs font-mono border border-[#E2E8F0] rounded bg-[#F8FAFC]"
                      >
                        {sev}: {count}
                      </span>
                    ))}
                  </div>
                  <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded">
                    {findingsInFile.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => onSelectFinding(f)}
                        className="w-full p-2.5 text-left hover:bg-[#F8FAFC] cursor-pointer space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <SeverityBadge severity={f.severity} size="sm" />
                          <span className="font-mono text-xs text-[#64748B]">Line {f.line_number || 1}</span>
                        </div>
                        <div className="text-[13px] font-medium text-[#0F172A]">{f.title}</div>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  const navList = findingsInFile.length > 0 ? findingsInFile : allModuleFindings;
  const currentIdx = navList.findIndex((f) => f.id === selectedFinding.id);
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < navList.length - 1;

  const patch = linkedReview?.patch;
  const valStatus = linkedReview?.validation_status || patch?.validation_status || 'MANUAL_REVIEW_REQUIRED';
  const sourceType = linkedReview?.suggestion_source || patch?.suggestion_source || 'MANUAL_REVIEW_REQUIRED';
  const hasPatchPayload = Boolean(patch && (patch.suggested_code || patch.allow_deletion) && valStatus !== 'REJECTED');
  const isPatchValidated = Boolean(patch && (patch.suggested_code || patch.allow_deletion) && valStatus === 'VALIDATED');
  const isVerifiedAlready = selectedFinding.status === 'VERIFIED' || selectedFinding.status === 'RESOLVED';

  // Confidence display: use documented numeric/categorical score or 'Unknown' when unavailable
  const rawConf = (selectedFinding.confidence || '').toUpperCase();
  const confidenceDisplay =
    linkedReview?.confidence_score !== undefined && linkedReview?.confidence_score !== null && linkedReview.confidence_score > 0
      ? `${Math.round(linkedReview.confidence_score * 100)}%`
      : rawConf && rawConf !== 'UNKNOWN'
      ? rawConf
      : 'Unknown';

  // Deduplicated explanation & why correction works (never repeat identical text)
  const explanationText = (selectedFinding.description || linkedReview?.explanation_simple || '').trim() || 'Issue detected by static analyzer.';
  const rootCauseText = (linkedReview?.root_cause || '').trim();
  const combinedExplanation =
    rootCauseText && rootCauseText.toLowerCase() !== explanationText.toLowerCase() && !explanationText.toLowerCase().includes(rootCauseText.toLowerCase())
      ? `${explanationText} (${rootCauseText})`
      : explanationText;

  const whyWorksRaw = (patch?.explanation || linkedReview?.explanation_simple || '').trim();
  const showWhyWorks = Boolean(
    hasPatchPayload &&
      whyWorksRaw &&
      whyWorksRaw.toLowerCase() !== explanationText.toLowerCase() &&
      whyWorksRaw.toLowerCase() !== rootCauseText.toLowerCase()
  );

  const originalSnippet = (patch?.original_code || selectedFinding.code_snippet || '').trim();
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
      {/* Top Issue Counter & Prev/Next Bar */}
      <div className="px-3 py-1.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-2 shrink-0">
        <span className="text-xs font-semibold text-[#64748B] font-mono">
          Issue {currentIdx >= 0 ? currentIdx + 1 : 1} of {Math.max(1, navList.length)}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!hasPrev}
            onClick={() => hasPrev && onSelectFinding(navList[currentIdx - 1])}
            className="inline-flex items-center gap-0.5 px-2 py-0.5 text-xs bg-white border border-[#E2E8F0] rounded hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
          </button>
          <button
            type="button"
            disabled={!hasNext}
            onClick={() => hasNext && onSelectFinding(navList[currentIdx + 1])}
            className="inline-flex items-center gap-0.5 px-2 py-0.5 text-xs bg-white border border-[#E2E8F0] rounded hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          {onCollapsePanel && (
            <button
              type="button"
              onClick={onCollapsePanel}
              className="hidden lg:inline-flex p-1 ml-1 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-slate-200/70 cursor-pointer"
              title="Collapse AI Review panel"
              aria-label="Collapse AI Review panel"
            >
              <PanelRightClose className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Ordered Details */}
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

      {/* Explicit Approval Confirmation Gate */}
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
    </div>
  );
};
