import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  BusinessHoursMapSchema,
  CreateTimeOffBodySchema,
  DailyCapacityBarSchema,
  DayKeyValues,
  ReviewTimeOffBodySchema,
  SchedulerWorkspaceResponseSchema,
  UpsertEmployeeWeeklyScheduleBodySchema,
  UpsertScheduleExceptionBodySchema,
  parseTimeToMinutes,
  type DailyCapacityBar,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { sanitizeBusinessHours } from './drivers.js';

export interface LoadedSchedulerException {
  id: string;
  shop_id: string;
  exception_date: string;
  exception_type: 'CLOSED' | 'MODIFIED_HOURS';
  open_time: string | null;
  close_time: string | null;
  label: string;
  notes: string | null;
  created_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface LoadedEmployeeWeeklyShift {
  id: string;
  shop_id: string;
  user_id: string;
  day_of_week: number;
  is_working: boolean;
  shift_start_local: string;
  shift_end_local: string;
  lunch_start_local: string | null;
  lunch_end_local: string | null;
  primary_bay_label: string | null;
}

export interface LoadedApprovedTimeOff {
  id: string;
  user_id: string;
  start_date: string;
  end_date: string;
}

function formatTimeHhMm(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const m = /^(\d{2}:\d{2})/.exec(raw.trim());
  return m ? m[1]! : raw.trim();
}

function getLocalDateKey(date: Date, timeZone: string): string {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(date);
  } catch {
    tz = 'America/Los_Angeles';
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const map = new Map(parts.map((p) => [p.type, p.value]));
  return `${map.get('year')}-${map.get('month')}-${map.get('day')}`;
}

export async function loadSchedulerContextForShop(client: PoolClient): Promise<{
  exceptions: LoadedSchedulerException[];
  exceptionsByDate: Map<string, LoadedSchedulerException>;
  shiftsByUser: Map<string, Map<number, LoadedEmployeeWeeklyShift>>;
  approvedTimeOffByUser: Map<string, LoadedApprovedTimeOff[]>;
}> {
  const excRes = await client.query<{
    id: string;
    shop_id: string;
    exception_date: string;
    exception_type: 'CLOSED' | 'MODIFIED_HOURS';
    open_time: string | null;
    close_time: string | null;
    label: string;
    notes: string | null;
    created_by_user_id: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT id, shop_id, exception_date::text AS exception_date, exception_type,
            open_time::text AS open_time, close_time::text AS close_time,
            label, notes, created_by_user_id, created_at, updated_at
     FROM shop_schedule_exceptions
     ORDER BY exception_date ASC`,
  );

  const exceptions: LoadedSchedulerException[] = excRes.rows.map((e) => ({
    ...e,
    open_time: formatTimeHhMm(e.open_time),
    close_time: formatTimeHhMm(e.close_time),
    created_at: new Date(e.created_at).toISOString(),
    updated_at: new Date(e.updated_at).toISOString(),
  }));
  const exceptionsByDate = new Map(exceptions.map((e) => [e.exception_date, e]));

  const shiftRes = await client.query<{
    id: string;
    shop_id: string;
    user_id: string;
    day_of_week: number;
    is_working: boolean;
    shift_start_local: string;
    shift_end_local: string;
    lunch_start_local: string | null;
    lunch_end_local: string | null;
    primary_bay_label: string | null;
  }>(
    `SELECT id, shop_id, user_id, day_of_week, is_working,
            shift_start_local::text AS shift_start_local,
            shift_end_local::text AS shift_end_local,
            lunch_start_local::text AS lunch_start_local,
            lunch_end_local::text AS lunch_end_local,
            primary_bay_label
     FROM employee_weekly_schedules
     ORDER BY user_id ASC, day_of_week ASC`,
  );

  const shiftsByUser = new Map<string, Map<number, LoadedEmployeeWeeklyShift>>();
  for (const s of shiftRes.rows) {
    let byDow = shiftsByUser.get(s.user_id);
    if (!byDow) {
      byDow = new Map();
      shiftsByUser.set(s.user_id, byDow);
    }
    byDow.set(Number(s.day_of_week), {
      ...s,
      day_of_week: Number(s.day_of_week),
      shift_start_local: formatTimeHhMm(s.shift_start_local) ?? '08:00',
      shift_end_local: formatTimeHhMm(s.shift_end_local) ?? '17:00',
      lunch_start_local: formatTimeHhMm(s.lunch_start_local),
      lunch_end_local: formatTimeHhMm(s.lunch_end_local),
    });
  }

  const ptoRes = await client.query<{
    id: string;
    user_id: string;
    start_date: string;
    end_date: string;
  }>(
    `SELECT id, user_id, start_date::text AS start_date, end_date::text AS end_date
     FROM employee_time_off
     WHERE status = 'APPROVED'
     ORDER BY start_date ASC`,
  );
  const approvedTimeOffByUser = new Map<string, LoadedApprovedTimeOff[]>();
  for (const pto of ptoRes.rows) {
    const list = approvedTimeOffByUser.get(pto.user_id) ?? [];
    list.push(pto);
    approvedTimeOffByUser.set(pto.user_id, list);
  }

  return {
    exceptions,
    exceptionsByDate,
    shiftsByUser,
    approvedTimeOffByUser,
  };
}

const UpdateBusinessHoursBodySchema = z
  .object({
    business_hours: BusinessHoursMapSchema,
  })
  .strict();

export function registerSchedulerRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/scheduler/workspace', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { from?: string; days?: string };
    const daysCount =
      query.days && Number.isFinite(Number(query.days))
        ? Math.min(31, Math.max(1, Math.trunc(Number(query.days))))
        : 7;

    const payload = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const shopRes = await client.query<{
        timezone: string;
        business_hours_jsonb: unknown;
        bay_labels_jsonb: unknown;
      }>('SELECT timezone, business_hours_jsonb, bay_labels_jsonb FROM shops WHERE id = $1', [
        session.shopId,
      ]);
      const shop = shopRes.rows[0]!;
      const shopTimezone = shop.timezone || 'America/Los_Angeles';
      const businessHours = sanitizeBusinessHours(shop.business_hours_jsonb);
      const bayLabels =
        Array.isArray(shop.bay_labels_jsonb) && shop.bay_labels_jsonb.length > 0
          ? shop.bay_labels_jsonb.map((b) => String(b))
          : ['Bay 1', 'Bay 2', 'Bay 3', 'Bay 4'];

      const { exceptions, exceptionsByDate, shiftsByUser, approvedTimeOffByUser } =
        await loadSchedulerContextForShop(client);

      const teamRes = await client.query<{
        user_id: string;
        full_name: string;
        role_code: string;
        is_public_mechanic: boolean;
      }>(
        `SELECT u.id AS user_id, u.full_name, r.code AS role_code,
                COALESCE(mp.is_public, false) AS is_public_mechanic
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         JOIN roles r ON r.id = usr.role_id
         LEFT JOIN mechanic_profiles mp ON mp.shop_id = usr.shop_id AND mp.user_id = u.id
         WHERE usr.shop_id = $1 AND u.is_active = true
         ORDER BY (r.code = 'TECH') DESC, u.full_name ASC`,
        [session.shopId],
      );

      const teamSchedules = teamRes.rows.map((m) => {
        const byDow = shiftsByUser.get(m.user_id);
        const days = byDow
          ? Array.from(byDow.values()).sort((a, b) => a.day_of_week - b.day_of_week)
          : [];
        return {
          user_id: m.user_id,
          full_name: m.full_name,
          role_code: m.role_code,
          is_public_mechanic: Boolean(m.is_public_mechanic),
          has_explicit_schedule: days.length > 0,
          days,
        };
      });

      const timeOffRes = await client.query<{
        id: string;
        shop_id: string;
        user_id: string;
        employee_name: string;
        start_date: string;
        end_date: string;
        time_off_type: 'VACATION' | 'SICK' | 'TRAINING' | 'PERSONAL';
        status: 'PENDING' | 'APPROVED' | 'DENIED';
        reason: string | null;
        reviewed_by_user_id: string | null;
        reviewed_by_name: string | null;
        reviewed_at: string | null;
        review_note: string | null;
        created_at: string;
        updated_at: string;
      }>(
        `SELECT eto.id, eto.shop_id, eto.user_id, u.full_name AS employee_name,
                eto.start_date::text AS start_date, eto.end_date::text AS end_date,
                eto.time_off_type, eto.status, eto.reason,
                eto.reviewed_by_user_id, rev.full_name AS reviewed_by_name,
                eto.reviewed_at, eto.review_note, eto.created_at, eto.updated_at
         FROM employee_time_off eto
         JOIN users u ON u.id = eto.user_id
         LEFT JOIN users rev ON rev.id = eto.reviewed_by_user_id
         ORDER BY eto.start_date ASC, eto.created_at DESC`,
      );

      const timeOffRequests = timeOffRes.rows.map((r) => ({
        ...r,
        reviewed_at: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
        created_at: new Date(r.created_at).toISOString(),
        updated_at: new Date(r.updated_at).toISOString(),
      }));

      const startDateStr =
        query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from)
          ? query.from
          : getLocalDateKey(new Date(), shopTimezone);

      const apptRes = await client.query<{
        scheduled_start: string;
        estimated_hours: string;
        status: string;
      }>(
        `SELECT scheduled_start, estimated_hours, status
         FROM appointments
         WHERE status NOT IN ('CANCELLED', 'NO_SHOW')
           AND scheduled_start >= ($1::date - interval '1 day')::timestamptz
           AND scheduled_start <= ($1::date + make_interval(days => $2 + 2))::timestamptz`,
        [startDateStr, daysCount],
      );

      const bookedMinutesByDate = new Map<string, number>();
      for (const a of apptRes.rows) {
        const dKey = getLocalDateKey(new Date(a.scheduled_start), shopTimezone);
        const mins = Math.round(Number(a.estimated_hours ?? 1) * 60);
        bookedMinutesByDate.set(dKey, (bookedMinutesByDate.get(dKey) ?? 0) + mins);
      }

      const techMembers = teamSchedules.filter(
        (m) => m.role_code === 'TECH' || m.is_public_mechanic || m.has_explicit_schedule,
      );

      const [sy, sm, sd] = startDateStr.split('-').map(Number);
      const capacityBars: DailyCapacityBar[] = [];

      for (let i = 0; i < daysCount; i += 1) {
        const d = new Date(Date.UTC(sy!, sm! - 1, sd! + i, 12, 0, 0));
        const isoDate = d.toISOString().slice(0, 10);
        const dow = d.getUTCDay();
        const dayKey = DayKeyValues[dow] ?? 'mon';
        const dayLabel = d.toLocaleDateString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC',
        });

        const exc = exceptionsByDate.get(isoDate);
        let shopOpenWindow: string | null = businessHours[dayKey] ?? null;
        let isClosed = !shopOpenWindow;
        let exceptionLabel: string | null = null;

        if (exc) {
          exceptionLabel = exc.label;
          if (exc.exception_type === 'CLOSED') {
            isClosed = true;
            shopOpenWindow = null;
          } else if (exc.open_time && exc.close_time) {
            isClosed = false;
            shopOpenWindow = `${exc.open_time}-${exc.close_time}`;
          }
        }

        let shopMinutes = 0;
        if (!isClosed && shopOpenWindow) {
          const [openStr, closeStr] = shopOpenWindow.split('-');
          if (openStr && closeStr) {
            const oMin = parseTimeToMinutes(openStr);
            const cMin = parseTimeToMinutes(closeStr);
            shopMinutes = Math.max(0, cMin - oMin);
          }
        }

        const bayCapacityHours = Number(((bayLabels.length * shopMinutes) / 60).toFixed(1));

        let techScheduledMinutes = 0;
        if (!isClosed && shopMinutes > 0) {
          for (const tech of techMembers) {
            const ptos = approvedTimeOffByUser.get(tech.user_id) ?? [];
            const onPto = ptos.some((p) => isoDate >= p.start_date && isoDate <= p.end_date);
            if (onPto) continue;

            if (!tech.has_explicit_schedule) {
              techScheduledMinutes += shopMinutes;
              continue;
            }
            const dayShift = tech.days.find((ds) => ds.day_of_week === dow);
            if (!dayShift || !dayShift.is_working) continue;

            const sMin = parseTimeToMinutes(dayShift.shift_start_local);
            const eMin = parseTimeToMinutes(dayShift.shift_end_local);
            if (eMin <= sMin) continue;
            let netMin = eMin - sMin;
            if (dayShift.lunch_start_local && dayShift.lunch_end_local) {
              const ls = parseTimeToMinutes(dayShift.lunch_start_local);
              const le = parseTimeToMinutes(dayShift.lunch_end_local);
              if (le > ls) {
                netMin -= Math.max(0, Math.min(eMin, le) - Math.max(sMin, ls));
              }
            }
            techScheduledMinutes += Math.max(0, netMin);
          }
        }

        const techScheduledHours = Number((techScheduledMinutes / 60).toFixed(1));
        const bookedHours = Number(((bookedMinutesByDate.get(isoDate) ?? 0) / 60).toFixed(1));
        const effectiveCapacityHours = Number(
          Math.min(bayCapacityHours, techScheduledHours > 0 ? techScheduledHours : bayCapacityHours).toFixed(1),
        );
        const utilizationPct =
          effectiveCapacityHours > 0
            ? Math.round((bookedHours / effectiveCapacityHours) * 100)
            : bookedHours > 0
              ? 100
              : 0;
        const pendingTimeOffCount = timeOffRequests.filter(
          (pto) => pto.status === 'PENDING' && isoDate >= pto.start_date && isoDate <= pto.end_date,
        ).length;

        capacityBars.push(
          DailyCapacityBarSchema.parse({
            date: isoDate,
            day_label: dayLabel,
            is_closed: isClosed,
            exception_label: exceptionLabel,
            shop_open_hours: shopOpenWindow,
            bay_capacity_hours: bayCapacityHours,
            tech_scheduled_hours: techScheduledHours,
            booked_hours: bookedHours,
            effective_capacity_hours: effectiveCapacityHours,
            utilization_pct: utilizationPct,
            pending_time_off_count: pendingTimeOffCount,
            overbooked:
              (isClosed && bookedHours > 0) ||
              (effectiveCapacityHours > 0 && bookedHours > effectiveCapacityHours),
          }),
        );
      }

      return SchedulerWorkspaceResponseSchema.parse({
        shop_timezone: shopTimezone,
        business_hours: businessHours,
        bay_labels: bayLabels,
        exceptions,
        team_schedules: teamSchedules,
        time_off_requests: timeOffRequests,
        capacity_7d: capacityBars,
      });
    });

    return reply.send(payload);
  });

  app.put('/v1/scheduler/business-hours', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');
    const body = UpdateBusinessHoursBodySchema.parse(request.body ?? {});

    for (const [dayKey, val] of Object.entries(body.business_hours)) {
      if (val === null || val === undefined) continue;
      const parts = val.split('-');
      if (parts.length !== 2) {
        throw new ApiError(400, 'INVALID_HOURS_WINDOW', `Invalid hours window for ${dayKey}`);
      }
      const oMin = parseTimeToMinutes(parts[0]!);
      const cMin = parseTimeToMinutes(parts[1]!);
      if (cMin <= oMin) {
        throw new ApiError(400, 'INVALID_HOURS_WINDOW', `${dayKey}: close time must be after open time`);
      }
    }

    const updatedHours = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const normalized = sanitizeBusinessHours(body.business_hours);
      await client.query('UPDATE shops SET business_hours_jsonb = $1::jsonb WHERE id = $2', [
        JSON.stringify(normalized),
        session.shopId,
      ]);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop',
        entityId: session.shopId,
        action: 'UPDATE_BUSINESS_HOURS',
        after: normalized,
        ipAddress: request.ip,
      });

      return normalized;
    });

    ctx.events.publish(session.shopId, 'scheduler.updated', { kind: 'business_hours' });
    return reply.send({ business_hours: updatedHours });
  });

  app.post('/v1/scheduler/exceptions', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');
    const body = UpsertScheduleExceptionBodySchema.parse(request.body ?? {});

    const exception = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        id: string;
        shop_id: string;
        exception_date: string;
        exception_type: 'CLOSED' | 'MODIFIED_HOURS';
        open_time: string | null;
        close_time: string | null;
        label: string;
        notes: string | null;
        created_by_user_id: string | null;
        created_at: string;
        updated_at: string;
      }>(
        `INSERT INTO shop_schedule_exceptions (
           shop_id, exception_date, exception_type, open_time, close_time,
           label, notes, created_by_user_id
         ) VALUES ($1, $2::date, $3, $4::time, $5::time, $6, $7, $8)
         ON CONFLICT (shop_id, exception_date) DO UPDATE SET
           exception_type = EXCLUDED.exception_type,
           open_time = EXCLUDED.open_time,
           close_time = EXCLUDED.close_time,
           label = EXCLUDED.label,
           notes = EXCLUDED.notes,
           updated_at = now()
         RETURNING id, shop_id, exception_date::text AS exception_date, exception_type,
                   open_time::text AS open_time, close_time::text AS close_time,
                   label, notes, created_by_user_id, created_at, updated_at`,
        [
          session.shopId,
          body.exception_date,
          body.exception_type,
          body.open_time ?? null,
          body.close_time ?? null,
          body.label,
          body.notes ?? null,
          session.userId,
        ],
      );
      const row = res.rows[0]!;

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_schedule_exception',
        entityId: row.id,
        action: 'UPSERT_SCHEDULE_EXCEPTION',
        after: {
          exception_date: row.exception_date,
          exception_type: row.exception_type,
          label: row.label,
        },
        ipAddress: request.ip,
      });

      return {
        ...row,
        open_time: formatTimeHhMm(row.open_time),
        close_time: formatTimeHhMm(row.close_time),
        created_at: new Date(row.created_at).toISOString(),
        updated_at: new Date(row.updated_at).toISOString(),
      };
    });

    ctx.events.publish(session.shopId, 'scheduler.updated', {
      kind: 'exception',
      exceptionDate: exception.exception_date,
    });
    return reply.code(201).send({ exception });
  });

  app.delete('/v1/scheduler/exceptions/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');
    const { id } = request.params as { id: string };

    await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const del = await client.query<{ id: string; exception_date: string }>(
        'DELETE FROM shop_schedule_exceptions WHERE id = $1 RETURNING id, exception_date::text AS exception_date',
        [id],
      );
      if (!del.rows[0]) {
        throw new ApiError(404, 'EXCEPTION_NOT_FOUND', 'Schedule exception not found');
      }
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_schedule_exception',
        entityId: id,
        action: 'DELETE_SCHEDULE_EXCEPTION',
        before: del.rows[0],
        ipAddress: request.ip,
      });
    });

    ctx.events.publish(session.shopId, 'scheduler.updated', { kind: 'exception_deleted', id });
    return reply.send({ ok: true });
  });

  app.put('/v1/scheduler/employees/:userId/weekly-schedule', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');
    const { userId } = request.params as { userId: string };
    const body = UpsertEmployeeWeeklyScheduleBodySchema.parse(request.body ?? {});

    const days = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const memberRes = await client.query<{ user_id: string }>(
        `SELECT usr.user_id
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND usr.user_id = $2 AND u.is_active = true
         LIMIT 1`,
        [session.shopId, userId],
      );
      if (!memberRes.rows[0]) {
        throw new ApiError(404, 'TEAM_MEMBER_NOT_FOUND', 'Team member not found in active shop');
      }

      for (const day of body.days) {
        await client.query(
          `INSERT INTO employee_weekly_schedules (
             shop_id, user_id, day_of_week, is_working,
             shift_start_local, shift_end_local, lunch_start_local, lunch_end_local, primary_bay_label
           ) VALUES ($1, $2, $3, $4, $5::time, $6::time, $7::time, $8::time, $9)
           ON CONFLICT (shop_id, user_id, day_of_week) DO UPDATE SET
             is_working = EXCLUDED.is_working,
             shift_start_local = EXCLUDED.shift_start_local,
             shift_end_local = EXCLUDED.shift_end_local,
             lunch_start_local = EXCLUDED.lunch_start_local,
             lunch_end_local = EXCLUDED.lunch_end_local,
             primary_bay_label = EXCLUDED.primary_bay_label,
             updated_at = now()`,
          [
            session.shopId,
            userId,
            day.day_of_week,
            day.is_working,
            day.shift_start_local,
            day.shift_end_local,
            day.lunch_start_local ?? null,
            day.lunch_end_local ?? null,
            day.primary_bay_label ?? null,
          ],
        );
      }

      const savedRes = await client.query<{
        id: string;
        shop_id: string;
        user_id: string;
        day_of_week: number;
        is_working: boolean;
        shift_start_local: string;
        shift_end_local: string;
        lunch_start_local: string | null;
        lunch_end_local: string | null;
        primary_bay_label: string | null;
      }>(
        `SELECT id, shop_id, user_id, day_of_week, is_working,
                shift_start_local::text AS shift_start_local,
                shift_end_local::text AS shift_end_local,
                lunch_start_local::text AS lunch_start_local,
                lunch_end_local::text AS lunch_end_local,
                primary_bay_label
         FROM employee_weekly_schedules
         WHERE user_id = $1
         ORDER BY day_of_week ASC`,
        [userId],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'employee_weekly_schedule',
        entityId: userId,
        action: 'UPSERT_EMPLOYEE_SCHEDULE',
        after: { user_id: userId, day_count: body.days.length },
        ipAddress: request.ip,
      });

      return savedRes.rows.map((s) => ({
        ...s,
        day_of_week: Number(s.day_of_week),
        shift_start_local: formatTimeHhMm(s.shift_start_local) ?? '08:00',
        shift_end_local: formatTimeHhMm(s.shift_end_local) ?? '17:00',
        lunch_start_local: formatTimeHhMm(s.lunch_start_local),
        lunch_end_local: formatTimeHhMm(s.lunch_end_local),
      }));
    });

    ctx.events.publish(session.shopId, 'scheduler.updated', {
      kind: 'employee_schedule',
      userId,
    });
    return reply.send({ user_id: userId, days });
  });

  app.post('/v1/scheduler/time-off', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateTimeOffBodySchema.parse(request.body ?? {});
    const targetUserId = body.user_id ?? session.userId;

    if (
      targetUserId !== session.userId &&
      session.roleCode !== 'OWNER' &&
      session.roleCode !== 'MANAGER'
    ) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Only Owner or Manager can submit time-off requests for another team member',
      );
    }

    const timeOff = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const memberRes = await client.query<{ user_id: string; full_name: string }>(
        `SELECT usr.user_id, u.full_name
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND usr.user_id = $2 AND u.is_active = true
         LIMIT 1`,
        [session.shopId, targetUserId],
      );
      const member = memberRes.rows[0];
      if (!member) {
        throw new ApiError(404, 'TEAM_MEMBER_NOT_FOUND', 'Team member not found in active shop');
      }

      const ins = await client.query<{
        id: string;
        shop_id: string;
        user_id: string;
        start_date: string;
        end_date: string;
        time_off_type: 'VACATION' | 'SICK' | 'TRAINING' | 'PERSONAL';
        status: 'PENDING' | 'APPROVED' | 'DENIED';
        reason: string | null;
        reviewed_by_user_id: string | null;
        reviewed_at: string | null;
        review_note: string | null;
        created_at: string;
        updated_at: string;
      }>(
        `INSERT INTO employee_time_off (
           shop_id, user_id, start_date, end_date, time_off_type, status, reason
         ) VALUES ($1, $2, $3::date, $4::date, $5, 'PENDING', $6)
         RETURNING id, shop_id, user_id, start_date::text AS start_date, end_date::text AS end_date,
                   time_off_type, status, reason, reviewed_by_user_id, reviewed_at, review_note,
                   created_at, updated_at`,
        [
          session.shopId,
          targetUserId,
          body.start_date,
          body.end_date,
          body.time_off_type,
          body.reason ?? null,
        ],
      );
      const row = ins.rows[0]!;

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'employee_time_off',
        entityId: row.id,
        action: 'REQUEST_TIME_OFF',
        after: {
          user_id: targetUserId,
          start_date: row.start_date,
          end_date: row.end_date,
          time_off_type: row.time_off_type,
        },
        ipAddress: request.ip,
      });

      return {
        ...row,
        employee_name: member.full_name,
        reviewed_at: null,
        created_at: new Date(row.created_at).toISOString(),
        updated_at: new Date(row.updated_at).toISOString(),
      };
    });

    ctx.events.publish(session.shopId, 'scheduler.updated', {
      kind: 'time_off_requested',
      id: timeOff.id,
    });
    return reply.code(201).send({ time_off: timeOff });
  });

  app.patch('/v1/scheduler/time-off/:id/review', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');
    const { id } = request.params as { id: string };
    const body = ReviewTimeOffBodySchema.parse(request.body ?? {});

    const timeOff = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{ id: string; status: string }>(
        'SELECT id, status FROM employee_time_off WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!existingRes.rows[0]) {
        throw new ApiError(404, 'TIME_OFF_NOT_FOUND', 'Time-off request not found');
      }

      const upd = await client.query<{
        id: string;
        shop_id: string;
        user_id: string;
        start_date: string;
        end_date: string;
        time_off_type: 'VACATION' | 'SICK' | 'TRAINING' | 'PERSONAL';
        status: 'PENDING' | 'APPROVED' | 'DENIED';
        reason: string | null;
        reviewed_by_user_id: string | null;
        reviewed_at: string | null;
        review_note: string | null;
        created_at: string;
        updated_at: string;
      }>(
        `UPDATE employee_time_off
         SET status = $1,
             reviewed_by_user_id = $2,
             reviewed_at = now(),
             review_note = $3,
             updated_at = now()
         WHERE id = $4
         RETURNING id, shop_id, user_id, start_date::text AS start_date, end_date::text AS end_date,
                   time_off_type, status, reason, reviewed_by_user_id, reviewed_at, review_note,
                   created_at, updated_at`,
        [body.status, session.userId, body.review_note ?? null, id],
      );
      const row = upd.rows[0]!;

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'employee_time_off',
        entityId: id,
        action: 'REVIEW_TIME_OFF',
        before: { status: existingRes.rows[0].status },
        after: { status: row.status, review_note: row.review_note },
        ipAddress: request.ip,
      });

      return {
        ...row,
        reviewed_at: row.reviewed_at ? new Date(row.reviewed_at).toISOString() : null,
        created_at: new Date(row.created_at).toISOString(),
        updated_at: new Date(row.updated_at).toISOString(),
      };
    });

    ctx.events.publish(session.shopId, 'scheduler.updated', {
      kind: 'time_off_reviewed',
      id,
      status: timeOff.status,
    });
    return reply.send({ time_off: timeOff });
  });
}
