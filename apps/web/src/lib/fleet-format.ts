import type {
  FleetAccountDetailResponse,
  FleetAccountSummary,
  FleetDotStatus,
  FleetPmStatus,
  FleetPmTier,
  FleetPortalTokenMeta,
} from '@/lib/api-client';

export const FLEET_PM_TIER_OPTIONS: readonly {
  value: FleetPmTier;
  label: string;
  shortLabel: string;
  defaultMiles: string;
  defaultDays: string;
}[] = [
  {
    value: 'PM_A',
    label: 'PM-A (Oil, Filter & Safety Check)',
    shortLabel: 'PM-A',
    defaultMiles: '5000',
    defaultDays: '90',
  },
  {
    value: 'PM_B',
    label: 'PM-B (Driveline, Filters & Brakes)',
    shortLabel: 'PM-B',
    defaultMiles: '15000',
    defaultDays: '180',
  },
  {
    value: 'PM_C',
    label: 'PM-C (Major Fluids & Annual Overhaul)',
    shortLabel: 'PM-C',
    defaultMiles: '30000',
    defaultDays: '365',
  },
  {
    value: 'DOT_ANNUAL',
    label: 'FMCSA Annual DOT Inspection (49 CFR 396.17)',
    shortLabel: 'DOT Annual',
    defaultMiles: '',
    defaultDays: '365',
  },
  {
    value: 'CUSTOM',
    label: 'Custom Preventive Interval',
    shortLabel: 'Custom',
    defaultMiles: '10000',
    defaultDays: '180',
  },
];

export const FLEET_PM_STATUS_META: Record<
  FleetPmStatus,
  { label: string; variant: 'urgent' | 'monitor' | 'pass' }
> = {
  OVERDUE: { label: 'Overdue', variant: 'urgent' },
  DUE_SOON: { label: 'Due Soon', variant: 'monitor' },
  OK: { label: 'OK', variant: 'pass' },
};

export const FLEET_DOT_STATUS_META: Record<
  FleetDotStatus,
  { label: string; variant: 'urgent' | 'monitor' | 'pass' | 'neutral' }
> = {
  EXPIRED: { label: 'DOT Expired', variant: 'urgent' },
  EXPIRING_30D: { label: 'DOT Expiring', variant: 'monitor' },
  COMPLIANT: { label: 'DOT Compliant', variant: 'pass' },
  NOT_TRACKED: { label: 'DOT Not Tracked', variant: 'neutral' },
};

export function getPmTierLabel(tier: FleetPmTier, short = false): string {
  const found = FLEET_PM_TIER_OPTIONS.find((item) => item.value === tier);
  if (!found) return tier;
  return short ? found.shortLabel : found.label;
}

export function formatUtilizationBps(bps: number): string {
  const safe = Number.isFinite(bps) ? Math.max(0, Math.round(bps)) : 0;
  const tenths = Math.round(safe / 10);
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  return `${whole}.${frac}%`;
}

export function resolveTokenLifecycleStatus(
  token: FleetPortalTokenMeta,
  nowMs = Date.now(),
): { label: 'REVOKED' | 'EXPIRED' | 'ACTIVE'; variant: 'urgent' | 'monitor' | 'pass' } {
  if (token.revoked_at) {
    return { label: 'REVOKED', variant: 'urgent' };
  }
  const expMs = Date.parse(token.expires_at);
  if (!Number.isNaN(expMs) && expMs <= nowMs) {
    return { label: 'EXPIRED', variant: 'monitor' };
  }
  return { label: 'ACTIVE', variant: 'pass' };
}

export function extractFleetAccountsList(
  raw: { accounts: FleetAccountSummary[] } | FleetAccountSummary[],
): FleetAccountSummary[] {
  if (Array.isArray(raw)) return raw;
  return Array.isArray(raw?.accounts) ? raw.accounts : [];
}

export function extractFleetAccountIdentity(
  detail: FleetAccountDetailResponse | null,
) {
  if (!detail) return null;
  return detail.customer ?? detail.account ?? null;
}

export function extractFleetTokensList(
  detail: FleetAccountDetailResponse | null,
): FleetPortalTokenMeta[] {
  if (!detail) return [];
  return detail.portal_tokens ?? detail.tokens ?? [];
}

export function extractFleetStatement(detail: FleetAccountDetailResponse | null) {
  if (!detail) return null;
  return detail.statement ?? detail.statement_summary ?? null;
}

export function buildVehicleDisplayName(v: {
  year: number | null;
  make: string | null;
  model: string | null;
  trim?: string | null;
}): string {
  return [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ') || 'Fleet Vehicle';
}
