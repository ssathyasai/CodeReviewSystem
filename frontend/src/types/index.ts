export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

export type FindingStatus =
  | 'OPEN'
  | 'FIX_SUGGESTED'
  | 'APPROVED'
  | 'APPLIED'
  | 'VERIFIED'
  | 'FAILED'
  | 'IGNORED'
  | 'FALSE_POSITIVE'
  | 'IN_REVIEW'
  | 'CONFIRMED'
  | 'RESOLVED';

export type ScanStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'PARTIALLY_COMPLETED' | 'FAILED' | 'CANCELLED';

export type ModuleStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'ISSUES_FOUND'
  | 'FAILED'
  | 'SKIPPED'
  | 'NOT_APPLICABLE'
  | 'QUEUED'
  | 'BLOCKED'
  | 'NOT_RUN';

export interface ModuleProgress {
  status: ModuleStatus;
  message?: string;
  elapsed_seconds: number;
  items_analyzed?: number;
  errors?: string[];
}

export interface LanguageStats {
  language: string;
  files_count: number;
  lines_of_code: number;
  percentage: number;
}

export interface FileCoverageSummary {
  total_discovered_files: number;
  eligible_files: number;
  successfully_analyzed_files: number;
  skipped_files: number;
  failed_files: number;
  skip_reasons: Record<string, number>;
  skipped_file_details: Array<{ path: string; reason: string }>;
  failed_file_details: Array<{ path: string; error: string }>;
  lines_analyzed: number;
  languages: string[];
  scan_duration_seconds: number;
}

export interface RiskScoreBreakdown {
  formula: string;
  weights: Record<string, number>;
  active_counts: Record<string, number>;
  excluded_counts: Record<string, number>;
  raw_score: number;
  capped_at: number;
  final_score: number;
}

export interface ScanSummary {
  total_findings: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
  scanners_used: string[];
  languages_detected: string[];
  files_analyzed: number;
  total_lines_of_code: number;
  risk_score: number;
  risk_breakdown?: RiskScoreBreakdown;
  quality_grade?: string;
  file_coverage?: FileCoverageSummary;
  scan_duration_seconds?: number;
}

export interface RemediationResponse {
  success: boolean;
  status: string;
  message?: string;
  scan_id: string;
  change_id?: string;
  files_modified: string[];
  fixes_applied_count: number;
  applied_finding_ids: string[];
  verified_finding_ids: string[];
  failed_finding_ids: string[];
  verification?: Record<string, any>;
  quality_grade: string;
  risk_score: number;
  risk_breakdown?: RiskScoreBreakdown;
  finding_counts_by_status?: Record<string, number>;
  original_workspace_preserved?: boolean;
  remediated_workspace_path?: string;
  download_url: string;
}

export interface Scan {
  id: string;
  project_name: string;
  input_type: 'ZIP' | 'GITHUB';
  source_identifier: string;
  branch_or_commit?: string;
  commit_hash?: string;
  workspace_path?: string;
  remediated_workspace_path?: string;
  remediation_history?: Array<Record<string, any>>;
  last_verification?: Record<string, any>;
  status: ScanStatus;
  progress_percentage: number;
  current_stage: string;
  error_message?: string;
  config: {
    sast: boolean;
    secret_scanning: boolean;
    dependency_scanning: boolean;
    dast: boolean;
    llm_governance: boolean;
    ai_code_review: boolean;
    dast_target_url?: string;
  };
  module_sast: ModuleProgress;
  module_secrets: ModuleProgress;
  module_dependencies: ModuleProgress;
  module_dast: ModuleProgress;
  module_governance: ModuleProgress;
  module_ai_review: ModuleProgress;
  governance_summary?: GovernanceSourceSummary;
  languages: LanguageStats[];
  summary: ScanSummary;
  logs: string[];
  created_at: string;
  started_at?: string;
  completed_at?: string;
}

export interface GovernanceIntegrationMatch {
  provider: string;
  file_path: string;
  line_number: number;
  evidence: string;
  models_detected: string[];
}

export interface GovernanceSourceSummary {
  status_label: 'No LLM Integration Detected' | 'No LLM Security Risks Detected' | 'LLM Security Risks Detected' | string;
  files_scanned: number;
  llm_integrations_detected: number;
  risks_identified: number;
  integrations: GovernanceIntegrationMatch[];
  providers_detected: string[];
  models_detected: string[];
}

export type ValidationStatus = 'VALIDATED' | 'UNVERIFIED' | 'REJECTED' | 'MANUAL_REVIEW_REQUIRED';
export type SuggestionSource = 'AI_GENERATED' | 'DETERMINISTIC' | 'RULE_BASED' | 'MANUAL_REVIEW_REQUIRED';
export type FeedbackType = 'HELPFUL' | 'INCORRECT_FIX' | 'FALSE_POSITIVE' | 'NEEDS_CONTEXT';

export interface Finding {
  id: string;
  scan_id: string;
  title: string;
  description: string;
  severity: Severity;
  category: string;
  scanner: string;
  rule_id: string;
  file_path?: string;
  line_number?: number;
  end_line?: number;
  code_snippet?: string;
  cwe_ids: string[];
  remediation_guidance?: string;
  suggested_fix?: string;
  confidence: string;
  language?: string;
  framework?: string;
  detected_by?: string[];
  status: FindingStatus;
  is_false_positive: boolean;
  contextual_false_positive_likely?: boolean;
  false_positive_reason?: string;
  review_notes?: string;
  user_feedback?: FeedbackType | string;
  feedback_comment?: string;
  feedback_submitted_at?: string;
  created_at: string;
  updated_at: string;
}

