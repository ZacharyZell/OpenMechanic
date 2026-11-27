import type { PoolClient } from 'pg';

export interface RetentionScanResult {
  shop_id: string;
  inserted_count: number;
  declined_scanned: number;
  maintenance_scanned: number;
  total_estimated_cents: number;
}

function addDaysIsoDate(base: Date, days: number): string {
  const d = new Date(base.getTime() + days * 86400_000);
  return d.toISOString().slice(0, 10);
}

/**
 * Scans a single tenant shop (caller must already be inside an RLS-scoped
 * transaction via withTenantTx) for declined jobs and overdue maintenance ROs,
 * inserting open retention_followups idempotently with pure BigInt cent math.
 */
export async function scanShopRetentionFollowups(
  client: PoolClient,
  shopId: string,
  referenceDate: Date = new Date(),
): Promise<RetentionScanResult> {
  let insertedCount = 0;
  let totalEstimatedCents = 0n;

  // 1. Declined or deferred jobs on non-voided ROs
  const declinedRes = await client.query<{
    job_id: string;
    ro_id: string;
    ro_number: number;
    customer_id: string;
    vehicle_id: string;
    title: string;
    customer_description: string | null;
    updated_at: string;
    year: number | null;
    make: string | null;
    model: string | null;
  }>(
    `SELECT j.id AS job_id, j.ro_id, ro.ro_number, ro.customer_id, ro.vehicle_id,
            j.title, j.customer_description, j.updated_at,
            v.year, v.make, v.model
     FROM jobs j
     JOIN repair_orders ro ON ro.id = j.ro_id
     JOIN vehicles v ON v.id = ro.vehicle_id
     WHERE j.shop_id = $1
       AND j.approval_status IN ('DECLINED', 'DEFERRED')
       AND ro.lane_status <> 'VOIDED'
     ORDER BY j.updated_at DESC`,
    [shopId],
  );

  const declinedIds = declinedRes.rows.map((r) => r.job_id);
  const lineSumsByJob = new Map<string, bigint>();
  if (declinedIds.length > 0) {
    const linesRes = await client.query<{ job_id: string; line_subtotal_cents: string }>(
      `SELECT job_id, line_subtotal_cents
       FROM line_items
       WHERE shop_id = $1 AND job_id = ANY($2::uuid[])`,
      [shopId, declinedIds],
    );
    for (const li of linesRes.rows) {
      const prev = lineSumsByJob.get(li.job_id) ?? 0n;
      const sub = BigInt(li.line_subtotal_cents ?? '0');
      lineSumsByJob.set(li.job_id, prev + (sub > 0n ? sub : 0n));
    }
  }

  for (const job of declinedRes.rows) {
    const estCents = lineSumsByJob.get(job.job_id) ?? 0n;
    const dueDate = addDaysIsoDate(referenceDate, 7);
    const vehicleLabel = [job.year, job.make, job.model].filter(Boolean).join(' ') || 'Vehicle';
    const title = `${job.title} (RO #${job.ro_number})`;
    const reasonSummary =
      job.customer_description?.trim() ||
      `Declined recommendation on ${vehicleLabel} from RO #${job.ro_number}.`;

    const ins = await client.query<{ id: string }>(
      `INSERT INTO retention_followups (
         shop_id, customer_id, vehicle_id, source_ro_id, source_job_id, kind,
         title, reason_summary, due_date, estimated_cents, status
       ) VALUES ($1, $2, $3, $4, $5, 'DECLINED_JOB', $6, $7, $8::date, $9, 'OPEN')
       ON CONFLICT (
         shop_id,
         vehicle_id,
         kind,
         COALESCE(source_job_id, source_ro_id, '00000000-0000-0000-0000-000000000000'::uuid)
       ) DO NOTHING
       RETURNING id`,
      [
        shopId,
        job.customer_id,
        job.vehicle_id,
        job.ro_id,
        job.job_id,
        title,
        reasonSummary,
        dueDate,
        estCents.toString(),
      ],
    );
    if (ins.rows[0]) {
      insertedCount += 1;
      totalEstimatedCents += estCents;
    }
  }

  // 2. Completed / Invoiced maintenance & annual inspection ROs due for follow-up
  const oilCutoff = addDaysIsoDate(referenceDate, -90);
  const completedRos = await client.query<{
    ro_id: string;
    ro_number: number;
    customer_id: string;
    vehicle_id: string;
    customer_concern: string | null;
    closed_anchor: string;
    year: number | null;
    make: string | null;
    model: string | null;
  }>(
    `SELECT ro.id AS ro_id, ro.ro_number, ro.customer_id, ro.vehicle_id,
            ro.customer_concern, COALESCE(ro.updated_at, ro.created_at) AS closed_anchor,
            v.year, v.make, v.model
     FROM repair_orders ro
     JOIN vehicles v ON v.id = ro.vehicle_id
     WHERE ro.shop_id = $1
       AND ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')
       AND COALESCE(ro.updated_at, ro.created_at)::date <= $2::date
     ORDER BY COALESCE(ro.updated_at, ro.created_at) DESC`,
    [shopId, oilCutoff],
  );

  for (const ro of completedRos.rows) {
    const anchorDate = new Date(ro.closed_anchor);
    const ageDays = Math.floor((referenceDate.getTime() - anchorDate.getTime()) / 86400_000);
    const isAnnual = ageDays >= 330;
    const kind = isAnnual ? 'ANNUAL_INSPECTION' : 'OIL_SERVICE_DUE';
    const vehicleLabel = [ro.year, ro.make, ro.model].filter(Boolean).join(' ') || 'Vehicle';

    const lineAgg = await client.query<{ line_subtotal_cents: string }>(
      `SELECT line_subtotal_cents FROM line_items WHERE shop_id = $1 AND ro_id = $2`,
      [shopId, ro.ro_id],
    );
    let roSum = 0n;
    for (const l of lineAgg.rows) {
      const sub = BigInt(l.line_subtotal_cents ?? '0');
      if (sub > 0n) roSum += sub;
    }
    const defaultEst = isAnnual ? 16500n : 14900n;
    const estCents = roSum > 0n && roSum < 60000n ? roSum : defaultEst;
    const dueDate = addDaysIsoDate(referenceDate, isAnnual ? 14 : 3);

    const title = isAnnual
      ? `Annual Safety & Emissions Inspection (${vehicleLabel})`
      : `Full Synthetic Oil Service & 27-Pt DVI (${vehicleLabel})`;
    const reasonSummary = isAnnual
      ? `${vehicleLabel} is approaching 12 months since RO #${ro.ro_number}; schedule annual brake, tire, and smog check.`
      : `${vehicleLabel} is due for routine synthetic oil & filter maintenance following RO #${ro.ro_number}.`;

    const ins = await client.query<{ id: string }>(
      `INSERT INTO retention_followups (
         shop_id, customer_id, vehicle_id, source_ro_id, source_job_id, kind,
         title, reason_summary, due_date, estimated_cents, status
       ) VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8::date, $9, 'OPEN')
       ON CONFLICT (
         shop_id,
         vehicle_id,
         kind,
         COALESCE(source_job_id, source_ro_id, '00000000-0000-0000-0000-000000000000'::uuid)
       ) DO NOTHING
       RETURNING id`,
      [
        shopId,
        ro.customer_id,
        ro.vehicle_id,
        ro.ro_id,
        kind,
        title,
        reasonSummary,
        dueDate,
        estCents.toString(),
      ],
    );
    if (ins.rows[0]) {
      insertedCount += 1;
      totalEstimatedCents += estCents;
    }
  }

  return {
    shop_id: shopId,
    inserted_count: insertedCount,
    declined_scanned: declinedRes.rows.length,
    maintenance_scanned: completedRos.rows.length,
    total_estimated_cents: Number(totalEstimatedCents),
  };
}
