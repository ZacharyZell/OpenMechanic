import { describe, expect, it } from 'vitest';
import {
  CreateFleetPmRuleBodySchema,
  FleetPoDecisionValues,
  FleetPolicyUpsertBodySchema,
  FleetPortalApprovalBodySchema,
  FleetPortalAuthorizeBodySchema,
  FleetPortalSnapshotDTOSchema,
  IdempotencyScopeValues,
  toFleetPortalSnapshotDTO,
} from '../src/index.js';

const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const CUST_ID = '22222222-2222-4222-8222-222222222222';
const RO_ID = '33333333-3333-4333-8333-333333333333';
const REV_ID = '44444444-4444-4444-8444-444444444444';
const VEH_ID = '55555555-5555-4555-8555-555555555555';
const JOB_ID = '66666666-6666-4666-8666-666666666666';
const LINE_ID = '77777777-7777-4777-8777-777777777777';
const RULE_ID = '88888888-8888-4888-8888-888888888888';
const AUTH_ID = '99999999-9999-4999-8999-999999999999';
const INV_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function collectKeysRecursive(obj: unknown): Set<string> {
  const keys = new Set<string>();
  if (Array.isArray(obj)) {
    for (const item of obj) {
      for (const k of collectKeysRecursive(item)) keys.add(k);
    }
  } else if (obj !== null && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      keys.add(k);
      for (const child of collectKeysRecursive(v)) keys.add(child);
    }
  }
  return keys;
}

