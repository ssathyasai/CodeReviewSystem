import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  Download,
  FileCode,
  FileDiff,
  FileText,
  FolderArchive,
  RefreshCw,
} from 'lucide-react';
import { ApiService } from '../../services/api';
import type {
  AiReviewItem,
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
import {
  formatDuration,
  formatTimestamp,
  getFindingModule,
  normalizeWorkspacePath,
} from '../../utils/findingHelpers';
import { ModuleNavigation, type WorkspaceModuleId } from './ModuleNavigation';
import {
  CodeReviewWorkspace,
  type FileContentCacheEntry,
} from './CodeReviewWorkspace';
import { SastWorkspace } from './SastWorkspace';
import { DastWorkspace } from './DastWorkspace';
import { GovernanceWorkspace } from './GovernanceWorkspace';
import { VerificationPanel } from './VerificationPanel';
import { OverviewTab } from '../results/OverviewTab';
import { ResultsReportsTab } from '../results/ResultsReportsTab';

interface Props {
  scan: Scan;
  findings: Finding[];
  aiReviews: AiReviewSummary | null;
  directoryInfo: ScanDirectoryInfo | null;
  onRefreshData: () => Promise<void>;
  onNavigateView: (view: string, scanId?: string | null) => void;
  onRescanStarted: (newScanId: string) => void;
}

export const ResultsWorkspace: React.FC<Props> = ({
  scan,
  findings,
  aiReviews,
  directoryInfo,
  onRefreshData,
  onNavigateView,
  onRescanStarted,
}) => {
  const { showToast } = useToast();

  // Keep Code Quality as the default workspace immediately after scan completion
  const [activeModule, setActiveModule] = useState<WorkspaceModuleId>('code-review');
  const [previousScan, setPreviousScan] = useState<Scan | null>(null);
  const [artifacts, setArtifacts] = useState<ScanArtifacts | null>(null);
  const [loadingArtifacts, setLoadingArtifacts] = useState(false);

  // Preserved shared IDE selection state across module switches and async updates
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');
  const [selectedFindingIds, setSelectedFindingIds] = useState<{
    'code-review': string | null;
    sast: string | null;
  }>({ 'code-review': null, sast: null });
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [fileContentCache, setFileContentCache] = useState<Record<string, FileContentCacheEntry>>({});
  const scrollPositionsRef = useRef<Record<string, number>>({});

  // Compact header menus & modals
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  const [rescanConfirmOpen, setRescanConfirmOpen] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [actionError, setActionError] = useState('');

  const exportRef = useRef<HTMLDivElement>(null);
  const downloadRef = useRef<HTMLDivElement>(null);

  // Reset shared file cache and selection only when switching to a different scan ID
  useEffect(() => {
    setSelectedFilePath('');
    setSelectedFindingIds({ 'code-review': null, sast: null });
    setOpenTabs([]);
    setFileContentCache({});
    scrollPositionsRef.current = {};
  }, [scan.id]);

  // Close header dropdowns on outside click / Escape
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
      if (downloadRef.current && !downloadRef.current.contains(e.target as Node)) {
        setDownloadMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExportMenuOpen(false);
        setDownloadMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // Load artifact availability & previous scan for Overview comparison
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

  const handleSelectFile = useCallback((path: string) => {
    const norm = normalizeWorkspacePath(path);
    if (!norm) return;
    setSelectedFilePath(norm);
    setOpenTabs((prev) => (prev.includes(norm) ? prev : [...prev, norm]));
  }, []);

  const handleCloseTab = useCallback(
    (path: string) => {
      const norm = normalizeWorkspacePath(path);
      setOpenTabs((prev) => {
        const next = prev.filter((p) => p !== norm);
        if (selectedFilePath === norm) {
          setSelectedFilePath(next[next.length - 1] || '');
        }
        return next;
      });
    },
    [selectedFilePath]
  );

  const handleCacheFileContent = useCallback((path: string, entry: FileContentCacheEntry) => {
    const norm = normalizeWorkspacePath(path);
    if (!norm) return;
    setFileContentCache((prev) => ({ ...prev, [norm]: entry }));
  }, []);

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

  const handleSubmitFeedback = async (findingId: string, reason: string) => {
    setActionError('');
    try {
      await ApiService.submitFindingFeedback(scan.id, findingId, {
        feedback_type: 'FALSE_POSITIVE',
        comment: reason,
        mark_false_positive: true,
      });
      await onRefreshData();
      showToast('success', 'Marked as false positive', 'Risk score and issue metrics updated.');
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Failed to record feedback.';
      setActionError(msg);
      showToast('error', 'Feedback failed', msg);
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

  const handleApproveAndApplyFix = async (finding: Finding, rec?: AiReviewItem | null) => {
    if (!rec || rec.validation_status !== 'VALIDATED' || (!rec.patch?.suggested_code && !rec.patch?.allow_deletion)) {
      showToast(
        'warning',
        'Validation required',
        'Only patches with VALIDATED status can be explicitly approved and applied.'
      );
      return;
    }
    setActionError('');
    try {
      if (rec.status !== 'APPROVE') {
        await ApiService.applyReviewAction(scan.id, rec.id, 'APPROVE', undefined, 'HELPFUL');
      }
      const res = await ApiService.remediateScan(scan.id, { recommendation_ids: [rec.id] });
      const art = await ApiService.getScanArtifacts(scan.id).catch(() => null);
      if (art) setArtifacts(art);
      const norm = normalizeWorkspacePath(finding.file_path || rec.file_path);
      if (norm) {
        setFileContentCache((prev) => {
          const next = { ...prev };
          delete next[norm];
          return next;
        });
      }
      await onRefreshData();
      const verified = res.verified_finding_ids?.length || 0;
      const failed = res.failed_finding_ids?.length || 0;
      showToast(
        failed > 0 ? 'warning' : 'success',
        `Applied ${res.fixes_applied_count} patch`,
        `${verified} verified, ${failed} failed. Updated risk score: ${res.risk_score}/100.`
      );
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Failed to apply fix.';
      setActionError(msg);
      showToast('error', 'Remediation failed', msg);
    }
  };

  const handleRollback = async (changeId?: string) => {
    setActionError('');
    try {
      const res = await ApiService.rollbackRemediation(scan.id, changeId);
      const art = await ApiService.getScanArtifacts(scan.id).catch(() => null);
      if (art) setArtifacts(art);
      setFileContentCache({});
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

  // Module finding counts derived strictly from real findings
  const moduleCounts = useMemo(() => {
    const counts = {
      'Code Quality': 0,
      SAST: 0,
      DAST: 0,
      'LLM Governance': 0,
    };
    for (const f of findings) {
      const mod = getFindingModule(f);
      counts[mod] += 1;
    }
    return counts;
  }, [findings]);

  const verifiedCount = useMemo(
    () => findings.filter((f) => f.status === 'VERIFIED').length,
    [findings]
  );

  // Ordered Navigation: Overview, Code Quality, SAST, DAST, LLM Governance, Verification, Reports
  const navItems = useMemo(
    () => [
      { id: 'overview' as WorkspaceModuleId, label: 'Overview' },
      {
        id: 'code-review' as WorkspaceModuleId,
        label: 'Code Quality',
        count: moduleCounts['Code Quality'],
      },
      { id: 'sast' as WorkspaceModuleId, label: 'SAST', count: moduleCounts.SAST },
      { id: 'dast' as WorkspaceModuleId, label: 'DAST', count: moduleCounts.DAST },
      {
        id: 'governance' as WorkspaceModuleId,
        label: 'LLM Governance',
        count: moduleCounts['LLM Governance'],
      },
      {
        id: 'verification' as WorkspaceModuleId,
        label: 'Verification',
        count: verifiedCount > 0 ? verifiedCount : undefined,
      },
      { id: 'reports' as WorkspaceModuleId, label: 'Reports' },
    ],
    [moduleCounts, verifiedCount]
  );

  const cov = scan.summary?.file_coverage;
  const filesAnalyzed = cov?.successfully_analyzed_files ?? scan.summary?.files_analyzed ?? 0;
  const totalDiscovered = cov?.total_discovered_files ?? filesAnalyzed;
  const linesOfCode = cov?.lines_analyzed || scan.summary?.total_lines_of_code || 0;
  const durationStr = formatDuration(scan.summary?.scan_duration_seconds);
  const recommendations = useMemo(() => aiReviews?.recommendations || [], [aiReviews]);

  const isIdeModule =
    activeModule === 'code-review' ||
    activeModule === 'sast' ||
    activeModule === 'dast' ||
    activeModule === 'governance';

  const handleOverviewSelectFinding = (finding: Finding) => {
    const mod = getFindingModule(finding);
    if (finding.file_path) {
      handleSelectFile(finding.file_path);
    }
    if (mod === 'SAST') {
      setSelectedFindingIds((prev) => ({ ...prev, sast: finding.id }));
      setActiveModule('sast');
    } else if (mod === 'DAST') {
      setActiveModule('dast');
    } else if (mod === 'LLM Governance') {
      setActiveModule('governance');
    } else {
      setSelectedFindingIds((prev) => ({ ...prev, 'code-review': finding.id }));
      setActiveModule('code-review');
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 w-full bg-[#F8FAFC]">
      {/* COMPACT WORKSPACE HEADER */}
      <header className="bg-white border-b border-[#E2E8F0] px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-3 min-w-0 flex-wrap">
          <div className="flex items-center gap-1.5 text-xs text-[#64748B]">
            <button
              type="button"
              onClick={() => onNavigateView('projects')}
              className="hover:text-[#0F172A] cursor-pointer"
            >
              Projects
            </button>
            <span>/</span>
            <span className="text-[14px] font-semibold text-[#0F172A] truncate max-w-[220px]">
              {scan.project_name}
            </span>
          </div>

          <StatusBadge status={scan.status} size="sm" />

          <div className="hidden sm:flex items-center gap-2 text-xs text-[#64748B] border-l border-[#E2E8F0] pl-3 flex-wrap">
            <span>
              Languages:{' '}
              <strong className="font-medium text-[#0F172A]">
                {scan.languages?.length
                  ? scan.languages
                      .slice(0, 3)
                      .map((l) => l.language)
                      .join(', ')
                  : 'None'}
              </strong>
            </span>
            <span>&bull;</span>
            <span>
              Files:{' '}
              <strong className="font-mono font-medium text-[#0F172A]">
                {filesAnalyzed}/{totalDiscovered}
              </strong>
            </span>
            <span>&bull;</span>
            <span>
              LOC:{' '}
              <strong className="font-mono font-medium text-[#0F172A]">
                {linesOfCode.toLocaleString()}
              </strong>
            </span>
            <span>&bull;</span>
            <span>
              Duration: <strong className="font-mono font-medium text-[#0F172A]">{durationStr}</strong>
            </span>
            <span className="hidden xl:inline">&bull;</span>
            <span className="hidden xl:inline">
              {formatTimestamp(scan.completed_at || scan.created_at)}
            </span>
          </div>
        </div>

        {/* Right Header Actions: Rescan | Export Report | Download Code */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setRescanConfirmOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#0F172A] rounded cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#64748B]" />
            <span>Rescan</span>
          </button>

          {/* Export Report Dropdown */}
          <div className="relative" ref={exportRef}>
            <button
              type="button"
              onClick={() => {
                setExportMenuOpen((o) => !o);
                setDownloadMenuOpen(false);
              }}
              aria-expanded={exportMenuOpen}
              aria-haspopup="menu"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#0F172A] rounded cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[#64748B]" />
              <span>Export Report</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
            </button>

            {exportMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-1 w-48 bg-white border border-[#E2E8F0] rounded-md shadow-lg py-1 z-50 text-xs"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={async () => {
                    setExportMenuOpen(false);
                    try {
                      await ApiService.downloadReportPdf(scan.id, scan.project_name);
                      showToast('success', 'PDF report downloaded');
                    } catch (err: any) {
                      showToast('error', 'PDF export failed', err.message);
                    }
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>Download PDF</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={async () => {
                    setExportMenuOpen(false);
                    try {
                      await ApiService.downloadReportJson(scan.id, scan.project_name);
                      showToast('success', 'JSON report exported');
                    } catch (err: any) {
                      showToast('error', 'JSON export failed', err.message);
                    }
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
                >
                  <FileCode className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>Export JSON</span>
                </button>
              </div>
            )}
          </div>

          {/* Download Code Dropdown */}
          <div className="relative" ref={downloadRef}>
            <button
              type="button"
              onClick={() => {
                setDownloadMenuOpen((o) => !o);
                setExportMenuOpen(false);
              }}
              aria-expanded={downloadMenuOpen}
              aria-haspopup="menu"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-blue-700 text-white rounded cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Code</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>

            {downloadMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-1 w-52 bg-white border border-[#E2E8F0] rounded-md shadow-lg py-1 z-50 text-xs"
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={artifacts ? !artifacts.original_zip_available : false}
                  onClick={async () => {
                    setDownloadMenuOpen(false);
                    try {
                      await ApiService.downloadOriginalZip(scan.id, scan.project_name);
                      showToast('success', 'Original ZIP downloaded');
                    } catch (err: any) {
                      showToast('error', 'Download failed', err.response?.data?.detail || err.message);
                    }
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 cursor-pointer"
                >
                  <FolderArchive className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>Original Repository ZIP</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  disabled={!artifacts?.modified_zip_available}
                  onClick={async () => {
                    setDownloadMenuOpen(false);
                    try {
                      await ApiService.downloadFixedZip(scan.id, scan.project_name);
                      showToast('success', 'Modified ZIP downloaded');
                    } catch (err: any) {
                      showToast('error', 'Download failed', err.response?.data?.detail || err.message);
                    }
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 cursor-pointer"
                >
                  <FolderArchive className="w-3.5 h-3.5 text-[#16A34A]" />
                  <span>Modified Workspace ZIP</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  disabled={!artifacts?.patch_file_available}
                  onClick={async () => {
                    setDownloadMenuOpen(false);
                    try {
                      await ApiService.downloadPatchFile(scan.id, scan.project_name);
                      showToast('success', 'Unified patch downloaded');
                    } catch (err: any) {
                      showToast('error', 'Download failed', err.response?.data?.detail || err.message);
                    }
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-40 cursor-pointer"
                >
                  <FileDiff className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span>Patch File (.patch)</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* MODULE NAVIGATION (Overview, Code Quality, SAST, DAST, LLM Governance, Verification, Reports) */}
      <ModuleNavigation
        activeModule={activeModule}
        items={navItems}
        onSelect={setActiveModule}
      />

      {actionError && (
        <div className="mx-4 mt-2 bg-red-50 border border-red-200 rounded px-3 py-1.5 flex items-center justify-between gap-2 text-xs text-[#DC2626] shrink-0">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError('')}
            className="text-xs font-semibold hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* MAIN WORKSPACE CONTENT */}
      {isIdeModule ? (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {activeModule === 'code-review' && (
            <CodeReviewWorkspace
              mode="code-review"
              scanId={scan.id}
              directoryInfo={directoryInfo}
              findings={findings}
              aiReviews={recommendations}
              selectedFilePath={selectedFilePath}
              selectedFindingId={selectedFindingIds['code-review']}
              openTabs={openTabs}
              onSelectFile={handleSelectFile}
              onSelectFindingId={(id) =>
                setSelectedFindingIds((prev) => ({ ...prev, 'code-review': id }))
              }
              onCloseTab={handleCloseTab}
              fileContentCache={fileContentCache}
              onCacheFileContent={handleCacheFileContent}
              scrollPositionsRef={scrollPositionsRef}
              onApproveAndApply={handleApproveAndApplyFix}
              onUpdateStatus={handleUpdateFindingStatus}
              onSubmitFeedback={handleSubmitFeedback}
              onRevalidate={handleRevalidateRec}
            />
          )}

          {activeModule === 'sast' && (
            <SastWorkspace
              scanId={scan.id}
              directoryInfo={directoryInfo}
              findings={findings}
              aiReviews={recommendations}
              selectedFilePath={selectedFilePath}
              selectedFindingId={selectedFindingIds.sast}
              openTabs={openTabs}
              onSelectFile={handleSelectFile}
              onSelectFindingId={(id) =>
                setSelectedFindingIds((prev) => ({ ...prev, sast: id }))
              }
              onCloseTab={handleCloseTab}
              fileContentCache={fileContentCache}
              onCacheFileContent={handleCacheFileContent}
              scrollPositionsRef={scrollPositionsRef}
              onApproveAndApply={handleApproveAndApplyFix}
              onUpdateStatus={handleUpdateFindingStatus}
              onSubmitFeedback={handleSubmitFeedback}
              onRevalidate={handleRevalidateRec}
            />
          )}

          {activeModule === 'dast' && (
            <DastWorkspace scan={scan} findings={findings} onDastCompleted={onRefreshData} />
          )}

          {activeModule === 'governance' && (
            <GovernanceWorkspace
              scan={scan}
              directoryInfo={directoryInfo}
              findings={findings}
              aiReviews={recommendations}
              selectedFilePath={selectedFilePath}
              openTabs={openTabs}
              onSelectFile={handleSelectFile}
              onCloseTab={handleCloseTab}
              fileContentCache={fileContentCache}
              onCacheFileContent={handleCacheFileContent}
              scrollPositionsRef={scrollPositionsRef}
              onApproveAndApply={handleApproveAndApplyFix}
              onUpdateStatus={handleUpdateFindingStatus}
              onSubmitFeedback={handleSubmitFeedback}
              onRevalidate={handleRevalidateRec}
            />
          )}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 md:p-5">
          {activeModule === 'overview' && (
            <OverviewTab
              scan={scan}
              findings={findings}
              directoryInfo={directoryInfo}
              previousScan={previousScan}
              onSelectFinding={handleOverviewSelectFinding}
              onNavigateTab={setActiveModule}
            />
          )}

          {activeModule === 'verification' && (
            <VerificationPanel
              scan={scan}
              findings={findings}
              onGoToFixes={() => setActiveModule('code-review')}
              onRollback={handleRollback}
            />
          )}

          {activeModule === 'reports' && (
            <ResultsReportsTab
              scan={scan}
              artifacts={artifacts}
              loadingArtifacts={loadingArtifacts}
            />
          )}
        </div>
      )}

      <ConfirmDialog
        isOpen={rescanConfirmOpen}
        title="Start new scan?"
        description={`This launches a fresh scan of "${scan.project_name}" using the saved repository source without modifying past scan records.`}
        confirmLabel="Start Rescan"
        busy={rescanning}
        onCancel={() => setRescanConfirmOpen(false)}
        onConfirm={handleRescan}
      />
    </div>
  );
};
