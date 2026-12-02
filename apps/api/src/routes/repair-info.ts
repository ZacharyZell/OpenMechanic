import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AddConfirmedFixToRoBodySchema,
  CommercialHydrateBodySchema,
  CommercialHydrateResponseSchema,
  ConfirmedFixDtoSchema,
  CreateConfirmedFixBodySchema,
  CreateRepairProcedureBodySchema,
  CreateWiringDiagramBodySchema,
  DtcDiagnosticTreeDtoSchema,
  RepairProcedureDtoSchema,
  RoProcedureProgressDtoSchema,
  UpsertRoProcedureProgressBodySchema,
  UuidSchema,
  VerifiedFixPartSchema,
  WiringDiagramDtoSchema,
  ImportFsmProcedureBodySchema,
  sanitizeWiringSvgForRender,
  validateAndSanitizeWiringSvg,
  type CommercialComponentLocationEntry,
  type CommercialLaborProvider,
  type CommercialProcedureEntry,
  type CommercialWiringDiagramEntry,
  type ProcedureCaution,
  type ProcedureStep,
  type ProcedureTorqueSpec,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import {
  loadCustomerAndVehiclePricing,
  loadShopPricingContext,
  resolveNewLineItemFinancials,
} from '../financial-service.js';
import { resolveCommercialLaborStatuses } from './data-hub.js';

const SANDBOX_WARNING_BANNER = 'SANDBOX PREVIEW — NOT LIVE COMMERCIAL OEM DATA';
const FORBIDDEN_LABOR_SCRAPING_HOSTS = [
  'alldata.com',
  'prodemand.com',
  'identifix.com',
  'chiltonlibrary.com',
  'charm.li',
] as const;

function assertOfficialLaborApiHost(targetUrl?: string): void {
  if (!targetUrl) return;
  const lower = targetUrl.toLowerCase();
  for (const host of FORBIDDEN_LABOR_SCRAPING_HOSTS) {
    if (lower.includes(host)) {
      throw new ApiError(
        403,
        'SCRAPING_FORBIDDEN',
        `Unauthorized scraping or proxying against "${host}" is strictly forbidden`,
      );
    }
  }
}

function toIso(val: unknown): string {
  return val instanceof Date ? val.toISOString() : new Date(String(val)).toISOString();
}

function formatWiringDiagramRow(r: Record<string, unknown>) {
  return WiringDiagramDtoSchema.parse({
    id: r.id,
    shop_id: r.shop_id ?? null,
    title: r.title,
    system_category: r.system_category,
    make: r.make ?? null,
    model: r.model ?? null,
    year_from: r.year_from !== null && r.year_from !== undefined ? Number(r.year_from) : null,
    year_to: r.year_to !== null && r.year_to !== undefined ? Number(r.year_to) : null,
    engine: r.engine ?? null,
    diagram_format: r.diagram_format,
    svg_content:
      typeof r.svg_content === 'string' && r.diagram_format === 'SVG'
        ? sanitizeWiringSvgForRender(r.svg_content)
        : (r.svg_content as string | null) ?? null,
    fsm_document_id: r.fsm_document_id ?? null,
    fsm_page_number:
      r.fsm_page_number !== null && r.fsm_page_number !== undefined
        ? Number(r.fsm_page_number)
        : null,
    pinouts_jsonb: Array.isArray(r.pinouts_jsonb) ? r.pinouts_jsonb : [],
    wire_legend_jsonb: Array.isArray(r.wire_legend_jsonb) ? r.wire_legend_jsonb : [],
    source_type: r.source_type,
    is_active: Boolean(r.is_active),
    created_at: toIso(r.created_at),
    updated_at: toIso(r.updated_at),
  });
}

const HEAVY_DUTY_VEHICLE_REGEX =
  /\b(transit\s*350|2500|3500|4500|5500|f-?250|f-?350|f-?450|f-?550|sprinter|promaster|savana|express\s*3500|hd|super\s*duty|dually)\b/i;
const CRITICAL_CHASSIS_FASTENER_REGEX =
  /(wheel|lug|hub|caliper|axle|spindle|rotor|bracket|pinch|knuckle|suspension)/i;

function applyTorqueSafetyGate(
  r: Record<string, unknown>,
  vehicleCtx?: { make?: string; model?: string },
) {
  const isGenericSop = r.make === null && r.model === null;
  const hasVehicleFilter = Boolean(vehicleCtx?.make?.trim() || vehicleCtx?.model?.trim());
  const vehicleLabel = `${vehicleCtx?.make ?? ''} ${vehicleCtx?.model ?? ''}`.trim();
  const isHeavyDuty = hasVehicleFilter && HEAVY_DUTY_VEHICLE_REGEX.test(vehicleLabel);
  const rawSpecs = Array.isArray(r.torque_specs_jsonb) ? r.torque_specs_jsonb : [];

  let torqueVerifiedForVehicle = !isGenericSop;
  let torqueSafetyWarning: string | null = null;

  if (isGenericSop && hasVehicleFilter) {
    torqueVerifiedForVehicle = false;
    torqueSafetyWarning =
      'Generic SOP Template — Verify Vehicle-Specific Torque in OEM / ALLDATA / Mitchell 1 Before Tightening';
  } else if (isGenericSop) {
    torqueVerifiedForVehicle = false;
    torqueSafetyWarning =
      'Generic Shop Reference — Verify Vehicle-Specific Torque in OEM / ALLDATA / Mitchell 1 Before Tightening';
  }

  const sanitizedSpecs =
    isGenericSop && hasVehicleFilter
      ? rawSpecs.map((spec) => {
          const rec = (spec && typeof spec === 'object' ? spec : {}) as Record<string, unknown>;
          const fastener = String(rec['fastener'] ?? '');
          const shouldRedact = isHeavyDuty || CRITICAL_CHASSIS_FASTENER_REGEX.test(fastener);
          if (!shouldRedact) return rec;
          return {
            ...rec,
            spec_ft_lb: null,
            spec_nm: null,
            spec_in_lb: null,
            sequence_note: isHeavyDuty
              ? 'Verify OEM spec (typical HD 8-lug trucks require 140–200+ ft-lb)'
              : 'Verify vehicle-specific OEM torque spec before tightening',
          };
        })
      : rawSpecs;

  return {
    isGenericSop,
    torqueVerifiedForVehicle,
    torqueSafetyWarning,
    sanitizedSpecs,
  };
}

function formatProcedureRow(
  r: Record<string, unknown>,
  vehicleCtx?: { make?: string; model?: string },
) {
  const gate = applyTorqueSafetyGate(r, vehicleCtx);
  return RepairProcedureDtoSchema.parse({
    id: r.id,
    shop_id: r.shop_id ?? null,
    title: r.title,
    system_category: r.system_category,
    make: r.make ?? null,
    model: r.model ?? null,
    year_from: r.year_from !== null && r.year_from !== undefined ? Number(r.year_from) : null,
    year_to: r.year_to !== null && r.year_to !== undefined ? Number(r.year_to) : null,
    engine: r.engine ?? null,
    estimated_hours: Number(r.estimated_hours ?? 1),
    special_tools_jsonb: Array.isArray(r.special_tools_jsonb) ? r.special_tools_jsonb : [],
    torque_specs_jsonb: gate.sanitizedSpecs,
    cautions_jsonb: Array.isArray(r.cautions_jsonb) ? r.cautions_jsonb : [],
    steps_jsonb: Array.isArray(r.steps_jsonb) ? r.steps_jsonb : [],
    source_type: r.source_type,
    source_fsm_document_id: r.source_fsm_document_id ?? null,
    is_active: Boolean(r.is_active),
    is_generic_sop: gate.isGenericSop,
    torque_verified_for_vehicle: gate.torqueVerifiedForVehicle,
    torque_safety_warning: gate.torqueSafetyWarning,
    created_at: toIso(r.created_at),
    updated_at: toIso(r.updated_at),
  });
}

