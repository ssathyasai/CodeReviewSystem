import React, { useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  Legend,
} from 'recharts';
import { RotateCcw, ShieldCheck, ArrowRight } from 'lucide-react';
import type { Finding, Scan } from '../../types';
import { StatusBadge } from '../StatusBadge';
import { ConfirmDialog } from '../ConfirmDialog';
import { formatTimestamp } from '../../utils/findingHelpers';

interface Props {
  scan: Scan;
  findings: Finding[];
  onGoToFixes: () => void;
  onRollback: (changeId?: string) => Promise<void>;
}

export const VerificationTab: React.FC<Props> = ({
  scan,
  findings,
  onGoToFixes,
  onRollback,
}) => {
  const [rollbackChangeId, setRollbackChangeId] = useState<string | null>(null);
  const [rollingBack, setRollingBack] = useState(false);

  const history = useMemo(() => scan.remediation_history || [], [scan.remediation_history]);
  const lastVer = scan.last_verification;
  const hasVerification = Boolean(lastVer && lastVer.verification_status && lastVer.verification_status !== 'NOT_RUN');

  const metrics = useMemo(() => {
    const resolved = lastVer?.resolved_issues_count ?? findings.filter((f) => f.status === 'VERIFIED').length;
    const remaining =
      lastVer?.remaining_issues_count ??
      findings.filter((f) => !['VERIFIED', 'RESOLVED', 'FALSE_POSITIVE', 'IGNORED'].includes(f.status)).length;
    const newlyIntroduced = lastVer?.newly_introduced_count ?? 0;
    const failedFixes =
      (lastVer?.failed_finding_ids?.length as number | undefined) ??
      findings.filter((f) => f.status === 'FAILED').length;
    const originalFindings = Math.max(0, findings.length - newlyIntroduced);

    // Derive original risk score from first remediation batch snapshot if present, else current
    const firstBatch = history[0];
    let originalRisk = scan.summary?.risk_score ?? 0;
    if (firstBatch?.previous_finding_states) {
      const prevMap = firstBatch.previous_finding_states as Record<string, { status?: string }>;
      const weights: Record<string, number> = { CRITICAL: 25, HIGH: 10, MEDIUM: 4, LOW: 1, INFO: 0 };
      let raw = 0;
      for (const f of findings) {
        const prev = prevMap[f.id];
        if (!prev) continue;
        const st = (prev.status || 'OPEN').toUpperCase();
        if (!['VERIFIED', 'FALSE_POSITIVE', 'IGNORED', 'RESOLVED'].includes(st)) {
          raw += weights[(f.severity || 'INFO').toUpperCase()] ?? 0;
        }
      }
      originalRisk = Math.min(100, raw);
    }

    const updatedRisk = scan.summary?.risk_score ?? 0;

    return {
      originalFindings,
      resolved,
      remaining,
      newlyIntroduced,
      failedFixes,
      originalRisk,
      updatedRisk,
      status: lastVer?.verification_status || 'NOT_RUN',
    };
  }, [lastVer, findings, history, scan.summary?.risk_score]);

  const chartData = [
    {
      metric: 'Findings',
      Before: metrics.originalFindings,
      After: metrics.remaining,
    },
    {
      metric: 'Risk Score',
      Before: metrics.originalRisk,
      After: metrics.updatedRisk,
    },
  ];

  if (!hasVerification && history.length === 0) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-10 text-center space-y-3 shadow-2xs">
        <ShieldCheck className="w-8 h-8 text-[#64748B] mx-auto" />
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-[#0F172A]">No verification run yet</h3>
          <p className="text-xs text-[#64748B] max-w-md mx-auto">
            Approve and apply validated patches in the AI Fixes tab to trigger post-remediation re-analysis and before/after comparison.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToFixes}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold rounded-md cursor-pointer"
        >
          <span>Review AI Fixes</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Before-and-After Comparison Table */}
        <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Before-and-After Verification Comparison
            </h3>
            <StatusBadge status={metrics.status} />
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                <th className="py-2.5 px-4 font-semibold">Verification Metric</th>
                <th className="py-2.5 px-4 font-semibold text-right">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              <tr>
                <td className="py-2.5 px-4 text-[#0F172A]">Original Findings</td>
                <td className="py-2.5 px-4 text-right font-mono font-semibold text-[#0F172A]">
                  {metrics.originalFindings}
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 text-[#0F172A]">Resolved Findings (Verified)</td>
                <td className="py-2.5 px-4 text-right font-mono font-semibold text-[#16A34A]">
                  {metrics.resolved}
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 text-[#0F172A]">Remaining Findings</td>
                <td className="py-2.5 px-4 text-right font-mono font-semibold text-[#D97706]">
                  {metrics.remaining}
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 text-[#0F172A]">Newly Introduced Findings</td>
                <td className="py-2.5 px-4 text-right font-mono font-semibold text-[#DC2626]">
                  {metrics.newlyIntroduced}
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 text-[#0F172A]">Failed Fixes</td>
                <td className="py-2.5 px-4 text-right font-mono font-semibold text-[#DC2626]">
                  {metrics.failedFixes}
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 text-[#0F172A]">Original Risk Score</td>
                <td className="py-2.5 px-4 text-right font-mono font-semibold text-[#64748B]">
                  {metrics.originalRisk.toFixed(1)} / 100
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 text-[#0F172A]">Updated Risk Score</td>
                <td className="py-2.5 px-4 text-right font-mono font-semibold text-[#0F172A]">
                  {metrics.updatedRisk.toFixed(1)} / 100
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 text-[#0F172A]">Verification Status</td>
                <td className="py-2.5 px-4 text-right">
                  <StatusBadge status={metrics.status} />
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Comparison Chart */}
        <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-2xs flex flex-col">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-3">
            Pre vs Post Remediation Comparison
          </h3>
          <div className="flex-1 min-h-[240px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="metric" tick={{ fontSize: 11, fill: '#0F172A' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748B' }} />
                <RechartsTooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E2E8F0',
                    borderRadius: '6px',
                    fontSize: '12px',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Bar dataKey="Before" fill="#64748B" radius={[3, 3, 0, 0]} barSize={28} />
                <Bar dataKey="After" fill="#2563EB" radius={[3, 3, 0, 0]} barSize={28} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Remediation Change History & Rollback */}
      {history.length > 0 && (
        <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E2E8F0] text-xs font-semibold uppercase tracking-wider text-[#64748B]">
            Remediation Change History
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-2 px-3 font-semibold">Change ID</th>
                  <th className="py-2 px-3 font-semibold">Timestamp</th>
                  <th className="py-2 px-3 font-semibold">Files Modified</th>
                  <th className="py-2 px-3 font-semibold">Verification</th>
                  <th className="py-2 px-3 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {[...history].reverse().map((entry) => (
                  <tr key={entry.change_id}>
                    <td className="py-2.5 px-3 font-mono text-[#0F172A]">{entry.change_id}</td>
                    <td className="py-2.5 px-3 text-[#64748B]">{formatTimestamp(entry.timestamp)}</td>
                    <td className="py-2.5 px-3 font-mono text-[#0F172A]">
                      {(entry.files_modified || []).join(', ') || '—'}
                    </td>
                    <td className="py-2.5 px-3">
                      {entry.rolled_back ? (
                        <StatusBadge status="ROLLED_BACK" />
                      ) : (
                        <StatusBadge status={entry.verification_status || 'COMPLETED'} />
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {!entry.rolled_back && (
                        <button
                          type="button"
                          onClick={() => setRollbackChangeId(entry.change_id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-white border border-[#E2E8F0] hover:bg-red-50 text-[#DC2626] rounded cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Rollback</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={rollbackChangeId !== null}
        title="Rollback Remediation Batch"
        description={`Restore pre-change files in the remediated workspace copy and revert finding statuses for change batch ${rollbackChangeId || ''}?`}
        confirmLabel="Confirm Rollback"
        variant="danger"
        busy={rollingBack}
        onCancel={() => setRollbackChangeId(null)}
        onConfirm={async () => {
          if (!rollbackChangeId) return;
          setRollingBack(true);
          try {
            await onRollback(rollbackChangeId);
          } finally {
            setRollingBack(false);
            setRollbackChangeId(null);
          }
        }}
      />
    </div>
  );
};
