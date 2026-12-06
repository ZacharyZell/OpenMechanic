// ============================================================================
// V1.25 Plain-English Display Labels, Phone/Currency Helpers & DTC Explainer
// Client-safe module (zero runtime imports from @openmechanic/contracts or finance)
// ============================================================================

export const LINE_TYPE_LABELS = {
  PART: 'Part',
  REPAIR_LABOR: 'Labor',
  DIAGNOSTIC_LABOR: 'Diagnostic Labor',
  SUBLET: 'Sublet Service',
  SHOP_SUPPLY: 'Shop Supplies',
  HAZMAT_FEE: 'Environmental Disposal',
  TIRE_FEE: 'Tire Recycling Fee',
  CORE_DEPOSIT: 'Core Deposit',
  DISCOUNT: 'Discount',
} as const satisfies Readonly<Record<string, string>>;

export const OLD_PARTS_PREF_LABELS = {
  NOT_REQUESTED: 'Shop Disposal (Standard)',
  RETURN_REQUESTED: 'Save Old Parts for Pickup',
  WAIVED: 'Customer Waived Return',
  EXEMPT_CORE_OR_WARRANTY: 'Core / Warranty Exchange (Required by Manufacturer)',
} as const satisfies Readonly<Record<string, string>>;

export const RECEIVE_OUTCOME_LABELS = {
  EXACT: 'Received Complete',
  SHORT_SHIP: 'Short-Shipped',
  BACKORDER: 'Backordered',
  DAMAGED_RMA: 'Damaged (Return)',
} as const satisfies Readonly<Record<string, string>>;

export const CORE_VENDOR_STATUS_LABELS = {
  PENDING_REMOVAL: 'Needs Removal',
  IN_CORE_BIN: 'In Core Bin',
  AWAITING_PICKUP: 'Ready for Driver Pickup',
  SHIPPED_TO_VENDOR: 'Returned to Supplier',
  CREDIT_PENDING: 'Waiting on Credit',
  CREDITED: 'Credit Received',
  VENDOR_CREDITED: 'Credit Received',
  CUSTOMER_CREDITED: 'Customer Credited',
  FORFEITED: 'Written Off',
} as const satisfies Readonly<Record<string, string>>;

export const CORE_CUSTOMER_STATUS_LABELS = {
  CHARGED_ON_RO: 'Core Deposit Charged',
  OLD_CORE_RETURNED: 'Core Returned',
  CREDITED_TO_CUSTOMER: 'Credited to Customer',
  WAIVED: 'Core Waived',
} as const satisfies Readonly<Record<string, string>>;

export const PARTS_RMA_STATUS_LABELS = {
  DRAFT: 'Draft Return',
  OPEN: 'Open Claim',
  SUBMITTED: 'Submitted',
  RMA_ISSUED: 'Return Approved',
  SHIPPED: 'Returned to Supplier',
  CREDITED: 'Credit Received',
  DENIED: 'Denied',
  CLOSED: 'Closed',
} as const satisfies Readonly<Record<string, string>>;

export const APPROVAL_STATUS_LABELS = {
  PENDING: 'Awaiting Approval',
  AUTHORIZED: 'Approved',
  DECLINED: 'Declined',
} as const satisfies Readonly<Record<string, string>>;

export const WARRANTY_CLAIM_STATUS_LABELS = {
  DRAFT: 'Draft Claim',
  SUBMITTED: 'Submitted',
  ADJUSTER_REVIEW: 'Adjuster Review',
  APPROVED: 'Approved',
  SPLIT_PAID: 'Split Paid',
  PAID: 'Paid',
  DENIED: 'Denied',
  CLOSED: 'Closed',
  OPEN: 'Open Claim',
  RMA_ISSUED: 'Return Approved',
  SHIPPED: 'Returned to Supplier',
  CREDITED: 'Credit Received',
  PARTS_WARRANTY: 'Parts Warranty',
  SHOP_COMEBACK: 'Shop Comeback',
  WARRANTY_ESC: 'Extended Warranty',
} as const satisfies Readonly<Record<string, string>>;

