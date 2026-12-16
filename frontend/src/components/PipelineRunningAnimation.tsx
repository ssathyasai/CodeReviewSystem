import React, { useState, useEffect } from 'react';
import {
  ShieldAlert,
  Globe,
  ShieldCheck,
  Terminal,
  Activity,
  RefreshCw,
  Zap,
} from 'lucide-react';
import type { Scan } from '../types';

interface Props {
  scan: Scan | null;
  pipelineProgress: number;
  currentStage: string;
}

function resolveBadgeText(status?: string): string {
  if (!status || status === 'PENDING' || status === 'QUEUED') return 'QUEUED';
  if (status === 'RUNNING') return 'ACTIVE';
  if (status === 'COMPLETED') return 'DONE';
  if (status === 'ISSUES_FOUND') return 'ISSUES';
  if (status === 'SKIPPED') return 'SKIPPED';
  if (status === 'NOT_APPLICABLE' || status === 'NOT_RUN') return 'NO TARGET';
  if (status === 'FAILED') return 'FAILED';
  return 'ACTIVE';
}

export const PipelineRunningAnimation: React.FC<Props> = ({
  scan,
  pipelineProgress,
  currentStage,
}) => {
  const hasDastTarget = Boolean(scan?.config?.dast_target_url || scan?.config?.dast);
  const dastStatus = scan?.module_dast?.status;
  const sastStatus = scan?.module_sast?.status;
  const govStatus = scan?.module_governance?.status;

  const [simulatedLogs, setSimulatedLogs] = useState<string[]>([
    '[PIPELINE] Initializing sandboxed analysis workspace...',
    '[SAST] Parsing Abstract Syntax Trees (AST) and static security rules...',
    '[LLM-GOV] Evaluating prompt injection, exposed AI keys, and guardrail policies...',
    '[DAST] Checking authorized runtime DAST configuration...',
    '[AI-REVIEW] Preparing language-aware code review recommendations...',
  ]);

  useEffect(() => {
    const interval = setInterval(() => {
      const timestamps = new Date().toLocaleTimeString();
      const dynamicMessages = [
        `[SAST] [${timestamps}] Inspecting syntax trees, code quality, and vulnerability sinks...`,
        `[LLM-GOV] [${timestamps}] Auditing LLM prompt templates, tool bindings, and data sanitization...`,
        hasDastTarget
          ? `[DAST] [${timestamps}] Probing authorized runtime endpoints for headers and exposures...`
          : `[DAST] [${timestamps}] Awaiting live target URL (static + LLM Governance checks active)...`,
        `[AI-REVIEW] [${timestamps}] Validating patch applicability and unified diffs...`,
      ];
      const randomMsg = dynamicMessages[Math.floor(Math.random() * dynamicMessages.length)];
      setSimulatedLogs((prev) => [...prev.slice(-14), randomMsg]);
    }, 2500);

    return () => clearInterval(interval);
  }, [hasDastTarget]);

  const sastProgress =
    sastStatus === 'COMPLETED' || sastStatus === 'ISSUES_FOUND'
      ? 100
      : Math.min(100, Math.max(15, pipelineProgress * 1.1));
  const dastProgress =
    dastStatus === 'SKIPPED' || dastStatus === 'NOT_APPLICABLE'
      ? 0
      : dastStatus === 'COMPLETED' || dastStatus === 'ISSUES_FOUND'
      ? 100
      : hasDastTarget
      ? Math.min(100, Math.max(10, pipelineProgress * 0.95))
      : 0;
  const govProgress =
    govStatus === 'COMPLETED' || govStatus === 'ISSUES_FOUND'
      ? 100
      : Math.min(100, Math.max(15, pipelineProgress * 1.05));

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Top Banner Card */}
      <div className="bg-white p-6 rounded-3xl border border-blue-200/80 shadow-xs relative overflow-hidden">
        <div className="absolute top-0 right-0 w-80 h-80 bg-blue-400/10 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20" />
        <div className="absolute bottom-0 left-0 w-80 h-80 bg-purple-400/10 rounded-full blur-3xl pointer-events-none -ml-20 -mb-20" />

        <div className="relative z-10 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white flex items-center justify-center shadow-md shadow-blue-500/20">
                <RefreshCw className="w-6 h-6 animate-spin" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-extrabold text-slate-900 tracking-tight">
                    Security Analysis: {scan?.project_name || 'Active Pipeline'}
                  </h3>
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-100 text-blue-700">
                    <span className="w-2 h-2 rounded-full bg-blue-600 animate-pulse" />
                    LIVE SCANNING
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5 max-w-xl">
                  {currentStage ||
                    'Running SAST Static Analysis, DAST Runtime Checks (when target URL provided), and LLM Governance Inspection...'}
                </p>
              </div>
            </div>

            <div className="text-right sm:self-center shrink-0">
              <span className="text-2xl font-black font-mono text-blue-600">
                {pipelineProgress}%
              </span>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Overall Completed
              </p>
            </div>
          </div>

          <div className="space-y-1.5 pt-1">
            <div className="h-3.5 bg-slate-100 rounded-full overflow-hidden p-0.5 border border-slate-200/80 shadow-inner">
              <div
                className="h-full rounded-full bg-gradient-to-r from-blue-600 via-indigo-600 to-purple-600 transition-all duration-700 relative overflow-hidden"
                style={{ width: `${Math.max(8, pipelineProgress)}%` }}
              >
                <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/40 to-transparent w-full animate-laser" />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* DUAL-ENGINE COCKPIT: SAST vs DAST */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* ENGINE 1: SAST */}
        <div className="bg-slate-950 rounded-3xl p-5 border border-blue-500/40 shadow-lg text-slate-100 relative overflow-hidden flex flex-col justify-between animate-pulse-border">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-blue-500/20 text-blue-400 border border-blue-500/30">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="text-sm font-extrabold text-white tracking-wide">
                    SAST Static Analysis
                  </h4>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-extrabold tracking-wider bg-blue-500/30 text-blue-300 border border-blue-400/40">
                    AST ENGINE
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">Static Abstract Syntax Tree &amp; Taint Flow</p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-950/90 border border-blue-500/50 text-[11px] font-bold text-blue-400">
              <Activity className="w-3.5 h-3.5 animate-pulse text-blue-400" />
              <span>{resolveBadgeText(sastStatus || 'RUNNING')}</span>
            </div>
          </div>

          <div className="my-4 relative h-44 bg-slate-900/90 rounded-2xl border border-blue-500/30 overflow-hidden p-3 font-mono text-[11px] text-blue-300/80 select-none shadow-inner">
            <div className="absolute left-0 right-0 h-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_15px_#22d3ee] animate-laser z-20 pointer-events-none" />
            <div className="space-y-1.5 opacity-80 animate-code-scroll">
              <p className="text-emerald-400 font-bold">&gt; ast.parse(source_files)</p>
              <p className="text-blue-300">&gt; checking unused imports, mutable defaults &amp; control flow</p>
              <p className="text-amber-400">&gt; check_sink: database queries &amp; shell invocations</p>
              <p className="text-cyan-400">&gt; running Bandit &amp; multi-language security rules</p>
              <p className="text-purple-400">&gt; correlating CWE &amp; OWASP categories...</p>
              <p className="text-emerald-400">&gt; verifying AST syntax integrity...</p>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
            <span className="flex items-center gap-1 text-blue-300 font-medium">
              <Zap className="w-3.5 h-3.5 text-blue-400" />
              <span>Static Code &amp; Security Rules</span>
            </span>
            <span className="font-mono text-cyan-400 font-bold">{Math.round(sastProgress)}%</span>
          </div>
        </div>

        {/* ENGINE 2: DAST */}
        <div className="bg-slate-950 rounded-3xl p-5 border border-purple-500/40 shadow-lg text-slate-100 relative overflow-hidden flex flex-col justify-between animate-pulse-border">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-purple-500/20 text-purple-400 border border-purple-500/30">
                <Globe className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="text-sm font-extrabold text-white tracking-wide">
                    DAST Runtime Probe
                  </h4>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-extrabold tracking-wider bg-purple-500/30 text-purple-300 border border-purple-400/40">
                    HTTP SURFACE
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  {hasDastTarget
                    ? `Target: ${scan?.config?.dast_target_url}`
                    : 'Requires optional Live Application URL'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-purple-950/90 border border-purple-500/50 text-[11px] font-bold text-purple-400">
              <Activity className="w-3.5 h-3.5 text-purple-400" />
              <span>{hasDastTarget ? resolveBadgeText(dastStatus || 'RUNNING') : 'NOT CONFIGURED'}</span>
            </div>
          </div>

          <div className="my-4 relative h-44 bg-slate-900/90 rounded-2xl border border-purple-500/30 overflow-hidden flex items-center justify-center p-3 select-none shadow-inner">
            <div className="absolute w-36 h-36 rounded-full border border-purple-500/20" />
            <div className="absolute w-24 h-24 rounded-full border border-purple-500/30" />
            <div className="absolute w-12 h-12 rounded-full border border-purple-500/40" />
            <div className="absolute w-44 h-[1px] bg-purple-500/20" />
            <div className="absolute h-44 w-[1px] bg-purple-500/20" />

            {hasDastTarget ? (
              <>
                <div className="absolute w-36 h-36 rounded-full overflow-hidden animate-radar-sweep pointer-events-none">
                  <div className="w-18 h-18 bg-gradient-to-br from-purple-500/50 via-transparent to-transparent origin-bottom-right" />
                </div>
                <div className="relative z-10 bg-slate-950/90 border border-purple-500/40 px-3 py-1.5 rounded-lg text-[11px] font-mono text-purple-200">
                  Probing {scan?.config?.dast_target_url}
                </div>
              </>
            ) : (
              <div className="relative z-10 bg-slate-950/90 border border-slate-700 px-3 py-1.5 rounded-lg text-[11px] text-slate-300 text-center max-w-xs">
                Static repository scan only — enter a Live Application URL on New Scan to run DAST probes.
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
            <span className="flex items-center gap-1 text-purple-300 font-medium">
              <Zap className="w-3.5 h-3.5 text-purple-400" />
              <span>{hasDastTarget ? 'Authorized Target Active' : 'Skipped Without Target URL'}</span>
            </span>
            <span className="font-mono text-purple-400 font-bold">{Math.round(dastProgress)}%</span>
          </div>
        </div>
      </div>

      {/* 3-MODULE PIPELINE EXECUTION CHECKLIST: SAST | DAST | LLM GOVERNANCE */}
      <div className="bg-white p-5 rounded-3xl border border-slate-200/90 shadow-2xs space-y-4">
        <div className="flex items-center justify-between pb-2 border-b border-slate-100">
          <span className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-600" />
            <span>Pipeline Execution Checklist</span>
          </span>
          <span className="text-xs text-slate-400 font-medium">SAST &bull; DAST &bull; LLM Governance</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {/* 1. SAST */}
          <div className="p-3.5 rounded-2xl bg-blue-50/70 border border-blue-200/80 space-y-2">
            <div className="flex items-center justify-between">
              <div className="p-1.5 rounded-lg bg-blue-600 text-white">
                <ShieldAlert className="w-4 h-4" />
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-blue-200/80 text-blue-800 flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse" />
                {resolveBadgeText(sastStatus || 'RUNNING')}
              </span>
            </div>
            <div>
              <p className="text-xs font-bold text-slate-900">SAST</p>
              <p className="text-[11px] text-slate-500 mt-0.5">Code quality, AST &amp; security rules</p>
            </div>
            <div className="h-1.5 bg-blue-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 rounded-full transition-all duration-500"
                style={{ width: `${sastProgress}%` }}
              />
            </div>
          </div>

          {/* 2. DAST */}
          <div className="p-3.5 rounded-2xl bg-purple-50/70 border border-purple-200/80 space-y-2">
            <div className="flex items-center justify-between">
              <div className="p-1.5 rounded-lg bg-purple-600 text-white">
                <Globe className="w-4 h-4" />
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-purple-200/80 text-purple-800 flex items-center gap-1">
                <span
                  className={`w-1.5 h-1.5 rounded-full bg-purple-600 ${
                    hasDastTarget ? 'animate-pulse' : ''
                  }`}
                />
                {hasDastTarget ? resolveBadgeText(dastStatus || 'RUNNING') : 'NO TARGET'}
              </span>
            </div>
            <div>
              <p className="text-xs font-bold text-slate-900">DAST</p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {hasDastTarget ? 'Runtime HTTP endpoint probing' : 'Provide live URL to run'}
              </p>
            </div>
            <div className="h-1.5 bg-purple-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-purple-600 rounded-full transition-all duration-500"
                style={{ width: `${dastProgress}%` }}
              />
            </div>
          </div>

          {/* 3. LLM Governance */}
          <div className="p-3.5 rounded-2xl bg-indigo-50/70 border border-indigo-200/80 space-y-2">
            <div className="flex items-center justify-between">
              <div className="p-1.5 rounded-lg bg-indigo-600 text-white">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-indigo-200/80 text-indigo-800 flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-600 animate-pulse" />
                {resolveBadgeText(govStatus || 'RUNNING')}
              </span>
            </div>
            <div>
              <p className="text-xs font-bold text-slate-900">LLM Governance</p>
              <p className="text-[11px] text-slate-500 mt-0.5">Prompt safety, PII &amp; AI guardrails</p>
            </div>
            <div className="h-1.5 bg-indigo-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-indigo-600 rounded-full transition-all duration-500"
                style={{ width: `${govProgress}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* LIVE SCANNER LOGS TICKER */}
      <div className="bg-slate-950 rounded-3xl border border-slate-800 shadow-md p-4 text-slate-300 font-mono text-xs overflow-hidden">
        <div className="flex items-center justify-between pb-2 border-b border-slate-800/80 px-1 mb-2">
          <div className="flex items-center gap-2 text-slate-400">
            <Terminal className="w-4 h-4 text-blue-400" />
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
              Live Pipeline Stream Output
            </span>
          </div>
          <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-900 text-emerald-400 border border-slate-800">
            STDOUT STREAMING
          </span>
        </div>

        <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1 text-[11px] leading-relaxed">
          {(scan?.logs?.length ? scan.logs.slice(-12) : simulatedLogs).map((log, index) => (
            <div key={index} className="flex items-start gap-2">
              <span className="text-blue-500 select-none">&rsaquo;</span>
              <span
                className={
                  log.includes('[SAST]')
                    ? 'text-cyan-300'
                    : log.includes('[DAST]')
                    ? 'text-purple-300'
                    : log.includes('[LLM')
                    ? 'text-indigo-300'
                    : log.includes('[AI')
                    ? 'text-fuchsia-300'
                    : 'text-slate-300'
                }
              >
                {log}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
