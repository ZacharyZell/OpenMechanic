import { describe, expect, it } from 'vitest';
import {
  CreateLoanerAgreementBodySchema,
  CreateShuttleRequestBodySchema,
  FALLBACK_INERT_SIGNATURE_SVG,
  PublicKioskShopInfoDtoSchema,
  PublicKioskSubmitBodySchema,
  ReturnLoanerAgreementBodySchema,
  SubmitKioskDropoffBodySchema,
  WalkaroundPhotoItemSchema,
  isSafeWalkaroundPhotoUrl,
  sanitizeSignatureSvgForRender,
  validateAndSanitizeSignatureSvg,
} from '../src/index.js';

const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const VEH_ID = '22222222-2222-4222-8222-222222222222';
const CUST_ID = '33333333-3333-4333-8333-333333333333';

const VALID_SIG_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 60" width="240" height="60"><path d="M10 40 L45 18 L90 42" fill="none" stroke="#111111" stroke-width="2" stroke-linecap="round"/></svg>';

describe('V1.22 Kiosk SVG Firewall, Walkaround Photos, Loaner & Shuttle Contracts', () => {
  it('accepts valid geometry-only signature SVG and rejects XSS/XXE/obfuscated SVG vectors', () => {
    const valid = validateAndSanitizeSignatureSvg(VALID_SIG_SVG);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.sanitizedSvg).toContain('<path ');
    }

    for (const evil of [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0" onclick="alert(1)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0" onload="fetch(1)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"/></foreignObject></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.a{background:url(https://evil)}</style></svg>',
      '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg"/>',
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>',
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0">&#x3c;script&#x3e;</path></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="javascript:alert(1)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><use xlink:href="#x"/></svg>',
      `<svg xmlns="http://www.w3.org/2000/svg"><path d="${'M0 0 '.repeat(4000)}"/></svg>`,
    ]) {
      const check = validateAndSanitizeSignatureSvg(evil);
      expect(check.ok).toBe(false);
      expect(sanitizeSignatureSvgForRender(evil)).toBe(FALLBACK_INERT_SIGNATURE_SVG);
    }
  });

  it('enforces safe walkaround photo URIs and strict public/staff kiosk, loaner, and shuttle schemas', () => {
    expect(isSafeWalkaroundPhotoUrl('/api/v1/media/photo-1.jpg')).toBe(true);
    expect(isSafeWalkaroundPhotoUrl('https://cdn.example.com/walkaround/1.webp')).toBe(true);
    expect(isSafeWalkaroundPhotoUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);

    for (const unsafe of [
      'data:image/svg+xml;base64,PHN2Zz4=',
      'javascript:alert(1)',
      'http://internal.local/secret.jpg',
      '//evil.example/a.png',
      '/api/v1/../../../etc/passwd',
    ]) {
      expect(isSafeWalkaroundPhotoUrl(unsafe)).toBe(false);
      expect(() =>
        WalkaroundPhotoItemSchema.parse({ label: 'Front', url_or_key: unsafe }),
      ).toThrow();
    }

    const kioskSubmit = SubmitKioskDropoffBodySchema.parse({
      customer_name: 'Jordan Morales',
      customer_phone: '+14155550188',
      vehicle_year: 2021,
      vehicle_make: 'Subaru',
      vehicle_model: 'Outback',
      concern_summary: 'Check engine light flashing above 50 mph.',
      walkaround_photos: [{ label: 'Rear Bumper', url_or_key: '/api/v1/media/bumper.jpg' }],
      signature_svg: VALID_SIG_SVG,
      authorization_accepted: true,
    });
    expect(PublicKioskSubmitBodySchema.parse(kioskSubmit).authorized_diag_cents).toBe(0);

    expect(() =>
      PublicKioskShopInfoDtoSchema.parse({
        shop_id: SHOP_ID,
        public_slug: 'bay-auto',
        name: 'Bay Auto',
        phone: '+14155550100',
        address: '100 Main St',
        timezone: 'America/Los_Angeles',
        state_code: 'CA',
        warranty_terms_text: '12mo/12k',
        business_hours_jsonb: {},
        logo_url: null,
        kiosk_enabled: true,
        pending_dropoff_count: 2,
        unit_cost_cents: 1200, // strict must reject
      }),
    ).toThrow();

    expect(
      CreateLoanerAgreementBodySchema.parse({
        loaner_vehicle_id: VEH_ID,
        customer_id: CUST_ID,
        driver_license_number: 'D7492018',
        driver_license_state: 'CA',
        driver_license_expires_date: '2028-06-01',
        customer_insurance_carrier: 'State Farm',
        customer_insurance_policy_no: 'SF-9920144',
        customer_insurance_expires_date: '2027-04-01',
        due_back_at: '2026-12-03T17:00:00.000Z',
        signature_svg: VALID_SIG_SVG,
      }).driver_license_state,
    ).toBe('CA');

    expect(
      ReturnLoanerAgreementBodySchema.parse({
        odometer_in: 18590,
        fuel_in_pct: 75,
        damage_fee_cents: 0,
      }).fuel_in_pct,
    ).toBe(75);

    expect(() =>
      CreateShuttleRequestBodySchema.parse({
        passenger_name: 'Marcus Sterling',
        passenger_phone: '+14155550191',
        direction: 'DROP_OFF',
        pickup_address: 'Shop',
        dropoff_address: '880 Rowland Blvd',
        scheduled_window_start: '2026-12-02T15:00:00.000Z',
        scheduled_window_end: '2026-12-02T14:00:00.000Z',
      }),
    ).toThrow();
  });
});
