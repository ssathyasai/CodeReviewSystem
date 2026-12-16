import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiService } from '../../services/api';
import type {
  AiReviewItem,
  FileItem,
  Finding,
  FindingStatus,
  ScanDirectoryInfo,
} from '../../types';
import {
  getFindingModule,
  getSastSubgroup,
  normalizeWorkspacePath,
  SEVERITY_ORDER,
} from '../../utils/findingHelpers';
import { IdeWorkspaceShell } from './IdeWorkspaceShell';
import { FileExplorer } from './FileExplorer';
import { SourceCodeEditor } from './SourceCodeEditor';
import { IssueDetailsPanel } from './IssueDetailsPanel';
import { ProblemsPanel } from './ProblemsPanel';

export interface FileContentCacheEntry {
  content: string | null;
  isBinary: boolean;
  skipReason?: string;
}

interface Props {
  mode: 'code-review' | 'sast';
  scanId: string;
  directoryInfo: ScanDirectoryInfo | null;
  findings: Finding[];
  aiReviews: AiReviewItem[];
  selectedFilePath: string;
  selectedFindingId: string | null;
  openTabs: string[];
  onSelectFile: (path: string) => void;
  onSelectFindingId: (findingId: string | null) => void;
  onCloseTab: (path: string) => void;
  fileContentCache: Record<string, FileContentCacheEntry>;
  onCacheFileContent: (path: string, entry: FileContentCacheEntry) => void;
  scrollPositionsRef: React.MutableRefObject<Record<string, number>>;
  onApproveAndApply: (finding: Finding, rec?: AiReviewItem | null) => Promise<void>;
  onUpdateStatus: (findingId: string, status: FindingStatus) => Promise<void>;
  onSubmitFeedback: (findingId: string, reason: string) => Promise<void>;
  onRevalidate: (recId: string) => Promise<void>;
}

type SastSubFilter = 'ALL' | 'Secret Detection' | 'Dependency Analysis' | 'Security Rules';