describe('V1.20 Commercial Fleet Portal, PM Rules & Zero-Leakage DTO Contracts', () => {
  it('preserves all 11 IdempotencyScopeValues including FLEET_PORTAL_AUTH and validates policy/PM/PO schemas', () => {
    expect(IdempotencyScopeValues).toContain('FLEET_PORTAL_AUTH');
    expect(IdempotencyScopeValues).toHaveLength(11);
    expect(FleetPoDecisionValues).toEqual(['APPROVED', 'DECLINED']);

    const policy = FleetPolicyUpsertBodySchema.parse({
      po_required: true,
      po_regex_pattern: '^NBF-PO-[0-9]{4}-[0-9]{2,}$',
      auto_approve_cap_cents: 150000,
      fleet_manager_email: '',
    });
    expect(policy.fleet_manager_email).toBeNull();

    expect(() =>
      CreateFleetPmRuleBodySchema.parse({
        pm_tier: 'PM_A',
        title: 'Invalid empty interval rule',
        dot_inspection_tracked: false,
      }),
    ).toThrow();

    const authBody = FleetPortalAuthorizeBodySchema.parse({
      ro_id: RO_ID,
      ro_revision_id: REV_ID,
      decision: 'APPROVED',
      fleet_po_number: 'NBF-PO-2026-099',
      authorizer_name: 'Travis Holden',
      authorizer_contact: 'ap@northbayfleet.example',
    });
    expect(FleetPortalApprovalBodySchema.parse(authBody).fleet_po_number).toBe('NBF-PO-2026-099');
  });

  it('strips all forbidden internal cost/vendor/tech_note/token_hash fields in toFleetPortalSnapshotDTO() and rejects unstripped payloads', () => {
    const rawSource = {
      shop: {
        id: SHOP_ID,
        name: 'Bay Area Auto Care',
        phone: '+14155550100',
        address: '100 Main St',
        compliance_profile: 'CA_BAR',
        state_reg_label: 'BAR ARD #',
        state_reg_number: 'ARD-12345',
      },
      fleet_account: {
        id: CUST_ID,
        shop_id: SHOP_ID,
        display_name: 'North Bay Fleet & Contracting',
        company_name: 'North Bay Fleet & Contracting',
        account_code: 'NBF-001',
        billing_email: 'ap@northbayfleet.example',
        net_terms_days: 30,
        credit_limit_cents: 1500000,
        open_ar_cents: 100215,
        utilization_bps: 668,
        token_hash: 'deadbeef',
      },
      permissions: {
        can_approve_estimates: true,
        can_view_statements: true,
        can_view_dot_compliance: true,
        expires_at: '2026-12-31T23:59:59.000Z',
      },
      policy: {
        po_required: true,
        po_regex_pattern: '^NBF-PO-[0-9]{4}-[0-9]{2,}$',
        auto_approve_cap_cents: 150000,
        require_dot_tracking: true,
        pm_due_soon_miles: 500,
        pm_due_soon_days: 14,
        dot_expiring_window_days: 30,
        fleet_manager_name: 'Travis Holden',
        fleet_manager_phone: '+14155550250',
        encrypted_credentials_jsonb: { secret: 'nope' },
      },
      summary: {
        vehicle_count: 1,
        pending_approval_count: 1,
        overdue_pm_count: 1,
        due_soon_pm_count: 0,
        dot_expired_count: 0,
        dot_expiring_30d_count: 1,
      },
      pending_approvals: [
        {
          ro_id: RO_ID,
          ro_number: 1102,
          ro_revision_id: REV_ID,
          revision_number: 1,
          revision_type: 'INITIAL_ESTIMATE',
          status: 'SENT',
          vehicle_id: VEH_ID,
          vehicle_label: '2023 Ford Transit 350 HD',
          vin: '1FDRU8PG9PKA44120',
          license_plate: '9NBF350',
          odometer_in: 62480,
          customer_concern: '60k PM-B service',
          fleet_po_number: null,
          promised_at: null,
          parts_subtotal_cents: 50000,
          labor_subtotal_cents: 60000,
          sublet_subtotal_cents: 0,
          fees_subtotal_cents: 3500,
          cores_subtotal_cents: 0,
          discount_cents: 0,
          tax_cents: 5000,
          grand_total_cents: 118500,
          within_auto_approve_cap: true,
          over_cap_cents: 0,
          exceeds_credit_limit: false,
          created_at: '2026-12-01T10:00:00.000Z',
          jobs: [
            {
              id: JOB_ID,
              option_group_id: null,
              option_tier: 'SINGLE',
              title: 'PM-B Inspection & Brake Service',
              customer_description: 'Chassis, brake, and fluid inspection.',
              tech_note: 'HIDDEN TECH NOTE',
              approval_status: 'PENDING',
              sort_order: 1,
              line_items: [
                {
                  id: LINE_ID,
                  line_type: 'PART',
                  part_condition: 'NEW',
                  description: 'HD Brake Pad Set',
                  sku: 'HD-100',
                  brand: 'Motorcraft',
                  qty: 1,
                  billed_hours: 0,
                  flagged_hours: 3.5,
                  unit_price_cents: 25000,
                  unit_cost_cents: 9500,
                  core_cost_cents: 2500,
                  gp_percent: 62,
                  margin_bps: 6200,
                  vendor_id: CUST_ID,
                  core_price_cents: 0,
                  discount_cents: 0,
                  line_subtotal_cents: 25000,
                  is_taxable: true,
                  sort_order: 1,
                },
              ],
            },
          ],
        },
      ],
      vehicles: [
        {
          id: VEH_ID,
          year: 2023,
          make: 'Ford',
          model: 'Transit 350 HD',
          trim: 'Base',
          vin: '1FDRU8PG9PKA44120',
          license_plate: '9NBF350',
          plate_state: 'CA',
          odometer_last: 62480,
          odometer_unit: 'MI',
          worst_pm_status: 'DUE_SOON',
          dot_status: 'EXPIRING_30D',
          dot_annual_due_date: '2026-12-20',
          pm_rules: [
            {
              id: RULE_ID,
              pm_tier: 'DOT_ANNUAL',
              title: 'FMCSA Annual DOT Inspection',
              interval_miles: null,
              interval_days: 365,
              last_service_odometer: 45000,
              last_service_date: '2025-12-20',
              next_due_mileage: null,
              next_due_date: '2026-12-20',
              pm_status: 'DUE_SOON',
              miles_remaining: null,
              days_remaining: 19,
              dot_inspection_tracked: true,
              dot_last_inspected_date: '2025-12-20',
              dot_annual_due_date: '2026-12-20',
              dot_status: 'EXPIRING_30D',
              dot_days_remaining: 19,
              dot_inspector_name: 'R. Vance',
              dot_decal_number: 'DOT-2025-991',
            },
          ],
        },
      ],
      statement: {
        total_ar_cents: 100215,
        open_invoice_count: 1,
        credit_limit_cents: 1500000,
        available_credit_cents: 1399785,
        net_terms_days: 30,
        aging: {
          current_cents: 100215,
          days_1_30_cents: 0,
          days_31_60_cents: 0,
          days_61_90_cents: 0,
          days_90_plus_cents: 0,
        },
        open_invoices: [
          {
            invoice_id: INV_ID,
            invoice_number: 2001,
            ro_id: RO_ID,
            ro_number: 1101,
            fleet_po_number: 'NBF-PO-2026-041',
            vehicle_label: '2022 Chevrolet Silverado 2500HD',
            vin: '1GC4YNEY9NF128490',
            license_plate: '8NBF250',
            finalized_at: '2026-11-20T18:00:00.000Z',
            ar_due_date: '2026-12-20',
            days_past_due: 0,
            status: 'FINALIZED',
            grand_total_cents: 100215,
            amount_paid_cents: 0,
            balance_due_cents: 100215,
          },
        ],
        recent_payments: [],
      },
      po_authorizations: [
        {
          id: AUTH_ID,
          ro_id: RO_ID,
          ro_number: 1101,
          fleet_po_number: 'NBF-PO-2026-041',
          authorizer_name: 'Travis Holden',
          authorized_total_cents: 100215,
          decision: 'APPROVED',
          exceeded_auto_approve_cap: false,
          authorized_at: '2026-11-19T15:00:00.000Z',
        },
      ],
    };

    const sanitized = toFleetPortalSnapshotDTO(rawSource);
    const keys = collectKeysRecursive(sanitized);
    for (const forbidden of [
      'unit_cost_cents',
      'core_cost_cents',
      'gp_percent',
      'margin_bps',
      'vendor_id',
      'flagged_hours',
      'tech_note',
      'token_hash',
      'encrypted_credentials_jsonb',
      'shop_id',
    ]) {
      expect(keys.has(forbidden)).toBe(false);
    }

    // Injecting forbidden field directly into .strict() schema must throw
    const leaked = structuredClone(sanitized) as unknown as {
      pending_approvals: Array<{ jobs: Array<{ tech_note?: string }> }>;
    };
    leaked.pending_approvals[0]!.jobs[0]!.tech_note = 'LEAK';
    expect(() => FleetPortalSnapshotDTOSchema.parse(leaked)).toThrow();

    // Permission-gated redaction checks
    const restricted = toFleetPortalSnapshotDTO({
      ...rawSource,
      permissions: {
        can_approve_estimates: false,
        can_view_statements: false,
        can_view_dot_compliance: false,
        expires_at: '2026-12-31T23:59:59.000Z',
      },
    });
    expect(restricted.statement).toBeNull();
    expect(restricted.summary.dot_expired_count).toBe(0);
    expect(restricted.summary.dot_expiring_30d_count).toBe(0);
    expect(restricted.vehicles[0]!.dot_status).toBe('NOT_TRACKED');
    expect(restricted.vehicles[0]!.dot_annual_due_date).toBeNull();
    expect(restricted.vehicles[0]!.pm_rules[0]!.dot_decal_number).toBeNull();
  });
});
