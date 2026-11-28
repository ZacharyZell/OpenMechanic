import type {
  AuthorizationEvent,
  CoreReturn,
  Customer,
  DeepLinkTargetProvider,
  DispatchPartsEtaSummary,
  DispatchStage,
  ExternalRepairLink,
  Inspection,
  InspectionItem,
  InspectionMedia,
  Invoice,
  Job,
  LineItem,
  LineType,
  PromoCouponDto,
  PublicShopSpecialDTO,
  PurchaseOrder,
  RepairOrder,
  RoLaneStatus,
  RoRevision,
  Shop,
  Vehicle,
  VehicleSafetyAlertsResult,
} from '@openmechanic/contracts';
import type { RoFinancialSummary } from '@/lib/api-client';

export const ACTIVE_DISPATCH_LANES: readonly RoLaneStatus[] = [
  'INTAKE',
  'INSPECTION',
  'AWAITING_AUTH',
  'WAITING_PARTS',
  'IN_BAY',
  'QC_ROAD_TEST',
  'READY_PICKUP',
];

export const ALL_DISPATCH_LANES: readonly RoLaneStatus[] = [
  ...ACTIVE_DISPATCH_LANES,
  'INVOICED',
  'CLOSED',
];

export const LANE_META: Record<
  RoLaneStatus,
  {
    label: string;
    shortLabel: string;
    badgeVariant: 'neutral' | 'accent' | 'pass' | 'monitor' | 'urgent' | 'outline';
  }
> = {
  INTAKE: { label: 'Intake / Drop-Off', shortLabel: 'Intake', badgeVariant: 'neutral' },
  INSPECTION: { label: 'Inspection (DVI)', shortLabel: 'DVI Insp', badgeVariant: 'accent' },
  AWAITING_AUTH: { label: 'Awaiting Auth', shortLabel: 'Await Auth', badgeVariant: 'monitor' },
  WAITING_PARTS: { label: 'Waiting Parts', shortLabel: 'Wait Parts', badgeVariant: 'urgent' },
  IN_BAY: { label: 'In Bay (WIP)', shortLabel: 'In Bay', badgeVariant: 'accent' },
  QC_ROAD_TEST: { label: 'QC & Road Test', shortLabel: 'QC / Road', badgeVariant: 'monitor' },
  READY_PICKUP: { label: 'Ready for Pickup', shortLabel: 'Ready', badgeVariant: 'pass' },
  INVOICED: { label: 'Invoiced', shortLabel: 'Invoiced', badgeVariant: 'pass' },
  CLOSED: { label: 'Closed', shortLabel: 'Closed', badgeVariant: 'outline' },
  VOIDED: { label: 'Voided', shortLabel: 'Voided', badgeVariant: 'urgent' },
};

export interface NormalizedDispatchCard {
  id: string;
  ro_number: number;
  lane_status: RoLaneStatus;
  bay_label: string | null;
  key_tag: string | null;
  is_waiter: boolean;
  is_teardown: boolean;
  promised_at: string | null;
  customer_concern: string | null;
  customer_name: string;
  vehicle_label: string;
  license_plate: string | null;
  vin: string | null;
  lead_tech_name: string | null;
  subtotal_cents: number;
  version: number;
  updated_at?: string;
  dispatch_stage?: DispatchStage | null;
  parts_eta_summary?: DispatchPartsEtaSummary | null;
}

export function normalizeDispatchCards(payload: unknown): NormalizedDispatchCard[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  const list = Array.isArray(obj.repair_orders)
    ? obj.repair_orders
    : Array.isArray(obj.cards)
      ? obj.cards
      : [];

  return list.map((rawItem) => {
    const r = rawItem as Record<string, unknown>;
    const customerName =
      (typeof r.customer_name === 'string' && r.customer_name) ||
      (typeof r.company_name === 'string' && r.company_name) ||
      [r.first_name, r.last_name]
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .join(' ') ||
      'Customer';

    const vehicleLabel =
      (typeof r.vehicle_label === 'string' && r.vehicle_label) ||
      [r.year, r.make, r.model]
        .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
        .join(' ') ||
      'Vehicle';

    return {
      id: String(r.id ?? ''),
      ro_number: Number(r.ro_number ?? 0),
      lane_status: (r.lane_status as RoLaneStatus) ?? 'INTAKE',
      bay_label: (r.bay_label as string | null) ?? null,
      key_tag: (r.key_tag as string | null) ?? null,
      is_waiter: Boolean(r.is_waiter),
      is_teardown: Boolean(r.is_teardown),
      promised_at: (r.promised_at as string | null) ?? null,
      customer_concern: (r.customer_concern as string | null) ?? null,
      customer_name: customerName,
      vehicle_label: vehicleLabel,
      license_plate: (r.license_plate as string | null) ?? null,
      vin: (r.vin as string | null) ?? null,
      lead_tech_name: (r.lead_tech_name as string | null) ?? null,
      subtotal_cents: Number(
        r.grand_total_cents ?? r.subtotal_cents ?? r.promised_ceiling_cents ?? 0,
      ),
      version: Number(r.version ?? 1),
      updated_at: (r.updated_at as string | undefined) ?? undefined,
      dispatch_stage: (r.dispatch_stage as DispatchStage | null | undefined) ?? null,
      parts_eta_summary:
        (r.parts_eta_summary as DispatchPartsEtaSummary | null | undefined) ?? null,
    };
  });
}

