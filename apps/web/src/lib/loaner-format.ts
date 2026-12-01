import type {
  KioskDropoffDto,
  KioskDropoffStatus,
  KioskLoanersShuttleSummaryDto,
  LoanerAgreementDto,
  LoanerAgreementPrintContractDto,
  LoanerAgreementStatus,
  LoanerComplianceStatus,
  LoanerVehicleDto,
  LoanerVehicleStatus,
  PublicKioskReceiptDto,
  PublicKioskShopInfoDto,
  ShuttleDirection,
  ShuttleRequestDto,
  ShuttleRequestStatus,
} from '@/lib/api-client';

export const MAX_SIGNATURE_SVG_BYTES = 16_384;
export const MAX_WALKAROUND_PHOTOS = 6;
export const FALLBACK_INERT_SIGNATURE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 60" width="240" height="60"/>';

export type BadgeTone = 'neutral' | 'accent' | 'pass' | 'monitor' | 'urgent';

export const KIOSK_STATUS_META: Record<
  KioskDropoffStatus,
  { label: string; variant: BadgeTone }
> = {
  WAITING_KEYS: { label: 'Waiting Keys', variant: 'monitor' },
  CHECKED_IN: { label: 'Keys Received', variant: 'accent' },
  CONVERTED_TO_RO: { label: 'Converted to RO', variant: 'pass' },
  CANCELLED: { label: 'Cancelled', variant: 'urgent' },
};

export const LOANER_VEHICLE_STATUS_META: Record<
  LoanerVehicleStatus,
  { label: string; variant: BadgeTone }
> = {
  AVAILABLE: { label: 'Available', variant: 'pass' },
  CHECKED_OUT: { label: 'Checked Out', variant: 'accent' },
  MAINTENANCE: { label: 'Maintenance', variant: 'monitor' },
  RETIRED: { label: 'Retired', variant: 'neutral' },
};

export const LOANER_COMPLIANCE_META: Record<
  LoanerComplianceStatus,
  { label: string; variant: BadgeTone }
> = {
  VALID: { label: 'Compliant', variant: 'pass' },
  EXPIRING_30D: { label: 'Expiring <= 30d', variant: 'monitor' },
  EXPIRED: { label: 'Expired', variant: 'urgent' },
};

export const LOANER_AGREEMENT_STATUS_META: Record<
  LoanerAgreementStatus,
  { label: string; variant: BadgeTone }
> = {
  ACTIVE: { label: 'Active', variant: 'accent' },
  RETURNED: { label: 'Returned', variant: 'pass' },
  OVERDUE: { label: 'Overdue', variant: 'urgent' },
  CANCELLED: { label: 'Cancelled', variant: 'neutral' },
};

export const SHUTTLE_DIRECTION_META: Record<
  ShuttleDirection,
  { label: string; variant: BadgeTone }
> = {
  DROP_OFF: { label: 'Drop-Off', variant: 'accent' },
  PICK_UP: { label: 'Pick-Up', variant: 'monitor' },
  ROUND_TRIP: { label: 'Round Trip', variant: 'neutral' },
};

export const SHUTTLE_STATUS_META: Record<
  ShuttleRequestStatus,
  { label: string; variant: BadgeTone }
> = {
  REQUESTED: { label: 'Requested', variant: 'monitor' },
  ASSIGNED: { label: 'Assigned', variant: 'accent' },
  EN_ROUTE: { label: 'En Route', variant: 'accent' },
  COMPLETED: { label: 'Completed', variant: 'pass' },
  CANCELLED: { label: 'Cancelled', variant: 'urgent' },
};

// ----------------------------------------------------------------------------
// Pure Client BigInt Return Fee Calculator (mirrors @openmechanic/finance)
// ----------------------------------------------------------------------------

function mulDivHalfUp(a: bigint, b: bigint, denom: bigint): bigint {
  if (denom <= 0n) return 0n;
  const prod = a * b;
  return (prod + denom / 2n) / denom;
}

