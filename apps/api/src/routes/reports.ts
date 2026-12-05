import type { FastifyInstance } from 'fastify';
import {
  Cdtfa401ASummaryDtoSchema,
  LineTypeSchema,
  SalesTaxCategoryTotalsSchema,
  SalesTaxResellerSummaryDtoSchema,
  SalesTaxRoFlatRowDtoSchema,
  type DiscountTaxScope,
  type RoleCode,
} from '@openmechanic/contracts';
import {
  BPS_SCALE,
  buildCdtfa401ASummary,
  calculateEfficiencyBps,
  calculatePartsGpBps,
  classifyCaCdtfaInvoiceLines,
  evaluateTechEfficiencyStatus,
  formatCentsAsDollars,
  hoursToHundredths,
  maxBigInt,
  mulDivHalfUp,
  qtyToMicro,
  type CaCdtfaInvoiceLineInput,
} from '@openmechanic/finance';
import { ApiError, requireAuth, requireRoles } from '../auth.js';
import {
  hasPermission,
  requireAnyPermission,
  requirePermission,
} from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toBigInt, toSafeNumber } from '../financial-service.js';
import { escapeCsvCellRfc4180, serializeCsvRfc4180 } from '../lib/csv.js';
import { loadCloseoutSettings, loadShopTimezoneAndToday } from './closeout.js';

const PAYROLL_DISCLAIMER =
  'OpenMechanic tracks technician productivity (flagged_hours) and job/break clock punches (clocked_minutes, non_productive_minutes) separately from customer billed_hours. It does NOT calculate statutory piece-rate wages, overtime regular-rate adjustments, or CA Labor Code § 226.2 rest-break pay; export this CSV to your payroll provider (Gusto/ADP).';

function parseDateRange(query: { from?: string; to?: string }): {
  fromIso: string;
  toIso: string;
} {
  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 90 * 86400 * 1000);
  const fromDate = query.from && !Number.isNaN(Date.parse(query.from)) ? new Date(query.from) : defaultFrom;
  const toDate = query.to && !Number.isNaN(Date.parse(query.to)) ? new Date(query.to) : now;
  return {
    fromIso: fromDate.toISOString(),
    toIso: toDate.toISOString(),
  };
}

function escapeCsvCell(val: unknown): string {
  return escapeCsvCellRfc4180(val);
}

