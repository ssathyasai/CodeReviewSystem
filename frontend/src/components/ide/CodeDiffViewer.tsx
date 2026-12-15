import React from 'react';
import { DiffViewer, SyntaxCodeBlock } from '../SyntaxCodeBlock';

interface Props {
  diffUnified?: string;
  originalCode?: string;
  suggestedCode?: string;
  mode?: 'unified' | 'side-by-side' | 'split-code';
}

export const CodeDiffViewer: React.FC<Props> = ({
  diffUnified = '',
  originalCode = '',
  suggestedCode = '',
  mode = 'unified',
}) => {
  if (mode === 'split-code') {
    return (
      <div className="grid grid-cols-1 gap-2">
        <div>
          <div className="text-[11px] font-semibold text-[#DC2626] mb-1">Original</div>
          <SyntaxCodeBlock code={originalCode} maxHeightClass="max-h-40" />
        </div>
        <div>
          <div className="text-[11px] font-semibold text-[#16A34A] mb-1">Suggested</div>
          <SyntaxCodeBlock code={suggestedCode} maxHeightClass="max-h-40" />
        </div>
      </div>
    );
  }

  return (
    <DiffViewer
      diffUnified={diffUnified}
      originalCode={originalCode}
      suggestedCode={suggestedCode}
      mode={mode}
    />
  );
};
