import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  BookkeeperRoleSignalsSchema,
  OwnerManagerRoleSignalsSchema,
  PartsManagerRoleSignalsSchema,
  ROLE_ONBOARDING_STEPS_BY_ROLE,
  RoleOnboardingPreferencesSchema,
  RoleOnboardingSignalsSchema,
  RoleOnboardingStateResponseSchema,
  RoleOnboardingStepIdSchema,
  RoleOnboardingStepSummarySchema,
  ServiceAdvisorRoleSignalsSchema,
  TechRoleSignalsSchema,
  UpdateRoleOnboardingRequestSchema,
  isStepValidForRole,
  type OnboardingStepStatus,
  type RoleCode,
  type RoleOnboardingSignals,
  type RoleOnboardingStateResponse,
  type RoleOnboardingStepId,
  type RoleOnboardingStepSummary,
} from '@openmechanic/contracts';
import { ApiError, appendAuditLog, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toBigInt } from '../financial-service.js';

interface RoleStepDescriptor {
  step_id: RoleOnboardingStepId;
  title: string;
  description: string;
  estimated_seconds: number;
  required: boolean;
}

const STEP_DESCRIPTORS_BY_ROLE: Record<RoleCode, readonly RoleStepDescriptor[]> = {
  OWNER: [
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
  ],
  MANAGER: [],
  SERVICE_ADVISOR: [
    {
      step_id: 'advisor_desk_setup',
      title: 'Counter Desk & UI Mode',
      description: 'Choose Simple or Pro workspace layout and confirm bay hours and dispatch capacity.',
      estimated_seconds: 45,
      required: true,
    },
    {
      step_id: 'advisor_intake_vin',
      title: 'Check-In & VIN Decode',
      description: 'Walk through 17-character NHTSA VIN decode, customer lookup, and quick RO intake.',
      estimated_seconds: 60,
      required: true,
    },
    {
      step_id: 'advisor_estimates_bar',
      title: 'Estimates, Canned Jobs & Compliance',
      description: 'Apply canned jobs, verify BAR/NY/FL overrun locks, and build Good/Better/Best options.',
      estimated_seconds: 60,
      required: true,
    },
    {
      step_id: 'advisor_comms_approvals',
      title: 'Customer Portal & Inbox',
      description: 'Send zero-login approval links, review DVI media, and manage two-way SMS threads.',
      estimated_seconds: 45,
      required: false,
    },
    {
      step_id: 'advisor_ready',
      title: 'Launch Advisor Dispatch',
      description: 'Confirm desk setup and open the live Counter Dispatch board.',
      estimated_seconds: 30,
      required: true,
    },
  ],
  PARTS_MANAGER: [
    {
      step_id: 'parts_catalog_bins',
      title: 'Inventory Bins & Reorder Points',
      description: 'Verify local SKU bins, stock thresholds, and low-stock replenishment alerts.',
      estimated_seconds: 45,
      required: true,
    },
    {
      step_id: 'parts_vendors_punchout',
      title: 'Vendors & Wholesale Ordering',
      description: 'Confirm primary parts suppliers and optional punchout catalog links.',
      estimated_seconds: 60,
      required: true,
    },
    {
      step_id: 'parts_po_receiving',
      title: 'Purchase Orders & Receiving',
      description: 'Review draft/open PO queues, short-ship handling, and counter parts readiness pills.',
      estimated_seconds: 60,
      required: true,
    },
    {
      step_id: 'parts_cores_returns',
      title: 'Core Tracking & Vendor Credits',
      description: 'Audit open core returns so battery, alternator, and caliper cores never get missed.',
      estimated_seconds: 45,
      required: false,
    },
    {
      step_id: 'parts_ready',
      title: 'Open Parts Hub',
      description: 'Finish Parts Desk checklist and jump directly to purchase orders and inventory.',
      estimated_seconds: 30,
      required: true,
    },
  ],
  BOOKKEEPER: [
    {
      step_id: 'bookkeeper_tax_tenders',
      title: 'Sales Tax & Tender Rules',
      description: 'Confirm shop sales tax profile, taxable buckets, and split-tender / Fleet AR rules.',
      estimated_seconds: 45,
      required: true,
    },
    {
      step_id: 'bookkeeper_qbo_status',
      title: 'QuickBooks Sync & COA Review',
      description: 'Check QuickBooks Online connection health and 8-slot chart-of-accounts mapping.',
      estimated_seconds: 60,
      required: false,
    },
    {
      step_id: 'bookkeeper_exports',
      title: 'Free CSV, IIF & Backup Exports',
      description: 'Locate one-click CSV, QuickBooks IIF, and full JSON shop accounting exports.',
      estimated_seconds: 45,
      required: true,
    },
    {
      step_id: 'bookkeeper_reports',
      title: 'Sales Tax, AR Aging & Close Reports',
      description: 'Verify daily tender closeouts, Fleet AR aging, and sales tax liability breakdowns.',
      estimated_seconds: 45,
      required: false,
    },
    {
      step_id: 'bookkeeper_ready',
      title: 'Open Reports & Close',
      description: 'Finish Bookkeeper checklist and open financial reports.',
      estimated_seconds: 30,
      required: true,
    },
  ],
  TECH: [
    {
      step_id: 'tech_bay_queue',
      title: 'Bay Queue & Job Timers',
      description: 'Pick your assigned bay jobs, check parts readiness, and punch single-active-job timers.',
      estimated_seconds: 45,
      required: true,
    },
    {
      step_id: 'tech_dvi_offline',
      title: 'Digital Inspections & Lift-Bay Sync',
      description: 'Use PASS/MONITOR/URGENT checks, annotate photos, and queue inspections offline.',
      estimated_seconds: 60,
      required: true,
    },
    {
      step_id: 'tech_vin_camera',
      title: 'Camera & Barcode VIN Check',
      description: 'Verify tablet camera access or practice manual/QR VIN entry for fast bay intake.',
      estimated_seconds: 45,
      required: false,
    },
    {
      step_id: 'tech_repair_info',
      title: 'Specs, Recalls & FSM Manuals',
      description: 'Look up torque specs, fluid capacities, NHTSA recalls, and shop repair manuals.',
      estimated_seconds: 45,
      required: false,
    },
    {
      step_id: 'tech_ready',
      title: 'Start Wrenching',
      description: 'Complete Bay Tablet setup and launch your live technician workbench.',
      estimated_seconds: 30,
      required: true,
    },
  ],
};
STEP_DESCRIPTORS_BY_ROLE.MANAGER = STEP_DESCRIPTORS_BY_ROLE.OWNER;

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizePlainRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
    const val = (raw as Record<string, unknown>)[key];
    out[key] = sanitizeNestedValue(val, 0);
  }
  return out;
}

