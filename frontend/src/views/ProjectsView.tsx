import React, { useEffect, useMemo, useState } from 'react';
import { FolderGit2, RefreshCw, Search, ChevronRight, Trash2 } from 'lucide-react';
import { ApiService } from '../services/api';
import type { Scan } from '../types';
import { StatusBadge } from '../components/StatusBadge';
import { SkeletonBox } from '../components/Skeleton';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useToast } from '../components/Toast';
import { formatTimestamp } from '../utils/findingHelpers';

interface Props {
  onSelectScan: (scanId: string) => void;
  onStartNewScan: () => void;
  onProjectDeleted?: (deletedScanIds: string[]) => void;
}

export const ProjectsView: React.FC<Props> = ({
  onSelectScan,
  onStartNewScan,
  onProjectDeleted,
}) => {
  const { showToast } = useToast();
  const [scans, setScans] = useState<Scan[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ name: string; scanCount: number } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await ApiService.listScans(undefined, 100);
      setScans(res.scans || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await ApiService.deleteProject(deleteTarget.name);
      const deletedSet = new Set(res.deleted_scan_ids || []);
      setScans((prev) => prev.filter((s) => !deletedSet.has(s.id)));
      onProjectDeleted?.(res.deleted_scan_ids || []);
      showToast(
        'success',
        'Project deleted',
        `Removed "${deleteTarget.name}" (${res.deleted_count} scan${res.deleted_count === 1 ? '' : 's'}).`
      );
      setDeleteTarget(null);
    } catch (err: any) {
      showToast('error', 'Delete failed', err.response?.data?.detail || err.message || 'Could not delete project.');
    } finally {
      setDeleting(false);
    }
  };

  const projects = useMemo(() => {
    const groups = new Map<string, Scan[]>();
    for (const s of scans) {
      const key = s.project_name || s.source_identifier || s.id;
      const arr = groups.get(key) || [];
      arr.push(s);
      groups.set(key, arr);
    }
    return Array.from(groups.entries())
      .map(([name, items]) => {
        const sorted = [...items].sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
        return {
          name,
          latest: sorted[0],
          scanCount: sorted.length,
        };
      })
      .filter((p) => !search.trim() || p.name.toLowerCase().includes(search.toLowerCase()));
  }, [scans, search]);

  return (
    <div className="p-5 max-w-[1440px] mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[#0F172A]">Projects</h2>
          <p className="text-xs text-[#64748B]">Repositories and uploaded codebases analyzed in your account</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative w-64">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search projects..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-[#E2E8F0] rounded-md text-[#0F172A]"
            />
          </div>
          <button
            type="button"
            onClick={load}
            className="p-1.5 bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] rounded-md cursor-pointer"
            aria-label="Refresh projects"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#64748B]" />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <SkeletonBox key={i} className="h-20 w-full rounded-lg" />
          ))}
        </div>
      ) : projects.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-12 text-center space-y-3">
          <FolderGit2 className="w-8 h-8 text-[#64748B] mx-auto" />
          <p className="text-sm font-semibold text-[#0F172A]">No projects found</p>
          <button
            type="button"
            onClick={onStartNewScan}
            className="px-3.5 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-blue-700 text-white rounded-md cursor-pointer"
          >
            Start First Scan
          </button>
        </div>
      ) : (
        <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B]">
                <th className="py-2.5 px-4 font-semibold">Project</th>
                <th className="py-2.5 px-3 font-semibold">Source</th>
                <th className="py-2.5 px-3 font-semibold">Latest Status</th>
                <th className="py-2.5 px-3 font-semibold text-right">Scans</th>
                <th className="py-2.5 px-3 font-semibold text-right">Risk Score</th>
                <th className="py-2.5 px-3 font-semibold text-right">Findings</th>
                <th className="py-2.5 px-3 font-semibold">Last Scanned</th>
                <th className="py-2.5 px-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {projects.map((p) => (
                <tr
                  key={p.name}
                  onClick={() => onSelectScan(p.latest.id)}
                  className="hover:bg-[#F8FAFC] cursor-pointer"
                >
                  <td className="py-3 px-4 font-semibold text-[#0F172A]">{p.name}</td>
                  <td className="py-3 px-3 text-[#64748B] font-mono max-w-[220px] truncate">
                    {p.latest.source_identifier}
                  </td>
                  <td className="py-3 px-3">
                    <StatusBadge status={p.latest.status} />
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-[#0F172A]">{p.scanCount}</td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-[#0F172A]">
                    {(p.latest.summary?.risk_score ?? 0).toFixed(1)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-[#0F172A]">
                    {p.latest.summary?.total_findings ?? 0}
                  </td>
                  <td className="py-3 px-3 text-[#64748B]">{formatTimestamp(p.latest.created_at)}</td>
                  <td className="py-3 px-3 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTarget({ name: p.name, scanCount: p.scanCount });
                        }}
                        className="p-1.5 rounded text-[#64748B] hover:text-[#DC2626] hover:bg-red-50 transition-colors cursor-pointer"
                        title={`Delete project ${p.name}`}
                        aria-label={`Delete project ${p.name}`}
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
      )}

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="Delete Project?"
        description={
          deleteTarget
            ? `Permanently delete "${deleteTarget.name}" and all ${deleteTarget.scanCount} associated scan(s), findings, reports, and workspace files?`
            : ''
        }
        confirmLabel="Delete Project"
        variant="danger"
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
};
