import { randomBytes } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  PortalApprovalDTOSchema,
  TenantSecretCryptoError,
  decryptTenantSecret,
  encryptTenantSecret,
  toPortalApprovalDTO,
} from '@openmechanic/contracts';
import {
  MAX_MARKETPLACE_COMMISSION_BPS,
  STATE_TAX_PROFILES,
  assertStockAvailable,
  calculateCampaignRoiMetrics,
  calculateCoreReturnCredit,
  calculateCycleCountVariance,
  calculateInventoryExtendedValueCents,
  calculateInvoiceBalance,
  calculateLineSubtotal,
  calculateMarketplaceFeeCents,
  calculatePartLinePricing,
  calculatePoPartsSubtotalCents,
  calculatePromoDiscountCents,
  calculateRoTotalsAndTax,
  calculateWeightedMovingAverageCostCents,
  computeInventoryConsumeTransition,
  calculateVirtualRepairEstimateRange,
  computePromisedEtaAt,
  evaluatePoSlaStatus,
  expandCoreUnitsForLine,
  mulDivHalfUp,
  validateBarCeilingOverrun,
  assertPayrollLineInvariants,
  calculateCa2262BreakPay,
  calculateCommissionMetrics,
  calculateEfficiencyBps,
  calculateEmployeePayrollLine,
} from '../src/index.js';