export const AUTH_CHANNEL_LABELS = {
  PORTAL_ESIGN: 'Approved via Customer Link',
  SMS_CONFIRM: 'Approved by Text Message',
  SMS_PORTAL: 'Approved via Text Link',
  PHONE_ORAL: 'Approved by Phone',
  IN_PERSON_SIGN: 'Signed in Person',
  FLEET_PO: 'Fleet Purchase Order',
} as const satisfies Readonly<Record<string, string>>;

export const REVISION_TYPE_LABELS = {
  INITIAL_ESTIMATE: 'Initial Estimate',
  SUPPLEMENT: 'Additional Work',
  TEARDOWN: 'Inspection Tear-Down',
  REVERSAL: 'Estimate Adjustment',
} as const satisfies Readonly<Record<string, string>>;

export const JOB_TIER_LABELS = {
  SINGLE: 'Standard',
  GOOD: 'Good',
  BETTER: 'Better',
  BEST: 'Best',
} as const satisfies Readonly<Record<string, string>>;

export const AUDIT_STATUS_LABELS = {
  PENDING: 'Needs Review',
  AUDITED: 'Audited OK',
  FLAGGED_FOR_OWNER: 'Flagged for Owner',
} as const satisfies Readonly<Record<string, string>>;

export const CLOSEOUT_BATCH_STATUS_LABELS = {
  OPEN: 'Open',
  AUDITED: 'Ready to Close',
  CLOSED: 'Closed',
} as const satisfies Readonly<Record<string, string>>;

export const PTO_TYPE_LABELS = {
  SICK: 'CA Paid Sick Leave',
  VACATION: 'Earned Vacation',
} as const satisfies Readonly<Record<string, string>>;

export const PTO_STATUS_LABELS = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  DENIED: 'Denied',
  APPLIED: 'Applied to Payroll',
} as const satisfies Readonly<Record<string, string>>;

export const TENDER_TYPE_LABELS = {
  CARD: 'Credit Card',
  CHECK: 'Check',
  CASH: 'Cash',
  ACH: 'ACH / Bank Transfer',
  FLEET_ON_ACCOUNT: 'On Account / Fleet',
  EXTERNAL_TERMINAL: 'Credit Card (Terminal)',
  WARRANTY_ESC: 'Extended Warranty',
  WARRANTY_SPLIT: 'Warranty Split',
} as const satisfies Readonly<Record<string, string>>;

export const ROLE_DISPLAY_LABELS = {
  OWNER: 'Shop Owner',
  MANAGER: 'Shop Manager',
  SERVICE_ADVISOR: 'Service Advisor',
  PARTS_MANAGER: 'Parts Manager',
  BOOKKEEPER: 'Bookkeeper',
  TECH: 'Technician',
} as const satisfies Readonly<Record<string, string>>;

export type ClientPermissionCategory = 'COUNTER' | 'PARTS' | 'ACCOUNTING' | 'ADMIN';

export const PERMISSION_CATEGORY_LABELS: Readonly<Record<ClientPermissionCategory, string>> = {
  COUNTER: 'Counter & Pricing',
  PARTS: 'Parts & Inventory',
  ACCOUNTING: 'Accounting, Reports & Payroll',
  ADMIN: 'Shop Admin & Team',
};

export type ClientPermissionCode =
  | 'ro.estimate_write'
  | 'ro.discounts_apply'
  | 'billing.invoice_collect'
  | 'billing.void_refund'
  | 'parts.inventory_manage'
  | 'parts.po_order_receive'
  | 'parts.cores_rma_sublets'
  | 'reports.financial_view'
  | 'accounting.closeout_tax'
  | 'payroll.view_rates'
  | 'payroll.run_approve'
  | 'enterprise.rollup_transfers'
  | 'shop.settings_edit'
  | 'shop.integrations_manage'
  | 'shop.backups_import'
  | 'team.manage';

