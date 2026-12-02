// ============================================================================
// V1.25 Plain-English Display Labels, Phone Formatters & DTC Explainer
// Shared across backend print/export payloads and all frontend views.
// ============================================================================

export const LINE_TYPE_LABELS: Readonly<Record<string, string>> = {
  PART: 'Part',
  REPAIR_LABOR: 'Labor',
  DIAGNOSTIC_LABOR: 'Diagnostic Labor',
  SUBLET: 'Sublet Service',
  SHOP_SUPPLY: 'Shop Supplies',
  HAZMAT_FEE: 'Environmental Disposal',
  TIRE_FEE: 'Tire Recycling Fee',
  CORE_DEPOSIT: 'Core Deposit',
  DISCOUNT: 'Discount',
};

export const OLD_PARTS_PREF_LABELS: Readonly<Record<string, string>> = {
  NOT_REQUESTED: 'Shop Disposal (Standard)',
  RETURN_REQUESTED: 'Save Old Parts for Pickup',
  WAIVED: 'Customer Waived Return',
  EXEMPT_CORE_OR_WARRANTY: 'Core / Warranty Exchange (Required by Manufacturer)',
};

export const RECEIVE_OUTCOME_LABELS: Readonly<Record<string, string>> = {
  EXACT: 'Received Complete',
  SHORT_SHIP: 'Short-Shipped',
  BACKORDER: 'Backordered',
  DAMAGED_RMA: 'Damaged (Return)',
};

export const CORE_VENDOR_STATUS_LABELS: Readonly<Record<string, string>> = {
  PENDING_REMOVAL: 'Needs Removal',
  IN_CORE_BIN: 'In Core Bin',
  AWAITING_PICKUP: 'Ready for Driver Pickup',
  SHIPPED_TO_VENDOR: 'Returned to Supplier',
  CREDIT_PENDING: 'Waiting on Credit',
  CREDITED: 'Credit Received',
  VENDOR_CREDITED: 'Credit Received',
  FORFEITED: 'Written Off',
};

export const WARRANTY_CLAIM_STATUS_LABELS: Readonly<Record<string, string>> = {
  DRAFT: 'Draft Claim',
  SUBMITTED: 'Submitted',
  APPROVED: 'Approved',
  PAID: 'Paid',
  DENIED: 'Denied',
  OPEN: 'Open Claim',
  RMA_ISSUED: 'Return Approved',
  SHIPPED: 'Returned to Supplier',
  CREDITED: 'Credit Received',
  PARTS_WARRANTY: 'Parts Warranty',
  SHOP_COMEBACK: 'Shop Comeback',
  WARRANTY_ESC: 'Extended Warranty',
};

export const AUTH_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  PORTAL_ESIGN: 'Approved via Customer Link',
  SMS_CONFIRM: 'Approved by Text Message',
  SMS_PORTAL: 'Approved via Text Link',
  PHONE_ORAL: 'Approved by Phone',
  IN_PERSON_SIGN: 'Signed in Person',
  FLEET_PO: 'Fleet Purchase Order',
};

export const REVISION_TYPE_LABELS: Readonly<Record<string, string>> = {
  INITIAL_ESTIMATE: 'Initial Estimate',
  SUPPLEMENT: 'Additional Work',
  TEARDOWN: 'Inspection Tear-Down',
  REVERSAL: 'Estimate Adjustment',
};

export const JOB_TIER_LABELS: Readonly<Record<string, string>> = {
  SINGLE: 'Standard',
  GOOD: 'Good',
  BETTER: 'Better',
  BEST: 'Best',
};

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
  if (!raw) {
    return '';
  }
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
export function normalizeUsPhoneToE164(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) {
    return `+1${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('1')) {
    return `+${digits}`;
  }
  if (digits.length >= 11 && digits.length <= 15) {
    return `+${digits}`;
  }
  return null;
}

/**
 * Translates regex validation patterns (e.g. "^NBF-PO-[0-9]{4}-[0-9]{2,}$")
 * into a human-friendly example ("e.g., NBF-PO-2026-01") with zero regex syntax.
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

  // Replace common digit/letter classes deterministically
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

  // If regex meta-characters still remain, use safe fallback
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

const PLAIN_DTC_CATALOG: Readonly<Record<string, Omit<PlainDtcExplanation, 'code'>>> = {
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
    drivability_note: 'Safe to drive; check that your gas cap clicks shut and have the system smoke-tested.',
  },
  P0128: {
    title: 'Engine Coolant Not Warming Up Quickly Enough',
    plain_summary:
      'The engine thermostat may be stuck slightly open, keeping coolant cooler than normal and reducing heater output and fuel economy.',
    drivability_note: 'Generally safe to drive short-term, provided the temperature gauge does not overheat.',
  },
  P0401: {
    title: 'Exhaust Gas Recirculation (EGR) Flow Insufficient',
    plain_summary:
      'Carbon buildup or a sticking EGR valve is restricting normal exhaust recirculation used to control engine temperatures.',
    drivability_note: 'Safe for short drives; schedule service to prevent pinging or emissions failure.',
  },
  P0507: {
    title: 'Engine Idle Speed Higher Than Expected',
    plain_summary:
      'The engine is idling faster than normal, typically from an intake air leak or a dirty electronic throttle body.',
    drivability_note: 'Use caution braking at stops and bring the car in for a throttle/smoke check.',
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

  // Cylinder-specific misfires P0301-P0312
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
