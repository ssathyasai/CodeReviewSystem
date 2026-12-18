import React, { useEffect, useMemo, useState } from 'react';
import { ShieldCheck, FileCode2 } from 'lucide-react';
import { ApiService } from '../../services/api';
import type {
  AiReviewItem,
  Finding,
  FindingStatus,
  GovernanceAuditEvent,
  Scan,
  ScanDirectoryInfo,
} from '../../types';
import { getFindingModule } from '../../utils/findingHelpers';
import { IdeWorkspaceShell } from './IdeWorkspaceShell';
import { SourceCodeEditor } from './SourceCodeEditor';
import { IssueDetailsPanel } from './IssueDetailsPanel';
import { StatusBadge } from '../StatusBadge';
import type { FileContentCacheEntry } from './CodeReviewWorkspace';

interface Props {
  scan: Scan;
  directoryInfo: ScanDirectoryInfo | null;
  findings: Finding[];
  aiReviews: AiReviewItem[];
  selectedFilePath: string;
  openTabs: string[];
  onSelectFile: (path: string) => void;
  onCloseTab: (path: string) => void;
  fileContentCache: Record<string, FileContentCacheEntry>;
  onCacheFileContent: (path: string, entry: FileContentCacheEntry) => void;
  scrollPositionsRef: React.MutableRefObject<Record<string, number>>;
  onApproveAndApply: (finding: Finding, rec?: AiReviewItem | null) => Promise<void>;
  onUpdateStatus: (findingId: string, status: FindingStatus) => Promise<void>;
  onSubmitFeedback: (findingId: string, reason: string) => Promise<void>;
  onRevalidate: (recId: string) => Promise<void>;
}

