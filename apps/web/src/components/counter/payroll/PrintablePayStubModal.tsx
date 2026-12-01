'use client';

import React from 'react';
import { Printer, ShieldAlert } from 'lucide-react';
import { Badge, Button, ModalSheet } from '@/components/ui';
import type { PayrollPeriod, PayrollPeriodLine } from '@/lib/api-client';
import {
  PAYROLL_STATUTORY_DISCLAIMER_TEXT,
  PAYROLL_STATUS_BADGE_MAP,
  formatBpsAsPercentBigInt,
  formatCentsBigInt,
  formatHoursNumberBigInt,
  formatMinutesAsHoursBigInt,
  getPayPlanLabel,
} from '@/lib/payroll-format';

export interface PrintablePayStubModalProps {
  open: boolean;
  onClose: () => void;
  shopName: string;
  period: PayrollPeriod | null;
  line: PayrollPeriodLine | null;
  disclaimer?: string;
}

export function PrintablePayStubModal({
  open,
  onClose,
  shopName,
  period,
  line,
  disclaimer,
}: PrintablePayStubModalProps) {
  if (!period || !line) {
    return (
      <ModalSheet
        open={open}
        onClose={onClose}
        title="Printable Pay Summary"
        testId="z63-pay-stub-modal"
      >
        <div data-testid="z63-printable-stub-modal" className="text-sm text-[var(--text-secondary)]">
          No pay stub selected.
        </div>
      </ModalSheet>
    );
  }

  const statusMeta = PAYROLL_STATUS_BADGE_MAP[line.status] ?? {
    label: line.status,
    variant: 'neutral' as const,
  };

  const earningRows: Array<{ label: string; cents: number }> = [
    { label: 'Flat-Rate / Piecework Earnings', cents: line.piece_earnings_cents },
    { label: 'Regular Hourly Earnings', cents: line.hourly_earnings_cents },
    { label: 'Overtime Earnings', cents: line.overtime_earnings_cents },
    { label: 'Weekly Guarantee Top-Up', cents: line.guarantee_topup_cents },
    { label: 'Efficiency Tier Bonus', cents: line.efficiency_bonus_cents },
    { label: 'Base Period Salary', cents: line.salary_cents },
    { label: 'Sales / GP Commission', cents: line.commission_cents },
    { label: 'Commission Draw Top-Up', cents: line.draw_topup_cents },
    { label: 'CA § 226.2 Non-Productive Time Pay', cents: line.non_productive_pay_cents },
    { label: 'CA § 226.2 Paid Rest Break Pay', cents: line.rest_break_pay_cents },
  ].filter((row) => row.cents !== 0);

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Pay Summary · ${line.employee_name}`}
      description={`${shopName} · ${period.period_start} to ${period.period_end}`}
      size="lg"
      testId="z63-pay-stub-modal"
      footer={
        <div className="no-print flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => window.print()}
            leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
            data-testid="print-pay-stub-btn"
          >
            Print Pay Stub
          </Button>
        </div>
      }
    >
      <div
        data-testid="z63-printable-stub-modal"
        className="flex flex-col gap-4 text-xs sm:text-sm"
      >
        {/* Header Metadata */}
        <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-base font-bold text-[var(--text-primary)]">{shopName}</div>
            <div className="text-xs text-[var(--text-secondary)]">
              {line.employee_name} ({line.role_code}) · Plan:{' '}
              <strong>{getPayPlanLabel(line.pay_plan_type)}</strong>
            </div>
            {line.payroll_external_id && (
              <div className="text-[11px] text-[var(--text-muted)] mono-code mt-0.5">
                External Payroll ID: {line.payroll_external_id}
              </div>
            )}
          </div>
          <div className="flex flex-col items-end gap-1 tabular-nums">
            <Badge variant={statusMeta.variant} solid>
              {statusMeta.label}
            </Badge>
            <div className="text-xs text-[var(--text-secondary)]">
              {period.period_start} → {period.period_end} ({period.cadence})
            </div>
            <div className="text-lg font-extrabold text-[var(--text-primary)]">
              Gross: {formatCentsBigInt(line.gross_pay_cents)}
            </div>
          </div>
        </div>

        {/* CA § 226.2 Time & Production Separation Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 tabular-nums">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] p-2.5">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">Billed Hrs</div>
            <div className="font-bold text-[var(--text-primary)] mt-0.5">
              {formatHoursNumberBigInt(line.billed_hours)}h
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] p-2.5">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">Flagged Hrs</div>
            <div className="font-bold text-[var(--accent-primary)] mt-0.5">
              {formatHoursNumberBigInt(line.flagged_hours)}h
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] p-2.5">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">Productive</div>
            <div className="font-bold text-[var(--text-primary)] mt-0.5">
              {formatMinutesAsHoursBigInt(line.productive_minutes)}h
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] p-2.5">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">Non-Prod</div>
            <div className="font-bold text-[var(--text-primary)] mt-0.5">
              {formatMinutesAsHoursBigInt(line.non_productive_minutes)}h
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] p-2.5">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">Rest Break</div>
            <div className="font-bold text-[var(--text-primary)] mt-0.5">
              {line.rest_break_minutes}m
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] p-2.5">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">Unpaid Meal</div>
            <div className="font-bold text-[var(--text-primary)] mt-0.5">
              {line.unpaid_meal_minutes}m
            </div>
          </div>
        </div>

        {/* Itemized Earnings */}
        <div className="rounded-lg border border-[var(--border-strong)] overflow-hidden">
          <div className="bg-[var(--bg-surface-alt)] px-3 py-2 text-xs font-bold text-[var(--text-secondary)] flex items-center justify-between">
            <span>Itemized Gross Earnings Breakdown</span>
            <span className="tabular-nums">
              Efficiency: {formatBpsAsPercentBigInt(line.efficiency_bps)}
            </span>
          </div>
          <div className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
            {earningRows.length === 0 ? (
              <div className="px-3 py-2 text-xs text-[var(--text-muted)]">
                $0.00 base/piece/commission earnings recorded for this period.
              </div>
            ) : (
              earningRows.map((row) => (
                <div
                  key={row.label}
                  className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <span className="text-[var(--text-primary)]">{row.label}</span>
                  <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                    {formatCentsBigInt(row.cents)}
                  </span>
                </div>
              ))
            )}
            {line.commission_basis_cents > 0 && (
              <div className="px-3 py-2 flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)] bg-[var(--bg-surface)]">
                <span>
                  Commission Eligible Basis (Realized GP:{' '}
                  {formatBpsAsPercentBigInt(line.realized_gp_bps)})
                </span>
                <span className="tabular-nums">
                  {formatCentsBigInt(line.commission_basis_cents)}
                </span>
              </div>
            )}
            {(line.adjustment_cents !== 0 || line.adjustment_hours !== 0 || line.adjustment_reason) && (
              <div className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-[var(--monitor-bg)] text-[var(--monitor-fg)]">
                <span>
                  Manual Adjustment ({formatHoursNumberBigInt(line.adjustment_hours)}h)
                  {line.adjustment_reason ? ` — ${line.adjustment_reason}` : ''}
                </span>
                <span className="font-bold tabular-nums">
                  {formatCentsBigInt(line.adjustment_cents)}
                </span>
              </div>
            )}
            <div className="px-3 py-2.5 flex items-center justify-between gap-2 text-sm font-extrabold bg-[var(--bg-surface)]">
              <span>Gross Period Summary Total</span>
              <span className="tabular-nums">{formatCentsBigInt(line.gross_pay_cents)}</span>
            </div>
          </div>
        </div>

        {/* Job Breakdown */}
        {line.job_breakdown.length > 0 && (
          <div className="rounded-lg border border-[var(--border-strong)] overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[var(--bg-surface-alt)] text-[var(--text-secondary)] border-b border-[var(--border-subtle)]">
                  <th className="py-2 px-3">RO #</th>
                  <th className="py-2 px-3">Vehicle &amp; Job</th>
                  <th className="py-2 px-3 text-right">Flagged Hrs</th>
                  <th className="py-2 px-3 text-right">Earnings</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {line.job_breakdown.map((job, idx) => (
                  <tr key={`${job.job_id ?? job.ro_number}-${idx}`}>
                    <td className="py-1.5 px-3 font-semibold mono-code whitespace-nowrap">
                      #{job.ro_number}
                    </td>
                    <td className="py-1.5 px-3">
                      <div className="font-semibold text-[var(--text-primary)]">
                        {job.job_title}
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        {job.vehicle_label}
                        {job.override_reason ? ` · Note: ${job.override_reason}` : ''}
                      </div>
                    </td>
                    <td className="py-1.5 px-3 text-right tabular-nums whitespace-nowrap">
                      {formatHoursNumberBigInt(job.flagged_hours)}h
                    </td>
                    <td className="py-1.5 px-3 text-right font-semibold tabular-nums whitespace-nowrap">
                      {formatCentsBigInt(job.line_earnings_cents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Statutory Disclaimer */}
        <div className="rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-3 text-xs flex items-start gap-2">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{disclaimer || PAYROLL_STATUTORY_DISCLAIMER_TEXT}</span>
        </div>
      </div>
    </ModalSheet>
  );
}
