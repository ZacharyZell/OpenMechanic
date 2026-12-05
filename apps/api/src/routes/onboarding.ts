import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  ApplyStarterPacksRequestSchema,
  ApplyStarterPacksResponseSchema,
  OnboardingSignalsDtoSchema,
  OnboardingStateResponseSchema,
  OnboardingStepIdSchema,
  OnboardingStepIdValues,
  OnboardingStepSummarySchema,
  UpdateOnboardingStateRequestSchema,
  type OnboardingSignalsDto,
  type OnboardingStateResponse,
  type OnboardingStepId,
  type OnboardingStepStatus,
  type OnboardingStepSummary,
} from '@openmechanic/contracts';
import { appendAuditLog, requireAuth } from '../auth.js';
import { requireAnyPermission, requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toBigInt } from '../financial-service.js';

interface StepDescriptor {
  step_id: OnboardingStepId;
  title: string;
  description: string;
  estimated_seconds: number;
  required: boolean;
}

const STEP_DESCRIPTORS: readonly StepDescriptor[] = [
  {
    step_id: 'shop_profile',
    title: 'Shop Identity & Compliance',
    description: 'Shop name, phone, address, compliance profile, and logo.',
    estimated_seconds: 60,
    required: true,
  },
  {
    step_id: 'rates_and_jobs',
    title: 'Rates, Markup & Canned Jobs',
    description: 'Hourly labor rate, sales tax, graduated parts matrix, and starter canned jobs.',
    estimated_seconds: 60,
    required: true,
  },
  {
    step_id: 'team_and_schedule',
    title: 'Hours, Bays & Team',
    description: 'Business hours, service bay labels, and active shop team members.',
    estimated_seconds: 60,
    required: true,
  },
  {
    step_id: 'accounting_and_payments',
    title: 'QuickBooks & Payments',
    description: '1-click QuickBooks Online OAuth 2.0, chart-of-accounts mapping, and Stripe.',
    estimated_seconds: 90,
    required: false,
  },
  {
    step_id: 'parts_and_repair_data',
    title: 'Parts & Repair Data',
    description: 'NHTSA VIN/recalls, repair data deep-links, wholesale ordering, and manuals.',
    estimated_seconds: 60,
    required: false,
  },
  {
    step_id: 'data_migration',
    title: 'Import Old Shop Data',
    description: 'Import existing customers, vehicles, and legacy RO history via CSV/JSON.',
    estimated_seconds: 90,
    required: false,
  },
  {
    step_id: 'launch_ready',
    title: 'Review & Launch Counter',
    description: 'Review shop readiness scorecard and launch the live Counter Dispatch board.',
    estimated_seconds: 30,
    required: true,
  },
] as const;

interface StarterPartsTier {
  minCostCents: number;
  maxCostCents: number | null;
  multiplierBps: number;
  label: string;
}

const STARTER_PARTS_MATRIX_NAME = 'Industry Standard Graduated Matrix';
const STARTER_PARTS_MIN_GP_FLOOR_BPS = 4000;
const STARTER_PARTS_TIERS: readonly StarterPartsTier[] = [
  {
    minCostCents: 0,
    maxCostCents: 500,
    multiplierBps: 30000,
    label: 'Fasteners, Bulbs & Gaskets ($0-$5)',
  },
  {
    minCostCents: 500,
    maxCostCents: 2500,
    multiplierBps: 24000,
    label: 'Filters, Belts & Sensors ($5-$25)',
  },
  {
    minCostCents: 2500,
    maxCostCents: 10000,
    multiplierBps: 19000,
    label: 'Pads, Rotors & Coils ($25-$100)',
  },
  {
    minCostCents: 10000,
    maxCostCents: 30000,
    multiplierBps: 17000,
    label: 'Alternators, Calipers & Struts ($100-$300)',
  },
  {
    minCostCents: 30000,
    maxCostCents: null,
    multiplierBps: 16700,
    label: 'Major Assemblies ($300+)',
  },
];

interface StarterCannedJobLineSpec {
  lineType:
    | 'PART'
    | 'REPAIR_LABOR'
    | 'DIAGNOSTIC_LABOR'
    | 'SUBLET'
    | 'SHOP_SUPPLY'
    | 'HAZMAT_FEE'
    | 'TIRE_FEE'
    | 'CORE_DEPOSIT'
    | 'DISCOUNT';
  description: string;
  qty: string;
  billedHours: number;
  billedHoursStr: string;
  fixedCostCents: bigint;
  fixedPriceCents: bigint;
  isPlaceholder: boolean;
}

interface StarterCannedJobSpec {
  code: string;
  title: string;
  category: string;
  customerDescription: string;
  defaultHours: string;
  isSmartJob: boolean;
  lines: readonly StarterCannedJobLineSpec[];
}