export interface PermissionCatalogItem {
  code: ClientPermissionCode;
  category: ClientPermissionCategory;
  title: string;
  description: string;
}

export const PERMISSION_CATALOG: readonly PermissionCatalogItem[] = [
  {
    code: 'ro.estimate_write',
    category: 'COUNTER',
    title: 'Build Estimates & Dispatch ROs',
    description: 'Check in vehicles, write jobs/parts/labor, move dispatch lanes, and send customer approvals.',
  },
  {
    code: 'ro.discounts_apply',
    category: 'COUNTER',
    title: 'Apply Estimate Discounts & Promos',
    description: 'Add dollar or percentage discounts, promo coupons, and price overrides on repair orders.',
  },
  {
    code: 'billing.invoice_collect',
    category: 'COUNTER',
    title: 'Finalize Invoices & Take Payments',
    description: 'Finalize repair order invoices, collect card/cash/check payments, and email/print receipts.',
  },
  {
    code: 'billing.void_refund',
    category: 'COUNTER',
    title: 'Void Invoices & Issue Refunds',
    description: 'Void finalized invoices, reverse posted payments, or write off open customer balances.',
  },
  {
    code: 'parts.inventory_manage',
    category: 'PARTS',
    title: 'Manage Parts Inventory & Tires',
    description: 'Edit stocked parts quantities, bin locations, cycle counts, and DOT tire records.',
  },
  {
    code: 'parts.po_order_receive',
    category: 'PARTS',
    title: 'Order & Receive Purchase Orders',
    description: 'Create supplier POs, use wholesaler punchouts, and check in received parts shipments.',
  },
  {
    code: 'parts.cores_rma_sublets',
    category: 'PARTS',
    title: 'Track Cores, RMAs, Sublets & Warranties',
    description: 'Process core returns, vendor credits, defective part RMAs, sublet POs, and warranty claims.',
  },
  {
    code: 'reports.financial_view',
    category: 'ACCOUNTING',
    title: 'View Shop Sales, A/R & Tax Reports',
    description: 'Access Money & Reports dashboards, customer statements, A/R aging, and CDTFA sales tax exports.',
  },
  {
    code: 'accounting.closeout_tax',
    category: 'ACCOUNTING',
    title: 'Daily Closeout & QuickBooks Deposits',
    description: 'Audit daily register batches, flag discrepancies for the owner, close days, and export QBD .iif deposits.',
  },
  {
    code: 'payroll.view_rates',
    category: 'ACCOUNTING',
    title: 'View Team Pay Rates, Timecards & PTO',
    description: 'Inspect employee hourly/flat rates, edit Mon–Fri timecards, approve PTO requests, and export ADP/QBD.',
  },
  {
    code: 'payroll.run_approve',
    category: 'ACCOUNTING',
    title: 'Run, Approve, Lock & Void Payroll',
    description: 'Generate weekly payroll runs, edit pay plans, adjust payouts, approve, lock, or void pay periods.',
  },
  {
    code: 'enterprise.rollup_transfers',
    category: 'ACCOUNTING',
    title: 'Multi-Location Rollup & Transfers',
    description: 'View organization-wide branch rollups and transfer parts or employees across shop locations.',
  },
  {
    code: 'shop.settings_edit',
    category: 'ADMIN',
    title: 'Edit Shop Profile, Labor & Tax Rates',
    description: 'Change shop hours, labor rate matrices, parts markup, BAR/EPA disclosures, and tax jurisdictions.',
  },
  {
    code: 'shop.integrations_manage',
    category: 'ADMIN',
    title: 'Configure Twilio, Stripe & QuickBooks Keys',
    description: 'Connect or rotate external SMS, card terminal, parts supplier, and QuickBooks sync credentials.',
  },
  {
    code: 'shop.backups_import',
    category: 'ADMIN',
    title: 'Run Shop Backups & CSV Data Imports',
    description: 'Download encrypted full-shop JSON backups, restore drills, and bulk import historical CSV data.',
  },
  {
    code: 'team.manage',
    category: 'ADMIN',
    title: 'Manage Team, Logins, PINs & Permissions',
    description: 'Add staff, send 72h invite links, reset passwords/Bay PINs, adjust permissions, and deactivate accounts.',
  },
] as const;

