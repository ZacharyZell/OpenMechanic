'use client';

import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, EyeOff, OctagonAlert } from 'lucide-react';
import { Badge } from '@/components/ui';
import { formatCents } from '@/lib/api-client';
import { useCounterShell } from './CounterShell';
import type { NormalizedRoFinancials } from './ro-types';

export interface RoGpStripProps {
  financials: NormalizedRoFinancials;
}

function getGpBadge(gpPercent: number): {
  variant: 'pass' | 'monitor' | 'urgent';
  Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  label: string;
} {
  if (gpPercent >= 50) {
    return { variant: 'pass', Icon: CheckCircle2, label: 'Healthy GP' };
  }
  if (gpPercent >= 40) {
    return { variant: 'monitor', Icon: AlertTriangle, label: 'Watch GP' };
  }
  return { variant: 'urgent', Icon: OctagonAlert, label: 'Low GP' };
}

/**
 * Sticky GP% & Totals Strip (Z1-GP-STRIP).
 * Engineered with tabular-nums and flexible min-width cells so $99,999.99+ totals
 * never truncate, jitter, or overlap scrolled line items below.
 */
export function RoGpStrip({ financials }: RoGpStripProps) {
  const { uiMode } = useCounterShell();
  const [showSimpleMargins, setShowSimpleMargins] = useState(false);
  const cm = financials.counter_metrics;
  const subtotalBeforeTaxCents =
    financials.parts_subtotal_cents +
    financials.labor_subtotal_cents +
    financials.sublet_subtotal_cents +
    financials.fees_subtotal_cents -
    financials.discount_cents;

  const gpStatus = getGpBadge(cm.total_gp_percent);
  const GpIcon = gpStatus.Icon;
  const marginsVisible = uiMode === 'pro' || showSimpleMargins;

  return (
    <section
      aria-label="Live financial margins and estimate totals"
      data-testid="z1-gp-strip"
      className="sticky top-0 z-20 min-w-0 w-full max-w-full rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2.5 shadow-[var(--surface-shadow)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {/* Margin & Rate Metrics */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 min-w-0">
          {marginsVisible ? (
            <>
              <div className="flex items-center gap-1.5 shrink-0">
                <Badge variant={gpStatus.variant} size="md">
                  <GpIcon className="h-3.5 w-3.5 shrink-0" aria-hidden={true} />
                  <span className="tabular-nums font-bold">
                    Total GP {cm.total_gp_percent.toFixed(1)}%
                  </span>
                </Badge>
              </div>

              <div className="flex flex-col min-w-[115px]">
                <span className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wide">
                  Parts Retail / GP
                </span>
                <span className="tabular-nums text-xs sm:text-sm font-bold text-[var(--text-primary)] whitespace-nowrap">
                  {formatCents(cm.parts_retail_cents)} · {cm.parts_gp_percent.toFixed(1)}%
                </span>
              </div>

              <div className="flex flex-col min-w-[115px]">
                <span className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wide">
                  Eff. Labor Rate
                </span>
                <span className="tabular-nums text-xs sm:text-sm font-bold text-[var(--text-primary)] whitespace-nowrap">
                  {formatCents(cm.effective_labor_rate_cents)}/hr ·{' '}
                  {cm.total_billed_hours.toFixed(2)}h
                </span>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex flex-col">
                <span className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wide">
                  Parts &amp; Labor
                </span>
                <span className="tabular-nums text-xs sm:text-sm font-bold text-[var(--text-primary)] whitespace-nowrap">
                  {formatCents(financials.parts_subtotal_cents)} parts ·{' '}
                  {cm.total_billed_hours.toFixed(1)}h labor
                </span>
              </div>
            </div>
          )}

          {uiMode === 'simple' && (
            <button
              type="button"
              onClick={() => setShowSimpleMargins((prev) => !prev)}
              data-testid="ro-toggle-margins-btn"
              className="min-h-[32px] px-2.5 py-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-secondary)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              {showSimpleMargins ? (
                <>
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Hide Shop Margins</span>
                </>
              ) : (
                <>
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Show Shop Margins</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Totals Breakdown */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 justify-end ml-auto">
          <div className="flex flex-col items-end min-w-[88px]">
            <span className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wide">
              Subtotal
            </span>
            <span className="tabular-nums text-xs sm:text-sm font-semibold text-[var(--text-primary)] whitespace-nowrap">
              {formatCents(subtotalBeforeTaxCents)}
            </span>
          </div>

          {financials.cores_subtotal_cents > 0 && (
            <div className="flex flex-col items-end min-w-[72px]">
              <span className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wide">
                Cores
              </span>
              <span className="tabular-nums text-xs sm:text-sm font-semibold text-[var(--text-primary)] whitespace-nowrap">
                {formatCents(financials.cores_subtotal_cents)}
              </span>
            </div>
          )}

          <div className="flex flex-col items-end min-w-[76px]">
            <span className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wide">
              {financials.tax_exempt_applied ? 'Tax (Exempt)' : 'Tax'}
            </span>
            <span className="tabular-nums text-xs sm:text-sm font-semibold text-[var(--text-primary)] whitespace-nowrap">
              {formatCents(financials.tax_cents)}
            </span>
          </div>

          <div className="flex flex-col items-end pl-3 border-l border-[var(--border-subtle)] min-w-[116px]">
            <span className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wide">
              Grand Total
            </span>
            <span
              data-testid="ro-grand-total"
              className="tabular-nums text-base sm:text-lg font-bold text-[var(--text-primary)] whitespace-nowrap"
            >
              {formatCents(financials.grand_total_cents)}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
