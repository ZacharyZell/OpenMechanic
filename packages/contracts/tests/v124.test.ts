import { describe, expect, it } from 'vitest';
import {
  CsvDryRunBodySchema,
  IdempotencyScopeValues,
  IntegrationPreflightItemSchema,
  InventoryMovementTypeValues,
  PrintCalibrationFormatSchema,
  PrintCalibrationPayloadSchema,
  RoleCodeValues,
  RunBackupDrillBodySchema,
  RunBackupDrillResponseSchema,
} from '../src/index.js';

const SHOP_ID = '01933c9e-1111-7000-8000-000000000001';
const DRILL_ID = '01933c9e-4444-7000-8000-000000000001';
const VALID_SHA = 'a'.repeat(64);
const NOW_ISO = '2026-12-01T12:00:00.000Z';

describe('V1.24 Go-Live Hardening & Production Readiness Contracts', () => {
  it('preserves canonical enum counts untouched', () => {
    expect(RoleCodeValues).toHaveLength(6);
    expect(IdempotencyScopeValues).toHaveLength(11);
    expect(InventoryMovementTypeValues).toHaveLength(9);
  });

  it('rejects secret/raw credential fields on IntegrationPreflightItemSchema (.strict())', () => {
    const valid = IntegrationPreflightItemSchema.parse({
      provider: 'twilio',
      label: 'Twilio SMS',
      category: 'MESSAGING',
      configured: true,
      is_active: true,
      status: 'CONFIGURED',
      masked_preview: 'AC••••••••1234',
      last_verified_at: NOW_ISO,
      fix_href: '/counter/settings?tab=byo_integrations',
    });
    expect(valid.provider).toBe('twilio');

    expect(
      IntegrationPreflightItemSchema.safeParse({
        ...valid,
        encrypted_config_jsonb: { ciphertext: 'secret' },
      }).success,
    ).toBe(false);

    expect(
      IntegrationPreflightItemSchema.safeParse({
        ...valid,
        auth_token: 'raw-secret-token',
      }).success,
    ).toBe(false);
  });

  it('validates strict backup drill, CSV dry-run, and print calibration schemas', () => {
    const body = RunBackupDrillBodySchema.parse({});
    expect(body.simulate_tamper).toBe(false);

    const drillResp = RunBackupDrillResponseSchema.parse({
      drill: {
        id: DRILL_ID,
        shop_id: SHOP_ID,
        backup_job_id: null,
        encryption_algo: 'AES-256-GCM',
        sha256_checksum: VALID_SHA,
        verified_table_counts: { customers: 2, vehicles: 2, repair_orders: 10 },
        restore_duration_ms: 12,
        status: 'PASSED',
        error_summary: null,
        run_by_user_id: null,
        verified_at: NOW_ISO,
      },
      in_memory_only: true,
      tamper_detected: false,
      encrypted_envelope_meta: {
        version: 1,
        algorithm: 'aes-256-gcm',
        encryption_key_id: 'key-v1',
        aad: `${SHOP_ID}:backup-drill`,
        ciphertext_byte_size: 1024,
      },
    });
    expect(drillResp.tamper_detected).toBe(false);

    expect(
      CsvDryRunBodySchema.safeParse({
        dataset: 'CUSTOMERS',
        csv_text: 'first_name,last_name,email\nAlex,Rivera,alex@example.com',
      }).success,
    ).toBe(true);

    expect(
      CsvDryRunBodySchema.safeParse({
        dataset: 'INVOICES',
        csv_text: 'id\n1',
      }).success,
    ).toBe(false);

    expect(PrintCalibrationFormatSchema.parse('key_tag')).toBe('key_tag');
    expect(PrintCalibrationFormatSchema.safeParse('poster_a1').success).toBe(false);

    const calibration = PrintCalibrationPayloadSchema.parse({
      format: 'oil_sticker',
      label: '2"x2" Oil Change Sticker',
      dimensions_mm: { width: 50.8, height: 50.8 },
      dimensions_in: { width: 2, height: 2 },
      shop_header: {
        name: 'Bay Area Auto Service',
        phone: '+14155550100',
        address: '100 Main St, Novato, CA',
        state_reg_label: 'BAR ARD #',
        state_reg_number: 'ARD-001',
        epa_number: null,
        public_slug: 'bay-area-auto',
      },
      sample_payload: { next_service_miles: 69250 },
      calibration_marks: ['0mm', '50.8mm'],
      printer_profile_hints: ['203 DPI thermal transfer'],
      generated_at: NOW_ISO,
    });
    expect(calibration.dimensions_in.width).toBe(2);
  });
});
