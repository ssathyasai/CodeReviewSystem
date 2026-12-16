import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, ArrowUpDown } from 'lucide-react';
import type { Finding } from '../../types';
import { SeverityBadge } from '../SeverityBadge';
import { StatusBadge } from '../StatusBadge';
import { SEVERITY_ORDER } from '../../utils/findingHelpers';

interface Props {
  findings: Finding[];
  selectedFindingId?: string | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectFinding: (finding: Finding) => void;
}

type SortField = 'severity' | 'title' | 'file_path' | 'line_number' | 'status';

export const ProblemsPanel: React.FC<Props> = ({
  findings,
  selectedFindingId,
  collapsed,
  onToggleCollapse,
  onSelectFinding,
}) => {
  const [search, setSearch] = useState('');
  const [sevFilter, setSevFilter] = useState('ALL');
  const [sortField, setSortField] = useState<SortField>('severity');
  const [sortAsc, setSortAsc] = useState(true);
  const [panelHeight, setPanelHeight] = useState<number>(136); // Capped <= 150px initially
  const activeRowRef = useRef<HTMLTableRowElement | null>(null);
  const draggingRef = useRef<{ startY: number; startH: number } | null>(null);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      const deltaY = draggingRef.current.startY - e.clientY;
      const nextH = Math.max(84, Math.min(360, draggingRef.current.startH + deltaY));
      setPanelHeight(nextH);
    };
    const onUp = () => {
      draggingRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  useEffect(() => {
    if (!collapsed && selectedFindingId) {
      activeRowRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedFindingId, collapsed]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return findings
      .filter((f) => {
        if (sevFilter !== 'ALL' && f.severity !== sevFilter) return false;
        if (q && !`${f.title} ${f.file_path || ''} ${f.rule_id} ${f.status}`.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortField === 'severity') {
          cmp = (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9);
        } else if (sortField === 'line_number') {
          cmp = (a.line_number || 0) - (b.line_number || 0);
        } else {
          cmp = String(a[sortField] || '').localeCompare(String(b[sortField] || ''));
        }
        return sortAsc ? cmp : -cmp;
      });
  }, [findings, search, sevFilter, sortField, sortAsc]);

  const toggleSort = (field: SortField) => {
    if (sortField === field) setSortAsc((p) => !p);
    else {
      setSortField(field);
      setSortAsc(true);
    }
  };

  return (
    <div className="bg-white flex flex-col shrink-0 relative">
      {/* Draggable Upper Border Handle */}
      <div
        onMouseDown={(e) => {
          if (collapsed) return;
          e.preventDefault();
          draggingRef.current = { startY: e.clientY, startH: panelHeight };
        }}
        className={`h-1.5 w-full border-t border-[#E2E8F0] transition-colors ${
          collapsed ? 'cursor-default bg-[#F8FAFC]' : 'cursor-row-resize hover:bg-[#2563EB]/30 bg-[#F8FAFC]'
        }`}
        title={collapsed ? undefined : 'Drag upper border to resize Problems panel'}
      />

      {/* Problems Header Bar */}
      <div className="px-3 py-1 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onToggleCollapse}
          className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#0F172A] cursor-pointer"
        >
          {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          <span>Problems ({filtered.length})</span>
        </button>

        {!collapsed && (
          <div className="flex items-center gap-2">
            <div className="relative w-48">
              <Search className="w-3 h-3 text-[#64748B] absolute left-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter problems..."
                aria-label="Filter problems"
                className="w-full pl-6 pr-2 py-0.5 text-xs bg-white border border-[#E2E8F0] rounded text-[#0F172A] focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <select
              value={sevFilter}
              onChange={(e) => setSevFilter(e.target.value)}
              aria-label="Filter problems by severity"
              className="px-2 py-0.5 text-xs bg-white border border-[#E2E8F0] rounded text-[#0F172A] cursor-pointer"
            >
              <option value="ALL">All Severities</option>
              {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Collapsible Resizable Table Body */}
      {!collapsed && (
        <div style={{ height: `${panelHeight}px` }} className="overflow-auto">
          {filtered.length === 0 ? (
            <div className="p-5 text-center text-[13px] text-[#64748B]">
              No problems matching the current filter.
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-[13px]">
              <thead className="sticky top-0 bg-[#F8FAFC] z-10 border-b border-[#E2E8F0] text-xs text-[#64748B]">
                <tr>
                  {(
                    [
                      ['severity', 'Severity'],
                      ['title', 'Issue'],
                      ['file_path', 'File'],
                      ['line_number', 'Line'],
                      ['status', 'Status'],
                    ] as Array<[SortField, string]>
                  ).map(([field, label]) => (
                    <th key={field} className="py-1 px-3 font-semibold">
                      <button
                        type="button"
                        onClick={() => toggleSort(field)}
                        className="inline-flex items-center gap-1 hover:text-[#0F172A] cursor-pointer"
                      >
                        <span>{label}</span>
                        <ArrowUpDown className="w-3 h-3 opacity-60" />
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {filtered.map((f) => {
                  const active = f.id === selectedFindingId;
                  return (
                    <tr
                      key={f.id}
                      ref={active ? activeRowRef : undefined}
                      onClick={() => onSelectFinding(f)}
                      className={`cursor-pointer ${
                        active ? 'bg-blue-50 text-[#0F172A]' : 'hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <td className="py-1 px-3 whitespace-nowrap">
                        <SeverityBadge severity={f.severity} size="sm" />
                      </td>
                      <td className="py-1 px-3 font-medium text-[#0F172A] max-w-[340px] truncate">
                        {f.title}
                      </td>
                      <td className="py-1 px-3 font-mono text-[12px] text-[#64748B] max-w-[220px] truncate">
                        {f.file_path || 'Runtime'}
                      </td>
                      <td className="py-1 px-3 font-mono text-[12px] text-[#64748B]">
                        {f.line_number ?? '—'}
                      </td>
                      <td className="py-1 px-3 whitespace-nowrap">
                        <StatusBadge status={f.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
};
