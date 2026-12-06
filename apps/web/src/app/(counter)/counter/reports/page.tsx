'use client';

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowUpRight,
  Award,
  BarChart3,
  Building2,
  Clock,
  FileDown,
  Landmark,
  RefreshCw,
  ShieldAlert,
  Timer,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  ReportCharts,
} from '@/components/ui';
import {
  ApiError,
  formatCents,
  reportsApi,
  type AdvisorPerformanceRow,
  type ArAgingReportResponse,
  type ArAgingRow,
  type KpiReportResponse,
  type OrgRollupResponse,
  type PayrollReportResponse,
  type ReportTrendsResponse,
  type SalesTaxReportResponse,
  type TechEfficiencyReportResponse,
} from '@/lib/api-client';
import { BackOfficeNavStrip } from '@/components/counter/BackOfficeNavStrip';
import { evaluateTechEfficiencyStatus } from '@/lib/display-labels';
import { sanitizePayrollDisclaimer } from '@/lib/payroll-format';
import { QboSyncPanel } from '@/components/counter/QboSyncPanel';
import { CdtfaSalesTaxCard } from '@/components/counter/reports/CdtfaSalesTaxCard';

interface NormalizedKpi {
  invoicedCount: number;
  invoicedTotalCents: number;
  invoicedRevenueCents: number;
  estimatedPipelineCents: number;
  aroCents: number;
  partsRetailCents: number;
  partsCostCents: number;
  partsGpPercent: number;
  laborRevenueCents: number;
  laborHours: number;
  effectiveLaborRateCents: number;
  totalRevenueCents: number;
  totalGpPercent: number;
  dviSentCount: number;
  dviAuthorizedCount: number;
  dviConversionPercent: number;
  openWipCount: number;
  openWipCents: number;
  pendingVendorCoresCents: number;
  pendingCustomerCoresCents: number;
  salesTaxCollectedCents: number;
}

function normalizeKpi(raw: KpiReportResponse & Record<string, unknown>): NormalizedKpi {
  const partsGpBps = Number(raw.parts_gp_bps ?? 0);
  const totalGpBps = Number(raw.total_gp_bps ?? 0);
  const dviConvBps = Number(raw.dvi_conversion_bps ?? 0);
  return {
    invoicedCount: Number(raw.invoiced_count ?? raw.closed_invoice_count ?? 0),
    invoicedTotalCents: Number(
      raw.invoiced_revenue_cents ??
        raw.invoiced_total_cents ??
        raw.total_revenue_cents ??
        0,
    ),
    invoicedRevenueCents: Number(
      raw.invoiced_revenue_cents ??
        raw.invoiced_total_cents ??
        raw.total_revenue_cents ??
        0,
    ),
    estimatedPipelineCents: Number(
      raw.estimated_pipeline_cents ?? raw.open_wip_cents ?? 0,
    ),
    aroCents: Number(raw.aro_cents ?? 0),
    partsRetailCents: Number(raw.parts_retail_cents ?? 0),
    partsCostCents: Number(raw.parts_cost_cents ?? 0),
    partsGpPercent: Number(raw.parts_gp_percent ?? partsGpBps / 100),
    laborRevenueCents: Number(raw.labor_revenue_cents ?? 0),
    laborHours: Number(raw.labor_billed_hours ?? raw.labor_hours ?? 0),
    effectiveLaborRateCents: Number(raw.effective_labor_rate_cents ?? 0),
    totalRevenueCents: Number(raw.total_revenue_cents ?? 0),
    totalGpPercent: Number(raw.total_gp_percent ?? totalGpBps / 100),
    dviSentCount: Number(raw.dvi_sent_count ?? 0),
    dviAuthorizedCount: Number(raw.dvi_authorized_count ?? 0),
    dviConversionPercent: Number(raw.dvi_conversion_percent ?? dviConvBps / 100),
    openWipCount: Number(raw.open_wip_count ?? 0),
    openWipCents: Number(raw.open_wip_cents ?? 0),
    pendingVendorCoresCents: Number(
      raw.pending_vendor_cores_cents ?? raw.pending_vendor_core_cents ?? 0,
    ),
    pendingCustomerCoresCents: Number(
      raw.pending_customer_cores_cents ?? raw.pending_customer_core_cents ?? 0,
    ),
    salesTaxCollectedCents: Number(raw.sales_tax_collected_cents ?? 0),
  };
}

interface NormalizedTechPayrollRow {
  tech_user_id: string;
  full_name: string;
  role_code?: string;
  billed_hours: number;
  flagged_hours: number;
  clocked_minutes: number;
  non_productive_minutes: number;
  efficiency_pct: number;
  clocked_incomplete?: boolean;
}

