import React, { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip as RechartsTooltip,
} from 'recharts';
import { PlayCircle, ChevronRight, RefreshCw, AlertCircle } from 'lucide-react';
import { ApiService } from '../services/api';
import type { DashboardMetrics } from '../types';
import { StatusBadge } from '../components/StatusBadge';
import { SkeletonBox } from '../components/Skeleton';
import { formatTimestamp, SEVERITY_COLORS } from '../utils/findingHelpers';

interface Props {
  onSelectScan: (scanId: string) => void;
  onStartNewScan: () => void;
}

export const DashboardView: React.FC<Props> = ({ onSelectScan, onStartNewScan }) => {
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchDashboard = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await ApiService.getMetrics();
      setMetrics(res);
    } catch (err: any) {
      setError(err.response?.data?.detail || err.message || 'Failed to load dashboard metrics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDashboard();
  }, []);

  if (loading) {
    return (
      <div className="p-5 max-w-[1440px] mx-auto space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <SkeletonBox key={i} className="h-24 w-full rounded-lg" />
          ))}
        </div>
        <SkeletonBox className="h-64 w-full rounded-lg" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-5 max-w-[1440px] mx-auto">
        <div className="bg-white border border-red-200 rounded-lg p-5 flex items-center justify-between gap-3 text-xs text-[#DC2626]">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={fetchDashboard}
            className="px-3 py-1.5 border border-[#E2E8F0] rounded-md text-[#0F172A] bg-white hover:bg-[#F8FAFC] cursor-pointer"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const sevData = [
    { name: 'CRITICAL', value: metrics?.critical_count || 0, color: SEVERITY_COLORS.CRITICAL },
    { name: 'HIGH', value: metrics?.high_count || 0, color: SEVERITY_COLORS.HIGH },
    { name: 'MEDIUM', value: metrics?.medium_count || 0, color: SEVERITY_COLORS.MEDIUM },
    { name: 'LOW', value: metrics?.low_count || 0, color: SEVERITY_COLORS.LOW },
  ].filter((d) => d.value > 0);

  const recentScans = metrics?.recent_scans || [];

  return (
    <div className="p-5 max-w-[1440px] mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[#0F172A]">Security &amp; Quality Overview</h2>
          <p className="text-xs text-[#64748B]">Aggregated telemetry across your scanned repositories</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchDashboard}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#0F172A] rounded-md cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#64748B]" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={onStartNewScan}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-blue-700 text-white rounded-md cursor-pointer"
          >
            <PlayCircle className="w-3.5 h-3.5" />
            <span>New Scan</span>
          </button>
        </div>
      </div>

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-2xs">
          <div className="text-xs font-medium text-[#64748B]">Projects Analyzed</div>
          <div className="text-2xl font-semibold font-mono text-[#0F172A] mt-1">
            {metrics?.projects_analyzed ?? 0}
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-2xs">
          <div className="text-xs font-medium text-[#64748B]">Total Scans</div>
          <div className="text-2xl font-semibold font-mono text-[#0F172A] mt-1">
            {metrics?.total_scans ?? 0}
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-2xs">
          <div className="text-xs font-medium text-[#64748B]">Total Findings</div>
          <div className="text-2xl font-semibold font-mono text-[#0F172A] mt-1">
            {metrics?.total_vulnerabilities ?? 0}
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-2xs">
          <div className="text-xs font-medium text-[#64748B]">Critical &amp; High</div>
          <div className="text-2xl font-semibold font-mono text-[#DC2626] mt-1">
            {(metrics?.critical_count ?? 0) + (metrics?.high_count ?? 0)}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Recent Scans Table */}
        <div className="lg:col-span-8 bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E2E8F0] text-xs font-semibold uppercase tracking-wider text-[#64748B]">
            Recent Scans
          </div>
          {recentScans.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm font-medium text-[#0F172A]">No scans recorded yet</p>
              <p className="text-xs text-[#64748B]">Submit a ZIP archive or GitHub repository to begin.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                    <th className="py-2.5 px-4 font-semibold">Project</th>
                    <th className="py-2.5 px-3 font-semibold">Status</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Risk</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Findings</th>
                    <th className="py-2.5 px-3 font-semibold">Date</th>
                    <th className="py-2.5 px-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {recentScans.map((s) => (
                    <tr
                      key={s.id}
                      onClick={() => onSelectScan(s.id)}
                      className="hover:bg-[#F8FAFC] cursor-pointer"
                    >
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-[#0F172A]">{s.project_name}</div>
                        <div className="font-mono text-[11px] text-[#64748B]">{s.id}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <StatusBadge status={s.status} />
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-[#0F172A]">
                        {(s.summary?.risk_score ?? 0).toFixed(1)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[#0F172A]">
                        {s.summary?.total_findings ?? 0}
                      </td>
                      <td className="py-2.5 px-3 text-[#64748B]">{formatTimestamp(s.created_at)}</td>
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

        {/* Workspace Severity Distribution */}
        <div className="lg:col-span-4 bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-2xs flex flex-col">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-2">
            Active Severity Distribution
          </div>
          {sevData.length === 0 ? (
            <div className="flex-1 flex items-center justify-center py-8 text-xs text-[#64748B]">
              No active findings across workspace.
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center">
              <div className="w-44 h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={sevData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={42}
                      outerRadius={68}
                      paddingAngle={2}
                      stroke="none"
                    >
                      {sevData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                    <RechartsTooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="w-full space-y-1.5 mt-2">
                {sevData.map((d) => (
                  <div key={d.name} className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 text-[#0F172A]">
                      <span className="w-2.5 h-2.5 rounded-xs" style={{ backgroundColor: d.color }} />
                      {d.name}
                    </span>
                    <span className="font-mono font-semibold text-[#0F172A]">{d.value}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
