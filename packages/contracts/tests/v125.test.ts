import { describe, expect, it } from 'vitest';
import {
  AUTH_CHANNEL_LABELS,
  CORE_VENDOR_STATUS_LABELS,
  CustomerApprovalPreviewDtoSchema,
  FleetPortalInvoiceDetailDtoSchema,
  FleetPortalVehicleDTOSchema,
  IdempotencyScopeValues,
  InventoryMovementTypeValues,
  JOB_TIER_LABELS,
  LINE_TYPE_LABELS,
  OLD_PARTS_PREF_LABELS,
  PublicKioskPhotoUploadResponseSchema,
  RECEIVE_OUTCOME_LABELS,
  REVISION_TYPE_LABELS,
  RepairProcedureDtoSchema,
  RoleCodeValues,
  ShiftBreakBodySchema,
  ShiftClockBodySchema,
  TechShiftStateDtoSchema,
  WARRANTY_CLAIM_STATUS_LABELS,
  formatEnumDisplayLabel,
  formatPoPatternExample,
  formatUsPhoneDisplay,
  normalizeUsPhoneToE164,
  translateDtcPlainEnglish,
} from '../src/index.js';

const UUID_1 = '01933c9e-1111-7000-8000-000000000001';
const NOW_ISO = '2026-12-02T12:00:00.000Z';

