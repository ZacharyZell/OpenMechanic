import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApplyEcuVinBodySchema,
  assertReadOnlyObdCommand,
  CreateObdScanBodySchema,
  Elm327ReadOnlyViolationError,
  ExternalDeepLinkLauncher,
  MAX_ELM327_RAW_SUMMARY_CHARS,
  NhtsaVehicleProvider,
  normalizeVin,
  ObdReadinessSummarySchema,
  parseElm327RawResponse,
  PlateToVinBodySchema,
  UuidSchema,
  validateVinCheckDigit,
  type ApplyEcuVinResponse,
  type CreateObdScanResponse,
  type DtcSeverity,
  type DtcStatus,
  type DtcSystem,
  type ListObdScansResponse,
  type ObdScanDiff,
  type ObdScanMatchedDtc,
  type ObdScanSessionDto,
  type PlateToVinResponse,
  type VinMatchStatus,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import {
  lookupPlateWithCommercialProvider,
  lookupPlateWithSandbox,
  normalizeLicensePlate,
  normalizeStateCode,
  type PlateDnsLookupFn,
} from '../plate-service.js';
import { describeGenericDtc } from './dvi-media.js';
import { loadDecryptedIntegrationCredentials } from './integrations.js';

export interface ObdScanRouteOptions {
  nhtsaProvider?: NhtsaVehicleProvider;
  plateFetchFn?: typeof fetch;
  plateDnsLookupFn?: PlateDnsLookupFn;
}

const deepLinkLauncher = new ExternalDeepLinkLauncher();

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? '');
}

function toNumOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function computeOdometerForVehicle(
  odometerKm: number | null,
  odometerUnit: string | null | undefined,
): number | null {
  if (odometerKm === null || !Number.isFinite(odometerKm) || odometerKm < 0) return null;
  if (String(odometerUnit ?? 'MI').toUpperCase() === 'KM') {
    return Math.round(odometerKm);
  }
  return Math.round((odometerKm * 621371) / 1000000);
}

function computeVinMatchStatus(
  ecuVin: string | null,
  vehicleVin: string | null,
): VinMatchStatus {
  if (!ecuVin) return 'NOT_AVAILABLE';
  if (!vehicleVin) return 'VEHICLE_VIN_MISSING';
  return normalizeVin(ecuVin) === normalizeVin(vehicleVin) ? 'MATCH' : 'MISMATCH';
}

function parseReadinessJsonb(raw: unknown): ObdScanSessionDto['readiness'] {
  if (!raw || typeof raw !== 'object') return null;
  const res = ObdReadinessSummarySchema.safeParse(raw);
  return res.success ? res.data : null;
}

function mapScanRowToDto(row: Record<string, unknown>): ObdScanSessionDto {
  const dtcsRaw = Array.isArray(row['dtcs_jsonb'])
    ? (row['dtcs_jsonb'] as ObdScanSessionDto['dtcs'])
    : [];
  const freezeFrameRaw =
    row['freeze_frame_jsonb'] && typeof row['freeze_frame_jsonb'] === 'object'
      ? (row['freeze_frame_jsonb'] as Record<string, unknown>)
      : {};

  return {
    id: String(row['id']),
    shop_id: String(row['shop_id']),
    ro_id: String(row['ro_id']),
    inspection_id: String(row['inspection_id']),
    vehicle_id: String(row['vehicle_id']),
    scanned_by_user_id: row['scanned_by_user_id'] ? String(row['scanned_by_user_id']) : null,
    scan_phase: row['scan_phase'] as ObdScanSessionDto['scan_phase'],
    transport_type: row['transport_type'] as ObdScanSessionDto['transport_type'],
    adapter_name: row['adapter_name'] ? String(row['adapter_name']) : null,
    protocol_name: row['protocol_name'] ? String(row['protocol_name']) : null,
    ecu_vin: row['ecu_vin'] ? String(row['ecu_vin']) : null,
    vin_match_status: row['vin_match_status'] as VinMatchStatus,
    battery_voltage_mv: toNumOrNull(row['battery_voltage_mv']),
    odometer_km: toNumOrNull(row['odometer_km']),
    mil_on: Boolean(row['mil_on']),
    confirmed_dtc_count: Number(row['confirmed_dtc_count'] ?? 0),
    readiness: parseReadinessJsonb(row['readiness_jsonb']),
    freeze_frame: freezeFrameRaw,
    dtcs: dtcsRaw,
    raw_summary_text: row['raw_summary_text'] ? String(row['raw_summary_text']) : null,
    created_at: toIso(row['created_at']),
  };
}

function buildPreVsPostDiff(
  priorScanRows: Array<Record<string, unknown>>,
  currentScan: ObdScanSessionDto,
): ObdScanDiff | null {
  if (priorScanRows.length === 0) return null;
  const baselineRow =
    priorScanRows.find((r) => r['scan_phase'] === 'PRE_SCAN') ?? priorScanRows[0]!;
  const baseline = mapScanRowToDto(baselineRow);

  const baselineCodes = new Set(baseline.dtcs.map((d) => d.code.toUpperCase()));
  const currentCodes = new Set(currentScan.dtcs.map((d) => d.code.toUpperCase()));

  const resolved_codes: string[] = [];
  const remaining_codes: string[] = [];
  const new_codes: string[] = [];

  for (const code of baselineCodes) {
    if (currentCodes.has(code)) {
      remaining_codes.push(code);
    } else {
      resolved_codes.push(code);
    }
  }
  for (const code of currentCodes) {
    if (!baselineCodes.has(code)) {
      new_codes.push(code);
    }
  }

  return {
    baseline_scan_id: baseline.id,
    resolved_codes,
    remaining_codes,
    new_codes,
  };
}