export interface LoanerReturnPreviewInput {
  checkedOutAt: string;
  dueBackAt: string;
  returnedAt: string;
  odometerOut: number;
  odometerIn: number;
  fuelOutPct: number;
  fuelInPct: number;
  dailyRateCents: number;
  includedMilesPerDay: number;
  excessMileRateCents: number;
  fuelFullTankFeeCents: number;
  lateDailyFeeCents: number;
  damageFeeCents: number;
}

export interface LoanerReturnPreviewResult {
  valid: boolean;
  validationError: string | null;
  daysOut: number;
  lateDays: number;
  milesDriven: number;
  includedMiles: number;
  excessMiles: number;
  fuelDeficitPct: number;
  rentalChargeCents: number;
  excessMileageFeeCents: number;
  fuelFeeCents: number;
  lateFeeCents: number;
  damageFeeCents: number;
  totalChargeCents: number;
}

export function computeLoanerReturnPreview(
  input: LoanerReturnPreviewInput,
): LoanerReturnPreviewResult {
  const outMs = Date.parse(input.checkedOutAt);
  const dueMs = Date.parse(input.dueBackAt);
  const retMs = Date.parse(input.returnedAt);
  const odoOut = Math.max(0, Math.round(input.odometerOut));
  const odoIn = Math.round(input.odometerIn);
  const fuelOut = Math.min(100, Math.max(0, Math.round(input.fuelOutPct)));
  const fuelIn = Math.min(100, Math.max(0, Math.round(input.fuelInPct)));

  if (!Number.isFinite(odoIn) || odoIn < odoOut) {
    return {
      valid: false,
      validationError: `Odometer In (${Number.isFinite(odoIn) ? odoIn : '-'}) cannot be less than Odometer Out (${odoOut}).`,
      daysOut: 1,
      lateDays: 0,
      milesDriven: 0,
      includedMiles: Math.max(0, Math.round(input.includedMilesPerDay)),
      excessMiles: 0,
      fuelDeficitPct: Math.max(0, fuelOut - fuelIn),
      rentalChargeCents: 0,
      excessMileageFeeCents: 0,
      fuelFeeCents: 0,
      lateFeeCents: 0,
      damageFeeCents: Math.max(0, Math.round(input.damageFeeCents)),
      totalChargeCents: 0,
    };
  }

  const DAY_MS = 86_400_000;
  const elapsedMs =
    Number.isFinite(outMs) && Number.isFinite(retMs) ? Math.max(0, retMs - outMs) : 0;
  const daysOut = Math.max(1, Math.ceil(elapsedMs / DAY_MS));
  const lateDays =
    Number.isFinite(dueMs) && Number.isFinite(retMs) && retMs > dueMs
      ? Math.ceil((retMs - dueMs) / DAY_MS)
      : 0;

  const milesDriven = odoIn - odoOut;
  const perDayIncluded = Math.max(0, Math.round(input.includedMilesPerDay));
  const includedMiles = daysOut * perDayIncluded;
  const excessMiles = Math.max(0, milesDriven - includedMiles);
  const fuelDeficitPct = Math.max(0, fuelOut - fuelIn);

  const rentalCharge =
    BigInt(daysOut) * BigInt(Math.max(0, Math.round(input.dailyRateCents)));
  const excessMileageFee =
    BigInt(excessMiles) * BigInt(Math.max(0, Math.round(input.excessMileRateCents)));
  const fuelFee =
    fuelDeficitPct > 0
      ? mulDivHalfUp(
          BigInt(Math.max(0, Math.round(input.fuelFullTankFeeCents))),
          BigInt(fuelDeficitPct),
          100n,
        )
      : 0n;
  const lateFee =
    BigInt(lateDays) * BigInt(Math.max(0, Math.round(input.lateDailyFeeCents)));
  const damageFee = BigInt(Math.max(0, Math.round(input.damageFeeCents)));
  const totalCharge =
    rentalCharge + excessMileageFee + fuelFee + lateFee + damageFee;

  return {
    valid: true,
    validationError: null,
    daysOut,
    lateDays,
    milesDriven,
    includedMiles,
    excessMiles,
    fuelDeficitPct,
    rentalChargeCents: Number(rentalCharge),
    excessMileageFeeCents: Number(excessMileageFee),
    fuelFeeCents: Number(fuelFee),
    lateFeeCents: Number(lateFee),
    damageFeeCents: Number(damageFee),
    totalChargeCents: Number(totalCharge),
  };
}

