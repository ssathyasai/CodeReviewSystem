import React, { useState } from 'react';
import { Download, FileText, FileCode, FolderArchive, FileDiff } from 'lucide-react';
import { ApiService } from '../../services/api';
import type { Scan, ScanArtifacts } from '../../types';
import { SkeletonBox } from '../Skeleton';
import { useToast } from '../Toast';

interface Props {
  scan: Scan;
  artifacts: ScanArtifacts | null;
  loadingArtifacts: boolean;
}

export const ResultsReportsTab: React.FC<Props> = ({
  scan,
  artifacts,
  loadingArtifacts,
}) => {
  const { showToast } = useToast();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const runDownload = async (key: string, label: string, fn: () => Promise<void>) => {
    setBusyKey(key);
    try {
      await fn();
      showToast('success', `${label} downloaded`);
    } catch (err: any) {
      showToast('error', `Failed to download ${label}`, err.response?.data?.detail || err.message);
    } finally {
      setBusyKey(null);
    }
  };

  if (loadingArtifacts && !artifacts) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 space-y-3">
        <SkeletonBox className="h-5 w-48" />
        <SkeletonBox className="h-14 w-full" />
        <SkeletonBox className="h-14 w-full" />
      </div>
    );
  }

  const items = [
    {
      key: 'pdf',
      title: 'Download PDF',
      subtitle: 'Formatted audit report with findings, module coverage, and risk breakdown.',
      available: artifacts ? artifacts.pdf_available : true,
      icon: FileText,
      action: () => ApiService.downloadReportPdf(scan.id, scan.project_name),
    },
    {
      key: 'json',
      title: 'Export JSON',
      subtitle: 'Structured JSON output for CI/CD, SIEM, or external automation.',
      available: artifacts ? artifacts.json_available : true,
      icon: FileCode,
      action: () => ApiService.downloadReportJson(scan.id, scan.project_name),
    },
    {
      key: 'original-zip',
      title: 'Download Original ZIP',
      subtitle: 'Untouched original codebase archive preserved before any remediation.',
      available: Boolean(artifacts?.original_zip_available),
      icon: FolderArchive,
      action: () => ApiService.downloadOriginalZip(scan.id, scan.project_name),
    },
    {
      key: 'modified-zip',
      title: 'Download Modified ZIP',
      subtitle: 'Isolated remediated workspace copy containing applied and verified fixes.',
      available: Boolean(artifacts?.modified_zip_available),
      icon: FolderArchive,
      action: () => ApiService.downloadFixedZip(scan.id, scan.project_name),
    },
    {
      key: 'patch',
      title: 'Download Patch File',
      subtitle:
        artifacts && artifacts.patch_count > 0
          ? `Unified .patch file with ${artifacts.patch_count} validated diff(s).`
          : 'No validated unified diff patches available for this scan.',
      available: Boolean(artifacts?.patch_file_available),
      icon: FileDiff,
      action: () => ApiService.downloadPatchFile(scan.id, scan.project_name),
    },
  ];

  return (
    <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-2xs overflow-hidden">
      <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
          Available Scan Reports &amp; Artifacts
        </h3>
        <span className="text-xs font-mono text-[#64748B]">{scan.id}</span>
      </div>

      <div className="divide-y divide-[#E2E8F0]">
        {items.map((item) => {
          const Icon = item.icon;
          const isBusy = busyKey === item.key;
          return (
            <div
              key={item.key}
              className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A]">
                  <Icon className="w-4 h-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-[#0F172A]">{item.title}</span>
                    <span
                      className={`px-1.5 py-0.5 text-[10px] font-medium rounded border ${
                        item.available
                          ? 'bg-emerald-50 text-[#16A34A] border-emerald-200'
                          : 'bg-slate-100 text-[#64748B] border-[#E2E8F0]'
                      }`}
                    >
                      {item.available ? 'Available' : 'Unavailable'}
                    </span>
                  </div>
                  <p className="text-xs text-[#64748B] mt-0.5">{item.subtitle}</p>
                </div>
              </div>

              <button
                type="button"
                disabled={!item.available || isBusy}
                onClick={() => runDownload(item.key, item.title, item.action)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0F172A] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{isBusy ? 'Preparing...' : item.title}</span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
