import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  ArrowUpDown,
  X,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Ban,
  Flag,
} from 'lucide-react';
import { ApiService } from '../../services/api';
import type { AiReviewItem, Finding, FindingStatus } from '../../types';
import { SeverityBadge } from '../SeverityBadge';
import { StatusBadge } from '../StatusBadge';
import { SyntaxCodeBlock } from '../SyntaxCodeBlock';
import { SkeletonBox } from '../Skeleton';
import { getFindingModule, SEVERITY_ORDER } from '../../utils/findingHelpers';

interface Props {
  scanId: string;
  findings: Finding[];
  aiReviews: AiReviewItem[];
  selectedFinding: Finding | null;
  onSelectFinding: (finding: Finding | null) => void;
  onUpdateStatus: (findingId: string, status: FindingStatus) => Promise<void>;
  onSubmitFeedback: (
    findingId: string,
    feedbackType: 'HELPFUL' | 'INCORRECT_FIX' | 'FALSE_POSITIVE' | 'NEEDS_CONTEXT',
    comment?: string,
    markFalsePositive?: boolean
  ) => Promise<void>;
  onViewSuggestedFix: (finding: Finding) => void;
}

type SortKey = 'severity' | 'title' | 'module' | 'file_path' | 'line_number' | 'confidence' | 'status';