// ----------------------------------------------------------------------------
// Client-side Signature SVG Sanitizer (strict allowlist before DOM injection)
// ----------------------------------------------------------------------------

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'line',
  'polyline',
  'polygon',
]);

const ALLOWED_SVG_ATTRS: Readonly<Record<string, string>> = {
  xmlns: 'xmlns',
  viewbox: 'viewBox',
  width: 'width',
  height: 'height',
  d: 'd',
  fill: 'fill',
  stroke: 'stroke',
  'stroke-width': 'stroke-width',
  'stroke-linecap': 'stroke-linecap',
  'stroke-linejoin': 'stroke-linejoin',
  points: 'points',
  x: 'x',
  y: 'y',
  x1: 'x1',
  y1: 'y1',
  x2: 'x2',
  y2: 'y2',
  cx: 'cx',
  cy: 'cy',
  r: 'r',
  rx: 'rx',
  ry: 'ry',
  transform: 'transform',
};

function escapeXmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseSvgAttrs(rawAttrString: string): string | null {
  const rendered: string[] = [];
  const seen = new Set<string>();
  let idx = 0;
  const len = rawAttrString.length;

  while (idx < len) {
    while (idx < len && /\s/.test(rawAttrString[idx] ?? '')) idx += 1;
    if (idx >= len) break;

    const nameStart = idx;
    while (idx < len && /[A-Za-z0-9_:-]/.test(rawAttrString[idx] ?? '')) idx += 1;
    const rawName = rawAttrString.slice(nameStart, idx);
    if (!rawName) return null;

    const lowerName = rawName.toLowerCase();
    if (
      lowerName.startsWith('on') ||
      lowerName === 'href' ||
      lowerName === 'xlink:href' ||
      lowerName === 'style'
    ) {
      return null;
    }
    const canonical = ALLOWED_SVG_ATTRS[lowerName];
    if (!canonical || seen.has(lowerName)) return null;
    seen.add(lowerName);

    while (idx < len && /\s/.test(rawAttrString[idx] ?? '')) idx += 1;
    if (rawAttrString[idx] !== '=') return null;
    idx += 1;
    while (idx < len && /\s/.test(rawAttrString[idx] ?? '')) idx += 1;

    const quote = rawAttrString[idx];
    if (quote !== '"' && quote !== "'") return null;
    idx += 1;
    const valStart = idx;
    const closeIdx = rawAttrString.indexOf(quote, valStart);
    if (closeIdx === -1) return null;
    const val = rawAttrString.slice(valStart, closeIdx);
    idx = closeIdx + 1;

    const lowerVal = val.toLowerCase();
    if (
      lowerVal.includes('&#') ||
      lowerVal.includes('javascript:') ||
      lowerVal.includes('vbscript:') ||
      lowerVal.includes('data:') ||
      lowerVal.includes('expression(') ||
      lowerVal.includes('url(') ||
      val.includes('<') ||
      val.includes('>')
    ) {
      return null;
    }
    if (lowerName === 'xmlns' && val.trim() !== 'http://www.w3.org/2000/svg') {
      return null;
    }
    rendered.push(`${canonical}="${escapeXmlAttr(val)}"`);
  }

  return rendered.length > 0 ? ` ${rendered.join(' ')}` : '';
}

