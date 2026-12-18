import React, { useEffect, useMemo, useState } from 'react';
import { History, RefreshCw, Search, ChevronRight, Trash2 } from 'lucide-react';
import { ApiService } from '../services/api';
import type { Scan } from '../types';
import { StatusBadge } from '../components/StatusBadge';
import { SkeletonBox } from '../components/Skeleton';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useToast } from '../components/Toast';
import { formatDuration, formatTimestamp } from '../utils/findingHelpers';

interface Props {
  activeScanId?: string | null;
  onSelectScan: (scanId: string) => void;
  onScanDeleted?: (scanId: string) => void;
}

export const ScanHistoryView: React.FC<Props> = ({
  activeScanId,
  onSelectScan,
  onScanDeleted,
}) => {
  const { showToast } = useToast();
  const [scans, setScans] = useState<Scan[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [deleteTarget, setDeleteTarget] = useState<Scan | null>(null);
  const [deleting, setDeleting] = useState(false);

  const fetchScans = async () => {
    setLoading(true);
    try {
      const res = await ApiService.listScans(undefined, 100);
      setScans(res.scans || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchScans();
  }, []);

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await ApiService.deleteScan(deleteTarget.id);
      setScans((prev) => prev.filter((s) => s.id !== deleteTarget.id));
      onScanDeleted?.(deleteTarget.id);
      showToast('success', 'Scan deleted', `Removed scan ${deleteTarget.id} (${deleteTarget.project_name}).`);
      setDeleteTarget(null);
    } catch (err: any) {
      showToast('error', 'Delete failed', err.response?.data?.detail || err.message || 'Could not delete scan.');
    } finally {
      setDeleting(false);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scans.filter((s) => {
      if (statusFilter !== 'ALL' && s.status !== statusFilter) return false;
      if (q && !`${s.project_name} ${s.id} ${s.source_identifier}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [scans, search, statusFilter]);

  return (
    <div className="p-5 max-w-[1440px] mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[#0F172A]">Scan History</h2>
          <p className="text-xs text-[#64748B]">Chronological execution log of all security and code quality scans</p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-56">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by project or ID..."
              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white border border-[#E2E8F0] rounded-md text-[#0F172A]"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs bg-white border border-[#E2E8F0] rounded-md text-[#0F172A] cursor-pointer"
          >
            <option value="ALL">Status: All</option>
            <option value="COMPLETED">COMPLETED</option>
            <option value="PARTIALLY_COMPLETED">PARTIALLY_COMPLETED</option>
            <option value="RUNNING">RUNNING</option>
            <option value="FAILED">FAILED</option>
          </select>
          <button
            type="button"
            onClick={fetchScans}
            className="p-1.5 bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] rounded-md cursor-pointer"
            aria-label="Refresh scan history"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#64748B]" />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <SkeletonBox key={i} className="h-14 w-full rounded-lg" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-12 text-center space-y-2">
          <History className="w-8 h-8 text-[#64748B] mx-auto" />
          <p className="text-sm font-semibold text-[#0F172A]">No matching scans</p>
        </div>
      ) : (
        <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                  <th className="py-2.5 px-4 font-semibold">Scan ID</th>
                  <th className="py-2.5 px-3 font-semibold">Project</th>
                  <th className="py-2.5 px-3 font-semibold">Input</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Risk Score</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Findings</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Duration</th>
                  <th className="py-2.5 px-3 font-semibold">Created</th>
                  <th className="py-2.5 px-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {filtered.map((s) => (
                  <tr
                    key={s.id}
                    onClick={() => onSelectScan(s.id)}
                    className={`cursor-pointer ${
                      s.id === activeScanId ? 'bg-blue-50/50' : 'hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <td className="py-2.5 px-4 font-mono text-[#0F172A]">{s.id}</td>
                    <td className="py-2.5 px-3 font-medium text-[#0F172A]">{s.project_name}</td>
                    <td className="py-2.5 px-3 text-[#64748B]">{s.input_type}</td>
                    <td className="py-2.5 px-3">
                      <StatusBadge status={s.status} />
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-[#0F172A]">
                      {(s.summary?.risk_score ?? 0).toFixed(1)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-[#0F172A]">
                      {s.summary?.total_findings ?? 0}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-[#64748B]">
                      {formatDuration(s.summary?.scan_duration_seconds)}
                    </td>
                    <td className="py-2.5 px-3 text-[#64748B]">{formatTimestamp(s.created_at)}</td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteTarget(s);
                          }}
                          className="p-1.5 rounded text-[#64748B] hover:text-[#DC2626] hover:bg-red-50 transition-colors cursor-pointer"
                          title={`Delete scan ${s.id}`}
                          aria-label={`Delete scan ${s.id}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                        <ChevronRight className="w-4 h-4 text-[#64748B]" />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="Delete Scan?"
        description={
          deleteTarget
            ? `Permanently delete scan ${deleteTarget.id} for "${deleteTarget.project_name}" along with its findings, AI reviews, reports, and workspace files?`
            : ''
        }
        confirmLabel="Delete Scan"
        variant="danger"
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
};
