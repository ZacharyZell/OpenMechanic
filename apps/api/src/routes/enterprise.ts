import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  ApproveInterShopTransferBodySchema,
  CancelInterShopTransferBodySchema,
  CreateInterShopTransferBodySchema,
  EnterpriseAuthorizedShopDtoSchema,
  EnterpriseRollupQuerySchema,
  EnterpriseRollupResponseSchema,
  EnterpriseShopRollupMetricsSchema,
  EnterpriseSourceStockItemDtoSchema,
  InterShopTransferDtoSchema,
  InterShopTransferLineDtoSchema,
  InterShopTransferStatusSchema,
  ReceiveInterShopTransferBodySchema,
  ShipInterShopTransferBodySchema,
  UuidSchema,
  type EnterpriseAuthorizedShopDto,
  type EnterpriseRollupResponse,
  type EnterpriseShopRollupMetrics,
  type EnterpriseSourceStockItemDto,
  type InterShopTransferDto,
  type InterShopTransferLineDto,
  type RoleCode,
} from '@openmechanic/contracts';
import {
  QTY_MICRO_SCALE,
  bpsToPercentNumber,
  computeEnterpriseShopKpis,
  computeStockConservationDelta,
  computeTransferInventoryWeightedAvgCostCents,
  computeTransferLineCostCents,
  consolidateEnterpriseRollup,
  qtyToMicro,
  type EnterpriseShopRawMetricsInput,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth, type AuthSession } from '../auth.js';
import { hasPermission, requireAnyPermission, requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toBigInt, toSafeNumber } from '../financial-service.js';
import {
  insertInventoryMovement,
  lockInventoryItemsSorted,
  microToNumeric4,
  runStockMath,
} from '../inventory-service.js';
import { serializeCsvRfc4180 } from '../lib/csv.js';

const ROLLUP_ALLOWED_ROLES = new Set<RoleCode>([
  'OWNER',
  'MANAGER',
  'BOOKKEEPER',
  'PARTS_MANAGER',
]);
const TRANSFER_READ_ROLES = new Set<RoleCode>([
  'OWNER',
  'MANAGER',
  'BOOKKEEPER',
  'PARTS_MANAGER',
  'SERVICE_ADVISOR',
]);
const TRANSFER_CREATE_ROLES = new Set<RoleCode>([
  'OWNER',
  'MANAGER',
  'PARTS_MANAGER',
  'SERVICE_ADVISOR',
]);
const TRANSFER_ACTION_ROLES = new Set<RoleCode>(['OWNER', 'MANAGER', 'PARTS_MANAGER']);

function safeNum(v: unknown): number {
  return toSafeNumber(v as string | number | bigint | null | undefined);
}

function safeBig(v: unknown): bigint {
  return toBigInt(v as string | number | bigint | null | undefined);
}

function microToNumber(micro: bigint): number {
  return Number(micro) / Number(QTY_MICRO_SCALE);
}

function toIsoTs(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const str = String(value ?? '');
  const ms = Date.parse(str);
  return Number.isNaN(ms) ? str : new Date(ms).toISOString();
}

function toIsoTsOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return toIsoTs(value);
}

function assertNotTechnician(session: AuthSession): void {
  if (session.roleCode === 'TECH') {
    throw new ApiError(403, 'FORBIDDEN', 'Technicians cannot access enterprise rollup or transfers');
  }
}

function parseEnterpriseDateWindow(fromRaw?: string, toRaw?: string): {
  fromIso: string;
  toIso: string;
} {
  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const normalizeBoundary = (raw: string | undefined, fallback: Date, endOfDay: boolean): string => {
    if (!raw) return fallback.toISOString();
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return `${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`;
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new ApiError(400, 'VALIDATION_ERROR', `Invalid date parameter: ${trimmed}`);
    }
    return parsed.toISOString();
  };

  const fromIso = normalizeBoundary(fromRaw, defaultFrom, false);
  const toIso = normalizeBoundary(toRaw, now, true);
  if (Date.parse(fromIso) > Date.parse(toIso)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'from date must be <= to date');
  }
  return { fromIso, toIso };
}

async function loadOrgAuthorizedShops(
  ctx: AppContext,
  session: AuthSession,
): Promise<EnterpriseAuthorizedShopDto[]> {
  const res = await ctx.appPool.query<Record<string, unknown>>(
    `SELECT
       shop_id,
       organization_id,
       shop_name,
       state_code,
       timezone,
       compliance_profile,
       public_slug,
       role_code
     FROM public.get_user_org_authorized_shops($1, $2)`,
    [session.userId, session.organizationId],
  );

  return res.rows.map((row) =>
    EnterpriseAuthorizedShopDtoSchema.parse({
      shop_id: String(row['shop_id']),
      organization_id: String(row['organization_id']),
      shop_name: String(row['shop_name']),
      state_code: String(row['state_code']),
      timezone: String(row['timezone']),
      compliance_profile: row['compliance_profile'],
      public_slug: row['public_slug'] ? String(row['public_slug']) : null,
      role_code: row['role_code'],
    }),
  );
}

function formatTransferLineDto(row: Record<string, unknown>): InterShopTransferLineDto {
  const qtyRequestedMicro = safeBig(row['qty_requested_micro']);
  const qtyShippedMicro = safeBig(row['qty_shipped_micro']);
  const qtyReceivedMicro = safeBig(row['qty_received_micro']);
  return InterShopTransferLineDtoSchema.parse({
    id: String(row['id']),
    transfer_id: String(row['transfer_id']),
    source_stock_item_id: String(row['source_stock_item_id']),
    destination_stock_item_id: row['destination_stock_item_id']
      ? String(row['destination_stock_item_id'])
      : null,
    sku: String(row['sku']),
    brand: row['brand'] ? String(row['brand']) : null,
    description: String(row['description']),
    qty_requested_micro: toSafeNumber(qtyRequestedMicro),
    qty_shipped_micro: toSafeNumber(qtyShippedMicro),
    qty_received_micro: toSafeNumber(qtyReceivedMicro),
    qty_requested: microToNumber(qtyRequestedMicro),
    qty_shipped: microToNumber(qtyShippedMicro),
    qty_received: microToNumber(qtyReceivedMicro),
    unit_cost_cents: safeNum(row['unit_cost_cents']),
    line_cost_cents: safeNum(row['line_cost_cents']),
    sort_order: Number(row['sort_order'] ?? 0),
  });
}

