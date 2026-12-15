import React from 'react';

const KEYWORDS = new Set([
  'import', 'from', 'def', 'async', 'await', 'return', 'class', 'if', 'elif', 'else',
  'for', 'while', 'try', 'except', 'finally', 'with', 'as', 'raise', 'pass', 'break',
  'continue', 'in', 'is', 'not', 'and', 'or', 'lambda', 'None', 'True', 'False',
  'const', 'let', 'var', 'function', 'export', 'default', 'interface', 'type', 'new',
  'switch', 'case', 'public', 'private', 'static', 'void', 'package', 'struct', 'func',
]);

export function highlightCodeLine(line: string): React.ReactNode {
  if (!line) return ' ';
  const trimmed = line.trim();
  if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
    return <span className="text-[#64748B] italic">{line}</span>;
  }

  // Lightweight safe tokenizer for keywords, strings, and numbers
  const tokenRegex = /(['"`](?:\\.|[^'"`\\])*['"`]|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const tok = match[0];
    if (tok.startsWith("'") || tok.startsWith('"') || tok.startsWith('`')) {
      parts.push(
        <span key={idx++} className="text-[#16A34A]">
          {tok}
        </span>
      );
    } else if (/^\d/.test(tok)) {
      parts.push(
        <span key={idx++} className="text-[#D97706]">
          {tok}
        </span>
      );
    } else if (KEYWORDS.has(tok)) {
      parts.push(
        <span key={idx++} className="text-[#2563EB] font-medium">
          {tok}
        </span>
      );
    } else {
      parts.push(tok);
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts;
}

export interface LineMarker {
  id: string;
  severity: string;
  title: string;
}

interface CodeViewerProps {
  code: string;
  startLine?: number;
  highlightLines?: number[];
  activeLine?: number | null;
  markersByLine?: Record<number, LineMarker[]>;
  onLineClick?: (lineNumber: number) => void;
  maxHeightClass?: string;
}

export const SyntaxCodeBlock: React.FC<CodeViewerProps> = ({
  code,
  startLine = 1,
  highlightLines = [],
  activeLine = null,
  markersByLine = {},
  onLineClick,
  maxHeightClass = 'max-h-[420px]',
}) => {
  const lines = (code || '').split('\n');
  const highlightSet = new Set(highlightLines);

  return (
    <div className={`border border-[#E2E8F0] rounded-md bg-white overflow-auto font-mono text-[12px] leading-5 ${maxHeightClass}`}>
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, idx) => {
            const lineNum = startLine + idx;
            const markers = markersByLine[lineNum] || [];
            const isHighlighted = highlightSet.has(lineNum) || markers.length > 0;
            const isFocused = activeLine === lineNum;

            return (
              <tr
                key={lineNum}
                id={`code-line-${lineNum}`}
                onClick={() => onLineClick?.(lineNum)}
                className={`${onLineClick ? 'cursor-pointer' : ''} ${
                  isFocused
                    ? 'bg-amber-100/80'
                    : isHighlighted
                    ? 'bg-red-50/80'
                    : 'hover:bg-[#F8FAFC]'
                }`}
              >
                <td className="w-12 select-none text-right pr-2.5 pl-2 py-0.5 text-[11px] text-[#64748B] bg-[#F8FAFC] border-r border-[#E2E8F0] align-top">
                  <span className="inline-flex items-center gap-1 justify-end">
                    {markers.length > 0 && (
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-[#DC2626] inline-block"
                        title={markers.map((m) => m.title).join('; ')}
                      />
                    )}
                    {lineNum}
                  </span>
                </td>
                <td className="px-3 py-0.5 whitespace-pre text-[#0F172A] align-top">
                  {highlightCodeLine(line)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

interface DiffLine {
  type: 'context' | 'add' | 'remove' | 'hunk' | 'header';
  oldLineNo: number | null;
  newLineNo: number | null;
  text: string;
}

export function parseUnifiedDiff(diffText: string): DiffLine[] {
  const rawLines = (diffText || '').split('\n');
  const parsed: DiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;

  for (const raw of rawLines) {
    if (raw.startsWith('--- ') || raw.startsWith('+++ ')) {
      parsed.push({ type: 'header', oldLineNo: null, newLineNo: null, text: raw });
    } else if (raw.startsWith('@@')) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (m) {
        oldLine = parseInt(m[1], 10);
        newLine = parseInt(m[2], 10);
      }
      parsed.push({ type: 'hunk', oldLineNo: null, newLineNo: null, text: raw });
    } else if (raw.startsWith('+')) {
      parsed.push({ type: 'add', oldLineNo: null, newLineNo: newLine++, text: raw.slice(1) });
    } else if (raw.startsWith('-')) {
      parsed.push({ type: 'remove', oldLineNo: oldLine++, newLineNo: null, text: raw.slice(1) });
    } else {
      const text = raw.startsWith(' ') ? raw.slice(1) : raw;
      parsed.push({ type: 'context', oldLineNo: oldLine++, newLineNo: newLine++, text });
    }
  }
  return parsed;
}

interface DiffViewerProps {
  diffUnified: string;
  originalCode?: string;
  suggestedCode?: string;
  mode: 'unified' | 'side-by-side';
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  diffUnified,
  originalCode = '',
  suggestedCode = '',
  mode,
}) => {
  const parsed = parseUnifiedDiff(diffUnified);

  if (mode === 'unified') {
    const bodyLines = parsed.filter((l) => l.type !== 'header');
    return (
      <div className="border border-[#E2E8F0] rounded-md bg-white overflow-auto font-mono text-[12px] leading-5 max-h-[380px]">
        <table className="w-full border-collapse">
          <tbody>
            {bodyLines.map((line, idx) => {
              if (line.type === 'hunk') {
                return (
                  <tr key={idx} className="bg-slate-100 text-[#64748B]">
                    <td colSpan={3} className="px-3 py-1 text-[11px] font-medium border-y border-[#E2E8F0]">
                      {line.text}
                    </td>
                  </tr>
                );
              }
              const rowBg =
                line.type === 'add'
                  ? 'bg-emerald-50/90'
                  : line.type === 'remove'
                  ? 'bg-red-50/90'
                  : 'bg-white';
              const gutterBg =
                line.type === 'add'
                  ? 'bg-emerald-100/70 text-[#16A34A]'
                  : line.type === 'remove'
                  ? 'bg-red-100/70 text-[#DC2626]'
                  : 'bg-[#F8FAFC] text-[#64748B]';
              const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
              return (
                <tr key={idx} className={rowBg}>
                  <td className={`w-10 select-none text-right px-2 py-0.5 text-[11px] border-r border-[#E2E8F0] ${gutterBg}`}>
                    {line.oldLineNo ?? ''}
                  </td>
                  <td className={`w-10 select-none text-right px-2 py-0.5 text-[11px] border-r border-[#E2E8F0] ${gutterBg}`}>
                    {line.newLineNo ?? ''}
                  </td>
                  <td className="px-3 py-0.5 whitespace-pre text-[#0F172A]">
                    <span
                      className={`inline-block w-4 select-none font-semibold ${
                        line.type === 'add'
                          ? 'text-[#16A34A]'
                          : line.type === 'remove'
                          ? 'text-[#DC2626]'
                          : 'text-[#64748B]'
                      }`}
                    >
                      {prefix}
                    </span>
                    {highlightCodeLine(line.text)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  // Side-by-side view paired cleanly from unified diff hunks (fallback to raw original/suggested)
  const contentLines = parsed.filter((l) => l.type !== 'header' && l.type !== 'hunk');
  const pairs: Array<{ left?: DiffLine; right?: DiffLine }> = [];
  if (contentLines.length > 0) {
    let i = 0;
    while (i < contentLines.length) {
      const cur = contentLines[i];
      if (cur.type === 'context') {
        pairs.push({ left: cur, right: cur });
        i++;
      } else if (cur.type === 'remove') {
        const removes: DiffLine[] = [];
        const adds: DiffLine[] = [];
        while (i < contentLines.length && contentLines[i].type === 'remove') {
          removes.push(contentLines[i++]);
        }
        while (i < contentLines.length && contentLines[i].type === 'add') {
          adds.push(contentLines[i++]);
        }
        const maxLen = Math.max(removes.length, adds.length);
        for (let k = 0; k < maxLen; k++) {
          pairs.push({ left: removes[k], right: adds[k] });
        }
      } else if (cur.type === 'add') {
        pairs.push({ left: undefined, right: cur });
        i++;
      } else {
        i++;
      }
    }
  } else {
    const leftLines = originalCode.split('\n');
    const rightLines = suggestedCode.split('\n');
    const maxLen = Math.max(leftLines.length, rightLines.length);
    for (let k = 0; k < maxLen; k++) {
      pairs.push({
        left: leftLines[k] !== undefined ? { type: 'remove', oldLineNo: k + 1, newLineNo: null, text: leftLines[k] } : undefined,
        right: rightLines[k] !== undefined ? { type: 'add', oldLineNo: null, newLineNo: k + 1, text: rightLines[k] } : undefined,
      });
    }
  }

  return (
    <div className="border border-[#E2E8F0] rounded-md bg-white overflow-auto font-mono text-[12px] leading-5 max-h-[380px]">
      <div className="grid grid-cols-2 border-b border-[#E2E8F0] bg-[#F8FAFC] text-[11px] font-semibold text-[#64748B]">
        <div className="px-3 py-1.5 border-r border-[#E2E8F0]">Original Source</div>
        <div className="px-3 py-1.5">Suggested Modification</div>
      </div>
      <table className="w-full border-collapse table-fixed">
        <tbody>
          {pairs.map((p, idx) => (
            <tr key={idx} className="border-b border-slate-100 last:border-b-0">
              <td
                className={`w-10 select-none text-right px-2 py-0.5 text-[11px] border-r border-[#E2E8F0] ${
                  p.left?.type === 'remove' ? 'bg-red-100/70 text-[#DC2626]' : 'bg-[#F8FAFC] text-[#64748B]'
                }`}
              >
                {p.left?.oldLineNo ?? ''}
              </td>
              <td
                className={`w-1/2 px-2.5 py-0.5 whitespace-pre overflow-x-auto border-r border-[#E2E8F0] text-[#0F172A] ${
                  p.left?.type === 'remove' ? 'bg-red-50/85' : ''
                }`}
              >
                {p.left ? highlightCodeLine(p.left.text) : ''}
              </td>
              <td
                className={`w-10 select-none text-right px-2 py-0.5 text-[11px] border-r border-[#E2E8F0] ${
                  p.right?.type === 'add' ? 'bg-emerald-100/70 text-[#16A34A]' : 'bg-[#F8FAFC] text-[#64748B]'
                }`}
              >
                {p.right?.newLineNo ?? ''}
              </td>
              <td
                className={`w-1/2 px-2.5 py-0.5 whitespace-pre overflow-x-auto text-[#0F172A] ${
                  p.right?.type === 'add' ? 'bg-emerald-50/85' : ''
                }`}
              >
                {p.right ? highlightCodeLine(p.right.text) : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
