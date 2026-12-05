import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AdjustInventoryBodySchema,
  CommitCycleCountBodySchema,
  CoreCustomerStatusSchema,
  CoreVendorStatusSchema,
  InventoryMovementDtoSchema,
  UpdatePoDeliveryBodySchema,
  UpsertInventoryItemBodySchema,
} from '@openmechanic/contracts';
import {
  assertTransitionCoreCustomerStatus,
  assertTransitionCoreVendorStatus,
  assertTransitionPurchaseOrder,
  assertTransitionRepairOrder,
  calculateCoreReturnCredit,
  calculateCycleCountVariance,
  calculateInventoryExtendedValueCents,
  calculateInvoiceBalance,
  calculateMarketplaceFeeCents,
  calculatePoPartsSubtotalCents,
  calculateWeightedMovingAverageCostCents,
  evaluatePoSlaStatus,
  expandCoreUnitsForLine,
  qtyToMicro,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { loadShopPricingContext, sha256Json, toBigInt, toSafeNumber } from '../financial-service.js';
import {
  insertInventoryMovement,
  lockInventoryItemsSorted,
  microToNumeric4,
  runStockMath,
  type DbInventoryItemRow,
} from '../inventory-service.js';

const CreateInventoryBodySchema = z.object({
  sku: z.string().trim().min(1),
  brand: z.string().trim().nullable().optional(),
  description: z.string().trim().min(1),
  bin_location: z.string().trim().nullable().optional(),
  qty_on_hand: z.number().finite().nonnegative().optional().default(0),
  reorder_point: z.number().finite().nonnegative().optional().default(0),
  avg_cost_cents: z.number().int().nonnegative().optional().default(0),
  default_retail_cents: z.number().int().nonnegative().optional().default(0),
  default_core_cents: z.number().int().nonnegative().optional().default(0),
  is_consumable_supply: z.boolean().optional().default(false),
});

const CreatePoBodySchema = z.object({
  vendor_id: z.string().uuid(),
  ro_id: z.string().uuid().nullable().optional(),
  expected_at: z.string().datetime({ offset: true }).nullable().optional(),
  lines: z
    .array(
      z.object({
        ro_line_item_id: z.string().uuid().nullable().optional(),
        sku: z.string().trim().min(1),
        brand: z.string().trim().nullable().optional(),
        description: z.string().trim().min(1),
        qty_ordered: z.number().finite().positive(),
        unit_cost_cents: z.number().int().nonnegative(),
        core_cost_cents: z.number().int().nonnegative().optional().default(0),
        bin_location: z.string().trim().nullable().optional(),
      }),
    )
    .min(1),
});

const ReceivePoLineItemSchema = z.object({
  po_line_id: z.string().uuid(),
  outcome: z.enum(['EXACT', 'SHORT_SHIP', 'BACKORDER', 'DAMAGED_RMA']),
  qty_received: z.number().finite().nonnegative(),
  bin_location: z.string().trim().nullable().optional(),
  rma_number: z.string().trim().nullable().optional(),
  rma_reason: z.string().trim().nullable().optional(),
  notes: z.string().trim().nullable().optional(),
});

const ReceivePoBodySchema = z
  .object({
    vendor_invoice_no: z.string().trim().nullable().optional(),
    items: z.array(ReceivePoLineItemSchema).min(1).optional(),
    lines: z.array(ReceivePoLineItemSchema).min(1).optional(),
  })
  .refine((v) => Boolean(v.items?.length || v.lines?.length), {
    message: 'items or lines array is required',
  });

const PatchCoreReturnBodySchema = z.object({
  customer_status: CoreCustomerStatusSchema.optional(),
  vendor_status: CoreVendorStatusSchema.optional(),
  vendor_credit_memo_no: z.string().trim().nullable().optional(),
  pickup_driver_name: z.string().trim().nullable().optional(),
  pickup_slip_media_key: z.string().trim().nullable().optional(),
  issue_customer_credit_memo: z.boolean().optional(),
});

export function registerPartsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/inventory', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      q?: string;
      bin?: string;
      low_stock?: string;
      is_low_stock?: string;
      is_tire?: string;
      limit?: string;
      offset?: string;
    };

    const limit = Math.min(200, Math.max(1, Number(query.limit ?? 100) || 100));
    const offset = Math.max(0, Number(query.offset ?? 0) || 0);

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];

      const q = query.q?.trim();
      if (q) {
        params.push(`%${q}%`);
        clauses.push(
          `(sku ILIKE $${params.length} OR description ILIKE $${params.length} OR COALESCE(brand, '') ILIKE $${params.length} OR COALESCE(tire_size, '') ILIKE $${params.length})`,
        );
      }
      if (query.bin?.trim()) {
        params.push(query.bin.trim());
        clauses.push(`bin_location = $${params.length}`);
      }
      if (query.low_stock === 'true' || query.is_low_stock === 'true') {
        clauses.push(`(qty_on_hand - qty_reserved) <= reorder_point`);
      }
      if (query.is_tire === 'true') {
        clauses.push(`is_tire = true`);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const invRes = await client.query<DbInventoryItemRow>(
        `SELECT * FROM inventory_items ${whereSql} ORDER BY sku ASC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      );
      const vendorsRes = await client.query(
        'SELECT id, shop_id, name, account_number, adapter_type, payment_terms, is_active FROM vendors WHERE is_active = true ORDER BY name ASC',
      );
      const binsRes = await client.query<{ bin_location: string }>(
        `SELECT DISTINCT bin_location FROM inventory_items WHERE bin_location IS NOT NULL AND trim(bin_location) <> '' ORDER BY bin_location ASC`,
      );
      const allSummaryRes = await client.query<{
        qty_on_hand: string;
        qty_reserved: string;
        reorder_point: string;
        avg_cost_cents: string;
      }>('SELECT qty_on_hand, qty_reserved, reorder_point, avg_cost_cents FROM inventory_items');

      let lowStockCount = 0;
      let totalValueCents = 0n;
      for (const r of allSummaryRes.rows) {
        const onHandMicro = qtyToMicro(r.qty_on_hand);
        const reservedMicro = qtyToMicro(r.qty_reserved);
        const reorderMicro = qtyToMicro(r.reorder_point);
        if (onHandMicro - reservedMicro <= reorderMicro) lowStockCount += 1;
        totalValueCents += calculateInventoryExtendedValueCents(onHandMicro, toBigInt(r.avg_cost_cents));
      }

      return {
        inventory_items: invRes.rows,
        vendors: vendorsRes.rows,
        bins: binsRes.rows.map((b) => b.bin_location),
        summary: {
          total_skus: allSummaryRes.rows.length,
          low_stock_count: lowStockCount,
          total_inventory_value_cents: toSafeNumber(totalValueCents),
        },
      };
    });

    const mappedItems = data.inventory_items.map((item) => {
      const onHandMicro = qtyToMicro(item.qty_on_hand);
      const reservedMicro = qtyToMicro(item.qty_reserved);
      const availableMicro = onHandMicro - reservedMicro;
      const reorderMicro = qtyToMicro(item.reorder_point);
      const avgCost = toBigInt(item.avg_cost_cents);
      return {
        ...item,
        qty_on_hand: Number(item.qty_on_hand),
        qty_reserved: Number(item.qty_reserved),
        qty_available: Number(availableMicro) / 10_000,
        reorder_point: Number(item.reorder_point),
        avg_cost_cents: toSafeNumber(item.avg_cost_cents),
        default_retail_cents: toSafeNumber(item.default_retail_cents),
        default_core_cents: toSafeNumber(item.default_core_cents),
        extended_cost_cents: toSafeNumber(calculateInventoryExtendedValueCents(onHandMicro, avgCost)),
        is_low_stock: availableMicro <= reorderMicro,
        last_counted_at: item.last_counted_at ? new Date(item.last_counted_at).toISOString() : null,
      };
    });

    return reply.send({
      items: mappedItems,
      inventory_items: mappedItems,
      vendors: data.vendors,
      bins: data.bins,
      summary: data.summary,
    });
  });

  app.get('/v1/vendors', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const vendors = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        'SELECT id, shop_id, name, account_number, adapter_type, payment_terms, is_active FROM vendors WHERE is_active = true ORDER BY name ASC',
      );
      return res.rows;
    });
    return reply.send({ vendors });
  });

  app.post('/v1/inventory', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.inventory_manage');
    const body = UpsertInventoryItemBodySchema.parse(request.body ?? {});

    const item = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<DbInventoryItemRow>(
        'SELECT * FROM inventory_items WHERE shop_id = $1 AND sku = $2 FOR UPDATE',
        [session.shopId, body.sku],
      );
      const existing = existingRes.rows[0];
      const nextOnHandMicro = qtyToMicro(body.qty_on_hand);
      const existingReservedMicro = existing ? qtyToMicro(existing.qty_reserved) : 0n;
      if (nextOnHandMicro < existingReservedMicro) {
        throw new ApiError(
          409,
          'INSUFFICIENT_STOCK',
          `Cannot set qty_on_hand (${body.qty_on_hand}) below reserved qty (${Number(existingReservedMicro) / 10_000})`,
        );
      }

      const res = await client.query<DbInventoryItemRow>(
        `INSERT INTO inventory_items (
           shop_id, sku, brand, description, bin_location, qty_on_hand, reorder_point,
           avg_cost_cents, default_retail_cents, default_core_cents, is_consumable_supply,
           category, part_condition, tire_size, is_tire, preferred_vendor_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (shop_id, sku) DO UPDATE SET
           brand = EXCLUDED.brand,
           description = EXCLUDED.description,
           bin_location = COALESCE(EXCLUDED.bin_location, inventory_items.bin_location),
           qty_on_hand = EXCLUDED.qty_on_hand,
           reorder_point = EXCLUDED.reorder_point,
           avg_cost_cents = EXCLUDED.avg_cost_cents,
           default_retail_cents = EXCLUDED.default_retail_cents,
           default_core_cents = EXCLUDED.default_core_cents,
           is_consumable_supply = EXCLUDED.is_consumable_supply,
           category = EXCLUDED.category,
           part_condition = EXCLUDED.part_condition,
           tire_size = COALESCE(EXCLUDED.tire_size, inventory_items.tire_size),
           is_tire = EXCLUDED.is_tire,
           preferred_vendor_id = COALESCE(EXCLUDED.preferred_vendor_id, inventory_items.preferred_vendor_id),
           updated_at = now()
         RETURNING *`,
        [
          session.shopId,
          body.sku,
          body.brand ?? null,
          body.description,
          body.bin_location ?? null,
          body.qty_on_hand.toFixed(4),
          body.reorder_point.toFixed(4),
          body.avg_cost_cents,
          body.default_retail_cents,
          body.default_core_cents,
          body.is_consumable_supply,
          body.category,
          body.part_condition,
          body.tire_size ?? null,
          body.is_tire || body.category === 'TIRE',
          body.preferred_vendor_id ?? null,
        ],
      );
      const saved = res.rows[0]!;
      const prevOnHandMicro = existing ? qtyToMicro(existing.qty_on_hand) : 0n;
      const deltaMicro = nextOnHandMicro - prevOnHandMicro;
      if (!existing || deltaMicro !== 0n) {
        const avgCost = toBigInt(saved.avg_cost_cents);
        const absVal = calculateInventoryExtendedValueCents(
          deltaMicro < 0n ? -deltaMicro : deltaMicro,
          avgCost,
        );
        await insertInventoryMovement(client, {
          shopId: session.shopId,
          inventoryItemId: saved.id,
          movementType: existing ? 'ADJUSTMENT' : 'OPENING_BALANCE',
          qtyDeltaMicro: deltaMicro,
          qtyAfterMicro: nextOnHandMicro,
          reservedAfterMicro: qtyToMicro(saved.qty_reserved),
          unitCostCents: avgCost,
          valueDeltaCents: deltaMicro < 0n ? -absVal : absVal,
          binLocation: saved.bin_location,
          reason: body.reason ?? (existing ? 'Stock SKU updated' : 'Initial opening balance'),
          createdByUserId: session.userId,
        });
      }
      return saved;
    });

    ctx.events.publish(session.shopId, 'inventory.updated', { itemId: item.id });
    return reply.code(201).send({
      inventory_item: {
        ...item,
        qty_on_hand: Number(item.qty_on_hand),
        qty_reserved: Number(item.qty_reserved),
        qty_available: Number(qtyToMicro(item.qty_on_hand) - qtyToMicro(item.qty_reserved)) / 10_000,
        reorder_point: Number(item.reorder_point),
        avg_cost_cents: toSafeNumber(item.avg_cost_cents),
        default_retail_cents: toSafeNumber(item.default_retail_cents),
        default_core_cents: toSafeNumber(item.default_core_cents),
      },
    });
  });

  app.post('/v1/inventory/:id/adjust', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.inventory_manage');
    const { id } = request.params as { id: string };
    const body = AdjustInventoryBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const locked = await lockInventoryItemsSorted(client, [id]);
      const item = locked.get(id);
      if (!item) {
        throw new ApiError(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found');
      }

      const prevOnHandMicro = qtyToMicro(item.qty_on_hand);
      const reservedMicro = qtyToMicro(item.qty_reserved);
      const deltaMicro =
        body.qty_delta >= 0 ? qtyToMicro(body.qty_delta) : -qtyToMicro(Math.abs(body.qty_delta));
      const nextOnHandMicro = prevOnHandMicro + deltaMicro;

      if (nextOnHandMicro < 0n || nextOnHandMicro < reservedMicro) {
        throw new ApiError(
          409,
          'INSUFFICIENT_STOCK',
          `Adjustment leaves on-hand (${microToNumeric4(nextOnHandMicro)}) below reserved (${microToNumeric4(reservedMicro)})`,
        );
      }

      const unitCost =
        body.unit_cost_cents !== undefined ? BigInt(body.unit_cost_cents) : toBigInt(item.avg_cost_cents);
      const upd = await client.query<DbInventoryItemRow>(
        `UPDATE inventory_items
         SET qty_on_hand = $1,
             bin_location = COALESCE($2, bin_location),
             avg_cost_cents = COALESCE($3, avg_cost_cents),
             updated_at = now()
         WHERE id = $4
         RETURNING *`,
        [
          microToNumeric4(nextOnHandMicro),
          body.bin_location ?? null,
          body.unit_cost_cents !== undefined ? body.unit_cost_cents : null,
          id,
        ],
      );
      const updated = upd.rows[0]!;
      const absVal = calculateInventoryExtendedValueCents(
        deltaMicro < 0n ? -deltaMicro : deltaMicro,
        unitCost,
      );
      const mov = await insertInventoryMovement(client, {
        shopId: session.shopId,
        inventoryItemId: id,
        movementType: 'ADJUSTMENT',
        qtyDeltaMicro: deltaMicro,
        qtyAfterMicro: nextOnHandMicro,
        reservedAfterMicro: reservedMicro,
        unitCostCents: unitCost,
        valueDeltaCents: deltaMicro < 0n ? -absVal : absVal,
        binLocation: updated.bin_location,
        reason: body.reason,
        createdByUserId: session.userId,
      });

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inventory_item',
        entityId: id,
        action: 'ADJUST_INVENTORY',
        before: { qty_on_hand: item.qty_on_hand },
        after: { qty_on_hand: updated.qty_on_hand, reason: body.reason },
        ipAddress: request.ip,
      });

      return {
        inventory_item: {
          ...updated,
          qty_on_hand: Number(updated.qty_on_hand),
          qty_reserved: Number(updated.qty_reserved),
          qty_available: Number(nextOnHandMicro - reservedMicro) / 10_000,
          reorder_point: Number(updated.reorder_point),
          avg_cost_cents: toSafeNumber(updated.avg_cost_cents),
          default_retail_cents: toSafeNumber(updated.default_retail_cents),
          default_core_cents: toSafeNumber(updated.default_core_cents),
        },
        movement: InventoryMovementDtoSchema.parse({
          ...mov,
          qty_delta: String(mov.qty_delta),
          qty_after: String(mov.qty_after),
          reserved_after: String(mov.reserved_after),
          unit_cost_cents: toSafeNumber(mov.unit_cost_cents as string),
          value_delta_cents: toSafeNumber(mov.value_delta_cents as string),
          created_at: new Date(String(mov.created_at)).toISOString(),
        }),
      };
    });

    ctx.events.publish(session.shopId, 'inventory.updated', { itemId: id });
    return reply.send(out);
  });

  app.post('/v1/inventory/cycle-counts', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.inventory_manage');
    const body = CommitCycleCountBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const locked = await lockInventoryItemsSorted(
        client,
        body.counts.map((c) => c.inventory_item_id),
      );

      let totalVarianceValueCents = 0n;
      let totalShrinkageCents = 0n;
      const results: Array<Record<string, unknown>> = [];

      for (const line of body.counts) {
        const item = locked.get(line.inventory_item_id);
        if (!item) {
          throw new ApiError(
            404,
            'INVENTORY_ITEM_NOT_FOUND',
            `Inventory item ${line.inventory_item_id} not found`,
          );
        }

        const systemOnHandMicro = qtyToMicro(item.qty_on_hand);
        const reservedMicro = qtyToMicro(item.qty_reserved);
        const countedMicro = qtyToMicro(line.counted_qty);
        const avgCostCents = toBigInt(item.avg_cost_cents);

        const variance = runStockMath(() =>
          calculateCycleCountVariance({
            systemQtyOnHandMicro: systemOnHandMicro,
            qtyReservedMicro: reservedMicro,
            countedQtyMicro: countedMicro,
            avgCostCents,
          }),
        );
        if (variance.violatesReserved) {
          throw new ApiError(
            409,
            'INSUFFICIENT_STOCK',
            `Cycle count (${line.counted_qty}) for ${item.sku} is below active reserved qty (${Number(reservedMicro) / 10_000})`,
          );
        }

        await client.query(
          `UPDATE inventory_items
           SET qty_on_hand = $1,
               last_counted_at = now(),
               updated_at = now()
           WHERE id = $2`,
          [microToNumeric4(countedMicro), item.id],
        );

        await insertInventoryMovement(client, {
          shopId: session.shopId,
          inventoryItemId: item.id,
          movementType: 'CYCLE_COUNT',
          qtyDeltaMicro: variance.varianceMicro,
          qtyAfterMicro: countedMicro,
          reservedAfterMicro: reservedMicro,
          unitCostCents: avgCostCents,
          valueDeltaCents: variance.varianceValueCents,
          binLocation: item.bin_location,
          reason: line.notes ?? body.reason ?? 'Physical cycle count reconciliation',
          createdByUserId: session.userId,
        });

        totalVarianceValueCents += variance.varianceValueCents;
        totalShrinkageCents += variance.shrinkageCents;

        results.push({
          inventory_item_id: item.id,
          sku: item.sku,
          previous_qty_on_hand: Number(item.qty_on_hand),
          counted_qty: line.counted_qty,
          variance_qty: Number(variance.varianceMicro) / 10_000,
          variance_value_cents: toSafeNumber(variance.varianceValueCents),
          shrinkage_cents: toSafeNumber(variance.shrinkageCents),
          is_shrinkage: variance.isShrinkage,
        });
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inventory_cycle_count',
        entityId: session.shopId,
        action: 'COMMIT_CYCLE_COUNT',
        after: {
          count_lines: results.length,
          total_variance_value_cents: toSafeNumber(totalVarianceValueCents),
          total_shrinkage_cents: toSafeNumber(totalShrinkageCents),
        },
        ipAddress: request.ip,
      });

      return {
        results,
        total_variance_value_cents: toSafeNumber(totalVarianceValueCents),
        total_shrinkage_cents: toSafeNumber(totalShrinkageCents),
      };
    });

    ctx.events.publish(session.shopId, 'inventory.updated', { kind: 'cycle_count' });
    return reply.send(out);
  });

  app.get('/v1/inventory/movements', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      inventory_item_id?: string;
      ro_id?: string;
      movement_type?: string;
      limit?: string;
    };
    const limit = Math.min(200, Math.max(1, Number(query.limit ?? 100) || 100));

    const movements = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];

      if (query.inventory_item_id?.trim()) {
        params.push(query.inventory_item_id.trim());
        clauses.push(`im.inventory_item_id = $${params.length}`);
      }
      if (query.ro_id?.trim()) {
        params.push(query.ro_id.trim());
        clauses.push(`im.ro_id = $${params.length}`);
      }
      if (query.movement_type?.trim()) {
        params.push(query.movement_type.trim());
        clauses.push(`im.movement_type = $${params.length}`);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await client.query(
        `SELECT im.*, ii.sku, ii.description
         FROM inventory_movements im
         JOIN inventory_items ii ON ii.id = im.inventory_item_id
         ${whereSql}
         ORDER BY im.created_at DESC
         LIMIT $${params.length + 1}`,
        [...params, limit],
      );
      return res.rows.map((m) =>
        InventoryMovementDtoSchema.parse({
          ...m,
          qty_delta: String(m.qty_delta),
          qty_after: String(m.qty_after),
          reserved_after: String(m.reserved_after),
          unit_cost_cents: toSafeNumber(m.unit_cost_cents),
          value_delta_cents: toSafeNumber(m.value_delta_cents),
          created_at: new Date(String(m.created_at)).toISOString(),
        }),
      );
    });

    return reply.send({ movements });
  });

  app.get('/v1/purchase-orders', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const purchaseOrders = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const posRes = await client.query(
        `SELECT po.*, v.name AS vendor_name, ro.ro_number,
                sb.branch_name, sb.branch_code
         FROM purchase_orders po
         JOIN vendors v ON v.id = po.vendor_id
         LEFT JOIN supplier_branches sb ON sb.id = po.supplier_branch_id
         LEFT JOIN repair_orders ro ON ro.id = po.ro_id
         ORDER BY po.created_at DESC
         LIMIT 100`,
      );
      const linesRes = await client.query('SELECT * FROM po_lines ORDER BY id ASC');
      const linesByPo = new Map<string, Array<Record<string, unknown>>>();
      const backorderedByPo = new Set<string>();
      for (const l of linesRes.rows) {
        if (l.status === 'BACKORDERED') {
          backorderedByPo.add(l.po_id as string);
        }
        const list = linesByPo.get(l.po_id as string) ?? [];
        list.push({
          ...l,
          qty_ordered: Number(l.qty_ordered),
          qty_received: Number(l.qty_received),
          qty_returned: Number(l.qty_returned),
          unit_cost_cents: toSafeNumber(l.unit_cost_cents),
          core_cost_cents: toSafeNumber(l.core_cost_cents),
        });
        linesByPo.set(l.po_id as string, list);
      }

      const now = new Date();
      return posRes.rows.map((po) => {
        const slaEval = evaluatePoSlaStatus({
          status: po.status as string,
          promisedEtaAt: po.promised_eta_at ? new Date(po.promised_eta_at as string) : null,
          deliveredAt: po.delivered_at ? new Date(po.delivered_at as string) : null,
          hasBackorderedLine: backorderedByPo.has(po.id as string),
          now,
        });
        return {
          ...po,
          estimated_marketplace_fee_cents: toSafeNumber(po.estimated_marketplace_fee_cents),
          effective_sla_status: slaEval.effective,
          late_minutes: slaEval.lateMinutes,
          lines: linesByPo.get(po.id as string) ?? [],
        };
      });
    });

    return reply.send({ purchase_orders: purchaseOrders });
  });

  app.post('/v1/purchase-orders', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.po_order_receive');
    const body = CreatePoBodySchema.parse(request.body);

    const created = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const vendorRes = await client.query('SELECT id, name FROM vendors WHERE id = $1', [
        body.vendor_id,
      ]);
      if (!vendorRes.rows[0]) {
        throw new ApiError(404, 'VENDOR_NOT_FOUND', 'Vendor not found in active shop');
      }

      const poNumber = `PO-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 4).toUpperCase()}`;
      const draftIdemKey = `draft:${randomUUID()}`;

      const poRes = await client.query(
        `INSERT INTO purchase_orders (
           shop_id, po_number, ro_id, vendor_id, idempotency_key, status, expected_at
         ) VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6)
         RETURNING *`,
        [
          session.shopId,
          poNumber,
          body.ro_id ?? null,
          body.vendor_id,
          draftIdemKey,
          body.expected_at ?? null,
        ],
      );
      const po = poRes.rows[0]!;

      const lines = [];
      for (const line of body.lines) {
        const lineRes = await client.query(
          `INSERT INTO po_lines (
             shop_id, po_id, ro_line_item_id, sku, brand, description,
             qty_ordered, unit_cost_cents, core_cost_cents, bin_location
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *`,
          [
            session.shopId,
            po.id,
            line.ro_line_item_id ?? null,
            line.sku,
            line.brand ?? null,
            line.description,
            line.qty_ordered.toFixed(4),
            line.unit_cost_cents,
            line.core_cost_cents,
            line.bin_location ?? null,
          ],
        );
        const insertedLine = lineRes.rows[0]!;
        if (line.ro_line_item_id) {
          await client.query(
            'UPDATE line_items SET po_line_id = $1 WHERE id = $2',
            [insertedLine.id, line.ro_line_item_id],
          );
        }
        lines.push({
          ...insertedLine,
          qty_ordered: Number(insertedLine.qty_ordered),
          qty_received: Number(insertedLine.qty_received),
          qty_returned: Number(insertedLine.qty_returned),
          unit_cost_cents: toSafeNumber(insertedLine.unit_cost_cents),
          core_cost_cents: toSafeNumber(insertedLine.core_cost_cents),
        });
      }

      return {
        ...po,
        vendor_name: vendorRes.rows[0].name,
        lines,
      };
    });

    return reply.code(201).send({ purchase_order: created, lines: created.lines });
  });

  app.post('/v1/purchase-orders/:id/submit', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.po_order_receive');
    const { id } = request.params as { id: string };
    const headerKey = request.headers['idempotency-key'];
    const bodyObj = (request.body ?? {}) as { idempotency_key?: string };
    const idempotencyKey =
      (typeof headerKey === 'string' && headerKey.trim()) ||
      bodyObj.idempotency_key?.trim() ||
      '';

    if (!idempotencyKey) {
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header is mandatory on PO submission',
      );
    }

    const requestHash = sha256Json({ poId: id });

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingIdem = await client.query<{
        request_hash: string;
        response_status: number;
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT request_hash, response_status, response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'PO_SUBMIT' AND idempotency_key = $2`,
        [session.shopId, idempotencyKey],
      );

      if (existingIdem.rows[0]) {
        if (existingIdem.rows[0].request_hash !== requestHash) {
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used for a different PO request',
          );
        }
        return {
          status: existingIdem.rows[0].response_status,
          payload: existingIdem.rows[0].response_jsonb,
          replayed: true,
        };
      }

      const poRes = await client.query('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const po = poRes.rows[0];
      if (!po) throw new ApiError(404, 'PO_NOT_FOUND', 'Purchase order not found');

      assertTransitionPurchaseOrder(po.status, 'SUBMITTED');

      const vendorOrderId = `VND-${po.po_number}-${randomUUID().slice(0, 6).toUpperCase()}`;
      const updatedPo = await client.query(
        `UPDATE purchase_orders
         SET status = 'SUBMITTED',
             idempotency_key = $1,
             vendor_order_id = $2,
             ordered_at = now(),
             version = version + 1,
             updated_at = now()
         WHERE id = $3
         RETURNING *`,
        [idempotencyKey, vendorOrderId, id],
      );

      const linesRes = await client.query('SELECT * FROM po_lines WHERE po_id = $1', [id]);
      const responsePayload = {
        purchase_order: {
          ...updatedPo.rows[0]!,
          lines: linesRes.rows.map((l) => ({
            ...l,
            qty_ordered: Number(l.qty_ordered),
            qty_received: Number(l.qty_received),
            qty_returned: Number(l.qty_returned),
            unit_cost_cents: toSafeNumber(l.unit_cost_cents),
            core_cost_cents: toSafeNumber(l.core_cost_cents),
          })),
        },
        idempotent_replay: false,
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'PO_SUBMIT', $2, $3, 200, $4::jsonb)`,
        [session.shopId, idempotencyKey, requestHash, JSON.stringify(responsePayload)],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'purchase_order',
        entityId: id,
        action: 'SUBMIT_PO',
        after: { vendor_order_id: vendorOrderId, idempotency_key: idempotencyKey },
        ipAddress: request.ip,
      });

      return { status: 200, payload: responsePayload, replayed: false };
    });

    if (!result.replayed) {
      ctx.events.publish(session.shopId, 'po.submitted', { poId: id });
    }

    return reply.code(result.status).send({
      ...result.payload,
      idempotent_replay: result.replayed,
    });
  });

  app.post('/v1/purchase-orders/:id/receive', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.po_order_receive');
    const { id } = request.params as { id: string };
    const body = ReceivePoBodySchema.parse(request.body);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const poRes = await client.query('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const po = poRes.rows[0];
      if (!po) throw new ApiError(404, 'PO_NOT_FOUND', 'Purchase order not found');

      if (po.status === 'DRAFT' || po.status === 'CANCELLED' || po.status === 'BILLED') {
        throw new ApiError(422, 'PO_INVALID_STATE', `Cannot receive PO in status ${po.status}`);
      }

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const createdCores: Array<Record<string, unknown>> = [];
      const createdRmas: Array<Record<string, unknown>> = [];

      for (const item of body.items ?? body.lines ?? []) {
        const lineRes = await client.query(
          'SELECT * FROM po_lines WHERE id = $1 AND po_id = $2 FOR UPDATE',
          [item.po_line_id, id],
        );
        const line = lineRes.rows[0];
        if (!line) {
          throw new ApiError(404, 'PO_LINE_NOT_FOUND', `PO line ${item.po_line_id} not found`);
        }

        const ordered = Number(line.qty_ordered);
        const prevReceived = Number(line.qty_received);
        const totalReceived = prevReceived + item.qty_received;

        if (item.outcome === 'EXACT') {
          await client.query(
            `UPDATE po_lines
             SET qty_received = $1, status = 'RECEIVED', received_at = now(),
                 bin_location = COALESCE($2, bin_location)
             WHERE id = $3`,
            [totalReceived.toFixed(4), item.bin_location ?? null, line.id],
          );
        } else if (item.outcome === 'SHORT_SHIP') {
          const nextStatus = totalReceived >= ordered ? 'RECEIVED' : 'OPEN';
          await client.query(
            `UPDATE po_lines
             SET qty_received = $1, status = $2,
                 received_at = CASE WHEN $3 THEN now() ELSE received_at END,
                 bin_location = COALESCE($4, bin_location)
             WHERE id = $5`,
            [
              totalReceived.toFixed(4),
              nextStatus,
              nextStatus === 'RECEIVED',
              item.bin_location ?? null,
              line.id,
            ],
          );
        } else if (item.outcome === 'BACKORDER') {
          const remaining = Math.max(0, ordered - totalReceived);
          const nextStatus = totalReceived > 0 ? 'RECEIVED' : 'BACKORDERED';
          await client.query(
            `UPDATE po_lines
             SET qty_received = $1,
                 status = $2,
                 received_at = CASE WHEN $3 THEN now() ELSE received_at END,
                 bin_location = COALESCE($4, bin_location)
             WHERE id = $5`,
            [
              totalReceived.toFixed(4),
              nextStatus,
              totalReceived > 0,
              item.bin_location ?? null,
              line.id,
            ],
          );

          if (remaining > 0 && totalReceived > 0) {
            await client.query(
              `INSERT INTO po_lines (
                 shop_id, po_id, ro_line_item_id, sku, brand, description,
                 qty_ordered, unit_cost_cents, core_cost_cents, status, bin_location
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'BACKORDERED', $10)`,
              [
                session.shopId,
                id,
                line.ro_line_item_id,
                line.sku,
                line.brand,
                `${line.description} (Backorder Split)`,
                remaining.toFixed(4),
                line.unit_cost_cents,
                line.core_cost_cents,
                item.bin_location ?? line.bin_location,
              ],
            );
          }
        } else if (item.outcome === 'DAMAGED_RMA') {
          const damagedQty = Math.max(0, ordered - totalReceived);
          await client.query(
            `UPDATE po_lines
             SET qty_received = $1,
                 qty_returned = qty_returned + $2,
                 status = $3,
                 received_at = CASE WHEN $4 THEN COALESCE(received_at, now()) ELSE received_at END,
                 bin_location = COALESCE($5, bin_location)
             WHERE id = $6`,
            [
              totalReceived.toFixed(4),
              damagedQty.toFixed(4),
              totalReceived > 0 ? 'RECEIVED' : 'RETURNED',
              totalReceived > 0,
              item.bin_location ?? null,
              line.id,
            ],
          );
          if (po.ro_id && damagedQty > 0) {
            const rmaRes = await client.query(
              `INSERT INTO warranty_rma_claims (
                 shop_id, original_ro_id, original_po_line_id, vendor_id,
                 claim_type, rma_number, part_credit_cents, status
               ) VALUES ($1, $2, $3, $4, 'DEFECTIVE_RMA', $5, $6, 'RMA_ISSUED')
               RETURNING *`,
              [
                session.shopId,
                po.ro_id,
                line.id,
                po.vendor_id,
                item.rma_number ?? `RMA-${randomUUID().slice(0, 6).toUpperCase()}`,
                Number(line.unit_cost_cents) * Math.max(1, Math.round(damagedQty)),
              ],
            );
            createdRmas.push(rmaRes.rows[0]!);
          }
        }

        // Update stock inventory with weighted moving-average BigInt cost + ledger movement
        if (!line.ro_line_item_id && item.qty_received > 0) {
          const existingInvRes = await client.query<DbInventoryItemRow>(
            `SELECT * FROM inventory_items WHERE shop_id = $1 AND sku = $2 FOR UPDATE`,
            [session.shopId, line.sku],
          );
          const existingInv = existingInvRes.rows[0];
          const recvQtyMicro = qtyToMicro(item.qty_received);
          const recvUnitCost = toBigInt(line.unit_cost_cents);
          const nextAvgCost = existingInv
            ? calculateWeightedMovingAverageCostCents({
                existingQtyMicro: qtyToMicro(existingInv.qty_on_hand),
                existingAvgCostCents: toBigInt(existingInv.avg_cost_cents),
                receivedQtyMicro: recvQtyMicro,
                receivedUnitCostCents: recvUnitCost,
              })
            : recvUnitCost;

          const invUpsertRes = await client.query<DbInventoryItemRow>(
            `INSERT INTO inventory_items (
               shop_id, sku, brand, description, bin_location, qty_on_hand, avg_cost_cents,
               preferred_vendor_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (shop_id, sku) DO UPDATE SET
               qty_on_hand = inventory_items.qty_on_hand + EXCLUDED.qty_on_hand,
               bin_location = COALESCE(EXCLUDED.bin_location, inventory_items.bin_location),
               avg_cost_cents = $7,
               preferred_vendor_id = COALESCE(inventory_items.preferred_vendor_id, EXCLUDED.preferred_vendor_id),
               updated_at = now()
             RETURNING *`,
            [
              session.shopId,
              line.sku,
              line.brand,
              line.description,
              item.bin_location ?? line.bin_location ?? null,
              microToNumeric4(recvQtyMicro),
              nextAvgCost.toString(),
              po.vendor_id,
            ],
          );
          const savedInv = invUpsertRes.rows[0]!;
          await insertInventoryMovement(client, {
            shopId: session.shopId,
            inventoryItemId: savedInv.id,
            poId: id,
            movementType: 'RECEIVE_PO',
            qtyDeltaMicro: recvQtyMicro,
            qtyAfterMicro: qtyToMicro(savedInv.qty_on_hand),
            reservedAfterMicro: qtyToMicro(savedInv.qty_reserved),
            unitCostCents: recvUnitCost,
            valueDeltaCents: calculateInventoryExtendedValueCents(recvQtyMicro, recvUnitCost),
            binLocation: savedInv.bin_location,
            reason: `Received PO ${po.po_number}`,
            createdByUserId: session.userId,
          });
        }

        // Auto-generate 1 core_returns row per unit (unit_index = 1..qty) when core_cost > 0 or customer core_price > 0
        if (item.qty_received > 0 && item.outcome !== 'DAMAGED_RMA' && po.ro_id && line.ro_line_item_id) {
          const roLiRes = await client.query<{
            id: string;
            qty: string;
            core_price_cents: string;
            core_cost_cents: string;
          }>('SELECT id, qty, core_price_cents, core_cost_cents FROM line_items WHERE id = $1', [
            line.ro_line_item_id,
          ]);
          const roLi = roLiRes.rows[0];
          const unitVendorCore = toBigInt(line.core_cost_cents);
          const unitCustomerCore = roLi ? toBigInt(roLi.core_price_cents) : unitVendorCore;

          if (unitVendorCore > 0n || unitCustomerCore > 0n) {
            const unitQty = Math.max(1, Math.round(Number(roLi?.qty ?? item.qty_received)));
            const coreUnits = expandCoreUnitsForLine({
              roLineItemId: line.ro_line_item_id as string,
              qty: unitQty,
              unitCustomerCoreCents: unitCustomerCore,
              unitVendorCoreCents: unitVendorCore,
              coreTaxable: pricingCtx.taxProfile.coreTaxable,
              combinedRatePpm: pricingCtx.taxProfile.combinedRatePpm,
            });

            for (const cu of coreUnits) {
              const coreIns = await client.query(
                `INSERT INTO core_returns (
                   shop_id, ro_id, ro_line_item_id, po_line_id, unit_index,
                   vendor_id, part_sku, description, customer_core_cents,
                   customer_core_tax_cents, vendor_core_cents, customer_status, vendor_status
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'IN_CORE_BIN')
                 ON CONFLICT (ro_line_item_id, unit_index) DO UPDATE SET
                   po_line_id = EXCLUDED.po_line_id
                 RETURNING *`,
                [
                  session.shopId,
                  po.ro_id,
                  cu.roLineItemId,
                  line.id,
                  cu.unitIndex,
                  po.vendor_id,
                  line.sku,
                  line.description,
                  cu.customerCoreCents.toString(),
                  cu.customerCoreTaxCents.toString(),
                  cu.vendorCoreCents.toString(),
                  cu.customerStatus,
                ],
              );
              createdCores.push(coreIns.rows[0]!);
            }
          }
        }
      }

      const allLinesRes = await client.query('SELECT * FROM po_lines WHERE po_id = $1', [id]);
      const allResolved = allLinesRes.rows.every(
        (l) => l.status === 'RECEIVED' || l.status === 'RETURNED' || l.status === 'CANCELLED',
      );
      const nextPoStatus = allResolved ? 'RECEIVED' : 'PARTIALLY_RECEIVED';

      assertTransitionPurchaseOrder(po.status, nextPoStatus);

      const hasBackorderedLine = allLinesRes.rows.some((l) => l.status === 'BACKORDERED');
      const deliveredAt =
        po.delivered_at
          ? new Date(po.delivered_at as string)
          : nextPoStatus === 'RECEIVED'
            ? new Date()
            : null;
      const promisedEtaAt = po.promised_eta_at ? new Date(po.promised_eta_at as string) : null;
      const slaEval = evaluatePoSlaStatus({
        status: nextPoStatus,
        promisedEtaAt,
        deliveredAt,
        hasBackorderedLine,
      });

      const netPartsSubtotalCents = calculatePoPartsSubtotalCents(
        allLinesRes.rows.map((l) => {
          const cancelled = l.status === 'CANCELLED';
          const netQty =
            l.status === 'RECEIVED' || l.status === 'RETURNED'
              ? Math.max(
                  0,
                  Math.min(Number(l.qty_received), Number(l.qty_ordered) - Number(l.qty_returned)),
                )
              : l.status === 'BACKORDERED'
                ? 0
                : Math.max(0, Number(l.qty_ordered) - Number(l.qty_returned));
          return {
            qtyMicro: qtyToMicro(netQty),
            unitCostCents: toBigInt(l.unit_cost_cents),
            cancelled,
          };
        }),
      );
      const nextEstimatedFeeCents = calculateMarketplaceFeeCents({
        partsSubtotalCents: netPartsSubtotalCents,
        commissionBps: Number(po.marketplace_commission_bps ?? 0),
        cancelled: false,
      });

      const updatedPo = await client.query(
        `UPDATE purchase_orders
         SET status = $1,
             vendor_invoice_no = COALESCE($2, vendor_invoice_no),
             delivered_at = COALESCE(delivered_at, $3),
             sla_status = $4,
             estimated_marketplace_fee_cents = $5,
             version = version + 1,
             updated_at = now()
         WHERE id = $6
         RETURNING *`,
        [
          nextPoStatus,
          body.vendor_invoice_no ?? null,
          nextPoStatus === 'RECEIVED' ? (deliveredAt?.toISOString() ?? null) : null,
          slaEval.stored,
          nextEstimatedFeeCents.toString(),
          id,
        ],
      );

      // If PO belongs to an RO in WAITING_PARTS and all POs for that RO are now received, transition RO -> IN_BAY
      if (po.ro_id && nextPoStatus === 'RECEIVED') {
        const roRes = await client.query<{ lane_status: string }>(
          'SELECT lane_status FROM repair_orders WHERE id = $1 FOR UPDATE',
          [po.ro_id],
        );
        if (roRes.rows[0]?.lane_status === 'WAITING_PARTS') {
          const openPoRes = await client.query<{ cnt: string }>(
            `SELECT count(*) AS cnt FROM purchase_orders
             WHERE ro_id = $1 AND status NOT IN ('RECEIVED', 'BILLED', 'CANCELLED')`,
            [po.ro_id],
          );
          if (Number(openPoRes.rows[0]?.cnt ?? '0') === 0) {
            assertTransitionRepairOrder('WAITING_PARTS', 'IN_BAY');
            await client.query(
              `UPDATE repair_orders SET lane_status = 'IN_BAY', version = version + 1, updated_at = now() WHERE id = $1`,
              [po.ro_id],
            );
          }
        }
      }

      const mappedLines = allLinesRes.rows.map((l) => ({
        ...l,
        qty_ordered: Number(l.qty_ordered),
        qty_received: Number(l.qty_received),
        qty_returned: Number(l.qty_returned),
        unit_cost_cents: toSafeNumber(l.unit_cost_cents),
        core_cost_cents: toSafeNumber(l.core_cost_cents),
      }));
      return {
        purchase_order: {
          ...updatedPo.rows[0]!,
          estimated_marketplace_fee_cents: toSafeNumber(
            updatedPo.rows[0]!.estimated_marketplace_fee_cents,
          ),
          effective_sla_status: slaEval.effective,
          late_minutes: slaEval.lateMinutes,
          lines: mappedLines,
        },
        lines: mappedLines,
        core_returns_created: createdCores,
        rma_claims_created: createdRmas,
        roId: po.ro_id as string | null,
      };
    });

    ctx.events.publish(session.shopId, 'po.parts_received', {
      poId: id,
      roId: out.roId,
    });

    return reply.send(out);
  });

  app.get('/v1/core-returns', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const unified = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const legacyRes = await client.query(
        `SELECT cr.*, ro.ro_number, v.name AS vendor_name
         FROM core_returns cr
         JOIN repair_orders ro ON ro.id = cr.ro_id
         LEFT JOIN vendors v ON v.id = cr.vendor_id
         ORDER BY cr.created_at DESC
         LIMIT 200`,
      );
      const pcrRes = await client.query(
        `SELECT pcr.*, ro.ro_number, v.name AS vendor_name
         FROM parts_core_returns pcr
         LEFT JOIN repair_orders ro ON ro.id = pcr.ro_id
         LEFT JOIN vendors v ON v.id = pcr.vendor_id
         ORDER BY pcr.return_deadline_date ASC, pcr.created_at DESC
         LIMIT 200`,
      );

      const seenLineIds = new Set(
        legacyRes.rows
          .map((c) => c['ro_line_item_id'])
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      );

      const mappedLegacy = legacyRes.rows.map((c) => ({
        ...c,
        source: 'core_returns' as const,
        customer_core_cents: toSafeNumber(c.customer_core_cents),
        customer_core_tax_cents: toSafeNumber(c.customer_core_tax_cents),
        vendor_core_cents: toSafeNumber(c.vendor_core_cents),
      }));

      const mapPcrStatusToVendor = (status: string): string => {
        if (status === 'OPEN') return 'IN_CORE_BIN';
        if (status === 'SHIPPED') return 'SHIPPED_TO_VENDOR';
        if (status === 'CREDITED') return 'CREDITED';
        if (status === 'FORFEITED' || status === 'DENIED') return 'FORFEITED';
        return status;
      };

      const mappedPcrExtras = pcrRes.rows
        .filter((p) => {
          const lineId = p['ro_line_item_id'] ? String(p['ro_line_item_id']) : null;
          if (lineId && seenLineIds.has(lineId)) return false;
          return true;
        })
        .map((p) => ({
          id: p['id'],
          shop_id: p['shop_id'],
          ro_id: p['ro_id'] ?? null,
          ro_number: p['ro_number'] ?? null,
          ro_line_item_id: p['ro_line_item_id'] ?? null,
          po_id: p['po_id'] ?? null,
          po_line_id: p['po_line_id'] ?? null,
          vendor_id: p['vendor_id'] ?? null,
          vendor_name: p['vendor_name'] ?? null,
          sku: p['sku'],
          part_description: p['description'],
          description: p['description'],
          unit_index: 1,
          customer_core_cents: toSafeNumber(p['core_deposit_cents']),
          customer_core_tax_cents: 0,
          vendor_core_cents: toSafeNumber(p['core_deposit_cents']),
          customer_status: p['status'] === 'CREDITED' ? 'CREDITED_TO_CUSTOMER' : 'CHARGED_TO_CUSTOMER',
          vendor_status: mapPcrStatusToVendor(String(p['status'])),
          status: p['status'],
          return_deadline_date: p['return_deadline_date'],
          source: 'parts_core_returns' as const,
          created_at: p['created_at'],
        }));

      const combined = [...mappedLegacy, ...mappedPcrExtras];
      const openRows = combined.filter(
        (r) =>
          !['CREDITED', 'FORFEITED', 'VENDOR_CREDITED', 'DENIED'].includes(
            String(r['vendor_status'] ?? r['status'] ?? ''),
          ),
      );
      const openVendorCents = openRows.reduce(
        (acc, r) => acc + toBigInt(r['vendor_core_cents']),
        0n,
      );

      return {
        core_returns: combined,
        summary: {
          open_count: openRows.length,
          open_vendor_cents: toSafeNumber(openVendorCents),
        },
      };
    });

    return reply.send(unified);
  });

  app.patch('/v1/core-returns/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.cores_rma_sublets');
    const { id } = request.params as { id: string };
    const body = PatchCoreReturnBodySchema.parse(request.body);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const coreRes = await client.query('SELECT * FROM core_returns WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const core = coreRes.rows[0];
      if (!core) throw new ApiError(404, 'CORE_RETURN_NOT_FOUND', 'Core return not found');

      if (body.customer_status && body.customer_status !== core.customer_status) {
        assertTransitionCoreCustomerStatus(core.customer_status, body.customer_status);
      }
      if (body.vendor_status && body.vendor_status !== core.vendor_status) {
        assertTransitionCoreVendorStatus(core.vendor_status, body.vendor_status);
      }

      let creditMemo = null;
      let nextCustomerStatus = body.customer_status ?? core.customer_status;

      if (body.issue_customer_credit_memo || body.customer_status === 'CREDITED_TO_CUSTOMER') {
        const pricingCtx = await loadShopPricingContext(client, session.shopId);
        const creditCalc = calculateCoreReturnCredit({
          units: [
            {
              unitIndex: core.unit_index as number,
              customerCoreCents: toBigInt(core.customer_core_cents),
              customerCoreTaxCents: toBigInt(core.customer_core_tax_cents),
              customerStatus: core.customer_status,
            },
          ],
          refundTaxOnCoreReturn: pricingCtx.taxProfile.refundTaxOnCoreReturn,
        });

        // Transition CHARGED_TO_CUSTOMER -> OLD_CORE_RETURNED -> CREDITED_TO_CUSTOMER if needed
        if (core.customer_status === 'CHARGED_TO_CUSTOMER') {
          assertTransitionCoreCustomerStatus('CHARGED_TO_CUSTOMER', 'OLD_CORE_RETURNED');
          assertTransitionCoreCustomerStatus('OLD_CORE_RETURNED', 'CREDITED_TO_CUSTOMER');
        } else {
          assertTransitionCoreCustomerStatus(core.customer_status, 'CREDITED_TO_CUSTOMER');
        }
        nextCustomerStatus = 'CREDITED_TO_CUSTOMER';

        const invRes = await client.query(
          `SELECT * FROM invoices WHERE ro_id = $1 AND status <> 'VOIDED' FOR UPDATE`,
          [core.ro_id],
        );
        const inv = invRes.rows[0];
        if (inv) {
          const cmNumber = `CM-${inv.invoice_number}-${core.unit_index}-${randomUUID().slice(0, 4).toUpperCase()}`;
          const cmRes = await client.query(
            `INSERT INTO credit_memos (
               shop_id, invoice_id, credit_memo_number, reason, lines_jsonb,
               subtotal_cents, tax_cents, total_cents, core_return_id, created_by_user_id
             ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)
             RETURNING *`,
            [
              session.shopId,
              inv.id,
              cmNumber,
              `Core return credit for ${core.description} (Unit #${core.unit_index})`,
              JSON.stringify([
                {
                  core_return_id: core.id,
                  unit_index: core.unit_index,
                  description: core.description,
                  subtotal_cents: Number(creditCalc.subtotalCents),
                  tax_cents: Number(creditCalc.taxCents),
                },
              ]),
              creditCalc.subtotalCents.toString(),
              creditCalc.taxCents.toString(),
              creditCalc.totalCreditCents.toString(),
              core.id,
              session.userId,
            ],
          );
          creditMemo = cmRes.rows[0]!;

          // Recompute invoice balance from ledger
          const payRes = await client.query<{ amount_cents: string; status: string }>(
            'SELECT amount_cents, status FROM payments WHERE invoice_id = $1',
            [inv.id],
          );
          const refRes = await client.query<{ amount_cents: string; status: string }>(
            'SELECT amount_cents, status FROM refunds WHERE invoice_id = $1',
            [inv.id],
          );
          const allCmRes = await client.query<{ total_cents: string }>(
            'SELECT total_cents FROM credit_memos WHERE invoice_id = $1',
            [inv.id],
          );

          const bal = calculateInvoiceBalance({
            grandTotalCents: toBigInt(inv.grand_total_cents),
            payments: payRes.rows.map((p) => ({
              amountCents: toBigInt(p.amount_cents),
              status: p.status as 'PENDING' | 'SETTLED' | 'FAILED',
            })),
            refunds: refRes.rows.map((r) => ({
              amountCents: toBigInt(r.amount_cents),
              status: r.status as 'PENDING' | 'SETTLED' | 'FAILED',
            })),
            creditMemos: allCmRes.rows.map((m) => ({
              totalCents: toBigInt(m.total_cents),
            })),
          });

          await client.query(
            `UPDATE invoices SET amount_paid_cents = $1, balance_due_cents = $2, status = $3 WHERE id = $4`,
            [
              bal.amountPaidCents.toString(),
              bal.balanceDueCents.toString(),
              bal.derivedStatus,
              inv.id,
            ],
          );
        }
      }

      const nextVendorStatus = body.vendor_status ?? core.vendor_status;
      const updated = await client.query(
        `UPDATE core_returns
         SET customer_status = $1,
             vendor_status = $2,
             vendor_credit_memo_no = COALESCE($3, vendor_credit_memo_no),
             pickup_driver_name = COALESCE($4, pickup_driver_name),
             pickup_slip_media_key = COALESCE($5, pickup_slip_media_key),
             credited_at = CASE WHEN $2 = 'VENDOR_CREDITED' THEN COALESCE(credited_at, now()) ELSE credited_at END
         WHERE id = $6
         RETURNING *`,
        [
          nextCustomerStatus,
          nextVendorStatus,
          body.vendor_credit_memo_no ?? null,
          body.pickup_driver_name ?? null,
          body.pickup_slip_media_key ?? null,
          id,
        ],
      );

      return {
        core_return: {
          ...updated.rows[0]!,
          customer_core_cents: toSafeNumber(updated.rows[0]!.customer_core_cents),
          customer_core_tax_cents: toSafeNumber(updated.rows[0]!.customer_core_tax_cents),
          vendor_core_cents: toSafeNumber(updated.rows[0]!.vendor_core_cents),
        },
        credit_memo: creditMemo
          ? {
              ...creditMemo,
              subtotal_cents: toSafeNumber(creditMemo.subtotal_cents),
              tax_cents: toSafeNumber(creditMemo.tax_cents),
              total_cents: toSafeNumber(creditMemo.total_cents),
            }
          : null,
      };
    });

    return reply.send(out);
  });

  app.get('/v1/purchase-orders/:id/delivery', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const poRes = await client.query(
        `SELECT po.*, v.name AS vendor_name, sb.branch_name, sb.branch_code
         FROM purchase_orders po
         JOIN vendors v ON v.id = po.vendor_id
         LEFT JOIN supplier_branches sb ON sb.id = po.supplier_branch_id
         WHERE po.id = $1`,
        [id],
      );
      const po = poRes.rows[0];
      if (!po) {
        throw new ApiError(404, 'PO_NOT_FOUND', 'Purchase order not found');
      }

      const linesRes = await client.query('SELECT * FROM po_lines WHERE po_id = $1 ORDER BY id ASC', [
        id,
      ]);
      const hasBackordered = linesRes.rows.some((l) => l.status === 'BACKORDERED');
      const slaEval = evaluatePoSlaStatus({
        status: po.status as string,
        promisedEtaAt: po.promised_eta_at ? new Date(po.promised_eta_at as string) : null,
        deliveredAt: po.delivered_at ? new Date(po.delivered_at as string) : null,
        hasBackorderedLine: hasBackordered,
      });

      const lines = linesRes.rows.map((l) => ({
        ...l,
        qty_ordered: Number(l.qty_ordered),
        qty_received: Number(l.qty_received),
        qty_returned: Number(l.qty_returned),
        unit_cost_cents: toSafeNumber(l.unit_cost_cents),
        core_cost_cents: toSafeNumber(l.core_cost_cents),
      }));

      const purchaseOrder = {
        ...po,
        vendor_name: po.vendor_name,
        branch_name: po.branch_name,
        branch_code: po.branch_code,
        effective_sla_status: slaEval.effective,
        late_minutes: slaEval.lateMinutes,
        estimated_marketplace_fee_cents: toSafeNumber(po.estimated_marketplace_fee_cents),
      };

      return { purchaseOrder, lines };
    });

    return reply.send({
      purchase_order: out.purchaseOrder,
      lines: out.lines,
      delivery: { ...out.purchaseOrder, lines: out.lines },
    });
  });

  app.patch('/v1/purchase-orders/:id/delivery', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.po_order_receive');
    const { id } = request.params as { id: string };
    const body = UpdatePoDeliveryBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const poRes = await client.query(
        `SELECT po.*, v.name AS vendor_name, sb.branch_name, sb.branch_code
         FROM purchase_orders po
         JOIN vendors v ON v.id = po.vendor_id
         LEFT JOIN supplier_branches sb ON sb.id = po.supplier_branch_id
         WHERE po.id = $1 FOR UPDATE OF po`,
        [id],
      );
      const po = poRes.rows[0];
      if (!po) {
        throw new ApiError(404, 'PO_NOT_FOUND', 'Purchase order not found');
      }

      if (body.expected_version !== undefined && po.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Purchase order version mismatch', {
          current_version: po.version,
        });
      }

      const nextPromised =
        body.promised_eta_at !== undefined
          ? body.promised_eta_at
            ? new Date(body.promised_eta_at)
            : null
          : po.promised_eta_at
            ? new Date(po.promised_eta_at as string)
            : null;
      const nextDispatched =
        body.dispatched_at !== undefined
          ? body.dispatched_at
            ? new Date(body.dispatched_at)
            : null
          : po.dispatched_at
            ? new Date(po.dispatched_at as string)
            : null;
      const nextDelivered =
        body.delivered_at !== undefined
          ? body.delivered_at
            ? new Date(body.delivered_at)
            : null
          : po.delivered_at
            ? new Date(po.delivered_at as string)
            : null;
      const orderedAt = po.ordered_at ? new Date(po.ordered_at as string) : null;

      if (orderedAt && nextDispatched && nextDispatched.getTime() < orderedAt.getTime()) {
        throw new ApiError(
          400,
          'INVALID_DELIVERY_TIMELINE',
          'dispatched_at cannot be earlier than ordered_at',
        );
      }
      if (nextDispatched && nextDelivered && nextDelivered.getTime() < nextDispatched.getTime()) {
        throw new ApiError(
          400,
          'INVALID_DELIVERY_TIMELINE',
          'delivered_at cannot be earlier than dispatched_at',
        );
      }

      const linesRes = await client.query('SELECT * FROM po_lines WHERE po_id = $1 ORDER BY id ASC', [
        id,
      ]);
      const hasBackordered = linesRes.rows.some((l) => l.status === 'BACKORDERED');
      const slaEval = evaluatePoSlaStatus({
        status: po.status as string,
        promisedEtaAt: nextPromised,
        deliveredAt: nextDelivered,
        hasBackorderedLine: hasBackordered,
      });

      const nextSlaStatus =
        body.delivered_at !== undefined
          ? slaEval.stored
          : (body.sla_status ?? slaEval.stored);

      const updRes = await client.query(
        `UPDATE purchase_orders
         SET delivery_method = COALESCE($1, delivery_method),
             tracking_number = CASE WHEN $2::boolean THEN $3 ELSE tracking_number END,
             promised_eta_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE promised_eta_at END,
             dispatched_at = CASE WHEN $6::boolean THEN $7::timestamptz ELSE dispatched_at END,
             delivered_at = CASE WHEN $8::boolean THEN $9::timestamptz ELSE delivered_at END,
             sla_status = $10,
             version = version + 1,
             updated_at = now()
         WHERE id = $11
         RETURNING *`,
        [
          body.delivery_method ?? null,
          body.tracking_number !== undefined,
          body.tracking_number ?? null,
          body.promised_eta_at !== undefined,
          nextPromised ? nextPromised.toISOString() : null,
          body.dispatched_at !== undefined,
          nextDispatched ? nextDispatched.toISOString() : null,
          body.delivered_at !== undefined,
          nextDelivered ? nextDelivered.toISOString() : null,
          nextSlaStatus,
          id,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'purchase_order',
        entityId: id,
        action: 'UPDATE_PO_DELIVERY',
        before: {
          delivery_method: po.delivery_method,
          tracking_number: po.tracking_number,
          sla_status: po.sla_status,
        },
        after: {
          delivery_method: updRes.rows[0]!.delivery_method,
          tracking_number: updRes.rows[0]!.tracking_number,
          sla_status: updRes.rows[0]!.sla_status,
        },
        ipAddress: request.ip,
      });

      const lines = linesRes.rows.map((l) => ({
        ...l,
        qty_ordered: Number(l.qty_ordered),
        qty_received: Number(l.qty_received),
        qty_returned: Number(l.qty_returned),
        unit_cost_cents: toSafeNumber(l.unit_cost_cents),
        core_cost_cents: toSafeNumber(l.core_cost_cents),
      }));

      return {
        po: {
          ...updRes.rows[0]!,
          vendor_name: po.vendor_name,
          branch_name: po.branch_name,
          branch_code: po.branch_code,
          estimated_marketplace_fee_cents: toSafeNumber(
            updRes.rows[0]!.estimated_marketplace_fee_cents,
          ),
          effective_sla_status: slaEval.effective,
          late_minutes: slaEval.lateMinutes,
        },
        lines,
        roId: po.ro_id as string | null,
      };
    });

    ctx.events.publish(session.shopId, 'po.delivery_updated', {
      poId: id,
      roId: out.roId,
    });

    return reply.send({ delivery: out.po, purchase_order: out.po, lines: out.lines });
  });
}
