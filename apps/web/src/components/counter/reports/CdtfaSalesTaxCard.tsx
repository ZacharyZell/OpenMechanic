'use client';

import React from 'react';
import { FileDown, Printer, Receipt } from 'lucide-react';
import { Badge, Button, Card, CardHeader, CardTitle } from '@/components/ui';
import type { SalesTaxReportResponse } from '@/lib/api-client';
import { formatCentsBigInt } from '@/lib/payroll-format';

export interface CdtfaSalesTaxCardProps {
  salesTax: SalesTaxReportResponse | null;
  selectedMonth: string;
  onMonthChange: (month: string) => void;
  onExportCsv: () => void;
}

function getCurrentYearMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

export function CdtfaSalesTaxCard({
  salesTax,
  selectedMonth,
  onMonthChange,
  onExportCsv,
}: CdtfaSalesTaxCardProps) {
  const cdtfa = salesTax?.cdtfa_401a;
  const cats = salesTax?.category_totals;
  const resellers = salesTax?.resellers ?? [];
  const invoiceRows = salesTax?.invoices ?? [];
  const permitNo =
    salesTax?.sellers_permit_no ?? cdtfa?.sellers_permit_no ?? null;

  const categoryRows = cats
    ? [
        {
          label: 'Parts (Taxable)',
          taxStatus: 'Taxable',
          amountCents: cats.parts_taxable_cents,
        },
        {
          label: 'Labor (Repair + Diagnostic Combined)',
          taxStatus: 'Non-Taxable (18 CCR § 1546)',
          amountCents: cats.labor_non_taxable_cents,
        },
        {
          label: 'Shop Supplies',
          taxStatus: 'Separate Category',
          amountCents: cats.shop_supplies_cents,
        },
        {
          label: 'Hazmat / Environmental Fees',
          taxStatus: 'Separate Category',
          amountCents: cats.hazmat_env_fees_cents,
        },
        {
          label: 'Sublet (Taxable)',
          taxStatus: 'Taxable',
          amountCents: cats.sublet_taxable_cents,
        },
        {
          label: 'Sublet (Non-Taxable)',
          taxStatus: 'Non-Taxable',
          amountCents: cats.sublet_non_taxable_cents,
        },
        {
          label: 'Sales to Resellers',
          taxStatus: 'Exempt w/ Resale Cert #',
          amountCents: cats.sales_to_resellers_cents,
        },
        {
          label: 'Discounts',
          taxStatus: 'Reduction',
          amountCents: cats.discounts_cents,
        },
      ]
    : [];

  return (
    <div
      id="sales-tax"
      data-testid="z40-sales-tax"
      className="lg:col-span-12 min-w-0 w-full max-w-full"
    >
      <Card
        density="compact"
        padding="md"
        data-testid="z71-cdtfa-sales-tax"
        className="flex flex-col gap-3 min-w-0 w-full max-w-full"
      >
        <CardHeader className="mb-0 flex-wrap">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Receipt
              className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
              aria-hidden="true"
            />
            <CardTitle>CA CDTFA-401-A Monthly Sales Tax Workbench</CardTitle>
            {permitNo && (
              <Badge variant="outline" mono size="sm">
                Permit #{permitNo}
              </Badge>
            )}
            {cdtfa && (
              <Badge variant="accent" size="sm">
                {cdtfa.period_label}
              </Badge>
            )}
          </div>

          <div className="no-print flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
              <span>Filing Month:</span>
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => onMonthChange(e.target.value)}
                data-testid="sales-tax-month-input"
                className="min-h-[34px] px-2.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] text-base sm:text-xs"
              />
            </label>
            <Button
              type="button"
              variant={selectedMonth === getCurrentYearMonth() ? 'primary' : 'secondary'}
              size="compact"
              onClick={() => onMonthChange(getCurrentYearMonth())}
              data-testid="sales-tax-this-month-btn"
            >
              This Month
            </Button>
            {selectedMonth && (
              <Button
                type="button"
                variant="ghost"
                size="compact"
                onClick={() => onMonthChange('')}
              >
                Use Top Range
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => window.print()}
              leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="print-sales-tax-summary-btn"
            >
              Print 1-Page CDTFA Summary
            </Button>
            <Button
              type="button"
              variant="primary"
              size="compact"
              onClick={onExportCsv}
              leftIcon={<FileDown className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="export-sales-tax-csv-btn"
            >
              Export Flat 1-Row-per-RO CSV
            </Button>
          </div>
        </CardHeader>

        {!salesTax ? (
          <div className="py-4 text-xs text-[var(--text-muted)] text-center">
            No finalized tax period data available yet.
          </div>
        ) : (
          <div className="flex flex-col gap-3 text-xs tabular-nums min-w-0">
            {/* KPI Summary Row */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                <div className="text-xs font-bold uppercase text-[var(--text-muted)]">
                  Net Taxable Sales (Line 12)
                </div>
                <div className="text-base font-extrabold text-[var(--text-primary)] mt-0.5">
                  {formatCentsBigInt(
                    cdtfa?.line_12_net_taxable_sales_cents ?? salesTax.taxable_sales_cents,
                  )}
                </div>
              </div>
              <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                <div className="text-xs font-bold uppercase text-[var(--text-muted)]">
                  Non-Taxable / Exempt
                </div>
                <div className="text-base font-extrabold text-[var(--text-primary)] mt-0.5">
                  {formatCentsBigInt(
                    cdtfa?.line_11_total_deductions_cents ?? salesTax.exempt_sales_cents,
                  )}
                </div>
              </div>
              <div className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-2.5">
                <div className="text-xs font-bold uppercase text-[var(--text-muted)]">
                  Sales Tax Collected
                </div>
                <div className="text-base font-extrabold text-[var(--accent-primary)] mt-0.5">
                  {formatCentsBigInt(salesTax.collected_tax_cents)}
                </div>
              </div>
              <div className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-2.5">
                <div className="text-xs font-bold uppercase text-[var(--text-muted)]">
                  CDTFA Line 19 Tax Due
                </div>
                <div className="text-base font-extrabold text-[var(--pass-fg)] mt-0.5">
                  {formatCentsBigInt(
                    cdtfa?.line_19_total_tax_due_cents ?? salesTax.collected_tax_cents,
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
              {/* Auto Repair Category Breakdown (No Core, Tire/Battery, or Fleet columns) */}
              <div className="xl:col-span-7 flex flex-col gap-2 min-w-0">
                <h3 className="text-xs font-extrabold uppercase tracking-wide text-[var(--text-secondary)]">
                  Category Breakdown (Combined Repair + Diag Labor)
                </h3>
                <div className="relative w-full max-w-full min-w-0 overflow-x-auto rounded-lg border border-[var(--border-subtle)]">
                  <table
                    data-testid="cdtfa-category-breakdown"
                    className="w-full text-left border-collapse text-xs"
                  >
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                        <th className="py-2 px-3">CDTFA Category</th>
                        <th className="py-2 px-3">Treatment</th>
                        <th className="py-2 px-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                      {categoryRows.map((row) => (
                        <tr key={row.label}>
                          <td className="py-1.5 px-3 font-semibold text-[var(--text-primary)]">
                            {row.label}
                          </td>
                          <td className="py-1.5 px-3 text-[var(--text-secondary)]">
                            {row.taxStatus}
                          </td>
                          <td className="py-1.5 px-3 text-right font-bold">
                            {formatCentsBigInt(row.amountCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* CDTFA-401-A Return Worksheet (Lines 1-19) */}
              {cdtfa && (
                <div className="xl:col-span-5 flex flex-col gap-2 min-w-0">
                  <h3 className="text-xs font-extrabold uppercase tracking-wide text-[var(--text-secondary)]">
                    CDTFA-401-A Return Worksheet
                  </h3>
                  <div
                    data-testid="cdtfa-401a-worksheet"
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-1.5"
                  >
                    <div className="flex justify-between gap-2">
                      <span>Line 1 · Total Gross Sales</span>
                      <strong>{formatCentsBigInt(cdtfa.line_1_total_gross_sales_cents)}</strong>
                    </div>
                    <div className="flex justify-between gap-2 text-[var(--text-secondary)]">
                      <span>Sec. A Line 4 · Sales for Resale</span>
                      <span>-{formatCentsBigInt(cdtfa.line_4_sales_for_resale_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 text-[var(--text-secondary)]">
                      <span>Sec. A Line 6 · Non-Taxable Labor</span>
                      <span>-{formatCentsBigInt(cdtfa.line_6_non_taxable_labor_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 text-[var(--text-secondary)]">
                      <span>Sec. A Line 10 · Other Non-Taxable Charges</span>
                      <span>-{formatCentsBigInt(cdtfa.line_10_other_deductions_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 pt-1 border-t border-[var(--border-subtle)] font-semibold">
                      <span>Line 11 · Total Deductions</span>
                      <span>{formatCentsBigInt(cdtfa.line_11_total_deductions_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 font-bold text-[var(--text-primary)]">
                      <span>Line 12 · Net Taxable Transactions</span>
                      <span>{formatCentsBigInt(cdtfa.line_12_net_taxable_sales_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 pt-1 border-t border-[var(--border-subtle)] text-[var(--text-secondary)]">
                      <span>Line 13 · State Tax (6.00%)</span>
                      <span>{formatCentsBigInt(cdtfa.line_13_state_tax_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 text-[var(--text-secondary)]">
                      <span>Line 14 · County Tax (0.25%)</span>
                      <span>{formatCentsBigInt(cdtfa.line_14_county_tax_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 text-[var(--text-secondary)]">
                      <span>Line 15 · Local Tax (1.00%)</span>
                      <span>{formatCentsBigInt(cdtfa.line_15_local_tax_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 text-[var(--text-secondary)]">
                      <span>Line 16 · District Tax</span>
                      <span>{formatCentsBigInt(cdtfa.line_16_district_tax_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]">
                      <span>Line 17 · Calculated Tax Total</span>
                      <span>{formatCentsBigInt(cdtfa.line_17_total_calculated_tax_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 text-[var(--text-secondary)]">
                      <span>Line 18 · Excess Tax Collected</span>
                      <span>{formatCentsBigInt(cdtfa.line_18_excess_tax_collected_cents)}</span>
                    </div>
                    <div className="flex justify-between gap-2 pt-1 border-t border-[var(--border-strong)] font-extrabold text-[var(--pass-fg)] text-sm">
                      <span>Line 19 · Total Tax Due</span>
                      <span>{formatCentsBigInt(cdtfa.line_19_total_tax_due_cents)}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Reseller Certificate Audit Schedule */}
            {resellers.length > 0 && (
              <div className="flex flex-col gap-1.5 min-w-0">
                <h3 className="text-xs font-extrabold uppercase tracking-wide text-[var(--text-secondary)]">
                  Sales to Resellers (Section A Line 4 Certificate Audit)
                </h3>
                <div className="relative w-full max-w-full min-w-0 overflow-x-auto rounded-lg border border-[var(--border-subtle)]">
                  <table
                    data-testid="cdtfa-reseller-table"
                    className="w-full text-left border-collapse text-xs"
                  >
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                        <th className="py-1.5 px-3">Customer / Business</th>
                        <th className="py-1.5 px-3">Resale Certificate #</th>
                        <th className="py-1.5 px-3 text-right">Invoices</th>
                        <th className="py-1.5 px-3 text-right">Exempt Reseller Sales</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                      {resellers.map((r) => (
                        <tr key={`${r.customer_id}-${r.resale_cert_no}`}>
                          <td className="py-1.5 px-3 font-semibold">{r.customer_name}</td>
                          <td className="py-1.5 px-3 mono-code font-bold text-[var(--pass-fg)]">
                            {r.resale_cert_no}
                          </td>
                          <td className="py-1.5 px-3 text-right">{r.invoice_count}</td>
                          <td className="py-1.5 px-3 text-right font-bold">
                            {formatCentsBigInt(r.reseller_sales_cents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="text-xs text-[var(--text-muted)]">
              {invoiceRows.length || salesTax.invoice_count || 0} finalized invoice(s) included
              {salesTax.from_date && salesTax.to_date
                ? ` (${salesTax.from_date} to ${salesTax.to_date})`
                : ''}
              {salesTax.effective_tax_rate_bps !== undefined &&
                ` · Effective ${(salesTax.effective_tax_rate_bps / 100).toFixed(2)}%`}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