interface NormalizedArAccount {
  customer_id: string;
  customer_name: string;
  customer_type: 'RETAIL' | 'FLEET';
  payment_terms_days: number;
  is_overdue: boolean;
  fleet_credit_limit_cents: number | null;
  current_cents: number;
  days_1_30_cents: number;
  days_31_60_cents: number;
  days_61_90_cents: number;
  days_90_plus_cents: number;
  total_ar_cents: number;
  credit_utilization_pct: number;
  invoice_count: number;
}

type ReportSectionKey =
  | 'all'
  | 'sales-tax'
  | 'financials'
  | 'ar'
  | 'team'
  | 'quickbooks';

function resolveReportSection(raw: string | null): ReportSectionKey {
  switch (raw) {
    case 'sales-tax':
    case 'financials':
    case 'ar':
    case 'team':
    case 'quickbooks':
      return raw;
    default:
      return 'all';
  }
}

function ReportsPageContent() {
  const searchParams = useSearchParams();
  const [activeSection, setActiveSection] = useState<ReportSectionKey>(() =>
    resolveReportSection(searchParams.get('section')),
  );
  const [rangeDays, setRangeDays] = useState<30 | 90 | 365>(90);

  useEffect(() => {
    setActiveSection(resolveReportSection(searchParams.get('section')));
  }, [searchParams]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [kpi, setKpi] = useState<NormalizedKpi | null>(null);
  const [trends, setTrends] = useState<ReportTrendsResponse | null>(null);
  const [payrollRows, setPayrollRows] = useState<NormalizedTechPayrollRow[]>([]);
  const [payrollDisclaimer, setPayrollDisclaimer] = useState('');
  const [techEfficiency, setTechEfficiency] =
    useState<TechEfficiencyReportResponse | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [totalArCents, setTotalArCents] = useState(0);
  const [arAccounts, setArAccounts] = useState<NormalizedArAccount[]>([]);
  const [orgRollup, setOrgRollup] = useState<OrgRollupResponse | null>(null);
  const [salesTax, setSalesTax] = useState<SalesTaxReportResponse | null>(null);
  const [salesTaxMonth, setSalesTaxMonth] = useState<string>(() =>
    new Date().toISOString().slice(0, 7),
  );
  const [advisors, setAdvisors] = useState<AdvisorPerformanceRow[]>([]);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    const to = new Date().toISOString();
    const from = new Date(Date.now() - rangeDays * 86400_000).toISOString();

    try {
      const [
        kpiRes,
        payRes,
        arRes,
        effRes,
        trendsRes,
        rollupRes,
        taxRes,
        advRes,
      ] = await Promise.all([
        reportsApi.getKpi({ from, to }) as Promise<KpiReportResponse & Record<string, unknown>>,
        reportsApi.getPayroll({ from, to }) as Promise<PayrollReportResponse & Record<string, unknown>>,
        reportsApi.getArAging() as Promise<ArAgingReportResponse & Record<string, unknown>>,
        reportsApi.getTechEfficiency({ from, to }).catch(() => null),
        reportsApi.getTrends({ from, to }).catch(() => null),
        reportsApi.orgRollup({ from, to }).catch(() => null),
        reportsApi
          .salesTax(salesTaxMonth ? { month: salesTaxMonth } : { from, to })
          .catch(() => null),
        reportsApi.advisorPerformance({ from, to }).catch(() => null),
      ]);

      setKpi(normalizeKpi(kpiRes));
      setTechEfficiency(effRes);
      setTrends(trendsRes);
      setOrgRollup(rollupRes);
      setSalesTax(taxRes);
      setAdvisors(advRes?.advisors ?? []);

      const rawTechs = Array.isArray(payRes.technicians) ? payRes.technicians : [];
      setPayrollRows(
        rawTechs.map((t) => {
          const r = t as unknown as Record<string, unknown>;
          return {
            tech_user_id: String(r.tech_user_id ?? ''),
            full_name: String(r.full_name ?? r.tech_name ?? 'Technician'),
            role_code: r.role_code ? String(r.role_code) : undefined,
            billed_hours: Number(r.billed_hours ?? 0),
            flagged_hours: Number(r.flagged_hours ?? 0),
            clocked_minutes: Number(r.clocked_minutes ?? 0),
            non_productive_minutes: Number(r.non_productive_minutes ?? 0),
            efficiency_pct: Number(r.efficiency_pct ?? 0),
            clocked_incomplete: Boolean(r.clocked_incomplete),
          };
        }),
      );
      setPayrollDisclaimer(
        sanitizePayrollDisclaimer(
          String(payRes.payroll_disclaimer ?? payRes.payrollDisclaimer ?? ''),
        ),
      );

      setTotalArCents(Number(arRes.total_ar_cents ?? 0));
      const rawAccounts = (Array.isArray(arRes.accounts)
        ? arRes.accounts
        : Array.isArray(arRes.rows)
          ? arRes.rows
          : []) as Array<ArAgingRow & Record<string, unknown>>;

      setArAccounts(
        rawAccounts.map((acc) => {
          const limit =
            acc.fleet_credit_limit_cents !== null &&
            acc.fleet_credit_limit_cents !== undefined
              ? Number(acc.fleet_credit_limit_cents)
              : null;
          const total = Number(acc.total_ar_cents ?? 0);
          const pastDueBuckets =
            Number(acc.days_1_30_cents ?? 0) +
            Number(acc.days_31_60_cents ?? 0) +
            Number(acc.days_61_90_cents ?? 0) +
            Number(acc.days_90_plus_cents ?? 0);
          const termsDays = Number(acc.net_terms_days ?? acc.payment_terms_days ?? 0);
          const isOverdue =
            typeof acc.is_overdue === 'boolean'
              ? acc.is_overdue
              : pastDueBuckets > 0 || (termsDays === 0 && total > 0);
          const computedUtil =
            acc.credit_utilization_pct !== undefined
              ? Number(acc.credit_utilization_pct)
              : limit && limit > 0
                ? Math.round((total / limit) * 1000) / 10
                : 0;
          const invList = Array.isArray(acc.invoices) ? acc.invoices : [];
          return {
            customer_id: String(acc.customer_id ?? ''),
            customer_name: String(acc.customer_name ?? 'Account'),
            customer_type: (acc.customer_type as 'RETAIL' | 'FLEET') ?? 'RETAIL',
            payment_terms_days: termsDays,
            is_overdue: isOverdue,
            fleet_credit_limit_cents: limit,
            current_cents: Number(acc.current_cents ?? 0),
            days_1_30_cents: Number(acc.days_1_30_cents ?? 0),
            days_31_60_cents: Number(acc.days_31_60_cents ?? 0),
            days_61_90_cents: Number(acc.days_61_90_cents ?? 0),
            days_90_plus_cents: Number(acc.days_90_plus_cents ?? 0),
            total_ar_cents: total,
            credit_utilization_pct: computedUtil,
            invoice_count: Number(acc.open_invoice_count ?? invList.length),
          };
        }),
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load owner reports. Sign in first.',
      );
    } finally {
      setLoading(false);
    }
  }, [rangeDays, salesTaxMonth]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const hasActiveTechTimer = Boolean(
    techEfficiency?.technicians.some((t) => Boolean(t.active_timer)),
  );

  useEffect(() => {
    if (!hasActiveTechTimer) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasActiveTechTimer]);

  function formatLiveTimerSeconds(baseElapsed: number, generatedAt: string): string {
    const baseMs = Date.parse(generatedAt);
    const delta = Number.isNaN(baseMs)
      ? 0
      : Math.max(0, Math.floor((nowMs - baseMs) / 1000));
    const total = Math.max(0, baseElapsed + delta);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
  }

  async function handleExportPayrollCsv() {
    const to = new Date().toISOString();
    const from = new Date(Date.now() - rangeDays * 86400_000).toISOString();
    const url = reportsApi.getPayrollCsvUrl({ from, to });
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) return;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = 'openmechanic-tech-payroll.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objUrl);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  async function handleExportSalesTaxCsv() {
    const to = new Date().toISOString();
    const from = new Date(Date.now() - rangeDays * 86400_000).toISOString();
    const url = reportsApi.salesTaxCsvUrl(
      salesTaxMonth ? { month: salesTaxMonth } : { from, to },
    );
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) return;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = salesTaxMonth
        ? `openmechanic-cdtfa-sales-tax-${salesTaxMonth}.csv`
        : 'openmechanic-sales-tax.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objUrl);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  const showSection = (key: Exclude<ReportSectionKey, 'all'>) =>
    activeSection === 'all' || activeSection === key;

  return (
    <div data-testid="z12-reports" className="flex flex-col gap-4 min-w-0">
      <BackOfficeNavStrip
        activeItem={activeSection === 'sales-tax' ? 'sales-tax' : 'reports'}
      />

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>Money &amp; Shop Reports</span>
          </h1>
          <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
            Closed invoiced revenue, monthly sales tax, open work on the floor, team hours, and unpaid customer balances.
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-2">
          <Link
            href="/counter/closeout"
            data-testid="reports-open-closeout-link"
            className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5"
          >
            <Landmark className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>Daily Closeout &amp; Deposits →</span>
          </Link>
          {([30, 90, 365] as const).map((days) => (
            <Button
              key={days}
              type="button"
              variant={rangeDays === days ? 'primary' : 'secondary'}
              size="compact"
              onClick={() => setRangeDays(days)}
            >
              Last {days}d
            </Button>
          ))}
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={loading}
            onClick={() => void loadReports()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Section Filter Tabs */}
      <div
        role="tablist"
        aria-label="Report Sections"
        data-testid="z74-reports-section-tabs"
        className="no-print flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] pb-2"
      >
        {[
          { key: 'all' as const, label: 'All Reports', testId: 'reports-tab-all' },
          {
            key: 'sales-tax' as const,
            label: 'Monthly Sales Tax',
            testId: 'reports-tab-sales-tax',
          },
          {
            key: 'financials' as const,
            label: 'Sales & Profit',
            testId: 'reports-tab-financials',
          },
          {
            key: 'ar' as const,
            label: 'Unpaid Invoices',
            testId: 'reports-tab-ar',
          },
          {
            key: 'team' as const,
            label: 'Team Hours & Pay',
            testId: 'reports-tab-team',
          },
          {
            key: 'quickbooks' as const,
            label: 'QuickBooks Sync',
            testId: 'reports-tab-quickbooks',
          },
        ].map(({ key, label, testId }) => (
          <Button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeSection === key}
            variant={activeSection === key ? 'primary' : 'secondary'}
            size="compact"
            onClick={() => setActiveSection(key)}
            data-testid={testId}
          >
            {label}
          </Button>
        ))}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {/* Surfaced Monthly Sales Tax at the very top when focused (?section=sales-tax) */}
      {activeSection === 'sales-tax' && (
        <CdtfaSalesTaxCard
          salesTax={salesTax}
          selectedMonth={salesTaxMonth}
          onMonthChange={setSalesTaxMonth}
          onExportCsv={() => void handleExportSalesTaxCsv()}
        />
      )}

      {/* Executive KPI Cards */}
      {showSection('financials') && kpi && (
        <section
          aria-label="Shop Executive KPIs"
          className="grid grid-cols-2 md:grid-cols-4 gap-3"
        >
          <Card density="compact" padding="md">
            <div className="text-xs font-semibold uppercase text-[var(--text-muted)]">
              Closed Invoiced Revenue
            </div>
            <div
              data-testid="z70-closed-invoiced-revenue"
              className="tabular-nums text-xl sm:text-2xl font-bold text-[var(--text-primary)] mt-1"
            >
              {formatCents(kpi.invoicedRevenueCents)}
            </div>
            <div className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
              {kpi.invoicedCount} closed invoice{kpi.invoicedCount === 1 ? '' : 's'} · Avg Ticket{' '}
              <span data-testid="kpi-aro">{formatCents(kpi.aroCents)}</span>
            </div>
          </Card>

          <Card density="compact" padding="md">
            <div className="text-xs font-semibold uppercase text-[var(--text-muted)]">
              Gross Profit % &amp; Parts Margin
            </div>
            <div
              data-testid="kpi-total-gp"
              className="tabular-nums text-xl sm:text-2xl font-bold text-[var(--text-primary)] mt-1 flex items-center gap-2"
            >
              <span>{kpi.totalGpPercent.toFixed(1)}%</span>
              <Badge variant={kpi.totalGpPercent >= 50 ? 'pass' : 'monitor'} size="sm">
                <TrendingUp className="h-3 w-3" aria-hidden="true" />
                Gross Profit
              </Badge>
            </div>
            <div className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
              Parts Margin {kpi.partsGpPercent.toFixed(1)}%
            </div>
          </Card>

          <Card density="compact" padding="md">
            <div className="text-xs font-semibold uppercase text-[var(--text-muted)]">
              Effective Labor Rate &amp; Inspections
            </div>
            <div className="tabular-nums text-xl sm:text-2xl font-bold text-[var(--text-primary)] mt-1">
              {formatCents(kpi.effectiveLaborRateCents)}/hr
            </div>
            <div className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
              {kpi.laborHours.toFixed(1)}h billed · Approved {kpi.dviConversionPercent.toFixed(1)}% ({kpi.dviAuthorizedCount}/{kpi.dviSentCount})
            </div>
          </Card>

          <Card density="compact" padding="md">
            <div className="text-xs font-semibold uppercase text-[var(--text-muted)]">
              Open Estimates / Work on Floor
            </div>
            <div
              data-testid="z70-open-estimates-wip"
              className="tabular-nums text-xl sm:text-2xl font-bold text-[var(--text-primary)] mt-1"
            >
              {formatCents(kpi.estimatedPipelineCents)}
            </div>
            <div className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
              {kpi.openWipCount} open RO{kpi.openWipCount === 1 ? '' : 's'} (not yet invoiced)
            </div>
          </Card>
        </section>
      )}

      {/* Who Owes Me Money (Unpaid Invoices / A/R) Prominent Summary Card */}
      {showSection('ar') && (
      <Card
        density="compact"
        padding="md"
        data-testid="z70-who-owes-card"
        className="border-2 border-[var(--border-strong)] flex flex-col gap-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)]">
              Who Owes Me Money (Unpaid Invoices / A/R)
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Overdue accounts are listed first. Click any customer to open their statement and record a payment.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {arAccounts.filter((a) => a.is_overdue).length > 0 && (
              <Badge variant="urgent" solid size="sm">
                {arAccounts.filter((a) => a.is_overdue).length} Overdue
              </Badge>
            )}
            <Badge variant={totalArCents > 0 ? 'monitor' : 'pass'} size="md">
              <span className="tabular-nums font-bold">
                Total Unpaid: {formatCents(totalArCents)}
              </span>
            </Badge>
          </div>
        </div>

        {arAccounts.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            {arAccounts.slice(0, 3).map((acc) => (
              <Link
                key={acc.customer_id}
                href={`/counter/customers/${acc.customer_id}/statement`}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--accent-primary)] px-3 py-2 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-bold text-[var(--text-primary)] truncate">
                    {acc.customer_name}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)]">
                    {acc.payment_terms_days > 0
                      ? `Net ${acc.payment_terms_days}`
                      : 'Due on Receipt'}{' '}
                    · {acc.invoice_count} open
                  </div>
                </div>
                <div className="text-right shrink-0 flex flex-col items-end gap-0.5 tabular-nums">
                  <span className="text-sm font-extrabold text-[var(--text-primary)]">
                    {formatCents(acc.total_ar_cents)}
                  </span>
                  {acc.is_overdue && (
                    <Badge variant="urgent" solid size="sm">
                      OVERDUE
                    </Badge>
                  )}
                </div>
              </Link>
            ))}
          </div>
        )}
      </Card>
      )}

      {/* Owner Report Visual Trend Charts (V1.6) */}
      {showSection('financials') && <ReportCharts trends={trends} />}

      {/* Live Bay Timeclock & Tech Efficiency Board (V1.4) */}
      {showSection('team') && (
      <Card
        density="compact"
        padding="md"
        className="flex flex-col gap-3"
        data-testid="z20-tech-efficiency"
      >
        <CardHeader className="mb-0">
          <div className="flex items-center gap-2">
            <Timer
              className="h-4 w-4 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <CardTitle>Bay Timeclock &amp; Tech Efficiency</CardTitle>
          </div>
          <Badge variant="outline" size="sm">
            {techEfficiency?.technicians.filter((t) => t.active_timer).length ?? 0}{' '}
            Active Bay Timers
          </Badge>
        </CardHeader>

        {!techEfficiency || techEfficiency.technicians.length === 0 ? (
          <div className="py-5 text-center text-xs text-[var(--text-muted)]">
            No technician bay efficiency data available in this window.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {techEfficiency.technicians.map((tech) => {
              const effStatus = evaluateTechEfficiencyStatus({
                flaggedHundredths: BigInt(Math.round(tech.flagged_hours * 100)),
                clockedMinutes: BigInt(Math.round(tech.clocked_minutes)),
              });
              const incomplete = effStatus.clockedIncomplete || effStatus.anomalyFlagged;
              const effVariant =
                incomplete
                  ? 'monitor'
                  : tech.efficiency_pct >= 100
                    ? 'pass'
                    : tech.efficiency_pct > 0
                      ? 'monitor'
                      : 'neutral';
              return (
                <div
                  key={tech.tech_user_id}
                  data-testid={`tech-efficiency-card-${tech.tech_user_id}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-[var(--text-primary)] truncate">
                        {tech.tech_name}
                      </div>
                      <div className="text-xs text-[var(--text-muted)]">
                        {tech.active_timer
                          ? `Active: ${
                              tech.active_timer.ro_number
                                ? `RO #${tech.active_timer.ro_number}`
                                : 'Bay Job'
                            }${
                              tech.active_timer.bay_label
                                ? ` · ${tech.active_timer.bay_label}`
                                : ''
                            }`
                          : 'No active timer running'}
                      </div>
                    </div>
                    <Badge variant={effVariant} size="sm">
                      <span
                        className="tabular-nums"
                        title={
                          incomplete
                            ? "Clocked hours don't cover all completed jobs yet."
                            : undefined
                        }
                      >
                        {incomplete
                          ? 'Clocked hrs incomplete'
                          : `${tech.efficiency_pct.toFixed(1)}% Eff.`}
                      </span>
                    </Badge>
                  </div>

                  {tech.active_timer && (
                    <div className="rounded-md border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-semibold">
                        {tech.active_timer.job_title ?? 'Job Timer'}
                      </span>
                      <span className="mono-code font-bold tabular-nums shrink-0">
                        {formatLiveTimerSeconds(
                          tech.active_timer.elapsed_seconds,
                          techEfficiency.generated_at,
                        )}
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2 pt-1 border-t border-[var(--border-subtle)] text-xs tabular-nums">
                    <div>
                      <div className="text-[var(--text-muted)]">Flagged</div>
                      <div className="font-bold text-[var(--text-primary)]">
                        {tech.flagged_hours.toFixed(2)}h
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Clocked</div>
                      <div className="font-bold text-[var(--text-primary)]">
                        {(tech.clocked_minutes / 60).toFixed(2)}h
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Billed</div>
                      <div className="font-bold text-[var(--accent-primary)]">
                        {tech.billed_hours.toFixed(2)}h
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
      )}

      {/* Tech Flat-Rate vs Clocked Payroll Table */}
      {showSection('team') && (
      <Card density="compact" padding="md" className="flex flex-col gap-3">
        <CardHeader className="mb-0">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <CardTitle>Technician Productivity &amp; Timecard Export</CardTitle>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/counter/payroll"
              data-testid="reports-open-payroll-link"
              className="min-h-[32px] px-3 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5"
            >
              <span>Open Weekly Payroll</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <Button
              type="button"
              variant="primary"
              size="compact"
              onClick={() => void handleExportPayrollCsv()}
              leftIcon={<FileDown className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="export-payroll-csv-btn"
            >
              Export Payroll CSV
            </Button>
          </div>
        </CardHeader>

        {payrollDisclaimer && (
          <div
            data-testid="payroll-226-disclaimer"
            className="rounded-md border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2 text-xs font-medium flex items-start gap-2"
          >
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{payrollDisclaimer}</span>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                <th className="py-2 px-3">Technician</th>
                <th className="py-2 px-3 text-right">Billed Hrs</th>
                <th className="py-2 px-3 text-right">Flagged Hrs</th>
                <th className="py-2 px-3 text-right">Clocked Mins</th>
                <th className="py-2 px-3 text-right">Non-Prod Mins</th>
                <th className="py-2 px-3 text-right">Efficiency %</th>
              </tr>
            </thead>
            <tbody>
              {payrollRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-5 text-center text-[var(--text-muted)]">
                    No technician punches or billed labor in this window.
                  </td>
                </tr>
              ) : (
                payrollRows.map((row) => (
                  <tr
                    key={row.tech_user_id}
                    className="border-b border-[var(--border-subtle)] h-[38px]"
                  >
                    <td className="py-1.5 px-3 font-bold text-[var(--text-primary)]">
                      {row.full_name}
                    </td>
                    <td className="py-1.5 px-3 text-right tabular-nums">
                      {row.billed_hours.toFixed(2)}h
                    </td>
                    <td className="py-1.5 px-3 text-right tabular-nums font-semibold">
                      {row.flagged_hours.toFixed(2)}h
                    </td>
                    <td className="py-1.5 px-3 text-right tabular-nums">
                      {row.clocked_minutes}m
                    </td>
                    <td className="py-1.5 px-3 text-right tabular-nums text-[var(--text-secondary)]">
                      {row.non_productive_minutes}m
                    </td>
                    <td className="py-1.5 px-3 text-right tabular-nums">
                      {(() => {
                        const rowEff = evaluateTechEfficiencyStatus({
                          flaggedHundredths: BigInt(Math.round(row.flagged_hours * 100)),
                          clockedMinutes: BigInt(Math.round(row.clocked_minutes)),
                        });
                        const rowIncomplete =
                          Boolean(row.clocked_incomplete) ||
                          rowEff.clockedIncomplete ||
                          rowEff.anomalyFlagged;
                        return (
                          <Badge
                            variant={
                              rowIncomplete
                                ? 'monitor'
                                : row.efficiency_pct >= 100
                                  ? 'pass'
                                  : row.efficiency_pct > 0
                                    ? 'monitor'
                                    : 'neutral'
                            }
                            size="sm"
                          >
                            <span
                              title={
                                rowIncomplete
                                  ? "Clocked hours don't cover all completed jobs yet."
                                  : undefined
                              }
                            >
                              {rowIncomplete
                                ? 'Clocked hrs incomplete'
                                : `${row.efficiency_pct.toFixed(1)}%`}
                            </span>
                          </Badge>
                        );
                      })()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
      )}

      {/* Fleet Net-30 & Customer A/R Aging Table */}
      {showSection('ar') && (
      <Card density="compact" padding="md" className="flex flex-col gap-3">
        <CardHeader className="mb-0">
          <div className="flex items-center gap-2">
            <Building2 className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <CardTitle>Fleet Net-30 &amp; Open A/R Aging</CardTitle>
          </div>
          <Badge variant={totalArCents > 0 ? 'monitor' : 'pass'} size="md">
            <span className="tabular-nums">
              Total Open A/R: {formatCents(totalArCents)}
            </span>
          </Badge>
        </CardHeader>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                <th className="py-2 px-3">Account</th>
                <th className="py-2 px-3">Terms</th>
                <th className="py-2 px-3 text-right">Current</th>
                <th className="py-2 px-3 text-right">1–30d</th>
                <th className="py-2 px-3 text-right">31–60d</th>
                <th className="py-2 px-3 text-right">61–90d</th>
                <th className="py-2 px-3 text-right">90+d</th>
                <th className="py-2 px-3 text-right">Total A/R</th>
                <th className="py-2 px-3 min-w-[150px]">Credit Limit Utilization</th>
              </tr>
            </thead>
            <tbody>
              {arAccounts.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-5 text-center text-[var(--text-muted)]">
                    Zero open A/R balances — all finalized invoices are paid in full.
                  </td>
                </tr>
              ) : (
                arAccounts.map((acc) => {
                  const pctClamped = Math.min(100, Math.max(0, acc.credit_utilization_pct));
                  const highUtil = pctClamped >= 80;
                  return (
                    <tr
                      key={acc.customer_id}
                      data-testid={`ar-row-${acc.customer_id}`}
                      className="border-b border-[var(--border-subtle)] h-[42px]"
                    >
                      <td className="py-1.5 px-3">
                        <div className="flex items-center justify-between gap-2">
                          <Link
                            href="/counter/customers"
                            className="font-bold text-[var(--accent-primary)] hover:underline"
                          >
                            {acc.customer_name}
                          </Link>
                          <Link
                            href={`/counter/customers/${acc.customer_id}/statement`}
                            className="text-xs font-semibold text-[var(--accent-primary)] hover:underline shrink-0"
                            data-testid={`ar-statement-link-${acc.customer_id}`}
                          >
                            Statement →
                          </Link>
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          {acc.is_overdue && (
                            <Badge
                              variant="urgent"
                              solid
                              size="sm"
                              data-testid={`z70-ar-overdue-${acc.customer_id}`}
                            >
                              OVERDUE
                            </Badge>
                          )}
                          <Badge
                            variant={acc.customer_type === 'FLEET' ? 'accent' : 'neutral'}
                            size="sm"
                          >
                            {acc.customer_type === 'FLEET' ? 'Fleet' : 'Retail'}
                          </Badge>
                          <span className="text-xs text-[var(--text-muted)] tabular-nums">
                            {acc.invoice_count} open
                          </span>
                        </div>
                      </td>
                      <td className="py-1.5 px-3 tabular-nums">
                        {acc.payment_terms_days > 0
                          ? `Net ${acc.payment_terms_days}`
                          : 'Due on Receipt'}
                      </td>
                      <td className="py-1.5 px-3 text-right tabular-nums">
                        {formatCents(acc.current_cents)}
                      </td>
                      <td className="py-1.5 px-3 text-right tabular-nums">
                        {formatCents(acc.days_1_30_cents)}
                      </td>
                      <td className="py-1.5 px-3 text-right tabular-nums">
                        {formatCents(acc.days_31_60_cents)}
                      </td>
                      <td className="py-1.5 px-3 text-right tabular-nums">
                        {formatCents(acc.days_61_90_cents)}
                      </td>
                      <td className="py-1.5 px-3 text-right tabular-nums">
                        {formatCents(acc.days_90_plus_cents)}
                      </td>
                      <td className="py-1.5 px-3 text-right tabular-nums font-bold">
                        {formatCents(acc.total_ar_cents)}
                      </td>
                      <td className="py-1.5 px-3">
                        {acc.fleet_credit_limit_cents && acc.fleet_credit_limit_cents > 0 ? (
                          <div className="flex flex-col gap-1">
                            <div className="flex justify-between text-xs tabular-nums">
                              <span className="font-semibold">
                                {acc.credit_utilization_pct.toFixed(1)}%
                              </span>
                              <span className="text-[var(--text-muted)]">
                                Limit {formatCents(acc.fleet_credit_limit_cents)}
                              </span>
                            </div>
                            <div className="h-2 rounded-full bg-[var(--bg-surface-alt)] overflow-hidden border border-[var(--border-subtle)]">
                              <div
                                className={
                                  highUtil
                                    ? 'h-full bg-[var(--urgent-solid)]'
                                    : 'h-full bg-[var(--accent-solid)]'
                                }
                                style={{ width: `${pctClamped}%` }}
                              />
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-[var(--text-muted)] flex items-center gap-1">
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            No credit limit set
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
      )}

      {/* V1.8 Z40: Multi-Shop Central Office Rollup, Sales Tax Summary & Advisor Leaderboard */}
      {(showSection('financials') || showSection('team') || activeSection === 'all') && (
      <section
        data-testid="z40-owner-reports"
        aria-label="Owner Multi-Shop Rollup, Sales Tax & Advisor Performance"
        className="flex flex-col gap-4"
      >
        {showSection('financials') && orgRollup && (
          <Card
            density="compact"
            padding="md"
            data-testid="z40-org-rollup"
            className="flex flex-col gap-3"
          >
            <CardHeader className="mb-0">
              <div className="flex items-center gap-2">
                <Building2
                  className="h-4 w-4 text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                <CardTitle>
                  Central Office Multi-Shop Rollup (
                  {orgRollup.totals.shop_count} Location
                  {orgRollup.totals.shop_count === 1 ? '' : 's'})
                </CardTitle>
              </div>
              <div className="flex flex-wrap gap-2 text-xs tabular-nums">
                <Badge variant="accent" size="sm">
                  Org Revenue: {formatCents(orgRollup.totals.revenue_cents)}
                </Badge>
                <Badge variant="outline" size="sm">
                  {orgRollup.totals.ro_count} ROs · Avg Ticket{' '}
                  {formatCents(orgRollup.totals.avg_ticket_cents)}
                </Badge>
                <Badge
                  variant={orgRollup.totals.unpaid_ar_cents > 0 ? 'monitor' : 'pass'}
                  size="sm"
                >
                  Open AR: {formatCents(orgRollup.totals.unpaid_ar_cents)}
                </Badge>
              </div>
            </CardHeader>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                    <th className="py-2 px-3">Shop Location</th>
                    <th className="py-2 px-3 text-right">ROs</th>
                    <th className="py-2 px-3 text-right">Revenue</th>
                    <th className="py-2 px-3 text-right">Avg Ticket</th>
                    <th className="py-2 px-3 text-right">Unpaid A/R</th>
                    <th className="py-2 px-3 text-right">Bay Util.</th>
                  </tr>
                </thead>
                <tbody>
                  {orgRollup.shops.map((shop) => (
                    <tr
                      key={shop.shop_id}
                      data-testid={`org-rollup-shop-${shop.shop_id}`}
                      className="border-b border-[var(--border-subtle)] h-[38px] tabular-nums"
                    >
                      <td className="py-1.5 px-3 font-bold text-[var(--text-primary)]">
                        {shop.shop_name}
                      </td>
                      <td className="py-1.5 px-3 text-right">{shop.ro_count}</td>
                      <td className="py-1.5 px-3 text-right font-bold">
                        {formatCents(shop.revenue_cents)}
                      </td>
                      <td className="py-1.5 px-3 text-right">
                        {formatCents(shop.avg_ticket_cents)}
                      </td>
                      <td className="py-1.5 px-3 text-right">
                        {formatCents(shop.unpaid_ar_cents)}
                      </td>
                      <td className="py-1.5 px-3 text-right">
                        {shop.bay_utilization_pct !== undefined
                          ? `${shop.bay_utilization_pct.toFixed(1)}%`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* CA CDTFA-401-A Monthly Sales Tax Workbench (rendered in 'all' view; 'sales-tax' view lifts it to top) */}
          {activeSection === 'all' && (
            <CdtfaSalesTaxCard
              salesTax={salesTax}
              selectedMonth={salesTaxMonth}
              onMonthChange={setSalesTaxMonth}
              onExportCsv={() => void handleExportSalesTaxCsv()}
            />
          )}

          {/* Service Advisor Performance Leaderboard */}
          {showSection('team') && (
          <Card
            density="compact"
            padding="md"
            data-testid="z40-advisor-leaderboard"
            className="lg:col-span-12 flex flex-col gap-3"
          >
            <CardHeader className="mb-0">
              <div className="flex items-center gap-2">
                <Award
                  className="h-4 w-4 text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                <CardTitle>Service Advisor Leaderboard</CardTitle>
              </div>
              <Badge variant="outline" size="sm">
                <Users className="h-3 w-3" aria-hidden="true" />
                <span>{advisors.length} Advisor(s)</span>
              </Badge>
            </CardHeader>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                    <th className="py-2 px-3">Advisor</th>
                    <th className="py-2 px-3 text-right">ROs</th>
                    <th className="py-2 px-3 text-right">Billed Hrs</th>
                    <th className="py-2 px-3 text-right">Eff. Rate ($/hr)</th>
                    <th className="py-2 px-3 text-right">Auth %</th>
                    <th className="py-2 px-3 text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {advisors.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="py-5 text-center text-[var(--text-muted)]"
                      >
                        No advisor metrics recorded in this window.
                      </td>
                    </tr>
                  ) : (
                    advisors.map((adv) => (
                      <tr
                        key={adv.advisor_user_id}
                        data-testid={`advisor-row-${adv.advisor_user_id}`}
                        className="border-b border-[var(--border-subtle)] h-[38px] tabular-nums"
                      >
                        <td className="py-1.5 px-3 font-bold text-[var(--text-primary)]">
                          {adv.advisor_name}
                        </td>
                        <td className="py-1.5 px-3 text-right">
                          {adv.invoiced_ro_count}/{adv.ro_count}
                        </td>
                        <td className="py-1.5 px-3 text-right">
                          {adv.billed_hours.toFixed(1)}h
                        </td>
                        <td className="py-1.5 px-3 text-right">
                          {formatCents(adv.effective_labor_rate_cents)}/hr
                        </td>
                        <td className="py-1.5 px-3 text-right">
                          {adv.approval_conversion_pct.toFixed(0)}%
                        </td>
                        <td className="py-1.5 px-3 text-right font-bold">
                          {formatCents(adv.total_revenue_cents)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
          )}
        </div>
      </section>
      )}

      {showSection('quickbooks') && (
        <section aria-label="Accounting Integration" className="min-w-0">
          <QboSyncPanel />
        </section>
      )}
    </div>
  );
}

export default function ReportsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6 text-xs text-[var(--text-muted)]">
          Loading shop reports...
        </div>
      }
    >
      <ReportsPageContent />
    </Suspense>
  );
}
