import React, { useEffect, useMemo, useState } from 'react';
import { Globe, ShieldAlert, AlertCircle, Play, Loader2, RefreshCw } from 'lucide-react';
import { ApiService } from '../../services/api';
import type { DastEndpoint, Finding, Scan } from '../../types';
import { StatusBadge } from '../StatusBadge';
import { SeverityBadge } from '../SeverityBadge';
import { IdeWorkspaceShell } from './IdeWorkspaceShell';
import { getFindingModule } from '../../utils/findingHelpers';

interface Props {
  scan: Scan;
  findings: Finding[];
  onDastCompleted?: () => Promise<void>;
}

export const DastWorkspace: React.FC<Props> = ({ scan, findings, onDastCompleted }) => {
  const [dastPayload, setDastPayload] = useState<{
    target_url?: string;
    status?: string;
    message?: string;
    endpoints?: DastEndpoint[];
    findings?: Finding[];
  } | null>(null);
  const [selectedEndpoint, setSelectedEndpoint] = useState<string>('');
  const [selectedFinding, setSelectedFinding] = useState<Finding | null>(null);
  const [probeUrl, setProbeUrl] = useState<string>(scan.config?.dast_target_url || '');
  const [runningProbe, setRunningProbe] = useState<boolean>(false);
  const [probeError, setProbeError] = useState<string>('');

  const dastFindings = useMemo(
    () => findings.filter((f) => getFindingModule(f) === 'DAST'),
    [findings]
  );

  useEffect(() => {
    ApiService.getDastResults(scan.id)
      .then((res) => setDastPayload(res))
      .catch(() => setDastPayload(null));
  }, [scan.id]);

  const moduleStatus = scan.module_dast?.status || dastPayload?.status || 'NOT_APPLICABLE';
  const targetUrl = scan.config?.dast_target_url || dastPayload?.target_url;

  useEffect(() => {
    if (targetUrl && !probeUrl) {
      setProbeUrl(targetUrl);
    }
  }, [targetUrl]);

  const handleRunProbe = async (e?: React.FormEvent, explicitUrl?: string) => {
    if (e) e.preventDefault();
    const candidate = (explicitUrl ?? probeUrl).trim();
    if (!candidate) {
      setProbeError('Enter an authorized live HTTP/HTTPS URL (e.g. http://localhost:8000).');
      return;
    }
    setProbeError('');
    setRunningProbe(true);
    try {
      await ApiService.triggerDast(scan.id, candidate);
      const updated = await ApiService.getDastResults(scan.id);
      setDastPayload(updated);
      setSelectedEndpoint('');
      await onDastCompleted?.();
    } catch (err: any) {
      setProbeError(err?.response?.data?.detail || err?.message || 'Failed to run DAST probe against target URL.');
    } finally {
      setRunningProbe(false);
    }
  };

  const endpoints = useMemo(() => {
    const map = new Map<string, { path: string; method: string; statusCode?: number; findings: Finding[] }>();
    for (const ep of dastPayload?.endpoints || []) {
      map.set(ep.url, {
        path: ep.url,
        method: ep.method || 'GET',
        statusCode: ep.status_code,
        findings: [],
      });
    }
    for (const f of dastFindings) {
      const epKey = f.file_path || targetUrl || '/';
      const cur = map.get(epKey) || { path: epKey, method: 'HTTP', findings: [] };
      cur.findings.push(f);
      map.set(epKey, cur);
    }
    if (map.size === 0 && targetUrl) {
      map.set(targetUrl, { path: targetUrl, method: 'GET', findings: [] });
    }
    return Array.from(map.values());
  }, [dastPayload, dastFindings, targetUrl]);

  useEffect(() => {
    if (endpoints.length > 0 && (!selectedEndpoint || !endpoints.some((e) => e.path === selectedEndpoint))) {
      setSelectedEndpoint(endpoints[0].path);
      setSelectedFinding(endpoints[0].findings[0] || null);
    }
  }, [endpoints, selectedEndpoint]);

  const activeEndpoint = endpoints.find((e) => e.path === selectedEndpoint) || endpoints[0] || null;
  const activeEndpointFindings = activeEndpoint?.findings || [];

  // Honest empty state when skipped or no authorized target was configured
  if (['SKIPPED', 'NOT_APPLICABLE', 'FAILED'].includes(moduleStatus) || !targetUrl) {
    return (
      <div className="flex-1 bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-7 max-w-lg w-full space-y-4">
          <div className="text-center space-y-2.5">
            <div className="flex items-center justify-center gap-2">
              <Globe className="w-6 h-6 text-[#64748B]" />
              <StatusBadge status={moduleStatus} size="sm" />
            </div>
            <h3 className="text-[15px] font-semibold text-[#0F172A]">
              {moduleStatus === 'FAILED'
                ? 'DAST Runtime Analysis Failed'
                : 'DAST Runtime Analysis Was Not Executed'}
            </h3>
            <p className="text-[13.5px] text-[#64748B] leading-relaxed">
              {scan.module_dast?.message ||
                dastPayload?.message ||
                'DAST requires a live running HTTP/HTTPS server to probe security headers, cookies, exposed paths, and active injection checks.'}
            </p>
          </div>

          <form onSubmit={(e) => handleRunProbe(e)} className="pt-3 border-t border-[#E2E8F0] space-y-2.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Authorized Runtime Target URL
            </label>
            <div className="flex items-center gap-2">
              <input
                type="url"
                value={probeUrl}
                onChange={(e) => setProbeUrl(e.target.value)}
                placeholder="http://localhost:8000"
                disabled={runningProbe}
                className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-[#E2E8F0] rounded-md text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 focus:border-[#2563EB]"
              />
              <button
                type="submit"
                disabled={runningProbe || !probeUrl.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-md transition-colors cursor-pointer shrink-0"
              >
                {runningProbe ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                <span>{runningProbe ? 'Probing...' : 'Run DAST Probe'}</span>
              </button>
            </div>
            {probeError && (
              <div className="p-2.5 rounded bg-red-50 border border-red-200 text-xs text-[#DC2626]">
                {probeError}
              </div>
            )}
          </form>
        </div>
      </div>
    );
  }

  return (
    <IdeWorkspaceShell
      leftTitle="Endpoint Explorer"
      rightTitle="Alert Details"
      leftPanel={
        <div className="h-full flex flex-col bg-[#F8FAFC] select-none">
          <div className="p-3 border-b border-[#E2E8F0] bg-white space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                Runtime Target
              </span>
              <div className="flex items-center gap-1.5">
                <StatusBadge status={moduleStatus} />
                <button
                  type="button"
                  onClick={() => handleRunProbe(undefined, targetUrl)}
                  disabled={runningProbe}
                  title="Re-run DAST probe"
                  className="p-1 rounded border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                >
                  {runningProbe ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                </button>
              </div>
            </div>
            <div className="text-[12.5px] font-mono text-[#0F172A] truncate" title={targetUrl}>
              {targetUrl}
            </div>
            {probeError && (
              <div className="p-2 rounded bg-red-50 border border-red-200 text-[11px] text-[#DC2626]">
                {probeError}
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto py-1">
            {endpoints.map((ep) => {
              const active = ep.path === activeEndpoint?.path;
              return (
                <button
                  key={ep.path}
                  type="button"
                  onClick={() => {
                    setSelectedEndpoint(ep.path);
                    setSelectedFinding(ep.findings[0] || null);
                  }}
                  className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-[13px] cursor-pointer ${
                    active
                      ? 'bg-blue-50 text-[#2563EB] font-semibold border-l-2 border-[#2563EB]'
                      : 'text-[#0F172A] hover:bg-slate-200/50'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-white border border-[#E2E8F0] rounded text-[#64748B] shrink-0">
                      {ep.method}
                    </span>
                    <span className="font-mono text-[12.5px] truncate">{ep.path}</span>
                  </div>
                  {ep.findings.length > 0 && (
                    <span className="px-1.5 py-0.2 text-[11px] font-mono bg-red-50 text-[#DC2626] border border-red-200 rounded shrink-0">
                      {ep.findings.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      }
      centerPanel={
        <div className="h-full overflow-y-auto bg-white p-5 space-y-4 text-[14px]">
          <div className="border-b border-[#E2E8F0] pb-3 flex items-center justify-between gap-3 flex-wrap">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                Selected Endpoint
              </div>
              <div className="font-mono text-[14px] font-semibold text-[#0F172A] mt-0.5">
                {activeEndpoint?.method} {activeEndpoint?.path}
              </div>
            </div>
            <StatusBadge status={moduleStatus} size="sm" />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[13px]">
            <div className="p-3 rounded border border-[#E2E8F0] bg-[#F8FAFC]">
              <div className="text-[#64748B] text-xs">Check Execution Status</div>
              <div className="mt-1">
                <StatusBadge status={moduleStatus} />
              </div>
            </div>
            <div className="p-3 rounded border border-[#E2E8F0] bg-[#F8FAFC]">
              <div className="text-[#64748B] text-xs">Response Status</div>
              <div className="mt-0.5 font-mono font-semibold text-[#0F172A]">
                {activeEndpoint?.statusCode ?? 'Recorded'}
              </div>
            </div>
            <div className="p-3 rounded border border-[#E2E8F0] bg-[#F8FAFC]">
              <div className="text-[#64748B] text-xs">Endpoint Alerts</div>
              <div className="mt-0.5 font-mono font-semibold text-[#0F172A]">
                {activeEndpointFindings.length}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
              Runtime Result Summary &amp; Sanitized Evidence
            </div>
            {activeEndpointFindings.length === 0 ? (
              <div className="p-4 rounded border border-[#E2E8F0] bg-[#F8FAFC] text-[13px] text-[#64748B]">
                {scan.module_dast?.message || 'No runtime alerts recorded for this endpoint.'}
              </div>
            ) : (
              <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded">
                {activeEndpointFindings.map((f) => (
                  <div
                    key={f.id}
                    onClick={() => setSelectedFinding(f)}
                    className={`p-3 cursor-pointer space-y-1.5 ${
                      selectedFinding?.id === f.id ? 'bg-blue-50/60' : 'hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <SeverityBadge severity={f.severity} size="sm" />
                        <span className="font-medium text-[#0F172A]">{f.title}</span>
                      </div>
                      <StatusBadge status={f.status} />
                    </div>
                    {f.code_snippet && (
                      <pre className="p-2 rounded bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] text-[#0F172A] overflow-x-auto">
                        {f.code_snippet}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      }
      rightPanel={
        <div className="h-full overflow-y-auto bg-white p-4 space-y-4 text-[14px]">
          {!selectedFinding ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-[13px] text-[#64748B] p-4 space-y-2">
              <ShieldAlert className="w-6 h-6 text-[#64748B]" />
              <span>Select a runtime alert to inspect severity, explanation, and recommendations.</span>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <SeverityBadge severity={selectedFinding.severity} size="sm" />
                  <StatusBadge status={selectedFinding.status} />
                </div>
                <h4 className="text-[15px] font-semibold text-[#0F172A]">{selectedFinding.title}</h4>
                <div className="text-xs font-mono text-[#64748B]">{selectedFinding.rule_id}</div>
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
                  {selectedFinding.remediation_guidance || 'Apply server-side input validation and security headers.'}
                </p>
              </div>

              <div className="p-3 rounded border border-[#E2E8F0] bg-[#F8FAFC] text-[12.5px] text-[#64748B] flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-[#64748B] shrink-0 mt-0.5" />
                <span>
                  Verification Status: <strong className="text-[#0F172A]">{selectedFinding.status}</strong>. Runtime DAST alerts require re-testing against a live target to confirm closure.
                </span>
              </div>
            </>
          )}
        </div>
      }
    />
  );
};
