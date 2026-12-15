import React from 'react';

export type WorkspaceModuleId =
  | 'overview'
  | 'code-review'
  | 'sast'
  | 'dast'
  | 'governance'
  | 'verification'
  | 'reports';

export interface NavModuleItem {
  id: WorkspaceModuleId;
  label: string;
  count?: number;
}

interface Props {
  activeModule: WorkspaceModuleId;
  items: NavModuleItem[];
  onSelect: (id: WorkspaceModuleId) => void;
}

export const ModuleNavigation: React.FC<Props> = ({ activeModule, items, onSelect }) => {
  return (
    <nav
      aria-label="Scan results module navigation"
      className="bg-white border-b border-[#E2E8F0] px-4 flex items-center gap-5 overflow-x-auto shrink-0"
    >
      {items.map((item) => {
        const isActive = activeModule === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            aria-current={isActive ? 'page' : undefined}
            className={`py-2.5 text-[14px] font-medium border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
              isActive
                ? 'border-[#2563EB] text-[#2563EB] font-semibold'
                : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <span>{item.label}</span>
            {item.count !== undefined && (
              <span
                className={`px-1.5 py-0.2 rounded text-[12px] font-mono ${
                  isActive ? 'bg-blue-50 text-[#2563EB]' : 'bg-slate-100 text-[#64748B]'
                }`}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
};
