import type { Finding } from '../types';

export type ModuleCategory = 'Code Quality' | 'SAST' | 'DAST' | 'LLM Governance';

export function normalizeWorkspacePath(path?: string | null): string {
  return (path || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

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

export function getMonacoLanguage(filePath?: string): string {
  const name = (filePath || '').toLowerCase();
  if (name.endsWith('.py') || name.endsWith('.pyw')) return 'python';
  if (name.endsWith('.ts') || name.endsWith('.tsx')) return 'typescript';
  if (name.endsWith('.js') || name.endsWith('.jsx') || name.endsWith('.mjs')) return 'javascript';
  if (name.endsWith('.json')) return 'json';
  if (name.endsWith('.html') || name.endsWith('.htm')) return 'html';
  if (name.endsWith('.css') || name.endsWith('.scss')) return 'css';
  if (name.endsWith('.yaml') || name.endsWith('.yml')) return 'yaml';
  if (name.endsWith('.md')) return 'markdown';
  if (name.endsWith('.sql')) return 'sql';
  if (name.endsWith('.java')) return 'java';
  if (name.endsWith('.go')) return 'go';
  if (name.endsWith('.php')) return 'php';
  if (name.endsWith('.rb')) return 'ruby';
  if (name.endsWith('.c') || name.endsWith('.h')) return 'c';
  if (name.endsWith('.cpp') || name.endsWith('.hpp') || name.endsWith('.cc')) return 'cpp';
  if (name.endsWith('.cs')) return 'csharp';
  if (name.endsWith('.xml')) return 'xml';
  if (name.endsWith('.sh') || name.endsWith('.bash')) return 'shell';
  return 'plaintext';
}

export function mapOwaspCategory(finding: Finding): string {
  const cat = (finding.category || '').toLowerCase();
  const cwes = (finding.cwe_ids || []).join(',');
  if (cat.includes('injection') || cwes.includes('CWE-89') || cwes.includes('CWE-78') || cwes.includes('CWE-79')) {
    return 'A03:2021 – Injection';
  }
  if (cat.includes('access control') || cwes.includes('CWE-22') || cwes.includes('CWE-639')) {
    return 'A01:2021 – Broken Access Control';
  }
  if (cat.includes('sensitive') || cat.includes('crypto') || cwes.includes('CWE-798') || cwes.includes('CWE-327')) {
    return 'A02:2021 – Cryptographic Failures';
  }
  if (cat.includes('dependency') || cwes.includes('CWE-1395')) {
    return 'A06:2021 – Vulnerable & Outdated Components';
  }
  if (cat.includes('ssrf') || cwes.includes('CWE-918')) {
    return 'A10:2021 – Server-Side Request Forgery';
  }
  if (cat.includes('deserialization') || cwes.includes('CWE-502')) {
    return 'A08:2021 – Software & Data Integrity Failures';
  }
  if (cat.includes('misconfig') || cwes.includes('CWE-489')) {
    return 'A05:2021 – Security Misconfiguration';
  }
  if (cat.includes('ai') || cat.includes('llm')) {
    return 'OWASP LLM Top 10';
  }
  return 'General Security Control';
}

export function getSastSubgroup(finding: Finding): 'Secret Detection' | 'Dependency Analysis' | 'Security Rules' {
  const scanner = (finding.scanner || '').toLowerCase();
  const rule = (finding.rule_id || '').toUpperCase();
  const cat = (finding.category || '').toLowerCase();
  if (scanner.includes('gitleaks') || rule.startsWith('GITLEAKS') || cat.includes('secret')) {
    return 'Secret Detection';
  }
  if (scanner.includes('osv') || scanner.includes('dependency') || cat.includes('dependency') || rule.startsWith('CVE-')) {
    return 'Dependency Analysis';
  }
  return 'Security Rules';
}
