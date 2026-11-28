import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AuthorizedTeardownMetaSchema,
  CreateJobIntelPlaybookBodySchema,
  CreateMarketplaceOrderBodySchema,
  CreateSupplierPartReviewBodySchema,
  ExternalDeepLinkLauncher,
  NhtsaVehicleProvider,
  PortalApprovalDTOSchema,
  PublicVirtualDiagnosisDTOSchema,
  ShopComplianceProfileSchema,
  SparseInspectionItemPatchSchema,
  TeardownMetaSchema,
  TenantSecretCryptoError,
  buildApprovalCopyPayload,
  buildSmsShareUri,
  buildVirtualDiagnosisDisclaimer,
  classifyDriverDtc,
  classifySaeJ2012Dtc,
  decryptTenantSecret,
  encryptTenantSecret,
  evaluateVirtualSymptomTriage,
  findDriverSymptomRule,
  mergeSparseInspectionItem,
  normalizeVin,
  parseEncryptionKeyringFromEnv,
  rotateTenantSecret,
  toPortalApprovalDTO,
  toPublicVirtualDiagnosisDTO,
  validateVinCheckDigit,
} from '../src/index.js';

const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SHOP_ID = '22222222-2222-4222-8222-222222222222';
const VENDOR_ID = '33333333-3333-4333-8333-333333333333';
const RO_ID = '44444444-4444-4444-8444-444444444444';
const REV_ID = '55555555-5555-4555-8555-555555555555';
const JOB_ID = '66666666-6666-4666-8666-666666666666';
const LINE_ID = '77777777-7777-4777-8777-777777777777';
const DVI_ITEM_ID = '88888888-8888-4888-8888-888888888888';
const MEDIA_ID = '99999999-9999-4999-8999-999999999999';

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

