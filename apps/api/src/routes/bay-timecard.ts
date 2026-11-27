import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toSafeNumber } from '../financial-service.js';

const StartTimerBodySchema = z.object({
  ro_id: z.string().uuid(),
  job_id: z.string().uuid(),
});

const PauseTimerBodySchema = z.object({
  start_break: z.boolean().optional().default(false),
  override_reason: z.string().trim().nullable().optional(),
});

const FlagCompleteBodySchema = z.object({
  flagged_hours: z.number().finite().nonnegative().optional(),
  override_reason: z.string().trim().nullable().optional(),
});

const PAYROLL_DISCLAIMER =
  'OpenMechanic tracks technician job punches (clocked_minutes), non-productive breaks, and flat-rate productivity (flagged_hours) separately from customer billed_hours. It does NOT perform statutory payroll withholding or piece-rate regular-rate calculations (e.g., FLSA / CA Labor Code § 226.2); export these figures to your payroll provider.';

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

      // Single-active-job mutex: atomically pause any active JOB_WORK entry before starting the next job
      const pausedRes = await client.query(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             )
         WHERE tech_user_id = $1 AND ended_at IS NULL AND entry_kind = 'JOB_WORK'
         RETURNING *`,
        [session.userId],
      );

      // Also close any open NON_PRODUCTIVE_BREAK entry
      await client.query(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             )
         WHERE tech_user_id = $1 AND ended_at IS NULL AND entry_kind = 'NON_PRODUCTIVE_BREAK'`,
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
      const pausedRes = await client.query(
        `UPDATE tech_time_entries
         SET ended_at = now(),
             clocked_minutes = GREATEST(
               1,
               FLOOR(EXTRACT(EPOCH FROM (now() - started_at)) / 60)::integer
             ),
             override_reason = COALESCE($2, override_reason)
         WHERE tech_user_id = $1 AND ended_at IS NULL AND entry_kind = 'JOB_WORK'
         RETURNING *`,
        [session.userId, body.override_reason ?? null],
      );

      let breakEntry = null;
      if (body.start_break) {
        const brkRes = await client.query(
          `INSERT INTO tech_time_entries (
             shop_id, tech_user_id, entry_kind, started_at, override_reason
           ) VALUES ($1, $2, 'NON_PRODUCTIVE_BREAK', now(), $3)
           RETURNING *`,
          [session.shopId, session.userId, body.override_reason ?? 'Shop break / non-productive wait'],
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
      let flaggedHoursHundredths = 0;

      for (const e of entriesRes.rows) {
        if (e.entry_kind === 'JOB_WORK' || e.entry_kind === 'SHIFT_CLOCK') {
          clockedMinutes += toSafeNumber(e.clocked_minutes);
        } else if (e.entry_kind === 'NON_PRODUCTIVE_BREAK') {
          nonProductiveMinutes += toSafeNumber(e.clocked_minutes);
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

      return {
        activeTimer,
        tech_user_id: session.userId,
        clocked_minutes: clockedMinutes,
        non_productive_minutes: nonProductiveMinutes,
        flagged_hours: flaggedHours,
        billed_hours: billedHours,
        payroll_disclaimer: PAYROLL_DISCLAIMER,
        payrollDisclaimer: PAYROLL_DISCLAIMER,
        summary: {
          clocked_minutes: clockedMinutes,
          non_productive_minutes: nonProductiveMinutes,
          flagged_hours: flaggedHours,
          billed_hours: billedHours,
        },
        entries: mappedEntries,
      };
    });

    return reply.send(summary);
  });
}