export interface NormalizedCounterMetrics {
  parts_retail_cents: number;
  parts_cost_cents: number;
  parts_gp_bps: number;
  parts_gp_percent: number;
  labor_retail_cents: number;
  total_billed_hours: number;
  effective_labor_rate_cents: number;
  total_cost_cents: number;
  total_gp_bps: number;
  total_gp_percent: number;
}

export interface NormalizedBarCeiling {
  compliance_profile: string;
  authorized_ceiling_cents: number;
  proposed_total_cents: number;
  overage_cents: number;
  max_permitted_overage_cents: number;
  effective_ceiling_cents: number;
  allowed: boolean;
  requires_reauthorization: boolean;
}

export interface NormalizedRoFinancials {
  parts_subtotal_cents: number;
  labor_subtotal_cents: number;
  sublet_subtotal_cents: number;
  fees_subtotal_cents: number;
  cores_subtotal_cents: number;
  discount_cents: number;
  tax_cents: number;
  grand_total_cents: number;
  tax_exempt_applied: boolean;
  counter_metrics: NormalizedCounterMetrics;
  bar_ceiling: NormalizedBarCeiling;
}

export interface NormalizedRoDetail {
  ro: RepairOrder;
  shop: Partial<Shop> & {
    name?: string;
    compliance_profile?: string;
    state_reg_label?: string | null;
    state_reg_number?: string | null;
  };
  customer: Customer;
  vehicle: Vehicle;
  jobs: Array<Job & { line_items: LineItem[] }>;
  revisions: RoRevision[];
  authorizations: AuthorizationEvent[];
  financials: NormalizedRoFinancials;
  inspection: (Inspection & { items: InspectionItem[]; media: InspectionMedia[] }) | null;
  purchase_orders: PurchaseOrder[];
  core_returns: CoreReturn[];
  invoices: Invoice[];
  repair_links: ExternalRepairLink[];
  promo_coupon_id?: string | null;
  attributed_campaign_id?: string | null;
  applied_promo?: PromoCouponDto | PublicShopSpecialDTO | null;
  booked_promo_code?: string | null;
  promo_discount_cents?: number;
}

