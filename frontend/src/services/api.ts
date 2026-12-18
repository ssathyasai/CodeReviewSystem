import axios from 'axios';
import type {
  AiReviewItem,
  AiReviewSummary,
  AuthResponse,
  DashboardMetrics,
  Finding,
  FindingStatus,
  GovernanceAuditEvent,
  GovernanceEvalResult,
  RemediationResponse,
  Scan,
  ScanArtifacts,
  ScanDirectoryInfo,
  UserAccount,
} from '../types';

const API_BASE_URL = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const AUTH_TOKEN_STORAGE_KEY = 'codereview_auth_token';

let unauthorizedHandler: (() => void) | null = null;

export const getAuthToken = (): string | null => {
  try {
    return localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
};

export const setAuthToken = (token: string | null) => {
  try {
    if (token) {
      localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
};

const api = axios.create({
  baseURL: API_BASE_URL ? `${API_BASE_URL}/api` : '/api',
  timeout: 300000, // 5 minutes to prevent premature aborts on repository scans and remediations
  withCredentials: true,
});

api.interceptors.request.use((config) => {
  const token = getAuthToken();
  if (token) {
    config.headers = config.headers || {};
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const reqUrl: string = error?.config?.url || '';
    const isAuthEndpoint = reqUrl.includes('/auth/login') || reqUrl.includes('/auth/register');
    if (status === 401 && !isAuthEndpoint) {
      setAuthToken(null);
      if (unauthorizedHandler) {
        unauthorizedHandler();
      }
    }
    return Promise.reject(error);
  }
);

const triggerBlobDownload = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const ApiService = {
  setUnauthorizedHandler(handler: (() => void) | null) {
    unauthorizedHandler = handler;
  },

  // Authentication
  async register(fullName: string, email: string, password: string): Promise<AuthResponse> {
    const res = await api.post('/auth/register', { full_name: fullName, email, password });
    setAuthToken(res.data.access_token);
    return res.data;
  },

  async login(email: string, password: string): Promise<AuthResponse> {
    const res = await api.post('/auth/login', { email, password });
    setAuthToken(res.data.access_token);
    return res.data;
  },

  async logout(): Promise<void> {
    try {
      await api.post('/auth/logout');
    } finally {
      setAuthToken(null);
    }
  },

  async getMe(): Promise<UserAccount> {
    const res = await api.get('/auth/me');
    return res.data;
  },

  // System Health & Metrics
  async getHealth() {
    const res = await api.get('/health');
    return res.data;
  },

  async getMetrics(): Promise<DashboardMetrics> {
    const res = await api.get('/metrics');
    return res.data;
  },

  // Scans
  async listScans(status?: string, limit: number = 50): Promise<{ total: number; scans: Scan[] }> {
    const res = await api.get('/scans', { params: { status, limit } });
    return res.data;
  },

  async getScan(scanId: string): Promise<Scan> {
    const res = await api.get(`/scans/${scanId}`);
    return res.data;
  },

  async getScanDirectory(scanId: string): Promise<ScanDirectoryInfo> {
    const res = await api.get(`/scans/${scanId}/directory`);
    return res.data;
  },

  async getScanFileContent(
    scanId: string,
    filePath: string
  ): Promise<{ file_path: string; content?: string | null; lines?: number; truncated?: boolean; is_binary?: boolean; skip_reason?: string }> {
    const res = await api.get(`/scans/${scanId}/files/content`, { params: { file_path: filePath } });
    return res.data;
  },

  async rescanProject(scanId: string) {
    const res = await api.post(`/scans/${scanId}/rescan`);
    return res.data;
  },

  async uploadZip(formData: FormData) {
    const res = await api.post('/scans/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data;
  },

  async scanGitHub(data: {
    repo_url: string;
    branch?: string;
    commit?: string;
    auth_token?: string;
    dast_target_url?: string;
    enable_sast?: boolean;
    enable_secrets?: boolean;
    enable_dependencies?: boolean;
    enable_dast?: boolean;
    enable_governance?: boolean;
    enable_ai_review?: boolean;
  }) {
    const res = await api.post('/scans/github', data);
    return res.data;
  },

  async cancelScan(scanId: string) {
    const res = await api.post(`/scans/${scanId}/cancel`);
    return res.data;
  },

  async deleteScan(scanId: string): Promise<{ status: string; deleted_scan_id: string }> {
    const res = await api.delete(`/scans/${scanId}`);
    return res.data;
  },

  async deleteProject(
    projectName: string
  ): Promise<{ status: string; project_name: string; deleted_scan_ids: string[]; deleted_count: number }> {
    const res = await api.delete('/projects', { params: { project_name: projectName } });
    return res.data;
  },

  // Findings
  async getScanFindings(
    scanId: string,
    filters?: { severity?: string; category?: string; scanner?: string; status?: string; search?: string }
  ): Promise<{ scan_id: string; total: number; findings: Finding[] }> {
    const res = await api.get(`/scans/${scanId}/findings`, { params: filters });
    return res.data;
  },

  async getAllFindings(filters?: { severity?: string; status?: string; search?: string; limit?: number }): Promise<{ total: number; findings: Finding[] }> {
    const res = await api.get('/findings', { params: filters });
    return res.data;
  },

  async updateFindingStatus(
    scanId: string,
    findingId: string,
    newStatus: FindingStatus,
    notes?: string,
    feedbackType?: string
  ) {
    const form = new FormData();
    form.append('new_status', newStatus);
    if (notes) form.append('notes', notes);
    if (feedbackType) form.append('feedback_type', feedbackType);
    const res = await api.post(`/scans/${scanId}/findings/${findingId}/status`, form);
    return res.data;
  },

  async submitFindingFeedback(
    scanId: string,
    findingId: string,
    payload: { feedback_type: string; comment?: string; mark_false_positive?: boolean }
  ) {
    const res = await api.post(`/scans/${scanId}/findings/${findingId}/feedback`, payload);
    return res.data;
  },

  // AI Code Reviews
  async getAiReviews(scanId: string): Promise<AiReviewSummary> {
    const res = await api.get(`/scans/${scanId}/reviews`);
    return res.data;
  },

  async applyReviewAction(
    scanId: string,
    recId: string,
    action: string,
    comment?: string,
    feedbackType?: string
  ) {
    const form = new FormData();
    form.append('action', action);
    if (comment) form.append('comment', comment);
    if (feedbackType) form.append('feedback_type', feedbackType);
    const res = await api.post(`/scans/${scanId}/reviews/${recId}/action`, form);
    return res.data;
  },

  async revalidateRecommendation(
    scanId: string,
    recId: string
  ): Promise<{ status: string; recommendation: AiReviewItem }> {
    const res = await api.post(`/scans/${scanId}/reviews/${recId}/revalidate`);
    return res.data;
  },

  async getScanArtifacts(scanId: string): Promise<ScanArtifacts> {
    const res = await api.get(`/scans/${scanId}/artifacts`);
    return res.data;
  },

  async downloadOriginalZip(scanId: string, projectName?: string) {
    const res = await api.get(`/scans/${scanId}/download-original`, { responseType: 'blob' });
    const safeName = (projectName || scanId).replace(/[^a-zA-Z0-9_-]/g, '_');
    triggerBlobDownload(res.data, `${safeName}_original.zip`);
  },

  async downloadPatchFile(scanId: string, projectName?: string) {
    const res = await api.get(`/scans/${scanId}/download-patch`, { responseType: 'blob' });
    const safeName = (projectName || scanId).replace(/[^a-zA-Z0-9_-]/g, '_');
    triggerBlobDownload(res.data, `${safeName}_fixes.patch`);
  },
  async getDastResults(scanId: string) {
    const res = await api.get(`/scans/${scanId}/dast`);
    return res.data;
  },

  async triggerDast(scanId: string, targetUrl: string) {
    const form = new FormData();
    form.append('target_url', targetUrl);
    const res = await api.post(`/scans/${scanId}/dast`, form);
    return res.data;
  },

  // LLM Governance
  async evaluateGovernance(promptText?: string, responseText?: string, enforceBlocking: boolean = true): Promise<GovernanceEvalResult> {
    const res = await api.post('/governance/evaluate', {
      prompt_text: promptText,
      response_text: responseText,
      enforce_blocking: enforceBlocking,
    });
    return res.data;
  },

  async listGovernancePolicies() {
    const res = await api.get('/governance/policies');
    return res.data;
  },

  async listGovernanceAuditEvents(): Promise<{ total: number; events: GovernanceAuditEvent[] }> {
    const res = await api.get('/governance/events');
    return res.data;
  },

  // Reports
  getReportPdfUrl(scanId: string) {
    return `${API_BASE_URL}/api/scans/${scanId}/report?format=pdf`;
  },

  getReportJsonUrl(scanId: string) {
    return `${API_BASE_URL}/api/scans/${scanId}/report?format=json`;
  },

  async getReportJson(scanId: string) {
    const res = await api.get(`/scans/${scanId}/report`, { params: { format: 'json' } });
    return res.data;
  },

  async downloadReportPdf(scanId: string, projectName?: string) {
    const res = await api.get(`/scans/${scanId}/report`, {
      params: { format: 'pdf' },
      responseType: 'blob',
    });
    const safeName = (projectName || scanId).replace(/[^a-zA-Z0-9_-]/g, '_');
    triggerBlobDownload(res.data, `Security_Report_${safeName}.pdf`);
  },

  async downloadReportJson(scanId: string, projectName?: string) {
    const res = await api.get(`/scans/${scanId}/report`, {
      params: { format: 'json' },
      responseType: 'blob',
    });
    const safeName = (projectName || scanId).replace(/[^a-zA-Z0-9_-]/g, '_');
    triggerBlobDownload(res.data, `Security_Report_${safeName}.json`);
  },

  // Remediation, Verification & Rollback
  async remediateScan(
    scanId: string,
    payload?: { finding_ids?: string[]; recommendation_ids?: string[] }
  ): Promise<RemediationResponse> {
    const res = await api.post(`/scans/${scanId}/remediate`, payload || {});
    return res.data;
  },

  async getRemediationHistory(scanId: string) {
    const res = await api.get(`/scans/${scanId}/remediate/history`);
    return res.data;
  },

  async rollbackRemediation(scanId: string, changeId?: string) {
    const res = await api.post(`/scans/${scanId}/remediate/rollback`, changeId ? { change_id: changeId } : {});
    return res.data;
  },

  async downloadFixedZip(scanId: string, projectName?: string) {
    const res = await api.get(`/scans/${scanId}/download-fixed`, {
      responseType: 'blob',
    });
    const safeName = (projectName || 'codebase').replace(/[^a-zA-Z0-9_-]/g, '_');
    triggerBlobDownload(res.data, `${safeName}_remediated.zip`);
  },

  // System Settings
  async getSettings() {
    const res = await api.get('/settings');
    return res.data;
  },

  async updateSettings(settingsData: any) {
    const res = await api.post('/settings', settingsData);
    return res.data;
  },
};

