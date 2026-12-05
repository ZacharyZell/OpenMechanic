import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CreatePtoRequestBodySchema,
  PayPlanTypeSchema,
  ShiftBreakBodySchema,
  ShiftClockBodySchema,
  TechShiftEntryDtoSchema,
  TechShiftStateDtoSchema,
} from '@openmechanic/contracts';
import {
  calculateEmployeePayrollLine,
  hoursToHundredths,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toBigInt, toSafeNumber } from '../financial-service.js';
import { hasPermission } from '../lib/permissions.js';
import {
  buildTechPtoSummary,
  ensureEmployeePtoProfileRow,
  listShopPtoProfiles,
  listShopPtoRequests,
} from '../lib/pto-service.js';

const StartTimerBodySchema = z.object({
  ro_id: z.string().uuid(),
  job_id: z.string().uuid(),
});

const PauseTimerBodySchema = z.object({
  start_break: z.boolean().optional().default(false),
  break_kind: z
    .enum(['NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK'])
    .optional()
    .default('NON_PRODUCTIVE_BREAK'),
  override_reason: z.string().trim().nullable().optional(),
});

const FlagCompleteBodySchema = z.object({
  flagged_hours: z.number().finite().nonnegative().optional(),
  override_reason: z.string().trim().nullable().optional(),
});

