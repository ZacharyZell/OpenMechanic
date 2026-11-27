import React from 'react';
import { ThemeToggle } from '@/components/ui';

export default function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="density-portal min-h-safe-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] w-full max-w-full overflow-x-clip">
      <div className="w-full border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] safe-pt">
        <div className="max-w-2xl mx-auto px-3 sm:px-5 py-2 flex items-center justify-between gap-2 min-w-0">
          <span className="text-sm font-bold text-[var(--text-primary)] truncate">
            Digital Estimate &amp; Inspection
          </span>
          <ThemeToggle size="compact" compactLabel={true} />
        </div>
      </div>

      <main className="flex-1 w-full max-w-2xl mx-auto px-3 sm:px-5 py-4 flex flex-col gap-4 min-w-0">
        {children}
      </main>
    </div>
  );
}