export function normalizeRoDetail(raw: unknown): NormalizedRoDetail {
  const d = (raw ?? {}) as Record<string, unknown>;
  const ro = (d.repair_order ?? d.ro) as RepairOrder;
  const shop = (d.shop ?? { compliance_profile: 'CA_BAR' }) as NormalizedRoDetail['shop'];
  const customer = d.customer as Customer;
  const vehicle = d.vehicle as Vehicle;

  const rawJobs = Array.isArray(d.jobs) ? (d.jobs as Array<Job & { line_items?: LineItem[] }>) : [];
  const flatLines = Array.isArray(d.line_items) ? (d.line_items as LineItem[]) : [];

  const jobs = rawJobs.map((job) => ({
    ...job,
    line_items: Array.isArray(job.line_items)
      ? job.line_items
      : flatLines.filter((li) => li.job_id === job.id),
  }));

  const rawFs = (d.financial_summary ?? d.financials ?? {}) as Record<string, unknown> &
    Partial<RoFinancialSummary>;
  const rawCm = (rawFs.counter_metrics ?? {}) as Partial<NormalizedCounterMetrics>;
  const rawBar = (rawFs.bar_ceiling ?? {}) as Partial<NormalizedBarCeiling>;

  const grandTotal = Number(rawFs.grand_total_cents ?? 0);
  const partsRetail = Number(rawCm.parts_retail_cents ?? rawFs.parts_subtotal_cents ?? 0);
  const partsGpBps = Number(rawCm.parts_gp_bps ?? rawFs.parts_gp_bps ?? 0);
  const totalGpBps = Number(rawCm.total_gp_bps ?? rawFs.total_gp_bps ?? 0);
  const effRate = Number(
    rawCm.effective_labor_rate_cents ?? rawFs.effective_labor_rate_cents ?? 0,
  );
  const billedHours =
    Number(rawCm.total_billed_hours ?? 0) ||
    jobs
      .flatMap((j) => j.line_items)
      .filter((l) => l.line_type === 'REPAIR_LABOR' || l.line_type === 'DIAGNOSTIC_LABOR')
      .reduce((acc, l) => acc + Number(l.billed_hours ?? 0), 0);

  const authorizations = Array.isArray(d.authorization_events)
    ? (d.authorization_events as AuthorizationEvent[])
    : Array.isArray(d.authorizations)
      ? (d.authorizations as AuthorizationEvent[])
      : [];
  const revisions = Array.isArray(d.revisions) ? (d.revisions as RoRevision[]) : [];
  const activeAuthRev = revisions.find(
    (r) => r.id === ro?.active_authorized_revision_id || r.status === 'AUTHORIZED',
  );
  const ceilingCents = Number(
    rawBar.authorized_ceiling_cents ??
      rawFs.authorized_ceiling_cents ??
      authorizations[0]?.authorized_total_cents ??
      ro?.promised_ceiling_cents ??
      activeAuthRev?.authorized_ceiling_cents ??
      0,
  );
  const overageCents =
    rawBar.overage_cents !== undefined
      ? Number(rawBar.overage_cents)
      : activeAuthRev
        ? Math.max(0, grandTotal - ceilingCents)
        : 0;
  const requiresReauth =
    rawBar.requires_reauthorization !== undefined
      ? Boolean(rawBar.requires_reauthorization)
      : Boolean(activeAuthRev && grandTotal > ceilingCents);

  const rawInsp = d.inspection as
    | (Inspection & { items?: InspectionItem[]; media?: InspectionMedia[] })
    | null
    | undefined;

  const invoices = Array.isArray(d.invoices)
    ? (d.invoices as Invoice[])
    : d.invoice
      ? [d.invoice as Invoice]
      : [];

  const repairLinks = Array.isArray(d.repair_links)
    ? (d.repair_links as ExternalRepairLink[])
    : buildFallbackDeepLinks({
        vin: vehicle?.vin ?? undefined,
        year: vehicle?.year ?? undefined,
        make: vehicle?.make ?? undefined,
        model: vehicle?.model ?? undefined,
        engine: vehicle?.engine ?? undefined,
      });

  return {
    ro,
    shop,
    customer,
    vehicle,
    jobs,
    revisions,
    authorizations,
    financials: {
      parts_subtotal_cents: Number(rawFs.parts_subtotal_cents ?? 0),
      labor_subtotal_cents: Number(rawFs.labor_subtotal_cents ?? 0),
      sublet_subtotal_cents: Number(rawFs.sublet_subtotal_cents ?? 0),
      fees_subtotal_cents: Number(rawFs.fees_subtotal_cents ?? 0),
      cores_subtotal_cents: Number(rawFs.cores_subtotal_cents ?? 0),
      discount_cents: Number(rawFs.discount_cents ?? 0),
      tax_cents: Number(rawFs.tax_cents ?? 0),
      grand_total_cents: grandTotal,
      tax_exempt_applied: Boolean(rawFs.tax_exempt_applied),
      counter_metrics: {
        parts_retail_cents: partsRetail,
        parts_cost_cents: Number(rawCm.parts_cost_cents ?? rawFs.parts_cost_cents ?? 0),
        parts_gp_bps: partsGpBps,
        parts_gp_percent: Number(rawCm.parts_gp_percent ?? partsGpBps / 100),
        labor_retail_cents: Number(rawCm.labor_retail_cents ?? rawFs.labor_subtotal_cents ?? 0),
        total_billed_hours: billedHours,
        effective_labor_rate_cents: effRate,
        total_cost_cents: Number(rawCm.total_cost_cents ?? 0),
        total_gp_bps: totalGpBps,
        total_gp_percent: Number(rawCm.total_gp_percent ?? totalGpBps / 100),
      },
      bar_ceiling: {
        compliance_profile: String(
          rawBar.compliance_profile ?? shop.compliance_profile ?? 'CA_BAR',
        ),
        authorized_ceiling_cents: ceilingCents,
        proposed_total_cents: Number(rawBar.proposed_total_cents ?? grandTotal),
        overage_cents: overageCents,
        max_permitted_overage_cents: Number(rawBar.max_permitted_overage_cents ?? 0),
        effective_ceiling_cents: Number(rawBar.effective_ceiling_cents ?? ceilingCents),
        allowed: rawBar.allowed !== undefined ? Boolean(rawBar.allowed) : !requiresReauth,
        requires_reauthorization: requiresReauth,
      },
    },
    inspection: rawInsp
      ? {
          ...rawInsp,
          items: Array.isArray(rawInsp.items) ? rawInsp.items : [],
          media: Array.isArray(rawInsp.media) ? rawInsp.media : [],
        }
      : null,
    purchase_orders: Array.isArray(d.purchase_orders)
      ? (d.purchase_orders as PurchaseOrder[])
      : [],
    core_returns: Array.isArray(d.core_returns)
      ? (d.core_returns as CoreReturn[])
      : [],
    invoices,
    repair_links: repairLinks,
    promo_coupon_id:
      (d.promo_coupon_id as string | null | undefined) ??
      ((ro as { promo_coupon_id?: string | null } | undefined)?.promo_coupon_id ??
        null),
    attributed_campaign_id:
      (d.attributed_campaign_id as string | null | undefined) ??
      ((ro as { attributed_campaign_id?: string | null } | undefined)
        ?.attributed_campaign_id ?? null),
    applied_promo:
      (d.applied_promo as PromoCouponDto | PublicShopSpecialDTO | null | undefined) ??
      (d.promo_coupon as PromoCouponDto | PublicShopSpecialDTO | null | undefined) ??
      null,
    booked_promo_code:
      (d.booked_promo_code as string | null | undefined) ?? null,
    promo_discount_cents:
      typeof d.promo_discount_cents === 'number'
        ? d.promo_discount_cents
        : undefined,
  };
}