export const CodeReviewWorkspace: React.FC<Props> = ({
  mode,
  scanId,
  directoryInfo,
  findings,
  aiReviews,
  selectedFilePath,
  selectedFindingId,
  openTabs,
  onSelectFile,
  onSelectFindingId,
  onCloseTab,
  fileContentCache,
  onCacheFileContent,
  scrollPositionsRef,
  onApproveAndApply,
  onUpdateStatus,
  onSubmitFeedback,
  onRevalidate,
}) => {
  const [sastFilter, setSastFilter] = useState<SastSubFilter>('ALL');
  const [diffMode, setDiffMode] = useState(false);
  const [problemsCollapsed, setProblemsCollapsed] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);

  // Track explicit user selection of a zero-finding file so auto-selection does not override it
  const manualCleanFileRef = useRef(false);

  useEffect(() => {
    manualCleanFileRef.current = false;
  }, [scanId, mode]);

  // Scoped findings for this module sorted by severity
  const moduleFindings = useMemo(() => {
    if (mode === 'code-review') {
      return findings.filter((f) => getFindingModule(f) === 'Code Quality');
    }
    const sastOnly = findings.filter((f) => getFindingModule(f) === 'SAST');
    if (sastFilter === 'ALL') return sastOnly;
    return sastOnly.filter((f) => getSastSubgroup(f) === sastFilter);
  }, [findings, mode, sastFilter]);

  const sortedModuleFindings = useMemo(
    () =>
      [...moduleFindings].sort(
        (a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9)
      ),
    [moduleFindings]
  );

  // Live Finding derived directly from selectedFindingId so reloads/updates never go stale
  const selectedFinding = useMemo(() => {
    if (!selectedFindingId) return null;
    return sortedModuleFindings.find((f) => f.id === selectedFindingId) || null;
  }, [sortedModuleFindings, selectedFindingId]);

  // Guaranteed single-source-of-truth automatic selection & recovery across async loads / module switches
  useEffect(() => {
    const normSelectedFile = normalizeWorkspacePath(selectedFilePath);

    if (sortedModuleFindings.length === 0) {
      if (!normSelectedFile && directoryInfo?.files?.length) {
        const firstText = directoryInfo.files.find((f) => !f.is_binary) || directoryInfo.files[0];
        if (firstText) onSelectFile(normalizeWorkspacePath(firstText.path));
      }
      return;
    }

    // If user explicitly opened a zero-finding file and it's still loaded, respect it unless editor lost selection
    if (manualCleanFileRef.current && normSelectedFile) {
      return;
    }

    // Case 1: Selected finding exists -> make sure its file is loaded in the center editor!
    if (selectedFinding) {
      const targetFile = normalizeWorkspacePath(selectedFinding.file_path);
      if (targetFile && normSelectedFile !== targetFile) {
        onSelectFile(targetFile);
      } else if (!targetFile && !normSelectedFile && directoryInfo?.files?.length) {
        const firstText = directoryInfo.files.find((f) => !f.is_binary) || directoryInfo.files[0];
        if (firstText) onSelectFile(normalizeWorkspacePath(firstText.path));
      }
      return;
    }

    // Case 2: No active finding selected (initial mount, async load, or filter change)
    // Prefer highest-priority finding in the currently open file if one matches, else top global finding with a file
    const inCurrentFile = normSelectedFile
      ? sortedModuleFindings.find((f) => normalizeWorkspacePath(f.file_path) === normSelectedFile)
      : undefined;
    const candidate =
      inCurrentFile ||
      sortedModuleFindings.find((f) => Boolean(normalizeWorkspacePath(f.file_path))) ||
      sortedModuleFindings[0];

    if (candidate) {
      onSelectFindingId(candidate.id);
      const candidateFile = normalizeWorkspacePath(candidate.file_path);
      if (candidateFile && candidateFile !== normSelectedFile) {
        onSelectFile(candidateFile);
      } else if (!candidateFile && !normSelectedFile && directoryInfo?.files?.length) {
        const firstText = directoryInfo.files.find((f) => !f.is_binary) || directoryInfo.files[0];
        if (firstText) onSelectFile(normalizeWorkspacePath(firstText.path));
      }
    }
  }, [
    scanId,
    mode,
    selectedFinding,
    selectedFilePath,
    sortedModuleFindings,
    directoryInfo,
    onSelectFile,
    onSelectFindingId,
  ]);

  const selectedFileMeta: FileItem | undefined = useMemo(
    () =>
      directoryInfo?.files?.find(
        (f) => normalizeWorkspacePath(f.path) === normalizeWorkspacePath(selectedFilePath)
      ),
    [directoryInfo, selectedFilePath]
  );

  // Fetch file content into shared cache whenever selectedFilePath changes
  useEffect(() => {
    const norm = normalizeWorkspacePath(selectedFilePath);
    if (!norm) return;
    if (fileContentCache[norm]) return;
    if (selectedFileMeta?.is_binary) {
      onCacheFileContent(norm, {
        content: null,
        isBinary: true,
        skipReason: selectedFileMeta.skip_reason || 'binary_or_media_extension',
      });
      return;
    }

    let cancelled = false;
    setLoadingFile(true);
    ApiService.getScanFileContent(scanId, norm)
      .then((res) => {
        if (cancelled) return;
        onCacheFileContent(norm, {
          content: res.is_binary ? null : res.content ?? null,
          isBinary: Boolean(res.is_binary),
          skipReason: res.skip_reason || selectedFileMeta?.skip_reason,
        });
      })
      .catch(() => {
        if (!cancelled) {
          onCacheFileContent(norm, {
            content: null,
            isBinary: false,
            skipReason: selectedFileMeta?.skip_reason,
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingFile(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scanId, selectedFilePath, selectedFileMeta, fileContentCache, onCacheFileContent]);

  const findingsInSelectedFile = useMemo(() => {
    const norm = normalizeWorkspacePath(selectedFilePath);
    if (!norm) return [];
    return sortedModuleFindings.filter((f) => normalizeWorkspacePath(f.file_path) === norm);
  }, [sortedModuleFindings, selectedFilePath]);

  const handleSelectFileAndSync = useCallback(
    (path: string) => {
      const norm = normalizeWorkspacePath(path);
      onSelectFile(norm);
      setDiffMode(false);
      const firstInFile =
        sortedModuleFindings.find((f) => normalizeWorkspacePath(f.file_path) === norm) || null;
      if (firstInFile) {
        manualCleanFileRef.current = false;
        onSelectFindingId(firstInFile.id);
      } else {
        manualCleanFileRef.current = true;
        onSelectFindingId(null);
      }
    },
    [onSelectFile, onSelectFindingId, sortedModuleFindings]
  );

  const handleSelectFindingAndSync = useCallback(
    (finding: Finding) => {
      manualCleanFileRef.current = false;
      onSelectFindingId(finding.id);
      setDiffMode(false);
      const fp = normalizeWorkspacePath(finding.file_path);
      if (fp) {
        onSelectFile(fp);
      }
    },
    [onSelectFile, onSelectFindingId]
  );

  const linkedReview = useMemo(() => {
    if (!selectedFinding) return null;
    return aiReviews.find((r) => r.linked_finding_id === selectedFinding.id) || null;
  }, [aiReviews, selectedFinding]);

  const currentCached = fileContentCache[normalizeWorkspacePath(selectedFilePath)];

  const sastToolbar =
    mode === 'sast' ? (
      <div className="flex items-center gap-1 flex-wrap text-xs">
        {(
          [
            ['ALL', 'All Security Findings'],
            ['Secret Detection', 'Secret Detection'],
            ['Dependency Analysis', 'Dependency Analysis'],
            ['Security Rules', 'Security Rules'],
          ] as Array<[SastSubFilter, string]>
        ).map(([val, label]) => (
          <button
            key={val}
            type="button"
            onClick={() => setSastFilter(val)}
            className={`px-2 py-0.5 rounded border cursor-pointer ${
              sastFilter === val
                ? 'bg-blue-50 border-[#2563EB] text-[#2563EB] font-semibold'
                : 'bg-white border-[#E2E8F0] text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    ) : null;

  return (
    <IdeWorkspaceShell
      leftTitle="Explorer"
      rightTitle={mode === 'sast' ? 'Security Details' : 'AI Review'}
      topToolbar={sastToolbar}
      leftOpen={leftOpen}
      rightOpen={rightOpen}
      onToggleLeft={() => setLeftOpen((o) => !o)}
      onToggleRight={() => setRightOpen((o) => !o)}
      leftPanel={
        <FileExplorer
          tree={directoryInfo?.tree || null}
          findings={sortedModuleFindings}
          selectedFilePath={selectedFilePath}
          onSelectFile={handleSelectFileAndSync}
          onCollapseExplorer={() => setLeftOpen(false)}
          emptyMessage={
            mode === 'sast'
              ? 'No files contain static security findings under this filter.'
              : 'No files available in workspace.'
          }
        />
      }
      centerPanel={
        <SourceCodeEditor
          filePath={selectedFilePath}
          openTabs={openTabs}
          fileMeta={selectedFileMeta}
          content={currentCached?.content ?? null}
          isBinary={currentCached?.isBinary}
          skipReason={currentCached?.skipReason}
          loading={loadingFile && !currentCached}
          findingsInFile={findingsInSelectedFile}
          selectedFinding={selectedFinding}
          linkedReview={linkedReview}
          diffMode={diffMode}
          onToggleDiffMode={setDiffMode}
          onSelectTab={handleSelectFileAndSync}
          onCloseTab={onCloseTab}
          onSelectFinding={handleSelectFindingAndSync}
          scrollPositionsRef={scrollPositionsRef}
        />
      }
      rightPanel={
        <IssueDetailsPanel
          mode={mode}
          selectedFilePath={selectedFilePath}
          fileMeta={selectedFileMeta}
          findingsInFile={findingsInSelectedFile}
          allModuleFindings={sortedModuleFindings}
          selectedFinding={selectedFinding}
          linkedReview={linkedReview}
          diffMode={diffMode}
          onToggleDiffMode={() => setDiffMode((d) => !d)}
          onSelectFinding={handleSelectFindingAndSync}
          onApproveAndApply={onApproveAndApply}
          onUpdateStatus={onUpdateStatus}
          onSubmitFeedback={onSubmitFeedback}
          onRevalidate={onRevalidate}
          onCollapsePanel={() => setRightOpen(false)}
        />
      }
      bottomPanel={
        <ProblemsPanel
          findings={sortedModuleFindings}
          selectedFindingId={selectedFinding?.id}
          collapsed={problemsCollapsed}
          onToggleCollapse={() => setProblemsCollapsed((c) => !c)}
          onSelectFinding={handleSelectFindingAndSync}
        />
      }
    />
  );
};