function formatDtcTreeRow(r: Record<string, unknown>) {
  return DtcDiagnosticTreeDtoSchema.parse({
    id: r.id,
    shop_id: r.shop_id ?? null,
    dtc_code: r.dtc_code,
    make: r.make ?? null,
    model: r.model ?? null,
    year_from: r.year_from !== null && r.year_from !== undefined ? Number(r.year_from) : null,
    year_to: r.year_to !== null && r.year_to !== undefined ? Number(r.year_to) : null,
    title: r.title,
    system_category: r.system_category,
    summary: r.summary,
    symptoms_jsonb: Array.isArray(r.symptoms_jsonb) ? r.symptoms_jsonb : [],
    branches_jsonb: Array.isArray(r.branches_jsonb) ? r.branches_jsonb : [],
    source_type: r.source_type,
    is_active: Boolean(r.is_active),
    created_at: toIso(r.created_at),
    updated_at: toIso(r.updated_at),
  });
}

function formatConfirmedFixRow(r: Record<string, unknown>) {
  const rawParts = Array.isArray(r.verified_parts_jsonb) ? r.verified_parts_jsonb : [];
  const cleanParts = rawParts.map((p) => {
    const rec = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
    return VerifiedFixPartSchema.parse({
      sku: rec['sku'] ? String(rec['sku']) : null,
      brand: rec['brand'] ? String(rec['brand']) : null,
      description: String(rec['description'] ?? 'Service Part'),
      qty: Number(rec['qty'] ?? 1) > 0 ? Number(rec['qty'] ?? 1) : 1,
      unit_price_cents:
        rec['unit_price_cents'] !== null && rec['unit_price_cents'] !== undefined
          ? Number(rec['unit_price_cents'])
          : null,
    });
  });

  return ConfirmedFixDtoSchema.parse({
    id: r.id,
    shop_id: r.shop_id,
    dtc_code: r.dtc_code,
    make: r.make,
    model: r.model,
    year_from: r.year_from !== null && r.year_from !== undefined ? Number(r.year_from) : null,
    year_to: r.year_to !== null && r.year_to !== undefined ? Number(r.year_to) : null,
    engine: r.engine ?? null,
    symptom: r.symptom,
    fix_title: r.fix_title,
    verified_parts_jsonb: cleanParts,
    median_labor_hours: Number(r.median_labor_hours ?? 1),
    success_count: Number(r.success_count ?? 1),
    source_ro_id: r.source_ro_id ?? null,
    is_auto_harvested: Boolean(r.is_auto_harvested),
    last_confirmed_at: toIso(r.last_confirmed_at),
    created_at: toIso(r.created_at),
    updated_at: toIso(r.updated_at),
  });
}

interface StoredManualIndex {
  title?: string;
  chunks?: Array<{ pageNumber: number; text: string }>;
}

function parseFsmChunksToProcedure(rawText: string, docTitle: string): {
  cautions: ProcedureCaution[];
  specialTools: string[];
  torqueSpecs: ProcedureTorqueSpec[];
  steps: ProcedureStep[];
} {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const cautions: ProcedureCaution[] = [];
  const specialTools = new Set<string>();
  const torqueSpecs: ProcedureTorqueSpec[] = [];
  const steps: ProcedureStep[] = [];

  for (const line of lines) {
    const warnMatch = line.match(/^(WARNING|CAUTION|NOTE)\s*[:\-]\s*(.+)$/i);
    if (warnMatch) {
      const sev = warnMatch[1]!.toUpperCase() as 'WARNING' | 'CAUTION' | 'NOTE';
      cautions.push({ severity: sev, text: warnMatch[2]!.trim().slice(0, 500) });
      continue;
    }

    const toolMatch = line.match(/^(?:Special\s+Tool|SST|Tool\s+Required)\s*[:\-]\s*(.+)$/i);
    if (toolMatch) {
      for (const t of toolMatch[1]!.split(/[,;]/)) {
        const cleaned = t.trim();
        if (cleaned) specialTools.add(cleaned.slice(0, 160));
      }
      continue;
    }

    const torqueMatch = line.match(
      /^([A-Za-z0-9\s/()-]{3,80}?)\s*(?::|-|to|at)\s*(\d+(?:\.\d+)?)\s*(ft[- ]?lbs?|lb[- ]?ft|nm|n·m|in[- ]?lbs?|lb[- ]?in)\b/i,
    );
    if (torqueMatch) {
      const fastener = torqueMatch[1]!.replace(/^(?:Torque|Tighten|Step\s*\d+[:.)]?)\s*/i, '').trim();
      const val = Number(torqueMatch[2]!);
      const unitRaw = torqueMatch[3]!.toLowerCase();
      if (fastener && Number.isFinite(val)) {
        torqueSpecs.push({
          fastener: fastener.slice(0, 160),
          spec_ft_lb: unitRaw.includes('ft') ? val : null,
          spec_nm: unitRaw.includes('nm') || unitRaw.includes('n·m') ? val : null,
          spec_in_lb: unitRaw.includes('in') ? val : null,
        });
      }
    }

    const stepMatch = line.match(/^(?:Step\s*)?(\d+)[.)\]:\-]\s+(.+)$/i);
    if (stepMatch) {
      const bodyText = stepMatch[2]!.trim();
      const colonIdx = bodyText.indexOf(':');
      const title =
        colonIdx > 2 && colonIdx <= 60
          ? bodyText.slice(0, colonIdx).trim()
          : `Step ${steps.length + 1}`;
      steps.push({
        step_number: steps.length + 1,
        title: title.slice(0, 160),
        instruction: bodyText.slice(0, 2000),
      });
    }
  }

  if (steps.length === 0) {
    const cleanParagraphs = rawText
      .split(/\n{2,}|(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 8)
      .slice(0, 12);

    if (cleanParagraphs.length === 0) {
      steps.push({
        step_number: 1,
        title: 'Inspect & Service per FSM',
        instruction: `Review ${docTitle} procedure notes and verify torque values before reassembly.`,
      });
    } else {
      for (let idx = 0; idx < cleanParagraphs.length; idx += 1) {
        steps.push({
          step_number: idx + 1,
          title: `Procedure Step ${idx + 1}`,
          instruction: cleanParagraphs[idx]!.slice(0, 2000),
        });
      }
    }
  }

  return {
    cautions,
    specialTools: Array.from(specialTools),
    torqueSpecs,
    steps,
  };
}

const PROVIDER_DISPLAY_SOURCE: Record<CommercialLaborProvider, 'MOTOR_DAAS' | 'AUTODATA' | 'HAYNESPRO'> =
  {
    motor_daas: 'MOTOR_DAAS',
    autodata: 'AUTODATA',
    haynespro: 'HAYNESPRO',
  };