const ALL_CLIENT_PERMISSIONS: readonly ClientPermissionCode[] = PERMISSION_CATALOG.map((p) => p.code);

export const ROLE_DEFAULT_PERMISSIONS_CLIENT: Readonly<Record<string, readonly ClientPermissionCode[]>> = {
  OWNER: ALL_CLIENT_PERMISSIONS,
  MANAGER: ALL_CLIENT_PERMISSIONS,
  SERVICE_ADVISOR: [
    'ro.estimate_write',
    'ro.discounts_apply',
    'billing.invoice_collect',
    'parts.inventory_manage',
    'parts.po_order_receive',
    'parts.cores_rma_sublets',
    'reports.financial_view',
    'shop.integrations_manage',
  ],
  PARTS_MANAGER: [
    'parts.inventory_manage',
    'parts.po_order_receive',
    'parts.cores_rma_sublets',
    'enterprise.rollup_transfers',
  ],
  BOOKKEEPER: [
    'billing.invoice_collect',
    'parts.cores_rma_sublets',
    'reports.financial_view',
    'accounting.closeout_tax',
    'payroll.view_rates',
  ],
  TECH: [],
};

const VALID_CLIENT_PERMISSION_SET = new Set<string>(ALL_CLIENT_PERMISSIONS);
const FORBIDDEN_PERM_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export function computeEffectivePermissionsClient(
  roleCode: string,
  overrides?: Record<string, boolean> | null,
): ClientPermissionCode[] {
  if (roleCode === 'OWNER') {
    return [...ALL_CLIENT_PERMISSIONS];
  }
  const effective = new Set<ClientPermissionCode>(
    ROLE_DEFAULT_PERMISSIONS_CLIENT[roleCode] ?? [],
  );
  if (overrides && typeof overrides === 'object') {
    for (const key of Object.getOwnPropertyNames(overrides)) {
      if (FORBIDDEN_PERM_KEYS.has(key) || !VALID_CLIENT_PERMISSION_SET.has(key)) {
        continue;
      }
      const val = overrides[key];
      if (val === true) {
        effective.add(key as ClientPermissionCode);
      } else if (val === false) {
        effective.delete(key as ClientPermissionCode);
      }
    }
  }
  return ALL_CLIENT_PERMISSIONS.filter((code) => effective.has(code));
}

