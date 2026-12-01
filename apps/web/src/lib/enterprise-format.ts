import type {
  EnterpriseRollupPeriodPreset,
  EnterpriseSourceStockItemDto,
  InterShopTransferDto,
  InterShopTransferStatus,
  RoleCode,
} from '@/lib/api-client';

export const ENTERPRISE_VIEW_ROLES: ReadonlySet<RoleCode> = new Set([
  'OWNER',
  'MANAGER',
  'BOOKKEEPER',
  'PARTS_MANAGER',
]);

export const TRANSFER_MUTATE_ROLES: ReadonlySet<RoleCode> = new Set([
  'OWNER',
  'MANAGER',
  'PARTS_MANAGER',
]);

export const TRANSFER_STATUS_META: Record<
  InterShopTransferStatus,
  { label: string; variant: 'monitor' | 'accent' | 'pass' | 'urgent' | 'neutral' }
> = {
  REQUESTED: { label: 'Requested', variant: 'monitor' },
  APPROVED: { label: 'Approved', variant: 'accent' },
  IN_TRANSIT: { label: 'In Transit', variant: 'accent' },
  RECEIVED: { label: 'Received', variant: 'pass' },
  CANCELLED: { label: 'Cancelled', variant: 'urgent' },
};

export function computePresetRangeIso(
  preset: Exclude<EnterpriseRollupPeriodPreset, 'CUSTOM'>,
): { from: string; to: string } {
  const now = new Date();
  const to = now.toISOString();
  if (preset === 'YTD') {
    const startOfYear = new Date(Date.UTC(now.getUTCFullYear(), 0, 1, 0, 0, 0));
    return { from: startOfYear.toISOString(), to };
  }
  const days = preset === '90D' ? 90 : 30;
  const fromDate = new Date(now.getTime() - days * 86_400_000);
  return { from: fromDate.toISOString(), to };
}

export function extractTransfersList(
  raw:
    | { transfers?: InterShopTransferDto[] }
    | InterShopTransferDto[]
    | null
    | undefined,
): InterShopTransferDto[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.transfers)) return raw.transfers;
  return [];
}

export function extractSourceStockList(
  raw:
    | { items?: EnterpriseSourceStockItemDto[] }
    | EnterpriseSourceStockItemDto[]
    | null
    | undefined,
): EnterpriseSourceStockItemDto[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.items)) return raw.items;
  return [];
}

export function extractTransferItem(
  raw:
    | { transfer?: InterShopTransferDto }
    | InterShopTransferDto
    | null
    | undefined,
): InterShopTransferDto | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('transfer' in raw && raw.transfer) return raw.transfer;
  if ('transfer_number' in raw) return raw as InterShopTransferDto;
  return null;
}

export function formatIsoCompact(iso: string | null | undefined): string {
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
