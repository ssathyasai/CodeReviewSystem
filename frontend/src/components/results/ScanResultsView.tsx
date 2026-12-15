import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Download,
  RefreshCw,
  AlertCircle,
} from 'lucide-react';
import { ApiService } from '../../services/api';
import type {
  AiReviewSummary,
  Finding,
  FindingStatus,
  Scan,
  ScanArtifacts,
  ScanDirectoryInfo,
} from '../../types';
import { StatusBadge } from '../StatusBadge';
import { ConfirmDialog } from '../ConfirmDialog';
import { useToast } from '../Toast';
import { formatDuration, formatTimestamp } from '../../utils/findingHelpers';
import { OverviewTab } from './OverviewTab';
import { IssuesTab } from './IssuesTab';
import { AiFixesTab } from './AiFixesTab';
import { FileExplorerTab } from './FileExplorerTab';
import { VerificationTab } from './VerificationTab';
import { ResultsReportsTab } from './ResultsReportsTab';

type ResultTab = 'overview' | 'issues' | 'ai-fixes' | 'explorer' | 'verification' | 'reports';

interface Props {
  scan: Scan;
  findings: Finding[];
  aiReviews: AiReviewSummary | null;
  directoryInfo: ScanDirectoryInfo | null;
  onRefreshData: () => Promise<void>;
  onNavigateView: (view: string, scanId?: string | null) => void;
  onRescanStarted: (newScanId: string) => void;
}

