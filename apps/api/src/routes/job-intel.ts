import type { FastifyInstance } from 'fastify';
import {
  CreateJobIntelPlaybookBodySchema,
  NhtsaVehicleProvider,
  VerifyJobIntelPlaybookBodySchema,
  classifySaeJ2012Dtc,
  type VehicleDataProvider,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';

export interface NhtsaComplaintRow {
  components?: string;
  summary?: string;
  crash?: boolean;
  fire?: boolean;
  odiNumber?: number;
}

export type NhtsaComplaintsFetcher = (ymm: {
  make: string;
  model: string;
  year: number;
}) => Promise<NhtsaComplaintRow[]>;

async function defaultFetchNhtsaComplaints(ymm: {
  make: string;
  model: string;
  year: number;
}): Promise<NhtsaComplaintRow[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    const url = `https://api.nhtsa.gov/complaints/complaintsByVehicle?make=${encodeURIComponent(
      ymm.make,
    )}&model=${encodeURIComponent(ymm.model)}&modelYear=${ymm.year}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: NhtsaComplaintRow[] };
    return Array.isArray(data.results) ? data.results : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

export function registerJobIntelRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  nhtsaProvider: VehicleDataProvider = new NhtsaVehicleProvider(),
  complaintsFetcher: NhtsaComplaintsFetcher = defaultFetchNhtsaComplaints,
): void {
  app.get('/v1/job-intel/lookup', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      year?: string;
      make?: string;
      model?: string;
      engine?: string;
      dtc?: string;
      q?: string;
      ro_id?: string;
    };

    const intel = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      let roYear: number | null = null;
      let roMake: string | null = null;
      let roModel: string | null = null;
      let roEngine: string | null = null;
      let roDtcs: string[] = [];

      if (query.ro_id) {
        const roRes = await client.query<{
          id: string;
          year: number | null;
          make: string | null;
          model: string | null;
          engine: string | null;
        }>(
          `SELECT ro.id, v.year, v.make, v.model, v.engine
           FROM repair_orders ro
           JOIN vehicles v ON v.id = ro.vehicle_id
           WHERE ro.id = $1`,
          [query.ro_id],
        );
        const ro = roRes.rows[0];
        if (!ro) {
          throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
        }
        roYear = ro.year;
        roMake = ro.make;
        roModel = ro.model;
        roEngine = ro.engine;

        const dtcRes = await client.query<{ code: string }>(
          `SELECT code FROM inspection_dtcs WHERE ro_id = $1 ORDER BY created_at ASC`,
          [query.ro_id],
        );
        roDtcs = dtcRes.rows.map((d) => d.code.toUpperCase());
      }

      const yearNum = query.year ? Number.parseInt(query.year, 10) : roYear;
      const year = yearNum && Number.isFinite(yearNum) ? yearNum : null;
      const make = query.make?.trim() || roMake;
      const model = query.model?.trim() || roModel;
      const engine = query.engine?.trim() || roEngine;
      const primaryDtc = query.dtc?.trim().toUpperCase() || roDtcs[0] || null;
      const dtcCodes = Array.from(
        new Set([...(primaryDtc ? [primaryDtc] : []), ...roDtcs]),
      );
      const q = (query.q ?? '').trim();

      const dtcClassifications = dtcCodes
        .map((c) => classifySaeJ2012Dtc(c))
        .filter((v): v is NonNullable<ReturnType<typeof classifySaeJ2012Dtc>> => v !== null);

      // Load candidate shop playbooks under RLS
      const pbRes = await client.query<{
        id: string;
        shop_id: string;
        make: string | null;
        model: string | null;
        year_from: number | null;
        year_to: number | null;
        engine_pattern: string | null;
        dtc_code: string | null;
        job_keyword: string;
        title: string;
        likely_causes_jsonb: unknown;
        pre_bid_gotchas: string[];
        companion_parts_jsonb: unknown;
        tech_steps_jsonb: unknown;
        typical_hours: string | null;
        source_type: string;
        attribution_text: string | null;
        verified_count: number;
        last_verified_at: string | null;
      }>('SELECT * FROM job_intel_playbooks');

      const scoredPlaybooks = pbRes.rows
        .map((pb) => {
          // Never match OEM-specific P1/P3/B1/C1/U1 playbooks across a different make
          if (
            pb.dtc_code &&
            /^[PBCU][13]/.test(pb.dtc_code) &&
            make &&
            pb.make &&
            pb.make.toLowerCase() !== make.toLowerCase()
          ) {
            return null;
          }

          let score = 0;
          if (pb.dtc_code && dtcCodes.includes(pb.dtc_code.toUpperCase())) {
            score += 100;
          } else if (
            pb.dtc_code &&
            pb.dtc_code.endsWith('X') &&
            dtcCodes.some((c) => c.startsWith(pb.dtc_code!.slice(0, 4)))
          ) {
            score += 80;
          }

          const makeMatch = Boolean(
            make && pb.make && pb.make.toLowerCase() === make.toLowerCase(),
          );
          const modelMatch = Boolean(
            model && pb.model && pb.model.toLowerCase() === model.toLowerCase(),
          );
          const yearMatch = Boolean(
            year &&
              (pb.year_from === null || year >= pb.year_from) &&
              (pb.year_to === null || year <= pb.year_to),
          );

          if (makeMatch && modelMatch && yearMatch) {
            score += 60;
          } else if (makeMatch) {
            score += 30;
          } else if (make && pb.make && !makeMatch && dtcCodes.length === 0 && !q) {
            return null;
          }

          if (q) {
            const qLower = q.toLowerCase();
            if (
              pb.job_keyword.toLowerCase().includes(qLower) ||
              pb.title.toLowerCase().includes(qLower)
            ) {
              score += 40;
            }
          }

          if (score === 0 && (dtcCodes.length > 0 || q || make)) {
            return null;
          }

          score += Math.min(20, (pb.verified_count ?? 0) * 2);

          return {
            ...pb,
            typical_hours: pb.typical_hours !== null ? Number(pb.typical_hours) : null,
            score,
            match_score: score,
          };
        })
        .filter((v): v is NonNullable<typeof v> => v !== null)
        .sort((a, b) => b.score - a.score || b.verified_count - a.verified_count)
        .slice(0, 12);

      // Historical Labor Time Learning from completed ROs & tech_time_entries
      const searchTokens = (q || primaryDtc || scoredPlaybooks[0]?.job_keyword || '')
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 2)
        .slice(0, 3);
      const tokenLike = searchTokens[0] ? `%${searchTokens[0]}%` : '%';

      async function queryHistoricalStats(ymmScoped: boolean) {
        const params: unknown[] = [tokenLike];
        let ymmWhere = '';
        if (ymmScoped && make && model) {
          params.push(make.toLowerCase(), model.toLowerCase());
          ymmWhere = `AND lower(COALESCE(v.make, '')) = $2 AND lower(COALESCE(v.model, '')) = $3`;
        }

        const res = await client.query<{
          sample_count: string;
          actual_p25_hours: string | null;
          actual_median_hours: string | null;
          actual_p75_hours: string | null;
          billed_median_hours: string | null;
        }>(
          `WITH job_samples AS (
             SELECT j.id AS job_id,
                    ROUND((SUM(tte.clocked_minutes) / 60.0)::numeric, 2) AS actual_hours,
                    COALESCE((
                      SELECT SUM(li.billed_hours)
                      FROM line_items li
                      WHERE li.job_id = j.id
                        AND li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')
                    ), 0) AS billed_hours
             FROM tech_time_entries tte
             JOIN jobs j ON j.id = tte.job_id
             JOIN repair_orders ro ON ro.id = j.ro_id
             JOIN vehicles v ON v.id = ro.vehicle_id
             WHERE tte.entry_kind = 'JOB_WORK'
               AND tte.ended_at IS NOT NULL
               AND tte.clocked_minutes BETWEEN 5 AND 1440
               AND ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')
               AND ($1 = '%' OR lower(j.title) LIKE $1 OR lower(COALESCE(j.customer_description, '')) LIKE $1)
               ${ymmWhere}
             GROUP BY j.id
           )
           SELECT count(*) AS sample_count,
                  percentile_cont(0.25) WITHIN GROUP (ORDER BY actual_hours)::numeric(10,2) AS actual_p25_hours,
                  percentile_cont(0.50) WITHIN GROUP (ORDER BY actual_hours)::numeric(10,2) AS actual_median_hours,
                  percentile_cont(0.75) WITHIN GROUP (ORDER BY actual_hours)::numeric(10,2) AS actual_p75_hours,
                  percentile_cont(0.50) WITHIN GROUP (ORDER BY billed_hours)::numeric(10,2) AS billed_median_hours
           FROM job_samples`,
          params,
        );
        return res.rows[0]!;
      }

      let scope: 'YMM' | 'SHOP_WIDE' = 'SHOP_WIDE';
      let histRow = make && model ? await queryHistoricalStats(true) : null;
      if (histRow && Number(histRow.sample_count) >= 3) {
        scope = 'YMM';
      } else {
        histRow = await queryHistoricalStats(false);
        scope = 'SHOP_WIDE';
      }

      const sampleCount = Number(histRow?.sample_count ?? '0');
      const actualP25 = histRow?.actual_p25_hours ? Number(histRow.actual_p25_hours) : null;
      const actualMedian = histRow?.actual_median_hours ? Number(histRow.actual_median_hours) : null;
      const actualP75 = histRow?.actual_p75_hours ? Number(histRow.actual_p75_hours) : null;
      const billedMedian = histRow?.billed_median_hours ? Number(histRow.billed_median_hours) : null;
      const confidence =
        sampleCount >= 5 ? ('VERIFIED' as const) : sampleCount >= 3 ? ('LOW' as const) : ('NONE' as const);
      const underbilledWarning =
        sampleCount >= 3 &&
        actualMedian !== null &&
        billedMedian !== null &&
        billedMedian > 0 &&
        actualMedian > billedMedian * 1.2;

      return {
        vehicle: { year, make, model, engine },
        dtc_classification: dtcClassifications[0] ?? null,
        dtc_classifications: dtcClassifications,
        playbooks: scoredPlaybooks,
        historical_labor: {
          matched_keyword: searchTokens[0] ?? null,
          scope,
          sample_count: sampleCount,
          confidence,
          actual_p25_hours: actualP25,
          actual_median_hours: actualMedian,
          actual_p75_hours: actualP75,
          billed_median_hours: billedMedian,
          underbilled_warning: underbilledWarning,
        },
      };
    });

    // NHTSA Public-Domain Signals (Recalls + TSBs + Complaint Clusters) outside DB transaction
    let recalls: unknown[] = [];
    let tsbs: unknown[] = [];
    let complaintClusters: Array<{
      component: string;
      count: number;
      crash_count: number;
      fire_count: number;
      sample_summaries: string[];
    }> = [];
    let nhtsaDegraded = false;

    if (intel.vehicle.make && intel.vehicle.model && intel.vehicle.year) {
      const ymm = {
        make: intel.vehicle.make,
        model: intel.vehicle.model,
        year: intel.vehicle.year,
      };
      try {
        const [alertsRes, complaints] = await Promise.all([
          nhtsaProvider.getSafetyAlerts(ymm),
          complaintsFetcher(ymm),
        ]);
        recalls = alertsRes.recalls;
        tsbs = alertsRes.tsbSummaries;
        nhtsaDegraded = Boolean(alertsRes.degraded);

        const clusterMap = new Map<
          string,
          { count: number; crash_count: number; fire_count: number; summaries: string[] }
        >();
        for (const c of complaints) {
          const component = (c.components || 'GENERAL').trim() || 'GENERAL';
          const prev = clusterMap.get(component) ?? {
            count: 0,
            crash_count: 0,
            fire_count: 0,
            summaries: [],
          };
          prev.count += 1;
          if (c.crash) prev.crash_count += 1;
          if (c.fire) prev.fire_count += 1;
          if (c.summary && prev.summaries.length < 2) {
            prev.summaries.push(c.summary.slice(0, 220));
          }
          clusterMap.set(component, prev);
        }

        complaintClusters = Array.from(clusterMap.entries())
          .map(([component, stats]) => ({
            component,
            count: stats.count,
            crash_count: stats.crash_count,
            fire_count: stats.fire_count,
            sample_summaries: stats.summaries,
          }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 8);
      } catch {
        nhtsaDegraded = true;
      }
    }

    const nhtsaPayload = {
      degraded: nhtsaDegraded,
      recalls,
      tsbs,
      complaint_clusters: complaintClusters,
    };

    return reply.send({
      ...intel,
      nhtsa_signals: nhtsaPayload,
      nhtsa: nhtsaPayload,
    });
  });

  app.get('/v1/job-intel/playbooks', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      make?: string;
      dtc?: string;
      q?: string;
      source_type?: string;
    };

    const playbooks = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];

      if (query.make?.trim()) {
        params.push(query.make.trim().toLowerCase());
        clauses.push(`lower(COALESCE(make, '')) = $${params.length}`);
      }
      if (query.dtc?.trim()) {
        params.push(query.dtc.trim().toUpperCase());
        clauses.push(`dtc_code = $${params.length}`);
      }
      if (query.source_type?.trim()) {
        params.push(query.source_type.trim());
        clauses.push(`source_type = $${params.length}`);
      }
      if (query.q?.trim()) {
        params.push(`%${query.q.trim()}%`);
        clauses.push(`(job_keyword ILIKE $${params.length} OR title ILIKE $${params.length})`);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await client.query(
        `SELECT * FROM job_intel_playbooks ${whereSql} ORDER BY verified_count DESC, updated_at DESC LIMIT 100`,
        params,
      );
      return res.rows.map((r) => ({
        ...r,
        typical_hours: r.typical_hours !== null ? Number(r.typical_hours) : null,
      }));
    });

    return reply.send({ playbooks });
  });

  app.post('/v1/job-intel/playbooks', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const parsed = CreateJobIntelPlaybookBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      if (firstIssue?.path.includes('attribution_text')) {
        throw new ApiError(400, 'ATTRIBUTION_REQUIRED', firstIssue.message);
      }
      if (firstIssue?.path.includes('make')) {
        throw new ApiError(400, 'MAKE_REQUIRED_FOR_OEM_DTC', firstIssue.message);
      }
      throw new ApiError(400, 'VALIDATION_ERROR', firstIssue?.message ?? 'Invalid playbook input', {
        issues: parsed.error.issues,
      });
    }
    const body = parsed.data;

    const playbook = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const ins = await client.query(
        `INSERT INTO job_intel_playbooks (
           shop_id, make, model, year_from, year_to, engine_pattern, dtc_code,
           job_keyword, title, likely_causes_jsonb, pre_bid_gotchas,
           companion_parts_jsonb, tech_steps_jsonb, typical_hours,
           source_type, attribution_text, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10::jsonb, $11::text[],
           $12::jsonb, $13::jsonb, $14,
           $15, $16, $17
         )
         RETURNING *`,
        [
          session.shopId,
          body.make ?? null,
          body.model ?? null,
          body.year_from ?? null,
          body.year_to ?? null,
          body.engine_pattern ?? null,
          body.dtc_code ?? null,
          body.job_keyword,
          body.title,
          JSON.stringify(body.likely_causes_jsonb),
          body.pre_bid_gotchas,
          JSON.stringify(body.companion_parts_jsonb),
          JSON.stringify(body.tech_steps_jsonb),
          body.typical_hours !== null && body.typical_hours !== undefined
            ? body.typical_hours.toFixed(2)
            : null,
          body.source_type,
          body.attribution_text ?? null,
          session.userId,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'job_intel_playbook',
        entityId: ins.rows[0]!.id as string,
        action: 'CREATE_JOB_INTEL_PLAYBOOK',
        after: {
          title: body.title,
          dtc_code: body.dtc_code ?? null,
          source_type: body.source_type,
        },
        ipAddress: request.ip,
      });

      return {
        ...ins.rows[0]!,
        typical_hours:
          ins.rows[0]!.typical_hours !== null ? Number(ins.rows[0]!.typical_hours) : null,
      };
    });

    return reply.code(201).send({ playbook });
  });

  app.post('/v1/job-intel/playbooks/:id/verify', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = VerifyJobIntelPlaybookBodySchema.parse(request.body ?? {});

    const playbook = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{
        id: string;
        pre_bid_gotchas: string[];
        typical_hours: string | null;
        verified_count: number;
      }>('SELECT id, pre_bid_gotchas, typical_hours, verified_count FROM job_intel_playbooks WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'PLAYBOOK_NOT_FOUND', 'Job intel playbook not found');
      }

      const gotchas = [...(existing.pre_bid_gotchas ?? [])];
      if (body.add_gotcha && !gotchas.some((g) => g.toLowerCase() === body.add_gotcha!.toLowerCase())) {
        gotchas.push(body.add_gotcha);
      }

      const nextHours =
        body.confirmed_hours !== undefined && body.confirmed_hours !== null
          ? body.confirmed_hours.toFixed(2)
          : existing.typical_hours;

      const upd = await client.query(
        `UPDATE job_intel_playbooks
         SET verified_count = verified_count + 1,
             last_verified_at = now(),
             last_verified_by_user_id = $1,
             typical_hours = $2,
             pre_bid_gotchas = $3::text[],
             updated_at = now()
         WHERE id = $4
         RETURNING *`,
        [session.userId, nextHours, gotchas, id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'job_intel_playbook',
        entityId: id,
        action: 'VERIFY_JOB_INTEL_PLAYBOOK',
        after: {
          verified_count: upd.rows[0]!.verified_count,
          confirmed_hours: nextHours,
          added_gotcha: body.add_gotcha ?? null,
        },
        ipAddress: request.ip,
      });

      return {
        ...upd.rows[0]!,
        typical_hours:
          upd.rows[0]!.typical_hours !== null ? Number(upd.rows[0]!.typical_hours) : null,
      };
    });

    return reply.send({ playbook });
  });
}