function sanitizeNestedValue(val: unknown, depth: number): unknown {
  if (depth > 8 || val === null || typeof val !== 'object') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeNestedValue(item, depth + 1));
  }
  const clean: Record<string, unknown> = {};
  for (const key of Object.getOwnPropertyNames(val)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
    clean[key] = sanitizeNestedValue((val as Record<string, unknown>)[key], depth + 1);
  }
  return clean;
}

function parseRoleStepArray(raw: unknown, roleCode: RoleCode): RoleOnboardingStepId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<RoleOnboardingStepId>();
  for (const item of raw) {
    const parsed = RoleOnboardingStepIdSchema.safeParse(item);
    if (parsed.success && isStepValidForRole(roleCode, parsed.data)) {
      seen.add(parsed.data);
    }
  }
  return Array.from(seen);
}

function orderRoleSteps(
  roleCode: RoleCode,
  set: ReadonlySet<RoleOnboardingStepId>,
): RoleOnboardingStepId[] {
  return ROLE_ONBOARDING_STEPS_BY_ROLE[roleCode].filter((step) => set.has(step));
}

function toIsoOrNull(raw: unknown): string | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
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

function getDefaultFirstStep(roleCode: RoleCode): RoleOnboardingStepId {
  return ROLE_ONBOARDING_STEPS_BY_ROLE[roleCode][0]!;
}

function getFinalReadyStep(roleCode: RoleCode): RoleOnboardingStepId {
  const list = ROLE_ONBOARDING_STEPS_BY_ROLE[roleCode];
  return list[list.length - 1]!;
}

// ============================================================================
// Role-Isolated Live Signal Loaders (Strict Cost & Secret Separation)
// ============================================================================

async function loadTechSignals(
  client: PoolClient,
  shopId: string,
  userId: string,
): Promise<zInferTech> {
  // Strictly isolated: NEVER queries parts_matrices, labor_matrices, tax_jurisdiction_profiles,
  // canned_job_lines, inventory_items.avg_cost_cents, po_lines, users.*_rate_cents,
  // shop_integrations, or qbo_sync_settings.
  const shopRes = await client.query<{ bay_labels_jsonb: unknown }>(
    `SELECT bay_labels_jsonb FROM shops WHERE id = $1 LIMIT 1`,
    [shopId],
  );
  const bayLabels = Array.isArray(shopRes.rows[0]?.bay_labels_jsonb)
    ? shopRes.rows[0]!.bay_labels_jsonb
    : [];

  const roRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM repair_orders
     WHERE shop_id = $1
       AND lane_status IN ('INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'WAITING_PARTS', 'IN_BAY', 'QC_ROAD_TEST')
       AND (lead_tech_user_id = $2 OR lead_tech_user_id IS NULL)`,
    [shopId, userId],
  );

  const timerRes = await client.query<{ active: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM tech_time_entries
       WHERE shop_id = $1
         AND tech_user_id = $2
         AND ended_at IS NULL
         AND entry_kind = 'JOB_WORK'
     ) AS active`,
    [shopId, userId],
  );

  const dviRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM inspections
     WHERE shop_id = $1 AND tech_user_id = $2`,
    [shopId, userId],
  );

  const fsmRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM shop_fsm_documents WHERE shop_id = $1`,
    [shopId],
  );

  return TechRoleSignalsSchema.parse({
    role_code: 'TECH',
    bay_count: bayLabels.length,
    assigned_ro_count: Number(roRes.rows[0]?.cnt ?? 0),
    active_timer_running: Boolean(timerRes.rows[0]?.active),
    dvi_count: Number(dviRes.rows[0]?.cnt ?? 0),
    fsm_documents_count: Number(fsmRes.rows[0]?.cnt ?? 0),
  });
}