describe('@openmechanic/contracts', () => {
  describe('TeardownMetaSchema & ShopComplianceProfileSchema', () => {
    it('enforces all 5 16 CCR § 3353(c) teardown fields', () => {
      const valid = TeardownMetaSchema.parse({
        teardown_cost_cents: 15000,
        reassembly_cost_cents: 25000,
        destroyed_parts_cents: 4500,
        max_reassembly_hours: 3.5,
        non_restorable_ack: true,
      });
      expect(valid.non_restorable_ack).toBe(true);
      expect(AuthorizedTeardownMetaSchema.parse(valid).non_restorable_ack).toBe(true);

      expect(() =>
        TeardownMetaSchema.parse({
          teardown_cost_cents: 15000,
          reassembly_cost_cents: 25000,
          destroyed_parts_cents: 4500,
          max_reassembly_hours: 3.5,
        }),
      ).toThrow();

      expect(() =>
        AuthorizedTeardownMetaSchema.parse({
          ...valid,
          non_restorable_ack: false,
        }),
      ).toThrow();
    });

    it('validates ShopComplianceProfileSchema', () => {
      const profile = ShopComplianceProfileSchema.parse({
        compliance_profile: 'CA_BAR',
        state_code: 'ca',
        state_reg_label: 'BAR ARD #',
        state_reg_number: 'ARD00291827',
        epa_number: 'CAL000123456',
        warranty_terms_text: '12 months / 12,000 miles parts and labor.',
        shop_supplies_disclosure_text: 'All consumables itemized.',
        allow_unitemized_shop_supplies: false,
        require_odometer_out: true,
      });
      expect(profile.state_code).toBe('CA');
    });
  });

  describe('SparseInspectionItemPatchSchema & per-field LWW merge (S-03)', () => {
    it('requires dirty tech field + matching field_updated_at and blocks advisor fields', () => {
      expect(() =>
        SparseInspectionItemPatchSchema.parse({
          field_updated_at: {},
        }),
      ).toThrow();

      expect(() =>
        SparseInspectionItemPatchSchema.parse({
          condition: 'URGENT',
          field_updated_at: {},
        }),
      ).toThrow();

      expect(() =>
        SparseInspectionItemPatchSchema.parse({
          condition: 'URGENT',
          advisor_note: 'Should be rejected',
          field_updated_at: { condition: '2026-11-26T10:00:00Z' },
        }),
      ).toThrow();
    });

    it('merges non-overlapping tech fields independently without clobbering sibling or advisor fields', () => {
      const base = {
        condition: 'UNCHECKED' as const,
        measurement_text: null,
        tech_note: 'Initial pad check',
        advisor_note: 'Customer asked about squeak',
        suggested_canned_job_id: JOB_ID,
        field_updated_at: {
          tech_note: '2026-11-26T10:00:00Z',
        },
        updated_by_device_id: 'tablet-1',
        version: 1,
      };

      const step1 = mergeSparseInspectionItem(base, {
        condition: 'URGENT',
        field_updated_at: { condition: '2026-11-26T10:01:00Z' },
        updated_by_device_id: 'tablet-1',
      });
      expect(step1.next.condition).toBe('URGENT');
      expect(step1.next.tech_note).toBe('Initial pad check');
      expect(step1.next.advisor_note).toBe('Customer asked about squeak');

      // Stale tech_note patch arrives later with older timestamp -> ignored without clobbering measurement_text
      const step2 = mergeSparseInspectionItem(step1.next, {
        measurement_text: '2mm',
        tech_note: 'Stale note',
        field_updated_at: {
          measurement_text: '2026-11-26T10:02:00Z',
          tech_note: '2026-11-26T09:59:00Z',
        },
        updated_by_device_id: 'tablet-2',
      });
      expect(step2.appliedFields).toEqual(['measurement_text']);
      expect(step2.staleFields).toEqual(['tech_note']);
      expect(step2.next.condition).toBe('URGENT');
      expect(step2.next.measurement_text).toBe('2mm');
      expect(step2.next.tech_note).toBe('Initial pad check');
      expect(step2.next.advisor_note).toBe('Customer asked about squeak');
    });
  });

  describe('PortalApprovalDTO strict projection & redaction (Guardrail #7 / S-02)', () => {
    it('strips unit_cost_cents, core_cost_cents, vendor_id, GP%, and tech_note and rejects unstripped payloads', () => {
      const rawSource = {
        shop: {
          name: 'Apex Auto Care',
          phone: '+14155550100',
          address: '123 Main St, San Jose, CA',
          state_reg_label: 'BAR ARD #',
          state_reg_number: 'ARD123456',
          epa_number: 'EPA987',
          warranty_terms_text: '24mo/24k',
          shop_supplies_disclosure_text: 'Itemized',
          compliance_profile: 'CA_BAR',
          encrypted_provider_secrets_jsonb: { secret: 'must-strip' },
        },
        customer: {
          first_name: 'Jane',
          last_name: 'Doe',
          email: 'jane@example.com',
          fleet_credit_limit_cents: 500000,
        },
        vehicle: {
          year: 2021,
          make: 'Honda',
          model: 'Civic',
          trim: 'EX',
          vin: '19XFC2F79ME000001',
          license_plate: '8ABC123',
          odometer_unit: 'MI',
          override_labor_rate_cents: 16500,
        },
        ro: {
          id: RO_ID,
          ro_number: 1042,
          customer_concern: 'Squealing brakes',
          is_teardown: false,
          teardown_meta_jsonb: null,
          old_parts_return_pref: 'NOT_REQUESTED',
          promised_at: '2026-11-27T17:00:00Z',
          odometer_in: 45210,
        },
        revision: {
          id: REV_ID,
          revision_number: 1,
          revision_type: 'INITIAL_ESTIMATE',
          status: 'SENT',
          parts_subtotal_cents: 18000,
          labor_subtotal_cents: 24000,
          sublet_subtotal_cents: 0,
          fees_subtotal_cents: 0,
          cores_subtotal_cents: 3500,
          discount_cents: 0,
          tax_cents: 1935,
          grand_total_cents: 47435,
          created_at: '2026-11-26T12:00:00Z',
          parts_gp_percent: 62.5,
        },
        dvi_items: [
          {
            id: DVI_ITEM_ID,
            category: 'Brakes',
            label: 'Front Brake Pads',
            sort_order: 1,
            condition: 'URGENT',
            measurement_text: '2mm',
            advisor_note: 'Front pads worn to minimum thickness.',
            tech_note: 'INTERNAL: rotor hat rusted, took 20 mins with air hammer',
            media: [
              {
                id: MEDIA_ID,
                inspection_item_id: DVI_ITEM_ID,
                media_type: 'PHOTO',
                url: 'https://shop.example.com/media/pad.jpg',
                thumb_url: 'https://shop.example.com/media/pad-thumb.jpg',
                duration_sec: null,
                s3_key: 'internal/s3/key.jpg',
              },
            ],
          },
        ],
        jobs: [
          {
            id: JOB_ID,
            option_group_id: null,
            option_tier: 'SINGLE',
            title: 'Front Brake Pad & Rotor Replacement',
            customer_description: 'Replace front pads and rotors',
            approval_status: 'PENDING',
            sort_order: 1,
            gp_percent: 58.2,
            line_items: [
              {
                id: LINE_ID,
                line_type: 'PART',
                part_condition: 'NEW',
                description: 'Ceramic Front Brake Pad Set',
                sku: 'D1811',
                brand: 'Akebono',
                qty: 1,
                billed_hours: 0,
                flagged_hours: 1.5,
                unit_cost_cents: 4200,
                core_cost_cents: 1500,
                vendor_id: VENDOR_ID,
                gp_percent: 76.67,
                gp_bps: 7667,
                tech_note: 'Keep secret',
                unit_price_cents: 18000,
                core_price_cents: 3500,
                discount_cents: 0,
                line_subtotal_cents: 18000,
                is_taxable: true,
                sort_order: 1,
              },
            ],
          },
        ],
        expires_at: '2026-12-03T12:00:00Z',
      };

      const sanitized = toPortalApprovalDTO(rawSource);
      const keys = collectKeysRecursive(sanitized);

      for (const forbidden of [
        'unit_cost_cents',
        'core_cost_cents',
        'vendor_id',
        'gp_percent',
        'gp_bps',
        'parts_gp_percent',
        'tech_note',
        'flagged_hours',
        'encrypted_provider_secrets_jsonb',
        'override_labor_rate_cents',
        's3_key',
      ]) {
        expect(keys.has(forbidden)).toBe(false);
      }

      expect(JSON.stringify(sanitized)).not.toContain('air hammer');
      expect(sanitized.dvi_items[0]?.advisor_note).toBe(
        'Front pads worn to minimum thickness.',
      );

      // Direct parse with leaked fields MUST fail strict schema
      const leaked = structuredClone(sanitized) as unknown as {
        jobs: Array<{ line_items: Array<Record<string, unknown>> }>;
      };
      leaked.jobs[0]!.line_items[0]!.unit_cost_cents = 4200;
      expect(PortalApprovalDTOSchema.safeParse(leaked).success).toBe(false);
    });
  });

  describe('AES-256-GCM Tenant Secret Crypto & Keyring Rotation (Guardrail #7)', () => {
    const key1 = randomBytes(32).toString('base64');
    const key2 = randomBytes(32).toString('hex');

    it('encrypts, decrypts, rotates keys, and fails on cross-tenant AAD tamper', () => {
      const keyring = parseEncryptionKeyringFromEnv({
        ENCRYPTION_KEYRING_JSON: JSON.stringify({
          activeKeyId: 'k1',
          keys: { k1: key1, k2: key2 },
        }),
      });

      const secretPayload = JSON.stringify({
        apiKey: 'pt_live_secret_12345',
        partnerCode: 'SHOP-99',
      });

      const envelope = encryptTenantSecret(secretPayload, {
        shopId: SHOP_ID,
        entityId: VENDOR_ID,
        keyring,
      });

      expect(envelope.encryption_key_id).toBe('k1');
      expect(envelope.aad).toBe(`${SHOP_ID}:${VENDOR_ID}`);

      const decrypted = decryptTenantSecret(envelope, {
        shopId: SHOP_ID,
        entityId: VENDOR_ID,
        keyring,
      });
      expect(decrypted).toBe(secretPayload);

      // Cross-tenant AAD verification fails
      expect(() =>
        decryptTenantSecret(envelope, {
          shopId: OTHER_SHOP_ID,
          entityId: VENDOR_ID,
          keyring,
        }),
      ).toThrow(TenantSecretCryptoError);

      // Tampering envelope.aad string even with forged header fails GCM auth tag
      expect(() =>
        decryptTenantSecret(
          { ...envelope, aad: `${OTHER_SHOP_ID}:${VENDOR_ID}` },
          { shopId: OTHER_SHOP_ID, entityId: VENDOR_ID, keyring },
        ),
      ).toThrow(TenantSecretCryptoError);

      // Rotate to k2
      const rotated = rotateTenantSecret(envelope, {
        shopId: SHOP_ID,
        entityId: VENDOR_ID,
        keyring: { activeKeyId: 'k2', keys: keyring.keys },
      });
      expect(rotated.encryption_key_id).toBe('k2');
      expect(
        decryptTenantSecret(rotated, {
          shopId: SHOP_ID,
          entityId: VENDOR_ID,
          keyring: { activeKeyId: 'k2', keys: keyring.keys },
        }),
      ).toBe(secretPayload);
    });
  });

  describe('NhtsaVehicleProvider, Deep Links & SMS Helper', () => {
    it('validates VIN check digits cleanly', () => {
      expect(normalizeVin(' 1hgcm82633a004352 ')).toBe('1HGCM82633A004352');
      expect(validateVinCheckDigit('1HGCM82633A004352')).toBe(true);
      expect(validateVinCheckDigit('1HGCM82603A004352')).toBe(false);
    });

    it('decodes VIN & recalls from NHTSA responses and falls back gracefully on timeout', async () => {
      const provider = new NhtsaVehicleProvider({
        timeoutMs: 2500,
        fetchFn: (async (url: string | URL | Request) => {
          const urlStr = String(url);
          if (urlStr.includes('DecodeVinValues')) {
            return new Response(
              JSON.stringify({
                Results: [
                  {
                    ModelYear: '2003',
                    Make: 'HONDA',
                    Model: 'Accord',
                    Trim: 'EX',
                    DisplacementL: '2.4',
                    EngineCylinders: '4',
                    FuelTypePrimary: 'Gasoline',
                    DriveType: 'FWD',
                    ErrorCode: '0',
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              results: [
                {
                  NHTSACampaignNumber: '20V123000',
                  Component: 'AIR BAGS',
                  Summary: 'Takata recall',
                },
              ],
            }),
            { status: 200 },
          );
        }) as typeof fetch,
      });

      const decoded = await provider.decodeVin('1HGCM82633A004352');
      expect(decoded.decoded).toBe(true);
      expect(decoded.year).toBe(2003);
      expect(decoded.make).toBe('HONDA');
      expect(decoded.model).toBe('Accord');

      const alerts = await provider.getSafetyAlerts({
        year: 2003,
        make: 'HONDA',
        model: 'Accord',
      });
      expect(alerts.recalls).toHaveLength(1);
      expect(alerts.vinSpecificRecallVerified).toBe(false);

      // Timeout simulation with AbortController
      const slowProvider = new NhtsaVehicleProvider({
        timeoutMs: 15,
        fetchFn: ((_url: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('The operation was aborted');
              err.name = 'AbortError';
              reject(err);
            });
          })) as typeof fetch,
      });

      const fallback = await slowProvider.decodeVin('1HGCM82633A004352');
      expect(fallback.decoded).toBe(false);
      expect(fallback.fallbackReason).toContain('timed out');
    });

    it('builds safe external deep links and zero-config sms: URIs', () => {
      const launcher = new ExternalDeepLinkLauncher();
      const links = launcher.buildAllLinks(
        {
          vin: '1HGCM82633A004352',
          year: 2003,
          make: 'Honda',
          model: 'Accord',
        },
        'p0420',
      );
      expect(links).toHaveLength(3);
      expect(links.every((l) => l.url.startsWith('https://'))).toBe(true);
      expect(links[0]?.url).toContain('dtc=P0420');

      const smsPayload = buildApprovalCopyPayload({
        toPhoneE164: '+14155550199',
        shopName: 'Apex Auto',
        roNumber: 1042,
        vehicleLabel: '2021 Honda Civic',
        approvalUrl: 'https://shop.local/approve/abc123',
        totalFormatted: '$474.35',
      });
      expect(smsPayload.smsUri).toMatch(/^sms:\+14155550199\?&body=/);
      expect(buildSmsShareUri({
        toPhoneE164: '+14155550199',
        shopName: 'Apex Auto',
        roNumber: 1042,
        vehicleLabel: '2021 Honda Civic',
        approvalUrl: 'https://shop.local/approve/abc123',
      })).toContain('RO%20%231042');
    });
  });

  describe('V1.7 Marketplace & Job Intelligence Schemas', () => {
    it('enforces CC-BY-SA attribution and OEM-DTC make scoping on playbooks', () => {
      expect(() =>
        CreateJobIntelPlaybookBodySchema.parse({
          job_keyword: 'catalyst',
          title: 'Catalyst check',
          source_type: 'COMMUNITY_CC_BY_SA',
        }),
      ).toThrow();

      expect(() =>
        CreateJobIntelPlaybookBodySchema.parse({
          dtc_code: 'P1450',
          job_keyword: 'evap',
          title: 'EVAP bleed check',
          source_type: 'SHOP_AUTHORED',
        }),
      ).toThrow();

      const valid = CreateJobIntelPlaybookBodySchema.parse({
        make: 'Ford',
        dtc_code: 'p1450',
        job_keyword: 'evap',
        title: 'Ford EVAP canister purge fault check',
        source_type: 'COMMUNITY_CC_BY_SA',
        attribution_text: 'CC-BY-SA 4.0 OpenGarage Contributors',
      });
      expect(valid.dtc_code).toBe('P1450');

      expect(classifySaeJ2012Dtc('p0420')).toEqual({
        code: 'P0420',
        system: 'POWERTRAIN',
        is_generic: true,
        subsystem_hint: 'Auxiliary Emissions Controls',
      });
      expect(classifySaeJ2012Dtc('P1450')?.is_generic).toBe(false);
    });

    it('validates marketplace order and supplier review contracts', () => {
      const order = CreateMarketplaceOrderBodySchema.parse({
        vendor_id: VENDOR_ID,
        ro_id: RO_ID,
        lines: [
          {
            sku: 'ACD-PF63E',
            description: 'Oil filter',
            qty_ordered: 2,
            unit_cost_cents: 685,
          },
        ],
      });
      expect(order.delivery_method).toBe('HOTSHOT_VAN');

      const review = CreateSupplierPartReviewBodySchema.parse({
        purchase_order_id: RO_ID,
        rating: 5,
        fitment_ok: true,
        delivery_on_time: true,
        comeback_flag: false,
      });
      expect(review.rating).toBe(5);
    });
  });

  describe('V1.9 Virtual Triage, CA BAR Disclaimer & PublicVirtualDiagnosisDTO Firewall', () => {
    it('escalates to DO_NOT_DRIVE on follow-up or NHTSA parkIt/parkOutside recall and enforces CA BAR disclaimer', () => {
      const rule = findDriverSymptomRule('brakes-squealing')!;
      expect(rule.base_safety_level).toBe('SERVICE_SOON');

      const escalatedFollowup = evaluateVirtualSymptomTriage({
        rule,
        followupAnswers: { pedal_soft: true },
        dtcCode: 'P0420',
      });
      expect(escalatedFollowup.safety_level).toBe('DO_NOT_DRIVE');
      expect(escalatedFollowup.dtc_classification?.code).toBe('P0420');

      const escalatedRecall = evaluateVirtualSymptomTriage({
        rule,
        nhtsaRecalls: [{ parkOutside: true }],
      });
      expect(escalatedRecall.safety_level).toBe('DO_NOT_DRIVE');
      expect(escalatedRecall.escalated_by_recall).toBe(true);

      const oemDtc = classifyDriverDtc('P1450');
      expect(oemDtc?.is_generic).toBe(false);
      expect(oemDtc?.consumer_summary).toContain('hands-on shop scan verification');

      const disclaimer = buildVirtualDiagnosisDisclaimer('CA_BAR');
      expect(disclaimer.binding).toBe(false);
      expect(disclaimer.text).toContain('16 CCR § 3353');
      expect(disclaimer.text).toContain('9884.9');
    });

    it('validates PublicVirtualDiagnosisDTO and blocks forbidden wholesale or PII keys', () => {
      const rule = findDriverSymptomRule('brakes-squealing')!;
      const disclaimer = buildVirtualDiagnosisDisclaimer('CA_BAR');
      const base = {
        diagnosis_id: RO_ID,
        shop_slug: 'bayshore-garage',
        symptom_id: rule.id,
        symptom_label: rule.label,
        category: rule.category,
        safety_level: 'SERVICE_SOON',
        safety_headline: rule.safety_headline,
        safety_guidance: rule.safety_guidance,
        followup_answers: { pedal_soft: false },
        vehicle: {
          year: 2019,
          make: 'Honda',
          model: 'Accord',
          trim: 'EX-L',
          engine: '1.5L Turbo I4',
          vin_provided: true,
        },
        dtc_classification: null,
        nhtsa_recalls: [],
        possible_systems: [...rule.possible_systems],
        recommended_inspection: rule.recommended_inspection,
        part_tiers: [
          {
            option_tier: 'GOOD',
            brand_tier: 'ECONOMY',
            label: 'Economy Service Kit',
            part_condition_label: 'Aftermarket Economy',
            warranty_label: '12 mo / 12,000 mi',
            labor_hours_min: 1.2,
            labor_hours_max: 1.8,
            parts_min_cents: 9400,
            parts_max_cents: 22400,
            labor_min_cents: 22200,
            labor_max_cents: 33300,
            tax_min_cents: 870,
            tax_max_cents: 2072,
            total_min_cents: 32470,
            total_max_cents: 57772,
          },
          {
            option_tier: 'BETTER',
            brand_tier: 'OE_EQUIVALENT',
            label: 'OE-Equivalent Kit',
            part_condition_label: 'OE-Equivalent Ceramic',
            warranty_label: '24 mo / 24,000 mi',
            labor_hours_min: 1.2,
            labor_hours_max: 1.8,
            parts_min_cents: 12000,
            parts_max_cents: 28700,
            labor_min_cents: 22200,
            labor_max_cents: 33300,
            tax_min_cents: 1110,
            tax_max_cents: 2655,
            total_min_cents: 35310,
            total_max_cents: 64655,
          },
          {
            option_tier: 'BEST',
            brand_tier: 'OEM',
            label: 'Genuine OEM Kit',
            part_condition_label: 'Factory OEM Parts',
            warranty_label: '24 mo / 24,000 mi',
            labor_hours_min: 1.2,
            labor_hours_max: 1.8,
            parts_min_cents: 16200,
            parts_max_cents: 38700,
            labor_min_cents: 22200,
            labor_max_cents: 33300,
            tax_min_cents: 1499,
            tax_max_cents: 3580,
            total_min_cents: 39899,
            total_max_cents: 75580,
          },
        ],
        legal_disclaimer: disclaimer,
        generated_at: '2026-11-27T18:00:00Z',
      };

      const parsed = toPublicVirtualDiagnosisDTO(base);
      expect(PublicVirtualDiagnosisDTOSchema.parse(parsed).part_tiers).toHaveLength(3);

      expect(() =>
        toPublicVirtualDiagnosisDTO({
          ...base,
          part_tiers: [{ ...base.part_tiers[0]!, unit_cost_cents: 4500 }],
        }),
      ).toThrow(/unit_cost_cents/);

      expect(() =>
        toPublicVirtualDiagnosisDTO({
          ...base,
          phone_e164: '+14155550199',
        }),
      ).toThrow(/phone_e164/);
    });
  });
});