function extractFreezeFrameNote(ff: Record<string, unknown>): string | null {
  if (typeof ff['summary_note'] === 'string' && ff['summary_note'].trim()) {
    return ff['summary_note'].trim();
  }
  const entries = Object.entries(ff).filter(([, v]) => v !== null && v !== undefined && v !== '');
  if (entries.length === 0) return null;
  return entries.map(([k, v]) => `${k}: ${String(v)}`).join(' | ');
}

interface VehicleMatchMeta {
  vin: string | null;
  year: number | null;
  make: string | null;
  model: string | null;
  engine: string | null;
}

interface MatchedDtcCandidate {
  code: string;
  system: DtcSystem;
  severity: DtcSeverity;
  status: DtcStatus;
  description: string;
  freeze_frame_note: string | null;
}

async function buildMatchedDtcsForVehicle(
  client: import('pg').PoolClient,
  vehicle: VehicleMatchMeta,
  candidates: MatchedDtcCandidate[],
  roId: string,
): Promise<ObdScanMatchedDtc[]> {
  if (candidates.length === 0) return [];
  const uniqueCodes = [...new Set(candidates.map((c) => c.code.toUpperCase()))];

  const treesRes = await client.query<Record<string, unknown>>(
    `SELECT id, dtc_code, title, source_type, make, model, shop_id
     FROM dtc_diagnostic_trees
     WHERE is_active = true
       AND upper(dtc_code) = ANY($1::text[])
       AND (make IS NULL OR $2::text IS NULL OR lower(make) = lower($2))
       AND (model IS NULL OR $3::text IS NULL OR lower(model) = lower($3))
     ORDER BY
       CASE WHEN shop_id IS NOT NULL THEN 0 ELSE 1 END,
       CASE WHEN make IS NOT NULL AND model IS NOT NULL THEN 0 ELSE 1 END,
       created_at DESC`,
    [uniqueCodes, vehicle.make, vehicle.model],
  );

  const fixesRes = await client.query<Record<string, unknown>>(
    `SELECT id, dtc_code, make, model, fix_title, median_labor_hours, success_count
     FROM confirmed_fixes
     WHERE upper(dtc_code) = ANY($1::text[])
     ORDER BY
       CASE
         WHEN ($2::text IS NOT NULL AND lower(make) = lower($2))
          AND ($3::text IS NOT NULL AND lower(model) = lower($3)) THEN 0
         WHEN ($2::text IS NOT NULL AND lower(make) = lower($2)) THEN 1
         ELSE 2
       END,
       success_count DESC,
       last_confirmed_at DESC`,
    [uniqueCodes, vehicle.make, vehicle.model],
  );

  return candidates.map((c) => {
    const upperCode = c.code.toUpperCase();
    const treeRow = treesRes.rows.find(
      (t) => String(t['dtc_code']).toUpperCase() === upperCode,
    );
    const fixesForCode = fixesRes.rows.filter(
      (f) => String(f['dtc_code']).toUpperCase() === upperCode,
    );
    const topFixRow = fixesForCode[0];

    let alldataUrl = `https://my.alldata.com/repair/#/search?dtc=${encodeURIComponent(upperCode)}`;
    try {
      alldataUrl = deepLinkLauncher.buildLink(
        'ALLDATA',
        {
          vin: vehicle.vin ?? undefined,
          year: vehicle.year ?? undefined,
          make: vehicle.make ?? undefined,
          model: vehicle.model ?? undefined,
          engine: vehicle.engine ?? undefined,
        },
        upperCode,
      ).url;
    } catch {
      // Fallback search link already prepared
    }

    return {
      code: upperCode,
      system: c.system,
      severity: c.severity,
      status: c.status,
      description: c.description,
      freeze_frame_note: c.freeze_frame_note,
      matched_tree: treeRow
        ? {
            id: String(treeRow['id']),
            title: String(treeRow['title']),
            source_type: String(treeRow['source_type']),
          }
        : null,
      confirmed_fixes_count: fixesForCode.length,
      top_confirmed_fix: topFixRow
        ? {
            id: String(topFixRow['id']),
            fix_title: String(topFixRow['fix_title']),
            median_labor_hours: Number(topFixRow['median_labor_hours'] ?? 0),
            success_count: Number(topFixRow['success_count'] ?? 1),
          }
        : null,
      repair_info_url: `/counter/repair-info?ro_id=${encodeURIComponent(roId)}&dtc=${encodeURIComponent(upperCode)}&tab=fixes`,
      alldata_url: alldataUrl,
    };
  });
}

