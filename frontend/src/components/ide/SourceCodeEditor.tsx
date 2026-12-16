import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { DiffEditor, type OnMount } from '@monaco-editor/react';
import type * as monacoType from 'monaco-editor';
import {
  Copy,
  Check,
  Maximize2,
  Minimize2,
  Search,
  X,
  FileArchive,
  AlertTriangle,
  Columns2,
  Code2,
  FileCheck2,
  Minus,
  Plus,
} from 'lucide-react';
import type { AiReviewItem, FileItem, Finding } from '../../types';
import { ensureMonacoConfigured } from '../../utils/monacoSetup';
import { getMonacoLanguage } from '../../utils/findingHelpers';
import { StatusBadge } from '../StatusBadge';
import { SkeletonBox } from '../Skeleton';

ensureMonacoConfigured();

interface Props {
  filePath: string;
  openTabs: string[];
  fileMeta?: FileItem;
  content: string | null;
  isBinary?: boolean;
  skipReason?: string;
  loading?: boolean;
  findingsInFile: Finding[];
  selectedFinding: Finding | null;
  linkedReview?: AiReviewItem | null;
  diffMode: boolean;
  onToggleDiffMode: (enabled: boolean) => void;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onSelectFinding: (finding: Finding) => void;
  scrollPositionsRef: React.MutableRefObject<Record<string, number>>;
}

function buildFullPatchedSource(
  originalSource: string,
  review?: AiReviewItem | null
): string | null {
  const patch = review?.patch;
  if (!patch) return null;
  if (!patch.suggested_code && !patch.allow_deletion) return null;
  if (review?.validation_status === 'REJECTED' || review?.validation_status === 'MANUAL_REVIEW_REQUIRED') {
    return null;
  }

  const orig = (patch.original_code || '').trim();
  if (!orig) return null;
  if (patch.allow_deletion && !patch.suggested_code) {
    const lines = originalSource.split('\n');
    const idx = lines.findIndex((ln) => ln.trim() === orig);
    if (idx >= 0) {
      return [...lines.slice(0, idx), ...lines.slice(idx + 1)].join('\n');
    }
  }
  if (originalSource.includes(orig)) {
    return originalSource.replace(orig, patch.suggested_code);
  }
  const lines = originalSource.split('\n');
  const targetLine = Math.max(0, (patch.line_start || 1) - 1);
  if (lines[targetLine] !== undefined && lines[targetLine].includes(orig)) {
    lines[targetLine] = lines[targetLine].replace(orig, patch.suggested_code);
    return lines.join('\n');
  }
  return null;
}

