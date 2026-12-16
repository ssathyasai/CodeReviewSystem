import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FileCode2,
  FileJson,
  FileText,
  FileArchive,
  Search,
  PanelLeftClose,
} from 'lucide-react';
import type { FileNode, Finding } from '../../types';
import { normalizeWorkspacePath } from '../../utils/findingHelpers';

interface Props {
  tree: FileNode | null;
  findings: Finding[];
  selectedFilePath: string;
  onSelectFile: (filePath: string) => void;
  onCollapseExplorer?: () => void;
  emptyMessage?: string;
}

interface ScopedCounts {
  total: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
}

function getFileLanguageTag(name: string): { label: string; colorClass: string } {
  const lower = name.toLowerCase();
  if (lower.endsWith('.py') || lower.endsWith('.pyw')) return { label: 'PY', colorClass: 'text-[#2563EB]' };
  if (lower.endsWith('.tsx') || lower.endsWith('.ts')) return { label: 'TS', colorClass: 'text-[#2563EB]' };
  if (lower.endsWith('.jsx') || lower.endsWith('.js')) return { label: 'JS', colorClass: 'text-[#D97706]' };
  if (lower.endsWith('.json')) return { label: '{}', colorClass: 'text-[#64748B]' };
  if (lower.endsWith('.java')) return { label: 'JV', colorClass: 'text-[#EA580C]' };
  if (lower.endsWith('.go')) return { label: 'GO', colorClass: 'text-[#2563EB]' };
  return { label: '', colorClass: 'text-[#64748B]' };
}