const PatchTimeEntryBodySchema = z
  .object({
    clocked_minutes: z.number().int().min(0).max(14400).optional(),
    flagged_hours: z.number().finite().min(0).max(500).optional(),
    ended_at: z.string().datetime().nullable().optional(),
    override_reason: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const PAYROLL_DISCLAIMER =
  'OpenMechanic tracks technician job punches (clocked_minutes), non-productive breaks, rest breaks, and flat-rate productivity (flagged_hours) separately from customer billed_hours. It does NOT perform statutory payroll withholding or piece-rate regular-rate calculations (e.g., FLSA / CA Labor Code § 226.2); export these figures to your payroll provider.';

const PLAIN_PAYROLL_NOTICE =
  'Hours clocked, flat-rate hours flagged, and rest/meal breaks are tracked live. Final taxes and deductions are handled by your payroll provider.';

function toIsoTs(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  const s = String(v ?? '');
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? s : new Date(ms).toISOString();
}

function formatShiftEntryDto(row: Record<string, unknown> | undefined | null) {
  if (!row) return null;
  return TechShiftEntryDtoSchema.parse({
    id: String(row['id']),
    entry_kind: row['entry_kind'],
    started_at: toIsoTs(row['started_at']),
    ended_at: row['ended_at'] ? toIsoTs(row['ended_at']) : null,
    clocked_minutes: toSafeNumber(
      row['clocked_minutes'] as string | number | bigint | null | undefined,
    ),
    notes: row['override_reason'] ? String(row['override_reason']) : null,
  });
}

async function computeTechShiftState(
  client: import('pg').PoolClient,
  shopId: string,
  userId: string,
) {
  const now = new Date();
  const utcDay = now.getUTCDay();
  const daysSinceMonday = (utcDay + 6) % 7;
  const weekStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysSinceMonday, 0, 0, 0, 0),
  );
  const weekStartIso = weekStart.toISOString();
  const weekEndIso = now.toISOString();
  const todayStartIso = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  ).toISOString();

  const openRes = await client.query<Record<string, unknown>>(
    `SELECT * FROM tech_time_entries
     WHERE shop_id = $1 AND tech_user_id = $2 AND ended_at IS NULL
     ORDER BY started_at DESC`,
    [shopId, userId],
  );
  const activeShiftRow = openRes.rows.find((r) => r['entry_kind'] === 'SHIFT_CLOCK') ?? null;
  const activeBreakRow =
    openRes.rows.find((r) =>
      ['REST_BREAK', 'MEAL_BREAK', 'NON_PRODUCTIVE_BREAK'].includes(String(r['entry_kind'])),
    ) ?? null;

  const weekEntriesRes = await client.query<{
    entry_kind: string;
    started_at: Date | string;
    ended_at: Date | string | null;
    clocked_minutes: number;
    flagged_hours: string;
  }>(
    `SELECT entry_kind, started_at, ended_at, clocked_minutes, flagged_hours
     FROM tech_time_entries
     WHERE shop_id = $1
       AND tech_user_id = $2
       AND started_at >= $3::timestamptz`,
    [shopId, userId, weekStartIso],
  );

  let weekClockedMinutes = 0;
  let todayClockedMinutes = 0;
  let weekRestBreakMinutes = 0;
  let weekMealBreakMinutes = 0;
  let weekNonProductiveMinutes = 0;
  let weekFlaggedHundredths = 0n;

  const liveElapsedMinutes = (startedAt: Date | string, endedAt: Date | string | null, stored: number): number => {
    if (endedAt !== null) return toSafeNumber(stored);
    const startMs = Date.parse(toIsoTs(startedAt));
    if (Number.isNaN(startMs)) return 0;
    return Math.max(0, Math.floor((now.getTime() - startMs) / 60_000));
  };

  for (const row of weekEntriesRes.rows) {
    const mins = liveElapsedMinutes(row.started_at, row.ended_at, row.clocked_minutes);
    const isToday = Date.parse(toIsoTs(row.started_at)) >= Date.parse(todayStartIso);

    if (row.entry_kind === 'SHIFT_CLOCK' || row.entry_kind === 'JOB_WORK') {
      weekClockedMinutes += mins;
      if (isToday) todayClockedMinutes += mins;
    } else if (row.entry_kind === 'REST_BREAK') {
      weekRestBreakMinutes += mins;
    } else if (row.entry_kind === 'MEAL_BREAK') {
      weekMealBreakMinutes += mins;
    } else if (row.entry_kind === 'NON_PRODUCTIVE_BREAK') {
      weekNonProductiveMinutes += mins;
    } else if (row.entry_kind === 'FLAT_RATE_FLAG' || row.entry_kind === 'FLAG_ADJUSTMENT') {
      weekFlaggedHundredths += hoursToHundredths(row.flagged_hours);
    }
  }

  // Compute pending week gross estimate via @openmechanic/finance
  const planRes = await client.query<{
    user_hourly: string;
    user_flat: string;
    pay_plan_type: string | null;
    hourly_rate_cents: string | null;
    flat_rate_cents: string | null;
    non_productive_rate_cents: string | null;
    guarantee_hours_hundredths: number | null;
    guarantee_floor_cents: string | null;
    period_salary_cents: string | null;
  }>(
    `SELECT u.hourly_base_rate_cents::text AS user_hourly,
            u.flat_rate_cents::text AS user_flat,
            epp.pay_plan_type,
            epp.hourly_rate_cents::text,
            epp.flat_rate_cents::text,
            epp.non_productive_rate_cents::text,
            epp.guarantee_hours_hundredths,
            epp.guarantee_floor_cents::text,
            epp.period_salary_cents::text
     FROM users u
     LEFT JOIN employee_pay_plans epp
       ON epp.shop_id = $1 AND epp.user_id = u.id AND epp.is_active = true
     WHERE u.id = $2
     LIMIT 1`,
    [shopId, userId],
  );
  const pr = planRes.rows[0];

  const paySettingsRes = await client.query<{
    ca_226_2_enabled: boolean;
    minimum_wage_cents: string;
    overtime_threshold_minutes: number;
    overtime_multiplier_bps: number;
  }>(
    `SELECT ca_226_2_enabled, minimum_wage_cents::text, overtime_threshold_minutes, overtime_multiplier_bps
     FROM shop_payroll_settings
     WHERE shop_id = $1
     LIMIT 1`,
    [shopId],
  );
  const ps = paySettingsRes.rows[0];

  let estimatedGrossCents = 0;
  if (pr) {
    const userHourly = toBigInt(pr.user_hourly);
    const userFlat = toBigInt(pr.user_flat);
    const payPlanType = PayPlanTypeSchema.parse(
      pr.pay_plan_type ?? (userFlat > 0n ? 'FLAT_RATE' : 'HOURLY'),
    );
    const hourlyRate = pr.hourly_rate_cents !== null ? toBigInt(pr.hourly_rate_cents) : userHourly;
    const flatRate = pr.flat_rate_cents !== null ? toBigInt(pr.flat_rate_cents) : userFlat;
    const lineCalc = calculateEmployeePayrollLine({
      payPlanType,
      rawFlaggedHoursHundredths: weekFlaggedHundredths,
      billedHoursHundredths: weekFlaggedHundredths,
      productiveMinutes: BigInt(weekClockedMinutes),
      nonProductiveMinutes: BigInt(weekNonProductiveMinutes),
      restBreakMinutes: BigInt(weekRestBreakMinutes),
      unpaidMealMinutes: BigInt(weekMealBreakMinutes),
      hourlyRateCents: hourlyRate > 0n ? hourlyRate : 0n,
      flatRateCents: flatRate > 0n ? flatRate : 0n,
      nonProductiveRateCents:
        pr.non_productive_rate_cents !== null ? toBigInt(pr.non_productive_rate_cents) : 0n,
      guaranteeHoursHundredths: BigInt(Math.max(0, pr.guarantee_hours_hundredths ?? 0)),
      guaranteeFloorCents:
        pr.guarantee_floor_cents !== null ? toBigInt(pr.guarantee_floor_cents) : 0n,
      periodSalaryCents: pr.period_salary_cents !== null ? toBigInt(pr.period_salary_cents) : 0n,
      efficiencyTiers: [],
      overtimeThresholdMinutes: BigInt(Math.max(0, ps?.overtime_threshold_minutes ?? 2400)),
      overtimeMultiplierBps: BigInt(Math.max(10000, ps?.overtime_multiplier_bps ?? 15000)),
      ca2262Enabled: ps ? ps.ca_226_2_enabled !== false : true,
      minimumWageCents: ps ? toBigInt(ps.minimum_wage_cents) : 1650n,
      periodDrawCents: 0n,
      adjustmentCents: 0n,
      adjustmentHoursHundredths: 0n,
      adjustmentReason: null,
    });
    estimatedGrossCents = toSafeNumber(lineCalc.grossPayCents);
  }

  return TechShiftStateDtoSchema.parse({
    active_shift: formatShiftEntryDto(activeShiftRow),
    active_break: formatShiftEntryDto(activeBreakRow),
    today_clocked_minutes: todayClockedMinutes,
    current_week_pending: {
      week_start_iso: weekStartIso,
      week_end_iso: weekEndIso,
      clocked_minutes: weekClockedMinutes,
      flagged_hours: Number(weekFlaggedHundredths) / 100,
      rest_break_minutes: weekRestBreakMinutes,
      unpaid_meal_minutes: weekMealBreakMinutes,
      estimated_gross_cents: estimatedGrossCents,
    },
    payroll_notice: PLAIN_PAYROLL_NOTICE,
  });
}

