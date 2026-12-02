import React from 'react';
import { PortalHeaderBar } from '@/components/portal/PortalHeaderBar';

export default function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="density-portal min-h-safe-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] w-full max-w-full overflow-x-clip">
      <PortalHeaderBar />

      <main className="flex-1 w-full max-w-2xl mx-auto px-3 sm:px-5 py-4 flex flex-col gap-4 min-w-0">
        {children}
      </main>
    </div>
  );
}
