import type {
  CoreAgingBucket,
  ExtendedWarrantyClaimStatus,
  PartsCoreReturnDto,
  PartsCoreReturnStatus,
  PartsRmaClaimDto,
  PartsRmaClaimStatus,
  PartsRmaClaimType,
  SubletCategory,
  SubletWorkOrderDto,
  SubletWorkOrderStatus,
  WarrantyClaimDto,
} from '@/lib/api-client';

export const CORE_AGING_META: Record<
  CoreAgingBucket,
  { label: string; variant: 'urgent' | 'monitor' | 'accent' | 'pass' | 'neutral' }
> = {
  OVERDUE: { label: 'Overdue', variant: 'urgent' },
  EXPIRING_7D: { label: 'Expiring <= 7d', variant: 'monitor' },
  OPEN: { label: 'Open', variant: 'accent' },
  CREDITED: { label: 'Credited', variant: 'pass' },
  FORFEITED: { label: 'Forfeited', variant: 'neutral' },
};

export const CORE_STATUS_OPTIONS: readonly {
  value: PartsCoreReturnStatus;
  label: string;
}[] = [
  { value: 'PENDING_REMOVAL', label: 'Pending Removal' },
  { value: 'IN_CORE_BIN', label: 'In Core Bin' },
  { value: 'AWAITING_PICKUP', label: 'Awaiting Pickup' },
  { value: 'SHIPPED_TO_VENDOR', label: 'Shipped to Vendor' },
  { value: 'VENDOR_CREDITED', label: 'Vendor Credited' },
  { value: 'CUSTOMER_CREDITED', label: 'Customer Credited' },
  { value: 'FORFEITED', label: 'Forfeited' },
];

export const RMA_CLAIM_TYPE_OPTIONS: readonly {
  value: PartsRmaClaimType;
  label: string;
}[] = [
  { value: 'DEFECTIVE_RETURN', label: 'Defective Return' },
  { value: 'WARRANTY_LABOR_CLAIM', label: 'Warranty Labor Claim' },
  { value: 'WRONG_PART', label: 'Wrong Part' },
  { value: 'DAMAGED_IN_TRANSIT', label: 'Damaged in Transit' },
];

export const RMA_STATUS_META: Record<
  PartsRmaClaimStatus,
  { label: string; variant: 'accent' | 'monitor' | 'pass' | 'urgent' | 'neutral' }
> = {
  OPEN: { label: 'Open', variant: 'accent' },
  SHIPPED: { label: 'Shipped', variant: 'monitor' },
  CREDIT_PENDING: { label: 'Credit Pending', variant: 'monitor' },
  CREDITED: { label: 'Credited', variant: 'pass' },
  DENIED: { label: 'Denied', variant: 'urgent' },
};

export const WARRANTY_STATUS_META: Record<
  ExtendedWarrantyClaimStatus,
  { label: string; variant: 'neutral' | 'accent' | 'monitor' | 'pass' | 'urgent' }
> = {
  DRAFT: { label: 'Draft', variant: 'neutral' },
  SUBMITTED: { label: 'Submitted', variant: 'accent' },
  ADJUSTER_REVIEW: { label: 'Adjuster Review', variant: 'monitor' },
  APPROVED: { label: 'Approved', variant: 'pass' },
  SPLIT_PAID: { label: 'Split Paid', variant: 'pass' },
  DENIED: { label: 'Denied', variant: 'urgent' },
  CLOSED: { label: 'Closed', variant: 'neutral' },
};

export const SUBLET_CATEGORY_OPTIONS: readonly {
  value: SubletCategory;
  label: string;
}[] = [
  { value: 'TOWING', label: 'Towing' },
  { value: 'ALIGNMENT', label: 'Alignment' },
  { value: 'GLASS', label: 'Auto Glass' },
  { value: 'MACHINE_SHOP', label: 'Machine Shop' },
  { value: 'BODY_PAINT', label: 'Body & Paint' },
  { value: 'ADAS_CALIBRATION', label: 'ADAS Calibration' },
  { value: 'DIAGNOSTIC', label: 'Sublet Diagnostic' },
  { value: 'OTHER', label: 'Other Sublet' },
];

export const SUBLET_STATUS_META: Record<
  SubletWorkOrderStatus,
  { label: string; variant: 'neutral' | 'accent' | 'monitor' | 'pass' | 'urgent' }
> = {
  REQUESTED: { label: 'Requested', variant: 'neutral' },
  DISPATCHED: { label: 'Dispatched', variant: 'monitor' },
  COMPLETED: { label: 'Completed', variant: 'accent' },
  INVOICED_ON_RO: { label: 'Synced to RO', variant: 'pass' },
  CANCELLED: { label: 'Cancelled', variant: 'urgent' },
};