type zInferTech = ReturnType<typeof TechRoleSignalsSchema.parse>;

async function loadServiceAdvisorSignals(client: PoolClient, shopId: string) {
  const shopRes = await client.query<{
    bay_labels_jsonb: unknown;
    business_hours_jsonb: unknown;
    compliance_profile: string | null;
  }>(
    `SELECT bay_labels_jsonb, business_hours_jsonb, compliance_profile
     FROM shops WHERE id = $1 LIMIT 1`,
    [shopId],
  );
  const shop = shopRes.rows[0];
  const bayLabels = Array.isArray(shop?.bay_labels_jsonb) ? shop.bay_labels_jsonb : [];

  const roRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM repair_orders WHERE shop_id = $1`,
    [shopId],
  );
  const custRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM customers WHERE shop_id = $1`,
    [shopId],
  );
  const cjRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM canned_jobs WHERE shop_id = $1 AND is_active = true`,
    [shopId],
  );
  const twilioRes = await client.query<{ configured: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM shop_integrations
       WHERE shop_id = $1
         AND provider = 'twilio'
         AND is_active = true
         AND encrypted_config_jsonb IS NOT NULL
     ) AS configured`,
    [shopId],
  );
  const msgRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM customer_messages WHERE shop_id = $1`,
    [shopId],
  );

  return ServiceAdvisorRoleSignalsSchema.parse({
    role_code: 'SERVICE_ADVISOR',
    bay_count: bayLabels.length,
    has_business_hours: hasPopulatedBusinessHours(shop?.business_hours_jsonb),
    repair_orders_count: Number(roRes.rows[0]?.cnt ?? 0),
    customers_count: Number(custRes.rows[0]?.cnt ?? 0),
    canned_jobs_count: Number(cjRes.rows[0]?.cnt ?? 0),
    compliance_profile: shop?.compliance_profile ?? 'STANDARD',
    twilio_configured: Boolean(twilioRes.rows[0]?.configured),
    inbox_messages_count: Number(msgRes.rows[0]?.cnt ?? 0),
  });
}

async function loadPartsManagerSignals(client: PoolClient, shopId: string) {
  const invRes = await client.query<{ total_cnt: number; low_cnt: number }>(
    `SELECT count(*)::int AS total_cnt,
            count(*) FILTER (WHERE qty_on_hand <= reorder_point)::int AS low_cnt
     FROM inventory_items
     WHERE shop_id = $1`,
    [shopId],
  );
  const vendorRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM vendors WHERE shop_id = $1`,
    [shopId],
  );
  const wholesaleRes = await client.query<{ configured: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM shop_integrations
       WHERE shop_id = $1
         AND provider IN ('partstech', 'worldpac', 'nexpart')
         AND is_active = true
         AND encrypted_config_jsonb IS NOT NULL
     ) AS configured`,
    [shopId],
  );
  const poRes = await client.query<{ open_cnt: number; received_cnt: number }>(
    `SELECT count(*) FILTER (WHERE status IN ('DRAFT', 'SUBMITTED', 'ACKNOWLEDGED', 'PARTIALLY_RECEIVED'))::int AS open_cnt,
            count(*) FILTER (WHERE status IN ('RECEIVED', 'BILLED'))::int AS received_cnt
     FROM purchase_orders
     WHERE shop_id = $1`,
    [shopId],
  );
  const coreRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM core_returns
     WHERE shop_id = $1
       AND vendor_status NOT IN ('VENDOR_CREDITED', 'FORFEITED')`,
    [shopId],
  );

  return PartsManagerRoleSignalsSchema.parse({
    role_code: 'PARTS_MANAGER',
    inventory_count: Number(invRes.rows[0]?.total_cnt ?? 0),
    low_stock_count: Number(invRes.rows[0]?.low_cnt ?? 0),
    vendors_count: Number(vendorRes.rows[0]?.cnt ?? 0),
    wholesale_parts_configured: Boolean(wholesaleRes.rows[0]?.configured),
    open_po_count: Number(poRes.rows[0]?.open_cnt ?? 0),
    received_po_count: Number(poRes.rows[0]?.received_cnt ?? 0),
    open_core_returns_count: Number(coreRes.rows[0]?.cnt ?? 0),
  });
}

