import React from 'react';

export const SkeletonBox: React.FC<{ className?: string }> = ({ className = 'h-4 w-full' }) => (
  <div className={`animate-pulse bg-slate-200/80 rounded ${className}`} />
);

export const ResultsSkeleton: React.FC = () => (
  <div className="p-5 max-w-[1440px] mx-auto space-y-4">
    <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 space-y-3">
      <SkeletonBox className="h-3 w-48" />
      <SkeletonBox className="h-6 w-72" />
      <SkeletonBox className="h-3 w-96" />
    </div>
    <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
      {[0, 1, 2, 3, 4].map((idx) => (
        <div key={idx} className="bg-white border border-[#E2E8F0] rounded-lg p-3.5 space-y-2">
          <SkeletonBox className="h-3 w-20" />
          <SkeletonBox className="h-6 w-16" />
          <SkeletonBox className="h-2.5 w-24" />
        </div>
      ))}
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 h-64 space-y-3">
        <SkeletonBox className="h-4 w-40" />
        <SkeletonBox className="h-44 w-full" />
      </div>
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 h-64 space-y-3">
        <SkeletonBox className="h-4 w-40" />
        <SkeletonBox className="h-44 w-full" />
      </div>
    </div>
  </div>
);
