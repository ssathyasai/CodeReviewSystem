import React, { useEffect, useMemo, useState } from 'react';
import {
  Folder,
  FolderOpen,
  FileCode,
  FileText,
  FileArchive,
  Search,
  ChevronRight,
  ChevronDown,
  AlertCircle,
  CheckCircle2,
  Copy,
  Check,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { ApiService } from '../../services/api';
import type { FileNode, Finding, Scan, ScanDirectoryInfo } from '../../types';
import { SeverityBadge } from '../SeverityBadge';
import { StatusBadge } from '../StatusBadge';
import { SyntaxCodeBlock, type LineMarker } from '../SyntaxCodeBlock';
import { SkeletonBox } from '../Skeleton';

interface Props {
  scanId: string;
  scan: Scan;
  directoryInfo: ScanDirectoryInfo | null;
  findings: Finding[];
  onInspectFinding: (finding: Finding) => void;
}

export const FileExplorerTab: React.FC<Props> = ({
  scanId,
  scan,
  directoryInfo,
  findings,
  onInspectFinding,
}) => {
  const [search, setSearch] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [isBinary, setIsBinary] = useState(false);
  const [skipReason, setSkipReason] = useState<string | undefined>(undefined);
  const [loadingContent, setLoadingContent] = useState(false);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  const files = directoryInfo?.files || [];

  // Default to first file with findings or first analyzed text file
  useEffect(() => {
    if (!files.length) return;
    if (selectedPath && files.some((f) => f.path === selectedPath)) return;
    const withFindings = files.find((f) => f.findings_count > 0 && !f.is_binary);
    const firstText = files.find((f) => !f.is_binary) || files[0];
    if (withFindings || firstText) {
      setSelectedPath((withFindings || firstText).path);
    }
  }, [files, selectedPath]);

  const selectedMeta = useMemo(
    () => files.find((f) => f.path === selectedPath),
    [files, selectedPath]
  );

  // Load file content safely (binary files are never rendered as source code)
  useEffect(() => {
    setActiveLine(null);
    if (!selectedPath) {
      setFileContent(null);
      setIsBinary(false);
      return;
    }
    if (selectedMeta?.is_binary) {
      setFileContent(null);
      setIsBinary(true);
      setSkipReason(selectedMeta.skip_reason || 'binary_or_media_extension');
      return;
    }
    let cancelled = false;
    setLoadingContent(true);
    ApiService.getScanFileContent(scanId, selectedPath)
      .then((res) => {
        if (cancelled) return;
        setIsBinary(Boolean(res.is_binary));
        setSkipReason(res.skip_reason || selectedMeta?.skip_reason);
        setFileContent(res.is_binary ? null : res.content ?? null);
      })
      .catch(() => {
        if (!cancelled) {
          setFileContent(null);
          setIsBinary(false);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingContent(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scanId, selectedPath, selectedMeta]);

  const fileFindings = useMemo(() => {
    if (!selectedPath) return [];
    const normSel = selectedPath.replace(/\\/g, '/').replace(/^\//, '');
    return findings.filter((f) => {
      const fp = (f.file_path || '').replace(/\\/g, '/').replace(/^\//, '');
      return fp === normSel;
    });
  }, [findings, selectedPath]);

  const markersByLine = useMemo(() => {
    const map: Record<number, LineMarker[]> = {};
    for (const f of fileFindings) {
      if (!f.line_number) continue;
      if (!map[f.line_number]) map[f.line_number] = [];
      map[f.line_number].push({ id: f.id, severity: f.severity, title: f.title });
    }
    return map;
  }, [fileFindings]);

  const skippedDetails = scan.summary?.file_coverage?.skipped_file_details || [];
  const skipReasonsMap = scan.summary?.file_coverage?.skip_reasons || {};

  const filteredFlatFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [files, search]);

  const renderFileIcon = (name: string, binary?: boolean) => {
    if (binary) return <FileArchive className="w-3.5 h-3.5 text-[#D97706] shrink-0" />;
    const lower = name.toLowerCase();
    if (lower.endsWith('.md') || lower.endsWith('.txt')) {
      return <FileText className="w-3.5 h-3.5 text-[#64748B] shrink-0" />;
    }
    return <FileCode className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />;
  };

  const renderTreeNode = (node: FileNode, depth = 0): React.ReactNode => {
    if (node.type === 'directory') {
      const isExpanded = expandedDirs[node.path] !== false;
      return (
        <div key={`dir-${node.path}`}>
          <button
            type="button"
            onClick={() => setExpandedDirs((prev) => ({ ...prev, [node.path]: !isExpanded }))}
            style={{ paddingLeft: `${8 + depth * 12}px` }}
            className="w-full flex items-center gap-1.5 py-1.5 pr-2 text-left text-xs text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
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
            <span className="font-mono text-[12px] truncate flex-1">{node.name}</span>
            {node.findings_count > 0 && (
              <span className="px-1.5 py-0.2 text-[10px] font-mono font-semibold bg-red-50 text-[#DC2626] border border-red-200 rounded">
                {node.findings_count}
              </span>
            )}
          </button>
          {isExpanded && node.children && (
            <div>{node.children.map((ch) => renderTreeNode(ch, depth + 1))}</div>
          )}
        </div>
      );
    }

    const active = selectedPath === node.path;
    return (
      <button
        key={`file-${node.path}`}
        type="button"
        onClick={() => setSelectedPath(node.path)}
        style={{ paddingLeft: `${20 + depth * 12}px` }}
        className={`w-full flex items-center gap-1.5 py-1.5 pr-2 text-left text-xs cursor-pointer ${
          active ? 'bg-blue-50 text-[#2563EB] font-medium' : 'text-[#0F172A] hover:bg-[#F8FAFC]'
        }`}
      >
        {renderFileIcon(node.name, node.is_binary)}
        <span className="font-mono text-[12px] truncate flex-1">{node.name}</span>
        {node.analysis_status === 'SKIPPED' && (
          <span className="text-[10px] px-1 rounded bg-slate-100 text-[#64748B]">skip</span>
        )}
        {node.analysis_status === 'FAILED' && (
          <span className="text-[10px] px-1 rounded bg-red-50 text-[#DC2626]">err</span>
        )}
        {node.findings_count > 0 && (
          <span className="px-1.5 py-0.2 text-[10px] font-mono font-semibold bg-red-50 text-[#DC2626] border border-red-200 rounded">
            {node.findings_count}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="space-y-3">
      {/* Skipped File Reasons Summary Bar (shown when files were skipped) */}
      {(Object.keys(skipReasonsMap).length > 0 || skippedDetails.length > 0) && (
        <div className="bg-white border border-[#E2E8F0] rounded-lg px-4 py-2.5 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-[#0F172A]">Skipped Files Summary:</span>
          {Object.entries(skipReasonsMap).map(([reason, count]) => (
            <span
              key={reason}
              className="px-2 py-0.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[#64748B]"
            >
              {reason.replace(/_/g, ' ')}: <strong className="text-[#0F172A]">{count}</strong>
            </span>
          ))}
        </div>
      )}

      {/* VS Code-Inspired Light Workbench */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden flex flex-col md:flex-row min-h-[540px] max-h-[700px]">
        {/* Left Directory Sidebar */}
        {sidebarOpen && (
          <div className="w-full md:w-72 border-b md:border-b-0 md:border-r border-[#E2E8F0] flex flex-col shrink-0 bg-[#F8FAFC]/50">
            <div className="p-2.5 border-b border-[#E2E8F0] space-y-2 bg-white">
              <div className="flex items-center justify-between text-xs font-semibold text-[#0F172A]">
                <span>Repository Files ({files.length})</span>
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  className="p-1 text-[#64748B] hover:text-[#0F172A] rounded cursor-pointer"
                  aria-label="Hide file tree"
                >
                  <PanelLeftClose className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter files..."
                  aria-label="Filter repository files"
                  className="w-full pl-8 pr-2.5 py-1 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[#0F172A] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto py-1">
              {!directoryInfo ? (
                <div className="p-3 space-y-2">
                  <SkeletonBox className="h-4 w-full" />
                  <SkeletonBox className="h-4 w-3/4" />
                  <SkeletonBox className="h-4 w-5/6" />
                </div>
              ) : search.trim() ? (
                filteredFlatFiles.length === 0 ? (
                  <div className="p-4 text-xs text-[#64748B] text-center">No matching files.</div>
                ) : (
                  filteredFlatFiles.map((f) => (
                    <button
                      key={f.path}
                      type="button"
                      onClick={() => setSelectedPath(f.path)}
                      className={`w-full px-3 py-1.5 flex items-center gap-2 text-left text-xs cursor-pointer ${
                        selectedPath === f.path ? 'bg-blue-50 text-[#2563EB]' : 'hover:bg-[#F8FAFC]'
                      }`}
                    >
                      {renderFileIcon(f.name, f.is_binary)}
                      <span className="font-mono text-[11px] truncate flex-1">{f.path}</span>
                      {f.findings_count > 0 && (
                        <span className="text-[10px] font-mono text-[#DC2626] font-semibold">
                          {f.findings_count}
                        </span>
                      )}
                    </button>
                  ))
                )
              ) : directoryInfo.tree.children?.length ? (
                directoryInfo.tree.children.map((node) => renderTreeNode(node, 0))
              ) : (
                <div className="p-4 text-xs text-[#64748B] text-center">Workspace directory is empty.</div>
              )}
            </div>
          </div>
        )}

        {/* Right Code Viewer + Findings Drawer */}
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-white">
          {/* File Header Bar */}
          <div className="px-4 py-2.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {!sidebarOpen && (
                <button
                  type="button"
                  onClick={() => setSidebarOpen(true)}
                  className="p-1 rounded border border-[#E2E8F0] bg-white text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  aria-label="Open file tree"
                >
                  <PanelLeftOpen className="w-3.5 h-3.5" />
                </button>
              )}
              <span className="font-mono text-xs font-medium text-[#0F172A] truncate">
                {selectedPath || 'Select a file'}
              </span>
              {selectedMeta?.analysis_status && <StatusBadge status={selectedMeta.analysis_status} />}
              {selectedMeta?.skip_reason && (
                <span className="text-[11px] text-[#D97706]">
                  ({selectedMeta.skip_reason.replace(/_/g, ' ')})
                </span>
              )}
            </div>

            {selectedPath && (
              <div className="flex items-center gap-2 text-xs text-[#64748B]">
                {selectedMeta && <span>{selectedMeta.lines} lines</span>}
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(selectedPath);
                    setCopiedPath(true);
                    window.setTimeout(() => setCopiedPath(false), 1500);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 bg-white border border-[#E2E8F0] rounded hover:bg-slate-50 text-[#0F172A] cursor-pointer"
                >
                  {copiedPath ? <Check className="w-3 h-3 text-[#16A34A]" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedPath ? 'Copied' : 'Copy Path'}</span>
                </button>
              </div>
            )}
          </div>

          {/* Code / Binary / Empty Body */}
          <div className="flex-1 overflow-auto p-3">
            {!selectedPath ? (
              <div className="h-full flex items-center justify-center text-xs text-[#64748B]">
                Select a file from the left tree to inspect its source code and markers.
              </div>
            ) : loadingContent ? (
              <div className="space-y-2 p-2">
                <SkeletonBox className="h-4 w-1/2" />
                <SkeletonBox className="h-64 w-full" />
              </div>
            ) : isBinary ? (
              <div className="p-8 border border-[#E2E8F0] rounded-md bg-[#F8FAFC] text-center space-y-2">
                <FileArchive className="w-8 h-8 text-[#D97706] mx-auto" />
                <p className="text-sm font-semibold text-[#0F172A]">Binary File Preview Disabled</p>
                <p className="text-xs text-[#64748B]">
                  Binary, media, or compiled assets are not rendered as source code (Reason:{' '}
                  {(skipReason || 'binary_or_media_extension').replace(/_/g, ' ')}).
                </p>
              </div>
            ) : fileContent !== null ? (
              <SyntaxCodeBlock
                code={fileContent}
                startLine={1}
                activeLine={activeLine}
                markersByLine={markersByLine}
                onLineClick={(ln) => {
                  setActiveLine(ln);
                  const hit = fileFindings.find((f) => f.line_number === ln);
                  if (hit) onInspectFinding(hit);
                }}
                maxHeightClass="max-h-full"
              />
            ) : (
              <div className="p-6 text-center text-xs text-[#64748B]">
                File content unavailable for preview.
              </div>
            )}
          </div>

          {/* Bottom File Findings List */}
          {selectedPath && (
            <div className="border-t border-[#E2E8F0] bg-[#F8FAFC] max-h-44 overflow-y-auto">
              <div className="px-4 py-2 border-b border-[#E2E8F0] bg-white sticky top-0 flex items-center justify-between text-xs font-semibold text-[#0F172A]">
                <span>File Findings ({fileFindings.length})</span>
              </div>
              {fileFindings.length === 0 ? (
                <div className="px-4 py-3 text-xs text-[#16A34A] flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>No findings reported in {selectedPath}.</span>
                </div>
              ) : (
                <div className="divide-y divide-[#E2E8F0]">
                  {fileFindings.map((f) => (
                    <div
                      key={f.id}
                      className="px-4 py-2 bg-white hover:bg-[#F8FAFC] flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <AlertCircle className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />
                        <SeverityBadge severity={f.severity} size="sm" />
                        <button
                          type="button"
                          onClick={() => {
                            if (f.line_number) setActiveLine(f.line_number);
                          }}
                          className="font-medium text-[#0F172A] hover:text-[#2563EB] truncate text-left cursor-pointer"
                        >
                          {f.title}
                        </button>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {f.line_number && (
                          <button
                            type="button"
                            onClick={() => setActiveLine(f.line_number || null)}
                            className="font-mono text-[11px] text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                          >
                            Line {f.line_number}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onInspectFinding(f)}
                          className="text-[11px] font-medium text-[#2563EB] hover:underline cursor-pointer"
                        >
                          Inspect
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