export function registerObdScanRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  options: ObdScanRouteOptions = {},
): void {
  const nhtsaProvider = options.nhtsaProvider ?? new NhtsaVehicleProvider({ timeoutMs: 2500 });

  app.post('/v1/inspections/:inspectionId/obd-scans', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { inspectionId } = z.object({ inspectionId: UuidSchema }).parse(request.params);
    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    let body: z.infer<typeof CreateObdScanBodySchema>;
    try {
      if (Array.isArray(rawBody['commands_executed'])) {
        for (const cmd of rawBody['commands_executed']) {
          if (typeof cmd === 'string') {
            assertReadOnlyObdCommand(cmd);
          }
        }
      }
      if (
        rawBody['raw_frames'] &&
        typeof rawBody['raw_frames'] === 'object' &&
        !Array.isArray(rawBody['raw_frames'])
      ) {
        const rf = rawBody['raw_frames'] as Record<string, unknown>;
        if (typeof rf['rawTranscript'] === 'string') {
          parseElm327RawResponse(rf['rawTranscript']);
        }
        if (rf['freezeFrame'] && typeof rf['freezeFrame'] === 'object') {
          for (const key of Object.keys(rf['freezeFrame'] as Record<string, unknown>)) {
            assertReadOnlyObdCommand(key);
          }
        }
      }
      body = CreateObdScanBodySchema.parse(rawBody);
    } catch (err) {
      if (err instanceof Elm327ReadOnlyViolationError) {
        throw new ApiError(400, 'COMMAND_FORBIDDEN_READ_ONLY', err.message);
      }
      if (
        err instanceof z.ZodError &&
        err.issues.some(
          (i) =>
            i.message.includes('COMMAND_FORBIDDEN_READ_ONLY') ||
            i.message.toLowerCase().includes('read-only'),
        )
      ) {
        throw new ApiError(
          400,
          'COMMAND_FORBIDDEN_READ_ONLY',
          err.issues[0]?.message ?? 'Write/clear OBD command forbidden in read-only mode',
        );
      }
      throw err;
    }

    let parsedScan: ReturnType<typeof parseElm327RawResponse> | null = null;
    try {
      for (const cmd of body.commands_executed ?? []) {
        assertReadOnlyObdCommand(cmd);
      }
      if (body.raw_frames) {
        parsedScan = parseElm327RawResponse(body.raw_frames);
      } else if (body.raw_summary_text) {
        // Scan raw transcript text for Mode 04 / unsafe write commands even in MANUAL_PASTE
        const maybeTranscript = body.raw_summary_text;
        if (/(?:^|\n)\s*>?\s*(?:04|AT|ST)/im.test(maybeTranscript)) {
          parseElm327RawResponse(maybeTranscript);
        }
      }
    } catch (err) {
      if (err instanceof Elm327ReadOnlyViolationError) {
        throw new ApiError(400, 'COMMAND_FORBIDDEN_READ_ONLY', err.message);
      }
      throw err;
    }

    const rawVin = body.ecu_vin ?? parsedScan?.ecu_vin ?? null;
    const ecuVinNormalized =
      rawVin && rawVin.trim().length === 17
        ? normalizeVin(rawVin)
        : rawVin
          ? rawVin.trim().toUpperCase().slice(0, 17)
          : null;

    const protocolName = body.protocol_name ?? parsedScan?.protocol_name ?? null;
    const batteryVoltageMv = body.battery_voltage_mv ?? parsedScan?.battery_voltage_mv ?? null;
    const odometerKm = body.odometer_km ?? parsedScan?.odometer_km ?? null;
    const readiness = body.readiness ?? parsedScan?.readiness ?? null;
    const freezeFrameObj = (body.freeze_frame ?? parsedScan?.freeze_frame ?? {}) as Record<
      string,
      unknown
    >;
    const freezeFrameNote = extractFreezeFrameNote(freezeFrameObj);

    // Combine parsed DTCs and any explicit DTCs, deduplicated by code:status
    const combinedDtcsMap = new Map<string, ObdScanSessionDto['dtcs'][number]>();
    for (const d of parsedScan?.dtcs ?? []) {
      combinedDtcsMap.set(`${d.code}:${d.status}`, d);
    }
    for (const d of body.dtcs ?? []) {
      combinedDtcsMap.set(`${d.code}:${d.status}`, d);
    }
    const mergedDtcs = [...combinedDtcsMap.values()];

    const milOn = readiness?.mil_on ?? mergedDtcs.some((d) => d.status === 'ACTIVE');
    const confirmedDtcCount =
      readiness?.confirmed_dtc_count ??
      mergedDtcs.filter((d) => d.status === 'ACTIVE').length;

    const rawSummaryClipped =
      (parsedScan?.raw_summary_text || body.raw_summary_text || '')
        .slice(0, MAX_ELM327_RAW_SUMMARY_CHARS)
        .trim() || null;

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const insRes = await client.query<{
        id: string;
        ro_id: string;
        vehicle_id: string;
        measurements_jsonb: Record<string, unknown> | null;
      }>(
        `SELECT id, ro_id, vehicle_id, measurements_jsonb
         FROM inspections
         WHERE id = $1
         FOR UPDATE`,
        [inspectionId],
      );
      const ins = insRes.rows[0];
      if (!ins) {
        throw new ApiError(404, 'INSPECTION_NOT_FOUND', 'Inspection not found');
      }

      const vehRes = await client.query<{
        id: string;
        vin: string | null;
        year: number | null;
        make: string | null;
        model: string | null;
        engine: string | null;
        odometer_last: number | null;
        odometer_unit: string | null;
      }>(
        `SELECT id, vin, year, make, model, engine, odometer_last, odometer_unit
         FROM vehicles
         WHERE id = $1
         FOR UPDATE`,
        [ins.vehicle_id],
      );
      const vehicle = vehRes.rows[0];
      if (!vehicle) {
        throw new ApiError(404, 'VEHICLE_NOT_FOUND', 'Vehicle not found');
      }

      const priorScansRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM obd_scan_sessions
         WHERE inspection_id = $1
         ORDER BY created_at ASC`,
        [inspectionId],
      );

      const vinMatchStatus = computeVinMatchStatus(ecuVinNormalized, vehicle.vin);

      const insertScanRes = await client.query<Record<string, unknown>>(
        `INSERT INTO obd_scan_sessions (
           shop_id, ro_id, inspection_id, vehicle_id, scanned_by_user_id,
           scan_phase, transport_type, adapter_name, protocol_name,
           ecu_vin, vin_match_status, battery_voltage_mv, odometer_km,
           mil_on, confirmed_dtc_count, readiness_jsonb, freeze_frame_jsonb,
           dtcs_jsonb, raw_summary_text
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           $10, $11, $12, $13,
           $14, $15, $16::jsonb, $17::jsonb,
           $18::jsonb, $19
         ) RETURNING *`,
        [
          session.shopId,
          ins.ro_id,
          ins.id,
          ins.vehicle_id,
          session.userId,
          body.scan_phase,
          body.transport_type,
          body.adapter_name ?? null,
          protocolName,
          ecuVinNormalized,
          vinMatchStatus,
          batteryVoltageMv,
          odometerKm,
          milOn,
          confirmedDtcCount,
          JSON.stringify(readiness ?? {}),
          JSON.stringify(freezeFrameObj),
          JSON.stringify(mergedDtcs),
          rawSummaryClipped,
        ],
      );
      const scanDto = mapScanRowToDto(insertScanRes.rows[0]!);

      // Mode 01 PID A6 odometer sync honoring vehicle.odometer_unit ('MI' vs 'KM')
      const convertedOdometer = computeOdometerForVehicle(odometerKm, vehicle.odometer_unit);
      let updatedOdometerLast = vehicle.odometer_last;
      if (
        convertedOdometer !== null &&
        (vehicle.odometer_last === null || convertedOdometer >= vehicle.odometer_last)
      ) {
        await client.query(
          `UPDATE vehicles
           SET odometer_last = $1, version = version + 1, updated_at = now()
           WHERE id = $2`,
          [convertedOdometer, vehicle.id],
        );
        await client.query(
          `UPDATE repair_orders
           SET odometer_in = COALESCE(odometer_in, $1), updated_at = now()
           WHERE id = $2`,
          [convertedOdometer, ins.ro_id],
        );
        updatedOdometerLast = convertedOdometer;
      }

      // Sync battery voltage into inspections.measurements_jsonb.battery.voltage (in Volts)
      if (batteryVoltageMv !== null) {
        const currentMeasurements =
          ins.measurements_jsonb && typeof ins.measurements_jsonb === 'object'
            ? { ...ins.measurements_jsonb }
            : {};
        const currentBattery =
          currentMeasurements['battery'] && typeof currentMeasurements['battery'] === 'object'
            ? { ...(currentMeasurements['battery'] as Record<string, unknown>) }
            : {};
        currentBattery['voltage'] = Math.round(batteryVoltageMv / 10) / 100;
        currentMeasurements['battery'] = currentBattery;
        await client.query(
          `UPDATE inspections
           SET measurements_jsonb = $1::jsonb, updated_at = now()
           WHERE id = $2`,
          [JSON.stringify(currentMeasurements), ins.id],
        );
      }

      // Upsert DTCs into inspection_dtcs (ACTIVE, PENDING, PERMANENT)
      const toolLabel = body.adapter_name
        ? `${body.transport_type}: ${body.adapter_name}`
        : body.transport_type;

      const matchedCandidates: MatchedDtcCandidate[] = [];
      for (const dtc of mergedDtcs) {
        const generic = describeGenericDtc(dtc.code);
        const dtcDescription = generic.description;
        await client.query(
          `INSERT INTO inspection_dtcs (
             shop_id, inspection_id, ro_id, vehicle_id, code, system,
             severity, status, description, freeze_frame_note, freeze_frame_jsonb,
             scan_tool_source, last_scan_session_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13)
           ON CONFLICT (shop_id, inspection_id, code, status) DO UPDATE SET
             severity = EXCLUDED.severity,
             description = EXCLUDED.description,
             freeze_frame_note = COALESCE(EXCLUDED.freeze_frame_note, inspection_dtcs.freeze_frame_note),
             freeze_frame_jsonb = COALESCE(EXCLUDED.freeze_frame_jsonb, inspection_dtcs.freeze_frame_jsonb),
             scan_tool_source = EXCLUDED.scan_tool_source,
             last_scan_session_id = EXCLUDED.last_scan_session_id,
             updated_at = now()`,
          [
            session.shopId,
            ins.id,
            ins.ro_id,
            ins.vehicle_id,
            dtc.code,
            dtc.system ?? generic.system,
            dtc.severity ?? generic.severity,
            dtc.status,
            dtcDescription,
            freezeFrameNote,
            JSON.stringify(freezeFrameObj),
            toolLabel,
            scanDto.id,
          ],
        );

        matchedCandidates.push({
          code: dtc.code,
          system: (dtc.system ?? generic.system) as DtcSystem,
          severity: (dtc.severity ?? generic.severity) as DtcSeverity,
          status: dtc.status,
          description: dtcDescription,
          freeze_frame_note: freezeFrameNote,
        });
      }

      if (body.scan_phase === 'POST_SCAN' && body.mark_missing_active_cleared) {
        const currentActiveCodes = new Set(
          mergedDtcs.filter((d) => d.status === 'ACTIVE').map((d) => d.code.toUpperCase()),
        );
        const existingActiveRes = await client.query<{ id: string; code: string }>(
          `SELECT id, code FROM inspection_dtcs
           WHERE inspection_id = $1 AND status = 'ACTIVE'`,
          [ins.id],
        );
        for (const row of existingActiveRes.rows) {
          if (currentActiveCodes.has(row.code.toUpperCase())) continue;
          const existingClearedRes = await client.query<{ id: string }>(
            `SELECT id FROM inspection_dtcs
             WHERE inspection_id = $1 AND code = $2 AND status = 'CLEARED'`,
            [ins.id, row.code],
          );
          if (existingClearedRes.rows[0]) {
            await client.query(
              `UPDATE inspection_dtcs
               SET last_scan_session_id = $1, updated_at = now()
               WHERE id = $2`,
              [scanDto.id, existingClearedRes.rows[0].id],
            );
            await client.query('DELETE FROM inspection_dtcs WHERE id = $1', [row.id]);
          } else {
            await client.query(
              `UPDATE inspection_dtcs
               SET status = 'CLEARED', last_scan_session_id = $1, updated_at = now()
               WHERE id = $2`,
              [scanDto.id, row.id],
            );
          }
        }
      }

      const matchedDtcs = await buildMatchedDtcsForVehicle(
        client,
        vehicle,
        matchedCandidates,
        ins.ro_id,
      );
      const preVsPostDiff = buildPreVsPostDiff(priorScansRes.rows, scanDto);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'obd_scan_session',
        entityId: scanDto.id,
        action: 'CREATE_OBD_SCAN_SESSION',
        after: {
          inspection_id: ins.id,
          ro_id: ins.ro_id,
          scan_phase: scanDto.scan_phase,
          transport_type: scanDto.transport_type,
          ecu_vin: scanDto.ecu_vin,
          vin_match_status: scanDto.vin_match_status,
          dtc_count: scanDto.dtcs.length,
          odometer_km: scanDto.odometer_km,
          odometer_applied: updatedOdometerLast,
          battery_voltage_mv: scanDto.battery_voltage_mv,
        },
        ipAddress: request.ip,
      });

      return {
        roId: ins.ro_id,
        vehicleVin: vehicle.vin,
        scan: scanDto,
        matched_dtcs: matchedDtcs,
        pre_vs_post_diff: preVsPostDiff,
      };
    });

    ctx.events.publish(session.shopId, 'dvi.obd_scanned', {
      inspectionId,
      roId: out.roId,
      scanId: out.scan.id,
      scanPhase: out.scan.scan_phase,
      vinMatchStatus: out.scan.vin_match_status,
      dtcCount: out.scan.dtcs.length,
    });
    ctx.events.publish(session.shopId, 'dvi.updated', {
      inspectionId,
      roId: out.roId,
      action: 'OBD_SCAN',
    });

    const response: CreateObdScanResponse = {
      scan: out.scan,
      matched_dtcs: out.matched_dtcs,
      pre_vs_post_diff: out.pre_vs_post_diff,
      vehicle_vin: out.vehicleVin,
    };
    return reply.status(201).send(response);
  });

  app.get('/v1/inspections/:inspectionId/obd-scans', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { inspectionId } = z.object({ inspectionId: UuidSchema }).parse(request.params);

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const insRes = await client.query<{ id: string; ro_id: string; vehicle_id: string }>(
        'SELECT id, ro_id, vehicle_id FROM inspections WHERE id = $1',
        [inspectionId],
      );
      const ins = insRes.rows[0];
      if (!ins) {
        throw new ApiError(404, 'INSPECTION_NOT_FOUND', 'Inspection not found');
      }

      const vehRes = await client.query<{
        vin: string | null;
        year: number | null;
        make: string | null;
        model: string | null;
        engine: string | null;
      }>('SELECT vin, year, make, model, engine FROM vehicles WHERE id = $1', [ins.vehicle_id]);
      const vehicle = vehRes.rows[0] ?? {
        vin: null,
        year: null,
        make: null,
        model: null,
        engine: null,
      };

      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM obd_scan_sessions
         WHERE inspection_id = $1
         ORDER BY created_at DESC`,
        [inspectionId],
      );
      const scans = res.rows.map(mapScanRowToDto);
      const ascRows = [...res.rows].reverse();
      const latest = scans[0] ?? null;
      const diff =
        latest && ascRows.length > 1
          ? buildPreVsPostDiff(ascRows.slice(0, -1), latest)
          : null;

      const dtcRowsRes = await client.query<Record<string, unknown>>(
        `SELECT code, system, severity, status, description, freeze_frame_note
         FROM inspection_dtcs
         WHERE inspection_id = $1
         ORDER BY created_at ASC`,
        [inspectionId],
      );
      const matchedDtcs = await buildMatchedDtcsForVehicle(
        client,
        vehicle,
        dtcRowsRes.rows.map((r) => ({
          code: String(r['code']),
          system: r['system'] as DtcSystem,
          severity: r['severity'] as DtcSeverity,
          status: r['status'] as DtcStatus,
          description: String(r['description']),
          freeze_frame_note: r['freeze_frame_note'] ? String(r['freeze_frame_note']) : null,
        })),
        ins.ro_id,
      );

      return {
        ro_id: ins.ro_id,
        inspection_id: ins.id,
        vehicle_vin: vehicle.vin,
        scans,
        matched_dtcs: matchedDtcs,
        pre_vs_post_diff: diff,
      };
    });

    const response: ListObdScansResponse = data;
    return reply.send(response);
  });

  app.post(
    '/v1/inspections/:inspectionId/obd-scans/:scanId/apply-ecu-vin',
    async (request, reply) => {
      const session = requireAuth(request, ctx.config);
      const { inspectionId, scanId } = z
        .object({ inspectionId: UuidSchema, scanId: UuidSchema })
        .parse(request.params);
      const body = ApplyEcuVinBodySchema.parse(request.body ?? {});

      // Phase 1: precheck scan and vehicle VIN outside NHTSA decode
      const precheck = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
        const scanRes = await client.query<{
          id: string;
          inspection_id: string;
          ro_id: string;
          vehicle_id: string;
          ecu_vin: string | null;
        }>(
          `SELECT id, inspection_id, ro_id, vehicle_id, ecu_vin
           FROM obd_scan_sessions
           WHERE id = $1 AND inspection_id = $2`,
          [scanId, inspectionId],
        );
        const scan = scanRes.rows[0];
        if (!scan) {
          throw new ApiError(404, 'OBD_SCAN_NOT_FOUND', 'OBD scan session not found');
        }
        if (!scan.ecu_vin || normalizeVin(scan.ecu_vin).length !== 17) {
          throw new ApiError(
            400,
            'ECU_VIN_MISSING',
            'OBD scan session does not contain a valid 17-character ECU VIN',
          );
        }

        const vehRes = await client.query<{ vin: string | null }>(
          'SELECT vin FROM vehicles WHERE id = $1',
          [scan.vehicle_id],
        );
        const currentVin = vehRes.rows[0]?.vin ?? null;
        const ecuNorm = normalizeVin(scan.ecu_vin);
        if (currentVin && normalizeVin(currentVin) !== ecuNorm && !body.force_overwrite) {
          throw new ApiError(
            409,
            'VIN_OVERWRITE_CONFIRMATION_REQUIRED',
            'Vehicle already has a different VIN; set force_overwrite=true to replace it with ECU VIN',
          );
        }
        return scan;
      });

      const ecuVin = normalizeVin(precheck.ecu_vin!);
      const checkDigitValid = validateVinCheckDigit(ecuVin);

      // Phase 2: external NHTSA decode outside PG lock
      let decoded: Awaited<ReturnType<NhtsaVehicleProvider['decodeVin']>> | null = null;
      try {
        decoded = await nhtsaProvider.decodeVin(ecuVin);
      } catch {
        decoded = null;
      }

      // Phase 3: atomic vehicle update + audit log
      const updatedVehicle = await runTenantTx(
        ctx,
        session.shopId,
        session.userId,
        async (client) => {
          const vehRes = await client.query<Record<string, unknown>>(
            `SELECT * FROM vehicles WHERE id = $1 FOR UPDATE`,
            [precheck.vehicle_id],
          );
          const beforeVehicle = vehRes.rows[0];
          if (!beforeVehicle) {
            throw new ApiError(404, 'VEHICLE_NOT_FOUND', 'Vehicle not found');
          }

          const existingVin = beforeVehicle['vin'] ? String(beforeVehicle['vin']) : null;
          if (existingVin && normalizeVin(existingVin) !== ecuVin && !body.force_overwrite) {
            throw new ApiError(
              409,
              'VIN_OVERWRITE_CONFIRMATION_REQUIRED',
              'Vehicle already has a different VIN; set force_overwrite=true to replace it with ECU VIN',
            );
          }

          const updatedRes = await client.query<Record<string, unknown>>(
            `UPDATE vehicles
             SET vin = $1,
                 vin_check_digit_valid = $2,
                 year = COALESCE($3, year),
                 make = COALESCE($4, make),
                 model = COALESCE($5, model),
                 trim = COALESCE($6, trim),
                 engine = COALESCE($7, engine),
                 transmission = COALESCE($8, transmission),
                 drivetrain = COALESCE($9, drivetrain),
                 gvwr = COALESCE($10, gvwr),
                 nhtsa_decode_jsonb = COALESCE($11::jsonb, nhtsa_decode_jsonb),
                 version = version + 1,
                 updated_at = now()
             WHERE id = $12
             RETURNING *`,
            [
              ecuVin,
              checkDigitValid,
              decoded?.decoded ? decoded.year ?? null : null,
              decoded?.decoded ? decoded.make ?? null : null,
              decoded?.decoded ? decoded.model ?? null : null,
              decoded?.decoded ? decoded.trim ?? null : null,
              decoded?.decoded ? decoded.engine ?? null : null,
              decoded?.decoded ? decoded.transmission ?? null : null,
              decoded?.decoded ? decoded.drivetrain ?? null : null,
              decoded?.decoded ? decoded.gvwr ?? null : null,
              decoded ? JSON.stringify(decoded) : null,
              precheck.vehicle_id,
            ],
          );
          const row = updatedRes.rows[0]!;

          await appendAuditLog(client, {
            shopId: session.shopId,
            actorUserId: session.userId,
            actorRole: session.roleCode,
            entityType: 'vehicle',
            entityId: precheck.vehicle_id,
            action: 'APPLY_ECU_VIN',
            before: { vin: existingVin },
            after: {
              vin: row['vin'],
              vin_check_digit_valid: row['vin_check_digit_valid'],
              obd_scan_session_id: scanId,
              force_overwrite: body.force_overwrite,
            },
            ipAddress: request.ip,
          });

          return row;
        },
      );

      ctx.events.publish(session.shopId, 'dvi.obd_scanned', {
        inspectionId,
        roId: precheck.ro_id,
        scanId,
        action: 'APPLY_ECU_VIN',
        vin: ecuVin,
      });
      ctx.events.publish(session.shopId, 'ro.updated', {
        roId: precheck.ro_id,
        vehicleId: precheck.vehicle_id,
        vin: ecuVin,
      });

      const response: ApplyEcuVinResponse = {
        vehicle_id: String(updatedVehicle['id']),
        vin: String(updatedVehicle['vin']),
        vin_check_digit_valid: Boolean(updatedVehicle['vin_check_digit_valid']),
        year: toNumOrNull(updatedVehicle['year']),
        make: updatedVehicle['make'] ? String(updatedVehicle['make']) : null,
        model: updatedVehicle['model'] ? String(updatedVehicle['model']) : null,
        trim: updatedVehicle['trim'] ? String(updatedVehicle['trim']) : null,
        engine: updatedVehicle['engine'] ? String(updatedVehicle['engine']) : null,
      };
      return reply.send(response);
    },
  );

  app.post('/v1/vehicles/plate-to-vin', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = PlateToVinBodySchema.parse(request.body ?? {});
    const plateNormalized = normalizeLicensePlate(body.plate);
    const stateCode = normalizeStateCode(body.state_code);

    if (!plateNormalized || plateNormalized.length < 2 || !/^[A-Z]{2}$/.test(stateCode)) {
      throw new ApiError(
        400,
        'INVALID_PLATE_INPUT',
        'Valid plate (2+ chars) and 2-letter US/CA state_code are required',
      );
    }

    // Step 1 & 2: Short tenant read transaction checking Local vehicles -> plate_lookup_cache
    const lookupState = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      if (!body.force_refresh) {
        const localRes = await client.query<Record<string, unknown>>(
          `SELECT v.id, v.customer_id,
                  trim(concat_ws(' ', c.first_name, c.last_name)) AS customer_name,
                  v.vin, v.vin_check_digit_valid, v.year, v.make, v.model, v.trim,
                  v.engine, v.transmission, v.drivetrain, v.nhtsa_decode_jsonb
           FROM vehicles v
           JOIN customers c ON c.id = v.customer_id
           WHERE v.shop_id = $1
             AND upper(COALESCE(v.plate_state, '')) = $2
             AND upper(regexp_replace(COALESCE(v.license_plate, ''), '[^A-Za-z0-9]', '', 'g')) = $3
             AND v.vin IS NOT NULL
           ORDER BY v.updated_at DESC
           LIMIT 1`,
          [session.shopId, stateCode, plateNormalized],
        );
        const localVehicle = localRes.rows[0];
        if (localVehicle) {
          return { hitType: 'LOCAL_VEHICLE' as const, row: localVehicle };
        }

        const cacheRes = await client.query<Record<string, unknown>>(
          `UPDATE plate_lookup_cache
           SET hit_count = hit_count + 1, updated_at = now()
           WHERE id = (
             SELECT id FROM plate_lookup_cache
             WHERE shop_id = $1
               AND state_code = $2
               AND plate_normalized = $3
               AND expires_at > now()
             LIMIT 1
           )
           RETURNING *`,
          [session.shopId, stateCode, plateNormalized],
        );
        const cachedRow = cacheRes.rows[0];
        if (cachedRow) {
          return { hitType: 'CACHE' as const, row: cachedRow };
        }
      }

      const creds = await loadDecryptedIntegrationCredentials(
        client,
        ctx,
        session.shopId,
        'plate_to_vin',
      );
      return { hitType: 'MISS' as const, creds };
    });

    if (lookupState.hitType === 'LOCAL_VEHICLE') {
      const v = lookupState.row;
      const year = toNumOrNull(v['year']);
      const make = v['make'] ? String(v['make']) : null;
      const model = v['model'] ? String(v['model']) : null;
      let safetyAlerts: unknown = null;
      if (body.include_safety_alerts && year && make && model) {
        try {
          safetyAlerts = await nhtsaProvider.getSafetyAlerts({ year, make, model });
        } catch {
          safetyAlerts = null;
        }
      }

      const existingDecode =
        v['nhtsa_decode_jsonb'] && typeof v['nhtsa_decode_jsonb'] === 'object'
          ? (v['nhtsa_decode_jsonb'] as PlateToVinResponse['decode'])
          : {
              decoded: Boolean(make || model),
              year,
              make,
              model,
              trim: v['trim'] ? String(v['trim']) : null,
              engine: v['engine'] ? String(v['engine']) : null,
              transmission: v['transmission'] ? String(v['transmission']) : null,
              drivetrain: v['drivetrain'] ? String(v['drivetrain']) : null,
            };

      const response: PlateToVinResponse = {
        source: 'LOCAL_VEHICLE',
        cache_hit: false,
        is_sandbox: false,
        provider: 'local_vehicles',
        plate_normalized: plateNormalized,
        state_code: stateCode,
        vin: String(v['vin']),
        vin_check_digit_valid: Boolean(v['vin_check_digit_valid']),
        local_vehicle: {
          vehicle_id: String(v['id']),
          customer_id: String(v['customer_id']),
          customer_name: String(v['customer_name']),
          year,
          make,
          model,
          vin: v['vin'] ? String(v['vin']) : null,
        },
        decode: existingDecode,
        safety_alerts: safetyAlerts,
        fetched_at: new Date().toISOString(),
        expires_at: null,
      };
      return reply.send(response);
    }

    if (lookupState.hitType === 'CACHE') {
      const c = lookupState.row;
      const year = toNumOrNull(c['year']);
      const make = c['make'] ? String(c['make']) : null;
      const model = c['model'] ? String(c['model']) : null;
      const cachedDecode =
        c['nhtsa_decode_jsonb'] && typeof c['nhtsa_decode_jsonb'] === 'object'
          ? (c['nhtsa_decode_jsonb'] as PlateToVinResponse['decode'])
          : {
              decoded: Boolean(make || model),
              year,
              make,
              model,
              trim: c['trim'] ? String(c['trim']) : null,
              engine: c['engine'] ? String(c['engine']) : null,
              transmission: c['transmission'] ? String(c['transmission']) : null,
              drivetrain: c['drivetrain'] ? String(c['drivetrain']) : null,
            };

      const response: PlateToVinResponse = {
        source: 'CACHE',
        cache_hit: true,
        is_sandbox: String(c['provider'] ?? '') === 'sandbox_plate',
        provider: String(c['provider'] ?? 'cache'),
        plate_normalized: plateNormalized,
        state_code: stateCode,
        vin: String(c['vin']),
        vin_check_digit_valid: Boolean(c['vin_check_digit_valid']),
        local_vehicle: null,
        decode: cachedDecode,
        safety_alerts: c['safety_alerts_jsonb'] ?? null,
        fetched_at: toIso(c['fetched_at']),
        expires_at: c['expires_at'] ? toIso(c['expires_at']) : null,
      };
      return reply.send(response);
    }

    // Step 3: External/Sandbox lookup OUTSIDE PG locks
    const useCommercial = body.mode === 'LIVE';
    if (useCommercial && !lookupState.creds) {
      throw new ApiError(
        428,
        'PARTNER_CREDENTIALS_REQUIRED',
        'No active plate_to_vin commercial provider is configured for LIVE plate lookup',
      );
    }

    const resolved = useCommercial
      ? await lookupPlateWithCommercialProvider({
          stateCode,
          plateNormalized,
          creds: lookupState.creds!,
          nhtsaProvider,
          fetchFn: options.plateFetchFn,
          dnsLookupFn: options.plateDnsLookupFn,
        })
      : await lookupPlateWithSandbox(stateCode, plateNormalized, nhtsaProvider);

    let safetyAlerts: unknown = null;
    if (body.include_safety_alerts && resolved.year && resolved.make && resolved.model) {
      try {
        safetyAlerts = await nhtsaProvider.getSafetyAlerts({
          year: resolved.year,
          make: resolved.make,
          model: resolved.model,
        });
      } catch {
        safetyAlerts = null;
      }
    }

    const source: PlateToVinResponse['source'] = useCommercial ? 'COMMERCIAL_LIVE' : 'SANDBOX';
    const decodePayload: PlateToVinResponse['decode'] = resolved.vin
      ? {
          decoded: Boolean(resolved.make || resolved.model || resolved.year),
          year: resolved.year,
          make: resolved.make,
          model: resolved.model,
          trim: resolved.trim,
          engine: resolved.engine,
          transmission: resolved.transmission,
          drivetrain: resolved.drivetrain,
        }
      : null;

    // Step 4: Persist cache hit + write audit log
    const persistedTimestamps = await runTenantTx(
      ctx,
      session.shopId,
      session.userId,
      async (client) => {
        let fetchedAt: string | null = new Date().toISOString();
        let expiresAt: string | null = null;
        let cacheRowId: string | null = null;

        if (resolved.vin) {
          const cacheWriteRes = await client.query<{
            id: string;
            fetched_at: Date | string;
            expires_at: Date | string;
          }>(
            `INSERT INTO plate_lookup_cache (
               shop_id, state_code, plate_normalized, provider, vin, vin_check_digit_valid,
               year, make, model, trim, engine, transmission, drivetrain,
               commercial_payload_jsonb, nhtsa_decode_jsonb, safety_alerts_jsonb,
               hit_count, fetched_at, expires_at
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               $7, $8, $9, $10, $11, $12, $13,
               $14::jsonb, $15::jsonb, $16::jsonb,
               1, now(), now() + interval '30 days'
             )
             ON CONFLICT (shop_id, state_code, plate_normalized) DO UPDATE SET
               provider = EXCLUDED.provider,
               vin = EXCLUDED.vin,
               vin_check_digit_valid = EXCLUDED.vin_check_digit_valid,
               year = EXCLUDED.year,
               make = EXCLUDED.make,
               model = EXCLUDED.model,
               trim = EXCLUDED.trim,
               engine = EXCLUDED.engine,
               transmission = EXCLUDED.transmission,
               drivetrain = EXCLUDED.drivetrain,
               commercial_payload_jsonb = EXCLUDED.commercial_payload_jsonb,
               nhtsa_decode_jsonb = EXCLUDED.nhtsa_decode_jsonb,
               safety_alerts_jsonb = EXCLUDED.safety_alerts_jsonb,
               hit_count = plate_lookup_cache.hit_count + 1,
               fetched_at = now(),
               expires_at = now() + interval '30 days',
               updated_at = now()
             RETURNING id, fetched_at, expires_at`,
            [
              session.shopId,
              stateCode,
              plateNormalized,
              resolved.providerName,
              resolved.vin,
              resolved.vinCheckDigitValid,
              resolved.year,
              resolved.make,
              resolved.model,
              resolved.trim,
              resolved.engine,
              resolved.transmission,
              resolved.drivetrain,
              JSON.stringify({ provider: resolved.providerName, source }),
              decodePayload ? JSON.stringify(decodePayload) : null,
              safetyAlerts ? JSON.stringify(safetyAlerts) : null,
            ],
          );
          cacheRowId = cacheWriteRes.rows[0]?.id ?? null;
          fetchedAt = toIso(cacheWriteRes.rows[0]?.fetched_at);
          expiresAt = toIso(cacheWriteRes.rows[0]?.expires_at);
        }

        await appendAuditLog(client, {
          shopId: session.shopId,
          actorUserId: session.userId,
          actorRole: session.roleCode,
          entityType: 'plate_lookup_cache',
          entityId: cacheRowId ?? session.shopId,
          action: 'PLATE_TO_VIN_LOOKUP',
          after: {
            state_code: stateCode,
            plate_normalized: plateNormalized,
            source,
            provider: resolved.providerName,
            found: Boolean(resolved.vin),
            vin: resolved.vin,
          },
          ipAddress: request.ip,
        });

        return { fetchedAt, expiresAt };
      },
    );

    const response: PlateToVinResponse = {
      source,
      cache_hit: false,
      is_sandbox: !useCommercial,
      provider: resolved.providerName,
      plate_normalized: plateNormalized,
      state_code: stateCode,
      vin: resolved.vin,
      vin_check_digit_valid: resolved.vinCheckDigitValid,
      local_vehicle: null,
      decode: decodePayload,
      safety_alerts: safetyAlerts,
      fetched_at: persistedTimestamps.fetchedAt,
      expires_at: persistedTimestamps.expiresAt,
    };
    return reply.send(response);
  });
}