export const IssuesTab: React.FC<Props> = ({
  scanId,
  findings,
  aiReviews,
  selectedFinding,
  onSelectFinding,
  onUpdateStatus,
  onSubmitFeedback,
  onViewSuggestedFix,
}) => {
  const [search, setSearch] = useState('');
  const [sevFilter, setSevFilter] = useState('ALL');
  const [moduleFilter, setModuleFilter] = useState('ALL');
  const [langFilter, setLangFilter] = useState('ALL');
  const [fileFilter, setFileFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [sortKey, setSortKey] = useState<SortKey>('severity');
  const [sortAsc, setSortAsc] = useState(true);
  const [page, setPage] = useState(1);
  const pageSize = 15;

  // Drawer source code state
  const [drawerCode, setDrawerCode] = useState<string | null>(null);
  const [drawerCodeLoading, setDrawerCodeLoading] = useState(false);
  const [drawerCodeBinary, setDrawerCodeBinary] = useState(false);
  const [fpReason, setFpReason] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  const uniqueLanguages = useMemo(
    () => Array.from(new Set(findings.map((f) => f.language).filter(Boolean) as string[])).sort(),
    [findings]
  );
  const uniqueFiles = useMemo(
    () => Array.from(new Set(findings.map((f) => f.file_path).filter(Boolean) as string[])).sort(),
    [findings]
  );
  const uniqueStatuses = useMemo(
    () => Array.from(new Set(findings.map((f) => f.status).filter(Boolean))).sort(),
    [findings]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return findings
      .filter((f) => {
        if (sevFilter !== 'ALL' && f.severity !== sevFilter) return false;
        if (moduleFilter !== 'ALL' && getFindingModule(f) !== moduleFilter) return false;
        if (langFilter !== 'ALL' && (f.language || '') !== langFilter) return false;
        if (fileFilter !== 'ALL' && (f.file_path || '') !== fileFilter) return false;
        if (statusFilter !== 'ALL' && f.status !== statusFilter) return false;
        if (q) {
          const hay = `${f.title} ${f.rule_id} ${f.file_path || ''} ${f.description}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortKey === 'severity') {
          cmp = (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9);
        } else if (sortKey === 'module') {
          cmp = getFindingModule(a).localeCompare(getFindingModule(b));
        } else if (sortKey === 'line_number') {
          cmp = (a.line_number || 0) - (b.line_number || 0);
        } else {
          cmp = String(a[sortKey] || '').localeCompare(String(b[sortKey] || ''));
        }
        return sortAsc ? cmp : -cmp;
      });
  }, [findings, search, sevFilter, moduleFilter, langFilter, fileFilter, statusFilter, sortKey, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedFindings = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => {
    setPage(1);
  }, [search, sevFilter, moduleFilter, langFilter, fileFilter, statusFilter]);

  // Escape closes details drawer
  useEffect(() => {
    if (!selectedFinding) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onSelectFinding(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedFinding, onSelectFinding]);

  // Fetch file content for selected finding drawer
  useEffect(() => {
    setFpReason('');
    if (!selectedFinding?.file_path) {
      setDrawerCode(null);
      setDrawerCodeBinary(false);
      return;
    }
    let cancelled = false;
    setDrawerCodeLoading(true);
    ApiService.getScanFileContent(scanId, selectedFinding.file_path)
      .then((res) => {
        if (cancelled) return;
        setDrawerCodeBinary(Boolean(res.is_binary));
        setDrawerCode(res.content || null);
      })
      .catch(() => {
        if (!cancelled) {
          setDrawerCode(null);
          setDrawerCodeBinary(false);
        }
      })
      .finally(() => {
        if (!cancelled) setDrawerCodeLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scanId, selectedFinding]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((p) => !p);
    else {
      setSortKey(key);
      setSortAsc(true);
    }
  };

  const getLinkedReview = (finding: Finding): AiReviewItem | undefined =>
    aiReviews.find((r) => r.linked_finding_id === finding.id);

  // Extract snippet window around finding line for drawer preview
  const drawerSnippetInfo = useMemo(() => {
    if (!drawerCode || !selectedFinding) return null;
    const lines = drawerCode.split('\n');
    const target = selectedFinding.line_number || 1;
    const startIdx = Math.max(0, target - 6);
    const endIdx = Math.min(lines.length, target + 6);
    return {
      code: lines.slice(startIdx, endIdx).join('\n'),
      startLine: startIdx + 1,
      highlightLines: [target],
    };
  }, [drawerCode, selectedFinding]);

  const selectedReview = selectedFinding ? getLinkedReview(selectedFinding) : undefined;

  return (
    <div className="space-y-3">
      {/* Filter Toolbar */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-3 shadow-2xs flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, rule ID, file..."
            aria-label="Search issues"
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[#0F172A] placeholder-[#64748B] focus:outline-none focus:border-[#2563EB]"
          />
        </div>

        <select
          value={sevFilter}
          onChange={(e) => setSevFilter(e.target.value)}
          aria-label="Filter by severity"
          className="px-2.5 py-1.5 text-xs bg-white border border-[#E2E8F0] rounded-md text-[#0F172A] cursor-pointer"
        >
          <option value="ALL">Severity: All</option>
          {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'].map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>

        <select
          value={moduleFilter}
          onChange={(e) => setModuleFilter(e.target.value)}
          aria-label="Filter by module"
          className="px-2.5 py-1.5 text-xs bg-white border border-[#E2E8F0] rounded-md text-[#0F172A] cursor-pointer"
        >
          <option value="ALL">Module: All</option>
          {['Code Quality', 'SAST', 'DAST', 'LLM Governance'].map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>

        <select
          value={langFilter}
          onChange={(e) => setLangFilter(e.target.value)}
          aria-label="Filter by language"
          className="px-2.5 py-1.5 text-xs bg-white border border-[#E2E8F0] rounded-md text-[#0F172A] cursor-pointer"
        >
          <option value="ALL">Language: All</option>
          {uniqueLanguages.map((l) => (
            <option key={l} value={l}>{l}</option>
          ))}
        </select>

        <select
          value={fileFilter}
          onChange={(e) => setFileFilter(e.target.value)}
          aria-label="Filter by file"
          className="px-2.5 py-1.5 text-xs bg-white border border-[#E2E8F0] rounded-md text-[#0F172A] max-w-[180px] cursor-pointer"
        >
          <option value="ALL">File: All</option>
          {uniqueFiles.map((fp) => (
            <option key={fp} value={fp}>{fp}</option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by status"
          className="px-2.5 py-1.5 text-xs bg-white border border-[#E2E8F0] rounded-md text-[#0F172A] cursor-pointer"
        >
          <option value="ALL">Status: All</option>
          {uniqueStatuses.map((st) => (
            <option key={st} value={st}>{st}</option>
          ))}
        </select>

        {(search || sevFilter !== 'ALL' || moduleFilter !== 'ALL' || langFilter !== 'ALL' || fileFilter !== 'ALL' || statusFilter !== 'ALL') && (
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setSevFilter('ALL');
              setModuleFilter('ALL');
              setLangFilter('ALL');
              setFileFilter('ALL');
              setStatusFilter('ALL');
            }}
            className="px-2.5 py-1.5 text-xs font-medium text-[#64748B] hover:text-[#0F172A] cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>

      {/* Issues Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center space-y-1.5">
            <p className="text-sm font-medium text-[#0F172A]">No matching issues found</p>
            <p className="text-xs text-[#64748B]">
              {findings.length === 0
                ? 'This scan did not report any security or quality issues.'
                : 'Adjust filters or search query to inspect other findings.'}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                    {(
                      [
                        ['severity', 'Severity'],
                        ['title', 'Issue Title'],
                        ['module', 'Module'],
                        ['file_path', 'File Path'],
                        ['line_number', 'Line'],
                        ['confidence', 'Confidence'],
                        ['status', 'Status'],
                      ] as Array<[SortKey, string]>
                    ).map(([key, label]) => (
                      <th key={key} className="py-2.5 px-3 font-semibold whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort(key)}
                          className="inline-flex items-center gap-1 hover:text-[#0F172A] cursor-pointer"
                        >
                          <span>{label}</span>
                          <ArrowUpDown className="w-3 h-3 opacity-60" />
                        </button>
                      </th>
                    ))}
                    <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {pagedFindings.map((f) => {
                    const isSelected = selectedFinding?.id === f.id;
                    return (
                      <tr
                        key={f.id}
                        onClick={() => onSelectFinding(f)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-50/70' : 'hover:bg-[#F8FAFC]'
                        }`}
                      >
                        <td className="py-2.5 px-3">
                          <SeverityBadge severity={f.severity} size="sm" />
                        </td>
                        <td className="py-2.5 px-3 max-w-[280px]">
                          <div className="font-medium text-[#0F172A] truncate">{f.title}</div>
                          <div className="text-[11px] font-mono text-[#64748B] truncate">{f.rule_id}</div>
                        </td>
                        <td className="py-2.5 px-3 text-[#64748B] whitespace-nowrap">
                          {getFindingModule(f)}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[#0F172A] max-w-[200px] truncate">
                          {f.file_path || 'Runtime'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[#64748B]">
                          {f.line_number ?? '—'}
                        </td>
                        <td className="py-2.5 px-3 text-[#64748B]">{f.confidence || 'HIGH'}</td>
                        <td className="py-2.5 px-3">
                          <StatusBadge status={f.status} />
                        </td>
                        <td
                          className="py-2.5 px-3 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onSelectFinding(f)}
                              className="px-2 py-1 text-[11px] font-medium text-[#2563EB] hover:bg-blue-50 rounded cursor-pointer"
                            >
                              Details
                            </button>
                            <button
                              type="button"
                              onClick={() => onUpdateStatus(f.id, 'IGNORED')}
                              className="px-2 py-1 text-[11px] font-medium text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 rounded cursor-pointer"
                              title="Ignore finding"
                            >
                              Ignore
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="px-4 py-2.5 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center justify-between text-xs text-[#64748B]">
              <span>
                Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filtered.length)} of{' '}
                {filtered.length} issues
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="p-1 rounded border border-[#E2E8F0] bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  aria-label="Previous page"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="px-2 font-mono text-[#0F172A]">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="p-1 rounded border border-[#E2E8F0] bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  aria-label="Next page"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Right-Side Issue Details Drawer */}
      {selectedFinding && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-slate-900/30"
          role="dialog"
          aria-modal="true"
          aria-label="Issue details drawer"
          onClick={() => onSelectFinding(null)}
        >
          <div
            className="w-full max-w-2xl bg-white h-full border-l border-[#E2E8F0] shadow-xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <SeverityBadge severity={selectedFinding.severity} size="sm" />
                  <StatusBadge status={selectedFinding.status} />
                  <span className="text-[11px] font-mono text-[#64748B] bg-[#F8FAFC] px-1.5 py-0.5 rounded border border-[#E2E8F0]">
                    {selectedFinding.rule_id}
                  </span>
                  {selectedFinding.language && (
                    <span className="text-[11px] text-[#64748B]">
                      {selectedFinding.language}
                      {selectedFinding.framework ? ` • ${selectedFinding.framework}` : ''}
                    </span>
                  )}
                </div>
                <h3 className="text-base font-semibold text-[#0F172A] leading-snug">
                  {selectedFinding.title}
                </h3>
                <p className="text-xs font-mono text-[#64748B]">
                  {selectedFinding.file_path || 'Runtime target'}
                  {selectedFinding.line_number ? `:${selectedFinding.line_number}` : ''} • Confidence:{' '}
                  {selectedFinding.confidence}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectFinding(null)}
                className="p-1.5 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 cursor-pointer shrink-0"
                aria-label="Close issue details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              <div>
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1">
                  Issue Description
                </h4>
                <p className="text-[#0F172A] leading-relaxed">{selectedFinding.description}</p>
              </div>

              <div>
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1">
                  Root Cause
                </h4>
                <p className="text-[#0F172A] leading-relaxed">
                  {selectedReview?.root_cause || selectedFinding.remediation_guidance || 'Not specified.'}
                </p>
              </div>

              {selectedFinding.code_snippet && (
                <div>
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1">
                    Evidence
                  </h4>
                  <pre className="p-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md font-mono text-[12px] text-[#0F172A] overflow-x-auto">
                    {selectedFinding.code_snippet}
                  </pre>
                </div>
              )}

              {/* Original Source Code with Highlighted Line */}
              <div>
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] mb-1.5">
                  Original Source Code
                </h4>
                {drawerCodeLoading ? (
                  <SkeletonBox className="h-32 w-full" />
                ) : drawerCodeBinary ? (
                  <div className="p-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[#64748B]">
                    Binary file content is not displayed as source code.
                  </div>
                ) : drawerSnippetInfo ? (
                  <SyntaxCodeBlock
                    code={drawerSnippetInfo.code}
                    startLine={drawerSnippetInfo.startLine}
                    highlightLines={drawerSnippetInfo.highlightLines}
                    maxHeightClass="max-h-60"
                  />
                ) : (
                  <div className="p-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[#64748B]">
                    Source file context unavailable for this finding.
                  </div>
                )}
              </div>

              {/* AI Recommendations */}
              <div className="p-3.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                    AI Recommendation
                  </h4>
                  {selectedReview && <StatusBadge status={selectedReview.validation_status || 'PENDING'} />}
                </div>
                {selectedReview ? (
                  <>
                    <p className="text-[#0F172A] leading-relaxed">
                      {selectedReview.manual_review_reason || selectedReview.explanation_simple}
                    </p>
                    <div className="flex items-center gap-3 text-[11px] text-[#64748B]">
                      <span>Source: {selectedReview.suggestion_source || 'RULE_BASED'}</span>
                      <span>Confidence: {Math.round((selectedReview.confidence_score || 0) * 100)}%</span>
                    </div>
                  </>
                ) : (
                  <p className="text-[#64748B]">
                    {selectedFinding.remediation_guidance || 'Manual review required.'}
                  </p>
                )}
              </div>

              {selectedFinding.contextual_false_positive_likely && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-[#0F172A]">
                  <span className="font-semibold text-[#D97706]">Contextual Review Note: </span>
                  {selectedFinding.false_positive_reason}
                </div>
              )}

              {/* False Positive / Feedback Input */}
              <div className="pt-2 border-t border-[#E2E8F0] space-y-2">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                  False Positive Reason / Triage Note
                </label>
                <input
                  type="text"
                  value={fpReason}
                  onChange={(e) => setFpReason(e.target.value)}
                  placeholder="Optional reason or reviewer note..."
                  className="w-full px-3 py-1.5 text-xs bg-white border border-[#E2E8F0] rounded-md text-[#0F172A]"
                />
              </div>
            </div>

            {/* Drawer Footer Actions */}
            <div className="px-5 py-3 bg-[#F8FAFC] border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={async () => {
                    setBusyAction(true);
                    try {
                      await onUpdateStatus(selectedFinding.id, 'IGNORED');
                    } finally {
                      setBusyAction(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] hover:bg-slate-100 text-[#0F172A] rounded-md cursor-pointer disabled:opacity-50"
                >
                  <Ban className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>Ignore</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={async () => {
                    setBusyAction(true);
                    try {
                      await onSubmitFeedback(
                        selectedFinding.id,
                        'FALSE_POSITIVE',
                        fpReason || 'Marked false positive in issue details drawer.',
                        true
                      );
                    } finally {
                      setBusyAction(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] hover:bg-amber-50 text-[#D97706] rounded-md cursor-pointer disabled:opacity-50"
                >
                  <Flag className="w-3.5 h-3.5" />
                  <span>Mark False Positive</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => onViewSuggestedFix(selectedFinding)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-blue-700 text-white rounded-md cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>View Suggested Fix</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
