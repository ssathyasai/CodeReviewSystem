import React from 'react';
import { CodeReviewWorkspace, type FileContentCacheEntry } from './CodeReviewWorkspace';
import type { AiReviewItem, Finding, FindingStatus, ScanDirectoryInfo } from '../../types';

interface Props {
  scanId: string;
  directoryInfo: ScanDirectoryInfo | null;
  findings: Finding[];
  aiReviews: AiReviewItem[];
  selectedFilePath: string;
  openTabs: string[];
  onSelectFile: (path: string) => void;
  onCloseTab: (path: string) => void;
  fileContentCache: Record<string, FileContentCacheEntry>;
  onCacheFileContent: (path: string, entry: FileContentCacheEntry) => void;
  scrollPositionsRef: React.MutableRefObject<Record<string, number>>;
  onApproveRec: (recId: string) => Promise<void>;
  onApplyFix: (finding: Finding, rec?: AiReviewItem | null) => Promise<void>;
  onUpdateStatus: (findingId: string, status: FindingStatus) => Promise<void>;
  onSubmitFeedback: (findingId: string, reason: string) => Promise<void>;
  onRevalidate: (recId: string) => Promise<void>;
}

export const SastWorkspace: React.FC<Props> = (props) => {
  return <CodeReviewWorkspace mode="sast" {...props} />;
};