export interface PatchSuggestion {
  id: string;
  file_path: string;
  line_start: number;
  line_end: number;
  original_code: string;
  suggested_code: string;
  diff_unified: string;
  explanation: string;
  safety_notes: string;
  applicable_language?: string;
  applicable_framework?: string;
  suggestion_source?: SuggestionSource | string;
  validation_status?: ValidationStatus | string;
  validation_details?: string[];
  allow_deletion?: boolean;
  status: 'PENDING' | 'APPROVE' | 'REJECT' | 'MARK_VERIFIED';
}

export interface AiReviewItem {
  id: string;
  scan_id: string;
  file_path: string;
  line_number: number;
  title: string;
  linked_finding_id?: string;
  severity: string;
  category: string;
  explanation_simple: string;
  issue_explanation?: string;
  root_cause: string;
  patch?: PatchSuggestion;
  maintainability_impact: string;
  confidence_score: number;
  confidence_label?: string;
  applicable_language?: string;
  applicable_framework?: string;
  suggestion_source?: SuggestionSource | string;
  validation_status?: ValidationStatus | string;
  validation_details?: string[];
  human_review_required?: boolean;
  manual_review_reason?: string;
  contextual_false_positive_likely?: boolean;
  false_positive_reason?: string;
  status: 'PENDING' | 'APPROVE' | 'REJECT' | 'MARK_VERIFIED';
  reviewer_comment?: string;
  user_feedback?: FeedbackType | string;
  feedback_comment?: string;
  feedback_submitted_at?: string;
  created_at: string;
}

export interface AiReviewSummary {
  scan_id: string;
  total_recommendations: number;
  approved_count: number;
  rejected_count: number;
  pending_count: number;
  model_used: string;
  provider_status?: string;
  overall_code_quality_grade: string;
  key_strengths: string[];
  top_risks: string[];
  recommendations: AiReviewItem[];
  generated_at: string;
}

export interface DastAlert {
  id: string;
  plugin_id?: string;
  alert_name: string;
  risk: 'HIGH' | 'MEDIUM' | 'LOW' | 'INFORMATIONAL';
  confidence: string;
  url: string;
  param?: string;
  attack_vector?: string;
  evidence?: string;
  description: string;
  solution: string;
  cwe_id?: string;
}

export interface DastEndpoint {
  url: string;
  method: string;
  status_code?: number;
  response_time_ms?: number;
  alerts_count: number;
}

export interface DastResult {
  scan_id: string;
  target_url: string;
  is_authorized: boolean;
  status: string;
  reason?: string;
  spider_endpoints_found: number;
  endpoints: DastEndpoint[];
  alerts: DastAlert[];
  total_alerts: number;
  high_count: number;
  medium_count: number;
  low_count: number;
  info_count: number;
  scan_duration_seconds: number;
  missing_security_headers: string[];
}

export interface GovernanceViolation {
  rule_id: string;
  rule_name: string;
  category: string;
  decision: 'ALLOW' | 'WARN' | 'BLOCK';
  severity: string;
  evidence_snippet: string;
  explanation: string;
}

export interface SensitiveEntityMatch {
  entity_type: string;
  start_pos: number;
  end_pos: number;
  redacted_value: string;
  matched_value_masked: string;
}

export interface GovernanceEvalResult {
  decision: 'ALLOW' | 'WARN' | 'BLOCK';
  violations: GovernanceViolation[];
  detected_entities: SensitiveEntityMatch[];
  sanitized_prompt?: string;
  sanitized_response?: string;
  risk_score: number;
  prompt_injection_detected: boolean;
  secrets_detected: boolean;
  evaluation_time_ms: number;
  timestamp: string;
}

export interface GovernanceAuditEvent {
  id: string;
  scan_id?: string;
  event_type: string;
  decision: string;
  risk_categories: string[];
  violations_count: number;
  sanitized_input_preview?: string;
  timestamp: string;
}

export interface DashboardMetrics {
  total_scans: number;
  completed_scans: number;
  running_scans: number;
  total_vulnerabilities: number;
  critical_count: number;
  high_count: number;
  medium_count: number;
  low_count: number;
  projects_analyzed: number;
  severity_distribution: { name: string; value: number; color: string }[];
  findings_by_language: { language: string; files: number }[];
  vulnerability_trends: { scan_id: string; project: string; critical: number; high: number; medium: number; total: number }[];
  recent_scans: Scan[];
}

export interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  lines?: number;
  extension?: string;
  findings_count: number;
  analysis_status?: 'ANALYZED' | 'SKIPPED' | 'FAILED';
  skip_reason?: string;
  error_detail?: string;
  is_binary?: boolean;
  severity_breakdown?: {
    total: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  children?: FileNode[];
}

export interface FileItem {
  path: string;
  name: string;
  size: number;
  lines: number;
  extension: string;
  findings_count: number;
  analysis_status?: 'ANALYZED' | 'SKIPPED' | 'FAILED';
  skip_reason?: string;
  error_detail?: string;
  is_binary?: boolean;
  severity_breakdown?: {
    total: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
}

export interface ScanArtifacts {
  scan_id: string;
  pdf_available: boolean;
  json_available: boolean;
  original_zip_available: boolean;
  modified_zip_available: boolean;
  patch_file_available: boolean;
  patch_count: number;
}

export interface ScanDirectoryInfo {
  status: string;
  scan_id: string;
  project_name: string;
  input_type: 'ZIP' | 'GITHUB';
  source_identifier: string;
  workspace_path: string;
  total_files: number;
  total_directories: number;
  total_size_bytes: number;
  tree: FileNode;
  files: FileItem[];
}

export interface UserAccount {
  id: string;
  full_name: string;
  email: string;
  created_at: string;
}

export interface AuthResponse {
  access_token: string;
  token_type: string;
  user: UserAccount;
}
