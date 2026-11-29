import type { PoolClient } from 'pg';
import { VerifiedFixPartSchema, type VerifiedFixPart } from '@openmechanic/contracts';
import { toSafeNumber } from './financial-service.js';

/**
 * Idempotently harvests verified DTC fixes from an RO when it reaches `INVOICED` or `CLOSED`.
 * Never stores unit_cost_cents, core_cost_cents, or customer/VIN PII.
 */
export async function harvestConfirmedFixesForRo(params: {
  client: PoolClient;
  shopId: string;
  roId: string;
  userId?: string | null;
}): Promise<number> {
  const { client, shopId, roId, userId = null } = params;

  const roRes = await client.query<{
    id: string;
    customer_concern: string | null;
    make: string | null;
    model: string | null;
    year: number | null;
    engine: string | null;
  }>(
    `SELECT ro.id, ro.customer_concern, v.make, v.model, v.year, v.engine
     FROM repair_orders ro
     JOIN vehicles v ON v.id = ro.vehicle_id
     WHERE ro.id = $1`,
    [roId],
  );
  const ro = roRes.rows[0];
  if (!ro || !ro.make?.trim() || !ro.model?.trim()) {
    return 0;
  }

  const dtcRes = await client.query<{
    code: string;
    description: string | null;
  }>(
    `SELECT code, description
     FROM inspection_dtcs
     WHERE ro_id = $1 AND status IN ('ACTIVE', 'HISTORY', 'PENDING')
     ORDER BY created_at ASC`,
    [roId],
  );
  if (dtcRes.rows.length === 0) {
    return 0;
  }

  const jobsRes = await client.query<{ id: string; title: string }>(
    `SELECT id, title
     FROM jobs
     WHERE ro_id = $1 AND approval_status NOT IN ('DECLINED', 'DEFERRED')
     ORDER BY sort_order ASC, created_at ASC`,
    [roId],
  );
  if (jobsRes.rows.length === 0) {
    return 0;
  }

  const activeJobIds = jobsRes.rows.map((j) => j.id);
  const linesRes = await client.query<{
    line_type: string;
    sku: string | null;
    brand: string | null;
    description: string;
    qty: string;
    billed_hours: string;
    unit_price_cents: string;
  }>(
    `SELECT line_type, sku, brand, description, qty, billed_hours, unit_price_cents
     FROM line_items
     WHERE ro_id = $1 AND job_id = ANY($2::uuid[])
     ORDER BY sort_order ASC`,
    [roId, activeJobIds],
  );

  const verifiedParts: VerifiedFixPart[] = [];
  let billedLaborHours = 0;

  for (const li of linesRes.rows) {
    if (li.line_type === 'PART') {
      const qtyVal = Number(li.qty);
      verifiedParts.push(
        VerifiedFixPartSchema.parse({
          sku: li.sku ?? null,
          brand: li.brand ?? null,
          description: li.description,
          qty: Number.isFinite(qtyVal) && qtyVal > 0 ? qtyVal : 1,
          unit_price_cents: toSafeNumber(li.unit_price_cents),
        }),
      );
    } else if (li.line_type === 'REPAIR_LABOR' || li.line_type === 'DIAGNOSTIC_LABOR') {
      const hrs = Number(li.billed_hours);
      if (Number.isFinite(hrs) && hrs > 0) {
        billedLaborHours += hrs;
      }
    }
  }

  const timeRes = await client.query<{ total_minutes: string | null }>(
    `SELECT SUM(clocked_minutes) AS total_minutes
     FROM tech_time_entries
     WHERE ro_id = $1 AND entry_kind = 'JOB_WORK' AND ended_at IS NOT NULL`,
    [roId],
  );
  const clockedMinutes = Number(timeRes.rows[0]?.total_minutes ?? '0');
  const actualHours = clockedMinutes > 0 ? clockedMinutes / 60 : billedLaborHours;
  const medianHours = Math.max(0.25, Number(actualHours.toFixed(2))).toFixed(2);

  const fixTitle = jobsRes.rows
    .map((j) => j.title.trim())
    .filter(Boolean)
    .join(' + ')
    .slice(0, 200);
  if (!fixTitle) {
    return 0;
  }

  const seenCodes = new Set<string>();
  let upserted = 0;

  for (const dtc of dtcRes.rows) {
    const code = dtc.code.trim().toUpperCase();
    if (!/^[PBCU][0-9A-FX]{4}$/.test(code) || seenCodes.has(code)) {
      continue;
    }
    seenCodes.add(code);

    const symptom =
      ro.customer_concern?.trim() ||
      dtc.description?.trim() ||
      `Verified shop repair completed for ${code}`;

    await client.query(
      `INSERT INTO confirmed_fixes (
         shop_id, dtc_code, make, model, year_from, year_to, engine,
         symptom, fix_title, verified_parts_jsonb, median_labor_hours,
         success_count, source_ro_id, is_auto_harvested, last_confirmed_at,
         created_by_user_id
       ) VALUES (
         $1, $2, $3, $4, $5, $5, $6,
         $7, $8, $9::jsonb, $10,
         1, $11, true, now(),
         $12
       )
       ON CONFLICT (shop_id, source_ro_id, lower(dtc_code))
       WHERE source_ro_id IS NOT NULL
       DO UPDATE SET
         symptom = EXCLUDED.symptom,
         fix_title = EXCLUDED.fix_title,
         verified_parts_jsonb = EXCLUDED.verified_parts_jsonb,
         median_labor_hours = EXCLUDED.median_labor_hours,
         last_confirmed_at = now(),
         updated_at = now()`,
      [
        shopId,
        code,
        ro.make.trim(),
        ro.model.trim(),
        ro.year ?? null,
        ro.engine?.trim() || null,
        symptom.slice(0, 500),
        fixTitle,
        JSON.stringify(verifiedParts),
        medianHours,
        roId,
        userId,
      ],
    );
    upserted += 1;
  }

  return upserted;
}