async function loadBookkeeperSignals(client: PoolClient, shopId: string) {
  const taxRes = await client.query<{
    combined_rate_ppm: number;
    parts_taxable: boolean;
    repair_labor_taxable: boolean;
  }>(
    `SELECT combined_rate_ppm, parts_taxable, repair_labor_taxable
     FROM tax_jurisdiction_profiles
     WHERE shop_id = $1
     ORDER BY is_default DESC, created_at ASC
     LIMIT 1`,
    [shopId],
  );
  const invRes = await client.query<{ total_cnt: number; fleet_ar_cnt: number }>(
    `SELECT count(*)::int AS total_cnt,
            count(*) FILTER (WHERE balance_due_cents > 0 AND status IN ('OPEN', 'PARTIALLY_PAID'))::int AS fleet_ar_cnt
     FROM invoices
     WHERE shop_id = $1`,
    [shopId],
  );
  const payRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM payments WHERE shop_id = $1`,
    [shopId],
  );
  const qboIntRes = await client.query<{ connected: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM shop_integrations
       WHERE shop_id = $1
         AND provider = 'quickbooks'
         AND is_active = true
         AND encrypted_config_jsonb IS NOT NULL
     ) AS connected`,
    [shopId],
  );
  const qboSettingsRes = await client.query<{ coa_mapping_jsonb: unknown }>(
    `SELECT coa_mapping_jsonb FROM qbo_sync_settings WHERE shop_id = $1 LIMIT 1`,
    [shopId],
  );
  const coaObj = sanitizePlainRecord(qboSettingsRes.rows[0]?.coa_mapping_jsonb);
  const coaMappedCount = Object.values(coaObj).filter(
    (v) => typeof v === 'string' && v.trim().length > 0,
  ).length;

  const taxRow = taxRes.rows[0];
  return BookkeeperRoleSignalsSchema.parse({
    role_code: 'BOOKKEEPER',
    tax_rate_ppm: Math.max(0, Number(taxRow?.combined_rate_ppm ?? 0)),
    parts_taxable: Boolean(taxRow?.parts_taxable ?? true),
    repair_labor_taxable: Boolean(taxRow?.repair_labor_taxable ?? false),
    invoices_count: Number(invRes.rows[0]?.total_cnt ?? 0),
    payments_count: Number(payRes.rows[0]?.cnt ?? 0),
    fleet_ar_open_count: Number(invRes.rows[0]?.fleet_ar_cnt ?? 0),
    qbo_connected: Boolean(qboIntRes.rows[0]?.connected) || coaMappedCount > 0,
    qbo_coa_mapped_count: coaMappedCount,
  });
}

async function loadOwnerManagerSignals(
  client: PoolClient,
  shopId: string,
  roleCode: 'OWNER' | 'MANAGER',
) {
  const shopRes = await client.query<{
    name: string | null;
    phone: string | null;
    address: string | null;
    state_code: string | null;
    bay_labels_jsonb: unknown;
  }>(
    `SELECT name, phone, address, state_code, bay_labels_jsonb FROM shops WHERE id = $1 LIMIT 1`,
    [shopId],
  );
  const shop = shopRes.rows[0];
  const bayLabels = Array.isArray(shop?.bay_labels_jsonb) ? shop.bay_labels_jsonb : [];

  const laborRes = await client.query<{ base_rate_cents: string | number }>(
    `SELECT base_rate_cents FROM labor_matrices WHERE shop_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1`,
    [shopId],
  );
  const taxRes = await client.query<{ combined_rate_ppm: number }>(
    `SELECT combined_rate_ppm FROM tax_jurisdiction_profiles WHERE shop_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1`,
    [shopId],
  );
  const cjRes = await client.query<{ cnt: number }>(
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
  const qboRes = await client.query<{ connected: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM shop_integrations
       WHERE shop_id = $1 AND provider = 'quickbooks' AND is_active = true AND encrypted_config_jsonb IS NOT NULL
     ) AS connected`,
    [shopId],
  );
  const qboSettingsRes = await client.query<{ coa_mapping_jsonb: unknown }>(
    `SELECT coa_mapping_jsonb FROM qbo_sync_settings WHERE shop_id = $1 LIMIT 1`,
    [shopId],
  );
  const coaObj = sanitizePlainRecord(qboSettingsRes.rows[0]?.coa_mapping_jsonb);
  const coaMappedCount = Object.values(coaObj).filter(
    (v) => typeof v === 'string' && v.trim().length > 0,
  ).length;
  const custRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM customers WHERE shop_id = $1`,
    [shopId],
  );

  return OwnerManagerRoleSignalsSchema.parse({
    role_code: roleCode,
    shop_configured:
      Boolean(shop?.name?.trim()) &&
      Boolean(shop?.state_code?.trim()) &&
      (Boolean(shop?.phone?.trim()) || Boolean(shop?.address?.trim())),
    labor_rate_cents: Math.max(0, Number(toBigInt(laborRes.rows[0]?.base_rate_cents ?? 0))),
    tax_rate_ppm: Math.max(0, Number(taxRes.rows[0]?.combined_rate_ppm ?? 0)),
    canned_jobs_count: Number(cjRes.rows[0]?.cnt ?? 0),
    bay_count: bayLabels.length,
    team_count: Number(teamRes.rows[0]?.cnt ?? 0),
    qbo_connected: Boolean(qboRes.rows[0]?.connected) || coaMappedCount > 0,
    customers_count: Number(custRes.rows[0]?.cnt ?? 0),
  });
}

