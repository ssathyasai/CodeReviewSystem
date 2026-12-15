import React, { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Check,
  Play,
  Ban,
  Flag,
  RefreshCw,
  FileText,
  AlertTriangle,
} from 'lucide-react';
import type { AiReviewItem, FileItem, Finding, FindingStatus } from '../../types';
import { SeverityBadge } from '../SeverityBadge';
import { StatusBadge } from '../StatusBadge';
import { CodeDiffViewer } from './CodeDiffViewer';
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
  onApprove: (recId: string) => Promise<void>;
  onApply: (finding: Finding, rec?: AiReviewItem | null) => Promise<void>;
  onUpdateStatus: (findingId: string, status: FindingStatus) => Promise<void>;
  onSubmitFeedback: (findingId: string, reason: string) => Promise<void>;
  onRevalidate: (recId: string) => Promise<void>;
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
  onApprove,
  onApply,
  onUpdateStatus,
  onSubmitFeedback,
  onRevalidate,
}) => {
  const [busy, setBusy] = useState(false);
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [fpNote, setFpNote] = useState('');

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
        <div className="border-b border-[#E2E8F0] pb-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#64748B]">
            <FileText className="w-3.5 h-3.5" />
            <span>File Analysis Summary</span>
          </div>
          <p className="font-mono text-[13px] font-semibold text-[#0F172A] mt-1 break-all">
            {selectedFilePath || 'No file selected'}
          </p>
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
              <div className="p-3 rounded border border-[#E2E8F0] bg-[#F8FAFC] text-[13px] text-[#64748B]">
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
  const hasExecutablePatch = Boolean(
    patch && (patch.suggested_code || patch.allow_deletion) && valStatus === 'VALIDATED'
  );
  const canViewDiff = Boolean(patch && (patch.suggested_code || patch.allow_deletion) && valStatus !== 'REJECTED');
  const canApprove = Boolean(linkedReview && hasExecutablePatch && linkedReview.status !== 'APPROVE');
  const canApply = Boolean(
    hasExecutablePatch &&
      (selectedFinding.status === 'APPROVED' || linkedReview?.status === 'APPROVE') &&
      selectedFinding.status !== 'VERIFIED'
  );

  // Deduplicate root cause and simple explanation so identical paragraphs are never repeated
  const simpleExpl = (selectedFinding.description || '').trim();
  const rootCause = (linkedReview?.root_cause || '').trim();
  const showRootCause = Boolean(rootCause && rootCause.toLowerCase() !== simpleExpl.toLowerCase());
  const changeExpl = (patch?.explanation || linkedReview?.explanation_simple || '').trim();
  const showChangeExpl = Boolean(
    changeExpl &&
      changeExpl.toLowerCase() !== simpleExpl.toLowerCase() &&
      changeExpl.toLowerCase() !== rootCause.toLowerCase()
  );

  const confidencePct = linkedReview?.confidence_score
    ? `${Math.round(linkedReview.confidence_score * 100)}%`
    : selectedFinding.confidence || null;

  return (
    <div className="h-full flex flex-col bg-white overflow-hidden">
      {/* Top Previous / Next Navigation Bar */}
      <div className="px-3.5 py-2 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-2 shrink-0">
        <span className="text-xs font-semibold text-[#64748B] font-mono">
          Issue {currentIdx >= 0 ? currentIdx + 1 : 1} of {Math.max(1, navList.length)}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!hasPrev}
            onClick={() => hasPrev && onSelectFinding(navList[currentIdx - 1])}
            className="inline-flex items-center gap-0.5 px-2 py-1 text-xs bg-white border border-[#E2E8F0] rounded hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Previous</span>
          </button>
          <button
            type="button"
            disabled={!hasNext}
            onClick={() => hasNext && onSelectFinding(navList[currentIdx + 1])}
            className="inline-flex items-center gap-0.5 px-2 py-1 text-xs bg-white border border-[#E2E8F0] rounded hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Issue & AI Details */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 text-[14px]">
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <SeverityBadge severity={selectedFinding.severity} size="sm" />
            <StatusBadge status={selectedFinding.status} />
            <span className="font-mono text-xs px-1.5 py-0.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[#0F172A]">
              {selectedFinding.rule_id}
            </span>
          </div>
          <h3 className="text-[15px] font-semibold text-[#0F172A] leading-snug">
            {selectedFinding.title}
          </h3>
          <div className="text-xs font-mono text-[#64748B]">
            {selectedFinding.file_path || 'Workspace'}:{selectedFinding.line_number || 1}
            {confidencePct ? ` • Confidence: ${confidencePct}` : ''}
          </div>
        </div>

        {/* SAST Specific Mapping */}
        {mode === 'sast' && (
          <div className="grid grid-cols-2 gap-2 text-xs bg-[#F8FAFC] p-2.5 rounded border border-[#E2E8F0]">
            <div>
              <div className="text-[#64748B]">CWE Mapping</div>
              <div className="font-mono font-medium text-[#0F172A] mt-0.5">
                {selectedFinding.cwe_ids?.length ? selectedFinding.cwe_ids.join(', ') : 'N/A'}
              </div>
            </div>
            <div>
              <div className="text-[#64748B]">OWASP Category</div>
              <div className="font-medium text-[#0F172A] mt-0.5">{mapOwaspCategory(selectedFinding)}</div>
            </div>
          </div>
        )}

        {/* Simple Explanation */}
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-1">
            Explanation
          </div>
          <p className="text-[13.5px] text-[#0F172A] leading-relaxed">{simpleExpl}</p>
        </div>

        {/* Root Cause (only when distinct) */}
        {showRootCause && (
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-1">
              Root Cause
            </div>
            <p className="text-[13.5px] text-[#0F172A] leading-relaxed">{rootCause}</p>
          </div>
        )}

        {/* SAST Evidence / Remediation Guidance */}
        {selectedFinding.code_snippet && (
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-1">
              Evidence
            </div>
            <pre className="p-2.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] font-mono text-[12.5px] text-[#0F172A] overflow-x-auto">
              {selectedFinding.code_snippet}
            </pre>
          </div>
        )}

        {/* Recommendation Source & Validation Status */}
        <div className="border-t border-[#E2E8F0] pt-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Code Recommendation
            </span>
            <div className="flex items-center gap-1.5">
              <StatusBadge status={sourceType} />
              <StatusBadge status={valStatus} />
            </div>
          </div>

          {patch && (patch.suggested_code || patch.allow_deletion) && valStatus !== 'REJECTED' ? (
            <>
              <CodeDiffViewer
                diffUnified={patch.diff_unified}
                originalCode={patch.original_code}
                suggestedCode={patch.allow_deletion ? '(Line removed)' : patch.suggested_code}
                mode="unified"
              />
              {showChangeExpl && (
                <div>
                  <div className="text-xs font-semibold text-[#64748B] mb-0.5">Explanation of Changes</div>
                  <p className="text-[13px] text-[#0F172A] leading-relaxed">{changeExpl}</p>
                </div>
              )}
            </>
          ) : (
            <div className="p-3 rounded border border-amber-200 bg-amber-50 text-[13px] text-[#0F172A] flex items-start gap-2">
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

          {linkedReview?.validation_details && linkedReview.validation_details.length > 0 && (
            <p className="text-[12px] text-[#64748B]">
              {linkedReview.validation_details.join(' ')}
            </p>
          )}
        </div>

        {/* False Positive Optional Note */}
        <div className="pt-2 border-t border-[#E2E8F0]">
          <input
            type="text"
            value={fpNote}
            onChange={(e) => setFpNote(e.target.value)}
            placeholder="Optional false-positive or triage note..."
            className="w-full px-2.5 py-1.5 text-[13px] bg-white border border-[#E2E8F0] rounded text-[#0F172A] focus:outline-none focus:border-[#2563EB]"
          />
        </div>
      </div>

      {/* Applicable Actions Footer */}
      <div className="px-3.5 py-2.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center gap-1.5 shrink-0">
        <button
          type="button"
          disabled={!canViewDiff}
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
          disabled={!canApprove || busy}
          onClick={async () => {
            if (!linkedReview) return;
            setBusy(true);
            try {
              await onApprove(linkedReview.id);
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded bg-[#2563EB] hover:bg-blue-700 text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          <Check className="w-3.5 h-3.5" />
          <span>{selectedFinding.status === 'APPROVED' ? 'Approved' : 'Approve Fix'}</span>
        </button>

        <button
          type="button"
          disabled={!canApply || busy}
          onClick={() => setConfirmApplyOpen(true)}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded bg-[#16A34A] hover:bg-emerald-700 text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          <span>Apply Fix</span>
        </button>

        <button
          type="button"
          disabled={!linkedReview || busy}
          onClick={async () => {
            if (!linkedReview) return;
            setBusy(true);
            try {
              await onRevalidate(linkedReview.id);
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded bg-white border border-[#E2E8F0] hover:bg-slate-50 text-[#0F172A] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Revalidate</span>
        </button>

        <button
          type="button"
          disabled={busy || selectedFinding.status === 'IGNORED'}
          onClick={async () => {
            setBusy(true);
            try {
              await onUpdateStatus(selectedFinding.id, 'IGNORED');
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded bg-white border border-[#E2E8F0] hover:bg-slate-50 text-[#64748B] hover:text-[#0F172A] disabled:opacity-40 cursor-pointer"
        >
          <Ban className="w-3.5 h-3.5" />
          <span>Ignore</span>
        </button>

        <button
          type="button"
          disabled={busy || selectedFinding.status === 'FALSE_POSITIVE'}
          onClick={async () => {
            setBusy(true);
            try {
              await onSubmitFeedback(
                selectedFinding.id,
                fpNote || 'Marked as false positive from IDE issue panel.'
              );
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded bg-white border border-[#E2E8F0] hover:bg-amber-50 text-[#D97706] disabled:opacity-40 cursor-pointer"
        >
          <Flag className="w-3.5 h-3.5" />
          <span>Mark False Positive</span>
        </button>
      </div>

      <ConfirmDialog
        isOpen={confirmApplyOpen}
        title="Apply Validated Fix"
        description={`Apply the approved fix for "${selectedFinding.title}" inside the isolated remediated workspace copy and run verification? The original repository remains untouched.`}
        confirmLabel="Apply & Verify"
        busy={busy}
        onCancel={() => setConfirmApplyOpen(false)}
        onConfirm={async () => {
          setConfirmApplyOpen(false);
          setBusy(true);
          try {
            await onApply(selectedFinding, linkedReview);
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
};