function formatTransferDto(
  row: Record<string, unknown>,
  lineRows: ReadonlyArray<Record<string, unknown>>,
  shopNames: ReadonlyMap<string, string>,
): InterShopTransferDto {
  const fromShopId = String(row['from_shop_id']);
  const toShopId = String(row['to_shop_id']);
  return InterShopTransferDtoSchema.parse({
    id: String(row['id']),
    organization_id: String(row['organization_id']),
    transfer_number: String(row['transfer_number']),
    from_shop_id: fromShopId,
    from_shop_name: shopNames.get(fromShopId) ?? 'Origin Shop',
    to_shop_id: toShopId,
    to_shop_name: shopNames.get(toShopId) ?? 'Destination Shop',
    status: row['status'],
    total_cost_cents: safeNum(row['total_cost_cents']),
    notes: row['notes'] ? String(row['notes']) : null,
    requested_by_user_id: row['requested_by_user_id']
      ? String(row['requested_by_user_id'])
      : null,
    approved_by_user_id: row['approved_by_user_id']
      ? String(row['approved_by_user_id'])
      : null,
    shipped_by_user_id: row['shipped_by_user_id'] ? String(row['shipped_by_user_id']) : null,
    received_by_user_id: row['received_by_user_id']
      ? String(row['received_by_user_id'])
      : null,
    cancelled_by_user_id: row['cancelled_by_user_id']
      ? String(row['cancelled_by_user_id'])
      : null,
    requested_at: toIsoTs(row['requested_at']),
    approved_at: toIsoTsOrNull(row['approved_at']),
    shipped_at: toIsoTsOrNull(row['shipped_at']),
    received_at: toIsoTsOrNull(row['received_at']),
    cancelled_at: toIsoTsOrNull(row['cancelled_at']),
    cancel_reason: row['cancel_reason'] ? String(row['cancel_reason']) : null,
    created_at: toIsoTs(row['created_at']),
    updated_at: toIsoTs(row['updated_at']),
    lines: lineRows.map(formatTransferLineDto),
  });
}

async function fetchTransferLines(
  client: PoolClient,
  transferId: string,
): Promise<Array<Record<string, unknown>>> {
  const res = await client.query<Record<string, unknown>>(
    `SELECT * FROM inter_shop_transfer_lines
     WHERE transfer_id = $1
     ORDER BY sort_order ASC, id ASC`,
    [transferId],
  );
  return res.rows;
}

interface LocatedTransferMeta {
  id: string;
  organization_id: string;
  from_shop_id: string;
  to_shop_id: string;
  status: string;
}

async function findTransferInAuthorizedShops(
  ctx: AppContext,
  session: AuthSession,
  authorizedShops: readonly EnterpriseAuthorizedShopDto[],
  transferId: string,
): Promise<LocatedTransferMeta> {
  for (const shop of authorizedShops) {
    if (!TRANSFER_READ_ROLES.has(shop.role_code)) continue;
    const found = await runTenantTx(ctx, shop.shop_id, session.userId, async (client) => {
      const res = await client.query<LocatedTransferMeta>(
        `SELECT id, organization_id, from_shop_id, to_shop_id, status
         FROM inter_shop_transfers
         WHERE id = $1
         LIMIT 1`,
        [transferId],
      );
      return res.rows[0] ?? null;
    });
    if (found) {
      if (found.organization_id !== session.organizationId) {
        throw new ApiError(403, 'CROSS_ORG_FORBIDDEN', 'Transfer belongs to another organization');
      }
      return found;
    }
  }
  throw new ApiError(404, 'TRANSFER_NOT_FOUND', `Inter-shop transfer ${transferId} not found`);
}

function buildRollupCsv(rollup: EnterpriseRollupResponse): string {
  const headers = [
    'Scope',
    'Shop Name',
    'State',
    'RO Count',
    'Open WIP Count',
    'Open WIP ($)',
    'Closed Invoices',
    'Invoiced Total ($)',
    'Sales Tax ($)',
    'ARO ($)',
    'Parts Revenue ($)',
    'Parts Cost ($)',
    'Parts GP (%)',
    'Labor Revenue ($)',
    'ELR ($/hr)',
    'Total Revenue ($)',
    'Total Cost ($)',
    'Total GP (%)',
    'Tech Efficiency (%)',
    'Inventory SKUs',
    'Inventory Value ($)',
    'Inbound Open Transfers',
    'Outbound Open Transfers',
  ];

  const centsToDollars = (cents: number): string => (cents / 100).toFixed(2);

  const rows: Array<Array<string | number>> = [
    [
      'CONSOLIDATED',
      `All Authorized Shops (${rollup.consolidated.shop_count})`,
      '-',
      rollup.consolidated.ro_count,
      rollup.consolidated.open_wip_count,
      centsToDollars(rollup.consolidated.open_wip_cents),
      rollup.consolidated.closed_invoice_count,
      centsToDollars(rollup.consolidated.invoiced_total_cents),
      centsToDollars(rollup.consolidated.sales_tax_collected_cents),
      centsToDollars(rollup.consolidated.aro_cents),
      centsToDollars(rollup.consolidated.parts_revenue_cents),
      centsToDollars(rollup.consolidated.parts_cost_cents),
      rollup.consolidated.parts_gp_percent.toFixed(2),
      centsToDollars(rollup.consolidated.labor_revenue_cents),
      centsToDollars(rollup.consolidated.effective_labor_rate_cents),
      centsToDollars(rollup.consolidated.total_revenue_cents),
      centsToDollars(rollup.consolidated.total_cost_cents),
      rollup.consolidated.total_gp_percent.toFixed(2),
      rollup.consolidated.tech_efficiency_percent.toFixed(2),
      rollup.consolidated.inventory_sku_count,
      centsToDollars(rollup.consolidated.inventory_value_cents),
      rollup.consolidated.open_transfers_count,
      rollup.consolidated.open_transfers_count,
    ],
    ...rollup.shops.map((s) => [
      'SHOP',
      s.shop_name,
      s.state_code,
      s.ro_count,
      s.open_wip_count,
      centsToDollars(s.open_wip_cents),
      s.closed_invoice_count,
      centsToDollars(s.invoiced_total_cents),
      centsToDollars(s.sales_tax_collected_cents),
      centsToDollars(s.aro_cents),
      centsToDollars(s.parts_revenue_cents),
      centsToDollars(s.parts_cost_cents),
      s.parts_gp_percent.toFixed(2),
      centsToDollars(s.labor_revenue_cents),
      centsToDollars(s.effective_labor_rate_cents),
      centsToDollars(s.total_revenue_cents),
      centsToDollars(s.total_cost_cents),
      s.total_gp_percent.toFixed(2),
      s.tech_efficiency_percent.toFixed(2),
      s.inventory_sku_count,
      centsToDollars(s.inventory_value_cents),
      s.inbound_transfers_open_count,
      s.outbound_transfers_open_count,
    ]),
  ];

  return serializeCsvRfc4180(headers, rows);
}

