import type { Finding } from '../types';

export type ModuleCategory = 'Code Quality' | 'SAST' | 'DAST' | 'LLM Governance';

export function getFindingModule(finding: Finding): ModuleCategory {
  const rule = (finding.rule_id || '').toUpperCase();
  const cat = (finding.category || '').toLowerCase();
  const scanner = (finding.scanner || '').toLowerCase();

  if (scanner.includes('governance') || cat.includes('llm') || rule.startsWith('AI-') || rule.startsWith('PROMPT-')) {
    return 'LLM Governance';
  }
  if (scanner.includes('dast') || scanner.includes('zap') || rule.startsWith('DAST-')) {
    return 'DAST';
  }
  if (
    cat.includes('quality') ||
    cat.includes('syntax') ||
    cat.includes('complexity') ||
    rule.startsWith('CODE-') ||
    rule.startsWith('SYNTAX-') ||
    rule.startsWith('MCCABE-') ||
    rule.startsWith('DUP-') ||
    rule.startsWith('UNUSED-') ||
    rule.startsWith('TAUTOLOGY-') ||
    rule.startsWith('ZERO-DIV-') ||
    rule.startsWith('INF-LOOP-') ||
    rule.startsWith('EXCEPT-') ||
    rule.startsWith('FORMAT-') ||
    rule.startsWith('MUTABLE-')
  ) {
    return 'Code Quality';
  }
  return 'SAST';
}

export function formatDuration(seconds?: number | null): string {
  if (seconds === undefined || seconds === null || Number.isNaN(seconds)) return '—';
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}m ${secs}s`;
}

export function formatTimestamp(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const SEVERITY_ORDER: Record<string, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
  INFO: 4,
};

export const SEVERITY_COLORS: Record<string, string> = {
  CRITICAL: '#DC2626',
  HIGH: '#EA580C',
  MEDIUM: '#D97706',
  LOW: '#2563EB',
  INFO: '#64748B',
};