describe('V1.25 Plain-English Display Labels, Formatters & Schemas', () => {
  it('preserves canonical enum arrays completely untouched', () => {
    expect(RoleCodeValues).toHaveLength(6);
    expect(IdempotencyScopeValues).toHaveLength(11);
    expect(InventoryMovementTypeValues).toHaveLength(9);
  });

  it('formats plain-English enum labels, US phone numbers, PO patterns, and DTCs cleanly', () => {
    expect(LINE_TYPE_LABELS.REPAIR_LABOR).toBe('Labor');
    expect(LINE_TYPE_LABELS.SHOP_SUPPLY).toBe('Shop Supplies');
    expect(OLD_PARTS_PREF_LABELS.NOT_REQUESTED).toBe('Shop Disposal (Standard)');
    expect(RECEIVE_OUTCOME_LABELS.SHORT_SHIP).toBe('Short-Shipped');
    expect(CORE_VENDOR_STATUS_LABELS.IN_CORE_BIN).toBe('In Core Bin');
    expect(WARRANTY_CLAIM_STATUS_LABELS.WARRANTY_ESC).toBe('Extended Warranty');
    expect(AUTH_CHANNEL_LABELS.IN_PERSON_SIGN).toBe('Signed in Person');
    expect(REVISION_TYPE_LABELS.INITIAL_ESTIMATE).toBe('Initial Estimate');
    expect(JOB_TIER_LABELS.SINGLE).toBe('Standard');
    expect(formatEnumDisplayLabel(LINE_TYPE_LABELS, 'REPAIR_LABOR')).toBe('Labor');

    expect(formatUsPhoneDisplay('+14153820368')).toBe('(415) 382-0368');
    expect(formatUsPhoneDisplay('415-555-8899')).toBe('(415) 555-8899');
    expect(normalizeUsPhoneToE164('(415) 555-8899')).toBe('+14155558899');
    expect(normalizeUsPhoneToE164('415-555-8899')).toBe('+14155558899');
    expect(normalizeUsPhoneToE164('123')).toBeNull();

    expect(formatPoPatternExample('^NBF-PO-[0-9]{4}-[0-9]{2,}$')).toBe('e.g., NBF-PO-2026-01');
    expect(formatPoPatternExample('^FLEET-[A-Z]{2}-[0-9]{4}$')).toBe('e.g., FLEET-AB-2026');

    const dtc = translateDtcPlainEnglish('P0420');
    expect(dtc.title).toContain('Catalytic Converter');
    expect(dtc.plain_summary.length).toBeGreaterThan(20);
    expect(translateDtcPlainEnglish('P0304').title).toContain('Cylinder #4');
  });

  it('validates V1.25 shift clock, approval preview, kiosk photo upload, and extended V1.14/V1.20 DTOs', () => {
    expect(ShiftClockBodySchema.parse({ notes: 'Morning bay shift' }).notes).toBe(
      'Morning bay shift',
    );
    expect(ShiftBreakBodySchema.parse({}).break_kind).toBe('REST_BREAK');

    const shiftState = TechShiftStateDtoSchema.parse({
      active_shift: {
        id: UUID_1,
        entry_kind: 'SHIFT_CLOCK',
        started_at: NOW_ISO,
        ended_at: null,
        clocked_minutes: 0,
        notes: null,
      },
      active_break: null,
      today_clocked_minutes: 120,
      current_week_pending: {
        week_start_iso: NOW_ISO,
        week_end_iso: NOW_ISO,
        clocked_minutes: 520,
        flagged_hours: 9,
        rest_break_minutes: 20,
        unpaid_meal_minutes: 30,
        estimated_gross_cents: 41250,
      },
      payroll_notice: 'Includes paid rest breaks and flagged hours pending pay period close.',
    });
    expect(shiftState.current_week_pending.flagged_hours).toBe(9);

    const preview = CustomerApprovalPreviewDtoSchema.parse({
      ro_id: UUID_1,
      ro_number: 1001,
      ro_revision_id: UUID_1,
      revision_number: 1,
      customer_name: 'Elena Vance',
      recipient_phone: '+14155550199',
      recipient_email: 'elena@example.com',
      magic_link_url: 'https://shop.local/approve/abc123',
      sms_preview_text: 'Hi Elena, your estimate for RO #1001 ($7,980.81) is ready to review.',
      parts_subtotal_cents: 222500,
      labor_subtotal_cents: 555000,
      fees_subtotal_cents: 0,
      discount_cents: 0,
      tax_cents: 20581,
      grand_total_cents: 798081,
      job_count: 5,
    });
    expect(preview.grand_total_cents).toBe(798081);

    const photo = PublicKioskPhotoUploadResponseSchema.parse({
      photo_id: UUID_1,
      url_or_key: `/api/v1/public/kiosk/shop-slug/photos/${UUID_1}`,
      mime_type: 'image/png',
      byte_size: 4096,
    });
    expect(photo.mime_type).toBe('image/png');

    expect(
      FleetPortalVehicleDTOSchema.parse({
        id: UUID_1,
        year: 2023,
        make: 'Ford',
        model: 'Transit 350 HD',
        trim: null,
        vin: '1FTBW2XM9PKA12345',
        license_plate: '9FLEET2',
        plate_state: 'CA',
        odometer_last: 62480,
        odometer_unit: 'MI',
        worst_pm_status: 'DUE_SOON',
        dot_status: 'COMPLIANT',
        dot_annual_due_date: '2027-06-01',
        active_ro: {
          id: UUID_1,
          ro_number: 1102,
          lane_status: 'AWAITING_AUTH',
          status_label: 'Waiting for Approval',
        },
        pm_rules: [],
      }).active_ro?.ro_number,
    ).toBe(1102);

    expect(
      FleetPortalInvoiceDetailDtoSchema.parse({
        invoice: {
          invoice_id: UUID_1,
          invoice_number: 1001,
          ro_id: UUID_1,
          ro_number: 1101,
          fleet_po_number: 'NBF-PO-2026-01',
          vehicle_label: '2022 Chevrolet Silverado 2500HD',
          vin: '1GC4YNEY5NF109283',
          license_plate: '9FLEET1',
          finalized_at: NOW_ISO,
          ar_due_date: '2027-01-01',
          days_past_due: 0,
          status: 'OPEN',
          parts_subtotal_cents: 52500,
          labor_subtotal_cents: 56000,
          sublet_subtotal_cents: 0,
          fees_subtotal_cents: 5000,
          cores_subtotal_cents: 0,
          discount_cents: 0,
          tax_cents: 4856,
          grand_total_cents: 118356,
          amount_paid_cents: 0,
          balance_due_cents: 118356,
        },
        ro: {
          id: UUID_1,
          ro_number: 1101,
          fleet_po_number: 'NBF-PO-2026-01',
          customer_concern: 'Rear brakes & PM-B service',
          odometer_in: 62480,
          odometer_out: 62485,
        },
        vehicle: null,
        lines: [],
        payments: [],
      }).invoice.grand_total_cents,
    ).toBe(118356);

    expect(
      RepairProcedureDtoSchema.parse({
        id: UUID_1,
        shop_id: null,
        title: 'Brake Service',
        system_category: 'BRAKES',
        make: null,
        model: null,
        year_from: null,
        year_to: null,
        engine: null,
        estimated_hours: 1.5,
        special_tools_jsonb: [],
        torque_specs_jsonb: [],
        cautions_jsonb: [],
        steps_jsonb: [{ step_number: 1, title: 'Inspect', instruction: 'Check pads' }],
        source_type: 'BUILT_IN',
        source_fsm_document_id: null,
        is_active: true,
        is_generic_sop: true,
        torque_verified_for_vehicle: false,
        torque_safety_warning: 'Verify OEM spec before tightening.',
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
      }).is_generic_sop,
    ).toBe(true);
  });
});
