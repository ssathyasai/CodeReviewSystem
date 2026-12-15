import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  X,
  Copy,
  RefreshCw,
  FileCode,
  Play,
  AlertTriangle,
} from 'lucide-react';
import type { AiReviewItem } from '../../types';
import { StatusBadge } from '../StatusBadge';
import { SeverityBadge } from '../SeverityBadge';
import { DiffViewer, SyntaxCodeBlock } from '../SyntaxCodeBlock';
import { ConfirmDialog } from '../ConfirmDialog';

interface Props {
  recommendations: AiReviewItem[];
  focusedRecId?: string | null;
  onApprove: (recId: string) => Promise<void>;
  onReject: (recId: string) => Promise<void>;
  onRevalidate: (recId: string) => Promise<void>;
  onApplySelected: (recommendationIds: string[]) => Promise<void>;
  isApplying: boolean;
}

export const AiFixesTab: React.FC<Props> = ({
  recommendations,
  focusedRecId,
  onApprove,
  onReject,
  onRevalidate,
  onApplySelected,
  isApplying,
}) => {
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [selectedRecId, setSelectedRecId] = useState<string>('');
  const [checkedRecIds, setCheckedRecIds] = useState<Record<string, boolean>>({});
  const [diffMode, setDiffMode] = useState<'side-by-side' | 'unified' | 'code'>('side-by-side');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revalidatingId, setRevalidatingId] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Group recommendations by file path
  const fileGroups = useMemo(() => {
    const map = new Map<string, AiReviewItem[]>();
    for (const r of recommendations) {
      const fp = r.file_path || 'unknown';
      const arr = map.get(fp) || [];
      arr.push(r);
      map.set(fp, arr);
    }
    return Array.from(map.entries()).map(([filePath, items]) => ({ filePath, items }));
  }, [recommendations]);

  // Sync initial selection or external focus
  useEffect(() => {
    if (focusedRecId) {
      const match = recommendations.find((r) => r.id === focusedRecId || r.linked_finding_id === focusedRecId);
      if (match) {
        setSelectedFile(match.file_path);
        setSelectedRecId(match.id);
        return;
      }
    }
    if ((!selectedFile || !fileGroups.some((g) => g.filePath === selectedFile)) && fileGroups.length > 0) {
      setSelectedFile(fileGroups[0].filePath);
      setSelectedRecId(fileGroups[0].items[0]?.id || '');
    }
  }, [focusedRecId, recommendations, fileGroups, selectedFile]);

  const currentFileItems = useMemo(
    () => fileGroups.find((g) => g.filePath === selectedFile)?.items || [],
    [fileGroups, selectedFile]
  );

  const activeRec = useMemo(
    () =>
      currentFileItems.find((r) => r.id === selectedRecId) ||
      currentFileItems[0] ||
      recommendations[0] ||
      null,
    [currentFileItems, selectedRecId, recommendations]
  );

  const isPatchValidatedApplicable = (r: AiReviewItem): boolean =>
    Boolean(r.patch?.suggested_code) && r.validation_status === 'VALIDATED';

  // Sync checked state when recommendations get approved
  useEffect(() => {
    setCheckedRecIds((prev) => {
      const next = { ...prev };
      for (const r of recommendations) {
        if (r.status === 'APPROVE' && isPatchValidatedApplicable(r) && next[r.id] === undefined) {
          next[r.id] = true;
        }
        if (!isPatchValidatedApplicable(r)) {
          delete next[r.id];
        }
      }
      return next;
    });
  }, [recommendations]);

  const selectedValidatedIds = Object.entries(checkedRecIds)
    .filter(([id, checked]) => {
      if (!checked) return false;
      const item = recommendations.find((r) => r.id === id);
      return item ? isPatchValidatedApplicable(item) : false;
    })
    .map(([id]) => id);

  if (recommendations.length === 0) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-10 text-center space-y-1.5">
        <p className="text-sm font-semibold text-[#0F172A]">No AI code review recommendations available</p>
        <p className="text-xs text-[#64748B]">
          Run a scan with AI Code Review enabled to generate language-validated code suggestions and diffs.
        </p>
      </div>
    );
  }

  const activePatch = activeRec?.patch;
  const activeCanApply = activeRec ? isPatchValidatedApplicable(activeRec) : false;

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  return (
    <div className="space-y-3">
      {/* Top Review Action Bar */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
        <div className="flex items-center gap-3 text-xs">
          <span className="font-semibold text-[#0F172A]">
            {selectedValidatedIds.length} validated fix{selectedValidatedIds.length === 1 ? '' : 'es'} selected
          </span>
          <span className="text-[#64748B]">
            Only validated, applicable patches can be selected and applied.
          </span>
        </div>

        <button
          type="button"
          disabled={selectedValidatedIds.length === 0 || isApplying}
          onClick={() => setConfirmOpen(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#2563EB] hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-md cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{isApplying ? 'Applying & Verifying...' : `Apply Selected Fixes (${selectedValidatedIds.length})`}</span>
        </button>
      </div>

      {/* Split Code Review Workbench */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left Panel: Files & Fix Checkboxes */}
        <div className="lg:col-span-4 bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
          <div className="px-3.5 py-2.5 bg-[#F8FAFC] border-b border-[#E2E8F0] text-xs font-semibold text-[#0F172A]">
            Files with Proposed Reviews ({fileGroups.length})
          </div>
          <div className="divide-y divide-[#E2E8F0] max-h-[600px] overflow-y-auto">
            {fileGroups.map((group) => {
              const isFileActive = selectedFile === group.filePath;
              return (
                <div key={group.filePath} className={isFileActive ? 'bg-blue-50/30' : ''}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedFile(group.filePath);
                      setSelectedRecId(group.items[0]?.id || '');
                    }}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[#F8FAFC] cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileCode className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                      <span className="text-xs font-mono font-medium text-[#0F172A] truncate">
                        {group.filePath}
                      </span>
                    </div>
                    <span className="px-1.5 py-0.5 text-[11px] font-mono bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[#64748B] shrink-0">
                      {group.items.length}
                    </span>
                  </button>

                  {/* Individual Fix Items in File */}
                  <div className="px-3 pb-2 space-y-1">
                    {group.items.map((item) => {
                      const valid = isPatchValidatedApplicable(item);
                      const isActive = activeRec?.id === item.id;
                      return (
                        <div
                          key={item.id}
                          onClick={() => {
                            setSelectedFile(group.filePath);
                            setSelectedRecId(item.id);
                          }}
                          className={`flex items-start gap-2 px-2 py-1.5 rounded border text-xs cursor-pointer ${
                            isActive
                              ? 'border-[#2563EB] bg-blue-50/70'
                              : 'border-[#E2E8F0] bg-white hover:bg-[#F8FAFC]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(checkedRecIds[item.id])}
                            disabled={!valid}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) =>
                              setCheckedRecIds((prev) => ({
                                ...prev,
                                [item.id]: e.target.checked,
                              }))
                            }
                            aria-label={`Select fix for ${item.title}`}
                            title={
                              valid
                                ? 'Include in Apply Selected Fixes'
                                : 'Only validated applicable patches can be selected'
                            }
                            className="mt-0.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="font-medium text-[#0F172A] truncate">
                              Line {item.line_number}: {item.title.replace(/^Review for\s+/i, '')}
                            </div>
                            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                              <StatusBadge status={item.validation_status || 'PENDING'} />
                              <span className="text-[10px] text-[#64748B]">
                                {item.suggestion_source === 'AI_GENERATED' ? 'AI' : item.suggestion_source === 'RULE_BASED' ? 'Rule' : 'Manual'}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Panel: Diff Viewer & Controls */}
        <div className="lg:col-span-8 bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
          {activeRec && (
            <>
              <div className="px-4 py-3 border-b border-[#E2E8F0] flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <SeverityBadge severity={activeRec.severity} size="sm" />
                    <StatusBadge status={activeRec.validation_status || 'PENDING'} />
                    <StatusBadge status={activeRec.status} />
                    {activeRec.applicable_language && (
                      <span className="px-2 py-0.5 text-[11px] font-mono bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[#0F172A]">
                        {activeRec.applicable_language}
                        {activeRec.applicable_framework ? ` • ${activeRec.applicable_framework}` : ''}
                      </span>
                    )}
                    <span className="text-[11px] text-[#64748B]">
                      Source: {activeRec.suggestion_source === 'AI_GENERATED' ? 'AI-Generated' : activeRec.suggestion_source === 'RULE_BASED' ? 'Rule-Based' : 'Manual Review'}
                    </span>
                  </div>
                  <h4 className="text-sm font-semibold text-[#0F172A]">{activeRec.title}</h4>
                  <p className="text-xs font-mono text-[#64748B]">
                    {activeRec.file_path}:{activeRec.line_number} &bull; Confidence:{' '}
                    {Math.round((activeRec.confidence_score || 0) * 100)}%
                  </p>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    disabled={revalidatingId === activeRec.id}
                    onClick={async () => {
                      setRevalidatingId(activeRec.id);
                      try {
                        await onRevalidate(activeRec.id);
                      } finally {
                        setRevalidatingId(null);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-[#E2E8F0] hover:bg-slate-50 text-[#0F172A] rounded-md cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${revalidatingId === activeRec.id ? 'animate-spin' : ''}`} />
                    <span>Revalidate</span>
                  </button>

                  {activeCanApply && (
                    <>
                      <button
                        type="button"
                        onClick={() => onApprove(activeRec.id)}
                        disabled={activeRec.status === 'APPROVE'}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#16A34A] hover:bg-emerald-700 disabled:opacity-50 text-white rounded-md cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{activeRec.status === 'APPROVE' ? 'Approved' : 'Approve'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onReject(activeRec.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-[#E2E8F0] hover:bg-red-50 text-[#DC2626] rounded-md cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                    </>
                  )}

                  {activePatch?.suggested_code && (
                    <button
                      type="button"
                      onClick={() => handleCopy(activePatch.suggested_code, activeRec.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-[#E2E8F0] hover:bg-slate-50 text-[#0F172A] rounded-md cursor-pointer"
                    >
                      {copiedId === activeRec.id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy Code</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

              <div className="p-4 space-y-4 text-xs">
                {/* Explanation */}
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                    Explanation
                  </div>
                  <p className="text-[#0F172A] leading-relaxed">
                    {activePatch?.explanation || activeRec.explanation_simple || activeRec.issue_explanation}
                  </p>
                  {activeRec.validation_details && activeRec.validation_details.length > 0 && (
                    <p className="text-[11px] text-[#64748B]">
                      Validation: {activeRec.validation_details.join(' ')}
                    </p>
                  )}
                </div>

                {/* Diff View Toggle + Code */}
                {!activePatch?.suggested_code ||
                activeRec.validation_status === 'REJECTED' ||
                activeRec.validation_status === 'MANUAL_REVIEW_REQUIRED' ? (
                  <div className="p-4 bg-amber-50 border border-amber-200 rounded-md flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-semibold text-[#0F172A]">Manual review required</p>
                      <p className="text-[#64748B] leading-relaxed">
                        {activeRec.manual_review_reason ||
                          'No validated automated patch is available for this finding.'}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="inline-flex rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
                        {(
                          [
                            ['side-by-side', 'Side-by-Side Diff'],
                            ['unified', 'Unified Diff'],
                            ['code', 'Original & Suggested'],
                          ] as const
                        ).map(([modeKey, label]) => (
                          <button
                            key={modeKey}
                            type="button"
                            onClick={() => setDiffMode(modeKey)}
                            className={`px-2.5 py-1 text-[11px] font-medium rounded cursor-pointer ${
                              diffMode === modeKey
                                ? 'bg-white text-[#0F172A] shadow-2xs'
                                : 'text-[#64748B] hover:text-[#0F172A]'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {diffMode === 'code' ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <div className="text-[11px] font-medium text-[#DC2626] mb-1">Original Code</div>
                          <SyntaxCodeBlock
                            code={activePatch.original_code}
                            startLine={activePatch.line_start || 1}
                            maxHeightClass="max-h-72"
                          />
                        </div>
                        <div>
                          <div className="text-[11px] font-medium text-[#16A34A] mb-1">Suggested Code</div>
                          <SyntaxCodeBlock
                            code={activePatch.suggested_code}
                            startLine={activePatch.line_start || 1}
                            maxHeightClass="max-h-72"
                          />
                        </div>
                      </div>
                    ) : (
                      <DiffViewer
                        diffUnified={activePatch.diff_unified}
                        originalCode={activePatch.original_code}
                        suggestedCode={activePatch.suggested_code}
                        mode={diffMode}
                      />
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmOpen}
        title="Apply Selected Validated Fixes"
        description={`This will apply ${selectedValidatedIds.length} validated patch(es) to an isolated remediated workspace copy and re-run static/governance verification. Your original repository remains untouched.`}
        confirmLabel="Apply & Verify"
        busy={isApplying}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={async () => {
          setConfirmOpen(false);
          await onApplySelected(selectedValidatedIds);
        }}
      />
    </div>
  );
};
