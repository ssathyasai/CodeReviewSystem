import React, { useMemo } from 'react';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip as RechartsTooltip,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
} from 'recharts';
import { ArrowDownRight, ArrowUpRight, Minus, ChevronRight } from 'lucide-react';
import type { Finding, Scan } from '../../types';
import { SeverityBadge } from '../SeverityBadge';
import { StatusBadge } from '../StatusBadge';
import { formatDuration, getFindingModule, SEVERITY_COLORS, SEVERITY_ORDER } from '../../utils/findingHelpers';
import type { WorkspaceModuleId } from '../ide/ModuleNavigation';

interface Props {
  scan: Scan;
  findings: Finding[];
  previousScan?: Scan | null;
  onSelectFinding: (finding: Finding) => void;
  onNavigateTab: (tab: WorkspaceModuleId) => void;
}

export const OverviewTab: React.FC<Props> = ({
  scan,
  findings,
  previousScan,
  onSelectFinding,
  onNavigateTab,
}) => {
  const activeFindings = useMemo(
    () => findings.filter((f) => !['VERIFIED', 'RESOLVED', 'FALSE_POSITIVE', 'IGNORED'].includes(f.status)),
    [findings]
  );

  // Severity Donut Data
  const severityData = useMemo(() => {
    const counts: Record<string, number> = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
    for (const f of findings) {
      const sev = (f.severity || 'LOW').toUpperCase();
      if (sev in counts) counts[sev] += 1;
    }
    return Object.entries(counts)
      .filter(([, v]) => v > 0)
      .map(([name, value]) => ({
        name,
        value,
        color: SEVERITY_COLORS[name] || '#64748B',
      }));
  }, [findings]);

  // Issues by Category Horizontal Bar Chart Data
  const categoryData = useMemo(() => {
    const map: Record<string, number> = {};
    for (const f of findings) {
      const cat = f.category || 'Uncategorized';
      map[cat] = (map[cat] || 0) + 1;
    }
    return Object.entries(map)
      .map(([name, count]) => ({
        name: name.length > 26 ? `${name.slice(0, 24)}…` : name,
        fullName: name,
        count,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 7);
  }, [findings]);

  // Coverage stats
  const cov = scan.summary?.file_coverage;
  const discoveredFiles = cov?.total_discovered_files ?? scan.summary?.files_analyzed ?? 0;
  const eligibleFiles = cov?.eligible_files ?? scan.summary?.files_analyzed ?? 0;
  const analyzedFiles = cov?.successfully_analyzed_files ?? scan.summary?.files_analyzed ?? 0;
  const skippedFiles = cov?.skipped_files ?? 0;
  const failedFiles = cov?.failed_files ?? 0;
  const skipReasons = Object.entries(cov?.skip_reasons || {});

  // Module Execution Status rows: Code Quality, SAST, DAST, LLM Governance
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

    return [
      {
        moduleId: 'code-review' as WorkspaceModuleId,
        name: 'Code Quality',
        status:
          scan.module_sast?.status === 'SKIPPED'
            ? 'SKIPPED'
            : scan.module_sast?.status === 'FAILED'
            ? 'FAILED'
            : countByMod['Code Quality'] > 0
            ? 'ISSUES_FOUND'
            : sastAnalyzed > 0
            ? 'COMPLETED'
            : 'NOT_APPLICABLE',
        findingsCount: countByMod['Code Quality'],
        duration: formatDuration(scan.module_sast?.elapsed_seconds),
        coverage: totalEligible > 0 ? `${sastAnalyzed}/${totalEligible} files` : `${sastAnalyzed} files`,
      },
      {
        moduleId: 'sast' as WorkspaceModuleId,
        name: 'SAST',
        status: scan.module_sast?.status || 'NOT_APPLICABLE',
        findingsCount: countByMod.SAST,
        duration: formatDuration(scan.module_sast?.elapsed_seconds),
        coverage: totalEligible > 0 ? `${sastAnalyzed}/${totalEligible} files` : `${sastAnalyzed} files`,
      },
      {
        moduleId: 'dast' as WorkspaceModuleId,
        name: 'DAST',
        status: scan.module_dast?.status || 'NOT_APPLICABLE',
        findingsCount: countByMod.DAST,
        duration: formatDuration(scan.module_dast?.elapsed_seconds),
        coverage: scan.config?.dast_target_url ? '1 runtime target' : '0 targets',
      },
      {
        moduleId: 'governance' as WorkspaceModuleId,
        name: 'LLM Governance',
        status: scan.module_governance?.status || 'SKIPPED',
        findingsCount: countByMod['LLM Governance'],
        duration: formatDuration(scan.module_governance?.elapsed_seconds),
        coverage: govAnalyzed > 0 ? `${govAnalyzed} source files` : '0 files',
      },
    ];
  }, [scan, findings, eligibleFiles, analyzedFiles]);

  // Top Priority Findings
  const topPriorityFindings = useMemo(() => {
    return [...activeFindings]
      .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9))
      .slice(0, 6);
  }, [activeFindings]);

  // Previous scan comparison deltas
  const comparison = useMemo(() => {
    if (!previousScan) return null;
    const curRisk = scan.summary?.risk_score ?? 0;
    const prevRisk = previousScan.summary?.risk_score ?? 0;
    const riskDelta = Number((curRisk - prevRisk).toFixed(1));

    const curTotal = scan.summary?.total_findings ?? findings.length;
    const prevTotal = previousScan.summary?.total_findings ?? 0;
    const findingsDelta = curTotal - prevTotal;

    return {
      prevId: previousScan.id,
      prevRisk,
      curRisk,
      riskDelta,
      prevTotal,
      curTotal,
      findingsDelta,
    };
  }, [previousScan, scan, findings.length]);

  const riskScore = scan.summary?.risk_score ?? 0;
  const qualityGrade = scan.summary?.quality_grade || 'N/A';
  const linesAnalyzed = cov?.lines_analyzed || scan.summary?.total_lines_of_code || 0;
  const durationStr = formatDuration(scan.summary?.scan_duration_seconds);
  const riskColor =
    riskScore >= 70
      ? 'text-[#DC2626]'
      : riskScore >= 40
      ? 'text-[#EA580C]'
      : riskScore > 0
      ? 'text-[#D97706]'
      : 'text-[#16A34A]';

  return (
    <div className="space-y-4">
      {/* Row 0: Summary Metrics (exclusively inside Overview) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Risk Score
          </div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className={`text-xl font-bold font-mono ${riskColor}`}>
              {riskScore.toFixed(1)}
            </span>
            <span className="text-xs text-[#64748B] font-mono">/ 100</span>
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">Higher score indicates higher risk</div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Quality Grade
          </div>
          <div className="mt-1 text-xl font-bold font-mono text-[#0F172A]">{qualityGrade}</div>
          <div className="text-[11px] text-[#64748B] mt-0.5">Derived from finding severity</div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Total Findings
          </div>
          <div className="mt-1 text-xl font-bold font-mono text-[#0F172A]">{findings.length}</div>
          <div className="text-[11px] text-[#64748B] mt-0.5">{activeFindings.length} active open</div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Files Analyzed
          </div>
          <div className="mt-1 text-xl font-bold font-mono text-[#0F172A]">{analyzedFiles}</div>
          <div className="text-[11px] text-[#64748B] mt-0.5">{discoveredFiles} discovered</div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Lines of Code
          </div>
          <div className="mt-1 text-xl font-bold font-mono text-[#0F172A]">
            {linesAnalyzed.toLocaleString()}
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">Eligible text source</div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-3 shadow-2xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Scan Duration
          </div>
          <div className="mt-1 text-xl font-bold font-mono text-[#0F172A]">{durationStr}</div>
          <div className="text-[11px] text-[#64748B] mt-0.5">End-to-end execution</div>
        </div>
      </div>

      {/* Row 1: Charts & Coverage */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Severity Distribution Donut */}
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-2xs flex flex-col">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Severity Distribution
            </h3>
            <span className="text-xs font-medium text-[#0F172A]">{findings.length} total</span>
          </div>
          {severityData.length === 0 ? (
            <div className="flex-1 flex items-center justify-center py-8 text-xs text-[#64748B]">
              No findings recorded in this scan.
            </div>
          ) : (
            <div className="flex items-center gap-3 flex-1 min-h-[170px]">
              <div className="w-36 h-40 shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={severityData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={38}
                      outerRadius={62}
                      paddingAngle={2}
                      stroke="none"
                    >
                      {severityData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                    <RechartsTooltip
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        borderColor: '#E2E8F0',
                        borderRadius: '6px',
                        fontSize: '12px',
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="flex-1 space-y-1.5">
                {severityData.map((item) => (
                  <div key={item.name} className="flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="text-[#0F172A] font-medium">{item.name}</span>
                    </div>
                    <span className="font-mono font-semibold text-[#0F172A]">{item.value}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Issues by Category Horizontal Bar */}
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-2xs flex flex-col">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Issues by Category
            </h3>
            <span className="text-xs text-[#64748B]">Top categories</span>
          </div>
          {categoryData.length === 0 ? (
            <div className="flex-1 flex items-center justify-center py-8 text-xs text-[#64748B]">
              No category breakdown available.
            </div>
          ) : (
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={categoryData}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 4, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis
                    dataKey="name"
                    type="category"
                    width={130}
                    tick={{ fontSize: 11, fill: '#0F172A' }}
                  />
                  <RechartsTooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="count" fill="#2563EB" radius={[0, 3, 3, 0]} barSize={14} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* File Analysis Coverage & Previous Scan Comparison */}
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-2xs flex flex-col justify-between space-y-3">
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                File Analysis Coverage
              </h3>
              <button
                type="button"
                onClick={() => onNavigateTab('code-review')}
                className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
              >
                Open Workspace
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2 rounded bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="text-[#64748B]">Discovered</div>
                <div className="text-sm font-semibold text-[#0F172A] font-mono">{discoveredFiles}</div>
              </div>
              <div className="p-2 rounded bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="text-[#64748B]">Analyzed</div>
                <div className="text-sm font-semibold text-[#16A34A] font-mono">{analyzedFiles}</div>
              </div>
              <div className="p-2 rounded bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="text-[#64748B]">Skipped</div>
                <div className="text-sm font-semibold text-[#D97706] font-mono">{skippedFiles}</div>
              </div>
              <div className="p-2 rounded bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="text-[#64748B]">Failed</div>
                <div className="text-sm font-semibold text-[#DC2626] font-mono">{failedFiles}</div>
              </div>
            </div>
            {skipReasons.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {skipReasons.map(([reason, cnt]) => (
                  <span
                    key={reason}
                    className="px-2 py-0.5 text-[11px] bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[#64748B]"
                  >
                    {reason.replace(/_/g, ' ')}: {cnt}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="pt-2.5 border-t border-[#E2E8F0]">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-1.5">
              Previous Scan Comparison
            </div>
            {comparison ? (
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="text-[#64748B]">Risk:</span>
                  <span className="font-mono font-semibold text-[#0F172A]">
                    {comparison.curRisk.toFixed(1)}
                  </span>
                  <span
                    className={`inline-flex items-center font-mono font-medium ${
                      comparison.riskDelta < 0
                        ? 'text-[#16A34A]'
                        : comparison.riskDelta > 0
                        ? 'text-[#DC2626]'
                        : 'text-[#64748B]'
                    }`}
                  >
                    {comparison.riskDelta < 0 ? (
                      <ArrowDownRight className="w-3.5 h-3.5" />
                    ) : comparison.riskDelta > 0 ? (
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    ) : (
                      <Minus className="w-3 h-3 mr-0.5" />
                    )}
                    {comparison.riskDelta > 0 ? `+${comparison.riskDelta}` : comparison.riskDelta}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[#64748B]">Findings:</span>
                  <span className="font-mono font-semibold text-[#0F172A]">{comparison.curTotal}</span>
                  <span
                    className={`font-mono font-medium ${
                      comparison.findingsDelta < 0
                        ? 'text-[#16A34A]'
                        : comparison.findingsDelta > 0
                        ? 'text-[#DC2626]'
                        : 'text-[#64748B]'
                    }`}
                  >
                    ({comparison.findingsDelta > 0 ? `+${comparison.findingsDelta}` : comparison.findingsDelta})
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[#64748B]">No prior scan available for this project.</p>
            )}
          </div>
        </div>
      </div>

      {/* Row 2: Module Execution Table + Top Priority Findings */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Module Execution Status Table */}
        <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Module Execution Status
            </h3>
            <span className="text-xs text-[#64748B]">Actual pipeline output</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-2 px-3 font-semibold">Module</th>
                  <th className="py-2 px-3 font-semibold">Status</th>
                  <th className="py-2 px-3 font-semibold text-right">Findings</th>
                  <th className="py-2 px-3 font-semibold text-right">Duration</th>
                  <th className="py-2 px-3 font-semibold text-right">Coverage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {moduleRows.map((row) => (
                  <tr
                    key={row.name}
                    onClick={() => onNavigateTab(row.moduleId)}
                    className="hover:bg-blue-50/40 cursor-pointer transition-colors"
                    title={`Open ${row.name} workspace`}
                  >
                    <td className="py-2.5 px-3 font-medium text-[#2563EB] hover:underline flex items-center gap-1">
                      <span>{row.name}</span>
                      <ChevronRight className="w-3.5 h-3.5 text-[#64748B]" />
                    </td>
                    <td className="py-2.5 px-3">
                      <StatusBadge status={row.status} />
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-[#0F172A]">
                      {row.findingsCount}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-[#64748B]">{row.duration}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-[#64748B]">{row.coverage}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Top Priority Findings */}
        <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Top Priority Findings
            </h3>
            <button
              type="button"
              onClick={() => onNavigateTab('code-review')}
              className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
            >
              Open Code Review ({findings.length})
            </button>
          </div>
          {topPriorityFindings.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#64748B]">
              No active priority findings remaining.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                    <th className="py-2 px-3 font-semibold">Severity</th>
                    <th className="py-2 px-3 font-semibold">Issue</th>
                    <th className="py-2 px-3 font-semibold">Location</th>
                    <th className="py-2 px-3 font-semibold">Status</th>
                    <th className="py-2 px-3 font-semibold text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {topPriorityFindings.map((f) => (
                    <tr
                      key={f.id}
                      onClick={() => onSelectFinding(f)}
                      className="hover:bg-[#F8FAFC] cursor-pointer"
                    >
                      <td className="py-2.5 px-3">
                        <SeverityBadge severity={f.severity} size="sm" />
                      </td>
                      <td className="py-2.5 px-3 font-medium text-[#0F172A] max-w-[240px] truncate">
                        {f.title}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[#64748B] max-w-[180px] truncate">
                        {f.file_path || 'Runtime'}
                        {f.line_number ? `:${f.line_number}` : ''}
                      </td>
                      <td className="py-2.5 px-3">
                        <StatusBadge status={f.status} />
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <ChevronRight className="w-4 h-4 text-[#64748B] inline" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
