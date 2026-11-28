'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { DriverAppShell } from '@/components/ui';
import { VirtualDiagnosisWidget } from '@/components/drivers/VirtualDiagnosisWidget';

export default function DriversDiagnosePage() {
  return (
    <DriverAppShell activeTab="diagnose">
      <div className="flex flex-col gap-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <Link
              href="/drivers"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-primary)] hover:underline mb-1"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Back to Shop Directory</span>
            </Link>
            <h1 className="text-xl sm:text-2xl font-bold text-[var(--text-primary)]">
              Virtual Pre-Diagnosis &amp; Good / Better / Best Estimator
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
              Transparent ballpark ranges built directly from shop pricing
              matrices and state tax rules — never wholesale cost leaks or
              automated hype.
            </p>
          </div>
        </div>

        <VirtualDiagnosisWidget />
      </div>
    </DriverAppShell>
  );
}
