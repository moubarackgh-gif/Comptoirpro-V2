import React from 'react';

interface BrandMarkProps {
  compact?: boolean;
}

export const BrandMark: React.FC<BrandMarkProps> = ({ compact = false }) => {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
      <img
        src="/icons/pwa-192x192.png"
        alt=""
        width={30}
        height={30}
        aria-hidden="true"
        className="w-[30px] h-[30px] shrink-0 rounded-lg border border-amber-500/30 object-cover"
      />
      {!compact && (
        <span className="font-display text-lg font-bold tracking-tight text-slate-900">
          COMPTOIRPRO
        </span>
      )}
    </span>
  );
};