export function registerEnterpriseRoutes(app: FastifyInstance, ctx: AppContext): void {
  // --------------------------------------------------------------------------
  // 1. Multi-Location Executive Rollup (JSON & Formula-Safe CSV)
  // --------------------------------------------------------------------------
  app.get('/v1/enterprise/rollup', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['enterprise.rollup_transfers', 'accounting.closeout_tax']);
    assertNotTechnician(session);
    if (!ROLLUP_ALLOWED_ROLES.has(session.roleCode)) {
      throw new ApiError(403, 'FORBIDDEN', 'Role not authorized for multi-location rollup');
    }

    const query = EnterpriseRollupQuerySchema.parse(request.query ?? {});
    if (query.organization_id && query.organization_id !== session.organizationId) {
      throw new ApiError(
        403,
        'CROSS_ORG_FORBIDDEN',
        'Cross-organization rollup access is forbidden',
      );
    }

    const authorizedShops = await loadOrgAuthorizedShops(ctx, session);
    const rollupEligibleShops = authorizedShops.filter((s) =>
      ROLLUP_ALLOWED_ROLES.has(s.role_code),
    );
    const authShopMap = new Map(authorizedShops.map((s) => [s.shop_id, s]));

    if (query.shop_id) {
      const targetShop = authShopMap.get(query.shop_id);
      if (!targetShop) {
        throw new ApiError(
          403,
          'CROSS_ORG_FORBIDDEN',
          'Requested shop_id is outside your authorized organization',
        );
      }
      if (!ROLLUP_ALLOWED_ROLES.has(targetShop.role_code)) {
        throw new ApiError(403, 'FORBIDDEN', 'Role not authorized for requested shop rollup');
      }
    }

    const { fromIso, toIso } = parseEnterpriseDateWindow(query.from, query.to);

    const metricsRes = await ctx.appPool.query<Record<string, unknown>>(
      `SELECT * FROM public.get_org_shop_rollup_metrics($1, $2, $3::timestamptz, $4::timestamptz)`,
      [session.userId, session.organizationId, fromIso, toIso],
    );

    const allowedIds = new Set(rollupEligibleShops.map((s) => s.shop_id));
    const filteredRows = metricsRes.rows.filter((row) => {
      const sid = String(row['shop_id']);
      if (!allowedIds.has(sid)) return false;
      if (query.shop_id && sid !== query.shop_id) return false;
      return true;
    });

    const rawInputs: EnterpriseShopRawMetricsInput[] = [];
    const shopDtos: EnterpriseShopRollupMetrics[] = [];

    for (const row of filteredRows) {
      const raw: EnterpriseShopRawMetricsInput = {
        roCount: safeBig(row['ro_count']),
        openWipCount: safeBig(row['open_wip_count']),
        openWipCents: safeBig(row['open_wip_cents']),
        closedInvoiceCount: safeBig(row['closed_invoice_count']),
        invoicedTotalCents: safeBig(row['invoiced_total_cents']),
        salesTaxCollectedCents: safeBig(row['sales_tax_collected_cents']),
        partsRevenueCents: safeBig(row['parts_revenue_cents']),
        partsCostCents: safeBig(row['parts_cost_cents']),
        laborRevenueCents: safeBig(row['labor_revenue_cents']),
        laborBilledHundredths: safeBig(row['labor_billed_hundredths']),
        totalRevenueCents: safeBig(row['total_revenue_cents']),
        totalCostCents: safeBig(row['total_cost_cents']),
        techFlaggedHundredths: safeBig(row['tech_flagged_hundredths']),
        techClockedMinutes: safeBig(row['tech_clocked_minutes']),
        inventorySkuCount: safeBig(row['inventory_sku_count']),
        inventoryValueCents: safeBig(row['inventory_value_cents']),
        inboundTransfersOpenCount: safeBig(row['inbound_transfers_open_count']),
        outboundTransfersOpenCount: safeBig(row['outbound_transfers_open_count']),
      };
      rawInputs.push(raw);

      const kpis = computeEnterpriseShopKpis(raw);
      shopDtos.push(
        EnterpriseShopRollupMetricsSchema.parse({
          shop_id: String(row['shop_id']),
          shop_name: String(row['shop_name']),
          state_code: String(row['state_code']),
          ro_count: toSafeNumber(raw.roCount),
          open_wip_count: toSafeNumber(raw.openWipCount),
          open_wip_cents: toSafeNumber(raw.openWipCents),
          closed_invoice_count: toSafeNumber(raw.closedInvoiceCount),
          invoiced_total_cents: toSafeNumber(raw.invoicedTotalCents),
          sales_tax_collected_cents: toSafeNumber(raw.salesTaxCollectedCents),
          parts_revenue_cents: toSafeNumber(raw.partsRevenueCents),
          parts_cost_cents: toSafeNumber(raw.partsCostCents),
          parts_gp_bps: Number(kpis.partsGpBps),
          parts_gp_percent: bpsToPercentNumber(kpis.partsGpBps),
          labor_revenue_cents: toSafeNumber(raw.laborRevenueCents),
          labor_billed_hundredths: toSafeNumber(raw.laborBilledHundredths),
          effective_labor_rate_cents: toSafeNumber(kpis.effectiveLaborRateCents),
          total_revenue_cents: toSafeNumber(raw.totalRevenueCents),
          total_cost_cents: toSafeNumber(raw.totalCostCents),
          total_gp_bps: Number(kpis.totalGpBps),
          total_gp_percent: bpsToPercentNumber(kpis.totalGpBps),
          aro_cents: toSafeNumber(kpis.aroCents),
          tech_flagged_hundredths: toSafeNumber(raw.techFlaggedHundredths),
          tech_clocked_minutes: toSafeNumber(raw.techClockedMinutes),
          tech_efficiency_bps: Number(kpis.techEfficiencyBps),
          tech_efficiency_percent: bpsToPercentNumber(kpis.techEfficiencyBps),
          inventory_sku_count: toSafeNumber(raw.inventorySkuCount),
          inventory_value_cents: toSafeNumber(raw.inventoryValueCents),
          inbound_transfers_open_count: toSafeNumber(raw.inboundTransfersOpenCount ?? 0n),
          outbound_transfers_open_count: toSafeNumber(raw.outboundTransfersOpenCount ?? 0n),
        }),
      );
    }

    const consolidatedRaw = consolidateEnterpriseRollup(rawInputs);
    const response: EnterpriseRollupResponse = EnterpriseRollupResponseSchema.parse({
      organization_id: session.organizationId,
      from_iso: fromIso,
      to_iso: toIso,
      scope_shop_id: query.shop_id ?? null,
      authorized_shops: rollupEligibleShops,
      consolidated: {
        shop_count: consolidatedRaw.shopCount,
        ro_count: toSafeNumber(consolidatedRaw.roCount),
        open_wip_count: toSafeNumber(consolidatedRaw.openWipCount),
        open_wip_cents: toSafeNumber(consolidatedRaw.openWipCents),
        closed_invoice_count: toSafeNumber(consolidatedRaw.closedInvoiceCount),
        invoiced_total_cents: toSafeNumber(consolidatedRaw.invoicedTotalCents),
        sales_tax_collected_cents: toSafeNumber(consolidatedRaw.salesTaxCollectedCents),
        parts_revenue_cents: toSafeNumber(consolidatedRaw.partsRevenueCents),
        parts_cost_cents: toSafeNumber(consolidatedRaw.partsCostCents),
        parts_gp_bps: Number(consolidatedRaw.partsGpBps),
        parts_gp_percent: bpsToPercentNumber(consolidatedRaw.partsGpBps),
        labor_revenue_cents: toSafeNumber(consolidatedRaw.laborRevenueCents),
        labor_billed_hundredths: toSafeNumber(consolidatedRaw.laborBilledHundredths),
        effective_labor_rate_cents: toSafeNumber(consolidatedRaw.effectiveLaborRateCents),
        total_revenue_cents: toSafeNumber(consolidatedRaw.totalRevenueCents),
        total_cost_cents: toSafeNumber(consolidatedRaw.totalCostCents),
        total_gp_bps: Number(consolidatedRaw.totalGpBps),
        total_gp_percent: bpsToPercentNumber(consolidatedRaw.totalGpBps),
        aro_cents: toSafeNumber(consolidatedRaw.aroCents),
        tech_flagged_hundredths: toSafeNumber(consolidatedRaw.techFlaggedHundredths),
        tech_clocked_minutes: toSafeNumber(consolidatedRaw.techClockedMinutes),
        tech_efficiency_bps: Number(consolidatedRaw.techEfficiencyBps),
        tech_efficiency_percent: bpsToPercentNumber(consolidatedRaw.techEfficiencyBps),
        inventory_sku_count: toSafeNumber(consolidatedRaw.inventorySkuCount),
        inventory_value_cents: toSafeNumber(consolidatedRaw.inventoryValueCents),
        open_transfers_count: toSafeNumber(consolidatedRaw.openTransfersCount),
      },
      shops: shopDtos,
    });

    if (query.format === 'csv') {
      const csv = buildRollupCsv(response);
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header(
          'Content-Disposition',
          'attachment; filename="openmechanic-enterprise-rollup.csv"',
        )
        .send(csv);
    }

    return reply.send(response);
  });

  // --------------------------------------------------------------------------
  // 2. Inter-Shop Transfers List & Source Stock Lookup
  // --------------------------------------------------------------------------
  const listTransfersQuerySchema = EnterpriseRollupQuerySchema.pick({
    shop_id: true,
    organization_id: true,
  }).extend({
    status: InterShopTransferStatusSchema.optional(),
  });

  app.get('/v1/enterprise/transfers', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    if (
      !hasPermission(session, 'enterprise.rollup_transfers') &&
      !hasPermission(session, 'accounting.closeout_tax') &&
      session.roleCode !== 'SERVICE_ADVISOR'
    ) {
      requirePermission(session, 'enterprise.rollup_transfers');
    }
    assertNotTechnician(session);
    if (!TRANSFER_READ_ROLES.has(session.roleCode)) {
      throw new ApiError(403, 'FORBIDDEN', 'Role not authorized to view inter-shop transfers');
    }

    const query = listTransfersQuerySchema.parse(request.query ?? {});
    if (query.organization_id && query.organization_id !== session.organizationId) {
      throw new ApiError(403, 'CROSS_ORG_FORBIDDEN', 'Cross-organization access is forbidden');
    }

    const authorizedShops = await loadOrgAuthorizedShops(ctx, session);
    const authShopMap = new Map(authorizedShops.map((s) => [s.shop_id, s]));
    const shopNameMap = new Map(authorizedShops.map((s) => [s.shop_id, s.shop_name]));

    let shopsToScan: EnterpriseAuthorizedShopDto[];
    if (query.shop_id) {
      const target = authShopMap.get(query.shop_id);
      if (!target) {
        throw new ApiError(
          403,
          'CROSS_ORG_FORBIDDEN',
          'Requested shop_id is outside your authorized organization',
        );
      }
      if (!TRANSFER_READ_ROLES.has(target.role_code)) {
        throw new ApiError(403, 'FORBIDDEN', 'Role not authorized for requested shop transfers');
      }
      shopsToScan = [target];
    } else {
      shopsToScan = authorizedShops.filter((s) => TRANSFER_READ_ROLES.has(s.role_code));
    }

    const deduped = new Map<string, InterShopTransferDto>();
    for (const shop of shopsToScan) {
      const rows = await runTenantTx(ctx, shop.shop_id, session.userId, async (client) => {
        const params: unknown[] = [];
        let where = 'WHERE 1=1';
        if (query.status) {
          params.push(query.status);
          where += ` AND status = $${params.length}`;
        }
        const tRes = await client.query<Record<string, unknown>>(
          `SELECT * FROM inter_shop_transfers ${where} ORDER BY created_at DESC LIMIT 200`,
          params,
        );
        const results: InterShopTransferDto[] = [];
        for (const tRow of tRes.rows) {
          const id = String(tRow['id']);
          if (deduped.has(id)) continue;
          const lines = await fetchTransferLines(client, id);
          results.push(formatTransferDto(tRow, lines, shopNameMap));
        }
        return results;
      });
      for (const dto of rows) {
        deduped.set(dto.id, dto);
      }
    }

    const transfers = Array.from(deduped.values()).sort(
      (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
    );
    return reply.send({ transfers });
  });

  app.get('/v1/enterprise/source-stock', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    if (
      !hasPermission(session, 'enterprise.rollup_transfers') &&
      !hasPermission(session, 'accounting.closeout_tax') &&
      session.roleCode !== 'SERVICE_ADVISOR'
    ) {
      requirePermission(session, 'enterprise.rollup_transfers');
    }
    assertNotTechnician(session);
    if (!TRANSFER_READ_ROLES.has(session.roleCode)) {
      throw new ApiError(403, 'FORBIDDEN', 'Role not authorized to inspect source stock');
    }

    const rawQuery = (request.query ?? {}) as { shop_id?: string };
    const shopId = UuidSchema.parse(rawQuery.shop_id ?? session.shopId);

    const authorizedShops = await loadOrgAuthorizedShops(ctx, session);
    const targetShop = authorizedShops.find((s) => s.shop_id === shopId);
    if (!targetShop) {
      throw new ApiError(
        403,
        'CROSS_ORG_FORBIDDEN',
        'Requested shop_id is outside your authorized organization',
      );
    }
    if (!TRANSFER_READ_ROLES.has(targetShop.role_code)) {
      throw new ApiError(403, 'FORBIDDEN', 'Role not authorized for requested shop stock');
    }

    const items = await runTenantTx(ctx, shopId, session.userId, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT id, shop_id, sku, brand, description, bin_location,
                qty_on_hand, qty_reserved, avg_cost_cents, default_retail_cents
         FROM inventory_items
         WHERE shop_id = $1
         ORDER BY sku ASC`,
        [shopId],
      );
      return res.rows.map((row): EnterpriseSourceStockItemDto => {
        const onHandMicro = qtyToMicro(String(row['qty_on_hand']));
        const reservedMicro = qtyToMicro(String(row['qty_reserved']));
        const availMicro = onHandMicro > reservedMicro ? onHandMicro - reservedMicro : 0n;
        return EnterpriseSourceStockItemDtoSchema.parse({
          id: String(row['id']),
          shop_id: String(row['shop_id']),
          sku: String(row['sku']),
          brand: row['brand'] ? String(row['brand']) : null,
          description: String(row['description']),
          bin_location: row['bin_location'] ? String(row['bin_location']) : null,
          qty_on_hand: microToNumber(onHandMicro),
          qty_reserved: microToNumber(reservedMicro),
          qty_available: microToNumber(availMicro),
          avg_cost_cents: safeNum(row['avg_cost_cents']),
          default_retail_cents: safeNum(row['default_retail_cents']),
        });
      });
    });

    return reply.send({ items });
  });

  // --------------------------------------------------------------------------
  // 3. Create Inter-Shop Transfer (REQUESTED)
  // --------------------------------------------------------------------------
  app.post('/v1/enterprise/transfers', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    if (!hasPermission(session, 'enterprise.rollup_transfers') && session.roleCode !== 'SERVICE_ADVISOR') {
      requirePermission(session, 'enterprise.rollup_transfers');
    }
    assertNotTechnician(session);

    const body = CreateInterShopTransferBodySchema.parse(request.body ?? {});
    const authorizedShops = await loadOrgAuthorizedShops(ctx, session);
    const authShopMap = new Map(authorizedShops.map((s) => [s.shop_id, s]));
    const shopNameMap = new Map(authorizedShops.map((s) => [s.shop_id, s.shop_name]));

    const fromShop = authShopMap.get(body.from_shop_id);
    if (!fromShop) {
      throw new ApiError(
        403,
        'CROSS_ORG_FORBIDDEN',
        'Origin shop is outside your authorized organization',
      );
    }
    if (!TRANSFER_CREATE_ROLES.has(fromShop.role_code)) {
      throw new ApiError(403, 'FORBIDDEN', 'Role not authorized to create inter-shop transfers');
    }

    const toShop = authShopMap.get(body.to_shop_id);
    if (!toShop) {
      throw new ApiError(
        403,
        'CROSS_ORG_FORBIDDEN',
        'Destination shop is outside your authorized organization',
      );
    }

    const transfer = await runTenantTx(ctx, body.from_shop_id, session.userId, async (client) => {
      const lockedItems = await lockInventoryItemsSorted(
        client,
        body.lines.map((l) => l.source_stock_item_id),
      );

      let totalCostCents = 0n;
      const preparedLines: Array<{
        sourceItemId: string;
        sku: string;
        brand: string | null;
        description: string;
        qtyRequestedMicro: bigint;
        unitCostCents: bigint;
        lineCostCents: bigint;
        sortOrder: number;
      }> = [];

      for (let i = 0; i < body.lines.length; i++) {
        const line = body.lines[i]!;
        const item = lockedItems.get(line.source_stock_item_id);
        if (!item || item.shop_id !== body.from_shop_id) {
          throw new ApiError(
            404,
            'INVENTORY_ITEM_NOT_FOUND',
            `Source stock item ${line.source_stock_item_id} not found in origin shop`,
          );
        }

        const reqMicro = qtyToMicro(line.qty_requested);
        if (reqMicro <= 0n) {
          throw new ApiError(400, 'VALIDATION_ERROR', 'qty_requested must be > 0');
        }

        const onHandMicro = qtyToMicro(item.qty_on_hand);
        const reservedMicro = qtyToMicro(item.qty_reserved);
        const availableMicro = onHandMicro - reservedMicro;
        if (reqMicro > availableMicro) {
          throw new ApiError(
            409,
            'INSUFFICIENT_STOCK',
            `Insufficient available stock for SKU ${item.sku}`,
          );
        }

        const unitCostCents = safeBig(item.avg_cost_cents);
        const lineCostCents = computeTransferLineCostCents(reqMicro, unitCostCents);
        totalCostCents += lineCostCents;
        preparedLines.push({
          sourceItemId: item.id,
          sku: item.sku,
          brand: item.brand,
          description: item.description,
          qtyRequestedMicro: reqMicro,
          unitCostCents,
          lineCostCents,
          sortOrder: i,
        });
      }

      const year = new Date().getUTCFullYear();
      const transferNumber = `TRF-${year}-${randomBytes(3).toString('hex').toUpperCase()}`;

      const tRes = await client.query<Record<string, unknown>>(
        `INSERT INTO inter_shop_transfers (
           organization_id, transfer_number, from_shop_id, to_shop_id,
           status, total_cost_cents, notes, requested_by_user_id, requested_at
         ) VALUES ($1, $2, $3, $4, 'REQUESTED', $5, $6, $7, now())
         RETURNING *`,
        [
          session.organizationId,
          transferNumber,
          body.from_shop_id,
          body.to_shop_id,
          totalCostCents.toString(),
          body.notes ?? null,
          session.userId,
        ],
      );
      const header = tRes.rows[0]!;
      const transferId = String(header['id']);

      const insertedLineRows: Array<Record<string, unknown>> = [];
      for (const pl of preparedLines) {
        const lRes = await client.query<Record<string, unknown>>(
          `INSERT INTO inter_shop_transfer_lines (
             transfer_id, source_stock_item_id, sku, brand, description,
             qty_requested_micro, qty_shipped_micro, qty_received_micro,
             unit_cost_cents, line_cost_cents, sort_order
           ) VALUES ($1, $2, $3, $4, $5, $6, 0, 0, $7, $8, $9)
           RETURNING *`,
          [
            transferId,
            pl.sourceItemId,
            pl.sku,
            pl.brand,
            pl.description,
            pl.qtyRequestedMicro.toString(),
            pl.unitCostCents.toString(),
            pl.lineCostCents.toString(),
            pl.sortOrder,
          ],
        );
        insertedLineRows.push(lRes.rows[0]!);
      }

      await appendAuditLog(client, {
        shopId: body.from_shop_id,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inter_shop_transfer',
        entityId: transferId,
        action: 'CREATE',
        after: {
          transfer_number: transferNumber,
          from_shop_id: body.from_shop_id,
          to_shop_id: body.to_shop_id,
          total_cost_cents: totalCostCents.toString(),
          line_count: preparedLines.length,
        },
      });

      return formatTransferDto(header, insertedLineRows, shopNameMap);
    });

    ctx.events.publish(body.from_shop_id, 'enterprise.transfer_updated', {
      transferId: transfer.id,
      status: transfer.status,
    });
    ctx.events.publish(body.to_shop_id, 'enterprise.transfer_updated', {
      transferId: transfer.id,
      status: transfer.status,
    });

    return reply.code(201).send({ transfer });
  });

  // --------------------------------------------------------------------------
  // 4. Approve Transfer (REQUESTED -> APPROVED)
  // --------------------------------------------------------------------------
  app.post('/v1/enterprise/transfers/:id/approve', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'enterprise.rollup_transfers');
    assertNotTechnician(session);

    const { id } = request.params as { id: string };
    const transferId = UuidSchema.parse(id);
    const body = ApproveInterShopTransferBodySchema.parse(request.body ?? {});

    const authorizedShops = await loadOrgAuthorizedShops(ctx, session);
    const authShopMap = new Map(authorizedShops.map((s) => [s.shop_id, s]));
    const shopNameMap = new Map(authorizedShops.map((s) => [s.shop_id, s.shop_name]));

    const meta = await findTransferInAuthorizedShops(ctx, session, authorizedShops, transferId);
    const fromShop = authShopMap.get(meta.from_shop_id);
    if (!fromShop || !TRANSFER_ACTION_ROLES.has(fromShop.role_code)) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'OWNER, MANAGER, or PARTS_MANAGER role at origin shop required to approve transfer',
      );
    }

    const transfer = await runTenantTx(ctx, meta.from_shop_id, session.userId, async (client) => {
      const lockRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM inter_shop_transfers WHERE id = $1 FOR UPDATE`,
        [transferId],
      );
      const row = lockRes.rows[0];
      if (!row) {
        throw new ApiError(404, 'TRANSFER_NOT_FOUND', 'Inter-shop transfer not found');
      }
      if (row['status'] !== 'REQUESTED') {
        throw new ApiError(
          409,
          'INVALID_TRANSFER_TRANSITION',
          `Cannot approve transfer in ${String(row['status'])} status`,
        );
      }

      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE inter_shop_transfers
         SET status = 'APPROVED',
             approved_by_user_id = $2,
             approved_at = now(),
             notes = COALESCE($3, notes),
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [transferId, session.userId, body.notes ?? null],
      );
      const updated = updRes.rows[0]!;
      const lineRows = await fetchTransferLines(client, transferId);

      await appendAuditLog(client, {
        shopId: meta.from_shop_id,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inter_shop_transfer',
        entityId: transferId,
        action: 'APPROVE',
        before: { status: row['status'] },
        after: { status: 'APPROVED' },
      });

      return formatTransferDto(updated, lineRows, shopNameMap);
    });

    ctx.events.publish(meta.from_shop_id, 'enterprise.transfer_updated', {
      transferId: transfer.id,
      status: transfer.status,
    });
    ctx.events.publish(meta.to_shop_id, 'enterprise.transfer_updated', {
      transferId: transfer.id,
      status: transfer.status,
    });

    return reply.send({ transfer });
  });

  // --------------------------------------------------------------------------
  // 5. Ship Transfer (APPROVED -> IN_TRANSIT, Atomic Stockroom Debit + TRANSFER_OUT)
  // --------------------------------------------------------------------------
  app.post('/v1/enterprise/transfers/:id/ship', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'enterprise.rollup_transfers');
    assertNotTechnician(session);

    const { id } = request.params as { id: string };
    const transferId = UuidSchema.parse(id);
    const body = ShipInterShopTransferBodySchema.parse(request.body ?? {});

    const authorizedShops = await loadOrgAuthorizedShops(ctx, session);
    const authShopMap = new Map(authorizedShops.map((s) => [s.shop_id, s]));
    const shopNameMap = new Map(authorizedShops.map((s) => [s.shop_id, s.shop_name]));

    const meta = await findTransferInAuthorizedShops(ctx, session, authorizedShops, transferId);
    const fromShop = authShopMap.get(meta.from_shop_id);
    if (!fromShop || !TRANSFER_ACTION_ROLES.has(fromShop.role_code)) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'OWNER, MANAGER, or PARTS_MANAGER role at origin shop required to ship transfer',
      );
    }

    const transfer = await runTenantTx(ctx, meta.from_shop_id, session.userId, async (client) => {
      const lockRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM inter_shop_transfers WHERE id = $1 FOR UPDATE`,
        [transferId],
      );
      const header = lockRes.rows[0];
      if (!header) {
        throw new ApiError(404, 'TRANSFER_NOT_FOUND', 'Inter-shop transfer not found');
      }
      if (header['status'] !== 'APPROVED') {
        throw new ApiError(
          409,
          'INVALID_TRANSFER_TRANSITION',
          `Cannot ship transfer in ${String(header['status'])} status`,
        );
      }

      const lineRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM inter_shop_transfer_lines
         WHERE transfer_id = $1
         ORDER BY sort_order ASC, id ASC
         FOR UPDATE`,
        [transferId],
      );
      if (lineRes.rows.length === 0) {
        throw new ApiError(409, 'TRANSFER_NO_LINES', 'Transfer has no lines to ship');
      }

      const linesById = new Map(lineRes.rows.map((l) => [String(l['id']), l]));
      const shippedOverrideByLineId = new Map<string, bigint>();
      if (body.lines) {
        for (const inputLine of body.lines) {
          if (!linesById.has(inputLine.line_id)) {
            throw new ApiError(
              404,
              'TRANSFER_LINE_NOT_FOUND',
              `Transfer line ${inputLine.line_id} not found`,
            );
          }
          shippedOverrideByLineId.set(inputLine.line_id, qtyToMicro(inputLine.qty_shipped));
        }
      }

      const sourceIds = lineRes.rows.map((l) => String(l['source_stock_item_id']));
      const lockedItems = await lockInventoryItemsSorted(client, sourceIds);

      let totalCostCents = 0n;
      const updatedLineRows: Array<Record<string, unknown>> = [];
      const transferNumber = String(header['transfer_number']);

      for (const lRow of lineRes.rows) {
        const lineId = String(lRow['id']);
        const reqMicro = safeBig(lRow['qty_requested_micro']);
        const shippedMicro = shippedOverrideByLineId.get(lineId) ?? reqMicro;

        if (shippedMicro <= 0n) {
          throw new ApiError(422, 'INVALID_SHIP_QTY', 'Shipped quantity must be > 0');
        }
        if (shippedMicro > reqMicro) {
          throw new ApiError(
            422,
            'SHIPPED_EXCEEDS_REQUESTED',
            `Shipped quantity for SKU ${String(lRow['sku'])} exceeds requested quantity`,
          );
        }

        const sourceItemId = String(lRow['source_stock_item_id']);
        const sourceItem = lockedItems.get(sourceItemId);
        if (!sourceItem) {
          throw new ApiError(404, 'INVENTORY_ITEM_NOT_FOUND', `Source stock item not found`);
        }

        const onHandMicro = qtyToMicro(sourceItem.qty_on_hand);
        const reservedMicro = qtyToMicro(sourceItem.qty_reserved);

        const conservation = runStockMath(() =>
          computeStockConservationDelta({
            sourceBeforeOnHandMicro: onHandMicro,
            sourceBeforeReservedMicro: reservedMicro,
            destBeforeOnHandMicro: 0n,
            shippedMicro,
            receivedMicro: 0n,
          }),
        );

        await client.query(
          `UPDATE inventory_items
           SET qty_on_hand = $1,
               updated_at = now()
           WHERE id = $2`,
          [microToNumeric4(conservation.sourceAfterOnHandMicro), sourceItemId],
        );

        const unitCostCents = safeBig(sourceItem.avg_cost_cents);
        const lineCostCents = computeTransferLineCostCents(shippedMicro, unitCostCents);
        totalCostCents += lineCostCents;

        await insertInventoryMovement(client, {
          shopId: meta.from_shop_id,
          inventoryItemId: sourceItemId,
          movementType: 'TRANSFER_OUT',
          qtyDeltaMicro: -shippedMicro,
          qtyAfterMicro: conservation.sourceAfterOnHandMicro,
          reservedAfterMicro: reservedMicro,
          unitCostCents,
          valueDeltaCents: -lineCostCents,
          binLocation: sourceItem.bin_location,
          reason: `Inter-shop transfer ${transferNumber} shipped`,
          createdByUserId: session.userId,
        });

        const updLineRes = await client.query<Record<string, unknown>>(
          `UPDATE inter_shop_transfer_lines
           SET qty_shipped_micro = $1,
               unit_cost_cents = $2,
               line_cost_cents = $3,
               updated_at = now()
           WHERE id = $4
           RETURNING *`,
          [shippedMicro.toString(), unitCostCents.toString(), lineCostCents.toString(), lineId],
        );
        updatedLineRows.push(updLineRes.rows[0]!);
      }

      const updHeaderRes = await client.query<Record<string, unknown>>(
        `UPDATE inter_shop_transfers
         SET status = 'IN_TRANSIT',
             shipped_by_user_id = $2,
             shipped_at = now(),
             total_cost_cents = $3,
             notes = COALESCE($4, notes),
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [transferId, session.userId, totalCostCents.toString(), body.notes ?? null],
      );
      const updatedHeader = updHeaderRes.rows[0]!;

      await appendAuditLog(client, {
        shopId: meta.from_shop_id,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inter_shop_transfer',
        entityId: transferId,
        action: 'SHIP',
        before: { status: header['status'] },
        after: { status: 'IN_TRANSIT', total_cost_cents: totalCostCents.toString() },
      });

      return formatTransferDto(updatedHeader, updatedLineRows, shopNameMap);
    });

    ctx.events.publish(meta.from_shop_id, 'enterprise.transfer_updated', {
      transferId: transfer.id,
      status: transfer.status,
    });
    ctx.events.publish(meta.to_shop_id, 'enterprise.transfer_updated', {
      transferId: transfer.id,
      status: transfer.status,
    });
    ctx.events.publish(meta.from_shop_id, 'inventory.updated', {
      transferId: transfer.id,
      movementType: 'TRANSFER_OUT',
    });

    return reply.send({ transfer });
  });

  // --------------------------------------------------------------------------
  // 6. Receive Transfer (IN_TRANSIT -> RECEIVED, Weighted Avg Cost + TRANSFER_IN)
  // --------------------------------------------------------------------------
  app.post('/v1/enterprise/transfers/:id/receive', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'enterprise.rollup_transfers');
    assertNotTechnician(session);

    const { id } = request.params as { id: string };
    const transferId = UuidSchema.parse(id);
    const body = ReceiveInterShopTransferBodySchema.parse(request.body ?? {});

    const authorizedShops = await loadOrgAuthorizedShops(ctx, session);
    const authShopMap = new Map(authorizedShops.map((s) => [s.shop_id, s]));
    const shopNameMap = new Map(authorizedShops.map((s) => [s.shop_id, s.shop_name]));

    const meta = await findTransferInAuthorizedShops(ctx, session, authorizedShops, transferId);
    const toShop = authShopMap.get(meta.to_shop_id);
    if (!toShop || !TRANSFER_ACTION_ROLES.has(toShop.role_code)) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'OWNER, MANAGER, or PARTS_MANAGER role at destination shop required to receive transfer',
      );
    }

    const transfer = await runTenantTx(ctx, meta.to_shop_id, session.userId, async (client) => {
      const lockRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM inter_shop_transfers WHERE id = $1 FOR UPDATE`,
        [transferId],
      );
      const header = lockRes.rows[0];
      if (!header) {
        throw new ApiError(404, 'TRANSFER_NOT_FOUND', 'Inter-shop transfer not found');
      }
      if (header['status'] !== 'IN_TRANSIT') {
        throw new ApiError(
          409,
          'INVALID_TRANSFER_TRANSITION',
          `Cannot receive transfer in ${String(header['status'])} status`,
        );
      }

      const lineRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM inter_shop_transfer_lines
         WHERE transfer_id = $1
         ORDER BY sort_order ASC, id ASC
         FOR UPDATE`,
        [transferId],
      );
      const linesById = new Map(lineRes.rows.map((l) => [String(l['id']), l]));

      const receiveOverrideByLineId = new Map<
        string,
        { receivedMicro: bigint; binLocation?: string | null }
      >();
      if (body.lines) {
        for (const inputLine of body.lines) {
          if (!linesById.has(inputLine.line_id)) {
            throw new ApiError(
              404,
              'TRANSFER_LINE_NOT_FOUND',
              `Transfer line ${inputLine.line_id} not found`,
            );
          }
          receiveOverrideByLineId.set(inputLine.line_id, {
            receivedMicro: qtyToMicro(inputLine.qty_received),
            binLocation: inputLine.destination_bin_location,
          });
        }
      }

      const linePlans = lineRes.rows.map((lRow) => {
        const lineId = String(lRow['id']);
        const shippedMicro = safeBig(lRow['qty_shipped_micro']);
        const override = receiveOverrideByLineId.get(lineId);
        const receivedMicro = override ? override.receivedMicro : shippedMicro;

        if (receivedMicro < 0n || receivedMicro > shippedMicro) {
          throw new ApiError(
            422,
            'RECEIVED_EXCEEDS_SHIPPED',
            `Received quantity for SKU ${String(lRow['sku'])} must be between 0 and shipped quantity`,
          );
        }

        return {
          lRow,
          lineId,
          sku: String(lRow['sku']),
          brand: lRow['brand'] ? String(lRow['brand']) : null,
          description: String(lRow['description']),
          unitCostCents: safeBig(lRow['unit_cost_cents']),
          receivedMicro,
          destBinLocation: override?.binLocation ?? null,
        };
      });

      // Guardrail #3: Pre-upsert missing (to_shop_id, sku) rows safely via ON CONFLICT DO NOTHING,
      // then lock all destination inventory_items in deterministic id ASC FOR UPDATE order.
      for (const plan of linePlans) {
        if (plan.receivedMicro <= 0n) continue;
        const defaultRetail = plan.unitCostCents * 2n;
        await client.query(
          `INSERT INTO inventory_items (
             shop_id, sku, brand, description, bin_location,
             qty_on_hand, reorder_point, avg_cost_cents, default_retail_cents, default_core_cents
           ) VALUES ($1, $2, $3, $4, $5, '0.0000', '0.0000', $6, $7, 0)
           ON CONFLICT (shop_id, sku) DO NOTHING`,
          [
            meta.to_shop_id,
            plan.sku,
            plan.brand,
            plan.description,
            plan.destBinLocation,
            plan.unitCostCents.toString(),
            defaultRetail.toString(),
          ],
        );
      }

      const allSkus = Array.from(new Set(linePlans.map((p) => p.sku)));
      const destIdLookupRes =
        allSkus.length > 0
          ? await client.query<{ id: string; sku: string }>(
              `SELECT id, sku FROM inventory_items WHERE shop_id = $1 AND sku = ANY($2::text[])`,
              [meta.to_shop_id, allSkus],
            )
          : { rows: [] };
      const destIdBySku = new Map(destIdLookupRes.rows.map((r) => [r.sku, r.id]));
      const lockedDestItems = await lockInventoryItemsSorted(
        client,
        Array.from(destIdBySku.values()),
      );

      const transferNumber = String(header['transfer_number']);
      const updatedLineRows: Array<Record<string, unknown>> = [];

      for (const plan of linePlans) {
        const destItemId = destIdBySku.get(plan.sku) ?? null;

        if (plan.receivedMicro > 0n) {
          if (!destItemId) {
            throw new ApiError(
              500,
              'DESTINATION_STOCK_UPSERT_FAILED',
              `Failed to resolve destination inventory item for SKU ${plan.sku}`,
            );
          }
          const destItem = lockedDestItems.get(destItemId)!;
          const existingQtyMicro = qtyToMicro(destItem.qty_on_hand);
          const existingAvgCostCents = safeBig(destItem.avg_cost_cents);
          const reservedMicro = qtyToMicro(destItem.qty_reserved);

          const nextAvgCostCents = computeTransferInventoryWeightedAvgCostCents({
            existingQtyMicro,
            existingAvgCostCents,
            receivedQtyMicro: plan.receivedMicro,
            receivedUnitCostCents: plan.unitCostCents,
          });
          const nextQtyMicro = existingQtyMicro + plan.receivedMicro;
          const nextBin = plan.destBinLocation ?? destItem.bin_location;

          await client.query(
            `UPDATE inventory_items
             SET qty_on_hand = $1,
                 avg_cost_cents = $2,
                 bin_location = $3,
                 updated_at = now()
             WHERE id = $4`,
            [
              microToNumeric4(nextQtyMicro),
              nextAvgCostCents.toString(),
              nextBin,
              destItemId,
            ],
          );

          const receivedValueCents = computeTransferLineCostCents(
            plan.receivedMicro,
            plan.unitCostCents,
          );
          await insertInventoryMovement(client, {
            shopId: meta.to_shop_id,
            inventoryItemId: destItemId,
            movementType: 'TRANSFER_IN',
            qtyDeltaMicro: plan.receivedMicro,
            qtyAfterMicro: nextQtyMicro,
            reservedAfterMicro: reservedMicro,
            unitCostCents: plan.unitCostCents,
            valueDeltaCents: receivedValueCents,
            binLocation: nextBin,
            reason: `Inter-shop transfer ${transferNumber} received`,
            createdByUserId: session.userId,
          });
        }

        const updLineRes = await client.query<Record<string, unknown>>(
          `UPDATE inter_shop_transfer_lines
           SET qty_received_micro = $1,
               destination_stock_item_id = COALESCE($2, destination_stock_item_id),
               updated_at = now()
           WHERE id = $3
           RETURNING *`,
          [plan.receivedMicro.toString(), destItemId, plan.lineId],
        );
        updatedLineRows.push(updLineRes.rows[0]!);
      }

      const updHeaderRes = await client.query<Record<string, unknown>>(
        `UPDATE inter_shop_transfers
         SET status = 'RECEIVED',
             received_by_user_id = $2,
             received_at = now(),
             notes = COALESCE($3, notes),
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [transferId, session.userId, body.notes ?? null],
      );
      const updatedHeader = updHeaderRes.rows[0]!;

      await appendAuditLog(client, {
        shopId: meta.to_shop_id,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inter_shop_transfer',
        entityId: transferId,
        action: 'RECEIVE',
        before: { status: header['status'] },
        after: { status: 'RECEIVED' },
      });

      return formatTransferDto(updatedHeader, updatedLineRows, shopNameMap);
    });

    ctx.events.publish(meta.from_shop_id, 'enterprise.transfer_updated', {
      transferId: transfer.id,
      status: transfer.status,
    });
    ctx.events.publish(meta.to_shop_id, 'enterprise.transfer_updated', {
      transferId: transfer.id,
      status: transfer.status,
    });
    ctx.events.publish(meta.to_shop_id, 'inventory.updated', {
      transferId: transfer.id,
      movementType: 'TRANSFER_IN',
    });

    return reply.send({ transfer });
  });

  // --------------------------------------------------------------------------
  // 7. Cancel Transfer (REQUESTED | APPROVED only; IN_TRANSIT -> 409)
  // --------------------------------------------------------------------------
  app.post('/v1/enterprise/transfers/:id/cancel', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'enterprise.rollup_transfers');
    assertNotTechnician(session);

    const { id } = request.params as { id: string };
    const transferId = UuidSchema.parse(id);
    const body = CancelInterShopTransferBodySchema.parse(request.body ?? {});

    const authorizedShops = await loadOrgAuthorizedShops(ctx, session);
    const authShopMap = new Map(authorizedShops.map((s) => [s.shop_id, s]));
    const shopNameMap = new Map(authorizedShops.map((s) => [s.shop_id, s.shop_name]));

    const meta = await findTransferInAuthorizedShops(ctx, session, authorizedShops, transferId);
    const fromShop = authShopMap.get(meta.from_shop_id);
    const toShop = authShopMap.get(meta.to_shop_id);
    const canCancelFrom = Boolean(fromShop && TRANSFER_ACTION_ROLES.has(fromShop.role_code));
    const canCancelTo = Boolean(toShop && TRANSFER_ACTION_ROLES.has(toShop.role_code));
    if (!canCancelFrom && !canCancelTo) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'OWNER, MANAGER, or PARTS_MANAGER role required to cancel transfer',
      );
    }

    const txShopId = canCancelFrom ? meta.from_shop_id : meta.to_shop_id;
    const transfer = await runTenantTx(ctx, txShopId, session.userId, async (client) => {
      const lockRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM inter_shop_transfers WHERE id = $1 FOR UPDATE`,
        [transferId],
      );
      const row = lockRes.rows[0];
      if (!row) {
        throw new ApiError(404, 'TRANSFER_NOT_FOUND', 'Inter-shop transfer not found');
      }
      if (row['status'] === 'IN_TRANSIT') {
        throw new ApiError(
          409,
          'TRANSFER_ALREADY_IN_TRANSIT',
          'Cannot cancel an inter-shop transfer once it is IN_TRANSIT',
        );
      }
      if (row['status'] !== 'REQUESTED' && row['status'] !== 'APPROVED') {
        throw new ApiError(
          409,
          'INVALID_TRANSFER_TRANSITION',
          `Cannot cancel transfer in ${String(row['status'])} status`,
        );
      }

      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE inter_shop_transfers
         SET status = 'CANCELLED',
             cancel_reason = $2,
             cancelled_by_user_id = $3,
             cancelled_at = now(),
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [transferId, body.reason, session.userId],
      );
      const updated = updRes.rows[0]!;
      const lineRows = await fetchTransferLines(client, transferId);

      await appendAuditLog(client, {
        shopId: txShopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inter_shop_transfer',
        entityId: transferId,
        action: 'CANCEL',
        before: { status: row['status'] },
        after: { status: 'CANCELLED', cancel_reason: body.reason },
      });

      return formatTransferDto(updated, lineRows, shopNameMap);
    });

    ctx.events.publish(meta.from_shop_id, 'enterprise.transfer_updated', {
      transferId: transfer.id,
      status: transfer.status,
    });
    ctx.events.publish(meta.to_shop_id, 'enterprise.transfer_updated', {
      transferId: transfer.id,
      status: transfer.status,
    });

    return reply.send({ transfer });
  });
}
