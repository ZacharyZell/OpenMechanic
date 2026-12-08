import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ApplyRoPromoBodySchema,
  AuthorizedTeardownMetaSchema,
  CommitCycleCountBodySchema,
  CommitTimecardScanBodySchema,
  CommitTimecardScanResponseSchema,
  ExportTimecardScanBodySchema,
  TimecardScanResponseSchema,
  CreateCampaignBodySchema,
  CreateJobIntelPlaybookBodySchema,
  CreateMarketplaceOrderBodySchema,
  CreatePromoCouponBodySchema,
  CreateSupplierPartReviewBodySchema,
  CreateTerminalPaymentIntentBodySchema,
  CreateTimeOffBodySchema,
  CreateTireDotRegistrationBodySchema,
  CreateWholesalerPunchoutBodySchema,
  EmployeeDayScheduleInputSchema,
  ExternalDeepLinkLauncher,
  IdempotencyScopeValues,
  ImportWholesalerCartBodySchema,
  NhtsaVehicleProvider,
  PortalApprovalDTOSchema,
  PublicShopDetailDTOSchema,
  PublicShopSpecialDTOSchema,
  PublicUnsubscribeStatusDTOSchema,
  PublicVirtualDiagnosisDTOSchema,
  QboSyncBodySchema,
  SafeHttpUrlSchema,
  SendInboxMessageBodySchema,
  ShopComplianceProfileSchema,
  ShopIntegrationProviderValues,
  SparseInspectionItemPatchSchema,
  TeardownMetaSchema,
  TenantSecretCryptoError,
  TriggerNhtsaSyncBodySchema,
  UpsertNhtsaSyncScheduleBodySchema,
  UpsertRoProcedureProgressBodySchema,
  CommercialHydrateBodySchema,
  CreateConfirmedFixBodySchema,
  CreateRepairProcedureBodySchema,
  CreateWiringDiagramBodySchema,
  ImportFsmProcedureBodySchema,
  VerifiedFixPartSchema,
  sanitizeWiringSvgForRender,
  validateAndSanitizeWiringSvg,
  QboAccountOptionSchema,
  QboCoaMappingSchema,
  QboOAuthConfigDtoSchema,
  QboOAuthStartBodySchema,
  QboSyncSettingsDtoSchema,
  UpdateQboSyncSettingsBodySchema,
  isValidQboReturnTo,
  normalizeQboReturnTo,
  ApplyStarterPacksRequestSchema,
  OnboardingStepIdSchema,
  OnboardingStepIdValues,
  UpdateOnboardingStateRequestSchema,
  DRIVER_ONBOARDING_STORAGE_KEY,
  DriverOnboardingLocalStateSchema,
  ROLE_ONBOARDING_STEPS_BY_ROLE,
  RoleOnboardingStateResponseSchema,
  TechRoleSignalsSchema,
  UpdateRoleOnboardingRequestSchema,
  isStepValidForRole,
  UpsertScheduleExceptionBodySchema,
  PAYROLL_STATUTORY_DISCLAIMER,
  PayrollCadenceValues,
  PayPlanTypeValues,
  CommissionBasisValues,
  TechTimeEntryKindSchema,
  TechTimeEntryKindValues,
  ShopPayrollSettingsSchema,
  UpdateShopPayrollSettingsBodySchema,
  UpsertEmployeePayPlansBodySchema,
  CreatePayrollPeriodBodySchema,
  AdjustPayrollPeriodLineBodySchema,
  VoidPayrollPeriodBodySchema,
  SelfServiceStubJobLineSchema,
  SelfServicePayStubSummarySchema,
  SelfServicePayStubDetailSchema,
  SelfServiceMyStubsResponseSchema,
  DtcStatusSchema,
  CreateObdScanBodySchema,
  PlateToVinBodySchema,
  buildApprovalCopyPayload,
  buildSmsShareUri,
  buildVirtualDiagnosisDisclaimer,
  classifyDriverDtc,
  classifySaeJ2012Dtc,
  computeEmployeeWeeklyScheduledMinutes,
  decryptTenantSecret,
  encryptTenantSecret,
  evaluateMaintenanceIntervals,
  evaluateVirtualSymptomTriage,
  findDriverSymptomRule,
  formatMinutesWindow,
  formatPromoBadge,
  isTechScheduledForWindow,
  isWithinLegalMarketingWindow,
  isWithinTcpQuietHours,
  mergeSparseInspectionItem,
  nextLegalMarketingWindow,
  normalizeDotTin,
  normalizeSmsComplianceKeyword,
  normalizeVin,
  parseDotTin,
  parseEncryptionKeyringFromEnv,
  parseTimeToMinutes,
  renderCampaignTemplate,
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

  describe('V1.10 Business Scheduler & Campaigns contracts', () => {
    it('preserves all 7 idempotency_keys scopes including BATCH_PAYMENT, CAMPAIGN_SEND, and PROMO_REDEEM', () => {
      for (const scope of [
        'PO_SUBMIT',
        'MARKETPLACE_ORDER',
        'PAYMENT',
        'PORTAL_AUTH',
        'BATCH_PAYMENT',
        'CAMPAIGN_SEND',
        'PROMO_REDEEM',
      ] as const) {
        expect(IdempotencyScopeValues).toContain(scope);
      }
    });

    it('validates schedule exceptions, employee shifts/lunches, and computes weekly productive minutes', () => {
      expect(
        UpsertScheduleExceptionBodySchema.parse({
          exception_date: '2026-12-25',
          exception_type: 'CLOSED',
          label: 'Winter Holiday',
        }).exception_type,
      ).toBe('CLOSED');

      expect(() =>
        UpsertScheduleExceptionBodySchema.parse({
          exception_date: '2026-12-25',
          exception_type: 'CLOSED',
          open_time: '08:00',
          label: 'Bad',
        }),
      ).toThrow();

      expect(() =>
        UpsertScheduleExceptionBodySchema.parse({
          exception_date: '2026-12-24',
          exception_type: 'MODIFIED_HOURS',
          open_time: '14:00',
          close_time: '10:00',
          label: 'Inverted',
        }),
      ).toThrow();

      const shift = EmployeeDayScheduleInputSchema.parse({
        day_of_week: 1,
        is_working: true,
        shift_start_local: '08:00',
        shift_end_local: '17:00',
        lunch_start_local: '12:00',
        lunch_end_local: '13:00',
        primary_bay_label: 'Bay 1',
      });
      expect(computeEmployeeWeeklyScheduledMinutes([shift])).toBe(480);
      expect(parseTimeToMinutes('08:30')).toBe(510);
      expect(formatMinutesWindow(510, 1050)).toBe('08:30-17:30');

      // Zero-config fallback: tech with no explicit schedule rows stays available unless on approved PTO
      expect(
        isTechScheduledForWindow({
          hasExplicitSchedule: false,
          daySchedule: null,
          slotStartMin: 510,
          slotEndMin: 600,
          onApprovedTimeOff: false,
        }),
      ).toBe(true);
      expect(
        isTechScheduledForWindow({
          hasExplicitSchedule: false,
          daySchedule: null,
          slotStartMin: 510,
          slotEndMin: 600,
          onApprovedTimeOff: true,
        }),
      ).toBe(false);

      // Explicit lunch overlap rejects 12:30-14:00 when lunch is 12:00-13:00
      expect(
        isTechScheduledForWindow({
          hasExplicitSchedule: true,
          daySchedule: shift,
          slotStartMin: 12 * 60 + 30,
          slotEndMin: 14 * 60,
          onApprovedTimeOff: false,
        }),
      ).toBe(false);
      // Staggered lunch 14:00-15:00 stays open for 12:30-14:00
      expect(
        isTechScheduledForWindow({
          hasExplicitSchedule: true,
          daySchedule: {
            is_working: true,
            shift_start_local: '08:30',
            shift_end_local: '17:30',
            lunch_start_local: '14:00',
            lunch_end_local: '15:00',
          },
          slotStartMin: 12 * 60 + 30,
          slotEndMin: 14 * 60,
          onApprovedTimeOff: false,
        }),
      ).toBe(true);

      expect(() =>
        CreateTimeOffBodySchema.parse({
          start_date: '2026-12-20',
          end_date: '2026-12-18',
        }),
      ).toThrow();
    });

    it('enforces .strict() zero-PII public specials & unsubscribe DTOs and TCPA quiet hours', () => {
      const coupon = CreatePromoCouponBodySchema.parse({
        code: 'brake25',
        title: '$25 Off Brake Service',
        discount_type: 'FIXED_CENTS',
        discount_value: 2500,
        min_ro_subtotal_cents: 15000,
        show_on_storefront: true,
      });
      expect(coupon.code).toBe('BRAKE25');
      expect(formatPromoBadge('FIXED_CENTS', 2500)).toBe('$25 OFF');
      expect(formatPromoBadge('PERCENT_BPS', 1500)).toBe('15% OFF');

      const special = PublicShopSpecialDTOSchema.parse({
        id: SHOP_ID,
        code: 'BRAKE25',
        title: '$25 Off Brake Service',
        description: null,
        discount_type: 'FIXED_CENTS',
        discount_value: 2500,
        discount_badge: '$25 OFF',
        min_ro_subtotal_cents: 15000,
        max_discount_cents: null,
        applies_to_scope: 'ALL',
        expires_at: null,
      });
      expect(special.code).toBe('BRAKE25');

      expect(() =>
        PublicShopSpecialDTOSchema.parse({
          ...special,
          redemption_count: 5,
        }),
      ).toThrow();

      expect(() =>
        PublicUnsubscribeStatusDTOSchema.parse({
          valid: true,
          shop_name: 'Bayshore Service Center',
          marketing_sms_opt_in: true,
          marketing_email_opt_in: false,
          first_name: 'Elena',
        }),
      ).toThrow();

      const detail = PublicShopDetailDTOSchema.parse({
        shop: {
          shop_id: SHOP_ID,
          public_slug: 'bayshore-service',
          name: 'Bayshore Service',
          phone: '+14085550100',
          address: '101 Main St, San Jose, CA 95112',
          state_code: 'CA',
          compliance_profile: 'CA_BAR',
          state_reg_label: 'BAR ARD #',
          state_reg_number: 'ARD00123456',
          warranty_terms_text: '24 months / 24,000 miles',
          timezone: 'America/Los_Angeles',
          bay_count: 4,
          amenities: [],
          business_hours: { mon: '08:00-17:30' },
          logo_url: null,
          distance_miles: null,
          mechanic_count: 0,
          shop_certifications: ['A5', 'L1'],
          shop_specialties: ['Brakes'],
          tech_assignment_policy: 'SHOP_DISCRETION',
          avg_overall_rating: 4.9,
          verified_review_count: 10,
        },
        mechanics: [],
        review_breakdown: {
          overall_avg: 4.9,
          communication_avg: 4.9,
          transparency_avg: 4.9,
          workmanship_avg: 4.9,
          timeliness_avg: 4.9,
          total_reviews: 10,
        },
        reviews: [],
        slots: [],
        specials: [special],
        upcoming_closures: [
          {
            exception_date: '2026-12-25',
            exception_type: 'CLOSED',
            label: 'Holiday',
            open_time: null,
            close_time: null,
          },
        ],
      });
      expect(detail.shop.mechanic_count).toBe(0);
      expect(detail.shop.shop_certifications).toEqual(['A5', 'L1']);
      expect(detail.shop.shop_specialties).toEqual(['Brakes']);
      expect(detail.shop.tech_assignment_policy).toBe('SHOP_DISCRETION');
      expect(detail.specials).toHaveLength(1);
      expect(detail.upcoming_closures).toHaveLength(1);

      const defaultedDirectoryShop = PublicShopDetailDTOSchema.parse({
        shop: {
          shop_id: SHOP_ID,
          public_slug: 'bayshore-service',
          name: 'Bayshore Service',
          phone: '+14085550100',
          address: '101 Main St, San Jose, CA 95112',
          state_code: 'CA',
          compliance_profile: 'CA_BAR',
          state_reg_label: 'BAR ARD #',
          state_reg_number: 'ARD00123456',
          warranty_terms_text: '24 months / 24,000 miles',
          timezone: 'America/Los_Angeles',
          bay_count: 4,
          amenities: [],
          business_hours: { mon: '08:00-17:30' },
          logo_url: null,
          distance_miles: null,
          mechanic_count: 0,
          avg_overall_rating: null,
          verified_review_count: 0,
        },
        mechanics: [],
        review_breakdown: {
          overall_avg: null,
          communication_avg: null,
          transparency_avg: null,
          workmanship_avg: null,
          timeliness_avg: null,
          total_reviews: 0,
        },
        reviews: [],
        slots: [],
      });
      expect(defaultedDirectoryShop.shop.shop_certifications).toEqual([]);
      expect(defaultedDirectoryShop.shop.shop_specialties).toEqual([]);
      expect(defaultedDirectoryShop.shop.tech_assignment_policy).toBe('SHOP_DISCRETION');

      // 2026-11-27T05:30:00Z is 21:30 PT (quiet hours) and 2026-11-27T18:30:00Z is 10:30 PT (legal)
      const quietInstant = new Date('2026-11-27T05:30:00Z');
      const legalInstant = new Date('2026-11-27T18:30:00Z');
      expect(isWithinTcpQuietHours(quietInstant, 'America/Los_Angeles')).toBe(true);
      expect(isWithinLegalMarketingWindow(quietInstant, 'America/Los_Angeles')).toBe(false);
      expect(isWithinTcpQuietHours(legalInstant, 'America/Los_Angeles')).toBe(false);
      expect(isWithinLegalMarketingWindow(legalInstant, 'America/Los_Angeles')).toBe(true);

      const nextWindow = nextLegalMarketingWindow(quietInstant, 'America/Los_Angeles');
      expect(isWithinTcpQuietHours(nextWindow, 'America/Los_Angeles')).toBe(false);
      expect(nextWindow.getTime()).toBeGreaterThan(quietInstant.getTime());

      expect(
        renderCampaignTemplate('Hi {{first_name}}, save with {{promo_code}}!', {
          first_name: 'Elena',
          promo_code: 'BRAKE25',
        }),
      ).toBe('Hi Elena, save with BRAKE25!');

      expect(normalizeSmsComplianceKeyword(' stop ')).toEqual({
        keyword: 'STOP',
        action: 'OPT_OUT',
      });
      expect(normalizeSmsComplianceKeyword('unsubscribe')).toEqual({
        keyword: 'UNSUBSCRIBE',
        action: 'OPT_OUT',
      });
      expect(normalizeSmsComplianceKeyword('start')).toEqual({
        keyword: 'START',
        action: 'OPT_IN',
      });

      expect(
        ApplyRoPromoBodySchema.parse({ promo_code: 'oil15', expected_version: 2 }).promo_code,
      ).toBe('OIL15');
      expect(
        CreateCampaignBodySchema.parse({
          name: 'Spring Check',
          channel: 'SMS',
          segment_type: 'ALL_OPTED_IN',
          message_body: 'Come in for brake check!',
        }).segment_filter_jsonb,
      ).toEqual({});
    });
  });

  describe('V1.12 Automotive Data Hub, SSRF Guards & Maintenance Interval Evaluator', () => {
    it('preserves all 8 idempotency_keys scopes and all 10 shop_integrations providers', () => {
      for (const scope of [
        'PO_SUBMIT',
        'MARKETPLACE_ORDER',
        'PAYMENT',
        'PORTAL_AUTH',
        'BATCH_PAYMENT',
        'CAMPAIGN_SEND',
        'PROMO_REDEEM',
        'WHOLESALER_CART_IMPORT',
      ] as const) {
        expect(IdempotencyScopeValues).toContain(scope);
      }
      for (const provider of [
        'twilio',
        'stripe',
        'partstech',
        'worldpac',
        'nexpart',
        'carfax',
        'smtp',
        'motor_daas',
        'autodata',
        'haynespro',
      ] as const) {
        expect(ShopIntegrationProviderValues).toContain(provider);
      }
    });

    it('blocks unsafe callback_url schemes/SSRF hosts and restricts NHTSA sync URLs to static.nhtsa.gov/odi/ffdd/', () => {
      expect(SafeHttpUrlSchema.parse('https://app.openmechanic.local/counter/parts')).toBe(
        'https://app.openmechanic.local/counter/parts',
      );
      for (const badUrl of [
        'javascript:alert(1)',
        'file:///etc/passwd',
        'data:text/html,hi',
        'https://user:pass@example.com/cb',
        'http://169.254.169.254/latest/meta-data',
        'http://0.0.0.0:8080/cb',
        'https://metadata.google.internal/computeMetadata/v1/',
      ]) {
        expect(() => SafeHttpUrlSchema.parse(badUrl)).toThrow();
        expect(() =>
          CreateWholesalerPunchoutBodySchema.parse({
            provider: 'partstech',
            callback_url: badUrl,
          }),
        ).toThrow();
      }

      expect(
        TriggerNhtsaSyncBodySchema.parse({
          feed_url: 'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt',
          make: 'Honda',
        }).max_records,
      ).toBe(5000);

      for (const badFeed of [
        'http://static.nhtsa.gov/odi/ffdd/tsbs/file.txt',
        'https://evil.example.com/odi/ffdd/tsbs/file.txt',
        'https://static.nhtsa.gov/other/path.txt',
        'https://169.254.169.254/odi/ffdd/x.txt',
      ]) {
        expect(() => TriggerNhtsaSyncBodySchema.parse({ feed_url: badFeed })).toThrow();
      }

      expect(
        ImportWholesalerCartBodySchema.parse({
          ro_id: RO_ID,
          job_id: JOB_ID,
          items: [
            {
              sku: 'BRK-101',
              description: 'Front Brake Pad Set',
              qty: 1,
              unit_cost_cents: 4500,
              core_cost_cents: 1500,
            },
          ],
        }).delivery_method,
      ).toBe('HOTSHOT_VAN');
    });

    it('deterministically evaluates DUE_NOW, UPCOMING, OK, and missing-odometer maintenance intervals', () => {
      const base = {
        shop_id: null,
        year_from: 2018,
        year_to: 2024,
        make: 'Honda',
        model: 'Accord',
        engine: '1.5L Turbo I4',
        fuel_type: 'Gasoline',
        is_severe_duty: false,
        notes: null,
      };
      const intervals = [
        {
          ...base,
          id: SHOP_ID,
          service_code: 'OIL_FILTER',
          title: 'Engine Oil & Filter Change',
          category: 'MAINTENANCE',
          interval_miles: 5000,
          interval_months: 6,
        },
        {
          ...base,
          id: OTHER_SHOP_ID,
          service_code: 'BRAKE_FLUID',
          title: 'Brake Fluid Exchange',
          category: 'BRAKES',
          interval_miles: 30000,
          interval_months: 24,
        },
        {
          ...base,
          id: VENDOR_ID,
          service_code: 'SPARK_PLUGS',
          title: 'Spark Plugs Replacement',
          category: 'IGNITION',
          interval_miles: 60000,
          interval_months: 72,
        },
      ];

      // At 60,400 miles: 60k spark plugs (grace window), 60k brake fluid, 60k oil are all DUE_NOW
      const at60400 = evaluateMaintenanceIntervals(60400, intervals);
      expect(at60400.every((item) => item.due_status === 'DUE_NOW')).toBe(true);

      // At 58,200 miles: spark plugs (60k) & brake fluid (60k) are UPCOMING (1800 <= 3000), oil (next 60k, 1800) UPCOMING
      // With explicit prior oil service at 52,000 -> oil is DUE_NOW (+1200 past 5000 interval)
      const withHistory = evaluateMaintenanceIntervals(58200, [
        { ...intervals[0]!, last_service_miles: 52000 },
        intervals[1]!,
        intervals[2]!,
      ]);
      expect(withHistory[0]!.service_code).toBe('OIL_FILTER');
      expect(withHistory[0]!.due_status).toBe('DUE_NOW');
      expect(withHistory[0]!.overdue_miles).toBe(1200);
      expect(withHistory[1]!.due_status).toBe('UPCOMING');
      expect(withHistory[1]!.miles_until_due).toBe(1800);

      // Missing odometer -> safe OK fallback
      const noOdo = evaluateMaintenanceIntervals(null, intervals);
      expect(noOdo.every((i) => i.due_status === 'OK')).toBe(true);
    });
  });

  describe('V1.13 R.O. Writer Parity: DOT TIN, Inventory, QBO, Terminal, Inbox & NHTSA Schedule', () => {
    it('preserves all 10 idempotency_keys scopes and all 11 shop_integrations providers', () => {
      expect(IdempotencyScopeValues).toEqual([
        'PO_SUBMIT',
        'MARKETPLACE_ORDER',
        'PAYMENT',
        'PORTAL_AUTH',
        'BATCH_PAYMENT',
        'CAMPAIGN_SEND',
        'PROMO_REDEEM',
        'WHOLESALER_CART_IMPORT',
        'QBO_SYNC',
        'TERMINAL_COLLECT',
        'FLEET_PORTAL_AUTH',
      ]);
      expect(ShopIntegrationProviderValues).toEqual([
        'twilio',
        'stripe',
        'partstech',
        'worldpac',
        'nexpart',
        'carfax',
        'smtp',
        'motor_daas',
        'autodata',
        'haynespro',
        'quickbooks',
        'plate_to_vin',
      ]);
    });

    it('validates 49 CFR § 574.5 DOT TINs (8-13 alphanum, WW 01-53, 6-year age advisory)', () => {
      expect(normalizeDotTin('  dot b94w-h82x-2425 ')).toBe('B94WH82X2425');

      const fresh = parseDotTin('DOT B94WH82X2425', new Date('2026-11-28T00:00:00Z'));
      expect(fresh).toMatchObject({
        normalizedTin: 'B94WH82X2425',
        plantCode: 'B94WH82X',
        dateCodeWwYy: '2425',
        manufacturedWeek: 24,
        manufacturedYear: 2025,
        isAgedWarning: false,
      });

      const aged = parseDotTin('AP8J1119', new Date('2026-11-28T00:00:00Z'));
      expect(aged).toMatchObject({
        normalizedTin: 'AP8J1119',
        plantCode: 'AP8J',
        dateCodeWwYy: '1119',
        manufacturedWeek: 11,
        manufacturedYear: 2019,
        isAgedWarning: true,
      });

      expect(parseDotTin('B94WH82X0024')).toBeNull(); // week 00 invalid
      expect(parseDotTin('B94WH82X5424')).toBeNull(); // week 54 invalid
      expect(parseDotTin('SHORT12')).toBeNull(); // too short (< 8)

      const parsedBody = CreateTireDotRegistrationBodySchema.parse({
        vehicle_id: SHOP_ID,
        position: 'FL',
        dot_tin: 'dot b94w h82x 2425',
        tpms_relearn_mode: 'OBD_TOOL',
      });
      expect(parsedBody.dot_tin).toBe('B94WH82X2425');

      expect(() =>
        CreateTireDotRegistrationBodySchema.parse({
          vehicle_id: SHOP_ID,
          position: 'FL',
          dot_tin: 'INVALID0025',
        }),
      ).toThrow();
    });

    it('validates inventory cycle count, QBO sync, Stripe Terminal, Inbox, and SSRF-gated NHTSA schedule schemas', () => {
      expect(
        CommitCycleCountBodySchema.parse({
          counts: [{ inventory_item_id: SHOP_ID, counted_qty: 6 }],
        }).counts,
      ).toHaveLength(1);

      expect(QboSyncBodySchema.parse({ mode: 'SANDBOX' }).limit).toBe(25);
      expect(
        CreateTerminalPaymentIntentBodySchema.parse({ amount_cents: 12500, mode: 'SANDBOX' }).tip_cents,
      ).toBe(0);
      expect(
        SendInboxMessageBodySchema.parse({ body: 'Your brakes are ready for pickup.' }).channel,
      ).toBe('SMS');

      expect(
        UpsertNhtsaSyncScheduleBodySchema.parse({
          feed_url: 'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt',
          interval_minutes: 1440,
          is_enabled: true,
        }).interval_minutes,
      ).toBe(1440);

      expect(() =>
        UpsertNhtsaSyncScheduleBodySchema.parse({
          feed_url: 'https://169.254.169.254/odi/ffdd/x.txt',
          interval_minutes: 1440,
          is_enabled: true,
        }),
      ).toThrow();
    });
  });

  describe('V1.14 ALLDATA Repair Info Engine & SVG XSS Firewall', () => {
    it('accepts safe interactive wiring SVG with local #use, style rules, and data-wire-id attributes', () => {
      const safeSvg = [
        '<svg viewBox="0 0 640 320" xmlns="http://www.w3.org/2000/svg">',
        '<defs><circle id="pinDot" r="4" fill="#0f172a"/></defs>',
        '<style>.wire-label { font-family: monospace; font-size: 11px; }</style>',
        '<path d="M 40 80 L 320 80" stroke="#dc2626" stroke-width="3" fill="none" data-wire-id="W_BATT_POS" data-color="RED"/>',
        '<use href="#pinDot" x="40" y="80" data-pin-id="PIN-16"/>',
        '<text x="48" y="72" class="wire-label" fill="currentColor">12V BATT (+)</text>',
        '</svg>',
      ].join('');

      const res = validateAndSanitizeWiringSvg(safeSvg);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.sanitizedSvg).toContain('viewBox="0 0 640 320"');
        expect(res.sanitizedSvg).toContain('data-wire-id="W_BATT_POS"');
        expect(res.sanitizedSvg).toContain('href="#pinDot"');
      }
      expect(sanitizeWiringSvgForRender(safeSvg)).toContain('data-wire-id="W_BATT_POS"');
    });

    it('rejects all malicious SVG XSS, XXE, entity obfuscation, CSS backslash, and external-use vectors with UNSAFE_SVG_CONTENT', () => {
      const attacks = [
        '<svg viewBox="0 0 100 100"><script>alert(1)</script></svg>',
        '<svg viewBox="0 0 100 100"><path d="M0 0" onload="alert(1)"/></svg>',
        '<svg viewBox="0 0 100 100"><foreignObject><body><img src="x" onerror="alert(1)"/></body></foreignObject></svg>',
        '<svg viewBox="0 0 100 100"><use href="javascript:alert(1)"/></svg>',
        '<svg viewBox="0 0 100 100"><use href="https://evil.example/x.svg#a"/></svg>',
        '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg viewBox="0 0 100 100"><text>&xxe;</text></svg>',
        '<svg viewBox="0 0 100 100"><![CDATA[<script>alert(1)</script>]]></svg>',
        '<svg viewBox="0 0 100 100"><use href="&#x6a;avascript:alert(1)"/></svg>',
        '<svg viewBox="0 0 100 100"><style>\\65 xpression(alert(1))</style></svg>',
        '<svg viewBox="0 0 100 100"><path d="M0 0" style="background:url(https://evil.example/leak.png)"/></svg>',
        '<svg viewBox="0 0 100 100"><svg:script>alert(1)</svg:script></svg>',
      ];

      for (const payload of attacks) {
        const res = validateAndSanitizeWiringSvg(payload);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.code).toBe('UNSAFE_SVG_CONTENT');
        }
        expect(sanitizeWiringSvgForRender(payload)).toContain('Blocked unsafe SVG content');
      }
    });

    it('validates V1.14 repair info schemas and rejects unit_cost_cents/core_cost_cents on confirmed-fix parts', () => {
      const proc = CreateRepairProcedureBodySchema.parse({
        title: 'Front Brake Pad & Rotor R&R',
        system_category: 'BRAKES',
        estimated_hours: 1.5,
        steps_jsonb: [{ step_number: 1, title: 'Torque Bracket', instruction: 'Tighten caliper bolts to spec.' }],
      });
      expect(proc.steps_jsonb).toHaveLength(1);

      expect(
        CreateWiringDiagramBodySchema.parse({
          title: 'CAN Bus Topology',
          system_category: 'NETWORK_CAN',
          diagram_format: 'SVG',
          svg_content: '<svg viewBox="0 0 100 100"><line x1="0" y1="0" x2="100" y2="0" stroke="#000"/></svg>',
        }).system_category,
      ).toBe('NETWORK_CAN');

      expect(ImportFsmProcedureBodySchema.parse({ fsm_document_id: SHOP_ID }).system_category).toBe('GENERAL');
      expect(
        UpsertRoProcedureProgressBodySchema.parse({
          completed_steps_jsonb: [{ step_number: 1, completed_at: '2026-11-28T12:00:00Z' }],
          recorded_torques_jsonb: [
            {
              fastener: 'Caliper Bracket Bolt',
              target_spec: '85 ft-lb',
              actual_value: 85,
              unit: 'FT_LB',
              in_spec: true,
              recorded_at: '2026-11-28T12:05:00Z',
            },
          ],
        }).recorded_torques_jsonb[0]?.in_spec,
      ).toBe(true);

      expect(
        CreateConfirmedFixBodySchema.parse({
          dtc_code: 'p0420',
          make: 'Toyota',
          model: 'Camry',
          symptom: 'MIL on with catalyst efficiency below threshold',
          fix_title: 'Catalytic Converter & Downstream O2 Sensor',
          verified_parts_jsonb: [{ description: 'Downstream O2 Sensor', qty: 1, unit_price_cents: 16500 }],
        }).dtc_code,
      ).toBe('P0420');

      expect(() =>
        VerifiedFixPartSchema.parse({
          description: 'O2 Sensor',
          qty: 1,
          unit_price_cents: 16500,
          unit_cost_cents: 7500,
        }),
      ).toThrow();

      expect(
        CommercialHydrateBodySchema.parse({
          provider: 'motor_daas',
          year: 2021,
          make: 'Toyota',
          model: 'Camry',
        }).mode,
      ).toBe('LIVE');
    });
  });

  describe('V1.15 QuickBooks OAuth 2.0, COA Auto-Mapper & Auto-Sync Contracts', () => {
    it('enforces strict relative /counter/(settings|reports) open-redirect guard on QboOAuthStartBodySchema', () => {
      expect(QboOAuthStartBodySchema.parse({}).return_to).toBe('/counter/settings');
      expect(
        QboOAuthStartBodySchema.parse({
          environment: 'sandbox',
          return_to: '/counter/reports?tab=qbo',
        }),
      ).toEqual({
        environment: 'sandbox',
        return_to: '/counter/reports?tab=qbo',
      });
      expect(normalizeQboReturnTo(null)).toBe('/counter/settings');
      expect(isValidQboReturnTo('/counter/settings?tab=byo_integrations')).toBe(true);

      const disallowed = [
        'https://evil.example/counter/settings',
        '//evil.example',
        '/counter/../admin',
        '/portal/login',
        'javascript:alert(1)',
        '/counter/settings\nHost:evil',
      ];
      for (const bad of disallowed) {
        expect(isValidQboReturnTo(bad)).toBe(false);
        expect(() => QboOAuthStartBodySchema.parse({ return_to: bad })).toThrow();
      }
    });

    it('validates QboCoaMappingSchema (8 slots), QboAccountOptionSchema, QboOAuthConfigDtoSchema, and UpdateQboSyncSettingsBodySchema', () => {
      const mapping = QboCoaMappingSchema.parse({
        partsSalesAccount: '101',
        laborSalesAccount: '102',
        clearingBankAccount: '35',
      });
      expect(mapping.partsSalesAccount).toBe('101');
      expect(mapping.discountsAccount).toBeNull();

      const acct = QboAccountOptionSchema.parse({
        id: '35',
        name: 'Undeposited Funds',
        fully_qualified_name: 'Undeposited Funds',
        account_type: 'Other Current Asset',
        account_sub_type: 'UndepositedFunds',
      });
      expect(acct.active).toBe(true);

      expect(
        UpdateQboSyncSettingsBodySchema.parse({
          auto_sync_on_finalize: true,
          daily_auto_sync_enabled: true,
          daily_sync_hour_local: 22,
          coa_mapping: { clearingBankAccount: '35' },
        }).daily_sync_hour_local,
      ).toBe(22);

      expect(() =>
        UpdateQboSyncSettingsBodySchema.parse({ daily_sync_hour_local: 24 }),
      ).toThrow();
      expect(() =>
        UpdateQboSyncSettingsBodySchema.parse({ daily_sync_hour_local: -1 }),
      ).toThrow();

      expect(
        QboOAuthConfigDtoSchema.parse({
          oauth_mode: 'platform',
          platform_configured: true,
          byo_configured: false,
          can_connect: true,
          connected: false,
          reconnect_required: false,
          token_health: 'DISCONNECTED',
          environment: 'production',
          redirect_uri: 'http://localhost:3000/api/v1/accounting/qbo/oauth/callback',
          company_name: null,
          realm_id_masked: null,
          access_token_expires_at: null,
          refresh_token_expires_at: null,
          last_refresh_error: null,
        }).token_health,
      ).toBe('DISCONNECTED');

      expect(
        QboSyncSettingsDtoSchema.parse({
          shop_id: SHOP_ID,
          auto_sync_on_finalize: false,
          daily_auto_sync_enabled: false,
          daily_sync_hour_local: 22,
          coa_mapping: {},
          cached_accounts: [acct],
          accounts_fetched_at: null,
          last_auto_sync_at: null,
          last_auto_sync_status: null,
          last_auto_sync_error: null,
          updated_at: '2026-11-28T12:00:00Z',
        }).cached_accounts,
      ).toHaveLength(1);
    });
  });

  describe('V1.16 7-Step Shop Onboarding Wizard, Starter Packs & OAuth Resumption', () => {
    it('validates all 7 OnboardingStepId values and rejects unknown step names', () => {
      expect(OnboardingStepIdValues).toHaveLength(7);
      for (const step of OnboardingStepIdValues) {
        expect(OnboardingStepIdSchema.parse(step)).toBe(step);
      }
      expect(() => OnboardingStepIdSchema.parse('unknown_step')).toThrow();
    });

    it('enforces .strict(), <= 4 KB metadata cap, and prototype-key blocking on UpdateOnboardingStateRequestSchema', () => {
      expect(
        UpdateOnboardingStateRequestSchema.parse({
          current_step: 'rates_and_jobs',
          mark_completed: ['shop_profile'],
          dismissed: false,
          metadata: { selected_tier: 'starter', quickbooks_tab: 'coa' },
        }).current_step,
      ).toBe('rates_and_jobs');

      expect(() =>
        UpdateOnboardingStateRequestSchema.parse({
          current_step: 'shop_profile',
          unexpected_field: true,
        }),
      ).toThrow();

      expect(() =>
        UpdateOnboardingStateRequestSchema.parse({
          metadata: { oversized: 'x'.repeat(4200) },
        }),
      ).toThrow(/4096/);

      const protoPayload = JSON.parse('{"metadata":{"__proto__":{"polluted":true}}}');
      expect(() => UpdateOnboardingStateRequestSchema.parse(protoPayload)).toThrow(/prototype/);

      const ctorPayload = { metadata: { nested: { constructor: { prototype: {} } } } };
      expect(() => UpdateOnboardingStateRequestSchema.parse(ctorPayload)).toThrow(/prototype/);
    });

    it('applies exact defaults on ApplyStarterPacksRequestSchema and allows /counter/onboarding QBO return_to safely', () => {
      expect(ApplyStarterPacksRequestSchema.parse({})).toEqual({
        apply_parts_matrix: true,
        overwrite_parts_matrix: false,
        apply_canned_jobs: true,
        overwrite_canned_jobs: false,
      });

      expect(
        QboOAuthStartBodySchema.parse({
          return_to: '/counter/onboarding?step=accounting_and_payments',
        }).return_to,
      ).toBe('/counter/onboarding?step=accounting_and_payments');
      expect(normalizeQboReturnTo('/counter/onboarding?step=accounting_and_payments')).toBe(
        '/counter/onboarding?step=accounting_and_payments',
      );

      for (const bad of [
        'https://evil.example',
        '//evil.example',
        '/counter/../admin',
        '/portal/login',
        '/counter/onboarding\r\nX-Test: 1',
      ]) {
        expect(isValidQboReturnTo(bad)).toBe(false);
        expect(() => QboOAuthStartBodySchema.parse({ return_to: bad })).toThrow();
      }
    });
  });

  describe('V1.17 Universal Role-Based & Multi-Device Onboarding Contracts', () => {
    it('enforces role-specific step allowlists via ROLE_ONBOARDING_STEPS_BY_ROLE and isStepValidForRole', () => {
      expect(ROLE_ONBOARDING_STEPS_BY_ROLE.OWNER).toHaveLength(7);
      expect(ROLE_ONBOARDING_STEPS_BY_ROLE.MANAGER).toHaveLength(7);
      expect(ROLE_ONBOARDING_STEPS_BY_ROLE.SERVICE_ADVISOR).toHaveLength(5);
      expect(ROLE_ONBOARDING_STEPS_BY_ROLE.PARTS_MANAGER).toHaveLength(5);
      expect(ROLE_ONBOARDING_STEPS_BY_ROLE.BOOKKEEPER).toHaveLength(5);
      expect(ROLE_ONBOARDING_STEPS_BY_ROLE.TECH).toHaveLength(5);

      expect(isStepValidForRole('TECH', 'tech_bay_queue')).toBe(true);
      expect(isStepValidForRole('TECH', 'bookkeeper_tax_tenders')).toBe(false);
      expect(isStepValidForRole('BOOKKEEPER', 'tech_bay_queue')).toBe(false);
      expect(isStepValidForRole('SERVICE_ADVISOR', 'advisor_estimates_bar')).toBe(true);
      expect(isStepValidForRole('PARTS_MANAGER', 'parts_cores_returns')).toBe(true);
    });

    it('enforces .strict(), <= 4096 bytes, <= 32 keys, and prototype-key rejection on UpdateRoleOnboardingRequestSchema', () => {
      expect(
        UpdateRoleOnboardingRequestSchema.parse({
          current_step: 'tech_vin_camera',
          mark_completed: ['tech_bay_queue'],
          preferences: { camera_tested: true },
        }).current_step,
      ).toBe('tech_vin_camera');

      expect(() =>
        UpdateRoleOnboardingRequestSchema.parse({
          current_step: 'tech_bay_queue',
          extra_field: 'nope',
        }),
      ).toThrow();

      expect(() =>
        UpdateRoleOnboardingRequestSchema.parse({
          preferences: { huge: 'a'.repeat(4200) },
        }),
      ).toThrow(/4096/);

      const tooManyKeys: Record<string, number> = {};
      for (let i = 0; i < 33; i += 1) tooManyKeys[`k${i}`] = i;
      expect(() =>
        UpdateRoleOnboardingRequestSchema.parse({ preferences: tooManyKeys }),
      ).toThrow(/32/);

      const protoPref = JSON.parse('{"preferences":{"__proto__":{"admin":true}}}');
      expect(() => UpdateRoleOnboardingRequestSchema.parse(protoPref)).toThrow(/prototype/);
      expect(() =>
        UpdateRoleOnboardingRequestSchema.parse({
          preferences: { nested: { prototype: {} } },
        }),
      ).toThrow(/prototype/);
    });

    it('strictly isolates TechRoleSignalsSchema from wholesale cost, margin, labor/tax rate, or integration secret keys', () => {
      const validTech = TechRoleSignalsSchema.parse({
        role_code: 'TECH',
        bay_count: 4,
        assigned_ro_count: 3,
        active_timer_running: true,
        dvi_count: 2,
        fsm_documents_count: 1,
      });
      expect(validTech.role_code).toBe('TECH');

      for (const forbiddenKey of [
        'unit_cost_cents',
        'avg_cost_cents',
        'min_gp_floor_bps',
        'labor_rate_cents',
        'hourly_base_rate_cents',
        'tax_rate_ppm',
        'qbo_connected',
      ]) {
        expect(() =>
          TechRoleSignalsSchema.parse({
            ...validTech,
            [forbiddenKey]: 100,
          }),
        ).toThrow();
      }

      const fullState = RoleOnboardingStateResponseSchema.parse({
        shop_id: SHOP_ID,
        user_id: SHOP_ID,
        role_code: 'TECH',
        current_step: 'tech_bay_queue',
        completed_steps: [],
        skipped_steps: [],
        dismissed_at: null,
        completed_at: null,
        is_complete: false,
        is_dismissed: false,
        progress_done: 1,
        progress_total: 5,
        progress_pct: 20,
        preferences: {},
        steps: [
          {
            step_id: 'tech_bay_queue',
            title: 'Bay Queue',
            description: 'Open assigned work',
            estimated_seconds: 30,
            required: true,
            status: 'IN_PROGRESS',
            auto_detected: false,
            auto_signals: [],
            manually_completed: false,
            skipped: false,
          },
        ],
        signals: validTech,
        updated_at: null,
      });
      expect(fullState.signals.role_code).toBe('TECH');
    });

    it('rejects PII or extra fields on DriverOnboardingLocalStateSchema.strict()', () => {
      expect(DRIVER_ONBOARDING_STORAGE_KEY).toBe('om.driver.onboarding.v1');
      const okDriver = DriverOnboardingLocalStateSchema.parse({
        version: 1,
        current_step: 'find_shop',
        completed_steps: [],
        skipped_steps: [],
        dismissed_at: null,
        completed_at: null,
        preferences: { preferred_city_or_zip: '94107', preferred_amenities: ['LOANER_CARS'] },
        updated_at: null,
      });
      expect(okDriver.version).toBe(1);

      expect(() =>
        DriverOnboardingLocalStateSchema.parse({
          ...okDriver,
          email: 'driver@example.com',
        }),
      ).toThrow();
      expect(() =>
        DriverOnboardingLocalStateSchema.parse({
          ...okDriver,
          preferences: { ...okDriver.preferences, phone: '555-0100' },
        }),
      ).toThrow();
    });
  });

  describe('V1.18 Weekly-First Payroll, Pay Plans & Self-Service Stub Strict Contracts', () => {
    it('includes REST_BREAK and MEAL_BREAK in TechTimeEntryKindValues and defaults cadence to WEEKLY', () => {
      expect(TechTimeEntryKindValues).toContain('REST_BREAK');
      expect(TechTimeEntryKindValues).toContain('MEAL_BREAK');
      expect(TechTimeEntryKindSchema.parse('REST_BREAK')).toBe('REST_BREAK');
      expect(TechTimeEntryKindSchema.parse('MEAL_BREAK')).toBe('MEAL_BREAK');

      expect(PayrollCadenceValues).toEqual(['WEEKLY', 'BIWEEKLY', 'SEMI_MONTHLY', 'MONTHLY']);
      expect(PayPlanTypeValues).toHaveLength(6);
      expect(CommissionBasisValues).toHaveLength(5);

      const settings = ShopPayrollSettingsSchema.parse({ shop_id: SHOP_ID });
      expect(settings.cadence).toBe('WEEKLY');
      expect(settings.week_start_day).toBe(1);
      expect(settings.overtime_threshold_minutes).toBe(2400);
      expect(settings.ca_226_2_enabled).toBe(true);
      expect(PAYROLL_STATUTORY_DISCLAIMER).toContain('226.2');

      expect(() =>
        UpdateShopPayrollSettingsBodySchema.parse({
          cadence: 'WEEKLY',
          week_start_day: 7,
        }),
      ).toThrow();
      expect(() =>
        UpdateShopPayrollSettingsBodySchema.parse({
          cadence: 'WEEKLY',
          extraField: true,
        }),
      ).toThrow();
    });

    it('validates pay plan arrays, bounded period presets/dates, adjustments, and void reasons', () => {
      const plans = UpsertEmployeePayPlansBodySchema.parse({
        plans: [
          {
            user_id: RO_ID,
            pay_plan_type: 'FLAT_RATE_WITH_GUARANTEE',
            flat_rate_cents: 3800,
            guarantee_hours_hundredths: 3200,
            efficiency_tiers: [
              {
                min_efficiency_bps: 11000,
                bonus_mode: 'PER_FLAGGED_HOUR_EXCESS',
                bonus_per_flagged_hour_cents: 400,
                flat_bonus_cents: 0,
                min_clocked_minutes: 1200,
              },
            ],
          },
        ],
      });
      expect(Array.isArray(plans) ? plans.length : 'plans' in plans ? plans.plans.length : 1).toBe(1);

      expect(CreatePayrollPeriodBodySchema.parse({ preset: 'THIS_WEEK' })).toEqual({
        preset: 'THIS_WEEK',
      });
      expect(() =>
        CreatePayrollPeriodBodySchema.parse({
          period_start: '2026-12-10',
          period_end: '2026-12-01',
        }),
      ).toThrow();
      expect(() =>
        CreatePayrollPeriodBodySchema.parse({
          period_start: '2026-01-01',
          period_end: '2026-06-01',
        }),
      ).toThrow();

      expect(
        AdjustPayrollPeriodLineBodySchema.parse({
          adjustment_cents: 2500,
          adjustment_hours: 1.5,
          adjustment_reason: 'Manager diagnostic correction',
        }).adjustment_cents,
      ).toBe(2500);

      expect(() =>
        AdjustPayrollPeriodLineBodySchema.parse({
          adjustment_cents: 5_000_001,
          adjustment_hours: 0,
          adjustment_reason: 'Too large',
        }),
      ).toThrow();
      expect(() =>
        AdjustPayrollPeriodLineBodySchema.parse({
          adjustment_cents: 100,
          adjustment_hours: 200.01,
          adjustment_reason: 'Too many hours',
        }),
      ).toThrow();
      expect(() =>
        AdjustPayrollPeriodLineBodySchema.parse({
          adjustment_cents: 100,
          adjustment_hours: 0,
          adjustment_reason: '   ',
        }),
      ).toThrow();
      expect(() => VoidPayrollPeriodBodySchema.parse({ void_reason: ' ' })).toThrow();
    });

    it('rejects sensitive wholesale cost, vendor, customer PII, and DRAFT/VOIDED status in self-service stub DTOs', () => {
      const validJob = SelfServiceStubJobLineSchema.parse({
        ro_number: 1004,
        vehicle_label: '2021 Ford F-150',
        job_title: 'Front Brake Pad & Rotor Replacement',
        completed_at: '2026-11-30T18:00:00.000Z',
        flagged_hours: 2.5,
        line_earnings_cents: 9500,
        override_reason: null,
      });
      expect(validJob.flagged_hours).toBe(2.5);

      for (const forbidden of [
        { unit_cost_cents: 1200 },
        { core_cost_cents: 500 },
        { unit_price_cents: 8900 },
        { parts_gp_bps: 5200 },
        { vendor_id: VENDOR_ID },
        { customer_phone: '555-0199' },
        { customer_email: 'owner@example.com' },
      ]) {
        expect(() => SelfServiceStubJobLineSchema.parse({ ...validJob, ...forbidden })).toThrow();
      }

      const validSummary = SelfServicePayStubSummarySchema.parse({
        id: JOB_ID,
        payroll_period_id: REV_ID,
        cadence: 'WEEKLY',
        period_start: '2026-11-23',
        period_end: '2026-11-29',
        status: 'LOCKED',
        pay_plan_type: 'FLAT_RATE',
        flagged_hours: 42.5,
        productive_minutes: 2100,
        non_productive_minutes: 90,
        rest_break_minutes: 60,
        unpaid_meal_minutes: 150,
        efficiency_bps: 12143,
        gross_pay_cents: 165_250,
        locked_at: '2026-11-30T20:00:00.000Z',
      });

      expect(() =>
        SelfServicePayStubSummarySchema.parse({ ...validSummary, status: 'DRAFT' }),
      ).toThrow();
      expect(() =>
        SelfServicePayStubSummarySchema.parse({ ...validSummary, coworker_id: OTHER_SHOP_ID }),
      ).toThrow();

      const validDetail = SelfServicePayStubDetailSchema.parse({
        ...validSummary,
        employee_name: 'Alex Tech',
        role_code: 'TECH',
        regular_minutes: 2250,
        overtime_minutes: 0,
        piece_earnings_cents: 161_500,
        hourly_earnings_cents: 0,
        overtime_earnings_cents: 0,
        guarantee_topup_cents: 0,
        efficiency_bonus_cents: 0,
        salary_cents: 0,
        commission_basis_cents: 0,
        commission_cents: 0,
        draw_topup_cents: 0,
        non_productive_pay_cents: 2475,
        rest_break_pay_cents: 1275,
        adjustment_cents: 0,
        adjustment_hours: 0,
        adjustment_reason: null,
        plan_summary: {
          pay_plan_type: 'FLAT_RATE',
          hourly_rate_cents: 0,
          flat_rate_cents: 3800,
          non_productive_rate_cents: 1650,
          guarantee_hours_hundredths: 0,
          guarantee_floor_cents: 0,
          period_salary_cents: 0,
          commission_basis: null,
          commission_rate_bps: 0,
          period_draw_cents: 0,
        },
        job_breakdown: [validJob],
        payroll_disclaimer: PAYROLL_STATUTORY_DISCLAIMER,
        payrollDisclaimer: PAYROLL_STATUTORY_DISCLAIMER,
      });
      expect(validDetail.gross_pay_cents).toBe(165_250);

      expect(
        SelfServiceMyStubsResponseSchema.parse({
          stubs: [validSummary],
          payroll_disclaimer: PAYROLL_STATUTORY_DISCLAIMER,
          payrollDisclaimer: PAYROLL_STATUTORY_DISCLAIMER,
        }).stubs,
      ).toHaveLength(1);
    });
  });

  describe('V1.19 Live OBD-II Contracts, PERMANENT DTC & Plate-to-VIN Schemas', () => {
    it('supports PERMANENT status in DtcStatusSchema and PortalApprovalDTOSchema', () => {
      expect(DtcStatusSchema.parse('PERMANENT')).toBe('PERMANENT');
      const dto = toPortalApprovalDTO({
        shop: {
          name: 'Genuine Motors',
          phone: '415-555-0100',
          address: '100 Main St',
          compliance_profile: 'CA_BAR',
          state_reg_label: 'BAR ARD #',
        },
        customer: { first_name: 'Maya', last_name: 'Lin' },
        vehicle: { year: 2021, make: 'Honda', model: 'Accord' },
        ro: { id: RO_ID, ro_number: 1001, is_teardown: false, old_parts_return_pref: 'NOT_REQUESTED' },
        revision: {
          id: REV_ID,
          revision_number: 1,
          revision_type: 'INITIAL_ESTIMATE',
          status: 'SENT',
          parts_subtotal_cents: 0,
          labor_subtotal_cents: 0,
          sublet_subtotal_cents: 0,
          fees_subtotal_cents: 0,
          cores_subtotal_cents: 0,
          discount_cents: 0,
          tax_cents: 0,
          grand_total_cents: 0,
          created_at: '2026-12-01T10:00:00.000Z',
        },
        dvi_items: [],
        jobs: [],
        dtcs: [
          {
            id: DVI_ITEM_ID,
            code: 'P0420',
            system: 'POWERTRAIN',
            severity: 'CRITICAL',
            status: 'PERMANENT',
            description: 'Catalyst System Efficiency Below Threshold',
          },
        ],
        expires_at: '2026-12-10T10:00:00.000Z',
      });
      expect(dto.dtcs?.[0]?.status).toBe('PERMANENT');
      expect(PortalApprovalDTOSchema.parse(dto).dtcs?.[0]?.status).toBe('PERMANENT');
    });

    it('enforces bounded ELM327 frames, Mode 04 clear rejection, and strict PlateToVinBodySchema', () => {
      expect(() =>
        CreateObdScanBodySchema.parse({
          scan_phase: 'PRE_SCAN',
          transport_type: 'MANUAL_PASTE',
          commands_executed: ['ATRV', '04'],
        }),
      ).toThrow();

      expect(() =>
        CreateObdScanBodySchema.parse({
          scan_phase: 'PRE_SCAN',
          transport_type: 'MANUAL_PASTE',
          raw_frames: { mode03: 'x'.repeat(4097) },
        }),
      ).toThrow();

      const plateBody = PlateToVinBodySchema.parse({
        plate: '7abc123',
        state_code: 'ca',
      });
      expect(plateBody.state_code).toBe('CA');
      expect(plateBody.mode).toBe('LIVE');
    });
  });

  describe('V1.31 Paper Time Card Scanner & Digital Timecard Contracts', () => {
    it('validates TimecardScanResponseSchema, CommitTimecardScanBodySchema, and ExportTimecardScanBodySchema', () => {
      const SCAN_USER_ID = '11111111-1111-4111-8111-111111111111';
      const scan = TimecardScanResponseSchema.parse({
        ocr_provider: 'apple_vision',
        ocr_warnings: [],
        employee_name_detected: 'Alex Rivera',
        matched_user_id: SCAN_USER_ID,
        week_start_date: '2026-11-30',
        rounding_mode: 'none',
        overtime_rule: 'ca_daily_8h',
        days: [
          {
            date: '2026-11-30',
            day_label: 'Mon 11/30',
            am_in: '08:02',
            lunch_out: '12:01',
            lunch_in: '12:31',
            pm_out: '17:00',
            confidence: 'high',
            needs_review: false,
          },
        ],
      });
      expect(scan.days[0]?.review_reason).toBeNull();

      const commitBody = CommitTimecardScanBodySchema.parse({
        user_id: SCAN_USER_ID,
        week_start_date: '2026-11-30',
        days: [
          {
            date: '2026-11-30',
            am_in: '08:00',
            lunch_out: '12:00',
            lunch_in: '12:30',
            pm_out: '17:00',
          },
        ],
      });
      expect(commitBody.rounding_mode).toBe('none');
      expect(commitBody.overtime_rule).toBe('ca_daily_8h');
      expect(commitBody.replace_existing).toBe(false);

      expect(() =>
        CommitTimecardScanBodySchema.parse({
          user_id: SCAN_USER_ID,
          week_start_date: '2026-11-30',
          days: [
            {
              date: '2026-11-30',
              am_in: '08:00',
              lunch_out: '12:30',
              lunch_in: '12:00',
              pm_out: '17:00',
            },
          ],
        }),
      ).toThrow();

      expect(() =>
        ExportTimecardScanBodySchema.parse({
          format: 'xlsx',
          week_start_date: '2026-02-30',
          days: [
            {
              date: '2026-02-30',
              am_in: null,
              lunch_out: null,
              lunch_in: null,
              pm_out: null,
            },
          ],
        }),
      ).toThrow();

      const commitResp = CommitTimecardScanResponseSchema.parse({
        user_id: SCAN_USER_ID,
        week_start_date: '2026-11-30',
        committed_days: 1,
        inserted_entries_count: 3,
        replaced_entries_count: 0,
        total_net_minutes: 510,
        total_lunch_minutes: 30,
        entry_ids: [SCAN_USER_ID],
      });
      expect(commitResp.inserted_entries_count).toBe(3);
    });
  });
});