function humanizeFallbackCode(code: string): string {
  return code
    .trim()
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function formatEnumDisplayLabel(
  map: Readonly<Record<string, string>>,
  code: string | null | undefined,
  emptyFallback = 'Standard',
): string {
  if (!code || code.trim() === '') {
    return emptyFallback;
  }
  const upper = code.trim().toUpperCase();
  return map[upper] ?? map[code.trim()] ?? humanizeFallbackCode(code);
}

/**
 * Formats "+14153820368" or "415-555-8899" as "(415) 382-0368".
 */
export function formatUsPhoneDisplay(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) {
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  if (digits.length === 11 && digits.startsWith('1')) {
    const local = digits.slice(1);
    return `(${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}`;
  }
  return trimmed;
}

/**
 * Normalizes "415-555-8899", "(415) 555-8899", or "14155558899" to E.164 "+14155558899".
 * Returns null if empty or invalid (< 10 digits or > 15 digits).
 */
export function normalizeUsPhoneToE164(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  return null;
}

/**
 * Formats "17:00" or "17:00:00" as "5:00 PM".
 */
export function formatCutoffTime12h(raw: string | null | undefined): string {
  if (!raw) return '';
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(raw.trim());
  if (!m) return raw;
  const hour24 = Number.parseInt(m[1]!, 10);
  const mins = m[2]!;
  if (Number.isNaN(hour24) || hour24 < 0 || hour24 > 23) return raw;
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${mins} ${suffix}`;
}

/**
 * Parses human currency text ("$45.00", "45.00", "$1,234.5", ".50") into
 * exact non-negative integer cents using pure BigInt digit math (zero float).
 */
export function parseCurrencyInputToCents(raw: string): bigint | null {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.replace(/[$,\s]/g, '').trim();
  if (cleaned === '') return null;
  if (cleaned.startsWith('.')) cleaned = `0${cleaned}`;
  if (cleaned.endsWith('.')) cleaned = `${cleaned}0`;
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;

  const [wholeStr = '0', fracRaw = ''] = cleaned.split('.');
  const padded = `${fracRaw}000`;
  const twoDigits = BigInt(padded.slice(0, 2));
  const thirdDigit = Number(padded[2] ?? '0');
  return BigInt(wholeStr) * 100n + twoDigits + (thirdDigit >= 5 ? 1n : 0n);
}

export function evaluateTechEfficiencyStatus(input: {
  flaggedHundredths: bigint;
  clockedMinutes: bigint;
  minClockMinutes?: bigint;
}): {
  efficiencyBps: bigint;
  clockedIncomplete: boolean;
  anomalyFlagged: boolean;
} {
  const minClockMinutes = input.minClockMinutes ?? 60n;
  if (input.clockedMinutes <= 0n) {
    return {
      efficiencyBps: 0n,
      clockedIncomplete: true,
      anomalyFlagged: false,
    };
  }
  const num = input.flaggedHundredths * 600_000n;
  const denom = input.clockedMinutes * 100n;
  const efficiencyBps = (num + denom / 2n) / denom;
  const anomalyFlagged = efficiencyBps > 30_000n;
  const clockedIncomplete =
    input.flaggedHundredths <= 0n ||
    (input.clockedMinutes < minClockMinutes && anomalyFlagged);
  return { efficiencyBps, clockedIncomplete, anomalyFlagged };
}

export function isHeavyDutyVehicleLabel(
  make: string | null | undefined,
  model: string | null | undefined,
): boolean {
  const combined = `${make ?? ''} ${model ?? ''}`.toUpperCase();
  return /(TRANSIT\s*350|2500|3500|4500|F-?250|F-?350|F-?450|SPRINTER|PROMASTER|HD\b)/.test(
    combined,
  );
}

/**
 * Converts a fleet PO regex (e.g. `^NBF-PO-[0-9]{4}-[0-9]{2,}$`)
 * into a human-friendly example (`e.g., NBF-PO-2026-01`) with zero regex syntax.
 */
export function formatPoPatternExample(
  regex: string | null | undefined,
  fallback = 'e.g., PO-2026-01',
): string {
  if (!regex || regex.trim() === '') {
    return fallback;
  }
  let s = regex.trim();
  if (s.startsWith('^')) s = s.slice(1);
  if (s.endsWith('$')) s = s.slice(0, -1);

  if (s === 'NBF-PO-[0-9]{4}-[0-9]{2,}') {
    return 'e.g., NBF-PO-2026-01';
  }

  s = s
    .replace(/\[0-9\]\{4\}|\\d\{4\}/g, '2026')
    .replace(/\[0-9\]\{(\d+),?\}/g, (_m, lenStr: string) => {
      const len = Math.max(1, Math.min(8, Number.parseInt(lenStr, 10) || 2));
      return '0'.repeat(len - 1) + '1';
    })
    .replace(/\\d\{(\d+),?\}/g, (_m, lenStr: string) => {
      const len = Math.max(1, Math.min(8, Number.parseInt(lenStr, 10) || 2));
      return '0'.repeat(len - 1) + '1';
    })
    .replace(/\[A-Z0-9\]\{(\d+),?\}/gi, (_m, lenStr: string) => {
      const len = Math.max(1, Math.min(8, Number.parseInt(lenStr, 10) || 3));
      return 'A' + '1'.repeat(len - 1);
    })
    .replace(/\[A-Z\]\{(\d+),?\}/gi, (_m, lenStr: string) => {
      const len = Math.max(1, Math.min(8, Number.parseInt(lenStr, 10) || 2));
      return 'AB'.repeat(Math.ceil(len / 2)).slice(0, len);
    })
    .replace(/\[0-9\]\+|\\d\+/g, '101')
    .replace(/\[0-9\]\*|\\d\*/g, '01')
    .replace(/\[0-9\]|\\d/g, '1');

  if (/[\\^$*+?()[\]{}|]/.test(s) || s.trim() === '') {
    return fallback;
  }

  return `e.g., ${s}`;
}

export interface PlainDtcExplanation {
  code: string;
  title: string;
  plain_summary: string;
  drivability_note: string;
}

const PLAIN_DTC_CATALOG: Readonly<
  Record<string, Omit<PlainDtcExplanation, 'code'>>
> = {
  P0420: {
    title: 'Catalytic Converter Efficiency Low',
    plain_summary:
      'Your catalytic converter is no longer cleaning exhaust gases as effectively as expected, which triggers the Check Engine Light and can affect emissions testing.',
    drivability_note:
      'Usually safe for short trips to the shop, but schedule a diagnostic check soon.',
  },
  P0171: {
    title: 'Engine Running Too Lean (Extra Air / Low Fuel)',
    plain_summary:
      'The engine computer detected too much air or too little fuel entering Bank 1, often from a cracked vacuum hose, intake leak, or dirty airflow sensor.',
    drivability_note:
      'May cause rough idle or hesitation; avoid hard acceleration until inspected.',
  },
  P0174: {
    title: 'Engine Running Too Lean (Bank 2)',
    plain_summary:
      'Too much unmeasured air or insufficient fuel was detected on Bank 2, commonly caused by a vacuum leak or weak fuel delivery.',
    drivability_note:
      'Safe for cautious driving to the shop unless the Check Engine Light is flashing.',
  },
  P0300: {
    title: 'Multiple Engine Cylinders Misfiring',
    plain_summary:
      'The engine is skipping combustion pulses across more than one cylinder, commonly due to worn spark plugs, ignition coils, or fuel/vacuum issues.',
    drivability_note:
      'If the Check Engine Light is flashing or the vehicle shakes, avoid highway driving and have it inspected promptly to protect the catalytic converter.',
  },
  P0442: {
    title: 'Small Fuel Vapor (EVAP) Leak',
    plain_summary:
      'A small leak was detected in the sealed fuel vapor system — sometimes caused by a loose or worn gas cap seal or purge valve.',
    drivability_note: 'Safe to drive; schedule an inspection at your convenience.',
  },
  P0455: {
    title: 'Large Fuel Vapor (EVAP) Leak',
    plain_summary:
      'A large opening was detected in the fuel vapor recovery system, often a missing/loose gas cap or cracked vapor line.',
    drivability_note:
      'Safe to drive; check that your gas cap clicks shut and have the system smoke-tested.',
  },
  P0128: {
    title: 'Engine Coolant Not Warming Up Quickly Enough',
    plain_summary:
      'The engine thermostat may be stuck slightly open, keeping coolant cooler than normal and reducing heater output and fuel economy.',
    drivability_note:
      'Generally safe to drive short-term, provided the temperature gauge does not overheat.',
  },
  P0401: {
    title: 'Exhaust Gas Recirculation (EGR) Flow Insufficient',
    plain_summary:
      'Carbon buildup or a sticking EGR valve is restricting normal exhaust recirculation used to control engine temperatures.',
    drivability_note:
      'Safe for short drives; schedule service to prevent pinging or emissions failure.',
  },
  P0507: {
    title: 'Engine Idle Speed Higher Than Expected',
    plain_summary:
      'The engine is idling faster than normal, typically from an intake air leak or a dirty electronic throttle body.',
    drivability_note:
      'Use caution braking at stops and bring the car in for a throttle/smoke check.',
  },
  C0035: {
    title: 'Front Wheel Speed Sensor Signal Issue',
    plain_summary:
      'The ABS / stability computer is not getting a clean speed reading from a front wheel hub sensor, which can turn on the ABS and traction warning lights.',
    drivability_note:
      'Normal hydraulic brakes still work, but anti-lock (ABS) and traction control assistance may be disabled until repaired.',
  },
  U0100: {
    title: 'Engine Computer Communication Lost',
    plain_summary:
      'Another vehicle module temporarily lost data communication with the engine control computer, often due to weak battery voltage or a wiring connector issue.',
    drivability_note:
      'If the vehicle runs erratically or fails to restart reliably, have it inspected promptly.',
  },
};

export function translateDtcPlainEnglish(
  code: string,
  fallbackDesc?: string | null,
): PlainDtcExplanation {
  const normalized = code.trim().toUpperCase();
  const hit = PLAIN_DTC_CATALOG[normalized];
  if (hit) {
    return { code: normalized, ...hit };
  }

  const cylMatch = /^P03(0[1-9]|1[0-2])$/.exec(normalized);
  if (cylMatch) {
    const cylNum = Number.parseInt(cylMatch[1]!, 10);
    return {
      code: normalized,
      title: `Cylinder #${cylNum} Misfire Detected`,
      plain_summary: `Cylinder #${cylNum} is missing ignition or combustion beats, often caused by a worn spark plug, ignition coil, or fuel injector.`,
      drivability_note:
        'If the Check Engine Light is flashing or the engine runs rough, have it inspected promptly to avoid catalytic converter damage.',
    };
  }

  const cleanDesc = fallbackDesc?.trim();
  return {
    code: normalized,
    title: cleanDesc || `Diagnostic Code ${normalized}`,
    plain_summary: cleanDesc
      ? `The vehicle's onboard computer recorded code ${normalized} (${cleanDesc}). Our technician will confirm the root cause before recommending repairs.`
      : `The vehicle's onboard computer recorded diagnostic trouble code ${normalized}. Our technician will inspect the affected system.`,
    drivability_note:
      'If any red warning light or flashing Check Engine Light appears, avoid highway speeds and contact the shop.',
  };
}

const US_SHOP_TIMEZONE_LABELS: Readonly<Record<string, string>> = {
  'America/Los_Angeles': 'Pacific Time',
  'America/Denver': 'Mountain Time',
  'America/Phoenix': 'Mountain Time (Arizona)',
  'America/Chicago': 'Central Time',
  'America/New_York': 'Eastern Time',
  'America/Anchorage': 'Alaska Time',
  'Pacific/Honolulu': 'Hawaii Time',
};

/**
 * Formats an IANA shop timezone identifier (e.g. America/Los_Angeles) into a plain-English label.
 */
export function formatShopTimezoneLabel(tz: string | null | undefined): string {
  const trimmed = tz?.trim();
  if (!trimmed) return 'Shop Local Time';
  const mapped = US_SHOP_TIMEZONE_LABELS[trimmed];
  if (mapped) return mapped;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: trimmed,
      timeZoneName: 'long',
    }).formatToParts(new Date());
    const tzName = parts.find((p) => p.type === 'timeZoneName')?.value?.trim();
    if (tzName) return tzName;
  } catch {
    // Fall back to trimmed raw value when timezone identifier is non-standard
  }
  return trimmed;
}
