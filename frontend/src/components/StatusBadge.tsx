import React from 'react';

interface Props {
  status: string;
  size?: 'xs' | 'sm';
}

export const StatusBadge: React.FC<Props> = ({ status, size = 'xs' }) => {
  const s = (status || 'UNKNOWN').toUpperCase();
  const styles: Record<string, string> = {
    COMPLETED: 'bg-emerald-50 text-[#16A34A] border-emerald-200',
    VERIFIED: 'bg-emerald-50 text-[#16A34A] border-emerald-200',
    VALIDATED: 'bg-emerald-50 text-[#16A34A] border-emerald-200',
    RESOLVED: 'bg-emerald-50 text-[#16A34A] border-emerald-200',
    ANALYZED: 'bg-emerald-50 text-[#16A34A] border-emerald-200',
    PASSED: 'bg-emerald-50 text-[#16A34A] border-emerald-200',
    ISSUES_FOUND: 'bg-amber-50 text-[#D97706] border-amber-200',
    ISSUES_REMAINING: 'bg-amber-50 text-[#D97706] border-amber-200',
    PARTIALLY_COMPLETED: 'bg-amber-50 text-[#D97706] border-amber-200',
    PARTIAL: 'bg-amber-50 text-[#D97706] border-amber-200',
    UNVERIFIED: 'bg-amber-50 text-[#D97706] border-amber-200',
    MANUAL_REVIEW_REQUIRED: 'bg-amber-50 text-[#D97706] border-amber-200',
    RUNNING: 'bg-blue-50 text-[#2563EB] border-blue-200',
    APPROVED: 'bg-blue-50 text-[#2563EB] border-blue-200',
    APPROVE: 'bg-blue-50 text-[#2563EB] border-blue-200',
    APPLIED: 'bg-blue-50 text-[#2563EB] border-blue-200',
    FIX_SUGGESTED: 'bg-blue-50 text-[#2563EB] border-blue-200',
    OPEN: 'bg-orange-50 text-[#EA580C] border-orange-200',
    FAILED: 'bg-red-50 text-[#DC2626] border-red-200',
    REJECTED: 'bg-red-50 text-[#DC2626] border-red-200',
    REJECT: 'bg-red-50 text-[#DC2626] border-red-200',
    SKIPPED: 'bg-slate-100 text-[#64748B] border-[#E2E8F0]',
    NOT_APPLICABLE: 'bg-slate-100 text-[#64748B] border-[#E2E8F0]',
    IGNORED: 'bg-slate-100 text-[#64748B] border-[#E2E8F0]',
    FALSE_POSITIVE: 'bg-slate-100 text-[#64748B] border-[#E2E8F0]',
    PENDING: 'bg-slate-100 text-[#64748B] border-[#E2E8F0]',
  };

  const cls = styles[s] || 'bg-slate-100 text-[#64748B] border-[#E2E8F0]';
  const sizeCls = size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-2 py-0.5 text-[11px]';

  return (
    <span className={`inline-flex items-center font-medium rounded border whitespace-nowrap ${cls} ${sizeCls}`}>
      {s.replace(/_/g, ' ')}
    </span>
  );
};