export function sanitizeSignatureSvgForRender(
  rawSvg: string | null | undefined,
): string {
  if (typeof rawSvg !== 'string') return FALLBACK_INERT_SIGNATURE_SVG;
  const trimmed = rawSvg.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return FALLBACK_INERT_SIGNATURE_SVG;
  if (new TextEncoder().encode(trimmed).length > MAX_SIGNATURE_SVG_BYTES) {
    return FALLBACK_INERT_SIGNATURE_SVG;
  }

  const lower = trimmed.toLowerCase();
  for (const forbidden of [
    '&#',
    '<?',
    '<!doctype',
    '<!entity',
    '<!element',
    '<!attlist',
    '<![cdata[',
    '<!--',
    '<script',
    '<foreignobject',
    '<style',
    '<image',
    '<use',
    '<animate',
    '<set',
    '<iframe',
    '<object',
    '<embed',
    '<link',
    '<meta',
    'javascript:',
    'vbscript:',
    'data:text/html',
    'data:image/svg',
    'url(',
  ]) {
    if (lower.includes(forbidden)) return FALLBACK_INERT_SIGNATURE_SVG;
  }

  const stack: string[] = [];
  const out: string[] = [];
  let cursor = 0;
  let sawRootSvg = false;
  let rootClosed = false;

  while (cursor < trimmed.length) {
    const lt = trimmed.indexOf('<', cursor);
    if (lt === -1) {
      if (trimmed.slice(cursor).trim().length > 0) {
        return FALLBACK_INERT_SIGNATURE_SVG;
      }
      break;
    }
    if (lt > cursor && trimmed.slice(cursor, lt).trim().length > 0) {
      return FALLBACK_INERT_SIGNATURE_SVG;
    }
    const gt = trimmed.indexOf('>', lt + 1);
    if (gt === -1) return FALLBACK_INERT_SIGNATURE_SVG;
    const inside = trimmed.slice(lt + 1, gt).trim();
    if (!inside || inside.includes('<')) return FALLBACK_INERT_SIGNATURE_SVG;

    if (inside.startsWith('/')) {
      const closeName = inside.slice(1).trim().toLowerCase();
      if (!ALLOWED_SVG_TAGS.has(closeName) || stack.pop() !== closeName) {
        return FALLBACK_INERT_SIGNATURE_SVG;
      }
      out.push(`</${closeName}>`);
      if (stack.length === 0) rootClosed = true;
    } else {
      if (rootClosed) return FALLBACK_INERT_SIGNATURE_SVG;
      const selfClosing = inside.endsWith('/');
      const body = selfClosing ? inside.slice(0, -1).trim() : inside;
      const spaceIdx = body.search(/\s/);
      const tagName = (
        spaceIdx === -1 ? body : body.slice(0, spaceIdx)
      ).toLowerCase();
      const attrPart = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);

      if (!ALLOWED_SVG_TAGS.has(tagName)) return FALLBACK_INERT_SIGNATURE_SVG;
      if (!sawRootSvg) {
        if (tagName !== 'svg') return FALLBACK_INERT_SIGNATURE_SVG;
        sawRootSvg = true;
      }

      const attrs = parseSvgAttrs(attrPart);
      if (attrs === null) return FALLBACK_INERT_SIGNATURE_SVG;
      if (selfClosing) {
        out.push(`<${tagName}${attrs}/>`);
        if (stack.length === 0) rootClosed = true;
      } else {
        stack.push(tagName);
        out.push(`<${tagName}${attrs}>`);
      }
    }
    cursor = gt + 1;
  }

  if (!sawRootSvg || !rootClosed || stack.length > 0) {
    return FALLBACK_INERT_SIGNATURE_SVG;
  }
  return out.join('');
}

export function isSafeWalkaroundPhotoUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.includes('javascript:') ||
    lower.includes('vbscript:') ||
    lower.includes('data:image/svg') ||
    lower.includes('data:text/') ||
    lower.includes('<script') ||
    lower.startsWith('http://') ||
    lower.startsWith('//')
  ) {
    return false;
  }
  if (trimmed.startsWith('/api/')) {
    return !trimmed.includes('..') && !trimmed.includes('\\');
  }
  if (/^https:\/\/[a-z0-9.-]+(?::443)?(?:\/[^\s]*)?$/i.test(trimmed)) {
    return !trimmed.includes('@');
  }
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return true;
  }
  return false;
}

// ----------------------------------------------------------------------------
// Defensive Response Normalizers (supports direct OR wrapped API responses)
// ----------------------------------------------------------------------------

export function extractPublicKioskShop(
  raw: { shop?: PublicKioskShopInfoDto } | PublicKioskShopInfoDto | null | undefined,
): PublicKioskShopInfoDto | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('shop' in raw && raw.shop) return raw.shop;
  if ('shop_id' in raw) return raw as PublicKioskShopInfoDto;
  return null;
}

export function extractPublicKioskReceipt(
  raw:
    | { receipt?: PublicKioskReceiptDto }
    | PublicKioskReceiptDto
    | null
    | undefined,
): PublicKioskReceiptDto | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('receipt' in raw && raw.receipt) return raw.receipt;
  if ('key_tag_code' in raw) return raw as PublicKioskReceiptDto;
  return null;
}

export function extractLoanerSummary(
  raw:
    | { summary?: KioskLoanersShuttleSummaryDto }
    | KioskLoanersShuttleSummaryDto
    | null
    | undefined,
): KioskLoanersShuttleSummaryDto | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('summary' in raw && raw.summary) return raw.summary;
  if ('waiting_keys_count' in raw) return raw as KioskLoanersShuttleSummaryDto;
  return null;
}

export function extractKioskDropoffs(
  raw:
    | { dropoffs?: KioskDropoffDto[]; kiosk_dropoffs?: KioskDropoffDto[] }
    | KioskDropoffDto[]
    | null
    | undefined,
): KioskDropoffDto[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.dropoffs)) return raw.dropoffs;
  if (Array.isArray(raw?.kiosk_dropoffs)) return raw.kiosk_dropoffs;
  return [];
}

export function extractLoanerVehicles(
  raw:
    | { vehicles?: LoanerVehicleDto[]; loaner_vehicles?: LoanerVehicleDto[] }
    | LoanerVehicleDto[]
    | null
    | undefined,
): LoanerVehicleDto[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.vehicles)) return raw.vehicles;
  if (Array.isArray(raw?.loaner_vehicles)) return raw.loaner_vehicles;
  return [];
}

export function extractLoanerAgreements(
  raw:
    | {
        agreements?: LoanerAgreementDto[];
        loaner_agreements?: LoanerAgreementDto[];
      }
    | LoanerAgreementDto[]
    | null
    | undefined,
): LoanerAgreementDto[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.agreements)) return raw.agreements;
  if (Array.isArray(raw?.loaner_agreements)) return raw.loaner_agreements;
  return [];
}

export function extractShuttleRequests(
  raw:
    | { requests?: ShuttleRequestDto[]; shuttle_requests?: ShuttleRequestDto[] }
    | ShuttleRequestDto[]
    | null
    | undefined,
): ShuttleRequestDto[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.requests)) return raw.requests;
  if (Array.isArray(raw?.shuttle_requests)) return raw.shuttle_requests;
  return [];
}

export function extractLoanerPrintContract(
  raw:
    | { contract?: LoanerAgreementPrintContractDto }
    | LoanerAgreementPrintContractDto
    | null
    | undefined,
): LoanerAgreementPrintContractDto | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('contract' in raw && raw.contract) return raw.contract;
  return raw as LoanerAgreementPrintContractDto;
}

export function formatIsoShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