export function computeWarrantySplitPreview(
  grandTotalCents: number,
  authorizedTotalCents: number,
  deductibleCents: number,
): {
  warrantyPayableCents: number;
  customerResponsibilityCents: number;
} {
  const grand = BigInt(Math.max(0, Math.round(grandTotalCents)));
  const auth = BigInt(Math.max(0, Math.round(authorizedTotalCents)));
  const ded = BigInt(Math.max(0, Math.round(deductibleCents)));
  const grossCovered = grand < auth ? grand : auth;
  const warrantyPayable = grossCovered > ded ? grossCovered - ded : 0n;
  const customerPayable = grand - warrantyPayable;
  return {
    warrantyPayableCents: Number(warrantyPayable),
    customerResponsibilityCents: Number(customerPayable),
  };
}

export function computeSubletMarginPreview(
  vendorCostCents: number,
  customerPriceCents: number,
): {
  profitCents: number;
  gpBps: number;
  meetsFloor: boolean;
} {
  const cost = BigInt(Math.max(0, Math.round(vendorCostCents)));
  const price = BigInt(Math.max(0, Math.round(customerPriceCents)));
  const profit = price - cost;
  if (price === 0n) {
    return {
      profitCents: Number(profit),
      gpBps: cost > 0n ? -10000 : 0,
      meetsFloor: cost === 0n,
    };
  }
  const neg = profit < 0n;
  const absNum = (neg ? -profit : profit) * 10000n;
  const rounded = (absNum + price / 2n) / price;
  const gpBps = Number(neg ? -rounded : rounded);
  return {
    profitCents: Number(profit),
    gpBps,
    meetsFloor: gpBps >= 2000,
  };
}

export function extractCoresList(
  raw:
    | { cores?: PartsCoreReturnDto[]; parts_cores?: PartsCoreReturnDto[] }
    | PartsCoreReturnDto[]
    | null
    | undefined,
): PartsCoreReturnDto[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.cores)) return raw.cores;
  if (Array.isArray(raw?.parts_cores)) return raw.parts_cores;
  return [];
}

export function extractRmasList(
  raw:
    | { rmas?: PartsRmaClaimDto[]; parts_rmas?: PartsRmaClaimDto[] }
    | PartsRmaClaimDto[]
    | null
    | undefined,
): PartsRmaClaimDto[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.rmas)) return raw.rmas;
  if (Array.isArray(raw?.parts_rmas)) return raw.parts_rmas;
  return [];
}

export function extractWarrantyClaimsList(
  raw:
    | { warranty_claims?: WarrantyClaimDto[]; claims?: WarrantyClaimDto[] }
    | WarrantyClaimDto[]
    | null
    | undefined,
): WarrantyClaimDto[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.warranty_claims)) return raw.warranty_claims;
  if (Array.isArray(raw?.claims)) return raw.claims;
  return [];
}

export function extractSubletsList(
  raw:
    | { sublets?: SubletWorkOrderDto[]; sublet_work_orders?: SubletWorkOrderDto[] }
    | SubletWorkOrderDto[]
    | null
    | undefined,
): SubletWorkOrderDto[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.sublets)) return raw.sublets;
  if (Array.isArray(raw?.sublet_work_orders)) return raw.sublet_work_orders;
  return [];
}

export function extractWarrantyClaimItem(
  raw:
    | { warranty_claim?: WarrantyClaimDto; claim?: WarrantyClaimDto }
    | WarrantyClaimDto
    | null
    | undefined,
): WarrantyClaimDto | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('warranty_claim' in raw && raw.warranty_claim) return raw.warranty_claim;
  if ('claim' in raw && raw.claim) return raw.claim;
  if ('id' in raw) return raw as WarrantyClaimDto;
  return null;
}

export function extractCoreItem(
  raw:
    | { core?: PartsCoreReturnDto; parts_core?: PartsCoreReturnDto }
    | PartsCoreReturnDto
    | null
    | undefined,
): PartsCoreReturnDto | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('core' in raw && raw.core) return raw.core;
  if ('parts_core' in raw && raw.parts_core) return raw.parts_core;
  if ('id' in raw) return raw as PartsCoreReturnDto;
  return null;
}

export function extractRmaItem(
  raw:
    | { rma?: PartsRmaClaimDto; parts_rma?: PartsRmaClaimDto }
    | PartsRmaClaimDto
    | null
    | undefined,
): PartsRmaClaimDto | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('rma' in raw && raw.rma) return raw.rma;
  if ('parts_rma' in raw && raw.parts_rma) return raw.parts_rma;
  if ('id' in raw) return raw as PartsRmaClaimDto;
  return null;
}

export function extractSubletItem(
  raw:
    | { sublet?: SubletWorkOrderDto; sublet_work_order?: SubletWorkOrderDto }
    | SubletWorkOrderDto
    | null
    | undefined,
): SubletWorkOrderDto | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('sublet' in raw && raw.sublet) return raw.sublet;
  if ('sublet_work_order' in raw && raw.sublet_work_order) return raw.sublet_work_order;
  if ('id' in raw) return raw as SubletWorkOrderDto;
  return null;
}
