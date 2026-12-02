'use client';

import React, { useState } from 'react';
import { BarChart3, PieChart } from 'lucide-react';
import { formatCents, type ReportTrendsResponse } from '@/lib/api-client';
import { Card, CardHeader, CardTitle } from './Card';

export interface RevenueTrendChartProps {
  buckets: ReportTrendsResponse['buckets'];
  className?: string;
}

export function RevenueTrendChart({
  buckets,
  className = '',
}: RevenueTrendChartProps) {
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  const safeBuckets = buckets.length > 0 ? buckets : [];
  const maxRevenue = Math.max(
    100,
    ...safeBuckets.map((b) => Math.max(0, b.revenue_cents)),
  );
  const activeIdx =
    selectedIdx !== null && safeBuckets[selectedIdx]
      ? selectedIdx
      : safeBuckets.length > 0
        ? safeBuckets.length - 1
        : null;
  const activeBucket = activeIdx !== null ? safeBuckets[activeIdx] : null;

  const svgWidth = 560;
  const svgHeight = 190;
  const padLeft = 12;
  const padRight = 12;
  const padTop = 18;
  const padBottom = 28;
  const plotWidth = svgWidth - padLeft - padRight;
  const plotHeight = svgHeight - padTop - padBottom;
  const count = Math.max(1, safeBuckets.length);
  const slotWidth = plotWidth / count;
  const barWidth = Math.min(44, Math.max(14, slotWidth * 0.56));

  return (
    <Card density="compact" padding="md" className={`flex flex-col gap-3 ${className}`.trim()}>
      <CardHeader className="mb-0">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
          <CardTitle>Shop Sales Over Time</CardTitle>
        </div>
        {activeBucket && (
          <div className="text-right tabular-nums">
            <div className="text-xs font-bold text-[var(--text-primary)]">
              {activeBucket.label}: {formatCents(activeBucket.revenue_cents)}
            </div>
            <div className="text-xs font-medium text-[var(--text-secondary)]">
              {activeBucket.ro_count} RO{activeBucket.ro_count === 1 ? '' : 's'} ·{' '}
              {activeBucket.gp_pct.toFixed(1)}% GP
            </div>
          </div>
        )}
      </CardHeader>

      {safeBuckets.length === 0 ? (
        <p className="text-sm text-[var(--text-secondary)] py-6 text-center">
          No closed or active sales buckets in this date range yet.
        </p>
      ) : (
        <div className="w-full overflow-hidden">
          <svg
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            aria-hidden="true"
            className="w-full h-auto block"
          >
            {/* Baseline & Midline */}
            <line
              x1={padLeft}
              y1={padTop + plotHeight / 2}
              x2={svgWidth - padRight}
              y2={padTop + plotHeight / 2}
              stroke="var(--border-subtle)"
              strokeDasharray="4 4"
              strokeWidth={1}
            />
            <line
              x1={padLeft}
              y1={padTop + plotHeight}
              x2={svgWidth - padRight}
              y2={padTop + plotHeight}
              stroke="var(--border-strong)"
              strokeWidth={1.5}
            />

            {safeBuckets.map((bucket, idx) => {
              const xCenter = padLeft + idx * slotWidth + slotWidth / 2;
              const x = xCenter - barWidth / 2;
              const totalH = Math.max(
                bucket.revenue_cents > 0 ? 4 : 0,
                (bucket.revenue_cents / maxRevenue) * plotHeight,
              );
              const partsH =
                bucket.revenue_cents > 0
                  ? (bucket.parts_cents / bucket.revenue_cents) * totalH
                  : 0;
              const laborH = Math.max(0, totalH - partsH);
              const yTop = padTop + plotHeight - totalH;
              const isActive = activeIdx === idx;

              return (
                <g
                  key={`${bucket.period_start}-${idx}`}
                  className="cursor-pointer"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => setSelectedIdx(idx)}
                >
                  {isActive && (
                    <rect
                      x={x - 4}
                      y={padTop}
                      width={barWidth + 8}
                      height={plotHeight}
                      rx={6}
                      fill="var(--bg-surface-alt)"
                    />
                  )}
                  {/* Labor portion (top) */}
                  {laborH > 0 && (
                    <rect
                      x={x}
                      y={yTop}
                      width={barWidth}
                      height={laborH}
                      rx={3}
                      fill="var(--accent-solid)"
                    />
                  )}
                  {/* Parts portion (bottom) */}
                  {partsH > 0 && (
                    <rect
                      x={x}
                      y={yTop + laborH}
                      width={barWidth}
                      height={partsH}
                      rx={2}
                      fill="var(--pass-solid)"
                    />
                  )}
                  <text
                    x={xCenter}
                    y={svgHeight - 8}
                    textAnchor="middle"
                    fontSize={12}
                    fontWeight={isActive ? 700 : 500}
                    fill="var(--text-secondary)"
                  >
                    {bucket.label}
                  </text>
                </g>
              );
            })}
          </svg>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-sm inline-block bg-[var(--accent-solid)]"
                  aria-hidden="true"
                />
                <span>Labor</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-sm inline-block bg-[var(--pass-solid)]"
                  aria-hidden="true"
                />
                <span>Parts</span>
              </span>
            </div>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Select time period">
              {safeBuckets.map((bucket, idx) => (
                <button
                  key={`btn-${bucket.period_start}-${idx}`}
                  type="button"
                  onClick={() => setSelectedIdx(idx)}
                  aria-pressed={activeIdx === idx}
                  className={[
                    'px-2 py-1 rounded text-xs font-semibold cursor-pointer border',
                    activeIdx === idx
                      ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border-[var(--accent-solid)]'
                      : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:bg-[var(--bg-surface-alt)]',
                  ].join(' ')}
                >
                  {bucket.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

export interface RevenueMixBarProps {
  mix: ReportTrendsResponse['mix'];
  className?: string;
}

export function RevenueMixBar({ mix, className = '' }: RevenueMixBarProps) {
  const total = Math.max(
    0,
    mix.parts_cents + mix.labor_cents + mix.fees_sublet_cents,
  );
  const partsPct = total > 0 ? (mix.parts_cents / total) * 100 : 0;
  const laborPct = total > 0 ? (mix.labor_cents / total) * 100 : 0;
  const feesPct = total > 0 ? Math.max(0, 100 - partsPct - laborPct) : 0;

  return (
    <Card density="compact" padding="md" className={`flex flex-col gap-3 ${className}`.trim()}>
      <CardHeader className="mb-0">
        <div className="flex items-center gap-2">
          <PieChart className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
          <CardTitle>Parts vs. Labor Breakdown</CardTitle>
        </div>
        <span className="text-sm font-bold tabular-nums text-[var(--text-primary)]">
          {formatCents(total)}
        </span>
      </CardHeader>

      <div
        className="w-full h-5 rounded-full overflow-hidden border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] flex"
        role="img"
        aria-label={`Parts ${partsPct.toFixed(0)}%, Labor ${laborPct.toFixed(0)}%, Fees & Sublet ${feesPct.toFixed(0)}%`}
      >
        {partsPct > 0 && (
          <div
            style={{ width: `${partsPct}%` }}
            className="h-full bg-[var(--pass-solid)]"
          />
        )}
        {laborPct > 0 && (
          <div
            style={{ width: `${laborPct}%` }}
            className="h-full bg-[var(--accent-solid)]"
          />
        )}
        {feesPct > 0 && (
          <div
            style={{ width: `${feesPct}%` }}
            className="h-full bg-[var(--monitor-solid)]"
          />
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs tabular-nums">
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
          <div className="flex items-center gap-1.5 text-[var(--text-secondary)] font-medium">
            <span className="h-2.5 w-2.5 rounded-sm bg-[var(--pass-solid)]" aria-hidden="true" />
            <span>Parts</span>
          </div>
          <div className="text-sm font-bold text-[var(--text-primary)] mt-1">
            {formatCents(mix.parts_cents)} ({partsPct.toFixed(1)}%)
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
          <div className="flex items-center gap-1.5 text-[var(--text-secondary)] font-medium">
            <span className="h-2.5 w-2.5 rounded-sm bg-[var(--accent-solid)]" aria-hidden="true" />
            <span>Labor</span>
          </div>
          <div className="text-sm font-bold text-[var(--text-primary)] mt-1">
            {formatCents(mix.labor_cents)} ({laborPct.toFixed(1)}%)
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
          <div className="flex items-center gap-1.5 text-[var(--text-secondary)] font-medium">
            <span className="h-2.5 w-2.5 rounded-sm bg-[var(--monitor-solid)]" aria-hidden="true" />
            <span>Fees &amp; Sublet</span>
          </div>
          <div className="text-sm font-bold text-[var(--text-primary)] mt-1">
            {formatCents(mix.fees_sublet_cents)} ({feesPct.toFixed(1)}%)
          </div>
        </div>
      </div>
    </Card>
  );
}

export interface ReportChartsProps {
  trends: ReportTrendsResponse | null | undefined;
  className?: string;
}

export function ReportCharts({ trends, className = '' }: ReportChartsProps) {
  if (!trends) return null;

  return (
    <div
      data-testid="z30-report-charts"
      className={`grid grid-cols-1 lg:grid-cols-12 gap-4 ${className}`.trim()}
    >
      <div className="lg:col-span-7">
        <RevenueTrendChart buckets={trends.buckets} />
      </div>
      <div className="lg:col-span-5">
        <RevenueMixBar mix={trends.mix} />
      </div>
    </div>
  );
}
