import type { PoolClient } from 'pg';
import type { InventoryMovementType } from '@openmechanic/contracts';
import {
  InsufficientStockError,
  QTY_MICRO_SCALE,
  assertStockAvailable,
  calculateInventoryExtendedValueCents,
  computeInventoryConsumeTransition,
  qtyToMicro,
} from '@openmechanic/finance';
import { ApiError } from './auth.js';
import { toBigInt } from './financial-service.js';

export interface DbInventoryItemRow {
  id: string;
  shop_id: string;
  sku: string;
  brand: string | null;
  description: string;
  bin_location: string | null;
  qty_on_hand: string;
  qty_reserved: string;
  reorder_point: string;
  avg_cost_cents: string;
  default_retail_cents: string;
  default_core_cents: string;
  is_consumable_supply: boolean;
  category: string;
  part_condition: string;
  tire_size: string | null;
  is_tire: boolean;
  preferred_vendor_id: string | null;
  last_counted_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

export function microToNumeric4(micro: bigint): string {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const whole = abs / QTY_MICRO_SCALE;
  const frac = (abs % QTY_MICRO_SCALE).toString().padStart(4, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function runStockMath<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof InsufficientStockError) {
      throw new ApiError(409, 'INSUFFICIENT_STOCK', err.message);
    }
    throw err;
  }
}