const STARTER_CANNED_JOBS: readonly StarterCannedJobSpec[] = [
  {
    code: 'OIL-SYN',
    title: 'Full Synthetic Oil Service & 27-Pt Safety DVI',
    category: 'MAINTENANCE',
    customerDescription:
      'Drain engine oil, install new oil filter, refill with full synthetic oil, reset service monitor, and complete 27-point safety inspection.',
    defaultHours: '0.60',
    isSmartJob: true,
    lines: [
      {
        lineType: 'PART',
        description: 'Full Synthetic Motor Oil (5 qt)',
        qty: '5.0000',
        billedHours: 0,
        billedHoursStr: '0.00',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: true,
      },
      {
        lineType: 'PART',
        description: 'Spin-On / Cartridge Oil Filter',
        qty: '1.0000',
        billedHours: 0,
        billedHoursStr: '0.00',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: true,
      },
      {
        lineType: 'REPAIR_LABOR',
        description: 'Drain/Refill Oil, Replace Filter & 27-Pt DVI',
        qty: '1.0000',
        billedHours: 0.6,
        billedHoursStr: '0.60',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: false,
      },
      {
        lineType: 'HAZMAT_FEE',
        description: 'Waste Oil & Filter Disposal',
        qty: '1.0000',
        billedHours: 0,
        billedHoursStr: '0.00',
        fixedCostCents: 0n,
        fixedPriceCents: 450n,
        isPlaceholder: false,
      },
    ],
  },
  {
    code: 'DIAG-CHK',
    title: 'Check Engine Light & Computer Diagnostic (L1)',
    category: 'DIAGNOSTICS',
    customerDescription:
      'Perform full-system OBD-II scan, review live sensor data, check technical service bulletins, and test primary fault circuit.',
    defaultHours: '1.00',
    isSmartJob: false,
    lines: [
      {
        lineType: 'DIAGNOSTIC_LABOR',
        description: 'OBD-II Scan, Live Data & Circuit Testing',
        qty: '1.0000',
        billedHours: 1.0,
        billedHoursStr: '1.00',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: false,
      },
    ],
  },
  {
    code: 'BRK-FRT',
    title: 'Front Brake Pads & Rotors Service',
    category: 'BRAKES',
    customerDescription:
      'Replace front brake pads and rotors, clean and lubricate caliper slide pins, inspect brake hoses/fluid, and torque lug nuts to spec.',
    defaultHours: '1.60',
    isSmartJob: true,
    lines: [
      {
        lineType: 'PART',
        description: 'Front Ceramic Brake Pad Set',
        qty: '1.0000',
        billedHours: 0,
        billedHoursStr: '0.00',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: true,
      },
      {
        lineType: 'PART',
        description: 'Front Coated Brake Rotors',
        qty: '2.0000',
        billedHours: 0,
        billedHoursStr: '0.00',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: true,
      },
      {
        lineType: 'REPAIR_LABOR',
        description: 'R&R Front Pads/Rotors, Clean & Lube Slides',
        qty: '1.0000',
        billedHours: 1.6,
        billedHoursStr: '1.60',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: false,
      },
      {
        lineType: 'SHOP_SUPPLY',
        description: 'Brake Cleaner & Caliper Hardware Lube',
        qty: '1.0000',
        billedHours: 0,
        billedHoursStr: '0.00',
        fixedCostCents: 0n,
        fixedPriceCents: 1200n,
        isPlaceholder: false,
      },
    ],
  },
  {
    code: 'TIRE-ROT',
    title: '4-Wheel Tire Rotation, Balance & Tread Check',
    category: 'TIRES',
    customerDescription:
      'Rotate all four tires per manufacturer pattern, check wheel balance, adjust cold inflation pressures, and record tread depths.',
    defaultHours: '0.70',
    isSmartJob: false,
    lines: [
      {
        lineType: 'REPAIR_LABOR',
        description: 'Rotate, Spin-Balance & Set Cold Tire Pressures',
        qty: '1.0000',
        billedHours: 0.7,
        billedHoursStr: '0.70',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: false,
      },
    ],
  },
  {
    code: 'BATT-SVC',
    title: 'Battery Test, Replacement & Charging Check',
    category: 'ELECTRICAL',
    customerDescription:
      'Load test battery, alternator, and starter; clean terminal posts; replace automotive battery and register BMS if required.',
    defaultHours: '0.50',
    isSmartJob: true,
    lines: [
      {
        lineType: 'PART',
        description: 'Automotive Replacement Battery',
        qty: '1.0000',
        billedHours: 0,
        billedHoursStr: '0.00',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: true,
      },
      {
        lineType: 'CORE_DEPOSIT',
        description: 'Refundable Battery Core Deposit',
        qty: '1.0000',
        billedHours: 0,
        billedHoursStr: '0.00',
        fixedCostCents: 0n,
        fixedPriceCents: 2200n,
        isPlaceholder: false,
      },
      {
        lineType: 'REPAIR_LABOR',
        description: 'Load Test Alternator/Starter & Replace Battery',
        qty: '1.0000',
        billedHours: 0.5,
        billedHoursStr: '0.50',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: false,
      },
    ],
  },
  {
    code: 'AC-SERV',
    title: 'A/C Performance Check, Evacuate & Recharge',
    category: 'HVAC',
    customerDescription:
      'Recover remaining refrigerant, perform deep vacuum leak check, inject UV leak dye, and recharge A/C system to underhood spec.',
    defaultHours: '1.20',
    isSmartJob: true,
    lines: [
      {
        lineType: 'PART',
        description: 'Refrigerant & UV Leak Dye',
        qty: '1.0000',
        billedHours: 0,
        billedHoursStr: '0.00',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: true,
      },
      {
        lineType: 'REPAIR_LABOR',
        description: 'Recover, Vacuum Leak Test & Recharge to Spec',
        qty: '1.0000',
        billedHours: 1.2,
        billedHoursStr: '1.20',
        fixedCostCents: 0n,
        fixedPriceCents: 0n,
        isPlaceholder: false,
      },
    ],
  },
];

/**
 * Computes exact integer cents for a billed-hours labor line from an hourly
 * base rate in cents using BigInt half-up rounding (zero floating-point drift).
 */
export function scaleLaborCentsBigInt(baseRateCents: bigint, billedHours: number): bigint {
  const safeRate = baseRateCents < 0n ? 0n : baseRateCents;
  const hundredths = BigInt(Math.max(0, Math.round(billedHours * 100)));
  return (safeRate * hundredths + 50n) / 100n;
}

