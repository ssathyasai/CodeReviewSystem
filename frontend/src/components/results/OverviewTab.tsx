import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { Finding, Scan, ScanDirectoryInfo } from '../../types';
import { SeverityBadge } from '../SeverityBadge';
import { StatusBadge } from '../StatusBadge';
import {
  formatDuration,
  getFindingModule,
  SEVERITY_COLORS,
  SEVERITY_ORDER,
} from '../../utils/findingHelpers';
import type { WorkspaceModuleId } from '../ide/ModuleNavigation';

interface Props {
  scan: Scan;
  findings: Finding[];
  directoryInfo: ScanDirectoryInfo | null;
  previousScan?: Scan | null;
  onSelectFinding: (finding: Finding) => void;
  onNavigateTab: (tab: WorkspaceModuleId) => void;
}

const UNAVAILABLE_STATUSES = new Set(['SKIPPED', 'FAILED', 'NOT_APPLICABLE', 'NOT_RUN', 'PENDING']);

export const OverviewTab: React.FC<Props> = ({
  scan,
  findings,
  directoryInfo,
  previousScan,
  onSelectFinding,
  onNavigateTab,
}) => {
  const [showFileDetails, setShowFileDetails] = useState(false);

  const activeFindings = useMemo(
    () =>
      findings.filter(
        (f) => !['VERIFIED', 'RESOLVED', 'FALSE_POSITIVE', 'IGNORED'].includes(f.status)
      ),
    [findings]
  );

  const severityCounts = useMemo(() => {
    const counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
    for (const f of findings) {
      const sev = (f.severity || 'LOW').toUpperCase();
      if (sev in counts) counts[sev as keyof typeof counts] += 1;
    }
    return counts;
  }, [findings]);

  // Essential file coverage counts & per-file skip/failure reasons
  const cov = scan.summary?.file_coverage;
  const discoveredFiles =
    cov?.total_discovered_files ?? directoryInfo?.total_files ?? scan.summary?.files_analyzed ?? 0;
  const eligibleFiles = cov?.eligible_files ?? scan.summary?.files_analyzed ?? 0;
  const analyzedFiles = cov?.successfully_analyzed_files ?? scan.summary?.files_analyzed ?? 0;
  const skippedFiles = cov?.skipped_files ?? 0;
  const failedFiles = cov?.failed_files ?? 0;

  const skippedDetails = useMemo(() => {
    if (cov?.skipped_file_details?.length) return cov.skipped_file_details;
    return (directoryInfo?.files || [])
      .filter((f) => f.analysis_status === 'SKIPPED')
      .map((f) => ({ path: f.path, reason: f.skip_reason || 'skipped' }));
  }, [cov, directoryInfo]);

  const failedDetails = useMemo(() => {
    if (cov?.failed_file_details?.length) return cov.failed_file_details;
    return (directoryInfo?.files || [])
      .filter((f) => f.analysis_status === 'FAILED')
      .map((f) => ({ path: f.path, error: f.error_detail || 'analysis_failed' }));
  }, [cov, directoryInfo]);

  // 4 core workspace module rows (unavailable checks show '—' instead of '0')
  const moduleRows = useMemo(() => {
    const countByMod: Record<string, number> = {
      'Code Quality': 0,
      SAST: 0,
      DAST: 0,
      'LLM Governance': 0,
    };
    for (const f of findings) {
      countByMod[getFindingModule(f)] += 1;
    }

    const totalEligible = Math.max(0, eligibleFiles);
    const sastAnalyzed = scan.module_sast?.items_analyzed ?? analyzedFiles;
    const govAnalyzed = scan.module_governance?.items_analyzed ?? 0;
    const sastRawStatus = scan.module_sast?.status || 'NOT_APPLICABLE';

    const qualityStatus =
      UNAVAILABLE_STATUSES.has(sastRawStatus)
        ? sastRawStatus
        : countByMod['Code Quality'] > 0
        ? 'ISSUES_FOUND'
        : sastAnalyzed > 0
        ? 'COMPLETED'
        : 'NOT_APPLICABLE';

    return [
      {
        moduleId: 'code-review' as WorkspaceModuleId,
        name: 'Code Quality',
        status: qualityStatus,
        note: scan.module_sast?.message || '',
        findingsCount: countByMod['Code Quality'],
        coverage: totalEligible > 0 ? `${sastAnalyzed}/${totalEligible} files` : `${sastAnalyzed} files`,
      },
      {
        moduleId: 'sast' as WorkspaceModuleId,
        name: 'SAST',
        status: sastRawStatus,
        note: scan.module_sast?.message || '',
        findingsCount: countByMod.SAST,
        coverage: totalEligible > 0 ? `${sastAnalyzed}/${totalEligible} files` : `${sastAnalyzed} files`,
      },
      {
        moduleId: 'dast' as WorkspaceModuleId,
        name: 'DAST',
        status: scan.module_dast?.status || 'NOT_APPLICABLE',
        note: scan.module_dast?.message || '',
        findingsCount: countByMod.DAST,
        coverage: scan.config?.dast_target_url ? '1 runtime target' : 'No target',
      },
      {
        moduleId: 'governance' as WorkspaceModuleId,
        name: 'LLM Governance',
        status: scan.module_governance?.status || 'NOT_APPLICABLE',
        note: scan.module_governance?.message || '',
        findingsCount: countByMod['LLM Governance'],
        coverage: govAnalyzed > 0 ? `${govAnalyzed} file(s)` : '0 files',
      },
    ];
  }, [scan, findings, eligibleFiles, analyzedFiles]);

  const topFindings = useMemo(
    () =>
      [...activeFindings]
        .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9))
        .slice(0, 5),
    [activeFindings]
  );

  const riskScore = scan.summary?.risk_score ?? 0;
  const qualityGrade = scan.summary?.quality_grade || 'N/A';
  const linesAnalyzed = cov?.lines_analyzed || scan.summary?.total_lines_of_code || 0;
  const durationStr = formatDuration(scan.summary?.scan_duration_seconds);
  const prevRiskDelta = previousScan
    ? Number((riskScore - (previousScan.summary?.risk_score ?? 0)).toFixed(1))
    : null;

  const riskColor =
    riskScore >= 70
      ? 'text-[#DC2626]'
      : riskScore >= 40
      ? 'text-[#EA580C]'
      : riskScore > 0
      ? 'text-[#D97706]'
      : 'text-[#16A34A]';

  const fileIssueCount = skippedDetails.length + failedDetails.length;

  return (
    <div className="space-y-4 max-w-6xl mx-auto">
      {/* Row 1: 4 Essential Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            <span>Risk Score</span>
            <span className="font-mono text-[#0F172A] bg-[#F8FAFC] border border-[#E2E8F0] px-1.5 py-0.5 rounded">
              Grade {qualityGrade}
            </span>
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className={`text-2xl font-bold font-mono ${riskColor}`}>
              {riskScore.toFixed(1)}
            </span>
            <span className="text-xs text-[#64748B] font-mono">/ 100</span>
            {prevRiskDelta !== null && prevRiskDelta !== 0 && (
              <span
                className={`text-xs font-mono font-medium ml-auto ${
                  prevRiskDelta < 0 ? 'text-[#16A34A]' : 'text-[#DC2626]'
                }`}
              >
                {prevRiskDelta > 0 ? `+${prevRiskDelta}` : prevRiskDelta}
              </span>
            )}
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">Higher = higher risk</div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Findings
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono text-[#0F172A]">{findings.length}</span>
            <span className="text-xs text-[#64748B]">{activeFindings.length} open</span>
          </div>
          <div className="flex items-center gap-2 mt-1 text-[11px] font-mono">
            {(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const).map((sev) => (
              <span key={sev} className="inline-flex items-center gap-1 text-[#64748B]">
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: SEVERITY_COLORS[sev] }}
                />
                {severityCounts[sev]}
              </span>
            ))}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            File Coverage
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-2xl font-bold font-mono text-[#0F172A]">{analyzedFiles}</span>
            <span className="text-xs text-[#64748B] font-mono">/ {eligibleFiles} eligible</span>
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            {discoveredFiles} discovered &bull; {skippedFiles} skipped
            {failedFiles > 0 ? ` • ${failedFiles} failed` : ''}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Scan Metrics
          </div>
          <div className="mt-1 text-2xl font-bold font-mono text-[#0F172A]">{durationStr}</div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            {linesAnalyzed.toLocaleString()} lines analyzed
          </div>
        </div>
      </div>

      {/* Row 2: Module Execution Status & Priority Issues */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-6 bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[#E2E8F0] flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Modules
            </h3>
            <span className="text-[11px] text-[#64748B]">Click a row to inspect</span>
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                <th className="py-2 px-3 font-semibold">Module</th>
                <th className="py-2 px-3 font-semibold">Status</th>
                <th className="py-2 px-3 font-semibold text-right">Issues</th>
                <th className="py-2 px-3 font-semibold text-right">Scope</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {moduleRows.map((row) => {
                const isUnavailable = UNAVAILABLE_STATUSES.has(row.status);
                return (
                  <tr
                    key={row.name}
                    onClick={() => onNavigateTab(row.moduleId)}
                    className="hover:bg-blue-50/40 cursor-pointer transition-colors"
                    title={row.note || `Open ${row.name}`}
                  >
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-[#2563EB] flex items-center gap-1">
                        <span>{row.name}</span>
                        <ChevronRight className="w-3.5 h-3.5 text-[#64748B]" />
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <StatusBadge status={row.status} />
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-[#0F172A]">
                      {isUnavailable ? '—' : row.findingsCount}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-[#64748B]">
                      {row.coverage}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="lg:col-span-6 bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[#E2E8F0] flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Top Priority Issues
            </h3>
            <button
              type="button"
              onClick={() => onNavigateTab('code-review')}
              className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
            >
              Open Code Quality
            </button>
          </div>

          {topFindings.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#64748B]">
              No active issues remaining.
            </div>
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {topFindings.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => onSelectFinding(f)}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-[#F8FAFC] flex items-center justify-between gap-2 cursor-pointer text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <SeverityBadge severity={f.severity} size="sm" />
                    <div className="min-w-0">
                      <div className="font-medium text-[#0F172A] truncate">{f.title}</div>
                      <div className="font-mono text-[11px] text-[#64748B] truncate">
                        {f.file_path || 'Runtime'}
                        {f.line_number ? `:${f.line_number}` : ''}
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#64748B] shrink-0" />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Expandable Skipped & Failed File Reasons (Only shown when present) */}
      {fileIssueCount > 0 && (
        <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
          <button
            type="button"
            onClick={() => setShowFileDetails((s) => !s)}
            className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
          >
            <span>
              Skipped &amp; Failed File Details ({fileIssueCount})
            </span>
            {showFileDetails ? (
              <ChevronDown className="w-4 h-4 text-[#64748B]" />
            ) : (
              <ChevronRight className="w-4 h-4 text-[#64748B]" />
            )}
          </button>

          {showFileDetails && (
            <div className="border-t border-[#E2E8F0] max-h-52 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B] sticky top-0">
                  <tr>
                    <th className="py-1.5 px-3 font-semibold">File</th>
                    <th className="py-1.5 px-3 font-semibold">Status</th>
                    <th className="py-1.5 px-3 font-semibold">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {failedDetails.map((item, idx) => (
                    <tr key={`fail-${item.path}-${idx}`} className="bg-red-50/20">
                      <td className="py-1.5 px-3 font-mono text-[#0F172A]">{item.path}</td>
                      <td className="py-1.5 px-3">
                        <StatusBadge status="FAILED" />
                      </td>
                      <td className="py-1.5 px-3 text-[#DC2626]">{item.error}</td>
                    </tr>
                  ))}
                  {skippedDetails.map((item, idx) => (
                    <tr key={`skip-${item.path}-${idx}`}>
                      <td className="py-1.5 px-3 font-mono text-[#0F172A]">{item.path}</td>
                      <td className="py-1.5 px-3">
                        <StatusBadge status="SKIPPED" />
                      </td>
                      <td className="py-1.5 px-3 text-[#64748B]">
                        {item.reason.replace(/_/g, ' ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