function deriveAutoSignalsByStep(
  signals: RoleOnboardingSignals,
  preferences: Record<string, unknown>,
  completedAt: string | null,
): Record<string, { detected: boolean; reasons: string[] }> {
  switch (signals.role_code) {
    case 'OWNER':
    case 'MANAGER':
      return {
        shop_profile: {
          detected: signals.shop_configured,
          reasons: signals.shop_configured ? ['Shop identity saved'] : [],
        },
        rates_and_jobs: {
          detected: signals.labor_rate_cents > 0 && signals.canned_jobs_count > 0,
          reasons: [
            ...(signals.labor_rate_cents > 0
              ? [`Labor $${(signals.labor_rate_cents / 100).toFixed(2)}/hr`]
              : []),
            ...(signals.canned_jobs_count > 0
              ? [`${signals.canned_jobs_count} canned job(s)`]
              : []),
          ],
        },
        team_and_schedule: {
          detected: signals.bay_count > 0 && signals.team_count > 0,
          reasons: [
            ...(signals.bay_count > 0 ? [`${signals.bay_count} bay(s)`] : []),
            ...(signals.team_count > 0 ? [`${signals.team_count} active team member(s)`] : []),
          ],
        },
        accounting_and_payments: {
          detected: signals.qbo_connected,
          reasons: signals.qbo_connected ? ['QuickBooks connected'] : [],
        },
        parts_and_repair_data: {
          detected: false,
          reasons: [],
        },
        data_migration: {
          detected: signals.customers_count > 0,
          reasons:
            signals.customers_count > 0 ? [`${signals.customers_count} customer(s)`] : [],
        },
        launch_ready: {
          detected: completedAt !== null,
          reasons: completedAt !== null ? ['Onboarding completed'] : [],
        },
      };

    case 'SERVICE_ADVISOR':
      return {
        advisor_desk_setup: {
          detected: signals.bay_count > 0 && signals.has_business_hours,
          reasons: [
            ...(signals.bay_count > 0 ? [`${signals.bay_count} bay(s)`] : []),
            ...(signals.has_business_hours ? ['Business hours active'] : []),
          ],
        },
        advisor_intake_vin: {
          detected: signals.repair_orders_count > 0 || signals.customers_count > 0,
          reasons: [
            ...(signals.repair_orders_count > 0
              ? [`${signals.repair_orders_count} RO(s) logged`]
              : []),
            ...(signals.customers_count > 0
              ? [`${signals.customers_count} customer(s)`]
              : []),
          ],
        },
        advisor_estimates_bar: {
          detected: signals.canned_jobs_count > 0,
          reasons:
            signals.canned_jobs_count > 0
              ? [`${signals.canned_jobs_count} canned job(s) · ${signals.compliance_profile}`]
              : [],
        },
        advisor_comms_approvals: {
          detected: signals.twilio_configured || signals.inbox_messages_count > 0,
          reasons: [
            ...(signals.twilio_configured ? ['Twilio SMS ready'] : []),
            ...(signals.inbox_messages_count > 0
              ? [`${signals.inbox_messages_count} message(s)`]
              : []),
          ],
        },
        advisor_ready: {
          detected: completedAt !== null,
          reasons: completedAt !== null ? ['Advisor checklist completed'] : [],
        },
      };

    case 'PARTS_MANAGER':
      return {
        parts_catalog_bins: {
          detected: signals.inventory_count > 0,
          reasons:
            signals.inventory_count > 0
              ? [
                  `${signals.inventory_count} SKU(s) in stock`,
                  ...(signals.low_stock_count > 0 ? [`${signals.low_stock_count} low-stock`] : []),
                ]
              : [],
        },
        parts_vendors_punchout: {
          detected: signals.vendors_count > 0 || signals.wholesale_parts_configured,
          reasons: [
            ...(signals.vendors_count > 0 ? [`${signals.vendors_count} vendor(s)`] : []),
            ...(signals.wholesale_parts_configured ? ['Wholesale catalog connected'] : []),
          ],
        },
        parts_po_receiving: {
          detected: signals.open_po_count > 0 || signals.received_po_count > 0,
          reasons: [
            ...(signals.open_po_count > 0 ? [`${signals.open_po_count} open PO(s)`] : []),
            ...(signals.received_po_count > 0 ? [`${signals.received_po_count} received PO(s)`] : []),
          ],
        },
        parts_cores_returns: {
          detected: signals.open_core_returns_count > 0,
          reasons:
            signals.open_core_returns_count > 0
              ? [`${signals.open_core_returns_count} open core(s)`]
              : [],
        },
        parts_ready: {
          detected: completedAt !== null,
          reasons: completedAt !== null ? ['Parts checklist completed'] : [],
        },
      };

    case 'BOOKKEEPER':
      return {
        bookkeeper_tax_tenders: {
          detected: signals.tax_rate_ppm >= 0 && signals.invoices_count > 0,
          reasons: [
            `Tax ${(signals.tax_rate_ppm / 10000).toFixed(2)}%`,
            ...(signals.invoices_count > 0 ? [`${signals.invoices_count} invoice(s)`] : []),
          ],
        },
        bookkeeper_qbo_status: {
          detected: signals.qbo_connected,
          reasons: signals.qbo_connected
            ? [`QuickBooks connected (${signals.qbo_coa_mapped_count}/8 COA)`]
            : [],
        },
        bookkeeper_exports: {
          detected: signals.invoices_count > 0 || signals.payments_count > 0,
          reasons: [
            ...(signals.invoices_count > 0 ? [`${signals.invoices_count} invoice(s)`] : []),
            ...(signals.payments_count > 0 ? [`${signals.payments_count} payment(s)`] : []),
          ],
        },
        bookkeeper_reports: {
          detected: signals.invoices_count > 0,
          reasons: [
            ...(signals.invoices_count > 0 ? [`${signals.invoices_count} posted invoice(s)`] : []),
            ...(signals.fleet_ar_open_count > 0
              ? [`${signals.fleet_ar_open_count} open AR invoice(s)`]
              : []),
          ],
        },
        bookkeeper_ready: {
          detected: completedAt !== null,
          reasons: completedAt !== null ? ['Bookkeeper checklist completed'] : [],
        },
      };

    case 'TECH':
      return {
        tech_bay_queue: {
          detected:
            signals.bay_count > 0 &&
            (signals.assigned_ro_count > 0 || signals.active_timer_running),
          reasons: [
            ...(signals.bay_count > 0 ? [`${signals.bay_count} bay(s)`] : []),
            ...(signals.assigned_ro_count > 0 ? [`${signals.assigned_ro_count} queued RO(s)`] : []),
            ...(signals.active_timer_running ? ['Job timer active'] : []),
          ],
        },
        tech_dvi_offline: {
          detected: signals.dvi_count > 0,
          reasons: signals.dvi_count > 0 ? [`${signals.dvi_count} inspection(s)`] : [],
        },
        tech_vin_camera: {
          detected: Boolean(preferences['camera_tested'] === true),
          reasons: preferences['camera_tested'] === true ? ['Camera check verified'] : [],
        },
        tech_repair_info: {
          detected: signals.fsm_documents_count > 0,
          reasons:
            signals.fsm_documents_count > 0
              ? [`${signals.fsm_documents_count} shop manual(s)`]
              : [],
        },
        tech_ready: {
          detected: completedAt !== null,
          reasons: completedAt !== null ? ['Bay checklist completed'] : [],
        },
      };
  }
}

