import { describe, expect, it } from 'vitest';
import {
  ApproveInterShopTransferBodySchema,
  CancelInterShopTransferBodySchema,
  CreateInterShopTransferBodySchema,
  EnterpriseRollupQuerySchema,
  IdempotencyScopeValues,
  InventoryMovementTypeValues,
  ReceiveInterShopTransferBodySchema,
  RoleCodeValues,
  ShipInterShopTransferBodySchema,
} from '../src/index.js';

const SHOP_A = '01933c9e-1111-7000-8000-000000000001';
const SHOP_B = '01933c9e-1111-7000-8000-000000000002';
const ITEM_1 = '01933c9e-2222-7000-8000-000000000001';
const ITEM_2 = '01933c9e-2222-7000-8000-000000000002';
const LINE_1 = '01933c9e-3333-7000-8000-000000000001';

describe('V1.23 Multi-Location & Inter-Shop Transfer Contracts', () => {
  it('preserves canonical RoleCodeValues & IdempotencyScopeValues and adds TRANSFER_OUT/TRANSFER_IN', () => {
    expect(RoleCodeValues).toHaveLength(6);
    expect(IdempotencyScopeValues).toHaveLength(11);
    expect(InventoryMovementTypeValues).toContain('TRANSFER_OUT');
    expect(InventoryMovementTypeValues).toContain('TRANSFER_IN');
    expect(InventoryMovementTypeValues).not.toContain('TRANSFER_SHIP');
    expect(InventoryMovementTypeValues).not.toContain('TRANSFER_RECEIVE');
  });

  it('validates strict CreateInterShopTransferBodySchema rules', () => {
    const valid = CreateInterShopTransferBodySchema.parse({
      from_shop_id: SHOP_A,
      to_shop_id: SHOP_B,
      notes: 'Branch brake rotor stock transfer',
      lines: [
        { source_stock_item_id: ITEM_1, qty_requested: 2 },
        { source_stock_item_id: ITEM_2, qty_requested: 4.5 },
      ],
    });
    expect(valid.lines).toHaveLength(2);

    // Same shop rejected
    expect(
      CreateInterShopTransferBodySchema.safeParse({
        from_shop_id: SHOP_A,
        to_shop_id: SHOP_A,
        lines: [{ source_stock_item_id: ITEM_1, qty_requested: 1 }],
      }).success,
    ).toBe(false);

    // Duplicate source_stock_item_id rejected
    expect(
      CreateInterShopTransferBodySchema.safeParse({
        from_shop_id: SHOP_A,
        to_shop_id: SHOP_B,
        lines: [
          { source_stock_item_id: ITEM_1, qty_requested: 1 },
          { source_stock_item_id: ITEM_1, qty_requested: 2 },
        ],
      }).success,
    ).toBe(false);

    // Unknown property rejected (.strict())
    expect(
      CreateInterShopTransferBodySchema.safeParse({
        from_shop_id: SHOP_A,
        to_shop_id: SHOP_B,
        lines: [{ source_stock_item_id: ITEM_1, qty_requested: 1 }],
        organization_id: SHOP_A,
      }).success,
    ).toBe(false);
  });

  it('validates approve, ship, receive, cancel, and rollup query strict schemas', () => {
    expect(ApproveInterShopTransferBodySchema.parse({ notes: 'Approved for branch' }).notes).toBe(
      'Approved for branch',
    );
    expect(
      ShipInterShopTransferBodySchema.safeParse({
        lines: [
          { line_id: LINE_1, qty_shipped: 2 },
          { line_id: LINE_1, qty_shipped: 1 },
        ],
      }).success,
    ).toBe(false);

    expect(
      ShipInterShopTransferBodySchema.safeParse({
        lines: [{ line_id: LINE_1, qty_shipped: 0 }],
      }).success,
    ).toBe(false);

    const receive = ReceiveInterShopTransferBodySchema.parse({
      lines: [{ line_id: LINE_1, qty_received: 0, destination_bin_location: 'P-101' }],
    });
    expect(receive.lines?.[0]?.qty_received).toBe(0);

    expect(CancelInterShopTransferBodySchema.safeParse({ reason: 'x' }).success).toBe(false);
    expect(
      CancelInterShopTransferBodySchema.parse({ reason: 'Ordered directly from local vendor' }).reason,
    ).toBe('Ordered directly from local vendor');

    expect(
      EnterpriseRollupQuerySchema.parse({ format: 'csv', shop_id: SHOP_A }).format,
    ).toBe('csv');
    expect(
      EnterpriseRollupQuerySchema.safeParse({ format: 'xlsx' }).success,
    ).toBe(false);
  });
});