const PROVIDER_DEFAULT_BASE_URL: Record<CommercialLaborProvider, string> = {
  motor_daas: 'https://api.motor.com',
  autodata: 'https://api.autodata-group.com',
  haynespro: 'https://www.haynespro-services.com',
};

function buildSandboxHydrateEntries(
  provider: CommercialLaborProvider,
  body: z.infer<typeof CommercialHydrateBodySchema>,
): {
  procedures: CommercialProcedureEntry[];
  wiring_diagrams: CommercialWiringDiagramEntry[];
  component_locations: CommercialComponentLocationEntry[];
} {
  const source = PROVIDER_DISPLAY_SOURCE[provider];
  const label = `${body.year} ${body.make} ${body.model}`;
  const topic = body.keyword?.trim() || 'Brake & Engine Control';

  const procedures: CommercialProcedureEntry[] =
    body.kind === 'all' || body.kind === 'procedure'
      ? [
          {
            source,
            title: `${label} — ${topic} Reference SOP`,
            system_category: 'GENERAL',
            estimated_hours: 1.2,
            cautions: [
              {
                severity: 'WARNING',
                text: `${SANDBOX_WARNING_BANNER}: Verify fastener torques against vehicle placard or live OEM license before assembly.`,
              },
            ],
            special_tools: ['Calibrated Torque Wrench', 'Digital Multimeter'],
            torque_specs: [
              {
                fastener: 'Primary Assembly Mounting Bolts',
                spec_ft_lb: 45,
                spec_nm: 61,
                sequence_note: 'Cross-torque evenly',
                step_number: 2,
              },
            ],
            steps: [
              {
                step_number: 1,
                title: 'Inspect & Disassemble Safely',
                instruction: `Isolate power/hydraulic load on ${label} and inspect mating components for wear or corrosion.`,
              },
              {
                step_number: 2,
                title: 'Reassemble & Torque to Spec',
                instruction:
                  'Install new service hardware cleanly and torque fasteners using a calibrated wrench.',
                torque_key: 'Primary Assembly Mounting Bolts',
              },
              {
                step_number: 3,
                title: 'Functional & Leak Verification',
                instruction:
                  'Perform idle/road operational check and verify zero DTCs or fluid seepage.',
              },
            ],
            is_sandbox: true,
            sandbox_warning: SANDBOX_WARNING_BANNER,
          },
        ]
      : [];

  const rawSandboxSvg = `<svg viewBox="0 0 640 240" xmlns="http://www.w3.org/2000/svg"><rect x="20" y="30" width="160" height="80" rx="6" fill="none" stroke="currentColor" stroke-width="2"/><text x="100" y="74" text-anchor="middle" font-family="monospace" font-size="12" fill="currentColor">PDC / FUSE BOX</text><rect x="440" y="30" width="180" height="80" rx="6" fill="none" stroke="currentColor" stroke-width="2"/><text x="530" y="74" text-anchor="middle" font-family="monospace" font-size="12" fill="currentColor">ACTUATOR / MODULE</text><path d="M 180 56 L 440 56" stroke="#dc2626" stroke-width="4" fill="none" data-wire-id="W_SBX_PWR" data-color="RED"/><path d="M 180 86 L 440 86" stroke="#0f172a" stroke-width="4" fill="none" data-wire-id="W_SBX_GND" data-color="BLK"/><text x="310" y="48" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">12V Switched Feed (RED)</text><text x="310" y="106" text-anchor="middle" font-family="monospace" font-size="11" fill="currentColor">Reference Ground (BLK)</text></svg>`;
  const svgCheck = validateAndSanitizeWiringSvg(rawSandboxSvg);

  const wiring_diagrams: CommercialWiringDiagramEntry[] =
    body.kind === 'all' || body.kind === 'wiring'
      ? [
          {
            source,
            title: `${label} — ${body.system || 'POWER_DISTRIBUTION'} Reference Schematic`,
            system_category: 'GENERAL',
            svg_content: svgCheck.ok ? svgCheck.sanitizedSvg : '',
            pinouts: [
              {
                connector_id: 'C_SBX_1',
                connector_name: 'Primary Module Plug',
                pin_number: '1',
                wire_id: 'W_SBX_PWR',
                wire_color: 'RED',
                circuit_name: 'Switched 12V Feed',
                signal_type: 'POWER_12V',
                expected_voltage: '12.4V KOEO',
                expected_ohms: null,
                notes: SANDBOX_WARNING_BANNER,
              },
              {
                connector_id: 'C_SBX_1',
                connector_name: 'Primary Module Plug',
                pin_number: '2',
                wire_id: 'W_SBX_GND',
                wire_color: 'BLK',
                circuit_name: 'Chassis Ground',
                signal_type: 'GROUND',
                expected_voltage: '<0.1V drop',
                expected_ohms: '<0.5 ohms',
                notes: SANDBOX_WARNING_BANNER,
              },
            ],
            wire_legend: [
              {
                wire_id: 'W_SBX_PWR',
                color_code: 'RED',
                color_hex: '#dc2626',
                gauge_awg: '18 AWG',
                circuit_label: 'Switched 12V Feed',
                fuse_rating: '15A',
              },
              {
                wire_id: 'W_SBX_GND',
                color_code: 'BLK',
                color_hex: '#0f172a',
                gauge_awg: '18 AWG',
                circuit_label: 'Reference Ground',
                fuse_rating: null,
              },
            ],
            is_sandbox: true,
            sandbox_warning: SANDBOX_WARNING_BANNER,
          },
        ]
      : [];

  const component_locations: CommercialComponentLocationEntry[] =
    body.kind === 'all' || body.kind === 'locations'
      ? [
          {
            source,
            component_name: `${topic} Connector (${label})`,
            connector_id: 'C101',
            bay_zone: 'Engine Bay — Left Fender / Firewall Bulkhead',
            access_notes:
              'Verify ignition OFF and unplug locking tab cleanly before probing terminal backprobes.',
            harness_route: 'Main engine harness trunk along left strut tower to ECM bulkhead.',
            is_sandbox: true,
            sandbox_warning: SANDBOX_WARNING_BANNER,
          },
        ]
      : [];

  return { procedures, wiring_diagrams, component_locations };
}