export function registerBayTimecardRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/bay/queue', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const rosRes = await client.query(
        `SELECT ro.id, ro.ro_number, ro.lane_status, ro.bay_label, ro.key_tag, ro.is_waiter,
                ro.odometer_in, ro.customer_concern, ro.lead_tech_user_id, ro.updated_at,
                c.first_name, c.last_name, c.company_name,
                v.year, v.make, v.model, v.vin, v.license_plate
         FROM repair_orders ro
         JOIN customers c ON c.id = ro.customer_id
         JOIN vehicles v ON v.id = ro.vehicle_id
         WHERE ro.lane_status IN ('INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'WAITING_PARTS', 'IN_BAY', 'QC_ROAD_TEST')
         ORDER BY ro.is_waiter DESC, ro.updated_at DESC
         LIMIT 100`,
      );

      const roIds = rosRes.rows.map((r) => r.id as string);
      const jobsByRo = new Map<string, Array<Record<string, unknown>>>();
      const partsReadinessByRo = new Map<
        string,
        'AT_COUNTER' | 'ORDERED_ETA' | 'BACKORDERED' | 'NONE'
      >();
      const partsEtaByRo = new Map<string, string | null>();

      if (roIds.length > 0) {
        const jobsRes = await client.query(
          `SELECT j.*, COALESCE(SUM(li.billed_hours), 0) AS billed_hours,
                  COALESCE(SUM(li.flagged_hours), 0) AS flagged_hours
           FROM jobs j
           LEFT JOIN line_items li ON li.job_id = j.id AND li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')
           WHERE j.ro_id = ANY($1::uuid[])
           GROUP BY j.id
           ORDER BY j.sort_order ASC`,
          [roIds],
        );
        const poRes = await client.query<{
          ro_id: string;
          status: string;
          promised_eta_at: string | null;
          has_backordered: boolean;
        }>(
          `SELECT po.ro_id, po.status, po.promised_eta_at,
                  EXISTS (
                    SELECT 1 FROM po_lines pl
                    WHERE pl.po_id = po.id AND pl.status = 'BACKORDERED'
                  ) AS has_backordered
           FROM purchase_orders po
           WHERE po.ro_id = ANY($1::uuid[]) AND po.status <> 'CANCELLED'
           ORDER BY po.promised_eta_at ASC NULLS LAST`,
          [roIds],
        );

        for (const j of jobsRes.rows) {
          const list = jobsByRo.get(j.ro_id as string) ?? [];
          list.push({
            ...j,
            billed_hours: Number(j.billed_hours),
            flagged_hours: Number(j.flagged_hours),
          });
          jobsByRo.set(j.ro_id as string, list);
        }

        for (const roId of roIds) {
          const pos = poRes.rows.filter((p) => p.ro_id === roId);
          if (pos.length === 0) {
            partsReadinessByRo.set(roId, 'NONE');
            partsEtaByRo.set(roId, null);
          } else if (pos.some((p) => p.has_backordered && p.status !== 'RECEIVED' && p.status !== 'BILLED')) {
            partsReadinessByRo.set(roId, 'BACKORDERED');
            const firstEta = pos.find((p) => p.promised_eta_at)?.promised_eta_at ?? null;
            partsEtaByRo.set(roId, firstEta);
          } else if (pos.every((p) => p.status === 'RECEIVED' || p.status === 'BILLED')) {
            partsReadinessByRo.set(roId, 'AT_COUNTER');
            partsEtaByRo.set(roId, null);
          } else {
            partsReadinessByRo.set(roId, 'ORDERED_ETA');
            const firstOpenEta =
              pos.find((p) => p.status !== 'RECEIVED' && p.status !== 'BILLED' && p.promised_eta_at)
                ?.promised_eta_at ?? null;
            partsEtaByRo.set(roId, firstOpenEta);
          }
        }
      }

      const activeTimerRes = await client.query(
        `SELECT t.*, ro.ro_number, j.title AS job_title
         FROM tech_time_entries t
         LEFT JOIN repair_orders ro ON ro.id = t.ro_id
         LEFT JOIN jobs j ON j.id = t.job_id
         WHERE t.tech_user_id = $1 AND t.ended_at IS NULL AND t.entry_kind = 'JOB_WORK'
         LIMIT 1`,
        [session.userId],
      );

      return {
        queue: rosRes.rows.map((ro) => ({
          ...ro,
          ro_id: ro.id,
          vehicle_label: [ro.year, ro.make, ro.model].filter(Boolean).join(' ') || 'Vehicle',
          parts_readiness: partsReadinessByRo.get(ro.id as string) ?? 'NONE',
          parts_eta: partsEtaByRo.get(ro.id as string) ?? null,
          jobs: jobsByRo.get(ro.id as string) ?? [],
        })),
        active_timer: activeTimerRes.rows[0] ?? null,
      };
    });

    return reply.send(data);
  });

  app.post('/v1/tech/timers/start', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = StartTimerBodySchema.parse(request.body);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const jobCheck = await client.query<{ id: string; work_status: string }>(
        'SELECT id, work_status FROM jobs WHERE id = $1 AND ro_id = $2',
        [body.job_id, body.ro_id],
      );
      if (!jobCheck.rows[0]) {
        throw new ApiError(404, 'JOB_NOT_FOUND', 'Job not found on this RO');
      }

      const lockedOpenRes = await client.query<{ id: string }>(
        `SELECT id FROM tech_time_entries
         WHERE tech_user_id = $1
           AND ended_at IS NULL
           AND is_locked_for_payroll = true
           AND entry_kind IN ('JOB_WORK', 'NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK')
         LIMIT 1`,
        [session.userId],
      );
      if (lockedOpenRes.rows[0]) {
        throw new ApiError(
          409,
          'PAYROLL_ENTRY_LOCKED',
          'Active time entry is locked to a finalized payroll period; void the payroll period before modifying',
        );
      }

      // Single-active-job mutex: atomically pause any active JOB_WORK entry before starting the next job
      const pausedRes = await client.query(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             )
         WHERE tech_user_id = $1 AND ended_at IS NULL AND entry_kind = 'JOB_WORK' AND is_locked_for_payroll = false
         RETURNING *`,
        [session.userId],
      );

      // Also close any open break entries (non-productive, rest break, or meal break)
      await client.query(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             )
         WHERE tech_user_id = $1
           AND ended_at IS NULL
           AND is_locked_for_payroll = false
           AND entry_kind IN ('NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK')`,
        [session.userId],
      );

      const startedRes = await client.query(
        `INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, ro_id, job_id, started_at
         ) VALUES ($1, $2, 'JOB_WORK', $3, $4, now())
         RETURNING *`,
        [session.shopId, session.userId, body.ro_id, body.job_id],
      );

      if (jobCheck.rows[0].work_status === 'NOT_STARTED') {
        await client.query(
          `UPDATE jobs SET work_status = 'IN_PROGRESS', updated_at = now() WHERE id = $1`,
          [body.job_id],
        );
      }

      return {
        activeTimer: startedRes.rows[0]!,
        active_timer: startedRes.rows[0]!,
        auto_paused_timer: pausedRes.rows[0] ?? null,
      };
    });

    ctx.events.publish(session.shopId, 'tech.timer_changed', {
      techUserId: session.userId,
      roId: body.ro_id,
      jobId: body.job_id,
      action: 'START',
    });

    return reply.code(201).send(out);
  });

  app.post('/v1/tech/timers/pause', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = PauseTimerBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const lockedJobRes = await client.query<{ id: string }>(
        `SELECT id FROM tech_time_entries
         WHERE tech_user_id = $1 AND ended_at IS NULL AND entry_kind = 'JOB_WORK' AND is_locked_for_payroll = true
         LIMIT 1`,
        [session.userId],
      );
      if (lockedJobRes.rows[0]) {
        throw new ApiError(
          409,
          'PAYROLL_ENTRY_LOCKED',
          'Time entry is locked to a finalized payroll period; void the payroll period before modifying',
        );
      }

      const pausedRes = await client.query(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             ),
             override_reason = COALESCE($2, override_reason)
         WHERE tech_user_id = $1 AND ended_at IS NULL AND entry_kind = 'JOB_WORK' AND is_locked_for_payroll = false
         RETURNING *`,
        [session.userId, body.override_reason ?? null],
      );

      let breakEntry = null;
      if (body.start_break) {
        const defaultReason =
          body.break_kind === 'REST_BREAK'
            ? 'CA § 226.2 paid rest break'
            : body.break_kind === 'MEAL_BREAK'
              ? 'Unpaid meal period'
              : 'Shop break / non-productive wait';
        const brkRes = await client.query(
          `INSERT INTO tech_time_entries (
             shop_id, tech_user_id, entry_kind, started_at, override_reason
           ) VALUES ($1, $2, $3, now(), $4)
           RETURNING *`,
          [session.shopId, session.userId, body.break_kind, body.override_reason ?? defaultReason],
        );
        breakEntry = brkRes.rows[0]!;
      }

      return {
        pausedTimer: pausedRes.rows[0] ?? null,
        paused_timer: pausedRes.rows[0] ?? null,
        break_entry: breakEntry,
      };
    });

    ctx.events.publish(session.shopId, 'tech.timer_changed', {
      techUserId: session.userId,
      action: 'PAUSE',
    });

    return reply.send(out);
  });

  app.post('/v1/tech/jobs/:jobId/flag-complete', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { jobId } = request.params as { jobId: string };
    const body = FlagCompleteBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const jobRes = await client.query('SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [jobId]);
      const job = jobRes.rows[0];
      if (!job) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job not found');

      // Stop active JOB_WORK timer if running on this job
      await client.query(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             )
         WHERE tech_user_id = $1 AND job_id = $2 AND ended_at IS NULL AND entry_kind = 'JOB_WORK'`,
        [session.userId, jobId],
      );

      const hoursRes = await client.query<{ total_billed: string; total_flagged: string }>(
        `SELECT COALESCE(SUM(billed_hours), 0) AS total_billed,
                COALESCE(SUM(flagged_hours), 0) AS total_flagged
         FROM line_items
         WHERE job_id = $1 AND line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')`,
        [jobId],
      );
      const defaultFlagged = Number(
        hoursRes.rows[0]?.total_flagged && Number(hoursRes.rows[0].total_flagged) > 0
          ? hoursRes.rows[0].total_flagged
          : hoursRes.rows[0]?.total_billed ?? '0',
      );
      const flaggedHours = body.flagged_hours ?? defaultFlagged;

      const flagRes = await client.query(
        `INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, ro_id, job_id,
           started_at, ended_at, clocked_minutes, flagged_hours, override_reason
         ) VALUES ($1, $2, 'FLAT_RATE_FLAG', $3, $4, now(), now(), 0, $5, $6)
         RETURNING *`,
        [
          session.shopId,
          session.userId,
          job.ro_id,
          jobId,
          flaggedHours.toFixed(2),
          body.override_reason ?? null,
        ],
      );

      const updatedJob = await client.query(
        `UPDATE jobs SET work_status = 'COMPLETED', version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
        [jobId],
      );

      const flagEntry = {
        ...flagRes.rows[0]!,
        flagged_hours: Number(flagRes.rows[0]!.flagged_hours),
      };
      return {
        job: updatedJob.rows[0]!,
        timeEntry: flagEntry,
        flag_entry: flagEntry,
        billed_hours: Number(hoursRes.rows[0]?.total_billed ?? '0'),
        flagged_hours: flaggedHours,
      };
    });

    ctx.events.publish(session.shopId, 'tech.job_completed', {
      techUserId: session.userId,
      jobId,
    });

    return reply.send(out);
  });

  app.post('/v1/tech/shift/clock-in', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = ShiftClockBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM tech_time_entries
         WHERE shop_id = $1 AND tech_user_id = $2 AND entry_kind = 'SHIFT_CLOCK' AND ended_at IS NULL
         FOR UPDATE`,
        [session.shopId, session.userId],
      );
      if (existingRes.rows[0]) {
        const state = await computeTechShiftState(client, session.shopId, session.userId);
        return {
          already_active: true,
          shift_entry: formatShiftEntryDto(existingRes.rows[0]),
          ...state,
        };
      }

      const insRes = await client.query<Record<string, unknown>>(
        `INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, started_at, override_reason
         ) VALUES ($1, $2, 'SHIFT_CLOCK', now(), $3)
         RETURNING *`,
        [session.shopId, session.userId, body.notes ?? 'Shift Clock-In'],
      );
      const state = await computeTechShiftState(client, session.shopId, session.userId);
      return {
        already_active: false,
        shift_entry: formatShiftEntryDto(insRes.rows[0]!),
        ...state,
      };
    });

    ctx.events.publish(session.shopId, 'tech.timer_changed', {
      techUserId: session.userId,
      action: 'SHIFT_CLOCK_IN',
    });

    return reply.code(out.already_active ? 200 : 201).send(out);
  });

  app.post('/v1/tech/shift/clock-out', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = ShiftClockBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const lockedOpen = await client.query<{ id: string }>(
        `SELECT id FROM tech_time_entries
         WHERE shop_id = $1 AND tech_user_id = $2 AND ended_at IS NULL AND is_locked_for_payroll = true
         LIMIT 1`,
        [session.shopId, session.userId],
      );
      if (lockedOpen.rows[0]) {
        throw new ApiError(
          409,
          'PAYROLL_ENTRY_LOCKED',
          'Active time entry is locked to a finalized payroll period; void the payroll period before clocking out',
        );
      }

      // Close open JOB_WORK & breaks atomically before closing SHIFT_CLOCK
      const closedJobs = await client.query(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             )
         WHERE shop_id = $1 AND tech_user_id = $2 AND ended_at IS NULL AND entry_kind = 'JOB_WORK' AND is_locked_for_payroll = false
         RETURNING id`,
        [session.shopId, session.userId],
      );

      const closedBreaks = await client.query(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             )
         WHERE shop_id = $1
           AND tech_user_id = $2
           AND ended_at IS NULL
           AND entry_kind IN ('REST_BREAK', 'MEAL_BREAK', 'NON_PRODUCTIVE_BREAK')
           AND is_locked_for_payroll = false
         RETURNING id`,
        [session.shopId, session.userId],
      );

      const closedShiftRes = await client.query<Record<string, unknown>>(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               0,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             ),
             override_reason = COALESCE($3, override_reason)
         WHERE shop_id = $1 AND tech_user_id = $2 AND ended_at IS NULL AND entry_kind = 'SHIFT_CLOCK' AND is_locked_for_payroll = false
         RETURNING *`,
        [session.shopId, session.userId, body.notes ?? null],
      );

      const state = await computeTechShiftState(client, session.shopId, session.userId);
      return {
        closed_shift: formatShiftEntryDto(closedShiftRes.rows[0] ?? null),
        closed_jobs_count: closedJobs.rowCount ?? 0,
        closed_breaks_count: closedBreaks.rowCount ?? 0,
        ...state,
      };
    });

    ctx.events.publish(session.shopId, 'tech.timer_changed', {
      techUserId: session.userId,
      action: 'SHIFT_CLOCK_OUT',
    });

    return reply.send(out);
  });

  app.post('/v1/tech/shift/break-start', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = ShiftBreakBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const lockedOpen = await client.query<{ id: string }>(
        `SELECT id FROM tech_time_entries
         WHERE shop_id = $1 AND tech_user_id = $2 AND ended_at IS NULL AND is_locked_for_payroll = true
         LIMIT 1`,
        [session.shopId, session.userId],
      );
      if (lockedOpen.rows[0]) {
        throw new ApiError(
          409,
          'PAYROLL_ENTRY_LOCKED',
          'Active time entry is locked to a finalized payroll period',
        );
      }

      // Auto-pause active JOB_WORK when starting a break
      const pausedJobs = await client.query(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             )
         WHERE shop_id = $1 AND tech_user_id = $2 AND ended_at IS NULL AND entry_kind = 'JOB_WORK' AND is_locked_for_payroll = false
         RETURNING id`,
        [session.shopId, session.userId],
      );

      // Check existing open break (single active break index enforces at most 1)
      const openBreakRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM tech_time_entries
         WHERE shop_id = $1 AND tech_user_id = $2 AND ended_at IS NULL
           AND entry_kind IN ('REST_BREAK', 'MEAL_BREAK', 'NON_PRODUCTIVE_BREAK')
         FOR UPDATE`,
        [session.shopId, session.userId],
      );
      const existingBreak = openBreakRes.rows[0];
      if (existingBreak && existingBreak['entry_kind'] === body.break_kind) {
        const state = await computeTechShiftState(client, session.shopId, session.userId);
        return {
          already_active: true,
          paused_jobs_count: pausedJobs.rowCount ?? 0,
          ...state,
        };
      }
      if (existingBreak) {
        await client.query(
          `UPDATE tech_time_entries
           SET ended_at = now(),
               clocked_minutes = GREATEST(1, FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer)
           WHERE id = $1`,
          [existingBreak['id']],
        );
      }

      const defaultNote =
        body.break_kind === 'REST_BREAK'
          ? 'Paid rest break'
          : body.break_kind === 'MEAL_BREAK'
            ? 'Unpaid meal break'
            : 'Shop break';

      await client.query(
        `INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, started_at, override_reason
         ) VALUES ($1, $2, $3, now(), $4)`,
        [session.shopId, session.userId, body.break_kind, body.notes ?? defaultNote],
      );

      const state = await computeTechShiftState(client, session.shopId, session.userId);
      return {
        already_active: false,
        paused_jobs_count: pausedJobs.rowCount ?? 0,
        ...state,
      };
    });

    ctx.events.publish(session.shopId, 'tech.timer_changed', {
      techUserId: session.userId,
      action: 'BREAK_START',
      breakKind: body.break_kind,
    });

    return reply.code(out.already_active ? 200 : 201).send(out);
  });

  app.post('/v1/tech/shift/break-end', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = ShiftClockBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const closedBreakRes = await client.query<Record<string, unknown>>(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             ),
             override_reason = COALESCE($3, override_reason)
         WHERE shop_id = $1
           AND tech_user_id = $2
           AND ended_at IS NULL
           AND is_locked_for_payroll = false
           AND entry_kind IN ('REST_BREAK', 'MEAL_BREAK', 'NON_PRODUCTIVE_BREAK')
         RETURNING *`,
        [session.shopId, session.userId, body.notes ?? null],
      );

      const state = await computeTechShiftState(client, session.shopId, session.userId);
      return {
        closed_break: formatShiftEntryDto(closedBreakRes.rows[0] ?? null),
        ...state,
      };
    });

    ctx.events.publish(session.shopId, 'tech.timer_changed', {
      techUserId: session.userId,
      action: 'BREAK_END',
    });

    return reply.send(out);
  });

  app.get('/v1/tech/timecard', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const summary = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const entriesRes = await client.query(
        `SELECT t.*, ro.ro_number, j.title AS job_title
         FROM tech_time_entries t
         LEFT JOIN repair_orders ro ON ro.id = t.ro_id
         LEFT JOIN jobs j ON j.id = t.job_id
         WHERE t.tech_user_id = $1
         ORDER BY t.started_at DESC
         LIMIT 200`,
        [session.userId],
      );

      const billedRes = await client.query<{ total_billed: string }>(
        `SELECT COALESCE(SUM(li.billed_hours), 0) AS total_billed
         FROM line_items li
         JOIN jobs j ON j.id = li.job_id
         WHERE (li.tech_user_id = $1 OR j.tech_user_id = $1)
           AND li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')`,
        [session.userId],
      );

      let clockedMinutes = 0;
      let nonProductiveMinutes = 0;
      let restBreakMinutes = 0;
      let unpaidMealMinutes = 0;
      let flaggedHoursHundredths = 0;

      for (const e of entriesRes.rows) {
        if (e.entry_kind === 'JOB_WORK' || e.entry_kind === 'SHIFT_CLOCK') {
          clockedMinutes += toSafeNumber(e.clocked_minutes);
        } else if (e.entry_kind === 'NON_PRODUCTIVE_BREAK') {
          nonProductiveMinutes += toSafeNumber(e.clocked_minutes);
        } else if (e.entry_kind === 'REST_BREAK') {
          restBreakMinutes += toSafeNumber(e.clocked_minutes);
        } else if (e.entry_kind === 'MEAL_BREAK') {
          unpaidMealMinutes += toSafeNumber(e.clocked_minutes);
        } else if (e.entry_kind === 'FLAT_RATE_FLAG' || e.entry_kind === 'FLAG_ADJUSTMENT') {
          flaggedHoursHundredths += Math.round(Number(e.flagged_hours) * 100);
        }
      }

      const mappedEntries = entriesRes.rows.map((e) => ({
        ...e,
        clocked_minutes: toSafeNumber(e.clocked_minutes),
        flagged_hours: Number(e.flagged_hours),
      }));
      const activeTimer =
        mappedEntries.find((e) => e.entry_kind === 'JOB_WORK' && e.ended_at === null) ?? null;
      const billedHours = Number(billedRes.rows[0]?.total_billed ?? '0');
      const flaggedHours = flaggedHoursHundredths / 100;

      const shiftState = await computeTechShiftState(client, session.shopId, session.userId);

      return {
        activeTimer,
        tech_user_id: session.userId,
        clocked_minutes: clockedMinutes,
        non_productive_minutes: nonProductiveMinutes,
        rest_break_minutes: restBreakMinutes,
        unpaid_meal_minutes: unpaidMealMinutes,
        flagged_hours: flaggedHours,
        billed_hours: billedHours,
        payroll_disclaimer: PAYROLL_DISCLAIMER,
        payrollDisclaimer: PAYROLL_DISCLAIMER,
        ...shiftState,
        summary: {
          clocked_minutes: clockedMinutes,
          non_productive_minutes: nonProductiveMinutes,
          rest_break_minutes: restBreakMinutes,
          unpaid_meal_minutes: unpaidMealMinutes,
          flagged_hours: flaggedHours,
          billed_hours: billedHours,
        },
        entries: mappedEntries,
      };
    });

    return reply.send(summary);
  });

  app.patch('/v1/tech/time-entries/:entryId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { entryId } = request.params as { entryId: string };
    const body = PatchTimeEntryBodySchema.parse(request.body ?? {});

    const updated = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{
        id: string;
        tech_user_id: string;
        is_locked_for_payroll: boolean;
        pay_period_id: string | null;
        clocked_minutes: number;
        flagged_hours: string;
        ended_at: string | null;
        override_reason: string | null;
      }>(
        `SELECT id, tech_user_id, is_locked_for_payroll, pay_period_id,
                clocked_minutes, flagged_hours, ended_at, override_reason
         FROM tech_time_entries
         WHERE id = $1
         FOR UPDATE`,
        [entryId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'TIME_ENTRY_NOT_FOUND', 'Time entry not found');
      }

      const canManageShop =
        hasPermission(session, 'payroll.run_approve') ||
        hasPermission(session, 'accounting.closeout_tax');
      if (!canManageShop && existing.tech_user_id !== session.userId) {
        throw new ApiError(403, 'FORBIDDEN', 'Only owners/managers can edit another technician time entry');
      }

      if (existing.is_locked_for_payroll) {
        throw new ApiError(
          409,
          'PAYROLL_ENTRY_LOCKED',
          'Time entry is locked to a finalized payroll period; void the payroll period before editing',
          { pay_period_id: existing.pay_period_id },
        );
      }

      const nextClocked = body.clocked_minutes ?? existing.clocked_minutes;
      const nextFlagged =
        body.flagged_hours !== undefined ? body.flagged_hours.toFixed(2) : existing.flagged_hours;
      const hasEndedAt = body.ended_at !== undefined;
      const nextOverride =
        body.override_reason !== undefined ? body.override_reason : existing.override_reason;

      try {
        const updRes = await client.query(
          `UPDATE tech_time_entries
           SET clocked_minutes = $2,
               flagged_hours = $3,
               ended_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE ended_at END,
               override_reason = $6
           WHERE id = $1
           RETURNING *`,
          [entryId, nextClocked, nextFlagged, hasEndedAt, body.ended_at ?? null, nextOverride],
        );

        await appendAuditLog(client, {
          shopId: session.shopId,
          actorUserId: session.userId,
          actorRole: session.roleCode,
          entityType: 'tech_time_entry',
          entityId: entryId,
          action: 'UPDATE_TECH_TIME_ENTRY',
          before: {
            clocked_minutes: existing.clocked_minutes,
            flagged_hours: Number(existing.flagged_hours),
            ended_at: existing.ended_at,
          },
          after: {
            clocked_minutes: nextClocked,
            flagged_hours: Number(nextFlagged),
            ended_at: hasEndedAt ? body.ended_at : existing.ended_at,
          },
          ipAddress: request.ip,
        });

        const row = updRes.rows[0]!;
        return {
          ...row,
          clocked_minutes: toSafeNumber(row.clocked_minutes),
          flagged_hours: Number(row.flagged_hours),
        };
      } catch (err) {
        const pgErr = err as { code?: string; message?: string };
        if (pgErr.code === 'P0001' || (pgErr.message && pgErr.message.includes('payroll-locked'))) {
          throw new ApiError(
            409,
            'PAYROLL_ENTRY_LOCKED',
            'Time entry is locked to a finalized payroll period; void the payroll period before editing',
          );
        }
        throw err;
      }
    });

    return reply.send({ entry: updated });
  });

  // ============================================================================
  // V1.26 Technician Self-Service PTO Balances & Time-Off Requests
  // ============================================================================
  app.get('/v1/tech/pto', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const summary = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      buildTechPtoSummary(client, session.shopId, session.userId),
    );

    return reply.send(summary);
  });

  const handleCreateTechPtoRequest = async (
    request: import('fastify').FastifyRequest,
    reply: import('fastify').FastifyReply,
  ) => {
    const session = requireAuth(request, ctx.config);
    const body = CreatePtoRequestBodySchema.parse(request.body ?? {});
    const requestedMinutes = Math.round(body.hours_requested * 60);
    if (!Number.isInteger(requestedMinutes) || requestedMinutes <= 0) {
      throw new ApiError(400, 'INVALID_PTO_HOURS', 'hours_requested must be greater than 0');
    }

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const { profiles, localToday } = await listShopPtoProfiles(
        client,
        session.shopId,
        session.userId,
      );
      let profile = profiles[0];
      if (!profile || !profile.id) {
        await ensureEmployeePtoProfileRow(
          client,
          session.shopId,
          session.userId,
          profile?.hire_date ?? localToday,
        );
        profile = (await listShopPtoProfiles(client, session.shopId, session.userId)).profiles[0]!;
      }

      if (body.pto_type === 'SICK' && body.request_date < profile.sick_eligible_date) {
        throw new ApiError(
          422,
          'PTO_SICK_WAITING_PERIOD',
          `CA Paid Sick Leave is eligible starting ${profile.sick_eligible_date} (90-day waiting period)`,
          { sick_eligible_date: profile.sick_eligible_date },
        );
      }

      const pendingRes = await client.query<{ pending_minutes: string }>(
        `SELECT COALESCE(SUM(requested_minutes), 0)::text AS pending_minutes
         FROM pto_requests
         WHERE shop_id = $1 AND user_id = $2 AND pto_type = $3 AND status = 'PENDING'`,
        [session.shopId, session.userId, body.pto_type],
      );
      const pendingMinutes = toSafeNumber(pendingRes.rows[0]?.pending_minutes ?? '0');
      const availableBalance =
        body.pto_type === 'SICK'
          ? profile.sick_balance_minutes
          : profile.vacation_balance_minutes;
      const remainingAfterPending = availableBalance - pendingMinutes;
      if (requestedMinutes > remainingAfterPending) {
        throw new ApiError(
          422,
          'INSUFFICIENT_PTO_BALANCE',
          `Insufficient ${body.pto_type.toLowerCase()} balance (${(Math.max(0, remainingAfterPending) / 60).toFixed(2)}h available after pending requests)`,
          {
            available_minutes: availableBalance,
            pending_minutes: pendingMinutes,
            requested_minutes: requestedMinutes,
          },
        );
      }

      const insRes = await client.query<{ id: string }>(
        `INSERT INTO pto_requests (
           shop_id, user_id, pto_type, start_date, end_date, requested_minutes, status, reason
         ) VALUES (
           $1, $2, $3, $4::date, $4::date, $5, 'PENDING', $6
         ) RETURNING id`,
        [
          session.shopId,
          session.userId,
          body.pto_type,
          body.request_date,
          requestedMinutes,
          body.reason,
        ],
      );
      const newId = insRes.rows[0]!.id;

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'pto_request',
        entityId: newId,
        action: 'CREATE_TECH_PTO_REQUEST',
        after: {
          pto_type: body.pto_type,
          request_date: body.request_date,
          requested_minutes: requestedMinutes,
        },
        ipAddress: request.ip,
      });

      const requests = await listShopPtoRequests(client, session.shopId, {
        userId: session.userId,
      });
      const created = requests.find((r) => r.id === newId) ?? requests[0]!;
      const summary = await buildTechPtoSummary(client, session.shopId, session.userId);
      return { request: created, summary };
    });

    ctx.events.publish(session.shopId, 'payroll.updated', {
      kind: 'pto_request_created',
      userId: session.userId,
    });
    return reply.code(201).send(result);
  };

  app.post('/v1/tech/pto', handleCreateTechPtoRequest);
  app.post('/v1/tech/pto/requests', handleCreateTechPtoRequest);
}