const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const VIN_TRANSLITERATION: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8,
  J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
  '0': 0, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
};

export function normalizeVinClient(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Pure browser-safe ISO 3779 / 49 CFR § 565 VIN check-digit validator.
 * Avoids importing `node:crypto` from `@openmechanic/contracts` into client bundles.
 */
export function validateVinCheckDigitClient(rawVin: string): boolean {
  const vin = normalizeVinClient(rawVin);
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) return false;

  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    const ch = vin[i];
    if (!ch) return false;
    const val = VIN_TRANSLITERATION[ch];
    const weight = VIN_WEIGHTS[i];
    if (val === undefined || weight === undefined) return false;
    sum += val * weight;
  }
  const rem = sum % 11;
  const expected = rem === 10 ? 'X' : String(rem);
  return vin[8] === expected;
}

const DEEP_LINK_BASES: Record<
  DeepLinkTargetProvider,
  { label: string; baseUrl: string }
> = {
  ALLDATA: {
    label: 'ALLDATA Repair (BYO Subscription)',
    baseUrl: 'https://my.alldata.com/repair/#/search',
  },
  PRO_DEMAND: {
    label: 'Mitchell 1 ProDemand (BYO Subscription)',
    baseUrl: 'https://www2.prodemand.com/Main/Index',
  },
  IDENTIFIX: {
    label: 'Identifix Direct-Hit (BYO Subscription)',
    baseUrl: 'https://www.identifix.com/DirectHit/Search',
  },
};

export function buildFallbackDeepLinks(vehicle: {
  vin?: string;
  year?: number;
  make?: string;
  model?: string;
  engine?: string;
}): ExternalRepairLink[] {
  const params = new URLSearchParams();
  if (vehicle.vin) params.set('vin', vehicle.vin.toUpperCase());
  if (vehicle.year) params.set('year', String(vehicle.year));
  if (vehicle.make) params.set('make', vehicle.make);
  if (vehicle.model) params.set('model', vehicle.model);
  if (vehicle.engine) params.set('engine', vehicle.engine);
  const qs = params.toString();

  return (['ALLDATA', 'PRO_DEMAND', 'IDENTIFIX'] as const).map((provider) => {
    const meta = DEEP_LINK_BASES[provider];
    const url = new URL(meta.baseUrl);
    if (provider === 'ALLDATA') {
      url.hash = qs ? `#/search?${qs}` : '#/search';
    } else {
      url.search = qs;
    }
    return {
      provider,
      label: meta.label,
      url: url.toString(),
      requiresShopSubscription: true,
      isScrapingOrProxy: false,
    };
  });
}

export function getLineTypeBadge(lineType: LineType): {
  label: string;
  variant: 'neutral' | 'accent' | 'pass' | 'monitor' | 'urgent' | 'outline';
} {
  switch (lineType) {
    case 'PART':
      return { label: 'PART', variant: 'accent' };
    case 'REPAIR_LABOR':
    case 'DIAGNOSTIC_LABOR':
      return { label: 'LABOR', variant: 'pass' };
    case 'CORE_DEPOSIT':
      return { label: 'CORE', variant: 'monitor' };
    case 'SHOP_SUPPLY':
    case 'HAZMAT_FEE':
    case 'TIRE_FEE':
      return { label: 'FEE', variant: 'outline' };
    case 'SUBLET':
      return { label: 'SUBLET', variant: 'neutral' };
    case 'DISCOUNT':
      return { label: 'DISC', variant: 'urgent' };
  }
}

export interface SafetyAlertsApiResponse {
  safety_alerts: VehicleSafetyAlertsResult;
  repair_links: ExternalRepairLink[];
}
