import React, { useEffect, useMemo, useState } from 'react';
import { ShieldCheck, FileCode2, Activity } from 'lucide-react';
import { ApiService } from '../../services/api';
import type {
  AiReviewItem,
  Finding,
  GovernanceAuditEvent,
  Scan,
  ScanDirectoryInfo,
} from '../../types';
import { getFindingModule } from '../../utils/findingHelpers';
import { IdeWorkspaceShell } from './IdeWorkspaceShell';
import { SourceCodeEditor } from './SourceCodeEditor';
import { StatusBadge } from '../StatusBadge';
import { SeverityBadge } from '../SeverityBadge';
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
}) => {
  const [runtimeEvents, setRuntimeEvents] = useState<GovernanceAuditEvent[]>([]);
  const [selectedFinding, setSelectedFinding] = useState<Finding | null>(null);
  const [diffMode, setDiffMode] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);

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

  if (modStatus === 'SKIPPED' || govFindings.length === 0) {
    return (
      <div className="flex-1 bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-8 max-w-lg w-full text-center space-y-3">
          <div className="flex items-center justify-center gap-2">
            <ShieldCheck className="w-6 h-6 text-[#64748B]" />
            <StatusBadge status={modStatus} size="sm" />
          </div>
          <h3 className="text-[15px] font-semibold text-[#0F172A]">
            {modStatus === 'SKIPPED'
              ? 'LLM Governance Check Skipped'
              : 'No Unsupported LLM Integration Risks Detected'}
          </h3>
          <p className="text-[14px] text-[#64748B] leading-relaxed">
            {modStatus === 'SKIPPED'
              ? scan.module_governance?.message || 'LLM Governance inspection was disabled in scan configuration.'
              : scan.module_governance?.message ||
                'No risky AI/LLM prompt concatenation, unsafe execution of model outputs, exposed AI keys, or RAG leakage patterns were found in analyzed source files.'}
          </p>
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
      rightTitle="Governance Policy"
      leftPanel={
        <div className="h-full flex flex-col bg-[#F8FAFC] select-none overflow-y-auto">
          <div className="p-3 border-b border-[#E2E8F0] bg-white space-y-1.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Source-Code Policy Analysis
            </div>
            <StatusBadge status={modStatus} />
          </div>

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
        <div className="h-full overflow-y-auto bg-white p-4 space-y-4 text-[14px]">
          <div className="p-2.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] text-xs space-y-1">
            <div className="font-semibold text-[#0F172A]">Analysis Scope Distinction</div>
            <div className="text-[#64748B]">
              <strong>Source-Code Policy Analysis:</strong> Static inspection of repository prompts, keys, RAG queries, and model tool bindings.
            </div>
            <div className="text-[#64748B] flex items-center gap-1.5 pt-0.5">
              <Activity className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>
                <strong>Runtime Model Evaluations:</strong> {runtimeEvents.length} recorded guardrail evaluation(s)
              </span>
            </div>
          </div>

          {selectedFinding ? (
            <div className="space-y-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <SeverityBadge severity={selectedFinding.severity} size="sm" />
                  <StatusBadge status={selectedFinding.status} />
                  <span className="font-mono text-xs text-[#64748B]">{selectedFinding.rule_id}</span>
                </div>
                <h4 className="text-[15px] font-semibold text-[#0F172A]">{selectedFinding.title}</h4>
              </div>

              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-1">
                  Explanation
                </div>
                <p className="text-[13.5px] text-[#0F172A] leading-relaxed">
                  {selectedFinding.description}
                </p>
              </div>

              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-1">
                  Recommendations
                </div>
                <p className="text-[13.5px] text-[#0F172A] leading-relaxed">
                  {selectedFinding.remediation_guidance || 'Enforce server-side input sanitization and strict schema guardrails.'}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-[13px] text-[#64748B]">
              Select a governance finding marker in the source editor to view policy details.
            </p>
          )}
        </div>
      }
    />
  );
};
