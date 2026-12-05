import { describe, expect, it } from 'vitest';
import {
  AuditRoCloseoutBodySchema,
  BookkeeperCreateTimeEntryBodySchema,
  Cdtfa401ASummaryDtoSchema,
  CreatePtoRequestBodySchema,
  IdempotencyScopeValues,
  InventoryMovementTypeValues,
  QbdPayrollJournalResponseSchema,
  RoleCodeValues,
  ShopPayrollV126SettingsSchema,
  UpdateShopCloseoutSettingsBodySchema,
} from '../src/index.js';

const UUID_1 = '01933c9e-1111-7000-8000-000000000001';

describe('V1.26 Bookkeeper Closeout, CDTFA Tax & Mon–Fri PTO Contracts', () => {
  it('preserves canonical enum files untouched', () => {
    expect(RoleCodeValues).toHaveLength(6);
    expect(IdempotencyScopeValues).toHaveLength(11);
    expect(InventoryMovementTypeValues).toHaveLength(9);
  });

  it('enforces strict closeout audit flag notes and QBD account settings', () => {
    expect(
      AuditRoCloseoutBodySchema.safeParse({
        batch_date: '2026-12-05',
        audit_status: 'FLAGGED_FOR_OWNER',
      }).success,
    ).toBe(false);

    expect(
      AuditRoCloseoutBodySchema.parse({
        batch_date: '2026-12-05',
        audit_status: 'FLAGGED_FOR_OWNER',
        owner_flag_note: 'Cash drawer $5.00 short on RO #1122',
      }).owner_flag_note,
    ).toContain('$5.00 short');

    expect(
      UpdateShopCloseoutSettingsBodySchema.parse({
        bank_account_name: 'Mechanics Checking',
        include_cogs_journal_in_iif: true,
        cdtfa_sellers_permit_no: 'SR-EA-102-994812',
      }).include_cogs_journal_in_iif,
    ).toBe(true);
  });

  it('validates CDTFA-401-A, Mon–Fri PTO, time-entry, and balanced QBD journal schemas', () => {
    const cdtfa = Cdtfa401ASummaryDtoSchema.parse({
      sellers_permit_no: 'SR-EA-102-994812',
      period_label: '2026-12',
      line_1_total_gross_sales_cents: 242000,
      line_4_sales_for_resale_cents: 64000,
      line_6_non_taxable_labor_cents: 111000,
      line_10_other_deductions_cents: 16300,
      line_11_total_deductions_cents: 191300,
      line_12_net_taxable_sales_cents: 50700,
      line_13_state_tax_cents: 3042,
      line_14_county_tax_cents: 127,
      line_15_local_tax_cents: 507,
      line_16_district_tax_cents: 1014,
      line_17_total_calculated_tax_cents: 4690,
      line_18_excess_tax_collected_cents: 0,
      line_19_total_tax_due_cents: 4690,
      collected_tax_cents: 4690,
      combined_rate_ppm: 92500,
    });
    expect(cdtfa.line_19_total_tax_due_cents).toBe(4690);

    expect(
      CreatePtoRequestBodySchema.parse({
        pto_type: 'VACATION',
        request_date: '2026-12-08',
        hours_requested: 4,
        reason: 'Family dentist appointment',
      }).hours_requested,
    ).toBe(4);

    expect(
      BookkeeperCreateTimeEntryBodySchema.safeParse({
        user_id: UUID_1,
        entry_kind: 'SHIFT_CLOCK',
        started_at: '2026-12-05T17:00:00.000Z',
        ended_at: '2026-12-05T08:00:00.000Z',
        override_reason: 'Invalid range',
      }).success,
    ).toBe(false);

    expect(
      ShopPayrollV126SettingsSchema.parse({
        shop_id: UUID_1,
        cadence: 'WEEKLY',
        week_start_day: 1,
        biweekly_anchor_date: null,
        overtime_threshold_minutes: 2400,
        overtime_multiplier_bps: 15000,
        ca_226_2_enabled: true,
        minimum_wage_cents: 1650,
        flag_attribution_mode: 'FLAG_ON_COMPLETE',
        default_export_provider: 'ADP',
        adp_company_code: 'GM1',
        adp_batch_id: 'WK01',
        workweek_days: [1, 2, 3, 4, 5],
        payday_offset_days: 7,
        prep_cutoff_day: 1,
        sick_frontload_minutes: 2400,
        sick_reset_month: 1,
        sick_reset_day: 1,
        sick_allow_rollover: false,
        sick_waiting_period_days: 90,
        vacation_milestones: [
          { min_years: 0, annual_hours: 0 },
          { min_years: 1, annual_hours: 40 },
          { min_years: 3, annual_hours: 80 },
          { min_years: 5, annual_hours: 120 },
        ],
        vacation_cap_multiplier_bps: 15000,
        adp_sick_code: 'SICK',
        adp_vacation_code: 'VAC',
        updated_at: '2026-12-05T12:00:00.000Z',
      }).sick_allow_rollover,
    ).toBe(false);

    const journal = QbdPayrollJournalResponseSchema.parse({
      payroll_period_id: UUID_1,
      period_start: '2026-11-30',
      period_end: '2026-12-04',
      payday_date: '2026-12-11',
      status: 'LOCKED',
      total_debits_cents: 150000,
      total_credits_cents: 150000,
      balanced: true,
      lines: [
        {
          account_name: 'Wages Expense - Technicians',
          memo: 'Weekly Mon–Fri Tech Payroll',
          debit_cents: 150000,
          credit_cents: 0,
        },
        {
          account_name: 'Payroll Clearing / Wages Payable',
          memo: 'Net Gross Payroll Clearing',
          debit_cents: 0,
          credit_cents: 150000,
        },
      ],
    });
    expect(journal.balanced).toBe(true);
  });
});