function parseStepArray(raw: unknown): OnboardingStepId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<OnboardingStepId>();
  for (const entry of raw) {
    const parsed = OnboardingStepIdSchema.safeParse(entry);
    if (parsed.success) {
      seen.add(parsed.data);
    }
  }
  return Array.from(seen);
}

function parsePlainRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = v;
  }
  return out;
}

function hasPopulatedBusinessHours(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return false;
  }
  for (const val of Object.values(raw)) {
    if (typeof val === 'string' && val.trim().length > 0) return true;
    if (val && typeof val === 'object') return true;
  }
  return false;
}

function toIsoOrNull(raw: unknown): string | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function isStepInSet(steps: readonly OnboardingStepId[], id: OnboardingStepId): boolean {
  return steps.includes(id);
}

function formatHourlyUsd(cents: number): string {
  const dollars = (cents / 100).toFixed(2);
  return `$${dollars}/hr`;
}

/**
 * Pure read deriving live tenant onboarding signals across real operational tables
 * merged with persisted `shop_onboarding_state`. Never inserts or updates rows.
 */
export async function loadOnboardingStateSnapshot(
  client: PoolClient,
  shopId: string,
): Promise<OnboardingStateResponse> {
  const shopRes = await client.query<{
    name: string | null;
    phone: string | null;
    address: string | null;
    state_code: string | null;
    compliance_profile: string | null;
    state_reg_number: string | null;
    epa_number: string | null;
    bay_labels_jsonb: unknown;
    business_hours_jsonb: unknown;
    repair_data_url_template: string | null;
    logo_storage_key: string | null;
  }>(
    `SELECT name, phone, address, state_code, compliance_profile,
            state_reg_number, epa_number, bay_labels_jsonb, business_hours_jsonb,
            repair_data_url_template, logo_storage_key
     FROM shops
     WHERE id = $1
     LIMIT 1`,
    [shopId],
  );
  const shop = shopRes.rows[0];

  const laborRes = await client.query<{ base_rate_cents: string | number }>(
    `SELECT base_rate_cents
     FROM labor_matrices
     WHERE shop_id = $1
     ORDER BY is_default DESC, created_at ASC
     LIMIT 1`,
    [shopId],
  );

  const taxRes = await client.query<{ combined_rate_ppm: number }>(
    `SELECT combined_rate_ppm
     FROM tax_jurisdiction_profiles
     WHERE shop_id = $1
     ORDER BY is_default DESC, created_at ASC
     LIMIT 1`,
    [shopId],
  );

  const partsRes = await client.query<{
    mode: string;
    min_gp_floor_bps: number;
    tiers_jsonb: unknown;
  }>(
    `SELECT mode, min_gp_floor_bps, tiers_jsonb
     FROM parts_matrices
     WHERE shop_id = $1
     ORDER BY is_default DESC, created_at ASC
     LIMIT 1`,
    [shopId],
  );

  const cannedJobsRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM canned_jobs WHERE shop_id = $1 AND is_active = true`,
    [shopId],
  );

  const teamRes = await client.query<{ cnt: number }>(
    `SELECT count(DISTINCT usr.user_id)::int AS cnt
     FROM user_shop_roles usr
     JOIN users u ON u.id = usr.user_id
     WHERE usr.shop_id = $1 AND u.is_active = true`,
    [shopId],
  );

  const integrationsRes = await client.query<{
    provider: string;
    is_active: boolean;
    has_config: boolean;
  }>(
    `SELECT provider, is_active, (encrypted_config_jsonb IS NOT NULL) AS has_config
     FROM shop_integrations
     WHERE shop_id = $1`,
    [shopId],
  );

  const qboSettingsRes = await client.query<{ coa_mapping_jsonb: unknown }>(
    `SELECT coa_mapping_jsonb FROM qbo_sync_settings WHERE shop_id = $1 LIMIT 1`,
    [shopId],
  );

  const vendorsRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM vendors WHERE shop_id = $1`,
    [shopId],
  );

  const vehicleSpecsRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM vehicle_service_specs`,
  );

  const fsmRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM shop_fsm_documents WHERE shop_id = $1`,
    [shopId],
  );

  const customersRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM customers WHERE shop_id = $1`,
    [shopId],
  );

  const vehiclesRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM vehicles WHERE shop_id = $1`,
    [shopId],
  );

  const inventoryRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM inventory_items WHERE shop_id = $1`,
    [shopId],
  );

  const repairOrdersRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM repair_orders WHERE shop_id = $1`,
    [shopId],
  );

  const legacyRoRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM legacy_ro_archive WHERE shop_id = $1`,
    [shopId],
  );

  const stateRes = await client.query<{
    current_step: string;
    completed_steps_jsonb: unknown;
    skipped_steps_jsonb: unknown;
    dismissed_at: Date | string | null;
    completed_at: Date | string | null;
    starter_packs_applied_at: Date | string | null;
    metadata_jsonb: unknown;
    updated_at: Date | string | null;
  }>(
    `SELECT current_step, completed_steps_jsonb, skipped_steps_jsonb,
            dismissed_at, completed_at, starter_packs_applied_at,
            metadata_jsonb, updated_at
     FROM shop_onboarding_state
     WHERE shop_id = $1
     LIMIT 1`,
    [shopId],
  );

  const activeProviders = new Set<string>();
  for (const row of integrationsRes.rows) {
    if (row.is_active && row.has_config) {
      activeProviders.add(row.provider);
    }
  }

  const coaObj = parsePlainRecord(qboSettingsRes.rows[0]?.coa_mapping_jsonb);
  const qboCoaMappedCount = Object.values(coaObj).filter(
    (v) => typeof v === 'string' && v.trim().length > 0,
  ).length;

  const partsRow = partsRes.rows[0];
  const partsTiers = Array.isArray(partsRow?.tiers_jsonb) ? partsRow.tiers_jsonb : [];
  const bayLabels = Array.isArray(shop?.bay_labels_jsonb) ? shop.bay_labels_jsonb : [];

  const laborRateCents = Number(toBigInt(laborRes.rows[0]?.base_rate_cents ?? 0));
  const taxRatePpm = Math.max(0, Number(taxRes.rows[0]?.combined_rate_ppm ?? 0));
  const cannedJobsCount = Number(cannedJobsRes.rows[0]?.cnt ?? 0);
  const bayCount = bayLabels.length;
  const teamCount = Number(teamRes.rows[0]?.cnt ?? 0);
  const vendorsCount = Number(vendorsRes.rows[0]?.cnt ?? 0);
  const vehicleSpecsCount = Number(vehicleSpecsRes.rows[0]?.cnt ?? 0);
  const fsmDocumentsCount = Number(fsmRes.rows[0]?.cnt ?? 0);
  const customersCount = Number(customersRes.rows[0]?.cnt ?? 0);
  const vehiclesCount = Number(vehiclesRes.rows[0]?.cnt ?? 0);
  const inventoryCount = Number(inventoryRes.rows[0]?.cnt ?? 0);
  const repairOrdersCount = Number(repairOrdersRes.rows[0]?.cnt ?? 0);
  const legacyRoArchiveCount = Number(legacyRoRes.rows[0]?.cnt ?? 0);

  const qboConnected = activeProviders.has('quickbooks') || qboCoaMappedCount > 0;
  const stripeConfigured = activeProviders.has('stripe');
  const twilioConfigured = activeProviders.has('twilio');
  const wholesalePartsConfigured =
    activeProviders.has('partstech') ||
    activeProviders.has('worldpac') ||
    activeProviders.has('nexpart');
  const repairDataTemplateConfigured = Boolean(shop?.repair_data_url_template?.trim());
  const commercialLaborDataConfigured =
    activeProviders.has('motor_daas') ||
    activeProviders.has('autodata') ||
    activeProviders.has('haynespro');

  const signals: OnboardingSignalsDto = OnboardingSignalsDtoSchema.parse({
    shop_configured:
      Boolean(shop?.name?.trim()) &&
      Boolean(shop?.state_code?.trim()) &&
      (Boolean(shop?.phone?.trim()) || Boolean(shop?.address?.trim())),
    has_logo: Boolean(shop?.logo_storage_key),
    has_compliance_reg: Boolean(shop?.state_reg_number?.trim() || shop?.epa_number?.trim()),
    labor_rate_cents: Math.max(0, laborRateCents),
    tax_rate_ppm: taxRatePpm,
    has_parts_matrix_tiers: partsTiers.length > 0,
    parts_matrix_mode: partsRow?.mode ?? null,
    parts_min_gp_floor_bps: Math.max(0, Number(partsRow?.min_gp_floor_bps ?? 0)),
    canned_jobs_count: cannedJobsCount,
    has_business_hours: hasPopulatedBusinessHours(shop?.business_hours_jsonb),
    bay_count: bayCount,
    team_count: teamCount,
    qbo_connected: qboConnected,
    qbo_coa_mapped_count: qboCoaMappedCount,
    stripe_configured: stripeConfigured,
    twilio_configured: twilioConfigured,
    wholesale_parts_configured: wholesalePartsConfigured,
    repair_data_template_configured: repairDataTemplateConfigured,
    commercial_labor_data_configured: commercialLaborDataConfigured,
    fsm_documents_count: fsmDocumentsCount,
    customers_count: customersCount,
    vehicles_count: vehiclesCount,
    legacy_ro_archive_count: legacyRoArchiveCount,
  });

  const persisted = stateRes.rows[0];
  const parsedCurrent = OnboardingStepIdSchema.safeParse(persisted?.current_step);
  const currentStep: OnboardingStepId = parsedCurrent.success
    ? parsedCurrent.data
    : 'shop_profile';
  const completedSteps = parseStepArray(persisted?.completed_steps_jsonb);
  const skippedSteps = parseStepArray(persisted?.skipped_steps_jsonb);
  const dismissedAt = toIsoOrNull(persisted?.dismissed_at);
  const completedAt = toIsoOrNull(persisted?.completed_at);
  const starterPacksAppliedAt = toIsoOrNull(persisted?.starter_packs_applied_at);
  const updatedAt = toIsoOrNull(persisted?.updated_at);
  const metadata = parsePlainRecord(persisted?.metadata_jsonb);

  const autoMap: Record<OnboardingStepId, { detected: boolean; reasons: string[] }> = {
    shop_profile: {
      detected: signals.shop_configured,
      reasons: [
        ...(signals.shop_configured ? [`Shop details saved (${shop?.state_code ?? ''})`] : []),
        ...(signals.has_logo ? ['Shop logo uploaded'] : []),
        ...(signals.has_compliance_reg ? ['State / EPA registration saved'] : []),
      ],
    },
    rates_and_jobs: {
      detected:
        signals.labor_rate_cents > 0 &&
        signals.has_parts_matrix_tiers &&
        signals.canned_jobs_count >= 1,
      reasons: [
        ...(signals.labor_rate_cents > 0
          ? [`Labor ${formatHourlyUsd(signals.labor_rate_cents)}`]
          : []),
        ...(signals.has_parts_matrix_tiers
          ? [`Parts ${signals.parts_matrix_mode ?? 'MATRIX'} (${(signals.parts_min_gp_floor_bps / 100).toFixed(0)}% GP floor)`]
          : []),
        ...(signals.canned_jobs_count > 0
          ? [`${signals.canned_jobs_count} canned job(s)`]
          : []),
      ],
    },
    team_and_schedule: {
      detected: signals.has_business_hours && signals.bay_count >= 1,
      reasons: [
        ...(signals.has_business_hours ? ['Business hours set'] : []),
        ...(signals.bay_count > 0 ? [`${signals.bay_count} bay(s)`] : []),
        ...(signals.team_count > 0 ? [`${signals.team_count} active team member(s)`] : []),
      ],
    },
    accounting_and_payments: {
      detected: signals.qbo_connected || signals.stripe_configured,
      reasons: [
        ...(signals.qbo_connected
          ? [`QuickBooks connected (${signals.qbo_coa_mapped_count}/8 COA slots)`]
          : []),
        ...(signals.stripe_configured ? ['Stripe configured'] : []),
        ...(signals.twilio_configured ? ['Twilio SMS configured'] : []),
      ],
    },
    parts_and_repair_data: {
      detected:
        signals.wholesale_parts_configured ||
        signals.repair_data_template_configured ||
        signals.commercial_labor_data_configured ||
        signals.fsm_documents_count > 0,
      reasons: [
        ...(signals.repair_data_template_configured ? ['Repair data deep-link template set'] : []),
        ...(signals.wholesale_parts_configured ? ['Wholesale parts ordering connected'] : []),
        ...(signals.commercial_labor_data_configured ? ['Commercial labor data connected'] : []),
        ...(signals.fsm_documents_count > 0 ? [`${signals.fsm_documents_count} FSM manual(s)`] : []),
        ...(vendorsCount > 0 ? [`${vendorsCount} vendor(s)`] : []),
        ...(vehicleSpecsCount > 0 ? [`${vehicleSpecsCount} service spec(s)`] : []),
        ...(inventoryCount > 0 ? [`${inventoryCount} inventory SKU(s)`] : []),
      ],
    },
    data_migration: {
      detected: signals.legacy_ro_archive_count > 0 || signals.customers_count > 0,
      reasons: [
        ...(signals.customers_count > 0 ? [`${signals.customers_count} customer(s)`] : []),
        ...(signals.vehicles_count > 0 ? [`${signals.vehicles_count} vehicle(s)`] : []),
        ...(repairOrdersCount > 0 ? [`${repairOrdersCount} active RO(s)`] : []),
        ...(signals.legacy_ro_archive_count > 0
          ? [`${signals.legacy_ro_archive_count} legacy RO(s)`]
          : []),
      ],
    },
    launch_ready: {
      detected: completedAt !== null,
      reasons: completedAt !== null ? ['Onboarding completed'] : [],
    },
  };

  const steps: OnboardingStepSummary[] = STEP_DESCRIPTORS.map((desc) => {
    const auto = autoMap[desc.step_id];
    const manuallyCompleted = isStepInSet(completedSteps, desc.step_id);
    const skipped = isStepInSet(skippedSteps, desc.step_id);

    let status: OnboardingStepStatus;
    if (desc.step_id === 'launch_ready' && completedAt !== null) {
      status = 'COMPLETED';
    } else if (manuallyCompleted || auto.detected) {
      status = 'COMPLETED';
    } else if (skipped) {
      status = 'SKIPPED';
    } else if (desc.step_id === currentStep) {
      status = 'IN_PROGRESS';
    } else {
      status = 'PENDING';
    }

    return OnboardingStepSummarySchema.parse({
      step_id: desc.step_id,
      title: desc.title,
      description: desc.description,
      estimated_seconds: desc.estimated_seconds,
      required: desc.required,
      status,
      auto_detected: auto.detected,
      auto_signals: auto.reasons,
      manually_completed: manuallyCompleted,
      skipped,
    });
  });

  const progressTotal = STEP_DESCRIPTORS.length;
  const progressDone = steps.filter(
    (s) => s.status === 'COMPLETED' || s.status === 'SKIPPED',
  ).length;
  const progressPct = Math.round((progressDone / progressTotal) * 100);

  return OnboardingStateResponseSchema.parse({
    shop_id: shopId,
    current_step: currentStep,
    completed_steps: completedSteps,
    skipped_steps: skippedSteps,
    dismissed_at: dismissedAt,
    completed_at: completedAt,
    starter_packs_applied_at: starterPacksAppliedAt,
    is_complete: completedAt !== null,
    is_dismissed: dismissedAt !== null,
    progress_done: progressDone,
    progress_total: progressTotal,
    progress_pct: progressPct,
    metadata,
    steps,
    signals,
    updated_at: updatedAt,
  });
}

function orderStepIds(set: ReadonlySet<OnboardingStepId>): OnboardingStepId[] {
  return OnboardingStepIdValues.filter((step) => set.has(step));
}

export function registerOnboardingRoutes(app: FastifyInstance, ctx: AppContext): void {
  // ============================================================================
  // 1. Read Live Onboarding State (Pure Read — Never Mutates DB)
  // ============================================================================
  app.get('/v1/onboarding/state', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['shop.settings_edit', 'ro.estimate_write']);

    const state = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      loadOnboardingStateSnapshot(client, session.shopId),
    );

    return reply.send(state);
  });

  // ============================================================================
  // 2. Patch Wizard Step Progress, Skip Flags, Dismiss & Bounded Metadata
  // ============================================================================
  app.patch('/v1/onboarding/state', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');
    const body = UpdateOnboardingStateRequestSchema.parse(request.body ?? {});

    const state = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{
        current_step: string;
        completed_steps_jsonb: unknown;
        skipped_steps_jsonb: unknown;
        dismissed_at: Date | string | null;
        completed_at: Date | string | null;
        starter_packs_applied_at: Date | string | null;
        metadata_jsonb: unknown;
      }>(
        `SELECT current_step, completed_steps_jsonb, skipped_steps_jsonb,
                dismissed_at, completed_at, starter_packs_applied_at, metadata_jsonb
         FROM shop_onboarding_state
         WHERE shop_id = $1
         FOR UPDATE`,
        [session.shopId],
      );
      const existing = existingRes.rows[0];

      const beforeCurrent = OnboardingStepIdSchema.safeParse(existing?.current_step);
      const nextCurrentStep: OnboardingStepId =
        body.current_step ?? (beforeCurrent.success ? beforeCurrent.data : 'shop_profile');

      const completedSet = new Set<OnboardingStepId>(
        parseStepArray(existing?.completed_steps_jsonb),
      );
      const skippedSet = new Set<OnboardingStepId>(parseStepArray(existing?.skipped_steps_jsonb));

      for (const s of body.unmark_completed ?? []) {
        completedSet.delete(s);
      }
      for (const s of body.unmark_skipped ?? []) {
        skippedSet.delete(s);
      }
      for (const s of body.mark_completed ?? []) {
        completedSet.add(s);
        skippedSet.delete(s);
      }
      for (const s of body.mark_skipped ?? []) {
        skippedSet.add(s);
        completedSet.delete(s);
      }

      const nextCompleted = orderStepIds(completedSet);
      const nextSkipped = orderStepIds(skippedSet);

      const nextMetadata = {
        ...parsePlainRecord(existing?.metadata_jsonb),
        ...(body.metadata ? parsePlainRecord(body.metadata) : {}),
      };

      const existingDismissed = toIsoOrNull(existing?.dismissed_at);
      let nextDismissedAt: string | null = existingDismissed;
      if (body.dismissed === true) {
        nextDismissedAt = new Date().toISOString();
      } else if (body.dismissed === false) {
        nextDismissedAt = null;
      }

      await client.query(
        `INSERT INTO shop_onboarding_state (
           shop_id, current_step, completed_steps_jsonb, skipped_steps_jsonb,
           dismissed_at, completed_at, starter_packs_applied_at, metadata_jsonb,
           updated_at
         ) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8::jsonb, now())
         ON CONFLICT (shop_id) DO UPDATE SET
           current_step = EXCLUDED.current_step,
           completed_steps_jsonb = EXCLUDED.completed_steps_jsonb,
           skipped_steps_jsonb = EXCLUDED.skipped_steps_jsonb,
           dismissed_at = EXCLUDED.dismissed_at,
           metadata_jsonb = EXCLUDED.metadata_jsonb,
           updated_at = now()`,
        [
          session.shopId,
          nextCurrentStep,
          JSON.stringify(nextCompleted),
          JSON.stringify(nextSkipped),
          nextDismissedAt,
          toIsoOrNull(existing?.completed_at),
          toIsoOrNull(existing?.starter_packs_applied_at),
          JSON.stringify(nextMetadata),
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_onboarding_state',
        entityId: session.shopId,
        action: 'ONBOARDING_STATE_UPDATED',
        before: existing
          ? {
              current_step: existing.current_step,
              completed_steps: parseStepArray(existing.completed_steps_jsonb),
              skipped_steps: parseStepArray(existing.skipped_steps_jsonb),
              dismissed_at: existingDismissed,
            }
          : null,
        after: {
          current_step: nextCurrentStep,
          completed_steps: nextCompleted,
          skipped_steps: nextSkipped,
          dismissed_at: nextDismissedAt,
        },
        ipAddress: request.ip,
      });

      return loadOnboardingStateSnapshot(client, session.shopId);
    });

    return reply.send(state);
  });

  // ============================================================================
  // 3. Idempotent Starter Packs (5-Tier Graduated Matrix + 6 Canned Jobs)
  // ============================================================================
  app.post('/v1/onboarding/starter-packs', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');
    const body = ApplyStarterPacksRequestSchema.parse(request.body ?? {});

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      let partsMatrixApplied = false;
      let partsMatrixSkippedReason: string | null = null;
      let beforeMatrixSnapshot: Record<string, unknown> | null = null;
      let afterMatrixSnapshot: Record<string, unknown> | null = null;

      if (body.apply_parts_matrix) {
        const pmRes = await client.query<{
          id: string;
          name: string;
          mode: string;
          min_gp_floor_bps: number;
          tiers_jsonb: unknown;
        }>(
          `SELECT id, name, mode, min_gp_floor_bps, tiers_jsonb
           FROM parts_matrices
           WHERE shop_id = $1
           ORDER BY is_default DESC, created_at ASC
           LIMIT 1
           FOR UPDATE`,
          [session.shopId],
        );
        const existingPm = pmRes.rows[0];
        const existingTiers = Array.isArray(existingPm?.tiers_jsonb) ? existingPm.tiers_jsonb : [];
        const isUntouchedSetupPlaceholder =
          existingPm !== undefined &&
          existingPm.name === 'Standard Parts Matrix' &&
          existingPm.mode === 'MULTIPLIER' &&
          existingTiers.length <= 1;

        const shouldApplyMatrix =
          body.overwrite_parts_matrix ||
          !existingPm ||
          existingTiers.length === 0 ||
          isUntouchedSetupPlaceholder;

        if (!shouldApplyMatrix && existingPm) {
          partsMatrixSkippedReason =
            existingPm.name === STARTER_PARTS_MATRIX_NAME
              ? 'STARTER_OR_CUSTOM_MATRIX_ALREADY_CONFIGURED'
              : 'CUSTOM_PARTS_MATRIX_EXISTS';
        } else if (existingPm) {
          beforeMatrixSnapshot = {
            id: existingPm.id,
            name: existingPm.name,
            mode: existingPm.mode,
            min_gp_floor_bps: existingPm.min_gp_floor_bps,
            tier_count: existingTiers.length,
          };
          await client.query(
            `UPDATE parts_matrices
             SET name = $2,
                 mode = 'COMPOUND_GRADUATED',
                 min_gp_floor_bps = $3,
                 tiers_jsonb = $4::jsonb
             WHERE id = $1`,
            [
              existingPm.id,
              STARTER_PARTS_MATRIX_NAME,
              STARTER_PARTS_MIN_GP_FLOOR_BPS,
              JSON.stringify(STARTER_PARTS_TIERS),
            ],
          );
          partsMatrixApplied = true;
          afterMatrixSnapshot = {
            id: existingPm.id,
            name: STARTER_PARTS_MATRIX_NAME,
            mode: 'COMPOUND_GRADUATED',
            min_gp_floor_bps: STARTER_PARTS_MIN_GP_FLOOR_BPS,
            tier_count: STARTER_PARTS_TIERS.length,
          };
        } else {
          const insPm = await client.query<{ id: string }>(
            `INSERT INTO parts_matrices (
               shop_id, name, mode, min_gp_floor_bps, tiers_jsonb, is_default
             ) VALUES ($1, $2, 'COMPOUND_GRADUATED', $3, $4::jsonb, true)
             RETURNING id`,
            [
              session.shopId,
              STARTER_PARTS_MATRIX_NAME,
              STARTER_PARTS_MIN_GP_FLOOR_BPS,
              JSON.stringify(STARTER_PARTS_TIERS),
            ],
          );
          partsMatrixApplied = true;
          afterMatrixSnapshot = {
            id: insPm.rows[0]!.id,
            name: STARTER_PARTS_MATRIX_NAME,
            mode: 'COMPOUND_GRADUATED',
            min_gp_floor_bps: STARTER_PARTS_MIN_GP_FLOOR_BPS,
            tier_count: STARTER_PARTS_TIERS.length,
          };
        }
      } else {
        partsMatrixSkippedReason = 'SKIPPED_BY_REQUEST';
      }

      const createdCodes: string[] = [];
      const skippedCodes: string[] = [];

      if (body.apply_canned_jobs) {
        const laborRes = await client.query<{ base_rate_cents: string | number }>(
          `SELECT base_rate_cents
           FROM labor_matrices
           WHERE shop_id = $1
           ORDER BY is_default DESC, created_at ASC
           LIMIT 1`,
          [session.shopId],
        );
        const baseRateCents =
          laborRes.rows[0] !== undefined ? toBigInt(laborRes.rows[0].base_rate_cents) : 16500n;

        for (const job of STARTER_CANNED_JOBS) {
          let cannedJobId: string | null = null;

          if (body.overwrite_canned_jobs) {
            const upsertRes = await client.query<{ id: string }>(
              `INSERT INTO canned_jobs (
                 shop_id, code, title, category, customer_description, default_hours, is_smart_job, is_active
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, true)
               ON CONFLICT (shop_id, code) DO UPDATE SET
                 title = EXCLUDED.title,
                 category = EXCLUDED.category,
                 customer_description = EXCLUDED.customer_description,
                 default_hours = EXCLUDED.default_hours,
                 is_smart_job = EXCLUDED.is_smart_job,
                 is_active = true
               RETURNING id`,
              [
                session.shopId,
                job.code,
                job.title,
                job.category,
                job.customerDescription,
                job.defaultHours,
                job.isSmartJob,
              ],
            );
            cannedJobId = upsertRes.rows[0]!.id;
            await client.query(`DELETE FROM canned_job_lines WHERE canned_job_id = $1`, [
              cannedJobId,
            ]);
          } else {
            const insRes = await client.query<{ id: string }>(
              `INSERT INTO canned_jobs (
                 shop_id, code, title, category, customer_description, default_hours, is_smart_job, is_active
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, true)
               ON CONFLICT (shop_id, code) DO NOTHING
               RETURNING id`,
              [
                session.shopId,
                job.code,
                job.title,
                job.category,
                job.customerDescription,
                job.defaultHours,
                job.isSmartJob,
              ],
            );
            cannedJobId = insRes.rows[0]?.id ?? null;
          }

          if (!cannedJobId) {
            skippedCodes.push(job.code);
            continue;
          }

          createdCodes.push(job.code);
          for (let idx = 0; idx < job.lines.length; idx++) {
            const line = job.lines[idx]!;
            const isLabor =
              line.lineType === 'REPAIR_LABOR' || line.lineType === 'DIAGNOSTIC_LABOR';
            const unitPriceCents = isLabor
              ? scaleLaborCentsBigInt(baseRateCents, line.billedHours)
              : line.fixedPriceCents;

            await client.query(
              `INSERT INTO canned_job_lines (
                 shop_id, canned_job_id, line_type, description, qty, billed_hours,
                 unit_cost_cents, unit_price_cents, is_placeholder, sort_order
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
              [
                session.shopId,
                cannedJobId,
                line.lineType,
                line.description,
                line.qty,
                line.billedHoursStr,
                line.fixedCostCents.toString(),
                unitPriceCents.toString(),
                line.isPlaceholder,
                idx + 1,
              ],
            );
          }
        }
      }

      const existingStateRes = await client.query<{
        current_step: string;
        completed_steps_jsonb: unknown;
        skipped_steps_jsonb: unknown;
      }>(
        `SELECT current_step, completed_steps_jsonb, skipped_steps_jsonb
         FROM shop_onboarding_state
         WHERE shop_id = $1
         FOR UPDATE`,
        [session.shopId],
      );
      const existingState = existingStateRes.rows[0];
      const completedSet = new Set<OnboardingStepId>(
        parseStepArray(existingState?.completed_steps_jsonb),
      );
      completedSet.add('rates_and_jobs');
      const skippedSet = new Set<OnboardingStepId>(
        parseStepArray(existingState?.skipped_steps_jsonb),
      );
      skippedSet.delete('rates_and_jobs');
      const currentParsed = OnboardingStepIdSchema.safeParse(existingState?.current_step);
      const currentStep = currentParsed.success ? currentParsed.data : 'rates_and_jobs';

      await client.query(
        `INSERT INTO shop_onboarding_state (
           shop_id, current_step, completed_steps_jsonb, skipped_steps_jsonb,
           starter_packs_applied_at, updated_at
         ) VALUES ($1, $2, $3::jsonb, $4::jsonb, now(), now())
         ON CONFLICT (shop_id) DO UPDATE SET
           completed_steps_jsonb = EXCLUDED.completed_steps_jsonb,
           skipped_steps_jsonb = EXCLUDED.skipped_steps_jsonb,
           starter_packs_applied_at = now(),
           updated_at = now()`,
        [
          session.shopId,
          currentStep,
          JSON.stringify(orderStepIds(completedSet)),
          JSON.stringify(orderStepIds(skippedSet)),
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_onboarding_state',
        entityId: session.shopId,
        action: 'ONBOARDING_STARTER_PACKS_APPLIED',
        before: beforeMatrixSnapshot ? { parts_matrix: beforeMatrixSnapshot } : null,
        after: {
          parts_matrix_applied: partsMatrixApplied,
          parts_matrix_skipped_reason: partsMatrixSkippedReason,
          parts_matrix: afterMatrixSnapshot,
          created_codes: createdCodes,
          skipped_codes: skippedCodes,
        },
        ipAddress: request.ip,
      });

      const state = await loadOnboardingStateSnapshot(client, session.shopId);

      return ApplyStarterPacksResponseSchema.parse({
        parts_matrix_applied: partsMatrixApplied,
        parts_matrix_skipped_reason: partsMatrixSkippedReason,
        canned_jobs_created: createdCodes.length,
        canned_jobs_skipped: skippedCodes.length,
        created_codes: createdCodes,
        skipped_codes: skippedCodes,
        state,
      });
    });

    return reply.send(result);
  });

  // ============================================================================
  // 4. Complete Wizard & Reset Wizard
  // ============================================================================
  app.post('/v1/onboarding/complete', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');

    const state = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{
        completed_steps_jsonb: unknown;
        skipped_steps_jsonb: unknown;
        completed_at: Date | string | null;
      }>(
        `SELECT completed_steps_jsonb, skipped_steps_jsonb, completed_at
         FROM shop_onboarding_state
         WHERE shop_id = $1
         FOR UPDATE`,
        [session.shopId],
      );
      const existing = existingRes.rows[0];
      const completedSet = new Set<OnboardingStepId>(
        parseStepArray(existing?.completed_steps_jsonb),
      );
      completedSet.add('launch_ready');
      const skippedSet = new Set<OnboardingStepId>(parseStepArray(existing?.skipped_steps_jsonb));
      skippedSet.delete('launch_ready');

      await client.query(
        `INSERT INTO shop_onboarding_state (
           shop_id, current_step, completed_steps_jsonb, skipped_steps_jsonb,
           completed_at, updated_at
         ) VALUES ($1, 'launch_ready', $2::jsonb, $3::jsonb, now(), now())
         ON CONFLICT (shop_id) DO UPDATE SET
           current_step = 'launch_ready',
           completed_steps_jsonb = EXCLUDED.completed_steps_jsonb,
           skipped_steps_jsonb = EXCLUDED.skipped_steps_jsonb,
           completed_at = COALESCE(shop_onboarding_state.completed_at, now()),
           updated_at = now()`,
        [
          session.shopId,
          JSON.stringify(orderStepIds(completedSet)),
          JSON.stringify(orderStepIds(skippedSet)),
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_onboarding_state',
        entityId: session.shopId,
        action: 'ONBOARDING_COMPLETED',
        before: existing ? { completed_at: toIsoOrNull(existing.completed_at) } : null,
        after: { current_step: 'launch_ready', completed: true },
        ipAddress: request.ip,
      });

      return loadOnboardingStateSnapshot(client, session.shopId);
    });

    return reply.send(state);
  });

  app.post('/v1/onboarding/reset', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');

    const state = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{
        current_step: string;
        completed_at: Date | string | null;
        dismissed_at: Date | string | null;
      }>(
        `SELECT current_step, completed_at, dismissed_at
         FROM shop_onboarding_state
         WHERE shop_id = $1
         FOR UPDATE`,
        [session.shopId],
      );
      const existing = existingRes.rows[0];

      await client.query(
        `INSERT INTO shop_onboarding_state (
           shop_id, current_step, completed_steps_jsonb, skipped_steps_jsonb,
           dismissed_at, completed_at, updated_at
         ) VALUES ($1, 'shop_profile', '[]'::jsonb, '[]'::jsonb, NULL, NULL, now())
         ON CONFLICT (shop_id) DO UPDATE SET
           current_step = 'shop_profile',
           completed_steps_jsonb = '[]'::jsonb,
           skipped_steps_jsonb = '[]'::jsonb,
           dismissed_at = NULL,
           completed_at = NULL,
           updated_at = now()`,
        [session.shopId],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_onboarding_state',
        entityId: session.shopId,
        action: 'ONBOARDING_RESET',
        before: existing
          ? {
              current_step: existing.current_step,
              completed_at: toIsoOrNull(existing.completed_at),
              dismissed_at: toIsoOrNull(existing.dismissed_at),
            }
          : null,
        after: {
          current_step: 'shop_profile',
          completed_at: null,
          dismissed_at: null,
        },
        ipAddress: request.ip,
      });

      return loadOnboardingStateSnapshot(client, session.shopId);
    });

    return reply.send(state);
  });
}