export function registerReportsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/reports/kpi', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'reports.financial_view');
    const { fromIso, toIso } = parseDateRange(request.query as { from?: string; to?: string });

    const kpi = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roAgg = await client.query<{ ro_cnt: string }>(
        `SELECT count(*) AS ro_cnt
         FROM repair_orders
         WHERE lane_status <> 'VOIDED'
           AND created_at >= $1::timestamptz
           AND created_at <= $2::timestamptz`,
        [fromIso, toIso],
      );
      const roCount = Number(roAgg.rows[0]?.ro_cnt ?? '0');

      const invAgg = await client.query<{
        inv_count: string;
        total_grand_cents: string | null;
        total_tax_cents: string | null;
      }>(
        `SELECT count(*) AS inv_count,
                COALESCE(SUM(grand_total_cents), 0) AS total_grand_cents,
                COALESCE(SUM(tax_cents), 0) AS total_tax_cents
         FROM invoices
         WHERE status <> 'VOIDED'
           AND finalized_at >= $1::timestamptz
           AND finalized_at <= $2::timestamptz`,
        [fromIso, toIso],
      );

      const invCount = Number(invAgg.rows[0]?.inv_count ?? '0');
      const invoicedTotalCents = toBigInt(invAgg.rows[0]?.total_grand_cents);
      const salesTaxCollectedCents = toBigInt(invAgg.rows[0]?.total_tax_cents);
      const aroCents =
        invCount > 0 ? mulDivHalfUp(invoicedTotalCents, 1n, BigInt(invCount)) : 0n;

      const linesRes = await client.query<{
        line_type: string;
        qty: string;
        billed_hours: string;
        unit_cost_cents: string;
        line_subtotal_cents: string;
      }>(
        `SELECT li.line_type, li.qty, li.billed_hours, li.unit_cost_cents, li.line_subtotal_cents
         FROM line_items li
         JOIN repair_orders ro ON ro.id = li.ro_id
         JOIN jobs j ON j.id = li.job_id
         WHERE ro.lane_status <> 'VOIDED'
           AND j.approval_status <> 'DECLINED'
           AND ro.created_at >= $1::timestamptz
           AND ro.created_at <= $2::timestamptz`,
        [fromIso, toIso],
      );

      let partsRetailCents = 0n;
      let partsCostCents = 0n;
      let laborRevenueCents = 0n;
      let laborHoursHundredths = 0n;
      let nonCoreRevenueCents = 0n;
      let totalCostCents = 0n;

      for (const li of linesRes.rows) {
        const sub = toBigInt(li.line_subtotal_cents);
        const qtyMicro = qtyToMicro(li.qty);
        const unitCost = toBigInt(li.unit_cost_cents);
        const lineCost = mulDivHalfUp(qtyMicro, unitCost, 10_000n);

        if (li.line_type === 'PART') {
          partsRetailCents += sub;
          partsCostCents += lineCost;
          nonCoreRevenueCents += sub;
          totalCostCents += lineCost;
        } else if (li.line_type === 'REPAIR_LABOR' || li.line_type === 'DIAGNOSTIC_LABOR') {
          laborRevenueCents += sub;
          laborHoursHundredths += hoursToHundredths(li.billed_hours);
          nonCoreRevenueCents += sub;
          totalCostCents += lineCost;
        } else if (li.line_type === 'DISCOUNT') {
          nonCoreRevenueCents -= sub < 0n ? -sub : sub;
        } else if (li.line_type !== 'CORE_DEPOSIT') {
          nonCoreRevenueCents += sub;
          totalCostCents += lineCost;
        }
      }

      const partsGpBps = calculatePartsGpBps({
        partsRetailCents,
        partsCostCents,
      });

      const effectiveLaborRateCents =
        laborHoursHundredths > 0n
          ? mulDivHalfUp(laborRevenueCents, 100n, laborHoursHundredths)
          : 0n;

      const totalGpBps =
        nonCoreRevenueCents > 0n
          ? mulDivHalfUp(
              nonCoreRevenueCents - totalCostCents,
              BPS_SCALE,
              nonCoreRevenueCents,
            )
          : 0n;

      const revAgg = await client.query<{ sent_cnt: string; auth_cnt: string }>(
        `SELECT
           count(*) FILTER (WHERE status IN ('SENT', 'AUTHORIZED', 'DECLINED', 'SUPERSEDED')) AS sent_cnt,
           count(*) FILTER (WHERE status = 'AUTHORIZED') AS auth_cnt
         FROM ro_revisions
         WHERE created_at >= $1::timestamptz AND created_at <= $2::timestamptz`,
        [fromIso, toIso],
      );
      const sentCnt = Number(revAgg.rows[0]?.sent_cnt ?? '0');
      const authCnt = Number(revAgg.rows[0]?.auth_cnt ?? '0');
      const dviConversionBps =
        sentCnt > 0 ? mulDivHalfUp(BigInt(authCnt), BPS_SCALE, BigInt(sentCnt)) : 0n;

      const wipAgg = await client.query<{ wip_count: string; wip_cents: string }>(
        `SELECT count(DISTINCT ro.id) AS wip_count,
                COALESCE(SUM(li.line_subtotal_cents), 0) AS wip_cents
         FROM repair_orders ro
         LEFT JOIN line_items li ON li.ro_id = ro.id
         LEFT JOIN jobs j ON j.id = li.job_id
         WHERE ro.lane_status IN ('INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'WAITING_PARTS', 'IN_BAY', 'QC_ROAD_TEST', 'READY_PICKUP')
           AND (j.id IS NULL OR j.approval_status <> 'DECLINED')`,
      );

      const coreAgg = await client.query<{
        pending_cust_count: string;
        pending_cust_cents: string;
        pending_vendor_count: string;
        pending_vendor_cents: string;
      }>(
        `SELECT
           count(*) FILTER (WHERE customer_status IN ('CHARGED_TO_CUSTOMER', 'OLD_CORE_RETURNED')) AS pending_cust_count,
           COALESCE(SUM(customer_core_cents) FILTER (WHERE customer_status IN ('CHARGED_TO_CUSTOMER', 'OLD_CORE_RETURNED')), 0) AS pending_cust_cents,
           count(*) FILTER (WHERE vendor_status IN ('PENDING_REMOVAL', 'IN_CORE_BIN', 'AWAITING_PICKUP', 'SHIPPED_TO_VENDOR')) AS pending_vendor_count,
           COALESCE(SUM(vendor_core_cents) FILTER (WHERE vendor_status IN ('PENDING_REMOVAL', 'IN_CORE_BIN', 'AWAITING_PICKUP', 'SHIPPED_TO_VENDOR')), 0) AS pending_vendor_cents
         FROM core_returns`,
      );

      return {
        from: fromIso,
        to: toIso,
        period: { from: fromIso, to: toIso },
        ro_count: roCount,
        closed_invoice_count: invCount,
        invoiced_count: invCount,
        invoiced_total_cents: Number(invoicedTotalCents),
        invoiced_revenue_cents: Number(invoicedTotalCents),
        estimated_pipeline_cents: Number(nonCoreRevenueCents),
        aro_cents: Number(aroCents),
        parts_retail_cents: Number(partsRetailCents),
        parts_cost_cents: Number(partsCostCents),
        parts_gp_bps: Number(partsGpBps),
        parts_gp_percent: Number(partsGpBps) / 100,
        labor_revenue_cents: Number(laborRevenueCents),
        labor_hours: Number(laborHoursHundredths) / 100,
        labor_billed_hours: Number(laborHoursHundredths) / 100,
        effective_labor_rate_cents: Number(effectiveLaborRateCents),
        total_revenue_cents: Number(nonCoreRevenueCents),
        total_cost_cents: Number(totalCostCents),
        total_gp_bps: Number(totalGpBps),
        total_gp_percent: Number(totalGpBps) / 100,
        dvi_sent_count: sentCnt,
        dvi_authorized_count: authCnt,
        dvi_conversion_bps: Number(dviConversionBps),
        dvi_conversion_percent: Number(dviConversionBps) / 100,
        open_wip_count: Number(wipAgg.rows[0]?.wip_count ?? '0'),
        open_wip_cents: toSafeNumber(wipAgg.rows[0]?.wip_cents),
        pending_customer_core_cents: toSafeNumber(coreAgg.rows[0]?.pending_cust_cents),
        pending_customer_cores_count: Number(coreAgg.rows[0]?.pending_cust_count ?? '0'),
        pending_customer_cores_cents: toSafeNumber(coreAgg.rows[0]?.pending_cust_cents),
        pending_vendor_core_cents: toSafeNumber(coreAgg.rows[0]?.pending_vendor_cents),
        pending_vendor_cores_count: Number(coreAgg.rows[0]?.pending_vendor_count ?? '0'),
        pending_vendor_cores_cents: toSafeNumber(coreAgg.rows[0]?.pending_vendor_cents),
        sales_tax_collected_cents: Number(salesTaxCollectedCents),
      };
    });

    return reply.send(kpi);
  });

  async function computePayrollReport(
    client: import('pg').PoolClient,
    shopId: string,
    fromIso: string,
    toIso: string,
  ) {
    const usersRes = await client.query<{
      id: string;
      full_name: string;
      email: string;
      hourly_base_rate_cents: string;
      flat_rate_cents: string;
      role_code: string;
    }>(
      `SELECT u.id, u.full_name, u.email, u.hourly_base_rate_cents, u.flat_rate_cents, r.code AS role_code
       FROM user_shop_roles usr
       JOIN users u ON u.id = usr.user_id
       JOIN roles r ON r.id = usr.role_id
       WHERE usr.shop_id = $1 AND u.is_active = true
       ORDER BY u.full_name ASC`,
      [shopId],
    );

    const timeRes = await client.query<{
      tech_user_id: string;
      entry_kind: string;
      clocked_minutes: number;
      flagged_hours: string;
    }>(
      `SELECT tech_user_id, entry_kind, clocked_minutes, flagged_hours
       FROM tech_time_entries
       WHERE started_at >= $1::timestamptz AND started_at <= $2::timestamptz`,
      [fromIso, toIso],
    );

    const billedRes = await client.query<{
      tech_id: string;
      billed_hours: string;
      completed_flagged_hours: string;
    }>(
      `SELECT COALESCE(li.tech_user_id, j.tech_user_id) AS tech_id,
              COALESCE(SUM(li.billed_hours), 0) AS billed_hours,
              COALESCE(SUM(li.flagged_hours) FILTER (
                WHERE j.work_status = 'COMPLETED'
                  AND ro.lane_status IN ('IN_BAY', 'QC_ROAD_TEST', 'READY_PICKUP', 'INVOICED', 'CLOSED')
              ), 0) AS completed_flagged_hours
       FROM line_items li
       JOIN jobs j ON j.id = li.job_id
       JOIN repair_orders ro ON ro.id = li.ro_id
       WHERE ro.lane_status <> 'VOIDED'
         AND j.approval_status <> 'DECLINED'
         AND li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')
         AND COALESCE(li.tech_user_id, j.tech_user_id) IS NOT NULL
         AND ro.created_at >= $1::timestamptz
         AND ro.created_at <= $2::timestamptz
       GROUP BY COALESCE(li.tech_user_id, j.tech_user_id)`,
      [fromIso, toIso],
    );

    const billedByTech = new Map<string, { billedHundredths: bigint; lineFlaggedHundredths: bigint }>();
    for (const row of billedRes.rows) {
      billedByTech.set(row.tech_id, {
        billedHundredths: hoursToHundredths(row.billed_hours),
        lineFlaggedHundredths: hoursToHundredths(row.completed_flagged_hours),
      });
    }

    const techRows = usersRes.rows
      .filter((u) => u.role_code === 'TECH' || billedByTech.has(u.id) || timeRes.rows.some((t) => t.tech_user_id === u.id))
      .map((u) => {
        const entries = timeRes.rows.filter((t) => t.tech_user_id === u.id);
        let clockedMinutes = 0;
        let nonProductiveMinutes = 0;
        let punchFlaggedHundredths = 0n;

        for (const e of entries) {
          if (e.entry_kind === 'JOB_WORK' || e.entry_kind === 'SHIFT_CLOCK') {
            clockedMinutes += Number(e.clocked_minutes ?? 0);
          } else if (e.entry_kind === 'NON_PRODUCTIVE_BREAK') {
            nonProductiveMinutes += Number(e.clocked_minutes ?? 0);
          } else if (e.entry_kind === 'FLAT_RATE_FLAG' || e.entry_kind === 'FLAG_ADJUSTMENT') {
            punchFlaggedHundredths += hoursToHundredths(e.flagged_hours);
          }
        }

        const lineStats = billedByTech.get(u.id);
        const billedHundredths = lineStats?.billedHundredths ?? 0n;
        const flaggedHundredths =
          punchFlaggedHundredths > 0n
            ? punchFlaggedHundredths
            : clockedMinutes > 0
              ? (lineStats?.lineFlaggedHundredths ?? 0n)
              : 0n;

        const flaggedHours = Number(flaggedHundredths) / 100;
        const billedHours = Number(billedHundredths) / 100;

        // Efficiency = (flagged_hours * 60) / clocked_minutes * 100
        const effEval = evaluateTechEfficiencyStatus({
          flaggedHundredths,
          clockedMinutes: BigInt(clockedMinutes),
        });
        const effBps = calculateEfficiencyBps(flaggedHundredths, BigInt(clockedMinutes));
        const efficiencyPct = Number(effBps) / 100;

        return {
          tech_user_id: u.id,
          tech_name: u.full_name,
          full_name: u.full_name,
          email: u.email,
          role_code: u.role_code,
          hourly_base_rate_cents: toSafeNumber(u.hourly_base_rate_cents),
          flat_rate_cents: toSafeNumber(u.flat_rate_cents),
          billed_hours: billedHours,
          flagged_hours: flaggedHours,
          clocked_minutes: clockedMinutes,
          non_productive_minutes: nonProductiveMinutes,
          efficiency_pct: efficiencyPct,
          clocked_incomplete: effEval.clockedIncomplete,
          anomaly_flagged: effEval.anomalyFlagged,
        };
      });

    return {
      from: fromIso,
      to: toIso,
      period: { from: fromIso, to: toIso },
      payrollDisclaimer: PAYROLL_DISCLAIMER,
      payroll_disclaimer: PAYROLL_DISCLAIMER,
      technicians: techRows,
    };
  }

  app.get('/v1/reports/payroll', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'reports.financial_view');
    const { fromIso, toIso } = parseDateRange(request.query as { from?: string; to?: string });
    const canViewPayRates = hasPermission(session, 'payroll.view_rates');

    const report = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const full = await computePayrollReport(client, session.shopId, fromIso, toIso);
      if (canViewPayRates) return full;
      return {
        ...full,
        technicians: full.technicians.map((t) => ({
          ...t,
          hourly_base_rate_cents: null,
          flat_rate_cents: null,
        })),
      };
    });

    return reply.send(report);
  });

  app.get('/v1/reports/tech-efficiency', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { fromIso, toIso } = parseDateRange(request.query as { from?: string; to?: string });

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const payroll = await computePayrollReport(client, session.shopId, fromIso, toIso);

      const activeRes = await client.query<{
        entry_id: string;
        tech_user_id: string;
        ro_id: string | null;
        ro_number: number | null;
        job_id: string | null;
        job_title: string | null;
        bay_label: string | null;
        started_at: string;
      }>(
        `SELECT t.id AS entry_id, t.tech_user_id, t.ro_id, ro.ro_number, t.job_id,
                j.title AS job_title, ro.bay_label, t.started_at
         FROM tech_time_entries t
         LEFT JOIN repair_orders ro ON ro.id = t.ro_id
         LEFT JOIN jobs j ON j.id = t.job_id
         WHERE t.ended_at IS NULL AND t.entry_kind = 'JOB_WORK'
         ORDER BY t.started_at DESC`,
      );

      const activeByTech = new Map<
        string,
        {
          entry_id: string;
          ro_id: string | null;
          ro_number: number | null;
          job_id: string | null;
          job_title: string | null;
          bay_label: string | null;
          started_at: string;
          elapsed_seconds: number;
        }
      >();

      const nowMs = Date.now();
      for (const row of activeRes.rows) {
        if (!activeByTech.has(row.tech_user_id)) {
          const startedMs = Date.parse(row.started_at);
          activeByTech.set(row.tech_user_id, {
            entry_id: row.entry_id,
            ro_id: row.ro_id,
            ro_number: row.ro_number,
            job_id: row.job_id,
            job_title: row.job_title,
            bay_label: row.bay_label,
            started_at: row.started_at,
            elapsed_seconds: Math.max(0, Math.floor((nowMs - startedMs) / 1000)),
          });
        }
      }

      const visibleTechs =
        session.roleCode === 'TECH'
          ? payroll.technicians.filter((t) => t.tech_user_id === session.userId)
          : payroll.technicians;

      const technicians = visibleTechs.map((t) => {
        const flaggedHundredths = hoursToHundredths(t.flagged_hours.toFixed(2));
        const active = activeByTech.get(t.tech_user_id) ?? null;
        const activeMinutes = active ? Math.max(1, Math.floor(active.elapsed_seconds / 60)) : 0;
        const totalClockedMinutes = t.clocked_minutes + activeMinutes;
        const efficiencyBpsBig = calculateEfficiencyBps(
          flaggedHundredths,
          BigInt(totalClockedMinutes),
        );
        const efficiencyBps = Number(efficiencyBpsBig);

        return {
          tech_user_id: t.tech_user_id,
          tech_name: t.tech_name,
          active_timer: active,
          clocked_minutes: totalClockedMinutes,
          non_productive_minutes: t.non_productive_minutes,
          flagged_hours: t.flagged_hours,
          billed_hours: t.billed_hours,
          efficiency_bps: efficiencyBps,
          efficiency_pct: Number(efficiencyBpsBig) / 100,
        };
      });

      return {
        from: fromIso,
        to: toIso,
        generated_at: new Date().toISOString(),
        technicians,
        payroll_disclaimer: PAYROLL_DISCLAIMER,
        payrollDisclaimer: PAYROLL_DISCLAIMER,
      };
    });

    return reply.send(out);
  });

  app.get('/v1/reports/payroll.csv', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'reports.financial_view');
    const { fromIso, toIso } = parseDateRange(request.query as { from?: string; to?: string });

    const report = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      return computePayrollReport(client, session.shopId, fromIso, toIso);
    });

    const lines: string[] = [
      `# ${PAYROLL_DISCLAIMER}`,
      [
        'tech_user_id',
        'full_name',
        'email',
        'billed_hours',
        'flagged_hours',
        'clocked_minutes',
        'non_productive_minutes',
        'efficiency_pct',
      ].join(','),
    ];

    for (const t of report.technicians) {
      lines.push(
        [
          t.tech_user_id,
          t.full_name,
          t.email,
          t.billed_hours.toFixed(2),
          t.flagged_hours.toFixed(2),
          t.clocked_minutes,
          t.non_productive_minutes,
          t.efficiency_pct.toFixed(1),
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }

    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="openmechanic-tech-payroll.csv"')
      .send(lines.join('\n'));
  });

  app.get('/v1/reports/ar-aging', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'reports.financial_view');

    const aging = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const invRes = await client.query<{
        invoice_id: string;
        invoice_number: number;
        ro_id: string;
        ro_number: number;
        fleet_po_number: string | null;
        grand_total_cents: string;
        amount_paid_cents: string;
        balance_due_cents: string;
        finalized_at: string;
        ar_due_date: string | null;
        status: string;
        customer_id: string;
        customer_type: string;
        first_name: string;
        last_name: string;
        company_name: string | null;
        payment_terms_days: number;
        fleet_credit_limit_cents: string;
      }>(
        `SELECT i.id AS invoice_id, i.invoice_number, i.ro_id, ro.ro_number, ro.fleet_po_number,
                i.grand_total_cents, i.amount_paid_cents, i.balance_due_cents,
                i.finalized_at, i.ar_due_date, i.status,
                c.id AS customer_id, c.customer_type, c.first_name, c.last_name,
                c.company_name, c.payment_terms_days, c.fleet_credit_limit_cents
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         JOIN customers c ON c.id = ro.customer_id
         WHERE i.status IN ('OPEN', 'PARTIALLY_PAID')
           AND i.balance_due_cents > 0
         ORDER BY i.finalized_at ASC`,
      );

      const nowMs = Date.now();
      const byCustomer = new Map<
        string,
        {
          customer_id: string;
          customer_name: string;
          customer_type: string;
          payment_terms_days: number;
          fleet_credit_limit_cents: bigint;
          current_cents: bigint;
          days_1_30_cents: bigint;
          days_31_60_cents: bigint;
          days_61_90_cents: bigint;
          days_90_plus_cents: bigint;
          total_ar_cents: bigint;
          invoices: Array<Record<string, unknown>>;
        }
      >();

      for (const row of invRes.rows) {
        const balance = toBigInt(row.balance_due_cents);
        const dueAnchorMs = row.ar_due_date
          ? Date.parse(row.ar_due_date)
          : Date.parse(row.finalized_at);
        const daysPastDue = Math.floor((nowMs - dueAnchorMs) / 86400_000);

        let group = byCustomer.get(row.customer_id);
        if (!group) {
          const customerName =
            row.company_name || `${row.first_name} ${row.last_name}`.trim();
          group = {
            customer_id: row.customer_id,
            customer_name: customerName,
            customer_type: row.customer_type,
            payment_terms_days: row.payment_terms_days,
            fleet_credit_limit_cents: toBigInt(row.fleet_credit_limit_cents),
            current_cents: 0n,
            days_1_30_cents: 0n,
            days_31_60_cents: 0n,
            days_61_90_cents: 0n,
            days_90_plus_cents: 0n,
            total_ar_cents: 0n,
            invoices: [],
          };
          byCustomer.set(row.customer_id, group);
        }

        if (daysPastDue <= 0) {
          group.current_cents += balance;
        } else if (daysPastDue <= 30) {
          group.days_1_30_cents += balance;
        } else if (daysPastDue <= 60) {
          group.days_31_60_cents += balance;
        } else if (daysPastDue <= 90) {
          group.days_61_90_cents += balance;
        } else {
          group.days_90_plus_cents += balance;
        }
        group.total_ar_cents += balance;

        const isInvoiceOverdue =
          daysPastDue > 0 || (row.payment_terms_days === 0 && daysPastDue >= 1);

        group.invoices.push({
          invoice_id: row.invoice_id,
          invoice_number: row.invoice_number,
          ro_id: row.ro_id,
          ro_number: row.ro_number,
          fleet_po_number: row.fleet_po_number,
          grand_total_cents: toSafeNumber(row.grand_total_cents),
          amount_paid_cents: toSafeNumber(row.amount_paid_cents),
          balance_due_cents: Number(balance),
          finalized_at: row.finalized_at,
          ar_due_date: row.ar_due_date,
          days_past_due: Math.max(0, daysPastDue),
          is_overdue: isInvoiceOverdue,
          status: row.status,
        });
      }

      let grandTotalAr = 0n;
      const accounts = Array.from(byCustomer.values())
        .map((g) => {
          grandTotalAr += g.total_ar_cents;
          const utilPct =
            g.fleet_credit_limit_cents > 0n
              ? Number(mulDivHalfUp(g.total_ar_cents, 1000n, g.fleet_credit_limit_cents)) / 10
              : 0;
          const maxDaysPastDue = g.invoices.reduce(
            (mx, inv) => Math.max(mx, Number(inv['days_past_due'] ?? 0)),
            0,
          );
          const hasOverdue = g.invoices.some((inv) => Boolean(inv['is_overdue']));
          return {
            customer_id: g.customer_id,
            customer_name: g.customer_name,
            customer_type: g.customer_type,
            payment_terms_days: g.payment_terms_days,
            net_terms_days: g.payment_terms_days,
            fleet_credit_limit_cents: Number(g.fleet_credit_limit_cents),
            current_cents: Number(g.current_cents),
            days_1_30_cents: Number(g.days_1_30_cents),
            days_31_60_cents: Number(g.days_31_60_cents),
            days_61_90_cents: Number(g.days_61_90_cents),
            days_90_plus_cents: Number(g.days_90_plus_cents),
            total_ar_cents: Number(g.total_ar_cents),
            open_invoice_count: g.invoices.length,
            credit_utilization_pct: utilPct,
            max_days_past_due: maxDaysPastDue,
            has_overdue: hasOverdue,
            invoices: g.invoices,
          };
        })
        .sort((a, b) => {
          if (a.has_overdue !== b.has_overdue) return a.has_overdue ? -1 : 1;
          if (b.max_days_past_due !== a.max_days_past_due) {
            return b.max_days_past_due - a.max_days_past_due;
          }
          return b.total_ar_cents - a.total_ar_cents;
        });

      return {
        as_of: new Date().toISOString(),
        total_ar_cents: Number(grandTotalAr),
        account_count: accounts.length,
        rows: accounts,
        accounts,
      };
    });

    return reply.send(aging);
  });

  app.get('/v1/reports/trends', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'reports.financial_view');
    const { fromIso, toIso } = parseDateRange(request.query as { from?: string; to?: string });

    const trends = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const fromMs = Date.parse(fromIso);
      const toMs = Date.parse(toIso);
      const spanDays = Math.max(1, Math.ceil((toMs - fromMs) / 86400_000));
      const useDaily = spanDays <= 21;

      const linesRes = await client.query<{
        ro_id: string;
        ro_created_at: string;
        line_type: string;
        qty: string;
        unit_cost_cents: string;
        line_subtotal_cents: string;
      }>(
        `SELECT ro.id AS ro_id, ro.created_at AS ro_created_at,
                li.line_type, li.qty, li.unit_cost_cents, li.line_subtotal_cents
         FROM repair_orders ro
         LEFT JOIN line_items li ON li.ro_id = ro.id
         LEFT JOIN jobs j ON j.id = li.job_id
         WHERE ro.lane_status <> 'VOIDED'
           AND (j.id IS NULL OR j.approval_status <> 'DECLINED')
           AND ro.created_at >= $1::timestamptz
           AND ro.created_at <= $2::timestamptz
         ORDER BY ro.created_at ASC`,
        [fromIso, toIso],
      );

      interface BucketAcc {
        key: string;
        label: string;
        period_start: string;
        roIds: Set<string>;
        revenueCents: bigint;
        costCents: bigint;
        partsCents: bigint;
        laborCents: bigint;
      }

      const bucketMap = new Map<string, BucketAcc>();
      let mixPartsCents = 0n;
      let mixLaborCents = 0n;
      let mixFeesSubletCents = 0n;

      function getBucketKeyAndLabel(dateIso: string): { key: string; label: string; periodStart: string } {
        const d = new Date(dateIso);
        if (useDaily) {
          const dayKey = d.toISOString().slice(0, 10);
          const label = d.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            timeZone: 'UTC',
          });
          return { key: dayKey, label, periodStart: `${dayKey}T00:00:00.000Z` };
        }
        // Weekly bucket starting Monday UTC
        const day = d.getUTCDay();
        const diffToMon = (day + 6) % 7;
        const mon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diffToMon));
        const key = mon.toISOString().slice(0, 10);
        const label = mon.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC',
        });
        return { key, label, periodStart: `${key}T00:00:00.000Z` };
      }

      for (const row of linesRes.rows) {
        const { key, label, periodStart } = getBucketKeyAndLabel(row.ro_created_at);
        let bucket = bucketMap.get(key);
        if (!bucket) {
          bucket = {
            key,
            label,
            period_start: periodStart,
            roIds: new Set<string>(),
            revenueCents: 0n,
            costCents: 0n,
            partsCents: 0n,
            laborCents: 0n,
          };
          bucketMap.set(key, bucket);
        }
        bucket.roIds.add(row.ro_id);

        if (!row.line_type) continue;
        const sub = toBigInt(row.line_subtotal_cents);
        const qtyMicro = qtyToMicro(row.qty);
        const unitCost = toBigInt(row.unit_cost_cents);
        const lineCost = mulDivHalfUp(qtyMicro, unitCost, 10_000n);

        if (row.line_type === 'PART') {
          bucket.partsCents += sub;
          bucket.revenueCents += sub;
          bucket.costCents += lineCost;
          mixPartsCents += sub;
        } else if (row.line_type === 'REPAIR_LABOR' || row.line_type === 'DIAGNOSTIC_LABOR') {
          bucket.laborCents += sub;
          bucket.revenueCents += sub;
          bucket.costCents += lineCost;
          mixLaborCents += sub;
        } else if (row.line_type === 'DISCOUNT') {
          const disc = sub < 0n ? -sub : sub;
          bucket.revenueCents -= disc;
        } else if (row.line_type !== 'CORE_DEPOSIT') {
          bucket.revenueCents += sub;
          bucket.costCents += lineCost;
          mixFeesSubletCents += sub;
        }
      }

      const buckets = Array.from(bucketMap.values())
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((b) => {
          const gpBps =
            b.revenueCents > 0n
              ? mulDivHalfUp(b.revenueCents - b.costCents, BPS_SCALE, b.revenueCents)
              : 0n;
          return {
            label: b.label,
            period_start: b.period_start,
            revenue_cents: Number(b.revenueCents),
            parts_cents: Number(b.partsCents),
            labor_cents: Number(b.laborCents),
            ro_count: b.roIds.size,
            gp_bps: Number(gpBps),
            gp_pct: Number(gpBps) / 100,
          };
        });

      return {
        from: fromIso,
        to: toIso,
        granularity: useDaily ? ('DAY' as const) : ('WEEK' as const),
        buckets,
        mix: {
          parts_cents: Number(mixPartsCents),
          labor_cents: Number(mixLaborCents),
          fees_sublet_cents: Number(mixFeesSubletCents),
        },
      };
    });

    return reply.send(trends);
  });

  app.get('/v1/reports/org-rollup', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER']);
    const { fromIso, toIso } = parseDateRange(request.query as { from?: string; to?: string });

    const userShopsRes = await ctx.appPool.query<{
      shop_id: string;
      organization_id: string;
      shop_name: string;
      role_code: RoleCode;
    }>('SELECT shop_id, organization_id, shop_name, role_code FROM public.list_user_shops($1)', [
      session.userId,
    ]);

    const authorizedShops = userShopsRes.rows.filter(
      (s) => s.organization_id === session.organizationId && s.role_code === 'OWNER',
    );

    const shopRows: Array<{
      shop_id: string;
      shop_name: string;
      public_slug: string | null;
      state_code: string;
      default_currency: string;
      ro_count: number;
      open_ro_count: number;
      invoiced_ro_count: number;
      invoice_count: number;
      revenue_cents: number;
      avg_ticket_cents: number;
      tax_cents: number;
      unpaid_ar_cents: number;
      bay_count: number;
      active_bay_count: number;
      bay_utilization_pct: number;
    }> = [];

    let totalRoCount = 0;
    let totalInvoiceCount = 0;
    let totalRevenueCents = 0n;
    let totalTaxCents = 0n;
    let totalUnpaidArCents = 0n;
    let totalBays = 0;
    let totalActiveBays = 0;

    for (const entry of authorizedShops) {
      const shopMetric = await runTenantTx(ctx, entry.shop_id, session.userId, async (client) => {
        const metaRes = await client.query<{
          name: string;
          public_slug: string | null;
          state_code: string;
          default_currency: string | null;
          bay_labels_jsonb: unknown;
        }>(
          `SELECT name, public_slug, state_code, default_currency, bay_labels_jsonb
           FROM shops WHERE id = $1`,
          [entry.shop_id],
        );
        const meta = metaRes.rows[0];
        const bayCount = Array.isArray(meta?.bay_labels_jsonb) && meta.bay_labels_jsonb.length > 0
          ? meta.bay_labels_jsonb.length
          : 4;

        const roAgg = await client.query<{
          ro_cnt: string;
          open_ro_cnt: string;
          invoiced_ro_cnt: string;
          active_bay_cnt: string;
        }>(
          `SELECT count(*) FILTER (
                    WHERE lane_status <> 'VOIDED'
                      AND created_at >= $1::timestamptz
                      AND created_at <= $2::timestamptz
                  ) AS ro_cnt,
                  count(*) FILTER (
                    WHERE lane_status NOT IN ('INVOICED', 'CLOSED', 'VOIDED')
                  ) AS open_ro_cnt,
                  count(*) FILTER (
                    WHERE lane_status IN ('INVOICED', 'CLOSED')
                      AND created_at >= $1::timestamptz
                      AND created_at <= $2::timestamptz
                  ) AS invoiced_ro_cnt,
                  count(*) FILTER (
                    WHERE lane_status IN ('IN_BAY', 'QC_ROAD_TEST')
                  ) AS active_bay_cnt
           FROM repair_orders`,
          [fromIso, toIso],
        );
        const roCount = Number(roAgg.rows[0]?.ro_cnt ?? '0');
        const openRoCount = Number(roAgg.rows[0]?.open_ro_cnt ?? '0');
        const invoicedRoCount = Number(roAgg.rows[0]?.invoiced_ro_cnt ?? '0');
        const activeBayCount = Number(roAgg.rows[0]?.active_bay_cnt ?? '0');

        const invAgg = await client.query<{
          inv_cnt: string;
          rev_cents: string | null;
          tax_cents: string | null;
        }>(
          `SELECT count(*) AS inv_cnt,
                  COALESCE(SUM(grand_total_cents), 0) AS rev_cents,
                  COALESCE(SUM(tax_cents), 0) AS tax_cents
           FROM invoices
           WHERE status <> 'VOIDED'
             AND finalized_at >= $1::timestamptz
             AND finalized_at <= $2::timestamptz`,
          [fromIso, toIso],
        );
        const invCount = Number(invAgg.rows[0]?.inv_cnt ?? '0');
        const revCents = toBigInt(invAgg.rows[0]?.rev_cents);
        const taxCents = toBigInt(invAgg.rows[0]?.tax_cents);
        const avgTicketCents = invCount > 0 ? mulDivHalfUp(revCents, 1n, BigInt(invCount)) : 0n;

        const arAgg = await client.query<{ ar_cents: string | null }>(
          `SELECT COALESCE(SUM(balance_due_cents), 0) AS ar_cents
           FROM invoices
           WHERE status IN ('OPEN', 'PARTIALLY_PAID')
             AND balance_due_cents > 0`,
        );
        const unpaidArCents = toBigInt(arAgg.rows[0]?.ar_cents);
        const utilPct =
          bayCount > 0 ? Math.min(100, Number(((activeBayCount / bayCount) * 100).toFixed(1))) : 0;

        return {
          shop_id: entry.shop_id,
          shop_name: meta?.name ?? entry.shop_name,
          public_slug: meta?.public_slug ?? null,
          state_code: meta?.state_code ?? 'CA',
          default_currency: meta?.default_currency ?? 'USD',
          ro_count: roCount,
          open_ro_count: openRoCount,
          invoiced_ro_count: invoicedRoCount,
          invoice_count: invCount,
          revenueCents: revCents,
          avgTicketCents,
          taxCents,
          unpaidArCents,
          bay_count: bayCount,
          active_bay_count: activeBayCount,
          bay_utilization_pct: utilPct,
        };
      });

      totalRoCount += shopMetric.ro_count;
      totalInvoiceCount += shopMetric.invoice_count;
      totalRevenueCents += shopMetric.revenueCents;
      totalTaxCents += shopMetric.taxCents;
      totalUnpaidArCents += shopMetric.unpaidArCents;
      totalBays += shopMetric.bay_count;
      totalActiveBays += shopMetric.active_bay_count;

      shopRows.push({
        shop_id: shopMetric.shop_id,
        shop_name: shopMetric.shop_name,
        public_slug: shopMetric.public_slug,
        state_code: shopMetric.state_code,
        default_currency: shopMetric.default_currency,
        ro_count: shopMetric.ro_count,
        open_ro_count: shopMetric.open_ro_count,
        invoiced_ro_count: shopMetric.invoiced_ro_count,
        invoice_count: shopMetric.invoice_count,
        revenue_cents: Number(shopMetric.revenueCents),
        avg_ticket_cents: Number(shopMetric.avgTicketCents),
        tax_cents: Number(shopMetric.taxCents),
        unpaid_ar_cents: Number(shopMetric.unpaidArCents),
        bay_count: shopMetric.bay_count,
        active_bay_count: shopMetric.active_bay_count,
        bay_utilization_pct: shopMetric.bay_utilization_pct,
      });
    }

    const totalAvgTicketCents =
      totalInvoiceCount > 0 ? mulDivHalfUp(totalRevenueCents, 1n, BigInt(totalInvoiceCount)) : 0n;
    const totalBayUtilPct =
      totalBays > 0 ? Math.min(100, Number(((totalActiveBays / totalBays) * 100).toFixed(1))) : 0;

    return reply.send({
      from: fromIso,
      to: toIso,
      organization_id: session.organizationId,
      totals: {
        shop_count: shopRows.length,
        ro_count: totalRoCount,
        invoice_count: totalInvoiceCount,
        revenue_cents: Number(totalRevenueCents),
        avg_ticket_cents: Number(totalAvgTicketCents),
        tax_cents: Number(totalTaxCents),
        unpaid_ar_cents: Number(totalUnpaidArCents),
        bay_count: totalBays,
        active_bay_count: totalActiveBays,
        bay_utilization_pct: totalBayUtilPct,
      },
      shops: shopRows,
    });
  });

  app.get('/v1/reports/sales-tax', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['accounting.closeout_tax', 'reports.financial_view']);
    const query = request.query as {
      month?: string;
      from?: string;
      to?: string;
      format?: string;
    };

    const monthParam = query.month?.trim() || null;
    if (monthParam) {
      if (!/^\d{4}-\d{2}$/.test(monthParam)) {
        throw new ApiError(400, 'INVALID_MONTH', 'month must be in YYYY-MM format');
      }
      const mNum = Number(monthParam.slice(5, 7));
      if (!Number.isInteger(mNum) || mNum < 1 || mNum > 12) {
        throw new ApiError(400, 'INVALID_MONTH', 'Invalid month number in YYYY-MM');
      }
    }

    const { fromIso, toIso } = parseDateRange(query);

    const report = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const shopInfo = await loadShopTimezoneAndToday(client, session.shopId);
      const closeoutExt = await loadCloseoutSettings(client, session.shopId);

      let fromDateStr: string;
      let toDateStr: string;
      let windowStartIso: string;
      let windowEndIso: string;

      if (monthParam) {
        const y = Number(monthParam.slice(0, 4));
        const m = Number(monthParam.slice(5, 7));
        const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
        fromDateStr = `${monthParam}-01`;
        toDateStr = `${monthParam}-${String(lastDay).padStart(2, '0')}`;
        const nextY = m === 12 ? y + 1 : y;
        const nextM = m === 12 ? 1 : m + 1;
        const nextMonthFirst = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
        const bRes = await client.query<{ start_at: Date | string; end_at: Date | string }>(
          `SELECT (($1::date::timestamp) AT TIME ZONE $3) AS start_at,
                  (($2::date::timestamp) AT TIME ZONE $3) AS end_at`,
          [fromDateStr, nextMonthFirst, shopInfo.timezone],
        );
        windowStartIso = new Date(String(bRes.rows[0]!.start_at)).toISOString();
        windowEndIso = new Date(String(bRes.rows[0]!.end_at)).toISOString();
      } else {
        windowStartIso = fromIso;
        windowEndIso = toIso;
        const dRes = await client.query<{ from_d: string; to_d: string }>(
          `SELECT to_char(($1::timestamptz AT TIME ZONE $3)::date, 'YYYY-MM-DD') AS from_d,
                  to_char(($2::timestamptz AT TIME ZONE $3)::date, 'YYYY-MM-DD') AS to_d`,
          [windowStartIso, windowEndIso, shopInfo.timezone],
        );
        fromDateStr = dRes.rows[0]?.from_d ?? windowStartIso.slice(0, 10);
        toDateStr = dRes.rows[0]?.to_d ?? windowEndIso.slice(0, 10);
      }

      const taxProfileRes = await client.query<{
        name: string;
        parts_taxable: boolean;
        repair_labor_taxable: boolean;
        diag_labor_taxable: boolean;
        sublet_taxable: boolean;
        shop_supply_taxable: boolean;
        hazmat_taxable: boolean;
        core_taxable: boolean;
        refund_tax_on_core_return: boolean;
        tax_calculation_mode: string;
        combined_rate_ppm: number;
      }>(
        `SELECT name, parts_taxable, repair_labor_taxable, diag_labor_taxable,
                sublet_taxable, shop_supply_taxable, hazmat_taxable, core_taxable,
                refund_tax_on_core_return, tax_calculation_mode, combined_rate_ppm
         FROM tax_jurisdiction_profiles
         WHERE shop_id = $1
         ORDER BY is_default DESC, created_at ASC
         LIMIT 1`,
        [session.shopId],
      );
      const dbProf = taxProfileRes.rows[0];
      const profileSpec = {
        partsTaxable: dbProf?.parts_taxable ?? true,
        repairLaborTaxable: dbProf?.repair_labor_taxable ?? false,
        diagLaborTaxable: dbProf?.diag_labor_taxable ?? false,
        subletTaxable: dbProf?.sublet_taxable ?? false,
        shopSupplyTaxable: dbProf?.shop_supply_taxable ?? false,
        hazmatTaxable: dbProf?.hazmat_taxable ?? false,
        coreTaxable: dbProf?.core_taxable ?? false,
        refundTaxOnCoreReturn: dbProf?.refund_tax_on_core_return ?? true,
        taxCalculationMode:
          dbProf?.tax_calculation_mode === 'LINE_HALF_UP' ? ('LINE_HALF_UP' as const) : ('BUCKET_HALF_UP' as const),
        combinedRatePpm: BigInt(dbProf?.combined_rate_ppm ?? 92_500),
      };

      const invRes = await client.query<{
        id: string;
        ro_id: string;
        ro_number: number;
        invoice_number: number;
        finalized_at: Date | string;
        local_date: string;
        local_month: string;
        tax_cents: string;
        grand_total_cents: string;
        customer_id: string;
        tax_exempt: boolean;
        tax_exempt_cert_no: string | null;
        company_name: string | null;
        first_name: string;
        last_name: string;
      }>(
        `SELECT i.id, i.ro_id, ro.ro_number, i.invoice_number, i.finalized_at,
                to_char((i.finalized_at AT TIME ZONE $3)::date, 'YYYY-MM-DD') AS local_date,
                to_char((i.finalized_at AT TIME ZONE $3)::date, 'YYYY-MM') AS local_month,
                i.tax_cents::text, i.grand_total_cents::text,
                c.id AS customer_id, c.tax_exempt, c.tax_exempt_cert_no,
                c.company_name, c.first_name, c.last_name
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         JOIN customers c ON c.id = ro.customer_id
         WHERE i.shop_id = $1
           AND i.status <> 'VOIDED'
           AND ro.lane_status <> 'VOIDED'
           AND i.finalized_at >= $2::timestamptz
           AND ${monthParam ? 'i.finalized_at < $4::timestamptz' : 'i.finalized_at <= $4::timestamptz'}
         ORDER BY i.finalized_at ASC`,
        [session.shopId, windowStartIso, shopInfo.timezone, windowEndIso],
      );

      const roIds = invRes.rows.map((r) => r.ro_id);
      const linesByRo = new Map<string, CaCdtfaInvoiceLineInput[]>();
      if (roIds.length > 0) {
        // Gate 1 Catch #1: query li.is_taxable (schema.ts:617), never is_taxable_override
        const liRes = await client.query<{
          id: string;
          ro_id: string;
          line_type: string;
          line_subtotal_cents: string;
          is_taxable: boolean;
          discount_cents: string;
          discount_tax_scope: DiscountTaxScope | null;
        }>(
          `SELECT li.id, li.ro_id, li.line_type, li.line_subtotal_cents::text,
                  li.is_taxable, li.discount_cents::text, li.discount_tax_scope
           FROM line_items li
           JOIN jobs j ON j.id = li.job_id
           WHERE li.shop_id = $1
             AND li.ro_id = ANY($2::uuid[])
             AND j.approval_status <> 'DECLINED'
           ORDER BY li.sort_order ASC`,
          [session.shopId, roIds],
        );

        for (const li of liRes.rows) {
          const parsedLineType = LineTypeSchema.safeParse(li.line_type);
          if (!parsedLineType.success) continue;
          const arr = linesByRo.get(li.ro_id) ?? [];
          if (parsedLineType.data === 'DISCOUNT') {
            const rawDisc = toBigInt(li.discount_cents || li.line_subtotal_cents);
            arr.push({
              id: li.id,
              lineType: 'DISCOUNT',
              lineSubtotalCents: 0n,
              discountAmountCents: rawDisc < 0n ? -rawDisc : rawDisc,
              discountTaxScope: li.discount_tax_scope ?? 'PRO_RATA_BY_SUBTOTAL',
            });
          } else {
            arr.push({
              id: li.id,
              lineType: parsedLineType.data,
              lineSubtotalCents: maxBigInt(0n, toBigInt(li.line_subtotal_cents)),
              isTaxableOverride: Boolean(li.is_taxable),
            });
          }
          linesByRo.set(li.ro_id, arr);
        }
      }

      const classifications = [];
      const flatRows = [];
      const resellerMap = new Map<
        string,
        {
          customer_id: string;
          customer_name: string;
          resale_cert_no: string;
          invoice_count: number;
          reseller_sales_cents: bigint;
        }
      >();
      const periodMap = new Map<
        string,
        {
          period: string;
          invoice_count: number;
          gross_sales_cents: bigint;
          taxable_sales_cents: bigint;
          exempt_sales_cents: bigint;
          non_taxable_sales_cents: bigint;
          tax_collected_cents: bigint;
        }
      >();

      let grossSalesCents = 0n;
      let exemptSalesCents = 0n;
      let nonTaxableDeductionsCents = 0n;
      let exemptInvoiceCount = 0;

      for (const inv of invRes.rows) {
        const roLines = linesByRo.get(inv.ro_id) ?? [];
        const taxCents = maxBigInt(0n, toBigInt(inv.tax_cents));
        const cdtfaClass = classifyCaCdtfaInvoiceLines({
          customerTaxExempt: Boolean(inv.tax_exempt),
          taxExemptCertNo: inv.tax_exempt_cert_no,
          profile: profileSpec,
          lines: roLines,
          collectedTaxCents: taxCents,
        });
        classifications.push(cdtfaClass);

        const customerName =
          inv.company_name?.trim() ||
          `${inv.first_name} ${inv.last_name}`.trim() ||
          'Customer';

        const invGross = cdtfaClass.invoiceGrossTotalCents;
        const invResale = cdtfaClass.salesToResellersCents;
        const invOtherNonTax =
          cdtfaClass.grossSalesCents - cdtfaClass.netTaxableSalesCents - invResale;

        grossSalesCents += invGross;
        exemptSalesCents += invResale;
        nonTaxableDeductionsCents += maxBigInt(0n, invOtherNonTax);
        if (cdtfaClass.isReseller || inv.tax_exempt) {
          exemptInvoiceCount += 1;
        }

        if (cdtfaClass.isReseller && cdtfaClass.resaleCertNo) {
          const existingReseller = resellerMap.get(inv.customer_id);
          if (existingReseller) {
            existingReseller.invoice_count += 1;
            existingReseller.reseller_sales_cents += cdtfaClass.salesToResellersCents;
          } else {
            resellerMap.set(inv.customer_id, {
              customer_id: inv.customer_id,
              customer_name: customerName,
              resale_cert_no: cdtfaClass.resaleCertNo,
              invoice_count: 1,
              reseller_sales_cents: cdtfaClass.salesToResellersCents,
            });
          }
        }

        let p = periodMap.get(inv.local_month);
        if (!p) {
          p = {
            period: inv.local_month,
            invoice_count: 0,
            gross_sales_cents: 0n,
            taxable_sales_cents: 0n,
            exempt_sales_cents: 0n,
            non_taxable_sales_cents: 0n,
            tax_collected_cents: 0n,
          };
          periodMap.set(inv.local_month, p);
        }
        p.invoice_count += 1;
        p.gross_sales_cents += invGross;
        p.taxable_sales_cents += cdtfaClass.netTaxableSalesCents;
        p.exempt_sales_cents += invResale;
        p.non_taxable_sales_cents += maxBigInt(0n, invOtherNonTax);
        p.tax_collected_cents += cdtfaClass.collectedTaxCents;

        flatRows.push(
          SalesTaxRoFlatRowDtoSchema.parse({
            ro_id: inv.ro_id,
            ro_number: inv.ro_number,
            invoice_id: inv.id,
            invoice_number: inv.invoice_number,
            finalized_date: inv.local_date,
            customer_name: customerName,
            resale_cert_no: cdtfaClass.resaleCertNo,
            parts_taxable_cents: Number(cdtfaClass.partsTaxableCents),
            labor_non_taxable_cents: Number(cdtfaClass.laborNonTaxableCents),
            shop_supplies_cents: Number(
              cdtfaClass.shopSuppliesTaxableCents + cdtfaClass.shopSuppliesNonTaxableCents,
            ),
            hazmat_env_fees_cents: Number(
              cdtfaClass.hazmatTaxableCents + cdtfaClass.hazmatNonTaxableCents,
            ),
            sublet_taxable_cents: Number(cdtfaClass.subletTaxableCents),
            sublet_non_taxable_cents: Number(cdtfaClass.subletNonTaxableCents),
            sales_to_resellers_cents: Number(cdtfaClass.salesToResellersCents),
            discounts_cents: Number(cdtfaClass.discountsCents),
            net_taxable_sales_cents: Number(cdtfaClass.netTaxableSalesCents),
            tax_collected_cents: Number(cdtfaClass.collectedTaxCents),
            invoice_gross_total_cents: Number(cdtfaClass.invoiceGrossTotalCents),
          }),
        );
      }

      const cdtfa = buildCdtfa401ASummary({
        rows: classifications,
        combinedRatePpm: profileSpec.combinedRatePpm,
      });

      const periodLabel = monthParam ?? `${fromDateStr} to ${toDateStr}`;
      const sellersPermitNo = closeoutExt.settings.cdtfa_sellers_permit_no ?? null;

      const cdtfaDto = Cdtfa401ASummaryDtoSchema.parse({
        sellers_permit_no: sellersPermitNo,
        period_label: periodLabel,
        line_1_total_gross_sales_cents: Number(cdtfa.line1TotalGrossSalesCents),
        line_4_sales_for_resale_cents: Number(cdtfa.line4SalesForResaleCents),
        line_6_non_taxable_labor_cents: Number(cdtfa.line6NonTaxableLaborCents),
        line_10_other_deductions_cents: Number(cdtfa.line10OtherDeductionsCents),
        line_11_total_deductions_cents: Number(cdtfa.line11TotalDeductionsCents),
        line_12_net_taxable_sales_cents: Number(cdtfa.line12NetTaxableSalesCents),
        line_13_state_tax_cents: Number(cdtfa.line13StateTaxCents),
        line_14_county_tax_cents: Number(cdtfa.line14CountyTaxCents),
        line_15_local_tax_cents: Number(cdtfa.line15LocalTaxCents),
        line_16_district_tax_cents: Number(cdtfa.line16DistrictTaxCents),
        line_17_total_calculated_tax_cents: Number(cdtfa.line17TotalCalculatedTaxCents),
        line_18_excess_tax_collected_cents: Number(cdtfa.line18ExcessTaxCollectedCents),
        line_19_total_tax_due_cents: Number(cdtfa.line19TotalTaxDueCents),
        collected_tax_cents: Number(cdtfa.collectedTaxCents),
        combined_rate_ppm: Number(profileSpec.combinedRatePpm),
      });

      const categoryTotals = SalesTaxCategoryTotalsSchema.parse({
        parts_taxable_cents: Number(cdtfa.partsTaxableCents),
        labor_non_taxable_cents: Number(cdtfa.laborNonTaxableCents),
        shop_supplies_cents: Number(cdtfa.shopSuppliesCents),
        hazmat_env_fees_cents: Number(cdtfa.hazmatEnvFeesCents),
        sublet_taxable_cents: Number(cdtfa.subletTaxableCents),
        sublet_non_taxable_cents: Number(cdtfa.subletNonTaxableCents),
        sales_to_resellers_cents: Number(cdtfa.salesToResellersCents),
        discounts_cents: Number(cdtfa.discountsCents),
      });

      const resellers = Array.from(resellerMap.values()).map((r) =>
        SalesTaxResellerSummaryDtoSchema.parse({
          customer_id: r.customer_id,
          customer_name: r.customer_name,
          resale_cert_no: r.resale_cert_no,
          invoice_count: r.invoice_count,
          reseller_sales_cents: Number(r.reseller_sales_cents),
        }),
      );

      const effectiveRateBps =
        cdtfa.line12NetTaxableSalesCents > 0n
          ? Number(mulDivHalfUp(cdtfa.collectedTaxCents, BPS_SCALE, cdtfa.line12NetTaxableSalesCents))
          : 0;

      return {
        shop_name: shopInfo.shopName,
        month: monthParam,
        from_date: fromDateStr,
        to_date: toDateStr,
        sellers_permit_no: sellersPermitNo,
        from: windowStartIso,
        to: windowEndIso,
        jurisdiction_name: dbProf?.name ?? 'California CDTFA Tax',
        configured_rate_ppm: Number(profileSpec.combinedRatePpm),
        invoice_count: flatRows.length,
        taxable_sales_cents: Number(cdtfa.line12NetTaxableSalesCents),
        exempt_sales_cents: Number(exemptSalesCents),
        non_taxable_labor_cents: Number(cdtfa.laborNonTaxableCents),
        collected_tax_cents: Number(cdtfa.collectedTaxCents),
        effective_tax_rate_bps: effectiveRateBps,
        cdtfa_401a: cdtfaDto,
        category_totals: categoryTotals,
        resellers,
        breakdown: [
          {
            category: 'Parts (Taxable)',
            taxable_cents: categoryTotals.parts_taxable_cents,
            exempt_cents: 0,
            tax_cents: Number(cdtfa.collectedTaxCents),
          },
          {
            category: 'Labor (Repair + Diagnostic Combined, Non-Taxable)',
            taxable_cents: 0,
            exempt_cents: categoryTotals.labor_non_taxable_cents,
            tax_cents: 0,
          },
          {
            category: 'Sales to Resellers (Exemption Cert)',
            taxable_cents: 0,
            exempt_cents: categoryTotals.sales_to_resellers_cents,
            tax_cents: 0,
          },
        ],
        summary: {
          invoice_count: flatRows.length,
          exempt_invoice_count: exemptInvoiceCount,
          gross_sales_cents: Number(grossSalesCents),
          taxable_sales_cents: Number(cdtfa.line12NetTaxableSalesCents),
          exempt_sales_cents: Number(exemptSalesCents),
          non_taxable_sales_cents: Number(nonTaxableDeductionsCents),
          tax_collected_cents: Number(cdtfa.collectedTaxCents),
          collected_tax_cents: Number(cdtfa.collectedTaxCents),
          effective_tax_rate_bps: effectiveRateBps,
        },
        periods: Array.from(periodMap.values())
          .sort((a, b) => a.period.localeCompare(b.period))
          .map((p) => ({
            period: p.period,
            invoice_count: p.invoice_count,
            gross_sales_cents: Number(p.gross_sales_cents),
            taxable_sales_cents: Number(p.taxable_sales_cents),
            exempt_sales_cents: Number(p.exempt_sales_cents),
            non_taxable_sales_cents: Number(p.non_taxable_sales_cents),
            tax_collected_cents: Number(p.tax_collected_cents),
          })),
        invoices: flatRows,
      };
    });

    if (query.format === 'csv') {
      const headers = [
        'Period',
        'RO #',
        'Invoice #',
        'Finalized Date',
        'Customer Name',
        'Resale Cert #',
        'Parts (Taxable)',
        'Labor (Repair+Diag Non-Taxable)',
        'Shop Supplies',
        'Hazmat / Env Fees',
        'Sublet (Taxable)',
        'Sublet (Non-Taxable)',
        'Sales to Resellers',
        'Discounts',
        'Net Taxable Sales',
        'Tax Collected',
        'Invoice Gross Total',
      ];
      const rows = report.invoices.map((row) => [
        row.finalized_date.slice(0, 7),
        `RO-${row.ro_number}`,
        `INV-${row.invoice_number}`,
        row.finalized_date,
        row.customer_name,
        row.resale_cert_no ?? '',
        formatCentsAsDollars(BigInt(row.parts_taxable_cents)),
        formatCentsAsDollars(BigInt(row.labor_non_taxable_cents)),
        formatCentsAsDollars(BigInt(row.shop_supplies_cents)),
        formatCentsAsDollars(BigInt(row.hazmat_env_fees_cents)),
        formatCentsAsDollars(BigInt(row.sublet_taxable_cents)),
        formatCentsAsDollars(BigInt(row.sublet_non_taxable_cents)),
        formatCentsAsDollars(BigInt(row.sales_to_resellers_cents)),
        formatCentsAsDollars(BigInt(row.discounts_cents)),
        formatCentsAsDollars(BigInt(row.net_taxable_sales_cents)),
        formatCentsAsDollars(BigInt(row.tax_collected_cents)),
        formatCentsAsDollars(BigInt(row.invoice_gross_total_cents)),
      ]);
      const filename = report.month
        ? `openmechanic-cdtfa-sales-tax-${report.month}.csv`
        : 'openmechanic-sales-tax.csv';
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${filename}"`)
        .send(serializeCsvRfc4180(headers, rows));
    }

    return reply.send(report);
  });

  app.get('/v1/reports/advisor-performance', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'reports.financial_view');
    const { fromIso, toIso } = parseDateRange(request.query as { from?: string; to?: string });

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query<{
        ro_id: string;
        advisor_user_id: string | null;
        advisor_name: string | null;
        advisor_email: string | null;
        active_authorized_revision_id: string | null;
        has_revision: boolean;
        has_authorized_job: boolean;
        has_invoice: boolean;
        invoice_total_cents: string | null;
      }>(
        `SELECT ro.id AS ro_id,
                ro.advisor_user_id,
                u.full_name AS advisor_name,
                u.email AS advisor_email,
                ro.active_authorized_revision_id,
                EXISTS (
                  SELECT 1 FROM ro_revisions rev
                  WHERE rev.ro_id = ro.id
                ) AS has_revision,
                EXISTS (
                  SELECT 1 FROM jobs j
                  WHERE j.ro_id = ro.id AND j.approval_status = 'AUTHORIZED'
                ) AS has_authorized_job,
                EXISTS (
                  SELECT 1 FROM invoices i
                  WHERE i.ro_id = ro.id AND i.status <> 'VOIDED'
                ) AS has_invoice,
                (
                  SELECT i.grand_total_cents
                  FROM invoices i
                  WHERE i.ro_id = ro.id AND i.status <> 'VOIDED'
                  LIMIT 1
                ) AS invoice_total_cents
         FROM repair_orders ro
         LEFT JOIN users u ON u.id = ro.advisor_user_id
         WHERE ro.lane_status <> 'VOIDED'
           AND ro.created_at >= $1::timestamptz
           AND ro.created_at <= $2::timestamptz`,
        [fromIso, toIso],
      );

      const lineRes = await client.query<{
        ro_id: string;
        line_type: string;
        billed_hours: string;
        line_subtotal_cents: string;
      }>(
        `SELECT li.ro_id, li.line_type, li.billed_hours, li.line_subtotal_cents
         FROM line_items li
         JOIN repair_orders ro ON ro.id = li.ro_id
         JOIN jobs j ON j.id = li.job_id
         WHERE ro.lane_status <> 'VOIDED'
           AND j.approval_status <> 'DECLINED'
           AND ro.created_at >= $1::timestamptz
           AND ro.created_at <= $2::timestamptz`,
        [fromIso, toIso],
      );

      const roMetrics = new Map<
        string,
        {
          billedHoursHundredths: bigint;
          laborCents: bigint;
          partsCents: bigint;
          subtotalCents: bigint;
        }
      >();
      for (const li of lineRes.rows) {
        let entry = roMetrics.get(li.ro_id);
        if (!entry) {
          entry = { billedHoursHundredths: 0n, laborCents: 0n, partsCents: 0n, subtotalCents: 0n };
          roMetrics.set(li.ro_id, entry);
        }
        const sub = toBigInt(li.line_subtotal_cents);
        if (li.line_type === 'REPAIR_LABOR' || li.line_type === 'DIAGNOSTIC_LABOR') {
          entry.billedHoursHundredths += hoursToHundredths(li.billed_hours);
          entry.laborCents += sub;
          entry.subtotalCents += sub;
        } else if (li.line_type === 'PART') {
          entry.partsCents += sub;
          entry.subtotalCents += sub;
        } else if (li.line_type === 'DISCOUNT') {
          const disc = sub < 0n ? -sub : sub;
          entry.subtotalCents -= disc;
        } else if (li.line_type !== 'CORE_DEPOSIT') {
          entry.subtotalCents += sub;
        }
      }

      const byAdvisor = new Map<
        string,
        {
          advisor_user_id: string;
          full_name: string;
          email: string;
          ros_written: number;
          sent_count: number;
          ros_authorized: number;
          ros_invoiced: number;
          billedHoursHundredths: bigint;
          laborRevenueCents: bigint;
          partsRevenueCents: bigint;
          totalRevenueCents: bigint;
        }
      >();

      for (const ro of roRes.rows) {
        const advId = ro.advisor_user_id ?? 'unassigned';
        let adv = byAdvisor.get(advId);
        if (!adv) {
          adv = {
            advisor_user_id: advId,
            full_name: ro.advisor_name ?? 'Unassigned',
            email: ro.advisor_email ?? '',
            ros_written: 0,
            sent_count: 0,
            ros_authorized: 0,
            ros_invoiced: 0,
            billedHoursHundredths: 0n,
            laborRevenueCents: 0n,
            partsRevenueCents: 0n,
            totalRevenueCents: 0n,
          };
          byAdvisor.set(advId, adv);
        }
        adv.ros_written += 1;
        if (ro.has_revision || ro.active_authorized_revision_id) {
          adv.sent_count += 1;
        }
        if (ro.active_authorized_revision_id || ro.has_authorized_job || ro.has_invoice) {
          adv.ros_authorized += 1;
        }
        if (ro.has_invoice) {
          adv.ros_invoiced += 1;
        }
        const m = roMetrics.get(ro.ro_id);
        if (m) {
          adv.billedHoursHundredths += m.billedHoursHundredths;
          adv.laborRevenueCents += m.laborCents;
          adv.partsRevenueCents += m.partsCents;
        }
        const roRevenue =
          ro.invoice_total_cents !== null
            ? toBigInt(ro.invoice_total_cents)
            : m?.subtotalCents ?? 0n;
        adv.totalRevenueCents += roRevenue;
      }

      const advisors = Array.from(byAdvisor.values())
        .map((a) => {
          const effectiveLaborRateCents =
            a.billedHoursHundredths > 0n
              ? mulDivHalfUp(a.laborRevenueCents, 100n, a.billedHoursHundredths)
              : 0n;
          const avgRoCents =
            a.ros_written > 0
              ? mulDivHalfUp(a.totalRevenueCents, 1n, BigInt(a.ros_written))
              : 0n;
          return {
            advisor_user_id: a.advisor_user_id,
            advisor_name: a.full_name,
            full_name: a.full_name,
            email: a.email,
            ro_count: a.ros_written,
            invoiced_ro_count: a.ros_invoiced,
            sent_count: a.sent_count,
            authorized_count: a.ros_authorized,
            ros_written: a.ros_written,
            ros_authorized: a.ros_authorized,
            ros_invoiced: a.ros_invoiced,
            approval_conversion_pct:
              a.ros_written > 0
                ? Number(((a.ros_authorized / a.ros_written) * 100).toFixed(1))
                : 0,
            billed_hours: Number(a.billedHoursHundredths) / 100,
            labor_revenue_cents: Number(a.laborRevenueCents),
            parts_revenue_cents: Number(a.partsRevenueCents),
            total_revenue_cents: Number(a.totalRevenueCents),
            effective_labor_rate_cents: Number(effectiveLaborRateCents),
            avg_ticket_cents: Number(avgRoCents),
            avg_ro_cents: Number(avgRoCents),
          };
        })
        .sort((a, b) => b.total_revenue_cents - a.total_revenue_cents);

      return { from: fromIso, to: toIso, advisors };
    });

    return reply.send(data);
  });
}