export const FileExplorer: React.FC<Props> = ({
  tree,
  findings,
  selectedFilePath,
  onSelectFile,
  onCollapseExplorer,
  emptyMessage = 'No files match the current view filter.',
}) => {
  const [search, setSearch] = useState('');
  const [affectedOnly, setAffectedOnly] = useState(false);
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const selectedFileBtnRef = useRef<HTMLButtonElement | null>(null);

  // Automatically expand all parent directories of selectedFilePath and keep it scrolled into view
  useEffect(() => {
    const norm = normalizeWorkspacePath(selectedFilePath);
    if (!norm) return;
    const parts = norm.split('/').filter(Boolean);
    if (parts.length > 1) {
      setExpandedDirs((prev) => {
        const next = { ...prev };
        let changed = false;
        let prefix = '';
        for (let i = 0; i < parts.length - 1; i += 1) {
          prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
          if (next[prefix] === false || next[prefix] === undefined) {
            next[prefix] = true;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
    const timer = window.setTimeout(() => {
      selectedFileBtnRef.current?.scrollIntoView({ block: 'nearest' });
    }, 30);
    return () => window.clearTimeout(timer);
  }, [selectedFilePath]);

  // Compute scoped per-file findings counts based on the current workspace's findings list
  const countsByFile = useMemo(() => {
    const map = new Map<string, ScopedCounts>();
    for (const f of findings) {
      const fp = normalizeWorkspacePath(f.file_path);
      if (!fp) continue;
      const cur = map.get(fp) || { total: 0, critical: 0, high: 0, medium: 0, low: 0 };
      cur.total += 1;
      const sev = (f.severity || 'LOW').toUpperCase();
      if (sev === 'CRITICAL') cur.critical += 1;
      else if (sev === 'HIGH') cur.high += 1;
      else if (sev === 'MEDIUM') cur.medium += 1;
      else cur.low += 1;
      map.set(fp, cur);
    }
    return map;
  }, [findings]);

  // Precompute aggregated folder counts so folders show scoped module counts
  const folderAggCounts = useMemo(() => {
    const map = new Map<string, ScopedCounts>();
    const compute = (node: FileNode): ScopedCounts => {
      if (node.type === 'file') {
        return countsByFile.get(normalizeWorkspacePath(node.path)) || {
          total: 0,
          critical: 0,
          high: 0,
          medium: 0,
          low: 0,
        };
      }
      const sum: ScopedCounts = { total: 0, critical: 0, high: 0, medium: 0, low: 0 };
      for (const ch of node.children || []) {
        const sub = compute(ch);
        sum.total += sub.total;
        sum.critical += sub.critical;
        sum.high += sub.high;
        sum.medium += sub.medium;
        sum.low += sub.low;
      }
      map.set(normalizeWorkspacePath(node.path || ''), sum);
      return sum;
    };
    if (tree) compute(tree);
    return map;
  }, [tree, countsByFile]);

  const q = search.trim().toLowerCase();

  const nodeMatchesFilter = (node: FileNode): boolean => {
    if (node.type === 'file') {
      const cnt = countsByFile.get(normalizeWorkspacePath(node.path))?.total || 0;
      if (affectedOnly && cnt === 0) return false;
      if (q && !node.path.toLowerCase().includes(q) && !node.name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    }
    return (node.children || []).some((ch) => nodeMatchesFilter(ch));
  };

  const renderSeverityDot = (cnt?: ScopedCounts) => {
    if (!cnt || cnt.total === 0) return null;
    const color =
      cnt.critical > 0
        ? 'bg-[#DC2626]'
        : cnt.high > 0
        ? 'bg-[#EA580C]'
        : cnt.medium > 0
        ? 'bg-[#D97706]'
        : 'bg-[#2563EB]';
    return <span className={`w-2 h-2 rounded-full shrink-0 ${color}`} title={`${cnt.total} finding(s)`} />;
  };

  const renderIcon = (node: FileNode) => {
    if (node.is_binary) return <FileArchive className="w-3.5 h-3.5 text-[#D97706] shrink-0" />;
    const lower = node.name.toLowerCase();
    if (lower.endsWith('.json')) return <FileJson className="w-3.5 h-3.5 text-[#D97706] shrink-0" />;
    if (lower.endsWith('.md') || lower.endsWith('.txt')) return <FileText className="w-3.5 h-3.5 text-[#64748B] shrink-0" />;
    const tag = getFileLanguageTag(node.name);
    return <FileCode2 className={`w-3.5 h-3.5 shrink-0 ${tag.colorClass}`} />;
  };

  const renderNode = (node: FileNode, depth = 0): React.ReactNode => {
    if (!nodeMatchesFilter(node)) return null;

    if (node.type === 'directory') {
      const normDir = normalizeWorkspacePath(node.path);
      const isExpanded = q ? true : expandedDirs[normDir] !== false;
      const agg = folderAggCounts.get(normDir);
      return (
        <div key={`dir-${node.path || node.name}`}>
          <button
            type="button"
            onClick={() => setExpandedDirs((prev) => ({ ...prev, [normDir]: !isExpanded }))}
            style={{ paddingLeft: `${8 + depth * 12}px` }}
            className="w-full flex items-center gap-1.5 py-1 pr-2 text-left text-[13px] text-[#0F172A] hover:bg-slate-200/60 cursor-pointer"
          >
            {isExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            )}
            {isExpanded ? (
              <FolderOpen className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
            ) : (
              <Folder className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
            )}
            <span className="truncate flex-1 font-medium">{node.name}</span>
            {agg && agg.total > 0 && (
              <span className="px-1.5 py-0.2 text-[11px] font-mono text-[#64748B] bg-white border border-[#E2E8F0] rounded">
                {agg.total}
              </span>
            )}
          </button>
          {isExpanded && (node.children || []).map((ch) => renderNode(ch, depth + 1))}
        </div>
      );
    }

    const normNode = normalizeWorkspacePath(node.path);
    const active = normalizeWorkspacePath(selectedFilePath) === normNode;
    const cnt = countsByFile.get(normNode);

    return (
      <button
        key={`file-${node.path}`}
        ref={active ? selectedFileBtnRef : undefined}
        type="button"
        onClick={() => onSelectFile(normNode)}
        style={{ paddingLeft: `${22 + depth * 12}px` }}
        title={
          node.skip_reason
            ? `Skipped: ${node.skip_reason.replace(/_/g, ' ')}`
            : node.error_detail
            ? `Failed: ${node.error_detail}`
            : node.path
        }
        className={`w-full flex items-center gap-1.5 py-1 pr-2 text-left text-[13px] cursor-pointer transition-colors ${
          active
            ? 'bg-blue-50 text-[#2563EB] font-semibold border-l-2 border-[#2563EB]'
            : 'text-[#0F172A] hover:bg-slate-200/50'
        }`}
      >
        {renderIcon(node)}
        <span className="truncate flex-1 font-mono text-[12.5px]">{node.name}</span>
        {node.analysis_status === 'SKIPPED' && (
          <span className="px-1 py-0.2 text-[10px] rounded bg-slate-200/80 text-[#64748B]">
            SKIP
          </span>
        )}
        {node.analysis_status === 'FAILED' && (
          <span className="px-1 py-0.2 text-[10px] rounded bg-red-100 text-[#DC2626]">
            ERR
          </span>
        )}
        {renderSeverityDot(cnt)}
        {cnt && cnt.total > 0 && (
          <span className="px-1.5 py-0.2 text-[11px] font-mono font-semibold text-[#0F172A] bg-white border border-[#E2E8F0] rounded">
            {cnt.total}
          </span>
        )}
      </button>
    );
  };

  const renderedChildren = (tree?.children || []).map((ch) => renderNode(ch, 0)).filter(Boolean);

  return (
    <div className="h-full flex flex-col bg-[#F8FAFC] select-none">
      {/* Explorer Header + Filter Controls */}
      <div className="p-2 border-b border-[#E2E8F0] bg-white space-y-1.5 shrink-0">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] px-0.5">
            Files
          </span>
          {onCollapseExplorer && (
            <button
              type="button"
              onClick={onCollapseExplorer}
              className="hidden md:inline-flex p-0.5 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 cursor-pointer"
              title="Collapse File Explorer"
              aria-label="Collapse File Explorer"
            >
              <PanelLeftClose className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search files..."
            aria-label="Search repository files"
            className="w-full pl-8 pr-2.5 py-1 text-[12.5px] bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[#0F172A] placeholder-[#64748B] focus:outline-none focus:border-[#2563EB]"
          />
        </div>

        <div className="grid grid-cols-2 gap-1 bg-[#F8FAFC] p-0.5 rounded border border-[#E2E8F0] text-[12px]">
          <button
            type="button"
            onClick={() => setAffectedOnly(false)}
            className={`py-1 rounded font-medium cursor-pointer ${
              !affectedOnly ? 'bg-white text-[#0F172A] shadow-2xs' : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            All Files
          </button>
          <button
            type="button"
            onClick={() => setAffectedOnly(true)}
            className={`py-1 rounded font-medium cursor-pointer ${
              affectedOnly ? 'bg-white text-[#2563EB] shadow-2xs' : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            Affected Only
          </button>
        </div>
      </div>

      {/* Directory Tree */}
      <div className="flex-1 overflow-y-auto py-1">
        {renderedChildren.length > 0 ? (
          renderedChildren
        ) : (
          <div className="p-4 text-center text-[13px] text-[#64748B]">{emptyMessage}</div>
        )}
      </div>
    </div>
  );
};
