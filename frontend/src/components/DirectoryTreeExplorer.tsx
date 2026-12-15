import React, { useState, useEffect, useRef } from 'react';
import {
  Folder,
  FolderOpen,
  FileCode,
  FileText,
  FileJson,
  ChevronRight,
  ChevronDown,
  Search,
  Copy,
  Check,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  AlertTriangle,
  PanelLeftClose,
  PanelLeftOpen,
  ZoomIn,
  ZoomOut,
  X,
  ChevronsUpDown,
  Terminal,
} from 'lucide-react';
import { ApiService } from '../services/api';
import type { ScanDirectoryInfo, FileNode, Finding, AiReviewSummary, AiReviewItem } from '../types';
import { SeverityBadge } from './SeverityBadge';

interface Props {
  scanId: string;
  directoryInfo: ScanDirectoryInfo | null;
  findings: Finding[];
  aiReviews: AiReviewSummary | null;
}

const getFileAccentClass = (filename: string): string => {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.py')) return 'text-sky-400';
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'text-blue-400';
  if (lower.endsWith('.js') || lower.endsWith('.jsx')) return 'text-amber-400';
  if (lower.endsWith('.json')) return 'text-emerald-400';
  if (lower.endsWith('.html') || lower.endsWith('.css')) return 'text-pink-400';
  if (lower.endsWith('.md')) return 'text-slate-300';
  return 'text-slate-400';
};

const renderFileIcon = (filename: string, isSelected: boolean) => {
  const lower = filename.toLowerCase();
  const colorClass = isSelected ? 'text-white' : getFileAccentClass(filename);
  if (lower.endsWith('.json')) return <FileJson className={`w-4 h-4 shrink-0 ${colorClass}`} />;
  if (lower.endsWith('.md') || lower.endsWith('.txt')) return <FileText className={`w-4 h-4 shrink-0 ${colorClass}`} />;
  return <FileCode className={`w-4 h-4 shrink-0 ${colorClass}`} />;
};