export async function lockInventoryItemsSorted(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<Map<string, DbInventoryItemRow>> {
  const uniqueSorted = Array.from(new Set(itemIds.filter(Boolean))).sort();
  const map = new Map<string, DbInventoryItemRow>();
  if (uniqueSorted.length === 0) return map;

  const res = await client.query<DbInventoryItemRow>(
    `SELECT * FROM inventory_items
     WHERE id = ANY($1::uuid[])
     ORDER BY id ASC
     FOR UPDATE`,
    [uniqueSorted],
  );
  for (const row of res.rows) {
    map.set(row.id, row);
  }
  return map;
}

export async function insertInventoryMovement(
  client: PoolClient,
  params: {
    shopId: string;
    inventoryItemId: string;
    roId?: string | null;
    roLineItemId?: string | null;
    poId?: string | null;
    movementType: InventoryMovementType;
    qtyDeltaMicro: bigint;
    qtyAfterMicro: bigint;
    reservedAfterMicro: bigint;
    unitCostCents: bigint;
    valueDeltaCents: bigint;
    binLocation?: string | null;
    reason?: string | null;
    createdByUserId?: string | null;
  },
): Promise<Record<string, unknown>> {
  const res = await client.query(
    `INSERT INTO inventory_movements (
       shop_id, inventory_item_id, ro_id, ro_line_item_id, po_id,
       movement_type, qty_delta, qty_after, reserved_after,
       unit_cost_cents, value_delta_cents, bin_location, reason, created_by_user_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING *`,
    [
      params.shopId,
      params.inventoryItemId,
      params.roId ?? null,
      params.roLineItemId ?? null,
      params.poId ?? null,
      params.movementType,
      microToNumeric4(params.qtyDeltaMicro),
      microToNumeric4(params.qtyAfterMicro),
      microToNumeric4(params.reservedAfterMicro),
      params.unitCostCents.toString(),
      params.valueDeltaCents.toString(),
      params.binLocation ?? null,
      params.reason ?? null,
      params.createdByUserId ?? null,
    ],
  );
  return res.rows[0]!;
}

export interface RoStockReservationDelta {
  inventoryItemId: string;
  /** Positive = reserve; negative = release */
  reserveDeltaMicro: bigint;
  roId?: string | null;
  roLineItemId?: string | null;
  reason?: string | null;
}

/**
 * Deterministically locks all affected `inventory_items` in `ORDER BY id ASC FOR UPDATE` order,
 * enforces `409 INSUFFICIENT_STOCK` on reservation increases, clamps releases safely to `qty_reserved`,
 * and records immutable `RO_RESERVE` / `RO_RELEASE` movement rows.
 */
export async function reconcileRoPartStock(params: {
  client: PoolClient;
  shopId: string;
  userId?: string | null;
  deltas: readonly RoStockReservationDelta[];
}): Promise<void> {
  const aggregated = new Map<
    string,
    {
      netDeltaMicro: bigint;
      roId: string | null;
      roLineItemId: string | null;
      reason: string | null;
    }
  >();

  for (const d of params.deltas) {
    if (!d.inventoryItemId || d.reserveDeltaMicro === 0n) continue;
    const prev = aggregated.get(d.inventoryItemId);
    if (prev) {
      prev.netDeltaMicro += d.reserveDeltaMicro;
      prev.roId = prev.roId ?? d.roId ?? null;
      prev.roLineItemId = prev.roLineItemId ?? d.roLineItemId ?? null;
      prev.reason = prev.reason ?? d.reason ?? null;
    } else {
      aggregated.set(d.inventoryItemId, {
        netDeltaMicro: d.reserveDeltaMicro,
        roId: d.roId ?? null,
        roLineItemId: d.roLineItemId ?? null,
        reason: d.reason ?? null,
      });
    }
  }

  const nonZeroIds = Array.from(aggregated.entries())
    .filter(([, v]) => v.netDeltaMicro !== 0n)
    .map(([id]) => id)
    .sort();
  if (nonZeroIds.length === 0) return;

  const locked = await lockInventoryItemsSorted(params.client, nonZeroIds);

  for (const itemId of nonZeroIds) {
    const agg = aggregated.get(itemId)!;
    const item = locked.get(itemId);
    if (!item) {
      if (agg.netDeltaMicro > 0n) {
        throw new ApiError(404, 'INVENTORY_ITEM_NOT_FOUND', `Inventory item ${itemId} not found`);
      }
      continue;
    }

    const onHandMicro = qtyToMicro(item.qty_on_hand);
    const reservedMicro = qtyToMicro(item.qty_reserved);
    const avgCostCents = toBigInt(item.avg_cost_cents);

    let effectiveDeltaMicro = agg.netDeltaMicro;
    let nextReservedMicro: bigint;

    if (effectiveDeltaMicro > 0n) {
      const check = runStockMath(() =>
        assertStockAvailable({
          qtyOnHandMicro: onHandMicro,
          qtyReservedMicro: reservedMicro,
          requestedDeltaMicro: effectiveDeltaMicro,
        }),
      );
      nextReservedMicro = check.nextReservedMicro;
    } else {
      const releaseWanted = -effectiveDeltaMicro;
      const clampedRelease = releaseWanted > reservedMicro ? reservedMicro : releaseWanted;
      if (clampedRelease <= 0n) continue;
      effectiveDeltaMicro = -clampedRelease;
      nextReservedMicro = reservedMicro - clampedRelease;
    }

    await params.client.query(
      `UPDATE inventory_items
       SET qty_reserved = $1, updated_at = now()
       WHERE id = $2`,
      [microToNumeric4(nextReservedMicro), itemId],
    );

    await insertInventoryMovement(params.client, {
      shopId: params.shopId,
      inventoryItemId: itemId,
      roId: agg.roId,
      roLineItemId: agg.roLineItemId,
      movementType: effectiveDeltaMicro > 0n ? 'RO_RESERVE' : 'RO_RELEASE',
      qtyDeltaMicro: effectiveDeltaMicro,
      qtyAfterMicro: onHandMicro,
      reservedAfterMicro: nextReservedMicro,
      unitCostCents: avgCostCents,
      valueDeltaCents: 0n,
      binLocation: item.bin_location,
      reason: agg.reason ?? (effectiveDeltaMicro > 0n ? 'RO part reserved' : 'RO reservation released'),
      createdByUserId: params.userId ?? null,
    });
  }
}

/**
 * Consumes stocked `PART` lines at invoice finalization (`RO_CONSUME`), safely handling both
 * pre-reserved lines and untracked/unreserved stock lines with `409 INSUFFICIENT_STOCK`.
 */
export async function consumeRoPartStockAtInvoice(params: {
  client: PoolClient;
  shopId: string;
  userId?: string | null;
  roId: string;
  lines: ReadonlyArray<{
    id: string;
    line_type: string;
    inventory_item_id: string | null;
    qty: string | number;
  }>;
}): Promise<void> {
  const byItem = new Map<string, { consumeMicro: bigint; firstLineId: string }>();
  for (const li of params.lines) {
    if (li.line_type !== 'PART' || !li.inventory_item_id) continue;
    const qMicro = qtyToMicro(li.qty);
    if (qMicro <= 0n) continue;
    const prev = byItem.get(li.inventory_item_id);
    if (prev) {
      prev.consumeMicro += qMicro;
    } else {
      byItem.set(li.inventory_item_id, { consumeMicro: qMicro, firstLineId: li.id });
    }
  }

  const itemIds = Array.from(byItem.keys()).sort();
  if (itemIds.length === 0) return;

  const locked = await lockInventoryItemsSorted(params.client, itemIds);
  for (const itemId of itemIds) {
    const item = locked.get(itemId);
    if (!item) {
      throw new ApiError(404, 'INVENTORY_ITEM_NOT_FOUND', `Inventory item ${itemId} not found`);
    }
    const { consumeMicro, firstLineId } = byItem.get(itemId)!;
    const onHandMicro = qtyToMicro(item.qty_on_hand);
    const reservedMicro = qtyToMicro(item.qty_reserved);
    const avgCostCents = toBigInt(item.avg_cost_cents);

    const transition = runStockMath(() =>
      computeInventoryConsumeTransition({
        qtyOnHandMicro: onHandMicro,
        qtyReservedMicro: reservedMicro,
        consumeMicro,
      }),
    );

    await params.client.query(
      `UPDATE inventory_items
       SET qty_on_hand = $1,
           qty_reserved = $2,
           updated_at = now()
       WHERE id = $3`,
      [
        microToNumeric4(transition.nextOnHandMicro),
        microToNumeric4(transition.nextReservedMicro),
        itemId,
      ],
    );

    const consumedVal = calculateInventoryExtendedValueCents(consumeMicro, avgCostCents);
    await insertInventoryMovement(params.client, {
      shopId: params.shopId,
      inventoryItemId: itemId,
      roId: params.roId,
      roLineItemId: firstLineId,
      movementType: 'RO_CONSUME',
      qtyDeltaMicro: -consumeMicro,
      qtyAfterMicro: transition.nextOnHandMicro,
      reservedAfterMicro: transition.nextReservedMicro,
      unitCostCents: avgCostCents,
      valueDeltaCents: -consumedVal,
      binLocation: item.bin_location,
      reason: 'Consumed on RO invoice finalization',
      createdByUserId: params.userId ?? null,
    });
  }
}