/**
 * Pure read deriving per-user, per-role onboarding state merged with role-isolated live DB signals.
 * Never mutates or inserts rows on GET.
 */
export async function loadRoleOnboardingSnapshot(
  client: PoolClient,
  shopId: string,
  userId: string,
  roleCode: RoleCode,
): Promise<RoleOnboardingStateResponse> {
  const rowRes = await client.query<{
    current_step: string;
    completed_steps_jsonb: unknown;
    skipped_steps_jsonb: unknown;
    preferences_jsonb: unknown;
    dismissed_at: Date | string | null;
    completed_at: Date | string | null;
    updated_at: Date | string | null;
  }>(
    `SELECT current_step, completed_steps_jsonb, skipped_steps_jsonb,
            preferences_jsonb, dismissed_at, completed_at, updated_at
     FROM user_role_onboarding
     WHERE shop_id = $1 AND user_id = $2 AND role_code = $3
     LIMIT 1`,
    [shopId, userId, roleCode],
  );
  const persisted = rowRes.rows[0];

  let signals: RoleOnboardingSignals;
  switch (roleCode) {
    case 'TECH':
      signals = await loadTechSignals(client, shopId, userId);
      break;
    case 'SERVICE_ADVISOR':
      signals = await loadServiceAdvisorSignals(client, shopId);
      break;
    case 'PARTS_MANAGER':
      signals = await loadPartsManagerSignals(client, shopId);
      break;
    case 'BOOKKEEPER':
      signals = await loadBookkeeperSignals(client, shopId);
      break;
    case 'OWNER':
    case 'MANAGER':
      signals = await loadOwnerManagerSignals(client, shopId, roleCode);
      break;
  }
  const validatedSignals = RoleOnboardingSignalsSchema.parse(signals);

  const parsedCurrent = RoleOnboardingStepIdSchema.safeParse(persisted?.current_step);
  const currentStep: RoleOnboardingStepId =
    parsedCurrent.success && isStepValidForRole(roleCode, parsedCurrent.data)
      ? parsedCurrent.data
      : getDefaultFirstStep(roleCode);

  const completedSteps = parseRoleStepArray(persisted?.completed_steps_jsonb, roleCode);
  const skippedSteps = parseRoleStepArray(persisted?.skipped_steps_jsonb, roleCode);
  const preferences = sanitizePlainRecord(persisted?.preferences_jsonb);
  const dismissedAt = toIsoOrNull(persisted?.dismissed_at);
  const completedAt = toIsoOrNull(persisted?.completed_at);
  const updatedAt = toIsoOrNull(persisted?.updated_at);

  const autoMap = deriveAutoSignalsByStep(validatedSignals, preferences, completedAt);
  const descriptors = STEP_DESCRIPTORS_BY_ROLE[roleCode];
  const readyStep = getFinalReadyStep(roleCode);

  const steps: RoleOnboardingStepSummary[] = descriptors.map((desc) => {
    const auto = autoMap[desc.step_id] ?? { detected: false, reasons: [] };
    const manuallyCompleted = completedSteps.includes(desc.step_id);
    const skipped = skippedSteps.includes(desc.step_id);

    let status: OnboardingStepStatus;
    if (desc.step_id === readyStep && completedAt !== null) {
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

    return RoleOnboardingStepSummarySchema.parse({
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

  const progressTotal = descriptors.length;
  const progressDone = steps.filter(
    (s) => s.status === 'COMPLETED' || s.status === 'SKIPPED',
  ).length;
  const progressPct = Math.round((progressDone / progressTotal) * 100);

  return RoleOnboardingStateResponseSchema.parse({
    shop_id: shopId,
    user_id: userId,
    role_code: roleCode,
    current_step: currentStep,
    completed_steps: completedSteps,
    skipped_steps: skippedSteps,
    dismissed_at: dismissedAt,
    completed_at: completedAt,
    is_complete: completedAt !== null,
    is_dismissed: dismissedAt !== null,
    progress_done: progressDone,
    progress_total: progressTotal,
    progress_pct: progressPct,
    preferences,
    steps,
    signals: validatedSignals,
    updated_at: updatedAt,
  });
}

function assertRoleStepListValid(
  roleCode: RoleCode,
  field: string,
  steps: readonly RoleOnboardingStepId[] | undefined,
): void {
  if (!steps) return;
  for (const step of steps) {
    if (!isStepValidForRole(roleCode, step)) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        `Step "${step}" in ${field} is not valid for role ${roleCode}`,
      );
    }
  }
}

export function registerRoleOnboardingRoutes(app: FastifyInstance, ctx: AppContext): void {
  // ============================================================================
  // 1. Read Personal Role Onboarding State (Pure Read — Any Staff Role)
  // ============================================================================
  app.get('/v1/onboarding/me', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const state = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      loadRoleOnboardingSnapshot(client, session.shopId, session.userId, session.roleCode),
    );

    return reply.send(state);
  });

  // ============================================================================
  // 2. Patch Personal Role Onboarding Progress & Bounded Preferences
  // ============================================================================
  app.patch('/v1/onboarding/me', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = UpdateRoleOnboardingRequestSchema.parse(request.body ?? {});

    if (body.current_step !== undefined && !isStepValidForRole(session.roleCode, body.current_step)) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        `Step "${body.current_step}" in current_step is not valid for role ${session.roleCode}`,
      );
    }
    assertRoleStepListValid(session.roleCode, 'mark_completed', body.mark_completed);
    assertRoleStepListValid(session.roleCode, 'unmark_completed', body.unmark_completed);
    assertRoleStepListValid(session.roleCode, 'mark_skipped', body.mark_skipped);
    assertRoleStepListValid(session.roleCode, 'unmark_skipped', body.unmark_skipped);

    const state = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{
        current_step: string;
        completed_steps_jsonb: unknown;
        skipped_steps_jsonb: unknown;
        preferences_jsonb: unknown;
        dismissed_at: Date | string | null;
        completed_at: Date | string | null;
      }>(
        `SELECT current_step, completed_steps_jsonb, skipped_steps_jsonb,
                preferences_jsonb, dismissed_at, completed_at
         FROM user_role_onboarding
         WHERE shop_id = $1 AND user_id = $2 AND role_code = $3
         FOR UPDATE`,
        [session.shopId, session.userId, session.roleCode],
      );
      const existing = existingRes.rows[0];

      const beforeCurrentParsed = RoleOnboardingStepIdSchema.safeParse(existing?.current_step);
      const nextCurrentStep: RoleOnboardingStepId =
        body.current_step ??
        (beforeCurrentParsed.success &&
        isStepValidForRole(session.roleCode, beforeCurrentParsed.data)
          ? beforeCurrentParsed.data
          : getDefaultFirstStep(session.roleCode));

      const completedSet = new Set<RoleOnboardingStepId>(
        parseRoleStepArray(existing?.completed_steps_jsonb, session.roleCode),
      );
      const skippedSet = new Set<RoleOnboardingStepId>(
        parseRoleStepArray(existing?.skipped_steps_jsonb, session.roleCode),
      );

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

      const nextCompleted = orderRoleSteps(session.roleCode, completedSet);
      const nextSkipped = orderRoleSteps(session.roleCode, skippedSet);

      const mergedRaw = {
        ...sanitizePlainRecord(existing?.preferences_jsonb),
        ...(body.preferences ? sanitizePlainRecord(body.preferences) : {}),
      };
      const mergedParsed = RoleOnboardingPreferencesSchema.safeParse(mergedRaw);
      if (!mergedParsed.success) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          mergedParsed.error.issues[0]?.message ?? 'Merged preferences exceed allowed limits',
        );
      }
      const nextPreferences = mergedParsed.data;

      const existingDismissed = toIsoOrNull(existing?.dismissed_at);
      let nextDismissedAt: string | null = existingDismissed;
      if (body.dismissed === true) {
        nextDismissedAt = new Date().toISOString();
      } else if (body.dismissed === false) {
        nextDismissedAt = null;
      }

      await client.query(
        `INSERT INTO user_role_onboarding (
           shop_id, user_id, role_code, current_step,
           completed_steps_jsonb, skipped_steps_jsonb, preferences_jsonb,
           dismissed_at, completed_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9, now())
         ON CONFLICT (shop_id, user_id, role_code) DO UPDATE SET
           current_step = EXCLUDED.current_step,
           completed_steps_jsonb = EXCLUDED.completed_steps_jsonb,
           skipped_steps_jsonb = EXCLUDED.skipped_steps_jsonb,
           preferences_jsonb = EXCLUDED.preferences_jsonb,
           dismissed_at = EXCLUDED.dismissed_at,
           updated_at = now()`,
        [
          session.shopId,
          session.userId,
          session.roleCode,
          nextCurrentStep,
          JSON.stringify(nextCompleted),
          JSON.stringify(nextSkipped),
          JSON.stringify(nextPreferences),
          nextDismissedAt,
          toIsoOrNull(existing?.completed_at),
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'user_role_onboarding',
        entityId: session.userId,
        action: 'ROLE_ONBOARDING_UPDATED',
        before: existing
          ? {
              role_code: session.roleCode,
              current_step: existing.current_step,
              completed_steps: parseRoleStepArray(existing.completed_steps_jsonb, session.roleCode),
              skipped_steps: parseRoleStepArray(existing.skipped_steps_jsonb, session.roleCode),
              dismissed_at: existingDismissed,
            }
          : { role_code: session.roleCode },
        after: {
          role_code: session.roleCode,
          current_step: nextCurrentStep,
          completed_steps: nextCompleted,
          skipped_steps: nextSkipped,
          dismissed_at: nextDismissedAt,
        },
        ipAddress: request.ip,
      });

      return loadRoleOnboardingSnapshot(client, session.shopId, session.userId, session.roleCode);
    });

    return reply.send(state);
  });

  // ============================================================================
  // 3. Complete Personal Role Onboarding
  // ============================================================================
  app.post('/v1/onboarding/me/complete', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const readyStep = getFinalReadyStep(session.roleCode);

    const state = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{
        completed_steps_jsonb: unknown;
        skipped_steps_jsonb: unknown;
        completed_at: Date | string | null;
      }>(
        `SELECT completed_steps_jsonb, skipped_steps_jsonb, completed_at
         FROM user_role_onboarding
         WHERE shop_id = $1 AND user_id = $2 AND role_code = $3
         FOR UPDATE`,
        [session.shopId, session.userId, session.roleCode],
      );
      const existing = existingRes.rows[0];
      const completedSet = new Set<RoleOnboardingStepId>(
        parseRoleStepArray(existing?.completed_steps_jsonb, session.roleCode),
      );
      completedSet.add(readyStep);
      const skippedSet = new Set<RoleOnboardingStepId>(
        parseRoleStepArray(existing?.skipped_steps_jsonb, session.roleCode),
      );
      skippedSet.delete(readyStep);

      await client.query(
        `INSERT INTO user_role_onboarding (
           shop_id, user_id, role_code, current_step,
           completed_steps_jsonb, skipped_steps_jsonb, completed_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, now(), now())
         ON CONFLICT (shop_id, user_id, role_code) DO UPDATE SET
           current_step = EXCLUDED.current_step,
           completed_steps_jsonb = EXCLUDED.completed_steps_jsonb,
           skipped_steps_jsonb = EXCLUDED.skipped_steps_jsonb,
           completed_at = COALESCE(user_role_onboarding.completed_at, now()),
           updated_at = now()`,
        [
          session.shopId,
          session.userId,
          session.roleCode,
          readyStep,
          JSON.stringify(orderRoleSteps(session.roleCode, completedSet)),
          JSON.stringify(orderRoleSteps(session.roleCode, skippedSet)),
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'user_role_onboarding',
        entityId: session.userId,
        action: 'ROLE_ONBOARDING_COMPLETED',
        before: {
          role_code: session.roleCode,
          completed_at: toIsoOrNull(existing?.completed_at),
        },
        after: {
          role_code: session.roleCode,
          current_step: readyStep,
          completed: true,
        },
        ipAddress: request.ip,
      });

      return loadRoleOnboardingSnapshot(client, session.shopId, session.userId, session.roleCode);
    });

    return reply.send(state);
  });

  // ============================================================================
  // 4. Reset Personal Role Onboarding
  // ============================================================================
  app.post('/v1/onboarding/me/reset', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const firstStep = getDefaultFirstStep(session.roleCode);

    const state = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{
        current_step: string;
        completed_at: Date | string | null;
        dismissed_at: Date | string | null;
      }>(
        `SELECT current_step, completed_at, dismissed_at
         FROM user_role_onboarding
         WHERE shop_id = $1 AND user_id = $2 AND role_code = $3
         FOR UPDATE`,
        [session.shopId, session.userId, session.roleCode],
      );
      const existing = existingRes.rows[0];

      await client.query(
        `INSERT INTO user_role_onboarding (
           shop_id, user_id, role_code, current_step,
           completed_steps_jsonb, skipped_steps_jsonb, dismissed_at, completed_at, updated_at
         ) VALUES ($1, $2, $3, $4, '[]'::jsonb, '[]'::jsonb, NULL, NULL, now())
         ON CONFLICT (shop_id, user_id, role_code) DO UPDATE SET
           current_step = EXCLUDED.current_step,
           completed_steps_jsonb = '[]'::jsonb,
           skipped_steps_jsonb = '[]'::jsonb,
           dismissed_at = NULL,
           completed_at = NULL,
           updated_at = now()`,
        [session.shopId, session.userId, session.roleCode, firstStep],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'user_role_onboarding',
        entityId: session.userId,
        action: 'ROLE_ONBOARDING_RESET',
        before: existing
          ? {
              role_code: session.roleCode,
              current_step: existing.current_step,
              completed_at: toIsoOrNull(existing.completed_at),
              dismissed_at: toIsoOrNull(existing.dismissed_at),
            }
          : { role_code: session.roleCode },
        after: {
          role_code: session.roleCode,
          current_step: firstStep,
          completed_at: null,
          dismissed_at: null,
        },
        ipAddress: request.ip,
      });

      return loadRoleOnboardingSnapshot(client, session.shopId, session.userId, session.roleCode);
    });

    return reply.send(state);
  });
}