export const DirectoryTreeExplorer: React.FC<Props> = ({
  scanId,
  directoryInfo,
  findings,
  aiReviews,
}) => {
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [searchFilter, setSearchFilter] = useState('');
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [isExplorerOpen, setIsExplorerOpen] = useState(true);
  const [isProblemsOpen, setIsProblemsOpen] = useState(true);
  const [codeFontSize, setCodeFontSize] = useState<number>(14);
  const [activeLine, setActiveLine] = useState<number | null>(null);

  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileLines, setFileLines] = useState<number>(0);
  const [loadingContent, setLoadingContent] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedPatchId, setCopiedPatchId] = useState<string | null>(null);

  const lineRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const openFile = (filePath: string) => {
    setSelectedFilePath(filePath);
    setActiveLine(null);
    setOpenTabs((prev) => (prev.includes(filePath) ? prev : [...prev, filePath]));
  };

  const closeTab = (e: React.MouseEvent, filePath: string) => {
    e.stopPropagation();
    setOpenTabs((prev) => {
      const remaining = prev.filter((p) => p !== filePath);
      if (selectedFilePath === filePath) {
        setSelectedFilePath(remaining.length > 0 ? remaining[remaining.length - 1] : null);
      }
      return remaining;
    });
  };

  // Auto-select first file with vulnerabilities or first file available
  useEffect(() => {
    if (directoryInfo?.files && directoryInfo.files.length > 0 && !selectedFilePath && openTabs.length === 0) {
      const vulnFile = directoryInfo.files.find((f) => f.findings_count > 0);
      const initial = vulnFile || directoryInfo.files[0];
      openFile(initial.path);
    }
  }, [directoryInfo, selectedFilePath, openTabs.length]);

  // Load content when selected file changes
  useEffect(() => {
    if (!selectedFilePath || !scanId) {
      setFileContent(null);
      setFileLines(0);
      return;
    }

    let isMounted = true;
    setLoadingContent(true);
    ApiService.getScanFileContent(scanId, selectedFilePath)
      .then((res) => {
        if (isMounted) {
          setFileContent(res.content || '');
          setFileLines(res.lines || 0);
        }
      })
      .catch(() => {
        if (isMounted) {
          setFileContent(null);
          setFileLines(0);
        }
      })
      .finally(() => {
        if (isMounted) setLoadingContent(false);
      });

    return () => {
      isMounted = false;
    };
  }, [selectedFilePath, scanId]);

  const jumpToLine = (lineNumber?: number) => {
    if (!lineNumber) return;
    setActiveLine(lineNumber);
    const el = lineRefs.current[lineNumber];
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  };

  const formatBytes = (bytes: number) => {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  const toggleFolder = (path: string) => {
    setExpandedFolders((prev) => ({
      ...prev,
      [path]: prev[path] === false ? true : false,
    }));
  };

  const setAllFoldersExpanded = (expand: boolean) => {
    if (!directoryInfo?.tree) return;
    const next: Record<string, boolean> = {};
    const walk = (node: FileNode) => {
      if (node.type === 'directory') {
        next[node.path] = expand;
        node.children?.forEach(walk);
      }
    };
    walk(directoryInfo.tree);
    setExpandedFolders(next);
  };

  const handleCopyPath = (path: string) => {
    navigator.clipboard.writeText(path);
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 2000);
  };

  const handleCopyCode = (code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  const handleCopyPatch = (patchId: string, patchText: string) => {
    navigator.clipboard.writeText(patchText);
    setCopiedPatchId(patchId);
    setTimeout(() => setCopiedPatchId(null), 2000);
  };

  // Findings for the selected file
  const selectedFileFindings = findings.filter((f) => {
    if (!selectedFilePath || !f.file_path) return false;
    const cleanP = f.file_path.replace(/\\/g, '/').replace(/^\//, '');
    const cleanSel = selectedFilePath.replace(/\\/g, '/').replace(/^\//, '');
    return cleanP === cleanSel || cleanP.endsWith(cleanSel) || cleanSel.endsWith(cleanP);
  });

  const getReviewForFinding = (finding: Finding): AiReviewItem | undefined => {
    if (!aiReviews?.recommendations) return undefined;
    return aiReviews.recommendations.find(
      (r) =>
        r.linked_finding_id === finding.id ||
        Boolean(finding.file_path && r.file_path && r.file_path.includes(finding.file_path))
    );
  };

  const filteredFiles = (directoryInfo?.files || []).filter((f) =>
    searchFilter ? f.path.toLowerCase().includes(searchFilter.toLowerCase()) : true
  );

  // Recursive IDE Tree Node Renderer
  const renderTreeNode = (node: FileNode, depth = 0): React.ReactNode => {
    const isExpanded = expandedFolders[node.path] !== false;

    if (node.type === 'directory') {
      return (
        <div key={`dir-${node.path || node.name}`} className="select-none">
          <div
            onClick={() => toggleFolder(node.path)}
            className="flex items-center gap-1.5 py-1.5 pr-2 rounded-md hover:bg-slate-800/80 cursor-pointer text-[13px] font-medium text-slate-300 transition-colors"
            style={{ paddingLeft: `${Math.max(8, depth * 14)}px` }}
          >
            {isExpanded ? (
              <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
            )}
            {isExpanded ? (
              <FolderOpen className="w-4 h-4 text-amber-400 shrink-0" />
            ) : (
              <Folder className="w-4 h-4 text-amber-400 shrink-0" />
            )}
            <span className="truncate flex-1 font-mono text-[12.5px]">{node.name}</span>
            {node.findings_count > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-red-500/20 text-red-300 border border-red-500/30 shrink-0">
                {node.findings_count}
              </span>
            )}
          </div>
          {isExpanded && node.children && (
            <div className="border-l border-slate-800 ml-3.5">
              {node.children.map((child) => renderTreeNode(child, depth + 1))}
            </div>
          )}
        </div>
      );
    }

    const isSelected = selectedFilePath === node.path;
    return (
      <div
        key={`file-${node.path}`}
        onClick={() => openFile(node.path)}
        className={`flex items-center gap-2 py-1.5 pr-2 rounded-md cursor-pointer text-[13px] transition-colors my-0.5 ${
          isSelected
            ? 'bg-blue-600/90 text-white font-semibold border-l-2 border-cyan-300'
            : 'hover:bg-slate-800/70 text-slate-300 font-normal'
        }`}
        style={{ paddingLeft: `${Math.max(10, depth * 14 + 12)}px` }}
      >
        {renderFileIcon(node.name, isSelected)}
        <span className="truncate flex-1 font-mono text-[12.5px]">{node.name}</span>
        {node.findings_count > 0 && (
          <span
            className={`px-1.5 py-0.5 text-[10px] font-bold rounded-full shrink-0 ${
              isSelected
                ? 'bg-white text-red-600'
                : 'bg-red-500/20 text-red-300 border border-red-500/30'
            }`}
          >
            {node.findings_count}
          </span>
        )}
      </div>
    );
  };

  const selectedFileMeta = directoryInfo?.files?.find((f) => f.path === selectedFilePath);
  const breadcrumbParts = selectedFilePath ? selectedFilePath.split('/') : [];

  return (
    <div className="rounded-2xl border border-slate-800 bg-[#0B1120] text-slate-200 overflow-hidden shadow-lg">
      {/* Top Antigravity IDE Workbench Header */}
      <div className="px-4 py-2.5 bg-[#0F172A] border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setIsExplorerOpen((prev) => !prev)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
            title={isExplorerOpen ? 'Close Explorer Sidebar' : 'Open Explorer Sidebar'}
          >
            {isExplorerOpen ? (
              <PanelLeftClose className="w-4 h-4 text-blue-400" />
            ) : (
              <PanelLeftOpen className="w-4 h-4 text-blue-400" />
            )}
            <span>{isExplorerOpen ? 'Hide Explorer' : 'Open Explorer'}</span>
          </button>

          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-400">
            <span className="font-bold text-slate-200">{directoryInfo?.project_name || 'Workspace'}</span>
            <span>&bull;</span>
            <span>{directoryInfo?.total_files || 0} Files</span>
            <span>&bull;</span>
            <span>{directoryInfo?.total_directories || 1} Folders</span>
            <span>&bull;</span>
            <span>{formatBytes(directoryInfo?.total_size_bytes || 0)}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Code Zoom Controls */}
          <div className="flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 border border-slate-700">
            <button
              type="button"
              onClick={() => setCodeFontSize((s) => Math.max(11, s - 1))}
              className="p-1 rounded hover:bg-slate-800 text-slate-300 cursor-pointer"
              title="Zoom out code"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setCodeFontSize(14)}
              className="px-1.5 text-xs font-mono font-bold text-slate-200 hover:text-blue-400 cursor-pointer"
              title="Reset code font size"
            >
              {Math.round((codeFontSize / 14) * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setCodeFontSize((s) => Math.min(22, s + 1))}
              className="p-1 rounded hover:bg-slate-800 text-slate-300 cursor-pointer"
              title="Zoom in code"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsProblemsOpen((prev) => !prev)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
              isProblemsOpen
                ? 'bg-slate-800 border-slate-700 text-slate-100'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Terminal className="w-3.5 h-3.5 text-amber-400" />
            <span>Problems ({selectedFileFindings.length})</span>
          </button>
        </div>
      </div>

      {/* Main Split-Pane Antigravity IDE Area */}
      <div className="flex min-h-[580px] max-h-[780px]">
        {/* Left Pane: Collapsible Project Explorer */}
        <aside
          className={`bg-[#0D1322] flex flex-col transition-all duration-200 overflow-hidden shrink-0 ${
            isExplorerOpen ? 'w-72 md:w-80 border-r border-slate-800' : 'w-0 border-r-0'
          }`}
        >
          <div className="px-3 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2 min-w-[18rem]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Explorer
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setAllFoldersExpanded(true)}
                className="px-1.5 py-0.5 text-[11px] text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded cursor-pointer"
                title="Expand all folders"
              >
                Expand
              </button>
              <button
                type="button"
                onClick={() => setAllFoldersExpanded(false)}
                className="p-1 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded cursor-pointer"
                title="Collapse all folders"
              >
                <ChevronsUpDown className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Search input */}
          <div className="p-2.5 border-b border-slate-800/80 min-w-[18rem]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder="Filter files in repo..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-900 border border-slate-700/80 rounded-lg text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          </div>

          {/* Tree list */}
          <div className="overflow-y-auto flex-1 p-2 space-y-0.5 min-w-[18rem]">
            {searchFilter ? (
              filteredFiles.length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-500">
                  No files match &quot;{searchFilter}&quot;
                </div>
              ) : (
                filteredFiles.map((file) => {
                  const isSelected = selectedFilePath === file.path;
                  return (
                    <div
                      key={file.path}
                      onClick={() => openFile(file.path)}
                      className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md cursor-pointer text-[12.5px] transition-colors ${
                        isSelected
                          ? 'bg-blue-600/90 text-white font-semibold'
                          : 'hover:bg-slate-800/70 text-slate-300'
                      }`}
                    >
                      {renderFileIcon(file.name, isSelected)}
                      <span className="truncate flex-1 font-mono">{file.path}</span>
                      {file.findings_count > 0 && (
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-bold rounded-full shrink-0 ${
                            isSelected ? 'bg-white text-red-600' : 'bg-red-500/20 text-red-300'
                          }`}
                        >
                          {file.findings_count}
                        </span>
                      )}
                    </div>
                  );
                })
              )
            ) : directoryInfo?.tree ? (
              renderTreeNode(directoryInfo.tree)
            ) : (
              <div className="text-center py-8 text-xs text-slate-500">
                No files found in workspace directory.
              </div>
            )}
          </div>
        </aside>

        {/* Right Pane: Open Tabs + Breadcrumb + Code Editor + Collapsible Problems Drawer */}
        <div className="flex-1 flex flex-col min-w-0 bg-[#0B1120]">
          {/* Open File Tabs */}
          {openTabs.length > 0 && (
            <div className="flex items-center bg-[#0F172A] border-b border-slate-800 overflow-x-auto">
              {openTabs.map((tabPath) => {
                const name = tabPath.split('/').pop() || tabPath;
                const isActive = selectedFilePath === tabPath;
                const meta = directoryInfo?.files?.find((f) => f.path === tabPath);
                return (
                  <div
                    key={tabPath}
                    onClick={() => setSelectedFilePath(tabPath)}
                    className={`group flex items-center gap-2 px-3.5 py-2 border-r border-slate-800 cursor-pointer text-xs font-mono shrink-0 transition-colors ${
                      isActive
                        ? 'bg-[#0B1120] text-white border-t-2 border-t-blue-500 font-semibold'
                        : 'bg-[#0F172A] text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                    }`}
                  >
                    {renderFileIcon(name, isActive)}
                    <span>{name}</span>
                    {meta && meta.findings_count > 0 && (
                      <span className="w-2 h-2 rounded-full bg-red-400 shrink-0" />
                    )}
                    <button
                      type="button"
                      onClick={(e) => closeTab(e, tabPath)}
                      className="p-0.5 rounded hover:bg-slate-700 text-slate-500 hover:text-white cursor-pointer"
                      aria-label={`Close ${name}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {selectedFilePath ? (
            <>
              {/* Breadcrumb & File Actions Bar */}
              <div className="px-4 py-2 bg-[#0D1322] border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-mono text-slate-400 min-w-0 overflow-x-auto">
                  {breadcrumbParts.map((part, idx) => (
                    <React.Fragment key={idx}>
                      {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />}
                      <span
                        className={
                          idx === breadcrumbParts.length - 1
                            ? 'text-slate-100 font-bold'
                            : 'text-slate-400'
                        }
                      >
                        {part}
                      </span>
                    </React.Fragment>
                  ))}
                  <span className="ml-2 text-[11px] text-slate-500">
                    ({fileLines || selectedFileMeta?.lines || 0} lines &bull; {formatBytes(selectedFileMeta?.size || 0)})
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                      selectedFileFindings.length > 0
                        ? 'bg-red-500/20 text-red-300 border border-red-500/30'
                        : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                    }`}
                  >
                    {selectedFileFindings.length > 0 ? (
                      <>
                        <ShieldAlert className="w-3 h-3" />
                        <span>{selectedFileFindings.length} Issue{selectedFileFindings.length === 1 ? '' : 's'}</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="w-3 h-3" />
                        <span>Clean</span>
                      </>
                    )}
                  </span>

                  <button
                    type="button"
                    onClick={() => handleCopyPath(selectedFilePath)}
                    className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    {copiedPath ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedPath ? 'Copied' : 'Path'}</span>
                  </button>

                  {fileContent && (
                    <button
                      type="button"
                      onClick={() => handleCopyCode(fileContent)}
                      className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      {copiedCode ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedCode ? 'Copied' : 'Code'}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Code Viewer */}
              <div
                className="flex-1 overflow-auto bg-[#0B1120] font-mono leading-relaxed text-slate-200 p-3"
                style={{ fontSize: `${codeFontSize}px` }}
              >
                {loadingContent ? (
                  <div className="text-center py-16 text-slate-500 text-sm">Loading file content...</div>
                ) : fileContent ? (
                  <div className="table w-full">
                    {fileContent.split('\n').map((line, idx) => {
                      const lineNum = idx + 1;
                      const hasFindingOnLine = selectedFileFindings.some(
                        (f) => f.line_number === lineNum
                      );
                      const isFocused = activeLine === lineNum;
                      return (
                        <div
                          key={lineNum}
                          ref={(el) => {
                            lineRefs.current[lineNum] = el;
                          }}
                          className={`table-row transition-colors ${
                            isFocused
                              ? 'bg-amber-500/20 text-amber-100'
                              : hasFindingOnLine
                              ? 'bg-red-500/15 text-red-100'
                              : 'hover:bg-slate-800/40'
                          }`}
                        >
                          <span
                            className={`table-cell select-none pr-4 pl-2 text-right w-12 shrink-0 border-r border-slate-800/80 ${
                              hasFindingOnLine ? 'text-red-400 font-bold' : 'text-slate-600'
                            }`}
                          >
                            {hasFindingOnLine ? '● ' : ''}
                            {lineNum}
                          </span>
                          <span className="table-cell whitespace-pre pl-4">{line || ' '}</span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-center py-16 text-slate-500 text-sm">
                    File content preview is unavailable or binary format.
                  </div>
                )}
              </div>

              {/* Bottom Collapsible Problems & AI Fixes Drawer */}
              {isProblemsOpen && (
                <div className="border-t border-slate-800 bg-[#0F172A] max-h-64 overflow-y-auto">
                  <div className="px-4 py-2 border-b border-slate-800 flex items-center justify-between sticky top-0 bg-[#0F172A] z-10">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                      <span>Problems &amp; AI Remediation ({selectedFileFindings.length})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsProblemsOpen(false)}
                      className="text-slate-400 hover:text-white p-1 rounded hover:bg-slate-800 cursor-pointer"
                      title="Close Problems panel"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {selectedFileFindings.length === 0 ? (
                    <div className="p-4 text-xs text-emerald-400 flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4" />
                      <span>No security or code quality problems reported in {selectedFilePath}.</span>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-800/80">
                      {selectedFileFindings.map((finding) => {
                        const review = getReviewForFinding(finding);
                        const suggestedPatch =
                          review?.patch?.suggested_code ||
                          review?.patch?.diff_unified ||
                          finding.suggested_fix;

                        return (
                          <div key={finding.id} className="p-3.5 hover:bg-slate-900/50 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 flex-wrap">
                                <SeverityBadge severity={finding.severity} />
                                <span className="text-xs font-mono font-semibold text-blue-300">
                                  {finding.rule_id}
                                </span>
                                <span className="text-xs font-bold text-slate-100">
                                  {finding.title}
                                </span>
                              </div>

                              {finding.line_number && (
                                <button
                                  type="button"
                                  onClick={() => jumpToLine(finding.line_number)}
                                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-blue-600 text-xs font-mono text-slate-300 hover:text-white transition-colors cursor-pointer"
                                >
                                  Go to Line {finding.line_number}
                                </button>
                              )}
                            </div>

                            <p className="text-xs text-slate-400 leading-relaxed">
                              {finding.description}
                            </p>

                            {suggestedPatch && (
                              <div className="p-2.5 rounded-xl bg-slate-950 border border-purple-500/30 space-y-1.5">
                                <div className="flex items-center justify-between">
                                  <span className="text-[11px] font-bold text-purple-300 flex items-center gap-1.5">
                                    <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                                    <span>AI Suggested Fix</span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleCopyPatch(finding.id, suggestedPatch)}
                                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-purple-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                                  >
                                    {copiedPatchId === finding.id ? (
                                      <Check className="w-3 h-3 text-emerald-400" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                    <span>{copiedPatchId === finding.id ? 'Copied!' : 'Copy Fix'}</span>
                                  </button>
                                </div>
                                <pre className="text-xs font-mono text-emerald-300 overflow-x-auto leading-relaxed">
                                  <code>{suggestedPatch}</code>
                                </pre>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center p-12 text-slate-500 text-sm">
              Select a file from the Explorer to inspect its source code, findings, and AI patches.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