function normalizePath(p?: string): string {
  return (p || '').replace(/\\/g, '/').replace(/^\//, '');
}

export const GovernanceWorkspace: React.FC<Props> = ({
  scan,
  directoryInfo,
  findings,
  aiReviews,
  selectedFilePath,
  openTabs,
  onSelectFile,
  onCloseTab,
  fileContentCache,
  onCacheFileContent,
  scrollPositionsRef,
  onApproveAndApply,
  onUpdateStatus,
  onSubmitFeedback,
  onRevalidate,
}) => {
  const [runtimeEvents, setRuntimeEvents] = useState<GovernanceAuditEvent[]>([]);
  const [selectedFinding, setSelectedFinding] = useState<Finding | null>(null);
  const [diffMode, setDiffMode] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [rightOpen, setRightOpen] = useState(true);

  const govFindings = useMemo(
    () => findings.filter((f) => getFindingModule(f) === 'LLM Governance'),
    [findings]
  );

  useEffect(() => {
    ApiService.listGovernanceAuditEvents()
      .then((res) => setRuntimeEvents(res.events || []))
      .catch(() => setRuntimeEvents([]));
  }, []);

  const govFiles = useMemo(() => {
    const map = new Map<string, { path: string; findings: Finding[]; categories: Set<string> }>();
    for (const f of govFindings) {
      const fp = normalizePath(f.file_path || 'unknown');
      const cur = map.get(fp) || { path: fp, findings: [], categories: new Set() };
      cur.findings.push(f);
      cur.categories.add(f.title.replace(/^LLM Governance:\s*/i, ''));
      map.set(fp, cur);
    }
    return Array.from(map.values());
  }, [govFindings]);

  const policyCategories = useMemo(
    () => Array.from(new Set(govFindings.map((f) => f.title.replace(/^LLM Governance:\s*/i, '')))),
    [govFindings]
  );

  useEffect(() => {
    if (govFindings.length > 0 && (!selectedFinding || !govFindings.some((f) => f.id === selectedFinding.id))) {
      const first = govFindings[0];
      setSelectedFinding(first);
      if (first.file_path) onSelectFile(normalizePath(first.file_path));
    }
  }, [govFindings, selectedFinding, onSelectFile]);

  // Fetch file content into shared cache
  useEffect(() => {
    const norm = normalizePath(selectedFilePath);
    if (!norm || fileContentCache[norm]) return;
    let cancelled = false;
    setLoadingFile(true);
    ApiService.getScanFileContent(scan.id, norm)
      .then((res) => {
        if (cancelled) return;
        onCacheFileContent(norm, {
          content: res.is_binary ? null : res.content ?? null,
          isBinary: Boolean(res.is_binary),
          skipReason: res.skip_reason,
        });
      })
      .catch(() => {
        if (!cancelled) onCacheFileContent(norm, { content: null, isBinary: false });
      })
      .finally(() => {
        if (!cancelled) setLoadingFile(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scan.id, selectedFilePath, fileContentCache, onCacheFileContent]);

  const modStatus = scan.module_governance?.status || 'SKIPPED';
  const govSummary = scan.governance_summary;
  const filesScanned =
    govSummary?.files_scanned ??
    scan.module_governance?.items_analyzed ??
    scan.summary?.file_coverage?.successfully_analyzed_files ??
    0;
  const integrationsCount = govSummary?.llm_integrations_detected ?? 0;
  const risksCount = govFindings.length;
  const detectedIntegrations = govSummary?.integrations || [];

  const statusHeading =
    modStatus === 'SKIPPED'
      ? 'LLM Governance Check Skipped'
      : risksCount > 0
      ? 'LLM Security Risks Detected'
      : integrationsCount > 0
      ? 'No LLM Security Risks Detected'
      : 'No LLM Integration Detected';

  if (modStatus === 'SKIPPED' || govFindings.length === 0) {
    return (
      <div className="flex-1 bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-7 max-w-xl w-full space-y-4">
          <div className="text-center space-y-2.5">
            <div className="flex items-center justify-center gap-2">
              <ShieldCheck className="w-6 h-6 text-[#64748B]" />
              <StatusBadge status={modStatus} size="sm" />
            </div>
            <h3 className="text-[15px] font-semibold text-[#0F172A]">{statusHeading}</h3>
            <p className="text-[13.5px] text-[#64748B] leading-relaxed">
              {modStatus === 'SKIPPED'
                ? scan.module_governance?.message || 'LLM Governance inspection was disabled in scan configuration.'
                : integrationsCount > 0
                ? 'LLM integrations were detected in the uploaded source code and analyzed across all configured governance rules with zero security risks.'
                : 'No LLM provider SDKs, API calls, or prompt templates were found in the scanned source files.'}
            </p>
          </div>

          {modStatus !== 'SKIPPED' && (
            <div className="grid grid-cols-3 gap-2.5 pt-2 border-t border-[#E2E8F0] text-center">
              <div className="p-2.5 rounded bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="text-[11px] uppercase tracking-wider text-[#64748B] font-semibold">Files Scanned</div>
                <div className="text-lg font-bold font-mono text-[#0F172A] mt-0.5">{filesScanned}</div>
              </div>
              <div className="p-2.5 rounded bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="text-[11px] uppercase tracking-wider text-[#64748B] font-semibold">LLM Integrations</div>
                <div className="text-lg font-bold font-mono text-[#0F172A] mt-0.5">{integrationsCount}</div>
              </div>
              <div className="p-2.5 rounded bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="text-[11px] uppercase tracking-wider text-[#64748B] font-semibold">Risks Identified</div>
                <div className="text-lg font-bold font-mono text-[#16A34A] mt-0.5">{risksCount}</div>
              </div>
            </div>
          )}

          {detectedIntegrations.length > 0 && (
            <div className="pt-2 border-t border-[#E2E8F0] space-y-1.5 text-left">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                Detected LLM Integrations
              </div>
              <div className="max-h-36 overflow-y-auto divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded">
                {detectedIntegrations.map((it, idx) => (
                  <div key={`${it.file_path}-${it.line_number}-${idx}`} className="px-3 py-1.5 text-xs flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0F172A]">{it.provider}</span>
                    <span className="font-mono text-[#64748B] truncate">
                      {it.file_path}:{it.line_number}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const currentCached = fileContentCache[normalizePath(selectedFilePath)];
  const findingsInFile = govFindings.filter((f) => normalizePath(f.file_path) === normalizePath(selectedFilePath));
  const selectedMeta = directoryInfo?.files?.find((f) => normalizePath(f.path) === normalizePath(selectedFilePath));
  const linkedReview = selectedFinding
    ? aiReviews.find((r) => r.linked_finding_id === selectedFinding.id) || null
    : null;

  return (
    <IdeWorkspaceShell
      leftTitle="AI Files & Policies"
      rightTitle="Governance Review"
      rightOpen={rightOpen}
      onToggleRight={() => setRightOpen((o) => !o)}
      leftPanel={
        <div className="h-full flex flex-col bg-[#F8FAFC] select-none overflow-y-auto">
          <div className="p-3 border-b border-[#E2E8F0] bg-white space-y-2">
            <div className="text-xs font-semibold text-[#0F172A]">{statusHeading}</div>
            <StatusBadge status={modStatus} />
            <div className="grid grid-cols-3 gap-1.5 pt-1 text-center text-[11px]">
              <div className="p-1.5 rounded bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="text-[#64748B]">Files</div>
                <div className="font-mono font-bold text-[#0F172A]">{filesScanned}</div>
              </div>
              <div className="p-1.5 rounded bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="text-[#64748B]">LLMs</div>
                <div className="font-mono font-bold text-[#0F172A]">{integrationsCount}</div>
              </div>
              <div className="p-1.5 rounded bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="text-[#64748B]">Risks</div>
                <div className="font-mono font-bold text-[#DC2626]">{risksCount}</div>
              </div>
            </div>
          </div>

          {detectedIntegrations.length > 0 && (
            <div className="p-3 border-b border-[#E2E8F0] space-y-1">
              <div className="text-xs font-semibold text-[#64748B]">
                Detected Integrations ({detectedIntegrations.length})
              </div>
              <div className="space-y-1">
                {detectedIntegrations.map((it, idx) => (
                  <div
                    key={`${it.provider}-${it.file_path}-${idx}`}
                    className="px-2 py-1 bg-white border border-[#E2E8F0] rounded text-[11.5px] flex items-center justify-between gap-1.5"
                    title={`${it.file_path}:${it.line_number}`}
                  >
                    <span className="font-medium text-[#0F172A] truncate">{it.provider}</span>
                    <span className="font-mono text-[#64748B] shrink-0">:{it.line_number}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="p-3 border-b border-[#E2E8F0] space-y-1.5">
            <div className="text-xs font-semibold text-[#64748B]">AI-Related Files ({govFiles.length})</div>
            <div className="space-y-1">
              {govFiles.map((gf) => {
                const active = normalizePath(selectedFilePath) === gf.path;
                return (
                  <button
                    key={gf.path}
                    type="button"
                    onClick={() => {
                      onSelectFile(gf.path);
                      setSelectedFinding(gf.findings[0] || null);
                      setDiffMode(false);
                    }}
                    className={`w-full px-2 py-1.5 rounded flex items-center justify-between gap-2 text-left text-[13px] cursor-pointer ${
                      active
                        ? 'bg-blue-50 text-[#2563EB] font-semibold'
                        : 'text-[#0F172A] hover:bg-slate-200/50'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="font-mono text-[12px] truncate">{gf.path}</span>
                    </span>
                    <span className="font-mono text-[11px] px-1.5 bg-white border border-[#E2E8F0] rounded">
                      {gf.findings.length}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-3 space-y-1.5">
            <div className="text-xs font-semibold text-[#64748B]">
              Policy Categories ({policyCategories.length})
            </div>
            <div className="space-y-1 text-[12.5px] text-[#0F172A]">
              {policyCategories.map((cat) => (
                <div key={cat} className="px-2 py-1 bg-white border border-[#E2E8F0] rounded truncate">
                  {cat}
                </div>
              ))}
            </div>
          </div>
        </div>
      }
      centerPanel={
        <SourceCodeEditor
          filePath={selectedFilePath}
          openTabs={openTabs}
          fileMeta={selectedMeta}
          content={currentCached?.content ?? null}
          isBinary={currentCached?.isBinary}
          skipReason={currentCached?.skipReason}
          loading={loadingFile && !currentCached}
          findingsInFile={findingsInFile}
          selectedFinding={selectedFinding}
          linkedReview={linkedReview}
          diffMode={diffMode}
          onToggleDiffMode={setDiffMode}
          onSelectTab={(p) => {
            onSelectFile(p);
            const hit = govFindings.find((f) => normalizePath(f.file_path) === normalizePath(p)) || null;
            setSelectedFinding(hit);
          }}
          onCloseTab={onCloseTab}
          onSelectFinding={setSelectedFinding}
          scrollPositionsRef={scrollPositionsRef}
        />
      }
      rightPanel={
        <IssueDetailsPanel
          mode="governance"
          selectedFilePath={selectedFilePath}
          fileMeta={selectedMeta}
          findingsInFile={findingsInFile}
          allModuleFindings={govFindings}
          selectedFinding={selectedFinding}
          linkedReview={linkedReview}
          runtimeEventsCount={runtimeEvents.length}
          onSelectFinding={(f) => {
            setSelectedFinding(f);
            setDiffMode(false);
            if (f.file_path) onSelectFile(normalizePath(f.file_path));
          }}
          onApproveAndApply={onApproveAndApply}
          onUpdateStatus={onUpdateStatus}
          onSubmitFeedback={onSubmitFeedback}
          onRevalidate={onRevalidate}
          onCollapsePanel={() => setRightOpen(false)}
        />
      }
    />
  );
};