export function registerRepairInfoRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  options: { hydrateFetchFn?: typeof fetch } = {},
): void {
  const fetchFn = options.hydrateFetchFn ?? fetch;

  // ============================================================================
  // Z57: Wiring Diagrams
  // ============================================================================

  app.get('/v1/repair-info/wiring-diagrams', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      system_category?: string;
      make?: string;
      model?: string;
      year?: string;
      q?: string;
      limit?: string;
      offset?: string;
    };

    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 25) || 25));
    const offset = Math.max(0, Number(query.offset ?? 0) || 0);
    const yearNum =
      query.year && Number.isFinite(Number(query.year)) ? Math.trunc(Number(query.year)) : null;

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = ['is_active = true'];
      const params: unknown[] = [];

      if (query.system_category?.trim()) {
        params.push(query.system_category.trim().toUpperCase());
        clauses.push(`system_category = $${params.length}`);
      }
      if (query.make?.trim()) {
        params.push(query.make.trim().toLowerCase());
        clauses.push(`(make IS NULL OR lower(make) = $${params.length})`);
      }
      if (query.model?.trim()) {
        params.push(query.model.trim().toLowerCase());
        clauses.push(`(model IS NULL OR lower(model) = $${params.length})`);
      }
      if (yearNum !== null) {
        params.push(yearNum);
        clauses.push(
          `(year_from IS NULL OR year_from <= $${params.length}) AND (year_to IS NULL OR year_to >= $${params.length})`,
        );
      }
      if (query.q?.trim()) {
        params.push(`%${query.q.trim()}%`);
        clauses.push(
          `(title ILIKE $${params.length} OR system_category ILIKE $${params.length} OR COALESCE(make, '') ILIKE $${params.length} OR COALESCE(model, '') ILIKE $${params.length})`,
        );
      }

      const whereSql = `WHERE ${clauses.join(' AND ')}`;
      const countRes = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM repair_wiring_diagrams ${whereSql}`,
        params,
      );
      const listRes = await client.query(
        `SELECT * FROM repair_wiring_diagrams ${whereSql}
         ORDER BY CASE WHEN shop_id IS NOT NULL THEN 0 ELSE 1 END, updated_at DESC, title ASC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      );

      return {
        items: listRes.rows.map((r) => formatWiringDiagramRow(r)),
        total: Number(countRes.rows[0]?.total ?? '0'),
      };
    });

    return reply.send(data);
  });

  app.get('/v1/repair-info/wiring-diagrams/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);

    const diagram = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query('SELECT * FROM repair_wiring_diagrams WHERE id = $1', [id]);
      const row = res.rows[0];
      if (!row) {
        throw new ApiError(404, 'WIRING_DIAGRAM_NOT_FOUND', 'Wiring diagram not found');
      }
      return formatWiringDiagramRow(row);
    });

    return reply.send({ diagram });
  });

  app.post('/v1/repair-info/wiring-diagrams', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateWiringDiagramBodySchema.parse(request.body ?? {});

    let cleanSvg: string | null = null;
    if (body.diagram_format === 'SVG') {
      const check = validateAndSanitizeWiringSvg(body.svg_content ?? '');
      if (!check.ok) {
        throw new ApiError(422, 'UNSAFE_SVG_CONTENT', check.reason);
      }
      cleanSvg = check.sanitizedSvg;
    }

    const diagram = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const ins = await client.query(
        `INSERT INTO repair_wiring_diagrams (
           shop_id, title, system_category, make, model, year_from, year_to,
           engine, diagram_format, svg_content, fsm_document_id, fsm_page_number,
           pinouts_jsonb, wire_legend_jsonb, source_type, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12,
           $13::jsonb, $14::jsonb, $15, $16
         ) RETURNING *`,
        [
          session.shopId,
          body.title,
          body.system_category,
          body.make ?? null,
          body.model ?? null,
          body.year_from ?? null,
          body.year_to ?? null,
          body.engine ?? null,
          body.diagram_format,
          cleanSvg,
          body.fsm_document_id ?? null,
          body.fsm_page_number ?? null,
          JSON.stringify(body.pinouts_jsonb),
          JSON.stringify(body.wire_legend_jsonb),
          body.source_type ?? 'SHOP_AUTHORED',
          session.userId,
        ],
      );
      const saved = ins.rows[0]!;
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'repair_wiring_diagram',
        entityId: String(saved.id),
        action: 'CREATE_WIRING_DIAGRAM',
        after: { title: body.title, system_category: body.system_category },
        ipAddress: request.ip,
      });
      return formatWiringDiagramRow(saved);
    });

    ctx.events.publish(session.shopId, 'repair_info.updated', { wiringDiagramId: diagram.id });
    return reply.code(201).send({ diagram });
  });

  app.delete('/v1/repair-info/wiring-diagrams/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);

    await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const del = await client.query<{ id: string }>(
        `DELETE FROM repair_wiring_diagrams
         WHERE id = $1 AND shop_id = $2
         RETURNING id`,
        [id, session.shopId],
      );
      if (!del.rows[0]) {
        throw new ApiError(
          404,
          'WIRING_DIAGRAM_NOT_FOUND',
          'Shop-owned wiring diagram not found',
        );
      }
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'repair_wiring_diagram',
        entityId: id,
        action: 'DELETE_WIRING_DIAGRAM',
        ipAddress: request.ip,
      });
    });

    ctx.events.publish(session.shopId, 'repair_info.updated', { wiringDiagramId: id });
    return reply.send({ ok: true, id });
  });

  // ============================================================================
  // Z58: Repair Procedures, FSM Chunk Import & RO Torque Progress
  // ============================================================================

  app.get('/v1/repair-info/procedures', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      system_category?: string;
      make?: string;
      model?: string;
      year?: string;
      q?: string;
      limit?: string;
      offset?: string;
    };

    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 25) || 25));
    const offset = Math.max(0, Number(query.offset ?? 0) || 0);
    const yearNum =
      query.year && Number.isFinite(Number(query.year)) ? Math.trunc(Number(query.year)) : null;

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = ['is_active = true'];
      const params: unknown[] = [];

      if (query.system_category?.trim()) {
        params.push(query.system_category.trim().toUpperCase());
        clauses.push(`system_category = $${params.length}`);
      }
      if (query.make?.trim()) {
        params.push(query.make.trim().toLowerCase());
        clauses.push(`(make IS NULL OR lower(make) = $${params.length})`);
      }
      if (query.model?.trim()) {
        params.push(query.model.trim().toLowerCase());
        clauses.push(`(model IS NULL OR lower(model) = $${params.length})`);
      }
      if (yearNum !== null) {
        params.push(yearNum);
        clauses.push(
          `(year_from IS NULL OR year_from <= $${params.length}) AND (year_to IS NULL OR year_to >= $${params.length})`,
        );
      }
      if (query.q?.trim()) {
        params.push(`%${query.q.trim()}%`);
        clauses.push(
          `(title ILIKE $${params.length} OR system_category ILIKE $${params.length} OR COALESCE(make, '') ILIKE $${params.length} OR COALESCE(model, '') ILIKE $${params.length})`,
        );
      }

      const whereSql = `WHERE ${clauses.join(' AND ')}`;
      const countRes = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM repair_procedures ${whereSql}`,
        params,
      );
      const listRes = await client.query(
        `SELECT * FROM repair_procedures ${whereSql}
         ORDER BY CASE WHEN shop_id IS NOT NULL THEN 0 ELSE 1 END, updated_at DESC, title ASC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      );

      return {
        items: listRes.rows.map((r) =>
          formatProcedureRow(r, { make: query.make, model: query.model }),
        ),
        total: Number(countRes.rows[0]?.total ?? '0'),
      };
    });

    return reply.send(data);
  });

  app.get('/v1/repair-info/procedures/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const query = (request.query ?? {}) as { make?: string; model?: string };

    const procedure = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query('SELECT * FROM repair_procedures WHERE id = $1', [id]);
      const row = res.rows[0];
      if (!row) {
        throw new ApiError(404, 'PROCEDURE_NOT_FOUND', 'Repair procedure not found');
      }
      return formatProcedureRow(row, { make: query.make, model: query.model });
    });

    return reply.send({ procedure });
  });

  app.post('/v1/repair-info/procedures', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateRepairProcedureBodySchema.parse(request.body ?? {});

    const procedure = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const ins = await client.query(
        `INSERT INTO repair_procedures (
           shop_id, title, system_category, make, model, year_from, year_to,
           engine, estimated_hours, special_tools_jsonb, torque_specs_jsonb,
           cautions_jsonb, steps_jsonb, source_type, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10::jsonb, $11::jsonb,
           $12::jsonb, $13::jsonb, 'SHOP_AUTHORED', $14
         ) RETURNING *`,
        [
          session.shopId,
          body.title,
          body.system_category,
          body.make ?? null,
          body.model ?? null,
          body.year_from ?? null,
          body.year_to ?? null,
          body.engine ?? null,
          body.estimated_hours.toFixed(2),
          JSON.stringify(body.special_tools_jsonb),
          JSON.stringify(body.torque_specs_jsonb),
          JSON.stringify(body.cautions_jsonb),
          JSON.stringify(body.steps_jsonb),
          session.userId,
        ],
      );
      const saved = ins.rows[0]!;
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'repair_procedure',
        entityId: String(saved.id),
        action: 'CREATE_REPAIR_PROCEDURE',
        after: { title: body.title, system_category: body.system_category },
        ipAddress: request.ip,
      });
      return formatProcedureRow(saved);
    });

    ctx.events.publish(session.shopId, 'repair_info.updated', { procedureId: procedure.id });
    return reply.code(201).send({ procedure });
  });

  app.post('/v1/repair-info/procedures/import-fsm', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = ImportFsmProcedureBodySchema.parse(request.body ?? {});

    const doc = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        id: string;
        title: string;
        make: string | null;
        s3_key: string;
      }>(
        `SELECT id, title, make, s3_key
         FROM shop_fsm_documents
         WHERE id = $1`,
        [body.fsm_document_id],
      );
      if (!res.rows[0]) {
        throw new ApiError(404, 'MANUAL_NOT_FOUND', 'Shop FSM manual not found');
      }
      return res.rows[0];
    });

    let rawText = '';
    try {
      const idxObj = await ctx.mediaStore.readObject(`${doc.s3_key}.index.json`);
      const parsed = JSON.parse(idxObj.buffer.toString('utf8')) as StoredManualIndex;
      const chunks = (parsed.chunks ?? []).filter((c) => {
        if (body.page_from !== undefined && c.pageNumber < body.page_from) return false;
        if (body.page_to !== undefined && c.pageNumber > body.page_to) return false;
        return true;
      });
      rawText = chunks.map((c) => c.text).join('\n');
    } catch {
      try {
        const rawObj = await ctx.mediaStore.readObject(doc.s3_key);
        rawText = rawObj.buffer.toString('utf8');
      } catch {
        rawText = '';
      }
    }

    const title = body.title?.trim() || `${doc.title} — Extracted SOP`;
    const extracted = parseFsmChunksToProcedure(rawText, title);

    const procedure = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const ins = await client.query(
        `INSERT INTO repair_procedures (
           shop_id, title, system_category, make, model, year_from, year_to,
           engine, estimated_hours, special_tools_jsonb, torque_specs_jsonb,
           cautions_jsonb, steps_jsonb, source_type, source_fsm_document_id, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, NULL, NULL, NULL,
           NULL, $5, $6::jsonb, $7::jsonb,
           $8::jsonb, $9::jsonb, 'FSM_IMPORT', $10, $11
         ) RETURNING *`,
        [
          session.shopId,
          title,
          body.system_category,
          doc.make ?? null,
          body.estimated_hours.toFixed(2),
          JSON.stringify(extracted.specialTools),
          JSON.stringify(extracted.torqueSpecs),
          JSON.stringify(extracted.cautions),
          JSON.stringify(extracted.steps),
          doc.id,
          session.userId,
        ],
      );
      const saved = ins.rows[0]!;
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'repair_procedure',
        entityId: String(saved.id),
        action: 'IMPORT_FSM_PROCEDURE',
        after: { fsm_document_id: doc.id, steps: extracted.steps.length },
        ipAddress: request.ip,
      });
      return formatProcedureRow(saved);
    });

    ctx.events.publish(session.shopId, 'repair_info.updated', { procedureId: procedure.id });
    return reply.code(201).send({ procedure });
  });

  app.get('/v1/repair-info/ros/:roId/procedures/:procedureId/progress', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { roId, procedureId } = z
      .object({ roId: UuidSchema, procedureId: UuidSchema })
      .parse(request.params);

    const progress = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT id FROM repair_orders WHERE id = $1', [roId]);
      if (!roRes.rows[0]) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }
      const procRes = await client.query('SELECT id FROM repair_procedures WHERE id = $1', [
        procedureId,
      ]);
      if (!procRes.rows[0]) {
        throw new ApiError(404, 'PROCEDURE_NOT_FOUND', 'Repair procedure not found');
      }

      const res = await client.query(
        `SELECT * FROM ro_procedure_progress WHERE ro_id = $1 AND procedure_id = $2`,
        [roId, procedureId],
      );
      const row = res.rows[0];
      if (!row) {
        return RoProcedureProgressDtoSchema.parse({
          id: null,
          shop_id: session.shopId,
          ro_id: roId,
          procedure_id: procedureId,
          job_id: null,
          completed_steps_jsonb: [],
          recorded_torques_jsonb: [],
          notes: null,
          updated_by_user_id: null,
          updated_at: null,
        });
      }

      return RoProcedureProgressDtoSchema.parse({
        id: row.id,
        shop_id: row.shop_id,
        ro_id: row.ro_id,
        procedure_id: row.procedure_id,
        job_id: row.job_id ?? null,
        completed_steps_jsonb: Array.isArray(row.completed_steps_jsonb)
          ? row.completed_steps_jsonb
          : [],
        recorded_torques_jsonb: Array.isArray(row.recorded_torques_jsonb)
          ? row.recorded_torques_jsonb
          : [],
        notes: row.notes ?? null,
        updated_by_user_id: row.updated_by_user_id ?? null,
        updated_at: row.updated_at ? toIso(row.updated_at) : null,
      });
    });

    return reply.send({ progress });
  });

  app.put('/v1/repair-info/ros/:roId/procedures/:procedureId/progress', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { roId, procedureId } = z
      .object({ roId: UuidSchema, procedureId: UuidSchema })
      .parse(request.params);
    const body = UpsertRoProcedureProgressBodySchema.parse(request.body ?? {});

    const progress = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT id FROM repair_orders WHERE id = $1', [roId]);
      if (!roRes.rows[0]) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }
      const procRes = await client.query('SELECT id FROM repair_procedures WHERE id = $1', [
        procedureId,
      ]);
      if (!procRes.rows[0]) {
        throw new ApiError(404, 'PROCEDURE_NOT_FOUND', 'Repair procedure not found');
      }

      const upsert = await client.query(
        `INSERT INTO ro_procedure_progress (
           shop_id, ro_id, procedure_id, job_id,
           completed_steps_jsonb, recorded_torques_jsonb, notes, updated_by_user_id
         ) VALUES (
           $1, $2, $3, $4,
           $5::jsonb, $6::jsonb, $7, $8
         )
         ON CONFLICT (shop_id, ro_id, procedure_id) DO UPDATE SET
           job_id = COALESCE(EXCLUDED.job_id, ro_procedure_progress.job_id),
           completed_steps_jsonb = EXCLUDED.completed_steps_jsonb,
           recorded_torques_jsonb = EXCLUDED.recorded_torques_jsonb,
           notes = EXCLUDED.notes,
           updated_by_user_id = EXCLUDED.updated_by_user_id,
           updated_at = now()
         RETURNING *`,
        [
          session.shopId,
          roId,
          procedureId,
          body.job_id ?? null,
          JSON.stringify(body.completed_steps_jsonb),
          JSON.stringify(body.recorded_torques_jsonb),
          body.notes ?? null,
          session.userId,
        ],
      );
      const saved = upsert.rows[0]!;

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'ro_procedure_progress',
        entityId: String(saved.id),
        action: 'UPSERT_RO_PROCEDURE_PROGRESS',
        after: {
          ro_id: roId,
          procedure_id: procedureId,
          completed_steps: body.completed_steps_jsonb.length,
          recorded_torques: body.recorded_torques_jsonb.length,
        },
        ipAddress: request.ip,
      });

      return RoProcedureProgressDtoSchema.parse({
        id: saved.id,
        shop_id: saved.shop_id,
        ro_id: saved.ro_id,
        procedure_id: saved.procedure_id,
        job_id: saved.job_id ?? null,
        completed_steps_jsonb: Array.isArray(saved.completed_steps_jsonb)
          ? saved.completed_steps_jsonb
          : [],
        recorded_torques_jsonb: Array.isArray(saved.recorded_torques_jsonb)
          ? saved.recorded_torques_jsonb
          : [],
        notes: saved.notes ?? null,
        updated_by_user_id: saved.updated_by_user_id ?? null,
        updated_at: saved.updated_at ? toIso(saved.updated_at) : null,
      });
    });

    ctx.events.publish(session.shopId, 'ro.updated', { roId, procedureId });
    return reply.send({ progress });
  });

  // ============================================================================
  // Z59: DTC Diagnostic Trees & Confirmed Fixes
  // ============================================================================

  app.get('/v1/repair-info/dtc-trees', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      dtc_code?: string;
      make?: string;
      model?: string;
      q?: string;
    };

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = ['is_active = true'];
      const params: unknown[] = [];

      if (query.dtc_code?.trim()) {
        params.push(query.dtc_code.trim().toLowerCase());
        clauses.push(`lower(dtc_code) = $${params.length}`);
      }
      if (query.make?.trim()) {
        params.push(query.make.trim().toLowerCase());
        clauses.push(`(make IS NULL OR lower(make) = $${params.length})`);
      }
      if (query.model?.trim()) {
        params.push(query.model.trim().toLowerCase());
        clauses.push(`(model IS NULL OR lower(model) = $${params.length} OR $${params.length} ILIKE '%' || model || '%')`);
      }
      if (query.q?.trim()) {
        params.push(`%${query.q.trim()}%`);
        clauses.push(
          `(dtc_code ILIKE $${params.length} OR title ILIKE $${params.length} OR summary ILIKE $${params.length})`,
        );
      }

      const res = await client.query(
        `SELECT * FROM dtc_diagnostic_trees
         WHERE ${clauses.join(' AND ')}
         ORDER BY CASE WHEN shop_id IS NOT NULL THEN 0 ELSE 1 END,
                  CASE WHEN make IS NOT NULL THEN 0 ELSE 1 END,
                  dtc_code ASC
         LIMIT 100`,
        params,
      );
      const items = res.rows.map((r) => formatDtcTreeRow(r));
      const exactVehicleMatches = items.filter((t) => t.make !== null).length;
      const genericMatches = items.filter((t) => t.make === null).length;
      return {
        items,
        exact_vehicle_matches: exactVehicleMatches,
        generic_matches: genericMatches,
      };
    });

    return reply.send(out);
  });

  app.get('/v1/repair-info/dtc-trees/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);

    const tree = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query('SELECT * FROM dtc_diagnostic_trees WHERE id = $1', [id]);
      const row = res.rows[0];
      if (!row) {
        throw new ApiError(404, 'DTC_TREE_NOT_FOUND', 'DTC diagnostic tree not found');
      }
      return formatDtcTreeRow(row);
    });

    return reply.send({ tree });
  });

  app.get('/v1/repair-info/confirmed-fixes', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      dtc_code?: string;
      make?: string;
      model?: string;
      year?: string;
      q?: string;
      limit?: string;
      offset?: string;
    };

    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 25) || 25));
    const offset = Math.max(0, Number(query.offset ?? 0) || 0);
    const yearNum =
      query.year && Number.isFinite(Number(query.year)) ? Math.trunc(Number(query.year)) : null;

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const buildWhere = (includeVehicleFilters: boolean) => {
        const clauses: string[] = [];
        const params: unknown[] = [];

        if (query.dtc_code?.trim()) {
          params.push(query.dtc_code.trim().toLowerCase());
          clauses.push(`lower(dtc_code) = $${params.length}`);
        }
        if (includeVehicleFilters && query.make?.trim()) {
          params.push(query.make.trim().toLowerCase());
          clauses.push(`lower(make) = $${params.length}`);
        }
        if (includeVehicleFilters && query.model?.trim()) {
          params.push(query.model.trim().toLowerCase());
          clauses.push(`lower(model) = $${params.length}`);
        }
        if (includeVehicleFilters && yearNum !== null) {
          params.push(yearNum);
          clauses.push(
            `(year_from IS NULL OR year_from <= $${params.length}) AND (year_to IS NULL OR year_to >= $${params.length})`,
          );
        }
        if (query.q?.trim()) {
          params.push(`%${query.q.trim()}%`);
          clauses.push(
            `(dtc_code ILIKE $${params.length} OR make ILIKE $${params.length} OR model ILIKE $${params.length} OR symptom ILIKE $${params.length} OR fix_title ILIKE $${params.length})`,
          );
        }
        return {
          whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
          params,
        };
      };

      const primary = buildWhere(true);
      const countRes = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM confirmed_fixes ${primary.whereSql}`,
        primary.params,
      );
      let listRes = await client.query(
        `SELECT * FROM confirmed_fixes ${primary.whereSql}
         ORDER BY success_count DESC, last_confirmed_at DESC
         LIMIT $${primary.params.length + 1} OFFSET $${primary.params.length + 2}`,
        [...primary.params, limit, offset],
      );
      let total = Number(countRes.rows[0]?.total ?? '0');
      let crossVehicleReference = false;

      if (
        listRes.rows.length === 0 &&
        (query.dtc_code?.trim() || query.q?.trim()) &&
        (query.make?.trim() || query.model?.trim() || yearNum !== null)
      ) {
        const fallback = buildWhere(false);
        const fbCount = await client.query<{ total: string }>(
          `SELECT count(*) AS total FROM confirmed_fixes ${fallback.whereSql}`,
          fallback.params,
        );
        listRes = await client.query(
          `SELECT * FROM confirmed_fixes ${fallback.whereSql}
           ORDER BY success_count DESC, last_confirmed_at DESC
           LIMIT $${fallback.params.length + 1} OFFSET $${fallback.params.length + 2}`,
          [...fallback.params, limit, offset],
        );
        total = Number(fbCount.rows[0]?.total ?? '0');
        crossVehicleReference = listRes.rows.length > 0;
      }

      return {
        items: listRes.rows.map((r) => ({
          ...formatConfirmedFixRow(r),
          ...(crossVehicleReference ? { cross_vehicle_reference: true } : {}),
        })),
        total,
        cross_vehicle_reference: crossVehicleReference,
      };
    });

    return reply.send(data);
  });

  app.post('/v1/repair-info/confirmed-fixes', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateConfirmedFixBodySchema.parse(request.body ?? {});

    const confirmed_fix = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const ins = await client.query(
        `INSERT INTO confirmed_fixes (
           shop_id, dtc_code, make, model, year_from, year_to, engine,
           symptom, fix_title, verified_parts_jsonb, median_labor_hours,
           success_count, is_auto_harvested, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10::jsonb, $11,
           $12, false, $13
         ) RETURNING *`,
        [
          session.shopId,
          body.dtc_code,
          body.make,
          body.model,
          body.year_from ?? null,
          body.year_to ?? null,
          body.engine ?? null,
          body.symptom,
          body.fix_title,
          JSON.stringify(body.verified_parts_jsonb),
          body.median_labor_hours.toFixed(2),
          body.success_count,
          session.userId,
        ],
      );
      const saved = ins.rows[0]!;
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'confirmed_fix',
        entityId: String(saved.id),
        action: 'CREATE_CONFIRMED_FIX',
        after: { dtc_code: body.dtc_code, fix_title: body.fix_title },
        ipAddress: request.ip,
      });
      return formatConfirmedFixRow(saved);
    });

    ctx.events.publish(session.shopId, 'repair_info.updated', {
      confirmedFixId: confirmed_fix.id,
    });
    return reply.code(201).send({ confirmed_fix });
  });

  app.post('/v1/repair-info/confirmed-fixes/:id/add-to-ro', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = AddConfirmedFixToRoBodySchema.parse(request.body ?? {});

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query<{
        id: string;
        shop_id: string;
        customer_id: string;
        vehicle_id: string;
        lane_status: string;
        lead_tech_user_id: string | null;
        version: number;
      }>(
        `SELECT id, shop_id, customer_id, vehicle_id, lane_status, lead_tech_user_id, version
         FROM repair_orders
         WHERE id = $1
         FOR UPDATE`,
        [body.ro_id],
      );
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }
      if (
        ro.lane_status === 'INVOICED' ||
        ro.lane_status === 'CLOSED' ||
        ro.lane_status === 'VOIDED'
      ) {
        throw new ApiError(422, 'RO_LOCKED', `Cannot add confirmed fix to ${ro.lane_status} RO`);
      }
      if (body.expected_version !== undefined && ro.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Repair order version mismatch', {
          current_version: ro.version,
        });
      }

      const fixRes = await client.query('SELECT * FROM confirmed_fixes WHERE id = $1', [id]);
      const fixRow = fixRes.rows[0];
      if (!fixRow) {
        throw new ApiError(404, 'CONFIRMED_FIX_NOT_FOUND', 'Confirmed fix not found');
      }
      const fix = formatConfirmedFixRow(fixRow);

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        ro.customer_id,
        ro.vehicle_id,
      );

      const jobSortRes = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM jobs WHERE ro_id = $1',
        [ro.id],
      );
      const nextJobSort = (jobSortRes.rows[0]?.max_sort ?? 0) + 1;
      const jobTitle = body.job_title?.trim() || fix.fix_title;

      const jobRes = await client.query<{ id: string }>(
        `INSERT INTO jobs (
           shop_id, ro_id, option_tier, title, customer_description, tech_user_id, sort_order
         ) VALUES ($1, $2, 'SINGLE', $3, $4, $5, $6)
         RETURNING id`,
        [
          session.shopId,
          ro.id,
          jobTitle,
          `Confirmed fix for ${fix.dtc_code}: ${fix.symptom}`.slice(0, 500),
          ro.lead_tech_user_id,
          nextJobSort,
        ],
      );
      const jobId = jobRes.rows[0]!.id;

      const lineSortRes = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM line_items WHERE ro_id = $1',
        [ro.id],
      );
      let nextLineSort = (lineSortRes.rows[0]?.max_sort ?? 0) + 1;
      let addedLinesCount = 0;

      const laborResolved = resolveNewLineItemFinancials({
        lineType: 'REPAIR_LABOR',
        qty: 1,
        billedHours: fix.median_labor_hours,
        unitCostCents: 0,
        pricingCtx,
        customerLaborMatrix: custVehPricing.customerLaborMatrix,
        customerPartsMatrix: custVehPricing.customerPartsMatrix,
        vehicleOverrideRateCents: custVehPricing.vehicleOverrideRateCents,
      });

      await client.query(
        `INSERT INTO line_items (
           shop_id, ro_id, job_id, line_type, part_condition, description,
           qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
           core_cost_cents, core_price_cents, discount_cents, line_subtotal_cents,
           is_taxable, tax_category, labor_rate_cents, matrix_tier_label, tech_user_id, sort_order
         ) VALUES (
           $1, $2, $3, 'REPAIR_LABOR', 'NONE', $4,
           '1.0000', $5, '0.00', 0, $6,
           0, 0, 0, $7,
           $8, $9, $10, $11, $12, $13
         )`,
        [
          session.shopId,
          ro.id,
          jobId,
          `${jobTitle} (Labor)`,
          fix.median_labor_hours.toFixed(2),
          laborResolved.unitPriceCents.toString(),
          laborResolved.lineSubtotalCents.toString(),
          laborResolved.isTaxable,
          laborResolved.taxCategory,
          laborResolved.laborRateCents.toString(),
          laborResolved.matrixTierLabel,
          ro.lead_tech_user_id,
          nextLineSort,
        ],
      );
      nextLineSort += 1;
      addedLinesCount += 1;

      // Guardrail #2 (Part XXV): keep generated PART lines inventory_item_id: null and pass explicit unitPriceCents
      for (const part of fix.verified_parts_jsonb) {
        const partUnitPrice = part.unit_price_cents ?? 0;
        const partResolved = resolveNewLineItemFinancials({
          lineType: 'PART',
          qty: part.qty,
          billedHours: 0,
          unitCostCents: 0,
          unitPriceCents: partUnitPrice,
          pricingCtx,
          customerLaborMatrix: custVehPricing.customerLaborMatrix,
          customerPartsMatrix: custVehPricing.customerPartsMatrix,
          vehicleOverrideRateCents: custVehPricing.vehicleOverrideRateCents,
        });

        await client.query(
          `INSERT INTO line_items (
             shop_id, ro_id, job_id, line_type, part_condition, description,
             sku, brand, inventory_item_id, qty, billed_hours, flagged_hours,
             unit_cost_cents, unit_price_cents, core_cost_cents, core_price_cents,
             discount_cents, line_subtotal_cents, is_taxable, tax_category,
             labor_rate_cents, matrix_tier_label, tech_user_id, sort_order
           ) VALUES (
             $1, $2, $3, 'PART', 'NEW', $4,
             $5, $6, NULL, $7, '0.00', '0.00',
             0, $8, 0, 0,
             0, $9, $10, $11,
             $12, $13, $14, $15
           )`,
          [
            session.shopId,
            ro.id,
            jobId,
            part.description,
            part.sku ?? null,
            part.brand ?? null,
            part.qty.toFixed(4),
            partResolved.unitPriceCents.toString(),
            partResolved.lineSubtotalCents.toString(),
            partResolved.isTaxable,
            partResolved.taxCategory,
            partResolved.laborRateCents.toString(),
            partResolved.matrixTierLabel,
            ro.lead_tech_user_id,
            nextLineSort,
          ],
        );
        nextLineSort += 1;
        addedLinesCount += 1;
      }

      const updRo = await client.query<{ version: number }>(
        `UPDATE repair_orders
         SET version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING version`,
        [ro.id],
      );
      const nextVersion = updRo.rows[0]!.version;

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'repair_order',
        entityId: ro.id,
        action: 'ADD_CONFIRMED_FIX_TO_RO',
        after: {
          confirmed_fix_id: fix.id,
          job_id: jobId,
          added_lines_count: addedLinesCount,
          version: nextVersion,
        },
        ipAddress: request.ip,
      });

      return {
        ok: true,
        job_id: jobId,
        ro_id: ro.id,
        added_lines_count: addedLinesCount,
        version: nextVersion,
      };
    });

    ctx.events.publish(session.shopId, 'ro.updated', { roId: result.ro_id });
    return reply.code(201).send(result);
  });

  // ============================================================================
  // Commercial Adapter Hydration (428 LIVE gate + SANDBOX preview)
  // ============================================================================

  app.post('/v1/repair-info/commercial/hydrate', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CommercialHydrateBodySchema.parse(request.body ?? {});

    const targetStatus = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const statuses = await resolveCommercialLaborStatuses(client, ctx, session.shopId);
      const found = statuses.find((s) => s.provider === body.provider);
      if (!found) {
        throw new ApiError(
          404,
          'UNSUPPORTED_LABOR_PROVIDER',
          `Unsupported commercial labor provider "${body.provider}"`,
        );
      }
      return found;
    });

    if (body.mode === 'SANDBOX') {
      const sandbox = buildSandboxHydrateEntries(body.provider, body);
      return reply.send(
        CommercialHydrateResponseSchema.parse({
          provider: body.provider,
          mode: 'SANDBOX',
          is_sandbox: true,
          sandbox_warning: SANDBOX_WARNING_BANNER,
          ...sandbox,
        }),
      );
    }

    if (!targetStatus.configured || !targetStatus.creds) {
      throw new ApiError(
        428,
        'PARTNER_CREDENTIALS_REQUIRED',
        `${targetStatus.name} requires partner credentials configured in Shop Settings`,
        {
          provider: targetStatus.provider,
          missing_fields: targetStatus.missing_fields,
          configured: false,
          sandbox_available: true,
        },
      );
    }

    const creds = targetStatus.creds;
    const baseUrl =
      creds['base_url']?.trim() ||
      creds['baseUrl']?.trim() ||
      PROVIDER_DEFAULT_BASE_URL[body.provider];
    assertOfficialLaborApiHost(baseUrl);

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body.provider === 'motor_daas') {
      headers['X-Motor-Api-Key'] = creds['api_key'] || creds['apiKey'] || '';
      headers['X-Motor-Partner-Id'] =
        creds['partner_id'] || creds['partnerId'] || creds['secret_key'] || '';
    } else if (body.provider === 'autodata') {
      if (creds['api_key'] || creds['apiKey']) {
        headers['X-Autodata-Api-Key'] = creds['api_key'] || creds['apiKey'] || '';
      } else {
        const basic = Buffer.from(
          `${creds['client_id'] || creds['clientId'] || ''}:${creds['client_secret'] || creds['clientSecret'] || ''}`,
          'utf8',
        ).toString('base64');
        headers['Authorization'] = `Basic ${basic}`;
      }
    } else {
      headers['X-HaynesPro-Key'] = creds['api_key'] || creds['apiKey'] || '';
      headers['X-Distributor-Id'] =
        creds['distributor_id'] || creds['distributorId'] || creds['username'] || '';
    }

    const qs = new URLSearchParams({
      year: String(body.year),
      make: body.make,
      model: body.model,
      q: body.keyword,
    });
    if (body.engine) qs.set('engine', body.engine);
    if (body.vin) qs.set('vin', body.vin);
    if (body.system) qs.set('system', body.system);

    const source = PROVIDER_DISPLAY_SOURCE[body.provider];
    const procedures: CommercialProcedureEntry[] = [];
    const wiring_diagrams: CommercialWiringDiagramEntry[] = [];
    const component_locations: CommercialComponentLocationEntry[] = [];

    const prefix = body.provider === 'haynespro' ? '/rest/v1' : '/v1';

    if (body.kind === 'all' || body.kind === 'procedure') {
      const res = await fetchFn(`${baseUrl}${prefix}/procedures?${qs.toString()}`, {
        method: 'GET',
        headers,
      });
      if (!res.ok) {
        throw new ApiError(502, 'COMMERCIAL_API_ERROR', `${targetStatus.name} procedures HTTP ${res.status}`);
      }
      const json = (await res.json()) as { procedures?: Array<Partial<CommercialProcedureEntry>> };
      for (const item of json.procedures ?? []) {
        procedures.push({
          source,
          title: item.title ?? 'Commercial Repair Procedure',
          system_category: item.system_category ?? 'GENERAL',
          estimated_hours: Number(item.estimated_hours ?? 1),
          cautions: item.cautions ?? [],
          special_tools: item.special_tools ?? [],
          torque_specs: item.torque_specs ?? [],
          steps: item.steps ?? [],
          is_sandbox: false,
          sandbox_warning: null,
        });
      }
    }

    if (body.kind === 'all' || body.kind === 'wiring') {
      const res = await fetchFn(`${baseUrl}${prefix}/wiring-diagrams?${qs.toString()}`, {
        method: 'GET',
        headers,
      });
      if (!res.ok) {
        throw new ApiError(502, 'COMMERCIAL_API_ERROR', `${targetStatus.name} wiring HTTP ${res.status}`);
      }
      const json = (await res.json()) as { diagrams?: Array<Partial<CommercialWiringDiagramEntry>> };
      for (const item of json.diagrams ?? []) {
        const check = validateAndSanitizeWiringSvg(item.svg_content ?? '');
        if (!check.ok) {
          throw new ApiError(422, 'UNSAFE_SVG_CONTENT', check.reason);
        }
        wiring_diagrams.push({
          source,
          title: item.title ?? 'Commercial Wiring Diagram',
          system_category: item.system_category ?? 'GENERAL',
          svg_content: check.sanitizedSvg,
          pinouts: item.pinouts ?? [],
          wire_legend: item.wire_legend ?? [],
          is_sandbox: false,
          sandbox_warning: null,
        });
      }
    }

    if (body.kind === 'all' || body.kind === 'locations') {
      const res = await fetchFn(`${baseUrl}${prefix}/component-locations?${qs.toString()}`, {
        method: 'GET',
        headers,
      });
      if (!res.ok) {
        throw new ApiError(502, 'COMMERCIAL_API_ERROR', `${targetStatus.name} locations HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        locations?: Array<Partial<CommercialComponentLocationEntry>>;
      };
      for (const item of json.locations ?? []) {
        component_locations.push({
          source,
          component_name: item.component_name ?? 'Sensor / Module',
          connector_id: item.connector_id ?? null,
          bay_zone: item.bay_zone ?? 'Engine Compartment',
          access_notes: item.access_notes ?? '',
          harness_route: item.harness_route ?? null,
          is_sandbox: false,
          sandbox_warning: null,
        });
      }
    }

    return reply.send(
      CommercialHydrateResponseSchema.parse({
        provider: body.provider,
        mode: 'LIVE',
        is_sandbox: false,
        sandbox_warning: null,
        procedures,
        wiring_diagrams,
        component_locations,
      }),
    );
  });
}