export const ScanResultsView: React.FC<Props> = ({
  scan,
  findings,
  aiReviews,
  directoryInfo,
  onRefreshData,
  onNavigateView,
  onRescanStarted,
}) => {
  const { showToast } = useToast();
  const [activeTab, setActiveTab] = useState<ResultTab>('overview');
  const [selectedFinding, setSelectedFinding] = useState<Finding | null>(null);
  const [focusedRecId, setFocusedRecId] = useState<string | null>(null);
  const [previousScan, setPreviousScan] = useState<Scan | null>(null);
  const [artifacts, setArtifacts] = useState<ScanArtifacts | null>(null);
  const [loadingArtifacts, setLoadingArtifacts] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [rescanConfirmOpen, setRescanConfirmOpen] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [isApplyingFixes, setIsApplyingFixes] = useState(false);
  const [actionError, setActionError] = useState('');
  const exportRef = useRef<HTMLDivElement>(null);

  // Close export dropdown on outside click or Escape
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // Load artifact availability & previous scan for comparison
  useEffect(() => {
    let cancelled = false;
    setLoadingArtifacts(true);
    Promise.all([
      ApiService.getScanArtifacts(scan.id).catch(() => null),
      ApiService.listScans(undefined, 50).catch(() => ({ scans: [] })),
    ])
      .then(([art, listRes]) => {
        if (cancelled) return;
        if (art) setArtifacts(art);
        const candidates = (listRes?.scans || []).filter(
          (s: Scan) =>
            s.id !== scan.id &&
            (s.project_name === scan.project_name ||
              (s.source_identifier && s.source_identifier === scan.source_identifier)) &&
            new Date(s.created_at).getTime() < new Date(scan.created_at).getTime()
        );
        candidates.sort(
          (a: Scan, b: Scan) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        setPreviousScan(candidates[0] || null);
      })
      .finally(() => {
        if (!cancelled) setLoadingArtifacts(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scan.id, scan.project_name, scan.source_identifier, scan.created_at, scan.last_verification]);

  // Keep selectedFinding synchronized with updated findings list
  useEffect(() => {
    if (!selectedFinding) return;
    const updated = findings.find((f) => f.id === selectedFinding.id);
    if (updated) setSelectedFinding(updated);
  }, [findings]);

  const cov = scan.summary?.file_coverage;
  const activeIssuesCount = useMemo(
    () => findings.filter((f) => !['VERIFIED', 'RESOLVED', 'FALSE_POSITIVE', 'IGNORED'].includes(f.status)).length,
    [findings]
  );
  const riskScore = scan.summary?.risk_score ?? 0;
  const filesAnalyzed = cov?.successfully_analyzed_files ?? scan.summary?.files_analyzed ?? 0;
  const totalDiscovered = cov?.total_discovered_files ?? filesAnalyzed;
  const linesOfCode = cov?.lines_analyzed || scan.summary?.total_lines_of_code || 0;
  const durationStr = formatDuration(scan.summary?.scan_duration_seconds);

  const handleUpdateFindingStatus = async (findingId: string, status: FindingStatus) => {
    setActionError('');
    try {
      await ApiService.updateFindingStatus(scan.id, findingId, status);
      await onRefreshData();
      showToast('success', 'Issue status updated', `Marked as ${status.replace(/_/g, ' ').toLowerCase()}.`);
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Failed to update finding status.';
      setActionError(msg);
      showToast('error', 'Status update failed', msg);
    }
  };

  const handleSubmitFeedback = async (
    findingId: string,
    feedbackType: 'HELPFUL' | 'INCORRECT_FIX' | 'FALSE_POSITIVE' | 'NEEDS_CONTEXT',
    comment?: string,
    markFalsePositive?: boolean
  ) => {
    setActionError('');
    try {
      await ApiService.submitFindingFeedback(scan.id, findingId, {
        feedback_type: feedbackType,
        comment,
        mark_false_positive: markFalsePositive,
      });
      await onRefreshData();
      showToast(
        'success',
        markFalsePositive ? 'Marked as false positive' : 'Feedback recorded',
        'Risk score and issue metrics updated.'
      );
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Failed to record feedback.';
      setActionError(msg);
      showToast('error', 'Feedback failed', msg);
    }
  };

  const handleApproveRec = async (recId: string) => {
    setActionError('');
    try {
      await ApiService.applyReviewAction(scan.id, recId, 'APPROVE', undefined, 'HELPFUL');
      await onRefreshData();
      showToast('success', 'Patch approved', 'Ready to apply in isolated workspace.');
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Failed to approve recommendation.';
      setActionError(msg);
      showToast('error', 'Approval failed', msg);
    }
  };

  const handleRejectRec = async (recId: string) => {
    setActionError('');
    try {
      await ApiService.applyReviewAction(scan.id, recId, 'REJECT', undefined, 'INCORRECT_FIX');
      await onRefreshData();
      showToast('info', 'Suggestion rejected');
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Failed to reject recommendation.';
      setActionError(msg);
      showToast('error', 'Rejection failed', msg);
    }
  };

  const handleRevalidateRec = async (recId: string) => {
    setActionError('');
    try {
      const res = await ApiService.revalidateRecommendation(scan.id, recId);
      await onRefreshData();
      showToast(
        'info',
        'Patch revalidated',
        `Validation status: ${res.recommendation?.validation_status || 'Updated'}`
      );
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Revalidation failed.';
      setActionError(msg);
      showToast('error', 'Revalidation failed', msg);
    }
  };

  const handleApplySelectedFixes = async (recommendationIds: string[]) => {
    setActionError('');
    setIsApplyingFixes(true);
    try {
      const res = await ApiService.remediateScan(scan.id, { recommendation_ids: recommendationIds });
      const art = await ApiService.getScanArtifacts(scan.id).catch(() => null);
      if (art) setArtifacts(art);
      await onRefreshData();
      const verified = res.verified_finding_ids?.length || 0;
      const failed = res.failed_finding_ids?.length || 0;
      showToast(
        failed > 0 ? 'warning' : 'success',
        `Applied ${res.fixes_applied_count} patch(es)`,
        `${verified} verified, ${failed} failed. Updated risk score: ${res.risk_score}/100.`
      );
      setActiveTab('verification');
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Failed to apply selected fixes.';
      setActionError(msg);
      showToast('error', 'Remediation failed', msg);
    } finally {
      setIsApplyingFixes(false);
    }
  };

  const handleRollback = async (changeId?: string) => {
    setActionError('');
    try {
      const res = await ApiService.rollbackRemediation(scan.id, changeId);
      const art = await ApiService.getScanArtifacts(scan.id).catch(() => null);
      if (art) setArtifacts(art);
      await onRefreshData();
      showToast(
        'success',
        'Rollback completed',
        `Restored ${(res.restored_files || []).length} file(s) from batch ${res.rolled_back_change_id}.`
      );
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Rollback failed.';
      setActionError(msg);
      showToast('error', 'Rollback failed', msg);
    }
  };

  const handleRescan = async () => {
    setRescanning(true);
    setActionError('');
    try {
      const res = await ApiService.rescanProject(scan.id);
      showToast('info', 'Rescan started', `New scan ${res.scan_id} queued.`);
      onRescanStarted(res.scan_id);
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Failed to start rescan.';
      setActionError(msg);
      showToast('error', 'Rescan failed', msg);
    } finally {
      setRescanning(false);
      setRescanConfirmOpen(false);
    }
  };

  const tabs: Array<{ id: ResultTab; label: string; count?: number }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'issues', label: 'Issues', count: findings.length },
    { id: 'ai-fixes', label: 'AI Fixes', count: aiReviews?.recommendations?.length || 0 },
    { id: 'explorer', label: 'File Explorer', count: directoryInfo?.total_files ?? filesAnalyzed },
    { id: 'verification', label: 'Verification' },
    { id: 'reports', label: 'Reports' },
  ];

  const riskAccent =
    riskScore >= 70
      ? 'text-[#DC2626]'
      : riskScore >= 40
      ? 'text-[#EA580C]'
      : riskScore > 0
      ? 'text-[#D97706]'
      : 'text-[#16A34A]';

  return (
    <div className="p-4 sm:p-5 max-w-[1440px] mx-auto space-y-4">
      {/* 1. PROJECT HEADER */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3.5 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          {/* Breadcrumb */}
          <div className="flex items-center gap-1.5 text-xs text-[#64748B] flex-wrap">
            <button
              type="button"
              onClick={() => onNavigateView('projects')}
              className="hover:text-[#0F172A] cursor-pointer"
            >
              Projects
            </button>
            <span>/</span>
            <span className="font-medium text-[#0F172A]">{scan.project_name}</span>
            <span>/</span>
            <span>Scan Results</span>
          </div>

          {/* Project Title + Status */}
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-lg font-semibold text-[#0F172A] tracking-tight truncate">
              {scan.project_name}
            </h2>
            <StatusBadge status={scan.status} size="sm" />
            <span className="font-mono text-[11px] text-[#64748B] bg-[#F8FAFC] px-2 py-0.5 rounded border border-[#E2E8F0]">
              {scan.id}
            </span>
          </div>

          {/* Metadata Row */}
          <div className="flex items-center gap-3 text-xs text-[#64748B] flex-wrap">
            <span>Scanned: {formatTimestamp(scan.completed_at || scan.created_at)}</span>
            <span>&bull;</span>
            <span>
              Languages:{' '}
              <strong className="font-medium text-[#0F172A]">
                {scan.languages?.length
                  ? scan.languages.slice(0, 4).map((l) => l.language).join(', ')
                  : 'Not detected'}
              </strong>
            </span>
          </div>
        </div>

        {/* Header Actions: Rescan + Export Dropdown */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setRescanConfirmOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#0F172A] rounded-md cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#64748B]" />
            <span>Rescan</span>
          </button>

          <div className="relative" ref={exportRef}>
            <button
              type="button"
              onClick={() => setExportMenuOpen((o) => !o)}
              aria-expanded={exportMenuOpen}
              aria-haspopup="menu"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-blue-700 text-white rounded-md cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>

            {exportMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-1.5 w-52 bg-white border border-[#E2E8F0] rounded-md shadow-lg py-1 z-30 text-xs"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setExportMenuOpen(false);
                    ApiService.downloadReportPdf(scan.id, scan.project_name).catch((e) =>
                      showToast('error', 'PDF export failed', e.message)
                    );
                  }}
                  className="w-full px-3 py-2 text-left text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
                >
                  Download PDF
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setExportMenuOpen(false);
                    ApiService.downloadReportJson(scan.id, scan.project_name).catch((e) =>
                      showToast('error', 'JSON export failed', e.message)
                    );
                  }}
                  className="w-full px-3 py-2 text-left text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
                >
                  Export JSON
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!artifacts?.original_zip_available}
                  onClick={() => {
                    setExportMenuOpen(false);
                    ApiService.downloadOriginalZip(scan.id, scan.project_name).catch((e) =>
                      showToast('error', 'Original ZIP failed', e.message)
                    );
                  }}
                  className="w-full px-3 py-2 text-left text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  Download Original ZIP
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!artifacts?.modified_zip_available}
                  onClick={() => {
                    setExportMenuOpen(false);
                    ApiService.downloadFixedZip(scan.id, scan.project_name).catch((e) =>
                      showToast('error', 'Modified ZIP failed', e.message)
                    );
                  }}
                  className="w-full px-3 py-2 text-left text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  Download Modified ZIP
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!artifacts?.patch_file_available}
                  onClick={() => {
                    setExportMenuOpen(false);
                    ApiService.downloadPatchFile(scan.id, scan.project_name).catch((e) =>
                      showToast('error', 'Patch download failed', e.message)
                    );
                  }}
                  className="w-full px-3 py-2 text-left text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  Download Patch File
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {actionError && (
        <div className="px-3.5 py-2.5 bg-red-50 border border-red-200 rounded-md text-xs text-[#DC2626] flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {/* 2. FIVE COMPACT METRIC CARDS IN ONE ROW */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs">
          <div className="text-[11px] font-medium text-[#64748B]">Risk Score</div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className={`text-xl font-semibold font-mono ${riskAccent}`}>
              {riskScore.toFixed(1)}
            </span>
            <span className="text-xs text-[#64748B]">/ 100</span>
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            Higher score indicates higher risk
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs">
          <div className="text-[11px] font-medium text-[#64748B]">Total Findings</div>
          <div className="mt-1 text-xl font-semibold font-mono text-[#0F172A]">
            {findings.length}
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            {activeIssuesCount} active issue{activeIssuesCount === 1 ? '' : 's'}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs">
          <div className="text-[11px] font-medium text-[#64748B]">Files Analyzed</div>
          <div className="mt-1 text-xl font-semibold font-mono text-[#0F172A]">
            {filesAnalyzed}
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            of {totalDiscovered} discovered
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs">
          <div className="text-[11px] font-medium text-[#64748B]">Lines of Code</div>
          <div className="mt-1 text-xl font-semibold font-mono text-[#0F172A]">
            {linesOfCode.toLocaleString()}
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            {scan.summary?.quality_grade ? `Grade ${scan.summary.quality_grade}` : 'Analyzed source'}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs col-span-2 sm:col-span-1">
          <div className="text-[11px] font-medium text-[#64748B]">Scan Duration</div>
          <div className="mt-1 text-xl font-semibold font-mono text-[#0F172A]">
            {durationStr}
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            {scan.input_type} pipeline
          </div>
        </div>
      </div>

      {/* 3. UNDERLINE-STYLE TAB NAVIGATION */}
      <nav aria-label="Scan results sections" className="border-b border-[#E2E8F0] flex items-center gap-5 overflow-x-auto">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
                isActive
                  ? 'border-[#2563EB] text-[#2563EB] font-semibold'
                  : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span
                  className={`px-1.5 py-0.2 rounded text-[11px] font-mono ${
                    isActive
                      ? 'bg-blue-50 text-[#2563EB]'
                      : 'bg-slate-100 text-[#64748B]'
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* TAB CONTENT */}
      <div>
        {activeTab === 'overview' && (
          <OverviewTab
            scan={scan}
            findings={findings}
            previousScan={previousScan}
            onSelectFinding={(f) => {
              setSelectedFinding(f);
              setActiveTab('issues');
            }}
            onNavigateTab={(t) => setActiveTab(t)}
          />
        )}

        {activeTab === 'issues' && (
          <IssuesTab
            scanId={scan.id}
            findings={findings}
            aiReviews={aiReviews?.recommendations || []}
            selectedFinding={selectedFinding}
            onSelectFinding={setSelectedFinding}
            onUpdateStatus={handleUpdateFindingStatus}
            onSubmitFeedback={handleSubmitFeedback}
            onViewSuggestedFix={(finding) => {
              setSelectedFinding(null);
              setFocusedRecId(finding.id);
              setActiveTab('ai-fixes');
            }}
          />
        )}

        {activeTab === 'ai-fixes' && (
          <AiFixesTab
            recommendations={aiReviews?.recommendations || []}
            focusedRecId={focusedRecId}
            onApprove={handleApproveRec}
            onReject={handleRejectRec}
            onRevalidate={handleRevalidateRec}
            onApplySelected={handleApplySelectedFixes}
            isApplying={isApplyingFixes}
          />
        )}

        {activeTab === 'explorer' && (
          <FileExplorerTab
            scanId={scan.id}
            scan={scan}
            directoryInfo={directoryInfo}
            findings={findings}
            onInspectFinding={(f) => {
              setSelectedFinding(f);
              setActiveTab('issues');
            }}
          />
        )}

        {activeTab === 'verification' && (
          <VerificationTab
            scan={scan}
            findings={findings}
            onGoToFixes={() => setActiveTab('ai-fixes')}
            onRollback={handleRollback}
          />
        )}

        {activeTab === 'reports' && (
          <ResultsReportsTab
            scan={scan}
            artifacts={artifacts}
            loadingArtifacts={loadingArtifacts}
          />
        )}
      </div>

      <ConfirmDialog
        isOpen={rescanConfirmOpen}
        title="Rescan Project"
        description={`Start a fresh security and quality scan for "${scan.project_name}" using the same ${scan.input_type} source and module settings?`}
        confirmLabel="Start Rescan"
        busy={rescanning}
        onCancel={() => setRescanConfirmOpen(false)}
        onConfirm={handleRescan}
      />
    </div>
  );
};