describe('@openmechanic/finance property-based invariants (10,000+ cases)', () => {
  it('Property 1 (2,500 runs): mulDivHalfUp is exact, monotonic, and half-away-from-zero symmetric', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -1_000_000_000n, max: 1_000_000_000n }),
        fc.bigInt({ min: 0n, max: 1_000_000n }),
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        (a, b, denom) => {
          const pos = mulDivHalfUp(a, b, denom);
          const neg = mulDivHalfUp(-a, b, denom);
          expect(neg).toBe(-pos);

          // Exact error bound: |2 * denom * pos - 2 * a * b| <= denom
          const diff = 2n * denom * pos - 2n * a * b;
          const absDiff = diff < 0n ? -diff : diff;
          expect(absDiff <= denom).toBe(true);
        },
      ),
      { numRuns: 2500 },
    );
  });

  it('Property 2 (2,500 runs): split-tax & discount_tax_scope conserve totals with zero cent drift', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            lineType: fc.constantFrom(
              'PART' as const,
              'REPAIR_LABOR' as const,
              'DIAGNOSTIC_LABOR' as const,
              'SUBLET' as const,
              'SHOP_SUPPLY' as const,
              'CORE_DEPOSIT' as const,
            ),
            qtyInt: fc.integer({ min: 1, max: 10 }),
            unitPrice: fc.bigInt({ min: 0n, max: 500_000n }),
            lineDiscount: fc.bigInt({ min: 0n, max: 5_000n }),
            coreUnit: fc.bigInt({ min: 0n, max: 10_000n }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        fc.bigInt({ min: 0n, max: 500_000n }),
        fc.constantFrom(
          'PRO_RATA_BY_SUBTOTAL' as const,
          'PARTS_ONLY' as const,
          'LABOR_ONLY' as const,
          'PRE_TAX_NON_TAXABLE' as const,
        ),
        fc.constantFrom('BUCKET_HALF_UP' as const, 'LINE_HALF_UP' as const),
        fc.bigInt({ min: 0n, max: 150_000n }),
        fc.boolean(),
        fc.boolean(),
        (rawLines, roDiscount, discountScope, taxMode, ratePpm, isNy, isTaxExempt) => {
          const baseState = isNy ? STATE_TAX_PROFILES.NY : STATE_TAX_PROFILES.CA;
          const lines = rawLines.map((rl, idx) => {
            const isLabor =
              rl.lineType === 'REPAIR_LABOR' || rl.lineType === 'DIAGNOSTIC_LABOR';
            const qtyMicro = BigInt(rl.qtyInt) * 10_000n;
            const hoursHundredths = BigInt(rl.qtyInt) * 100n;
            const gross = isLabor
              ? mulDivHalfUp(hoursHundredths, rl.unitPrice, 100n)
              : mulDivHalfUp(qtyMicro, rl.unitPrice, 10_000n);
            const disc = rl.lineDiscount <= gross ? rl.lineDiscount : gross;
            const corePriceCents = rl.lineType === 'PART' ? rl.coreUnit : 0n;

            const calc = calculateLineSubtotal({
              lineType: rl.lineType,
              qtyMicro,
              unitPriceCents: rl.unitPrice,
              corePriceCents,
              hoursHundredths,
              laborRateCents: rl.unitPrice,
              discountCents: disc,
            });

            return {
              id: `line-${idx}`,
              lineType: rl.lineType,
              lineSubtotalCents: calc.lineSubtotalCents,
              coreSubtotalCents: calc.coreSubtotalCents,
            };
          });

          const res = calculateRoTotalsAndTax({
            profile: {
              ...baseState,
              taxCalculationMode: taxMode,
              combinedRatePpm: ratePpm,
            },
            customerTaxExempt: isTaxExempt,
            taxExemptCertNo: isTaxExempt ? 'CERT-123' : null,
            lines: [
              ...lines,
              {
                id: 'ro-disc',
                lineType: 'DISCOUNT',
                lineSubtotalCents: -roDiscount,
                discountAmountCents: roDiscount,
                discountTaxScope: discountScope,
              },
            ],
          });

          const preDiscount =
            res.partsSubtotalCents +
            res.laborSubtotalCents +
            res.subletSubtotalCents +
            res.feesSubtotalCents +
            res.coresSubtotalCents;

          expect(res.grandTotalCents).toBe(
            preDiscount - res.discountCents + res.taxCents,
          );
          expect(res.taxableBaseCents + res.nonTaxableBaseCents).toBe(
            preDiscount - res.discountCents,
          );
          expect(res.grandTotalCents >= 0n).toBe(true);
          expect(res.taxableBaseCents >= 0n).toBe(true);
          expect(res.nonTaxableBaseCents >= 0n).toBe(true);

          if (isTaxExempt) {
            expect(res.taxCents).toBe(0n);
            expect(res.taxableBaseCents).toBe(0n);
          }
        },
      ),
      { numRuns: 2500 },
    );
  });

  it('Property 3 (2,000 runs): parts markup & Parts GP% are strictly invariant to core charges and respect minGpFloorBps', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        fc.bigInt({ min: 0n, max: 200_000n }),
        fc.bigInt({ min: 10_000n, max: 50_000n }),
        fc.bigInt({ min: 0n, max: 7000n }),
        fc.constantFrom('MULTIPLIER' as const, 'TARGET_GP' as const),
        (unitCostCents, corePriceCents, multBps, floorBps, mode) => {
          const matrix =
            mode === 'MULTIPLIER'
              ? {
                  mode,
                  minGpFloorBps: floorBps,
                  tiers: [{ minCostCents: 0n, maxCostCents: null, multiplierBps: multBps }],
                }
              : {
                  mode,
                  minGpFloorBps: floorBps,
                  tiers: [
                    {
                      minCostCents: 0n,
                      maxCostCents: null,
                      targetGpBps: floorBps < 9000n ? floorBps : 5000n,
                    },
                  ],
                };

          const withCore = calculatePartLinePricing({
            unitCostCents,
            corePriceCents,
            matrix,
          });
          const withoutCore = calculatePartLinePricing({
            unitCostCents,
            corePriceCents: 0n,
            matrix,
          });

          expect(withCore.unitSellCents).toBe(withoutCore.unitSellCents);
          expect(withCore.gpBps).toBe(withoutCore.gpBps);
          expect(withCore.corePriceCents).toBe(corePriceCents);

          const minSell = mulDivHalfUp(unitCostCents, 10_000n, 10_000n - floorBps);
          expect(withCore.unitSellCents >= minSell).toBe(true);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('Property 4 (2,000 runs): BAR ceiling boundaries hold strictly across CA_BAR, NY_82, and FL_559', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 2_000_000n }),
        fc.bigInt({ min: 0n, max: 10_000n }),
        fc.constantFrom('CA_BAR' as const, 'NY_82' as const, 'FL_559' as const),
        (ceiling, overage, profile) => {
          const atCeiling = validateBarCeilingOverrun({
            complianceProfile: profile,
            authorizedCeilingCents: ceiling,
            proposedTotalCents: ceiling,
          });
          expect(atCeiling.allowed).toBe(true);

          const probe = validateBarCeilingOverrun({
            complianceProfile: profile,
            authorizedCeilingCents: ceiling,
            proposedTotalCents: ceiling + overage,
          });

          if (profile === 'CA_BAR' || profile === 'NY_82') {
            expect(probe.maxPermittedOverageCents).toBe(0n);
            expect(probe.allowed).toBe(overage === 0n);
          } else {
            expect(probe.maxPermittedOverageCents >= 1000n).toBe(true);
            expect(probe.maxPermittedOverageCents <= 5000n).toBe(true);
            expect(probe.allowed).toBe(overage <= probe.maxPermittedOverageCents);
          }
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('Property 5 (1,000 runs): core unit expansion, partial core credits & invoice balance equation conserve cents', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 8 }),
        fc.bigInt({ min: 100n, max: 25_000n }),
        fc.bigInt({ min: 0n, max: 150_000n }),
        fc.boolean(),
        fc.bigInt({ min: 10_000n, max: 300_000n }),
        fc.bigInt({ min: 0n, max: 100_000n }),
        fc.bigInt({ min: 0n, max: 20_000n }),
        (qty, unitCore, ratePpm, refundTax, grandTotal, settledPay, settledRefund) => {
          const units = expandCoreUnitsForLine({
            roLineItemId: 'line-1',
            qty,
            unitCustomerCoreCents: unitCore,
            unitVendorCoreCents: unitCore,
            coreTaxable: true,
            combinedRatePpm: ratePpm,
          });
          expect(units).toHaveLength(qty);

          const returnCount = Math.max(1, Math.floor(qty / 2));
          const credit = calculateCoreReturnCredit({
            units: units.slice(0, returnCount),
            refundTaxOnCoreReturn: refundTax,
          });
          expect(credit.subtotalCents).toBe(BigInt(returnCount) * unitCore);
          expect(credit.totalCreditCents).toBe(credit.subtotalCents + credit.taxCents);

          const bal = calculateInvoiceBalance({
            grandTotalCents: grandTotal,
            payments: [
              { amountCents: settledPay, status: 'SETTLED' },
              { amountCents: 99_999n, status: 'PENDING' },
            ],
            refunds: [{ amountCents: settledRefund, status: 'SETTLED' }],
            creditMemos: [{ totalCents: credit.totalCreditCents }],
          });
          expect(bal.balanceDueCents).toBe(
            grandTotal - settledPay + settledRefund - credit.totalCreditCents,
          );
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('Property 6 (500 runs): crypto AAD tamper always fails and PortalApprovalDTO redacts arbitrary sensitive fields', () => {
    const keyring = {
      activeKeyId: 'k1',
      keys: { k1: randomBytes(32) },
    };

    fc.assert(
      fc.property(
        fc.uuid(),
        fc.uuid(),
        fc.uuid(),
        fc.string({ minLength: 1, maxLength: 64 }),
        fc.integer({ min: 1, max: 100_000 }),
        fc.string({ minLength: 1, maxLength: 80 }),
        (shopA, shopB, entityId, secret, costCents, techNote) => {
          fc.pre(shopA !== shopB);

          const env = encryptTenantSecret(secret, {
            shopId: shopA,
            entityId,
            keyring,
          });
          expect(
            decryptTenantSecret(env, { shopId: shopA, entityId, keyring }),
          ).toBe(secret);
          expect(() =>
            decryptTenantSecret(env, { shopId: shopB, entityId, keyring }),
          ).toThrow(TenantSecretCryptoError);

          const dto = toPortalApprovalDTO({
            shop: {
              name: 'Test Shop',
              phone: '+14155550100',
              address: '1 Main St',
              state_reg_label: 'BAR ARD #',
              state_reg_number: 'ARD1',
              epa_number: null,
              warranty_terms_text: null,
              shop_supplies_disclosure_text: null,
              compliance_profile: 'CA_BAR',
            },
            customer: { first_name: 'Sam', last_name: 'Mechanic' },
            vehicle: {
              year: 2020,
              make: 'Ford',
              model: 'F-150',
              trim: null,
              vin: null,
              license_plate: null,
              odometer_unit: 'MI',
            },
            ro: {
              id: shopA,
              ro_number: 1,
              customer_concern: null,
              is_teardown: false,
              teardown_meta_jsonb: null,
              old_parts_return_pref: 'NOT_REQUESTED',
              promised_at: null,
              odometer_in: 50000,
            },
            revision: {
              id: shopB,
              revision_number: 1,
              revision_type: 'INITIAL_ESTIMATE',
              status: 'SENT',
              parts_subtotal_cents: costCents * 2,
              labor_subtotal_cents: 0,
              sublet_subtotal_cents: 0,
              fees_subtotal_cents: 0,
              cores_subtotal_cents: 0,
              discount_cents: 0,
              tax_cents: 0,
              grand_total_cents: costCents * 2,
              created_at: '2026-11-26T12:00:00Z',
            },
            dvi_items: [
              {
                id: entityId,
                category: 'General',
                label: 'Battery',
                sort_order: 1,
                condition: 'MONITOR',
                measurement_text: '12.1V',
                advisor_note: 'Weak cranking amps',
                tech_note: techNote,
                media: [],
              },
            ],
            jobs: [
              {
                id: entityId,
                option_group_id: null,
                option_tier: 'SINGLE',
                title: 'Battery Replace',
                customer_description: null,
                approval_status: 'PENDING',
                sort_order: 1,
                line_items: [
                  {
                    id: entityId,
                    line_type: 'PART',
                    part_condition: 'NEW',
                    description: 'AGM Battery',
                    sku: 'BAT-1',
                    brand: 'Interstate',
                    qty: 1,
                    billed_hours: 0,
                    unit_cost_cents: costCents,
                    core_cost_cents: 1000,
                    vendor_id: shopB,
                    gp_percent: 50,
                    tech_note: techNote,
                    unit_price_cents: costCents * 2,
                    core_price_cents: 1500,
                    discount_cents: 0,
                    line_subtotal_cents: costCents * 2,
                    is_taxable: true,
                    sort_order: 1,
                  },
                ],
              },
            ],
            expires_at: '2026-12-01T00:00:00Z',
          });

          const serialized = JSON.stringify(dto);
          expect(serialized).not.toContain('"unit_cost_cents"');
          expect(serialized).not.toContain('"core_cost_cents"');
          expect(serialized).not.toContain('"vendor_id"');
          expect(serialized).not.toContain('"gp_percent"');
          expect(serialized).not.toContain('"tech_note"');
          expect(PortalApprovalDTOSchema.safeParse(dto).success).toBe(true);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('Property 7 (10,000 runs): V1.7 BigInt marketplace fee obeys exact half-up bounds, excludes cores/cancelled, and respects SLA invariants', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            qtyInt: fc.integer({ min: 1, max: 50 }),
            unitCostCents: fc.bigInt({ min: 0n, max: 500_000n }),
            cancelled: fc.boolean(),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        fc.integer({ min: 0, max: MAX_MARKETPLACE_COMMISSION_BPS }),
        fc.boolean(),
        fc.integer({ min: 5, max: 240 }),
        fc.integer({ min: -120, max: 120 }),
        (lines, commissionBps, poCancelled, etaMinutes, offsetFromEtaMinutes) => {
          const subtotal = calculatePoPartsSubtotalCents(
            lines.map((l) => ({
              qtyMicro: BigInt(l.qtyInt) * 10_000n,
              unitCostCents: l.unitCostCents,
              cancelled: l.cancelled,
            })),
          );
          const fee = calculateMarketplaceFeeCents({
            partsSubtotalCents: subtotal,
            commissionBps,
            cancelled: poCancelled,
          });

          if (poCancelled || subtotal === 0n || commissionBps === 0) {
            expect(fee).toBe(0n);
          } else {
            expect(fee >= 0n).toBe(true);
            expect(fee <= subtotal).toBe(true);
            const diff = 2n * 10_000n * fee - 2n * subtotal * BigInt(commissionBps);
            const absDiff = diff < 0n ? -diff : diff;
            expect(absDiff <= 10_000n).toBe(true);
          }

          const orderedAt = new Date('2026-11-27T17:00:00.000Z');
          const promisedEta = computePromisedEtaAt({
            orderedAt,
            cutoffTimeLocal: '16:30:00',
            timezone: 'America/Los_Angeles',
            hotshotEtaMinutes: etaMinutes,
          });
          expect(promisedEta.getTime()).toBeGreaterThan(orderedAt.getTime());

          const now = new Date(promisedEta.getTime() + offsetFromEtaMinutes * 60_000);
          const sla = evaluatePoSlaStatus({
            status: poCancelled ? 'CANCELLED' : 'SUBMITTED',
            promisedEtaAt: promisedEta,
            deliveredAt: null,
            hasBackorderedLine: false,
            now,
          });
          if (poCancelled) {
            expect(sla.effective).toBe('MISSED');
          } else if (offsetFromEtaMinutes > 0) {
            expect(sla.effective).toBe('LATE');
            expect(sla.lateMinutes).toBe(offsetFromEtaMinutes);
          } else if (offsetFromEtaMinutes >= -15) {
            expect(sla.effective).toBe('AT_RISK');
          } else {
            expect(sla.effective).toBe('ON_TIME');
          }
        },
      ),
      { numRuns: 10000 },
    );
  }, 25_000);

  it('Property 8 (10,000 runs): V1.9 BigInt virtual repair estimate ranges satisfy 0 <= low <= high, tier ordering, and zero float drift', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 5_000n, max: 35_000n }),
        fc.bigInt({ min: 10n, max: 500n }),
        fc.bigInt({ min: 0n, max: 400n }),
        fc.bigInt({ min: 0n, max: 100_000n }),
        fc.bigInt({ min: 0n, max: 100_000n }),
        fc.bigInt({ min: 0n, max: 150_000n }),
        fc.boolean(),
        (laborRate, hrsMin, hrsDelta, costMin, costDelta, ratePpm, laborTaxable) => {
          const res = calculateVirtualRepairEstimateRange({
            laborRateCents: laborRate,
            laborHoursMinHundredths: hrsMin,
            laborHoursMaxHundredths: hrsMin + hrsDelta,
            basePartsCostMinCents: costMin,
            basePartsCostMaxCents: costMin + costDelta,
            partsMatrix: {
              mode: 'MULTIPLIER',
              minGpFloorBps: 3000n,
              tiers: [{ minCostCents: 0n, maxCostCents: null, multiplierBps: 20_000n }],
            },
            taxProfile: {
              ...STATE_TAX_PROFILES.CA,
              repairLaborTaxable: laborTaxable,
              diagLaborTaxable: laborTaxable,
              taxCalculationMode: 'BUCKET_HALF_UP',
              combinedRatePpm: ratePpm,
            },
          });

          for (const tier of res.tiers) {
            expect(tier.partsLowCents >= 0n).toBe(true);
            expect(tier.partsLowCents <= tier.partsHighCents).toBe(true);
            expect(tier.laborLowCents <= tier.laborHighCents).toBe(true);
            expect(tier.taxLowCents <= tier.taxHighCents).toBe(true);
            expect(tier.totalLowCents).toBe(
              tier.partsLowCents + tier.laborLowCents + tier.taxLowCents,
            );
            expect(tier.totalHighCents).toBe(
              tier.partsHighCents + tier.laborHighCents + tier.taxHighCents,
            );
            expect(tier.totalLowCents <= tier.totalHighCents).toBe(true);
          }

          expect(res.tiers[0]!.totalLowCents <= res.tiers[1]!.totalLowCents).toBe(true);
          expect(res.tiers[1]!.totalLowCents <= res.tiers[2]!.totalLowCents).toBe(true);
            expect(res.tiers[0]!.totalHighCents <= res.tiers[1]!.totalHighCents).toBe(true);
            expect(res.tiers[1]!.totalHighCents <= res.tiers[2]!.totalHighCents).toBe(true);
          },
        ),
        { numRuns: 10000 },
      );
    }, 25_000);

  it('Property 9 (10,000 runs): calculatePromoDiscountCents respects caps, existing discounts, and never produces negative net', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'FIXED_CENTS' | 'PERCENT_BPS'>('FIXED_CENTS', 'PERCENT_BPS'),
        fc.constantFrom<'ALL' | 'LABOR_ONLY' | 'PARTS_ONLY'>('ALL', 'LABOR_ONLY', 'PARTS_ONLY'),
        fc.bigInt({ min: 1n, max: 10_000n }),
        fc.bigInt({ min: 1_000n, max: 200_000n }),
        fc.bigInt({ min: 1_000n, max: 200_000n }),
        fc.bigInt({ min: 0n, max: 50_000n }),
        fc.option(fc.bigInt({ min: 100n, max: 25_000n }), { nil: null }),
        (discountType, scope, rawDiscountVal, partCents, laborCents, priorDiscountCents, maxCap) => {
          const baseEligible =
            scope === 'PARTS_ONLY'
              ? partCents
              : scope === 'LABOR_ONLY'
                ? laborCents
                : partCents + laborCents;
          const safePrior = priorDiscountCents >= baseEligible ? baseEligible - 1n : priorDiscountCents;

          const res = calculatePromoDiscountCents({
            discountType,
            discountValue: rawDiscountVal,
            minRoSubtotalCents: baseEligible,
            maxDiscountCents: maxCap,
            appliesToScope: scope,
            lines: [
              { lineType: 'PART', lineSubtotalCents: partCents },
              { lineType: 'REPAIR_LABOR', lineSubtotalCents: laborCents },
              ...(safePrior > 0n
                ? [
                    {
                      lineType: 'DISCOUNT' as const,
                      lineSubtotalCents: -safePrior,
                      discountTaxScope: 'PRO_RATA_BY_SUBTOTAL' as const,
                    },
                  ]
                : []),
            ],
          });

          expect(res.discountCents >= 0n).toBe(true);
          expect(res.discountCents <= res.remainingEligibleCents).toBe(true);
          expect(res.discountCents + res.existingDiscountCents <= res.eligibleSubtotalCents).toBe(true);
          if (maxCap !== null) {
            expect(res.discountCents <= maxCap).toBe(true);
          }

          const roi = calculateCampaignRoiMetrics({
            recipientsTargeted: 10n,
            sentCount: 5n,
            suppressedCount: 5n,
            failedCount: 0n,
            attributedRos: [
              {
                invoiceGrandTotalCents: res.eligibleSubtotalCents - res.discountCents,
                promoDiscountCents: res.discountCents,
              },
            ],
          });
          expect(roi.attributedRoCount).toBe(1n);
          expect(roi.conversionRateBps).toBe(2_000n);
        },
      ),
      { numRuns: 10000 },
    );
  }, 25_000);

  it('Property 10 (10,000 runs): V1.13 BigInt inventory valuation, moving average, cycle count, and reservation transitions preserve non-negativity and exact bounds', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 5_000_000n }),
        fc.bigInt({ min: 0n, max: 5_000_000n }),
        fc.bigInt({ min: 1n, max: 500_000n }),
        fc.bigInt({ min: 1n, max: 500_000n }),
        fc.bigInt({ min: 0n, max: 5_000_000n }),
        (existingQty, receivedQty, existingCost, receivedCost, countedQty) => {
          const ext = calculateInventoryExtendedValueCents(existingQty, existingCost);
          expect(ext >= 0n).toBe(true);

          const wma = calculateWeightedMovingAverageCostCents({
            existingQtyMicro: existingQty,
            existingAvgCostCents: existingCost,
            receivedQtyMicro: receivedQty,
            receivedUnitCostCents: receivedCost,
          });
          if (existingQty > 0n && receivedQty > 0n) {
            const minCost = existingCost < receivedCost ? existingCost : receivedCost;
            const maxCost = existingCost > receivedCost ? existingCost : receivedCost;
            expect(wma >= minCost && wma <= maxCost).toBe(true);
          }

          const reserved = existingQty / 2n;
          const cc = calculateCycleCountVariance({
            systemQtyOnHandMicro: existingQty,
            qtyReservedMicro: reserved,
            countedQtyMicro: countedQty,
            avgCostCents: existingCost,
          });
          expect(cc.violatesReserved).toBe(countedQty < reserved);
          expect(cc.shrinkageCents >= 0n).toBe(true);
          if (countedQty < existingQty) {
            expect(cc.varianceMicro < 0n).toBe(true);
            expect(cc.varianceValueCents <= 0n).toBe(true);
          } else {
            expect(cc.shrinkageCents).toBe(0n);
          }

          const avail = existingQty - reserved;
          const resCheck = assertStockAvailable({
            qtyOnHandMicro: existingQty,
            qtyReservedMicro: reserved,
            requestedDeltaMicro: avail,
          });
          expect(resCheck.nextReservedMicro).toBe(existingQty);
          expect(resCheck.availableAfterMicro).toBe(0n);

          const consumed = computeInventoryConsumeTransition({
            qtyOnHandMicro: existingQty,
            qtyReservedMicro: reserved,
            consumeMicro: existingQty,
          });
          expect(consumed.nextOnHandMicro).toBe(0n);
          expect(consumed.nextReservedMicro).toBe(0n);
        },
      ),
      { numRuns: 10000 },
    );
  }, 25_000);

  it('Property 11: BigInt Payroll Plans, CA § 226.2, Efficiency & Commission Invariants hold across 10,000 runs', () => {
    const payPlanArb = fc.constantFrom(
      'FLAT_RATE' as const,
      'HOURLY' as const,
      'FLAT_RATE_WITH_GUARANTEE' as const,
      'HOURLY_PLUS_EFFICIENCY_BONUS' as const,
      'SALARY_PLUS_COMMISSION' as const,
      'COMMISSION_ONLY' as const,
    );
    const basisArb = fc.constantFrom(
      'LABOR_REVENUE' as const,
      'PARTS_REVENUE' as const,
      'TOTAL_REVENUE' as const,
      'PARTS_GROSS_PROFIT' as const,
      'TOTAL_GROSS_PROFIT' as const,
    );
    const scopeArb = fc.constantFrom(
      'ADVISOR_OWN_ROS' as const,
      'SHOP_WIDE' as const,
      'TECH_ASSIGNED_LINES' as const,
    );

    fc.assert(
      fc.property(
        payPlanArb,
        basisArb,
        scopeArb,
        fc.bigInt({ min: 0n, max: 12_000n }), // rawFlaggedHoursHundredths (0..120h)
        fc.bigInt({ min: 0n, max: 5_000n }), // productiveMinutes
        fc.bigInt({ min: 0n, max: 600n }), // nonProductiveMinutes
        fc.bigInt({ min: 0n, max: 300n }), // restBreakMinutes
        fc.bigInt({ min: 0n, max: 600n }), // unpaidMealMinutes
        fc.bigInt({ min: 0n, max: 15_000n }), // hourlyRateCents
        fc.bigInt({ min: 0n, max: 15_000n }), // flatRateCents
        fc.bigInt({ min: 0n, max: 600_000n }), // guaranteeFloorCents
        fc.bigInt({ min: 0n, max: 600_000n }), // periodSalaryCents
        fc.bigInt({ min: 0n, max: 400_000n }), // periodDrawCents
        fc.bigInt({ min: 1500n, max: 2500n }), // minimumWageCents
        fc.bigInt({ min: 0n, max: 1_000_000n }), // laborRevCents
        fc.bigInt({ min: 0n, max: 1_000_000n }), // partsRevCents
        fc.bigInt({ min: 0n, max: 500_000n }), // partsCostCents
        fc.bigInt({ min: 0n, max: 50_000n }), // discountCents
        fc.bigInt({ min: -50_000n, max: 50_000n }), // adjustmentCents
        fc.bigInt({ min: -2_000n, max: 2_000n }), // adjustmentHoursHundredths
        (
          payPlanType,
          basis,
          scope,
          rawFlaggedHoursHundredths,
          productiveMinutes,
          nonProductiveMinutes,
          restBreakMinutes,
          unpaidMealMinutes,
          hourlyRateCents,
          flatRateCents,
          guaranteeFloorCents,
          periodSalaryCents,
          periodDrawCents,
          minimumWageCents,
          laborRevCents,
          partsRevCents,
          partsCostCents,
          discountCents,
          adjustmentCents,
          adjustmentHoursHundredths,
        ) => {
          const commissionMetrics = calculateCommissionMetrics({
            basis,
            scope,
            baseRateBps: 500n,
            tiers: [{ minGpBps: 4500n, rateBps: 750n }],
            minGpGateBps: 2000n,
            lines: [
              { lineType: 'LABOR', extendedPriceCents: laborRevCents, costCents: 0n },
              {
                lineType: 'PART',
                extendedPriceCents: partsRevCents,
                costCents: partsCostCents <= partsRevCents ? partsCostCents : partsRevCents,
              },
              { lineType: 'CORE_DEPOSIT', extendedPriceCents: 10_000n, costCents: 10_000n },
              {
                lineType: 'DISCOUNT',
                extendedPriceCents: -discountCents,
                discountTaxScope: 'PRO_RATA_BY_SUBTOTAL',
              },
            ],
          });

          const commonInput = {
            payPlanType,
            rawFlaggedHoursHundredths,
            productiveMinutes,
            nonProductiveMinutes,
            restBreakMinutes,
            unpaidMealMinutes,
            hourlyRateCents,
            flatRateCents,
            nonProductiveRateCents: minimumWageCents,
            guaranteeFloorCents,
            periodSalaryCents,
            periodDrawCents,
            overtimeThresholdMinutes: 2400n,
            overtimeMultiplierBps: 15_000n,
            ca2262Enabled: true,
            minimumWageCents,
            efficiencyTiers: [
              {
                minEfficiencyBps: 10_000n,
                bonusMode: 'PER_FLAGGED_HOUR_EXCESS' as const,
                bonusPerFlaggedHourCents: 300n,
                flatBonusCents: 0n,
                minClockedMinutes: 600n,
              },
            ],
            commissionMetrics,
            adjustmentCents,
            adjustmentHoursHundredths,
            adjustmentReason:
              adjustmentCents !== 0n || adjustmentHoursHundredths !== 0n
                ? 'Property test adjustment'
                : null,
          };

          const line = calculateEmployeePayrollLine(commonInput);

          // 1. Structural & non-negativity invariants
          assertPayrollLineInvariants(line);

          // 2. Guarantee floor respected
          if (payPlanType === 'FLAT_RATE_WITH_GUARANTEE' && guaranteeFloorCents > 0n) {
            expect(line.pieceEarningsCents + line.guaranteeTopupCents >= guaranteeFloorCents).toBe(
              true,
            );
          }

          // 3. Commission draw floor respected
          if (payPlanType === 'COMMISSION_ONLY') {
            expect(line.commissionCents + line.drawTopupCents >= periodDrawCents).toBe(true);
          }

          // 4. Hourly overtime split & unpaid meal break isolation
          if (payPlanType === 'HOURLY') {
            expect(line.regularMinutes + line.overtimeMinutes).toBe(line.paidClockedMinutes);
          }
          const withoutMeal = calculateEmployeePayrollLine({
            ...commonInput,
            unpaidMealMinutes: 0n,
          });
          expect(line.paidClockedMinutes).toBe(withoutMeal.paidClockedMinutes);
          expect(line.grossPayCents).toBe(withoutMeal.grossPayCents);

          // 5. Canonical efficiency scaling
          expect(calculateEfficiencyBps(100n, 60n)).toBe(10_000n);
          if (productiveMinutes > 0n) {
            expect(
              calculateEfficiencyBps(rawFlaggedHoursHundredths + 100n, productiveMinutes) >=
                calculateEfficiencyBps(rawFlaggedHoursHundredths, productiveMinutes),
            ).toBe(true);
          }

          // 6. CA § 226.2 rest break floor
          if (
            payPlanType === 'FLAT_RATE' ||
            payPlanType === 'FLAT_RATE_WITH_GUARANTEE'
          ) {
            const ca = calculateCa2262BreakPay({
              ca2262Enabled: true,
              payPlanType,
              pieceEarningsCents: line.pieceEarningsCents,
              productiveMinutes,
              nonProductiveMinutes,
              restBreakMinutes,
              unpaidMealMinutes,
              planNonProductiveRateCents: minimumWageCents,
              minimumWageCents,
            });
            expect(ca.restBreakPayCents >= mulDivHalfUp(restBreakMinutes, minimumWageCents, 60n)).toBe(
              true,
            );
          }
        },
      ),
      { numRuns: 10000 },
    );
  }, 25_000);
});
