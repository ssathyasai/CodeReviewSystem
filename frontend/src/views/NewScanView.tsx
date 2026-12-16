import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Upload,
  FolderArchive,
  GitBranch,
  Play,
  CheckCircle2,
  AlertCircle,
  HardDrive,
} from 'lucide-react';
import { ApiService } from '../services/api';
import type { Finding, Scan, AiReviewSummary, ScanDirectoryInfo } from '../types';
import { PipelineRunningAnimation } from '../components/PipelineRunningAnimation';
import { ResultsWorkspace } from '../components/ide/ResultsWorkspace';
import { ResultsSkeleton } from '../components/Skeleton';

interface Props {
  activeScanId?: string | null;
  onScanChange?: (scanId: string | null) => void;
  onNavigateView?: (view: string, scanId?: string | null) => void;
  onPhaseChange?: (phase: 'input' | 'running' | 'results') => void;
}

export const NewScanView: React.FC<Props> = ({
  activeScanId,
  onScanChange,
  onNavigateView,
  onPhaseChange,
}) => {
  const [phase, setPhase] = useState<'input' | 'running' | 'results'>(activeScanId ? 'running' : 'input');

  // Input Type: ZIP vs GITHUB
  const [inputType, setInputType] = useState<'ZIP' | 'GITHUB'>('ZIP');

  // ZIP Form State
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [projectName, setProjectName] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // GitHub Form State
  const [repoUrl, setRepoUrl] = useState('');
  const [branch, setBranch] = useState('main');
  const [authToken, setAuthToken] = useState('');

  // Optional Runtime DAST Target URL
  const [dastTargetUrl, setDastTargetUrl] = useState('');

  // Scan & Pipeline State
  const [currentScanId, setCurrentScanId] = useState<string | null>(activeScanId || null);
  const [scan, setScan] = useState<Scan | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [pipelineProgress, setPipelineProgress] = useState(0);
  const [currentStage, setCurrentStage] = useState('');

  // Results State
  const [findings, setFindings] = useState<Finding[]>([]);
  const [aiReviews, setAiReviews] = useState<AiReviewSummary | null>(null);
  const [directoryInfo, setDirectoryInfo] = useState<ScanDirectoryInfo | null>(null);
  const [loadingResults, setLoadingResults] = useState(false);

  const onScanChangeRef = useRef(onScanChange);
  useEffect(() => {
    onScanChangeRef.current = onScanChange;
  }, [onScanChange]);

  const onPhaseChangeRef = useRef(onPhaseChange);
  useEffect(() => {
    onPhaseChangeRef.current = onPhaseChange;
  }, [onPhaseChange]);

  useEffect(() => {
    onPhaseChangeRef.current?.(phase);
  }, [phase]);

  const prevActiveScanIdRef = useRef<string | null | undefined>(activeScanId);

  // Sync with external activeScanId changes
  useEffect(() => {
    const prev = prevActiveScanIdRef.current;
    prevActiveScanIdRef.current = activeScanId;

    if (activeScanId && activeScanId !== currentScanId) {
      setScan(null);
      setFindings([]);
      setAiReviews(null);
      setDirectoryInfo(null);
      setErrorMsg('');
      setPipelineProgress(10);
      setCurrentStage('Loading scan results...');
      setCurrentScanId(activeScanId);
      setPhase('running');
    } else if (prev && !activeScanId && currentScanId) {
      setCurrentScanId(null);
      setScan(null);
      setFindings([]);
      setAiReviews(null);
      setDirectoryInfo(null);
      setPhase('input');
    }
  }, [activeScanId, currentScanId]);

  const loadScanData = useCallback(async (scanId: string) => {
    try {
      const scanData = await ApiService.getScan(scanId);
      setScan(scanData);
      setPipelineProgress(scanData.progress_percentage || 0);
      setCurrentStage(scanData.current_stage || '');

      if (['COMPLETED', 'PARTIALLY_COMPLETED'].includes(scanData.status)) {
        setPhase('results');
        setLoadingResults(true);
        try {
          const [findRes, revRes, dirRes] = await Promise.all([
            ApiService.getScanFindings(scanId).catch(() => ({ total: 0, findings: [] })),
            ApiService.getAiReviews(scanId).catch(() => null),
            ApiService.getScanDirectory(scanId).catch(() => null),
          ]);
          setFindings(findRes?.findings || []);
          if (revRes) setAiReviews(revRes);
          if (dirRes) setDirectoryInfo(dirRes);
        } finally {
          setLoadingResults(false);
        }
      } else if (scanData.status === 'FAILED' || scanData.status === 'CANCELLED') {
        setErrorMsg(scanData.error_message || scanData.current_stage || 'Scan did not complete.');
        setCurrentScanId(null);
        setScan(null);
        onScanChangeRef.current?.(null);
        setPhase('input');
      } else {
        setPhase('running');
      }
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 404 || status === 403 || status === 401) {
        setErrorMsg(err?.response?.data?.detail || 'Scan not found or inaccessible.');
        setCurrentScanId(null);
        setScan(null);
        onScanChangeRef.current?.(null);
        setPhase('input');
      }
    }
  }, []);

  useEffect(() => {
    if (!currentScanId) return;
    loadScanData(currentScanId);
  }, [currentScanId, loadScanData]);

  useEffect(() => {
    if (!currentScanId || phase !== 'running') return;
    const interval = setInterval(() => {
      loadScanData(currentScanId);
    }, 1000);
    return () => clearInterval(interval);
  }, [currentScanId, phase, loadScanData]);

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      const file = e.dataTransfer.files[0];
      if (file.name.toLowerCase().endsWith('.zip')) {
        setSelectedFile(file);
        if (!projectName) {
          setProjectName(file.name.replace(/\.zip$/i, ''));
        }
        setErrorMsg('');
      } else {
        setErrorMsg('Please upload a valid ZIP archive (.zip)');
      }
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      if (file.name.toLowerCase().endsWith('.zip')) {
        setSelectedFile(file);
        if (!projectName) {
          setProjectName(file.name.replace(/\.zip$/i, ''));
        }
        setErrorMsg('');
      } else {
        setErrorMsg('Please upload a valid ZIP archive (.zip)');
      }
    }
  };

  const handleRunPipeline = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg('');
    setPhase('running');
    setFindings([]);
    setAiReviews(null);
    setPipelineProgress(10);
    setCurrentStage('Initializing pipeline and workspace...');

    try {
      let createdScanId = '';

      if (inputType === 'ZIP') {
        if (!selectedFile) {
          throw new Error('Please select a project ZIP archive first.');
        }
        const trimmedTarget = dastTargetUrl.trim();
        const formData = new FormData();
        formData.append('file', selectedFile);
        if (projectName) formData.append('project_name', projectName);
        formData.append('enable_sast', 'true');
        formData.append('enable_secrets', 'true');
        formData.append('enable_dependencies', 'true');
        formData.append('enable_governance', 'true');
        formData.append('enable_ai_review', 'true');
        formData.append('enable_dast', trimmedTarget ? 'true' : 'false');
        if (trimmedTarget) formData.append('dast_target_url', trimmedTarget);

        const res = await ApiService.uploadZip(formData);
        createdScanId = res.scan_id;
      } else {
        if (!repoUrl) {
          throw new Error('Please enter a valid GitHub repository URL.');
        }
        const trimmedTarget = dastTargetUrl.trim();
        const res = await ApiService.scanGitHub({
          repo_url: repoUrl.trim(),
          branch: branch?.trim() || undefined,
          auth_token: authToken?.trim() || undefined,
          enable_sast: true,
          enable_secrets: true,
          enable_dependencies: true,
          enable_governance: true,
          enable_ai_review: true,
          enable_dast: Boolean(trimmedTarget),
          dast_target_url: trimmedTarget || undefined,
        });
        createdScanId = res.scan_id;
      }

      if (createdScanId) {
        setCurrentScanId(createdScanId);
        onScanChangeRef.current?.(createdScanId);
      }
    } catch (err: any) {
      const isTimeout = err?.code === 'ECONNABORTED' || (err?.message && err.message.toLowerCase().includes('timeout'));
      const msg = isTimeout
        ? 'Repository analysis is taking longer than expected. Check Scan History for status.'
        : (err.response?.data?.detail || err.message || 'Failed to start pipeline.');
      setErrorMsg(msg);
      setPhase('input');
    }
  };

  const canRun = inputType === 'ZIP' ? !!selectedFile : !!repoUrl.trim();

  // VIEW MODE 1: RUNNING / LOADING
  if (phase === 'running' || (phase === 'results' && !scan)) {
    return (
      <div className="p-6 md:p-8">
        <PipelineRunningAnimation
          scan={scan}
          pipelineProgress={pipelineProgress}
          currentStage={currentStage}
        />
      </div>
    );
  }

  // VIEW MODE 2: IDE-STYLE SCAN RESULTS WORKSPACE
  if (phase === 'results' && scan) {
    if (loadingResults && findings.length === 0 && !aiReviews && !directoryInfo) {
      return <ResultsSkeleton />;
    }
    return (
      <ResultsWorkspace
        scan={scan}
        findings={findings}
        aiReviews={aiReviews}
        directoryInfo={directoryInfo}
        onRefreshData={async () => {
          if (currentScanId) await loadScanData(currentScanId);
        }}
        onNavigateView={(view, scanId) => onNavigateView?.(view, scanId)}
        onRescanStarted={(newScanId) => {
          setScan(null);
          setFindings([]);
          setAiReviews(null);
          setDirectoryInfo(null);
          setPipelineProgress(10);
          setCurrentStage('Starting rescan...');
          setCurrentScanId(newScanId);
          onScanChangeRef.current?.(newScanId);
          setPhase('running');
        }}
      />
    );
  }

  // VIEW MODE 3: INITIAL INPUT (PRESERVED UPLOAD WORKFLOW)
  return (
    <div className="p-8 max-w-4xl mx-auto space-y-7">
      {errorMsg && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Source Selector: 1. ZIP, 2. GITHUB */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <button
          type="button"
          onClick={() => setInputType('ZIP')}
          className={`p-5 rounded-2xl border text-left transition-all flex items-start gap-4 cursor-pointer ${
            inputType === 'ZIP'
              ? 'bg-blue-50/60 border-blue-500 ring-2 ring-blue-500/20 shadow-xs'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div
            className={`p-3 rounded-xl border ${
              inputType === 'ZIP'
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-slate-100 text-slate-600 border-slate-200'
            }`}
          >
            <FolderArchive className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-slate-900 text-sm">1. Upload ZIP Archive</span>
              {inputType === 'ZIP' && <CheckCircle2 className="w-4 h-4 text-blue-600" />}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Upload zipped source code. Analyzed safely in an isolated workspace.
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setInputType('GITHUB')}
          className={`p-5 rounded-2xl border text-left transition-all flex items-start gap-4 cursor-pointer ${
            inputType === 'GITHUB'
              ? 'bg-blue-50/60 border-blue-500 ring-2 ring-blue-500/20 shadow-xs'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div
            className={`p-3 rounded-xl border ${
              inputType === 'GITHUB'
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-slate-100 text-slate-600 border-slate-200'
            }`}
          >
            <GitBranch className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-slate-900 text-sm">2. GitHub Repository</span>
              {inputType === 'GITHUB' && <CheckCircle2 className="w-4 h-4 text-blue-600" />}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Provide a GitHub repository link for shallow clone and code review.
            </p>
          </div>
        </button>
      </div>

      {/* Input Configuration Box */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-5">
        <h3 className="text-sm font-bold text-slate-900">
          {inputType === 'ZIP' ? 'Project Archive Details' : 'GitHub Repository Link'}
        </h3>

        {inputType === 'ZIP' ? (
          <div className="space-y-4">
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleFileDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer transition-colors ${
                selectedFile
                  ? 'border-blue-400 bg-blue-50/40'
                  : 'border-slate-200 hover:border-blue-400 bg-slate-50/50 hover:bg-slate-50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip"
                onChange={handleFileSelect}
                className="hidden"
              />
              <div className="flex flex-col items-center justify-center space-y-2">
                <div className="p-3 bg-white border border-slate-200 rounded-full shadow-xs text-blue-600">
                  <Upload className="w-6 h-6" />
                </div>
                {selectedFile ? (
                  <div>
                    <p className="text-sm font-bold text-slate-900">{selectedFile.name}</p>
                    <p className="text-xs text-slate-500">
                      {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB &bull; Ready for analysis
                    </p>
                  </div>
                ) : (
                  <div>
                    <p className="text-sm font-semibold text-slate-800">
                      Drag and drop your project ZIP here, or <span className="text-blue-600 font-bold">browse</span>
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                      Supports Python, Java, JS/TS, Go, PHP, C/C++, C#, Ruby, Rust (Max 50MB)
                    </p>
                  </div>
                )}
              </div>
            </div>

            {selectedFile && (
              <div className="p-3 bg-blue-50/60 border border-blue-200/70 rounded-xl flex items-center justify-between text-xs">
                <div className="flex items-center gap-2.5">
                  <HardDrive className="w-4 h-4 text-blue-600 shrink-0" />
                  <div>
                    <p className="font-bold text-slate-800">Target Workspace Directory</p>
                    <p className="text-[11px] font-mono text-slate-500">
                      data/workspaces/{selectedFile.name.replace(/\.zip$/i, '').toLowerCase()}-[scan-id]
                    </p>
                  </div>
                </div>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">
                  Isolated Sandbox
                </span>
              </div>
            )}

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Project Name (Optional)
              </label>
              <input
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="e.g. PaymentGatewayService"
                className="w-full px-3.5 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                GitHub Repository URL <span className="text-red-500">*</span>
              </label>
              <input
                type="url"
                required
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder="https://github.com/owner/repository"
                className="w-full px-3.5 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>

            {repoUrl.trim() && (
              <div className="p-3 bg-blue-50/60 border border-blue-200/70 rounded-xl flex items-center justify-between text-xs">
                <div className="flex items-center gap-2.5">
                  <HardDrive className="w-4 h-4 text-blue-600 shrink-0" />
                  <div>
                    <p className="font-bold text-slate-800">Target Workspace Directory</p>
                    <p className="text-[11px] font-mono text-slate-500">
                      data/workspaces/{repoUrl.split('/').pop()?.replace('.git', '') || 'repo'}-[scan-id]
                    </p>
                  </div>
                </div>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">
                  Isolated Sandbox
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Branch Name
                </label>
                <input
                  type="text"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="main"
                  className="w-full px-3.5 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Access Token (Optional for Private Repos)
                </label>
                <input
                  type="password"
                  value={authToken}
                  onChange={(e) => setAuthToken(e.target.value)}
                  placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
                  className="w-full px-3.5 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
              </div>
            </div>
          </div>
        )}

        <div className="pt-2 border-t border-slate-100">
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
            Live Application URL (Optional — enables DAST)
          </label>
          <input
            type="url"
            value={dastTargetUrl}
            onChange={(e) => setDastTargetUrl(e.target.value)}
            placeholder="https://staging.example.com or http://localhost:8000"
            className="w-full px-3.5 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
          />
          <p className="text-[11px] text-slate-400 mt-1">
            Leave empty for static analysis + LLM Governance only. Provide an authorized running URL to include DAST HTTP probing.
          </p>
        </div>

        <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
          <p className="text-xs text-slate-400">
            {canRun
              ? 'Click to run the security pipeline and inspect corrected code suggestions.'
              : 'Attach a ZIP file or enter a GitHub link to run the pipeline.'}
          </p>

          <button
            type="button"
            onClick={() => handleRunPipeline()}
            disabled={!canRun}
            className={`px-8 py-3 text-sm font-extrabold rounded-xl flex items-center gap-2.5 transition-all cursor-pointer ${
              canRun
                ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-md shadow-blue-300/40 hover:scale-[1.01]'
                : 'bg-slate-200 text-slate-400 cursor-not-allowed'
            }`}
          >
            <Play className="w-4 h-4 fill-white text-white" />
            <span>Run the Pipeline</span>
          </button>
        </div>
      </div>
    </div>
  );
};
