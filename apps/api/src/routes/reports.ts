import type { FastifyInstance } from 'fastify';
import {
  BPS_SCALE,
  calculatePartsGpBps,
  hoursToHundredths,
  mulDivHalfUp,
  qtyToMicro,
} from '@openmechanic/finance';
import { requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toBigInt, toSafeNumber } from '../financial-service.js';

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
  const str = val === null || val === undefined ? '' : String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function registerReportsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/reports/kpi', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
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
      flagged_hours: string;
    }>(
      `SELECT COALESCE(li.tech_user_id, j.tech_user_id) AS tech_id,
              COALESCE(SUM(li.billed_hours), 0) AS billed_hours,
              COALESCE(SUM(li.flagged_hours), 0) AS flagged_hours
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
        lineFlaggedHundredths: hoursToHundredths(row.flagged_hours),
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
            : (lineStats?.lineFlaggedHundredths ?? 0n);

        const flaggedHours = Number(flaggedHundredths) / 100;
        const billedHours = Number(billedHundredths) / 100;

        // Efficiency = (flagged_hours * 60) / clocked_minutes * 100
        const efficiencyPct =
          clockedMinutes > 0
            ? Number(mulDivHalfUp(flaggedHundredths * 60n, 10n, BigInt(clockedMinutes))) / 100
            : 0;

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
    const { fromIso, toIso } = parseDateRange(request.query as { from?: string; to?: string });

    const report = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      return computePayrollReport(client, session.shopId, fromIso, toIso);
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

      const technicians = payroll.technicians.map((t) => {
        const flaggedHundredths = hoursToHundredths(t.flagged_hours.toFixed(2));
        const active = activeByTech.get(t.tech_user_id) ?? null;
        const activeMinutes = active ? Math.max(1, Math.floor(active.elapsed_seconds / 60)) : 0;
        const totalClockedMinutes = t.clocked_minutes + activeMinutes;
        const efficiencyBpsBig =
          totalClockedMinutes > 0
            ? mulDivHalfUp(flaggedHundredths * 60n, 100n, BigInt(totalClockedMinutes))
            : 0n;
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
          status: row.status,
        });
      }

      let grandTotalAr = 0n;
      const accounts = Array.from(byCustomer.values()).map((g) => {
        grandTotalAr += g.total_ar_cents;
        const utilPct =
          g.fleet_credit_limit_cents > 0n
            ? Number(mulDivHalfUp(g.total_ar_cents, 1000n, g.fleet_credit_limit_cents)) / 10
            : 0;
        return {
          customer_id: g.customer_id,
          customer_name: g.customer_name,
          customer_type: g.customer_type,
          payment_terms_days: g.payment_terms_days,
          fleet_credit_limit_cents: Number(g.fleet_credit_limit_cents),
          current_cents: Number(g.current_cents),
          days_1_30_cents: Number(g.days_1_30_cents),
          days_31_60_cents: Number(g.days_31_60_cents),
          days_61_90_cents: Number(g.days_61_90_cents),
          days_90_plus_cents: Number(g.days_90_plus_cents),
          total_ar_cents: Number(g.total_ar_cents),
          open_invoice_count: g.invoices.length,
          credit_utilization_pct: utilPct,
          invoices: g.invoices,
        };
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
}
