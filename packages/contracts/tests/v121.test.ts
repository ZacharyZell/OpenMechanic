import { describe, expect, it } from 'vitest';
import {
  CreatePartsCoreReturnBodySchema,
  CreatePartsRmaClaimBodySchema,
  CreateSubletWorkOrderBodySchema,
  CreateWarrantyClaimBodySchema,
  IdempotencyScopeValues,
  MIN_SUBLET_GP_FLOOR_BPS,
  PatchPartsCoreReturnBodySchema,
  QboCoaMappingSchema,
  WarrantyHubSummaryDtoSchema,
  WarrantySplitPayBodySchema,
} from '../src/index.js';

const RO_ID = '11111111-1111-4111-8111-111111111111';
const VENDOR_ID = '22222222-2222-4222-8222-222222222222';

describe('V1.21 Warranty Split Billing, Parts Core & RMA Returns, and Sublet Contracts', () => {
  it('preserves existing 11 IdempotencyScopeValues & 8 QboCoaMappingSchema slots unchanged', () => {
    expect(IdempotencyScopeValues).toHaveLength(11);
    expect(Object.keys(QboCoaMappingSchema.shape)).toHaveLength(8);
    expect(MIN_SUBLET_GP_FLOOR_BPS).toBe(2000);
  });

  it('validates strict core, RMA, warranty split-pay, and sublet request/DTO schemas', () => {
    const core = CreatePartsCoreReturnBodySchema.parse({
      ro_id: RO_ID,
      vendor_id: VENDOR_ID,
      part_sku: 'ALT-GM-160A',
      part_description: 'ACDelco Reman Alternator Core (160A)',
      customer_core_cents: 5500,
      vendor_core_cents: 5500,
      return_deadline_date: '2026-12-20',
    });
    expect(core.status).toBe('PENDING_REMOVAL');
    expect(() =>
      PatchPartsCoreReturnBodySchema.parse({ issue_customer_credit_memo: true, extra: 1 }),
    ).toThrow();

    expect(() =>
      CreatePartsRmaClaimBodySchema.parse({
        claim_type: 'WARRANTY_LABOR_CLAIM',
        vendor_id: VENDOR_ID,
        part_description: 'High-Pressure Fuel Pump',
        failure_reason: 'Bleed down',
        install_odometer: 50000,
        failure_odometer: 49900,
        parts_claim_cents: 42500,
      }),
    ).toThrow();

    const claim = CreateWarrantyClaimBodySchema.parse({
      ro_id: RO_ID,
      provider_name: 'Assurant Vehicle Care',
      contract_number: 'AVC-9941820',
      deductible_cents: 10000,
      authorized_parts_cents: 54000,
      authorized_labor_cents: 52500,
      adjuster_email: '',
    });
    expect(claim.adjuster_email).toBeNull();

    const splitPay = WarrantySplitPayBodySchema.parse({
      collect_customer_share: true,
      customer_payment: {
        provider: 'STRIPE',
        tender_type: 'CARD',
        card_last4: '4242',
      },
    });
    expect(splitPay.warranty_provider).toBe('ACH');
    expect(() =>
      WarrantySplitPayBodySchema.parse({
        collect_customer_share: true,
        customer_payment: { provider: 'ACH', tender_type: 'WARRANTY_ESC' },
      }),
    ).toThrow();

    const sublet = CreateSubletWorkOrderBodySchema.parse({
      ro_id: RO_ID,
      vendor_id: VENDOR_ID,
      category: 'ALIGNMENT',
      description: '4-Wheel Laser Alignment',
      vendor_cost_cents: 9500,
      customer_price_cents: 16500,
    });
    expect(sublet.is_taxable).toBe(false);

    expect(
      WarrantyHubSummaryDtoSchema.parse({
        overdue_cores_count: 1,
        expiring_cores_count: 1,
        open_cores_count: 1,
        unrecovered_core_cents: 20200,
        open_rmas_count: 1,
        unrecovered_rma_cents: 70250,
        pending_warranty_claims_count: 1,
        warranty_receivable_cents: 118504,
        active_sublets_count: 1,
        avg_sublet_gp_bps: 4242,
      }).overdue_cores_count,
    ).toBe(1);
  });
});