export const SourceCodeEditor: React.FC<Props> = ({
  filePath,
  openTabs,
  fileMeta,
  content,
  isBinary = false,
  skipReason,
  loading = false,
  findingsInFile,
  selectedFinding,
  linkedReview,
  diffMode,
  onToggleDiffMode,
  onSelectTab,
  onCloseTab,
  onSelectFinding,
  scrollPositionsRef,
}) => {
  const editorRef = useRef<monacoType.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof monacoType | null>(null);
  const decorationsRef = useRef<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fontSize, setFontSize] = useState<number>(14);
  const [viewMode, setViewMode] = useState<'original' | 'modified' | 'diff'>('original');

  const monacoLang = useMemo(() => getMonacoLanguage(filePath), [filePath]);
  const patchedSource = useMemo(
    () => (content !== null ? buildFullPatchedSource(content, linkedReview) : null),
    [content, linkedReview]
  );
  const canShowPatchedViews = Boolean(patchedSource !== null && patchedSource !== content);

  // Sync external diffMode prop to internal 3-mode selector
  useEffect(() => {
    if (diffMode && canShowPatchedViews) {
      setViewMode('diff');
    } else if (!diffMode) {
      setViewMode((prev) => (prev === 'diff' ? 'original' : prev));
    }
  }, [diffMode, canShowPatchedViews]);

  // Reset to original if selected file/finding has no patched version
  useEffect(() => {
    if (!canShowPatchedViews && viewMode !== 'original') {
      setViewMode('original');
    }
  }, [canShowPatchedViews, viewMode]);

  const applyDecorationsAndScroll = useCallback(
    (editor: monacoType.editor.IStandaloneCodeEditor, monaco: typeof monacoType) => {
      if (content === null || viewMode !== 'original') return;
      const model = editor.getModel();
      if (!model) return;
      const lineCount = model.getLineCount();

      const newDecorations: monacoType.editor.IModelDeltaDecoration[] = [];
      for (const f of findingsInFile) {
        const ln = Math.min(Math.max(1, f.line_number || 1), lineCount);
        const lineText = model.getLineContent(ln) || '';
        const firstNonWs = Math.max(1, lineText.search(/\S/) + 1);
        const endCol = Math.max(firstNonWs + 1, lineText.length + 1);
        const sev = (f.severity || 'LOW').toLowerCase();
        const sevCls = ['critical', 'high', 'medium', 'low'].includes(sev) ? sev : 'low';
        const isActiveFinding = selectedFinding?.id === f.id;

        newDecorations.push({
          range: new monaco.Range(ln, firstNonWs, ln, endCol),
          options: {
            isWholeLine: true,
            className: `monaco-line-${sevCls}`,
            glyphMarginClassName: `monaco-glyph-${sevCls}`,
            overviewRuler: {
              color:
                sevCls === 'critical'
                  ? '#DC2626'
                  : sevCls === 'high'
                  ? '#EA580C'
                  : sevCls === 'medium'
                  ? '#D97706'
                  : '#2563EB',
              position: monaco.editor.OverviewRulerLane.Right,
            },
            hoverMessage: [
              { value: `**${f.severity}: ${f.title}**${isActiveFinding ? ' _(Selected)_' : ''}` },
              { value: `Rule: \`${f.rule_id}\` — ${f.description}` },
            ],
          },
        });
        newDecorations.push({
          range: new monaco.Range(ln, firstNonWs, ln, endCol),
          options: {
            inlineClassName: `monaco-inline-underline-${sevCls}`,
          },
        });
      }

      decorationsRef.current = editor.deltaDecorations(decorationsRef.current, newDecorations);

      if (selectedFinding?.line_number) {
        const ln = Math.min(Math.max(1, selectedFinding.line_number), lineCount);
        editor.revealLineInCenter(ln);
        editor.setPosition({ lineNumber: ln, column: 1 });
      } else if (filePath && scrollPositionsRef.current[filePath] !== undefined) {
        editor.setScrollTop(scrollPositionsRef.current[filePath]);
      }
    },
    [content, viewMode, findingsInFile, selectedFinding, filePath, scrollPositionsRef]
  );

  // Sync decorations & scroll when file, content, findings, or selectedFinding updates
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    applyDecorationsAndScroll(editor, monaco);
  }, [applyDecorationsAndScroll]);

  // Escape exits fullscreen
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  const findingsRef = useRef(findingsInFile);
  findingsRef.current = findingsInFile;
  const onSelectFindingRef = useRef(onSelectFinding);
  onSelectFindingRef.current = onSelectFinding;
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;

  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    // Immediately apply decorations & reveal selected line on initial editor mount
    applyDecorationsAndScroll(editor, monaco);

    editor.onDidScrollChange((e) => {
      if (filePathRef.current && e.scrollTopChanged) {
        scrollPositionsRef.current[filePathRef.current] = e.scrollTop;
      }
    });

    editor.onMouseDown((e) => {
      const clickedLine = e.target?.position?.lineNumber;
      if (!clickedLine) return;
      const hit = findingsRef.current.find((f) => f.line_number === clickedLine);
      if (hit) {
        onSelectFindingRef.current(hit);
      }
    });
  };

  const triggerFind = () => {
    editorRef.current?.getAction('actions.find')?.run();
  };

  const handleCopy = () => {
    const textToCopy = viewMode === 'modified' && patchedSource !== null ? patchedSource : content;
    if (!textToCopy) return;
    navigator.clipboard.writeText(textToCopy);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const switchView = (next: 'original' | 'modified' | 'diff') => {
    setViewMode(next);
    onToggleDiffMode(next === 'diff');
  };

  const containerCls = fullscreen
    ? 'fixed inset-0 z-50 bg-white flex flex-col'
    : 'h-full flex flex-col bg-white min-w-0';

  const breadcrumbParts = filePath ? filePath.split('/') : [];

  return (
    <div className={containerCls}>
      {/* Open File Tabs */}
      {openTabs.length > 0 && (
        <div className="flex items-center bg-[#F8FAFC] border-b border-[#E2E8F0] overflow-x-auto shrink-0">
          {openTabs.map((tabPath) => {
            const active = tabPath === filePath;
            const fileName = tabPath.split('/').pop() || tabPath;
            return (
              <div
                key={tabPath}
                className={`group flex items-center gap-1.5 px-3 py-1 border-r border-[#E2E8F0] text-[13px] cursor-pointer shrink-0 ${
                  active
                    ? 'bg-white text-[#0F172A] font-medium border-t-2 border-t-[#2563EB]'
                    : 'text-[#64748B] hover:bg-slate-100'
                }`}
                onClick={() => onSelectTab(tabPath)}
                title={tabPath}
              >
                <span className="font-mono text-[12.5px] truncate max-w-[150px]">{fileName}</span>
                {openTabs.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tabPath);
                    }}
                    className="p-0.5 rounded opacity-60 hover:opacity-100 hover:bg-slate-200 cursor-pointer"
                    aria-label={`Close ${fileName}`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Breadcrumbs & Compact Editor Toolbar */}
      <div className="px-3 py-1 bg-white border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 text-[13px] text-[#64748B] min-w-0 overflow-hidden">
          {breadcrumbParts.length > 0 ? (
            breadcrumbParts.map((part, idx) => (
              <React.Fragment key={`${part}-${idx}`}>
                {idx > 0 && <span>/</span>}
                <span
                  className={`truncate ${
                    idx === breadcrumbParts.length - 1 ? 'font-mono font-medium text-[#0F172A]' : ''
                  }`}
                >
                  {part}
                </span>
              </React.Fragment>
            ))
          ) : (
            <span>No file selected</span>
          )}
          {fileMeta?.analysis_status && (
            <span className="ml-2">
              <StatusBadge status={fileMeta.analysis_status} />
            </span>
          )}
          {viewMode === 'modified' && canShowPatchedViews && (
            <span className="ml-2 px-1.5 py-0.5 text-[11px] font-medium rounded bg-emerald-50 text-[#16A34A] border border-emerald-200">
              Modified Preview
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {canShowPatchedViews && (
            <div className="inline-flex rounded border border-[#E2E8F0] bg-[#F8FAFC] p-0.5 text-[12px]">
              <button
                type="button"
                onClick={() => switchView('original')}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer ${
                  viewMode === 'original' ? 'bg-white text-[#0F172A] font-medium shadow-2xs' : 'text-[#64748B]'
                }`}
              >
                <Code2 className="w-3 h-3" />
                <span>Original</span>
              </button>
              <button
                type="button"
                onClick={() => switchView('modified')}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer ${
                  viewMode === 'modified' ? 'bg-white text-[#16A34A] font-medium shadow-2xs' : 'text-[#64748B]'
                }`}
              >
                <FileCheck2 className="w-3 h-3" />
                <span>Modified</span>
              </button>
              <button
                type="button"
                onClick={() => switchView('diff')}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer ${
                  viewMode === 'diff' ? 'bg-white text-[#2563EB] font-medium shadow-2xs' : 'text-[#64748B]'
                }`}
              >
                <Columns2 className="w-3 h-3" />
                <span>Diff</span>
              </button>
            </div>
          )}

          {/* Adjustable Editor Font Size (Default 14px) */}
          <div
            className="inline-flex items-center border border-[#E2E8F0] rounded bg-[#F8FAFC] text-[11px] font-mono text-[#0F172A]"
            title="Adjust editor font size"
          >
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.max(11, s - 1))}
              className="px-1.5 py-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              aria-label="Decrease editor font size"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="px-1 select-none">{fontSize}px</span>
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.min(22, s + 1))}
              className="px-1.5 py-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              aria-label="Increase editor font size"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>

          {!isBinary && content !== null && viewMode !== 'diff' && (
            <button
              type="button"
              onClick={triggerFind}
              className="p-1.5 rounded border border-[#E2E8F0] text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
              title="Search in file (Ctrl+F)"
              aria-label="Search in file"
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          )}

          {content !== null && (
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E2E8F0] text-[12px] text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
              title="Copy source code"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#16A34A]" /> : <Copy className="w-3.5 h-3.5 text-[#64748B]" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setFullscreen((f) => !f)}
            className="p-1.5 rounded border border-[#E2E8F0] text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
            title={fullscreen ? 'Exit fullscreen' : 'Fullscreen editor'}
            aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen editor'}
          >
            {fullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Editor Surface */}
      <div className="flex-1 min-h-0 relative">
        {!filePath ? (
          <div className="h-full flex items-center justify-center text-[14px] text-[#64748B] p-6">
            Select a file from the explorer to inspect source code and findings.
          </div>
        ) : loading ? (
          <div className="p-4 space-y-2">
            <SkeletonBox className="h-4 w-1/3" />
            <SkeletonBox className="h-64 w-full" />
          </div>
        ) : isBinary ? (
          <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-2 bg-[#F8FAFC]">
            <FileArchive className="w-8 h-8 text-[#D97706]" />
            <p className="text-[14px] font-semibold text-[#0F172A]">Binary or Media File</p>
            <p className="text-[13px] text-[#64748B] max-w-md">
              Binary files are skipped from source code viewing (Reason:{' '}
              {(skipReason || 'binary_or_media_extension').replace(/_/g, ' ')}).
            </p>
          </div>
        ) : content === null ? (
          <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-2">
            <AlertTriangle className="w-7 h-7 text-[#D97706]" />
            <p className="text-[14px] font-medium text-[#0F172A]">Source preview unavailable</p>
            <p className="text-[13px] text-[#64748B]">
              {skipReason ? `Skipped: ${skipReason.replace(/_/g, ' ')}` : 'File could not be loaded from workspace.'}
            </p>
          </div>
        ) : viewMode === 'diff' && patchedSource !== null ? (
          <DiffEditor
            height="100%"
            language={monacoLang}
            original={content}
            modified={patchedSource}
            theme="vs"
            options={{
              readOnly: true,
              renderSideBySide: true,
              fontSize,
              fontFamily: "'JetBrains Mono', Consolas, monospace",
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              automaticLayout: true,
            }}
          />
        ) : viewMode === 'modified' && patchedSource !== null ? (
          <Editor
            height="100%"
            path={`${filePath}.modified`}
            language={monacoLang}
            value={patchedSource}
            theme="vs"
            options={{
              readOnly: true,
              domReadOnly: true,
              fontSize,
              fontFamily: "'JetBrains Mono', Consolas, monospace",
              lineNumbers: 'on',
              folding: true,
              glyphMargin: false,
              scrollBeyondLastLine: false,
              automaticLayout: true,
              wordWrap: 'off',
              minimap: { enabled: false },
              find: { addExtraSpaceOnTop: false },
            }}
          />
        ) : (
          <Editor
            height="100%"
            path={filePath}
            language={monacoLang}
            value={content}
            theme="vs"
            onMount={handleMount}
            options={{
              readOnly: true,
              domReadOnly: true,
              fontSize,
              fontFamily: "'JetBrains Mono', Consolas, monospace",
              lineNumbers: 'on',
              folding: true,
              glyphMargin: true,
              scrollBeyondLastLine: false,
              automaticLayout: true,
              renderLineHighlight: 'all',
              wordWrap: 'off',
              minimap: { enabled: false },
              find: { addExtraSpaceOnTop: false },
            }}
          />
        )}
      </div>
    </div>
  );
};
