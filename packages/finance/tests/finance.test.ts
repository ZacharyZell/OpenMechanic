import { describe, expect, it } from 'vitest';
import {
  FinanceMathError,
  InsufficientStockError,
  InvalidStateTransitionError,
  MAX_MARKETPLACE_COMMISSION_BPS,
  STATE_TAX_PROFILES,
  ShopSupplyComplianceError,
  assertStockAvailable,
  assertTransitionCoreCustomerStatus,
  assertTransitionCoreVendorStatus,
  assertTransitionPurchaseOrder,
  assertTransitionRepairOrder,
  assertTransitionRoRevision,
  calculateCampaignRoiMetrics,
  calculateCoreReturnCredit,
  calculateCycleCountVariance,
  calculateInventoryExtendedValueCents,
  calculateInvoiceBalance,
  calculateLineSubtotal,
  calculateMarketplaceFeeCents,
  calculatePartLinePricing,
  calculatePartSellPrice,
  calculatePartsGpBps,
  calculatePoPartsSubtotalCents,
  calculatePromoDiscountCents,
  calculateRoTotalsAndTax,
  calculateShopSuppliesFee,
  calculateVirtualRepairEstimateRange,
  calculateWeightedMovingAverageCostCents,
  computeInventoryConsumeTransition,
  computePromisedEtaAt,
  evaluatePoSlaStatus,
  expandCoreUnitsForLine,
  hoursToHundredths,
  calculateEfficiencyBps,
  selectHighestEfficiencyTier,
  resolveCommissionRateBps,
  allocateDiscountToBuckets,
  calculateCommissionMetrics,
  calculateCa2262BreakPay,
  calculateEmployeePayrollLine,
  assertPayrollLineInvariants,
  formatCentsAsDollars,
  formatMinutesAsDecimalHours,
  formatHundredthsAsDecimal,
  MAX_MANUAL_ADJUSTMENT_CENTS,
  MAX_MANUAL_ADJUSTMENT_HOURS_HUNDREDTHS,
  isRoRevisionSnapshotFrozen,
  mulDivHalfUp,
  qtyToMicro,
  resolveLaborRateCents,
  validateBarCeilingOverrun,
} from '../src/index.js';

describe('@openmechanic/finance', () => {
  describe('mulDivHalfUp & scaling primitives', () => {
    it('rounds symmetric half-away-from-zero without pre-truncating division', () => {
      // 1.5 * 3 = 4.5 -> 5 (not truncated 1*3=3 or 4)
      expect(mulDivHalfUp(15_000n, 3n, 10_000n)).toBe(5n);
      // -1.5 * 3 = -4.5 -> -5
      expect(mulDivHalfUp(-15_000n, 3n, 10_000n)).toBe(-5n);
      // 0.0049 * 100 -> 0
      expect(mulDivHalfUp(49n, 100n, 10_000n)).toBe(0n);
      // Exact half
      expect(mulDivHalfUp(1n, 1n, 2n)).toBe(1n);
      expect(mulDivHalfUp(-1n, 1n, 2n)).toBe(-1n);
      expect(() => mulDivHalfUp(1n, 1n, 0n)).toThrow(FinanceMathError);

      expect(qtyToMicro('2.5')).toBe(25_000n);
      expect(hoursToHundredths('1.75')).toBe(175n);
    });

    it('calculates line subtotals accurately for parts, labor, and core-bearing parts', () => {
      const part = calculateLineSubtotal({
        lineType: 'PART',
        qtyMicro: 20_000n, // 2
        unitPriceCents: 4999n,
        corePriceCents: 1500n,
        hoursHundredths: 0n,
        laborRateCents: 0n,
        discountCents: 500n,
      });
      expect(part.grossLineCents).toBe(9998n);
      expect(part.lineSubtotalCents).toBe(9498n);
      expect(part.coreSubtotalCents).toBe(3000n);

      const labor = calculateLineSubtotal({
        lineType: 'REPAIR_LABOR',
        qtyMicro: 0n,
        unitPriceCents: 0n,
        hoursHundredths: 155n, // 1.55 hrs
        laborRateCents: 16500n, // $165/hr -> 25575 cents
        discountCents: 0n,
      });
      expect(labor.lineSubtotalCents).toBe(25575n);

      // Fractional qty rejected on core-bearing parts
      expect(() =>
        calculateLineSubtotal({
          lineType: 'PART',
          qtyMicro: 15_000n, // 1.5
          unitPriceCents: 5000n,
          corePriceCents: 1000n,
          hoursHundredths: 0n,
          laborRateCents: 0n,
          discountCents: 0n,
        }),
      ).toThrow(FinanceMathError);
    });
  });

  describe('Parts markup matrices & strict core exclusion', () => {
    it('supports MULTIPLIER, TARGET_GP (< 9900n), COMPOUND_GRADUATED, and minGpFloorBps', () => {
      const mult = calculatePartSellPrice(5000n, {
        mode: 'MULTIPLIER',
        minGpFloorBps: 4000n,
        tiers: [{ minCostCents: 0n, maxCostCents: null, multiplierBps: 20_000n }],
      });
      expect(mult.unitSellCents).toBe(10_000n);
      expect(mult.gpBps).toBe(5000n);
      expect(mult.floorApplied).toBe(false);

      // Floor enforcement clamps 1.2x (16.67% GP) up to 40% GP (1.6667x -> 8333)
      const floored = calculatePartSellPrice(5000n, {
        mode: 'MULTIPLIER',
        minGpFloorBps: 4000n,
        tiers: [{ minCostCents: 0n, maxCostCents: null, multiplierBps: 12_000n }],
      });
      expect(floored.floorApplied).toBe(true);
      expect(floored.unitSellCents).toBe(8333n);

      const targetGp = calculatePartSellPrice(6000n, {
        mode: 'TARGET_GP',
        minGpFloorBps: 0n,
        tiers: [{ minCostCents: 0n, maxCostCents: null, targetGpBps: 4000n }],
      });
      expect(targetGp.unitSellCents).toBe(10_000n);

      expect(() =>
        calculatePartSellPrice(1000n, {
          mode: 'TARGET_GP',
          minGpFloorBps: 0n,
          tiers: [{ minCostCents: 0n, maxCostCents: null, targetGpBps: 9900n }],
        }),
      ).toThrow(FinanceMathError);

      // Compound graduated: $0-$10 @ 3.0x ($30), $10-$50 @ 2.0x ($80), $50+ @ 1.5x ($30 on $20) = $140 on $70 cost
      const compound = calculatePartSellPrice(7000n, {
        mode: 'COMPOUND_GRADUATED',
        minGpFloorBps: 0n,
        tiers: [
          { minCostCents: 0n, maxCostCents: 1000n, multiplierBps: 30_000n },
          { minCostCents: 1000n, maxCostCents: 5000n, multiplierBps: 20_000n },
          { minCostCents: 5000n, maxCostCents: null, multiplierBps: 15_000n },
        ],
      });
      expect(compound.unitSellCents).toBe(14_000n);
    });

    it('strictly excludes core deposits from markup and Parts GP%', () => {
      const matrix = {
        mode: 'MULTIPLIER' as const,
        minGpFloorBps: 0n,
        tiers: [{ minCostCents: 0n, maxCostCents: null, multiplierBps: 20_000n }],
      };
      const withCore = calculatePartLinePricing({
        unitCostCents: 5000n,
        corePriceCents: 4500n,
        matrix,
      });
      const withoutCore = calculatePartLinePricing({
        unitCostCents: 5000n,
        corePriceCents: 0n,
        matrix,
      });

      expect(withCore.unitSellCents).toBe(withoutCore.unitSellCents);
      expect(withCore.gpBps).toBe(withoutCore.gpBps);
      expect(withCore.corePriceCents).toBe(4500n);
      expect(
        calculatePartsGpBps({ partsRetailCents: 10_000n, partsCostCents: 5000n }),
      ).toBe(5000n);
    });
  });

  describe('Hierarchical labor rate resolution', () => {
    const shopMatrix = {
      baseRateCents: 15_000n,
      mode: 'TIERED_HOURS' as const,
      tiers: [
        { minHoursHundredths: 0n, maxHoursHundredths: 100n, rateCents: 17_500n, label: 'Quick' },
        { minHoursHundredths: 101n, maxHoursHundredths: null, rateCents: 15_500n, label: 'Std' },
      ],
    };
    const customerMatrix = {
      baseRateCents: 13_500n,
      mode: 'FLAT' as const,
      tiers: [],
    };

    it('resolves Line -> Vehicle -> Customer Matrix -> Shop Matrix -> Base Rate', () => {
      expect(
        resolveLaborRateCents({
          hoursHundredths: 50n,
          lineOverrideRateCents: 19_000n,
          vehicleOverrideRateCents: 12_000n,
          customerMatrix,
          shopMatrix,
          shopBaseRateCents: 14_000n,
        }).source,
      ).toBe('LINE_OVERRIDE');

      expect(
        resolveLaborRateCents({
          hoursHundredths: 50n,
          vehicleOverrideRateCents: 12_000n,
          customerMatrix,
          shopMatrix,
          shopBaseRateCents: 14_000n,
        }),
      ).toEqual({ rateCents: 12_000n, source: 'VEHICLE_OVERRIDE', tierLabel: null });

      expect(
        resolveLaborRateCents({
          hoursHundredths: 50n,
          customerMatrix,
          shopMatrix,
          shopBaseRateCents: 14_000n,
        }).rateCents,
      ).toBe(13_500n);

      expect(
        resolveLaborRateCents({
          hoursHundredths: 50n,
          shopMatrix,
          shopBaseRateCents: 14_000n,
        }),
      ).toEqual({ rateCents: 17_500n, source: 'SHOP_MATRIX', tierLabel: 'Quick' });

      expect(
        resolveLaborRateCents({
          hoursHundredths: 50n,
          shopBaseRateCents: 14_000n,
        }).source,
      ).toBe('SHOP_BASE_RATE');
    });
  });

  describe('Shop supplies & environmental fee engine', () => {
    it('enforces fee_exempt suppression, min/max caps, and CA_BAR unitemized block', () => {
      const pctRule = {
        enabled: true,
        basis: 'LABOR' as const,
        rateBps: 500n, // 5%
        flatCents: 0n,
        perTireCents: 0n,
        minCents: 500n,
        maxCapCents: 3500n,
        itemizedOnly: false,
      };

      expect(() =>
        calculateShopSuppliesFee({
          complianceProfile: 'CA_BAR',
          customerFeeExempt: false,
          rule: pctRule,
          laborSubtotalCents: 20_000n,
          partsSubtotalCents: 10_000n,
        }),
      ).toThrow(ShopSupplyComplianceError);

      // Exempt customer suppresses fee
      expect(
        calculateShopSuppliesFee({
          complianceProfile: 'STANDARD',
          customerFeeExempt: true,
          rule: pctRule,
          laborSubtotalCents: 20_000n,
          partsSubtotalCents: 10_000n,
        }),
      ).toEqual({
        feeCents: 0n,
        suppressed: true,
        suppressedReason: 'CUSTOMER_FEE_EXEMPT',
      });

      // Min cap & max cap
      expect(
        calculateShopSuppliesFee({
          complianceProfile: 'STANDARD',
          customerFeeExempt: false,
          rule: pctRule,
          laborSubtotalCents: 5000n, // 5% = 250 -> clamped to min 500
          partsSubtotalCents: 0n,
        }).feeCents,
      ).toBe(500n);

      expect(
        calculateShopSuppliesFee({
          complianceProfile: 'STANDARD',
          customerFeeExempt: false,
          rule: pctRule,
          laborSubtotalCents: 100_000n, // 5% = 5000 -> clamped to max 3500
          partsSubtotalCents: 0n,
        }).feeCents,
      ).toBe(3500n);
    });
  });

  describe('Split-tax, discount_tax_scope, rate_ppm & state profiles', () => {
    it('applies CA parts-only vs NY full-service taxability and all 4 discount_tax_scope modes', () => {
      const caProfile = {
        ...STATE_TAX_PROFILES.CA,
        taxCalculationMode: 'BUCKET_HALF_UP' as const,
        combinedRatePpm: 88_750n, // 8.875%
        components: [
          { name: 'CA State', level: 'STATE' as const, ratePpm: 60_000n },
          { name: 'County/Local', level: 'COUNTY' as const, ratePpm: 28_750n },
        ],
      };

      const lines = [
        { id: 'p1', lineType: 'PART' as const, lineSubtotalCents: 10_000n },
        { id: 'l1', lineType: 'REPAIR_LABOR' as const, lineSubtotalCents: 10_000n },
      ];

      // PRO_RATA_BY_SUBTOTAL: $20 discount splits $10 parts / $10 labor -> taxable base = $90 -> 9000 * 0.08875 = 798.75
      // Component split: 9000 * 0.06 = 540; 9000 * 0.02875 = 258.75 -> 259 -> total 799
      const proRata = calculateRoTotalsAndTax({
        profile: caProfile,
        customerTaxExempt: false,
        lines: [
          ...lines,
          {
            id: 'd1',
            lineType: 'DISCOUNT',
            lineSubtotalCents: -2000n,
            discountAmountCents: 2000n,
            discountTaxScope: 'PRO_RATA_BY_SUBTOTAL',
          },
        ],
      });
      expect(proRata.taxableBaseCents).toBe(9000n);
      expect(proRata.nonTaxableBaseCents).toBe(9000n);
      expect(proRata.taxCents).toBe(799n);
      expect(proRata.grandTotalCents).toBe(18_799n);

      // PARTS_ONLY reduces only taxable parts -> taxable base = $80
      const partsOnly = calculateRoTotalsAndTax({
        profile: caProfile,
        customerTaxExempt: false,
        lines: [
          ...lines,
          {
            id: 'd1',
            lineType: 'DISCOUNT',
            lineSubtotalCents: -2000n,
            discountAmountCents: 2000n,
            discountTaxScope: 'PARTS_ONLY',
          },
        ],
      });
      expect(partsOnly.taxableBaseCents).toBe(8000n);

      // LABOR_ONLY reduces only non-taxable labor -> taxable base stays $100
      const laborOnly = calculateRoTotalsAndTax({
        profile: caProfile,
        customerTaxExempt: false,
        lines: [
          ...lines,
          {
            id: 'd1',
            lineType: 'DISCOUNT',
            lineSubtotalCents: -2000n,
            discountAmountCents: 2000n,
            discountTaxScope: 'LABOR_ONLY',
          },
        ],
      });
      expect(laborOnly.taxableBaseCents).toBe(10_000n);

      // PRE_TAX_NON_TAXABLE never reduces taxable base
      const preTaxNonTax = calculateRoTotalsAndTax({
        profile: caProfile,
        customerTaxExempt: false,
        lines: [
          ...lines,
          {
            id: 'd1',
            lineType: 'DISCOUNT',
            lineSubtotalCents: -2000n,
            discountAmountCents: 2000n,
            discountTaxScope: 'PRE_TAX_NON_TAXABLE',
          },
        ],
      });
      expect(preTaxNonTax.taxableBaseCents).toBe(10_000n);
      expect(preTaxNonTax.nonTaxableBaseCents).toBe(8_000n);
      expect(preTaxNonTax.discountCents).toBe(2_000n);

      // Excessive discounts cap cleanly at eligible buckets, preserving conservation & >= 0n
      const overDiscounted = calculateRoTotalsAndTax({
        profile: caProfile,
        customerTaxExempt: false,
        lines: [
          ...lines,
          {
            id: 'd-over-parts',
            lineType: 'DISCOUNT',
            lineSubtotalCents: -50_000n,
            discountAmountCents: 50_000n,
            discountTaxScope: 'PARTS_ONLY',
          },
          {
            id: 'd-over-nontax',
            lineType: 'DISCOUNT',
            lineSubtotalCents: -50_000n,
            discountAmountCents: 50_000n,
            discountTaxScope: 'PRE_TAX_NON_TAXABLE',
          },
        ],
      });
      expect(overDiscounted.discountCents).toBe(20_000n);
      expect(overDiscounted.taxableBaseCents).toBe(0n);
      expect(overDiscounted.nonTaxableBaseCents).toBe(0n);
      expect(overDiscounted.grandTotalCents).toBe(0n);

      // NY full-service taxes both parts & repair labor
      const ny = calculateRoTotalsAndTax({
        profile: {
          ...STATE_TAX_PROFILES.NY,
          taxCalculationMode: 'LINE_HALF_UP',
          combinedRatePpm: 80_000n, // 8%
        },
        customerTaxExempt: false,
        lines,
      });
      expect(ny.taxableBaseCents).toBe(20_000n);
      expect(ny.taxCents).toBe(1600n);

      // Tax-exempt certificate zeroes all tax
      const exempt = calculateRoTotalsAndTax({
        profile: caProfile,
        customerTaxExempt: true,
        taxExemptCertNo: 'CA-RESALE-9988',
        lines,
      });
      expect(exempt.taxExemptApplied).toBe(true);
      expect(exempt.taxCents).toBe(0n);
    });
  });

  describe('Core deposits, invoice balance, BAR ceilings & state machines', () => {
    it('supports partial multi-unit core return credits with core tax reversal', () => {
      const units = expandCoreUnitsForLine({
        roLineItemId: 'line-caliper-1',
        qty: 2,
        unitCustomerCoreCents: 5000n,
        unitVendorCoreCents: 4000n,
        coreTaxable: true,
        combinedRatePpm: 80_000n, // 8% -> 400 cents/unit
      });
      expect(units).toHaveLength(2);
      expect(units[0]?.customerCoreTaxCents).toBe(400n);

      // Return only 1 of 2 cores
      const partialCredit = calculateCoreReturnCredit({
        units: [units[0]!],
        refundTaxOnCoreReturn: true,
      });
      expect(partialCredit).toEqual({
        unitIndices: [1],
        subtotalCents: 5000n,
        taxCents: 400n,
        totalCreditCents: 5400n,
      });

      // Prevent double-refunding an already credited unit
      expect(() =>
        calculateCoreReturnCredit({
          units: [{ ...units[0]!, customerStatus: 'CREDITED_TO_CUSTOMER' }],
          refundTaxOnCoreReturn: true,
        }),
      ).toThrow(FinanceMathError);
    });

    it('computes invoice balance equation ignoring PENDING/FAILED entries', () => {
      const bal = calculateInvoiceBalance({
        grandTotalCents: 50_000n,
        payments: [
          { amountCents: 20_000n, status: 'SETTLED' },
          { amountCents: 15_000n, status: 'PENDING' },
          { amountCents: 5_000n, status: 'FAILED' },
        ],
        refunds: [{ amountCents: 2_500n, status: 'SETTLED' }],
        creditMemos: [{ totalCents: 5_400n }],
      });
      // 50000 - 20000 + 2500 - 5400 = 27100
      expect(bal.balanceDueCents).toBe(27_100n);
      expect(bal.derivedStatus).toBe('PARTIALLY_PAID');
    });

    it('enforces CA_BAR $0, NY_82 $0, and FL_559 max($10, 10%) capped at $50 boundaries', () => {
      expect(
        validateBarCeilingOverrun({
          complianceProfile: 'CA_BAR',
          authorizedCeilingCents: 50_000n,
          proposedTotalCents: 50_001n,
        }).allowed,
      ).toBe(false);

      expect(
        validateBarCeilingOverrun({
          complianceProfile: 'NY_82',
          authorizedCeilingCents: 50_000n,
          proposedTotalCents: 50_001n,
        }).allowed,
      ).toBe(false);

      // FL_559 on $50 -> max($10, $5) = $10 (1000n)
      const flSmall = validateBarCeilingOverrun({
        complianceProfile: 'FL_559',
        authorizedCeilingCents: 5000n,
        proposedTotalCents: 6000n,
      });
      expect(flSmall.maxPermittedOverageCents).toBe(1000n);
      expect(flSmall.allowed).toBe(true);

      // FL_559 on $300 -> 10% = $30 (3000n)
      const flMid = validateBarCeilingOverrun({
        complianceProfile: 'FL_559',
        authorizedCeilingCents: 30_000n,
        proposedTotalCents: 33_001n,
      });
      expect(flMid.maxPermittedOverageCents).toBe(3000n);
      expect(flMid.allowed).toBe(false);

      // FL_559 on $1000 -> capped at $50 (5000n)
      const flCap = validateBarCeilingOverrun({
        complianceProfile: 'FL_559',
        authorizedCeilingCents: 100_000n,
        proposedTotalCents: 105_000n,
      });
      expect(flCap.maxPermittedOverageCents).toBe(5000n);
      expect(flCap.allowed).toBe(true);
    });

    it('enforces forward-only state machine transitions across revisions, ROs, POs, and cores', () => {
      expect(isRoRevisionSnapshotFrozen('DRAFT')).toBe(false);
      expect(isRoRevisionSnapshotFrozen('SENT')).toBe(true);

      expect(() => assertTransitionRoRevision('DRAFT', 'SENT')).not.toThrow();
      expect(() => assertTransitionRoRevision('AUTHORIZED', 'DRAFT')).toThrow(
        InvalidStateTransitionError,
      );

      expect(() => assertTransitionRepairOrder('INTAKE', 'AWAITING_AUTH')).not.toThrow();
      expect(() => assertTransitionRepairOrder('INVOICED', 'IN_BAY')).toThrow(
        InvalidStateTransitionError,
      );

      expect(() =>
        assertTransitionPurchaseOrder('DRAFT', 'SUBMITTED'),
      ).not.toThrow();
      expect(() => assertTransitionPurchaseOrder('BILLED', 'RECEIVED')).toThrow(
        InvalidStateTransitionError,
      );

      expect(() =>
        assertTransitionCoreCustomerStatus('CHARGED_TO_CUSTOMER', 'OLD_CORE_RETURNED'),
      ).not.toThrow();
      expect(() =>
        assertTransitionCoreCustomerStatus('CREDITED_TO_CUSTOMER', 'OLD_CORE_RETURNED'),
      ).toThrow(InvalidStateTransitionError);

      expect(() =>
        assertTransitionCoreVendorStatus('PENDING_REMOVAL', 'IN_CORE_BIN'),
      ).not.toThrow();
      expect(() =>
        assertTransitionCoreVendorStatus('VENDOR_CREDITED', 'SHIPPED_TO_VENDOR'),
      ).toThrow(InvalidStateTransitionError);
    });
  });

  describe('V1.7 Marketplace Commission & Delivery SLA Math', () => {
    it('computes pure BigInt marketplace fees using both object and positional signatures and rejects out-of-range inputs', () => {
      expect(
        calculateMarketplaceFeeCents({
          partsSubtotalCents: 12_550n,
          commissionBps: 250,
        }),
      ).toBe(314n); // 12550 * 250 / 10000 = 313.75 -> 314n

      expect(calculateMarketplaceFeeCents(10_000n, 350)).toBe(350n);
      expect(
        calculateMarketplaceFeeCents({
          partsSubtotalCents: 50_000n,
          commissionBps: 500,
          cancelled: true,
        }),
      ).toBe(0n);

      expect(() =>
        calculateMarketplaceFeeCents({
          partsSubtotalCents: -1n,
          commissionBps: 100,
        }),
      ).toThrow(FinanceMathError);

      expect(() =>
        calculateMarketplaceFeeCents({
          partsSubtotalCents: 10_000n,
          commissionBps: MAX_MARKETPLACE_COMMISSION_BPS + 1,
        }),
      ).toThrow(FinanceMathError);

      // Net PO parts subtotal excludes cancelled lines and any core/tax
      const poSubtotal = calculatePoPartsSubtotalCents([
        { qtyMicro: 20_000n, unitCostCents: 4450n }, // 8900
        { qtyMicro: 15_000n, unitCostCents: 1000n }, // 1500
        { qtyMicro: 10_000n, unitCostCents: 9999n, cancelled: true },
      ]);
      expect(poSubtotal).toBe(10_400n);
      expect(calculateMarketplaceFeeCents({ partsSubtotalCents: poSubtotal, commissionBps: 250 })).toBe(260n);
    });

    it('computes cutoff-aware promised ETA and deterministic PO SLA states', () => {
      // 10:00 AM Pacific -> before 16:30 cutoff -> +45 min
      const beforeCutoff = new Date('2026-11-27T18:00:00.000Z'); // 10:00 PST (UTC-8)
      const etaSameDay = computePromisedEtaAt({
        orderedAt: beforeCutoff,
        cutoffTimeLocal: '16:30:00',
        timezone: 'America/Los_Angeles',
        hotshotEtaMinutes: 45,
      });
      expect(etaSameDay.toISOString()).toBe('2026-11-27T18:45:00.000Z');

      // 17:00 PM Saturday Pacific -> after 16:30 cutoff -> skips Sunday -> Monday 09:00 PST + 30 min
      const satAfterCutoff = new Date('2026-11-29T01:00:00.000Z'); // Sat Nov 28 17:00 PST
      const etaNextBiz = computePromisedEtaAt({
        orderedAt: satAfterCutoff,
        cutoffTimeLocal: '16:30:00',
        timezone: 'America/Los_Angeles',
        hotshotEtaMinutes: 30,
      });
      expect(etaNextBiz.toISOString()).toBe('2026-11-30T17:30:00.000Z'); // Mon Nov 30 09:30 PST

      const slaAtRisk = evaluatePoSlaStatus({
        status: 'SUBMITTED',
        promisedEtaAt: new Date('2026-11-27T18:45:00.000Z'),
        deliveredAt: null,
        hasBackorderedLine: false,
        now: new Date('2026-11-27T18:35:00.000Z'),
      });
      expect(slaAtRisk).toEqual({ stored: 'PENDING', effective: 'AT_RISK', lateMinutes: 0 });

      const slaLate = evaluatePoSlaStatus({
        status: 'SUBMITTED',
        promisedEtaAt: new Date('2026-11-27T18:45:00.000Z'),
        deliveredAt: null,
        hasBackorderedLine: false,
        now: new Date('2026-11-27T19:10:00.000Z'),
      });
      expect(slaLate).toEqual({ stored: 'PENDING', effective: 'LATE', lateMinutes: 25 });

      const slaBackordered = evaluatePoSlaStatus({
        status: 'SUBMITTED',
        promisedEtaAt: new Date('2026-11-27T18:45:00.000Z'),
        deliveredAt: null,
        hasBackorderedLine: true,
        now: new Date('2026-11-27T19:00:00.000Z'),
      });
      expect(slaBackordered).toEqual({ stored: 'MISSED', effective: 'MISSED', lateMinutes: 15 });
    });

    it('calculates V1.9 Good/Better/Best BigInt virtual estimate ranges honoring CA vs NY tax rules', () => {
      const caEst = calculateVirtualRepairEstimateRange({
        laborRateCents: 18500n,
        laborHoursMinHundredths: 120n,
        laborHoursMaxHundredths: 180n,
        basePartsCostMinCents: 6500n,
        basePartsCostMaxCents: 15500n,
        partsMatrix: {
          mode: 'MULTIPLIER',
          minGpFloorBps: 4000n,
          tiers: [{ minCostCents: 0n, maxCostCents: null, multiplierBps: 20_000n }],
        },
        taxProfile: {
          ...STATE_TAX_PROFILES.CA,
          taxCalculationMode: 'BUCKET_HALF_UP',
          combinedRatePpm: 92_500n,
        },
      });

      expect(caEst.laborLowCents).toBe(22_200n);
      expect(caEst.laborHighCents).toBe(33_300n);
      expect(caEst.tiers).toHaveLength(3);
      expect(caEst.tiers[0]!.optionTier).toBe('GOOD');
      expect(caEst.tiers[1]!.optionTier).toBe('BETTER');
      expect(caEst.tiers[2]!.optionTier).toBe('BEST');
      expect(caEst.tiers[0]!.totalLowCents <= caEst.tiers[1]!.totalLowCents).toBe(true);
      expect(caEst.tiers[1]!.totalLowCents <= caEst.tiers[2]!.totalLowCents).toBe(true);
      // CA parts-only tax: BETTER low parts = 6500 * 2 = 13000 * 9.25% = 1202.5 -> 1203n
      expect(caEst.tiers[1]!.partsLowCents).toBe(13_000n);
      expect(caEst.tiers[1]!.taxLowCents).toBe(1_203n);
      expect(JSON.stringify(caEst, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain('unitCost');
    });

    it('calculates V1.10 BigInt promo discounts accounting for existing DISCOUNT lines and computes campaign ROI', () => {
      const fixed = calculatePromoDiscountCents({
        discountType: 'FIXED_CENTS',
        discountValue: 2_500n,
        minRoSubtotalCents: 15_000n,
        maxDiscountCents: null,
        appliesToScope: 'ALL',
        lines: [
          { lineType: 'PART', lineSubtotalCents: 12_000n },
          { lineType: 'REPAIR_LABOR', lineSubtotalCents: 10_000n },
        ],
      });
      expect(fixed.eligibleSubtotalCents).toBe(22_000n);
      expect(fixed.existingDiscountCents).toBe(0n);
      expect(fixed.remainingEligibleCents).toBe(22_000n);
      expect(fixed.discountCents).toBe(2_500n);
      expect(fixed.discountTaxScope).toBe('PRO_RATA_BY_SUBTOTAL');

      // Existing $210 manual discount leaves only $10 remaining on $220 RO -> clamps $25 promo to $10
      const clampedWithExisting = calculatePromoDiscountCents({
        discountType: 'FIXED_CENTS',
        discountValue: 2_500n,
        minRoSubtotalCents: 15_000n,
        maxDiscountCents: null,
        appliesToScope: 'ALL',
        lines: [
          { lineType: 'PART', lineSubtotalCents: 12_000n },
          { lineType: 'REPAIR_LABOR', lineSubtotalCents: 10_000n },
          { lineType: 'DISCOUNT', lineSubtotalCents: -21_000n, discountTaxScope: 'PRO_RATA_BY_SUBTOTAL' },
        ],
      });
      expect(clampedWithExisting.remainingEligibleCents).toBe(1_000n);
      expect(clampedWithExisting.discountCents).toBe(1_000n);

      // Percent + max cap on LABOR_ONLY
      const cappedPct = calculatePromoDiscountCents({
        discountType: 'PERCENT_BPS',
        discountValue: 1_500n,
        minRoSubtotalCents: 10_000n,
        maxDiscountCents: 3_000n,
        appliesToScope: 'LABOR_ONLY',
        lines: [
          { lineType: 'PART', lineSubtotalCents: 18_000n },
          { lineType: 'REPAIR_LABOR', lineSubtotalCents: 25_000n },
        ],
      });
      expect(cappedPct.eligibleSubtotalCents).toBe(25_000n);
      expect(cappedPct.discountCents).toBe(3_000n);
      expect(cappedPct.discountTaxScope).toBe('LABOR_ONLY');

      expect(() =>
        calculatePromoDiscountCents({
          discountType: 'FIXED_CENTS',
          discountValue: 2_500n,
          minRoSubtotalCents: 15_000n,
          maxDiscountCents: null,
          appliesToScope: 'ALL',
          lines: [{ lineType: 'PART', lineSubtotalCents: 14_999n }],
        }),
      ).toThrow(FinanceMathError);

      const roiZero = calculateCampaignRoiMetrics({
        recipientsTargeted: 10n,
        sentCount: 0n,
        suppressedCount: 10n,
        failedCount: 0n,
        attributedRos: [],
      });
      expect(roiZero.conversionRateBps).toBe(0n);
      expect(roiZero.revenuePerSentCents).toBe(0n);

      const roi = calculateCampaignRoiMetrics({
        recipientsTargeted: 5n,
        sentCount: 3n,
        suppressedCount: 2n,
        failedCount: 0n,
        attributedRos: [
          { invoiceGrandTotalCents: 42_500n, promoDiscountCents: 2_500n },
          { invoiceGrandTotalCents: 20_000n, promoDiscountCents: 1_500n },
        ],
      });
      expect(roi.attributedRoCount).toBe(2n);
      expect(roi.attributedGrossRevenueCents).toBe(62_500n);
      expect(roi.attributedDiscountCents).toBe(4_000n);
      expect(roi.conversionRateBps).toBe(6_667n);
      expect(roi.revenuePerSentCents).toBe(20_833n);
    });

    it('computes V1.13 BigInt inventory valuation, weighted moving average cost, cycle count shrinkage, and reservations', () => {
      // 6.0000 qty @ $46.00 -> $276.00
      expect(calculateInventoryExtendedValueCents(60_000n, 4_600n)).toBe(27_600n);

      // 4 units @ $50.00 + 4 units @ $60.00 -> $55.00
      expect(
        calculateWeightedMovingAverageCostCents({
          existingQtyMicro: 40_000n,
          existingAvgCostCents: 5_000n,
          receivedQtyMicro: 40_000n,
          receivedUnitCostCents: 6_000n,
        }),
      ).toBe(5_500n);

      // Cycle count shrinkage: 8 system -> 6 counted @ $54.00 = -2 * $54 = -$108.00
      const variance = calculateCycleCountVariance({
        systemQtyOnHandMicro: 80_000n,
        qtyReservedMicro: 20_000n,
        countedQtyMicro: 60_000n,
        avgCostCents: 5_400n,
      });
      expect(variance.varianceMicro).toBe(-20_000n);
      expect(variance.varianceValueCents).toBe(-10_800n);
      expect(variance.shrinkageCents).toBe(10_800n);
      expect(variance.isShrinkage).toBe(true);
      expect(variance.violatesReserved).toBe(false);

      // Reserved violation check
      const badCount = calculateCycleCountVariance({
        systemQtyOnHandMicro: 80_000n,
        qtyReservedMicro: 50_000n,
        countedQtyMicro: 40_000n,
        avgCostCents: 5_400n,
      });
      expect(badCount.violatesReserved).toBe(true);

      // Stock reservation & shortfall rejection
      expect(
        assertStockAvailable({
          qtyOnHandMicro: 60_000n,
          qtyReservedMicro: 20_000n,
          requestedDeltaMicro: 40_000n,
        }),
      ).toEqual({
        availableBeforeMicro: 40_000n,
        nextReservedMicro: 60_000n,
        availableAfterMicro: 0n,
      });

      expect(() =>
        assertStockAvailable({
          qtyOnHandMicro: 60_000n,
          qtyReservedMicro: 20_000n,
          requestedDeltaMicro: 40_001n,
        }),
      ).toThrow(InsufficientStockError);

      // Consume transition: reserved + unreserved partial consumption
      expect(
        computeInventoryConsumeTransition({
          qtyOnHandMicro: 60_000n,
          qtyReservedMicro: 20_000n,
          consumeMicro: 30_000n,
        }),
      ).toEqual({
        nextOnHandMicro: 30_000n,
        nextReservedMicro: 0n,
        unreservedConsumedMicro: 10_000n,
      });
    });
  });

  describe('V1.18 Weekly-First Payroll, CA § 226.2 & Commission Math', () => {
    it('computes canonical efficiency bps (1.00 flagged hr / 60 mins = 10_000n) and selects highest tier', () => {
      expect(calculateEfficiencyBps(100n, 60n)).toBe(10_000n);
      expect(calculateEfficiencyBps(250n, 120n)).toBe(12_500n);
      expect(calculateEfficiencyBps(100n, 0n)).toBe(0n);

      const tiers = [
        {
          minEfficiencyBps: 10_000n,
          bonusMode: 'FLAT_AMOUNT' as const,
          bonusPerFlaggedHourCents: 0n,
          flatBonusCents: 5000n,
          minClockedMinutes: 600n,
        },
        {
          minEfficiencyBps: 12_000n,
          bonusMode: 'PER_FLAGGED_HOUR_EXCESS' as const,
          bonusPerFlaggedHourCents: 400n,
          flatBonusCents: 0n,
          minClockedMinutes: 1200n,
        },
      ];

      // 30.00 flagged hrs (3000n) in 1200 productive mins (20.00 hrs) => 150.00% (15000 bps).
      // Threshold at 120% over 1200 mins = 24.00 hrs (2400n). Excess = 6.00 hrs -> 6 * $4.00 = $24.00 (2400n).
      const hit = selectHighestEfficiencyTier(tiers, 15_000n, 1200n, 1200n, 3000n);
      expect(hit.selectedTier?.minEfficiencyBps).toBe(12_000n);
      expect(hit.efficiencyBonusCents).toBe(2400n);

      const allFlagged = selectHighestEfficiencyTier(
        [
          {
            minEfficiencyBps: 11_000n,
            bonusMode: 'PER_FLAGGED_HOUR_ALL',
            bonusPerFlaggedHourCents: 300n,
            flatBonusCents: 0n,
            minClockedMinutes: 0n,
          },
        ],
        12_000n,
        600n,
        600n,
        1200n,
      );
      expect(allFlagged.efficiencyBonusCents).toBe(3600n);
    });

    it('allocates discounts across buckets without penny loss and supports all 5 commission bases + GP gate', () => {
      const proRata = allocateDiscountToBuckets(100n, 'PRO_RATA_BY_SUBTOTAL', {
        partsCents: 10_000n,
        laborCents: 10_000n,
        otherCents: 10_000n,
      });
      expect(
        proRata.partsReductionCents + proRata.laborReductionCents + proRata.otherReductionCents,
      ).toBe(100n);

      const lines = [
        { lineType: 'LABOR', extendedPriceCents: 100_000n, costCents: 0n },
        { lineType: 'PART', extendedPriceCents: 50_000n, costCents: 25_000n },
        { lineType: 'CORE_DEPOSIT', extendedPriceCents: 5_000n, costCents: 5_000n }, // excluded
        { lineType: 'PART', extendedPriceCents: 99_999n, isDeclinedJob: true }, // excluded
        { lineType: 'DISCOUNT', extendedPriceCents: -10_000n, discountTaxScope: 'PARTS_ONLY' as const },
      ];

      // Parts net = 50_000 - 10_000 = 40_000; parts cost = 25_000 => parts GP = 15_000.
      // Total net = 100_000 + 40_000 = 140_000; cost = 25_000 => GP = 115_000 => gpBps = 8214.
      const totalGpRes = calculateCommissionMetrics({
        basis: 'TOTAL_GROSS_PROFIT',
        scope: 'ADVISOR_OWN_ROS',
        baseRateBps: 500n,
        tiers: [
          { minGpBps: 5000n, rateBps: 700n },
          { minGpBps: 8000n, rateBps: 1000n },
        ],
        minGpGateBps: 4500n,
        lines,
        creditMemos: [{ laborCreditCents: 5_000n }], // net labor -> 95_000, total net -> 135_000
      });
      expect(totalGpRes.partsRevenueCents).toBe(40_000n);
      expect(totalGpRes.laborRevenueCents).toBe(95_000n);
      expect(totalGpRes.totalRevenueCents).toBe(135_000n);
      expect(totalGpRes.basisCents).toBe(110_000n); // 135_000 - 25_000
      expect(totalGpRes.effectiveRateBps).toBe(1000n);
      expect(totalGpRes.commissionCents).toBe(11_000n);

      // GP Gate protection returns 0n commission when realized GP < minGpGateBps
      expect(resolveCommissionRateBps(800n, [], 3999n, 4000n)).toBe(0n);

      const partsGp = calculateCommissionMetrics({
        basis: 'PARTS_GROSS_PROFIT',
        scope: 'SHOP_WIDE',
        baseRateBps: 500n,
        tiers: [],
        minGpGateBps: 0n,
        lines,
      });
      expect(partsGp.basisCents).toBe(15_000n);
      expect(partsGp.commissionCents).toBe(750n);
    });

    it('computes CA § 226.2 break pay and all 6 employee pay plans with bounded manual adjustments', () => {
      // 1. FLAT_RATE with CA § 226.2: 40.00 hrs * $38/hr = $1,520.00 (152_000n) in 2000 productive mins ($45.60/hr avg)
      //    Rest break: 60 mins @ $45.60/hr = 4560n. Non-prod: 120 mins @ max($10, $16.50) = 3300n. Unpaid meal: 150 mins -> $0.
      const flat = calculateEmployeePayrollLine({
        payPlanType: 'FLAT_RATE',
        rawFlaggedHoursHundredths: 4000n,
        productiveMinutes: 2000n,
        nonProductiveMinutes: 120n,
        restBreakMinutes: 60n,
        unpaidMealMinutes: 150n,
        flatRateCents: 3800n,
        nonProductiveRateCents: 1000n,
        ca2262Enabled: true,
        minimumWageCents: 1650n,
      });
      expect(flat.pieceEarningsCents).toBe(152_000n);
      expect(flat.restBreakPayCents).toBe(4560n);
      expect(flat.nonProductivePayCents).toBe(3300n);
      expect(flat.paidClockedMinutes).toBe(2180n); // unpaidMealMinutes excluded
      expect(flat.grossPayCents).toBe(159_860n);

      // 2. FLAT_RATE_WITH_GUARANTEE
      const guaranteed = calculateEmployeePayrollLine({
        payPlanType: 'FLAT_RATE_WITH_GUARANTEE',
        rawFlaggedHoursHundredths: 1000n,
        productiveMinutes: 1200n,
        nonProductiveMinutes: 0n,
        restBreakMinutes: 0n,
        unpaidMealMinutes: 0n,
        flatRateCents: 3500n,
        guaranteeFloorCents: 100_000n,
        ca2262Enabled: false,
      });
      expect(guaranteed.pieceEarningsCents).toBe(35_000n);
      expect(guaranteed.guaranteeTopupCents).toBe(65_000n);
      expect(guaranteed.grossPayCents).toBe(100_000n);

      // 3. HOURLY with overtime
      const hourly = calculateEmployeePayrollLine({
        payPlanType: 'HOURLY',
        rawFlaggedHoursHundredths: 0n,
        productiveMinutes: 2400n,
        nonProductiveMinutes: 120n,
        restBreakMinutes: 120n,
        unpaidMealMinutes: 300n, // unpaid!
        hourlyRateCents: 3000n,
        overtimeThresholdMinutes: 2400n,
        overtimeMultiplierBps: 15_000n,
      });
      expect(hourly.regularMinutes).toBe(2400n);
      expect(hourly.overtimeMinutes).toBe(240n); // 4 hrs OT
      expect(hourly.hourlyEarningsCents).toBe(120_000n);
      expect(hourly.overtimeEarningsCents).toBe(18_000n);
      expect(hourly.grossPayCents).toBe(138_000n);

      // 4. HOURLY_PLUS_EFFICIENCY_BONUS
      const hourlyBonus = calculateEmployeePayrollLine({
        payPlanType: 'HOURLY_PLUS_EFFICIENCY_BONUS',
        rawFlaggedHoursHundredths: 3000n,
        productiveMinutes: 1200n,
        nonProductiveMinutes: 0n,
        restBreakMinutes: 0n,
        unpaidMealMinutes: 0n,
        hourlyRateCents: 2500n,
        efficiencyTiers: [
          {
            minEfficiencyBps: 12_000n,
            bonusMode: 'FLAT_AMOUNT',
            bonusPerFlaggedHourCents: 0n,
            flatBonusCents: 15_000n,
            minClockedMinutes: 600n,
          },
        ],
      });
      expect(hourlyBonus.hourlyEarningsCents).toBe(50_000n);
      expect(hourlyBonus.efficiencyBonusCents).toBe(15_000n);
      expect(hourlyBonus.grossPayCents).toBe(65_000n);

      // 5. SALARY_PLUS_COMMISSION
      const salComm = calculateEmployeePayrollLine({
        payPlanType: 'SALARY_PLUS_COMMISSION',
        rawFlaggedHoursHundredths: 0n,
        productiveMinutes: 2400n,
        nonProductiveMinutes: 0n,
        restBreakMinutes: 0n,
        unpaidMealMinutes: 0n,
        periodSalaryCents: 110_000n,
        commissionMetrics: { basisCents: 500_000n, realizedGpBps: 6000n, commissionCents: 25_000n },
      });
      expect(salComm.salaryCents).toBe(110_000n);
      expect(salComm.commissionCents).toBe(25_000n);
      expect(salComm.grossPayCents).toBe(135_000n);

      // 6. COMMISSION_ONLY with draw top-up
      const commOnly = calculateEmployeePayrollLine({
        payPlanType: 'COMMISSION_ONLY',
        rawFlaggedHoursHundredths: 0n,
        productiveMinutes: 2400n,
        nonProductiveMinutes: 0n,
        restBreakMinutes: 0n,
        unpaidMealMinutes: 0n,
        periodDrawCents: 80_000n,
        commissionMetrics: { basisCents: 200_000n, realizedGpBps: 5000n, commissionCents: 30_000n },
      });
      expect(commOnly.drawTopupCents).toBe(50_000n);
      expect(commOnly.grossPayCents).toBe(80_000n);

      // CA § 226.2 zero-productive-minutes fallback uses minimum wage
      const minWageRest = calculateCa2262BreakPay({
        ca2262Enabled: true,
        payPlanType: 'FLAT_RATE',
        pieceEarningsCents: 0n,
        productiveMinutes: 0n,
        nonProductiveMinutes: 60n,
        restBreakMinutes: 30n,
        unpaidMealMinutes: 0n,
        planNonProductiveRateCents: 0n,
        minimumWageCents: 1650n,
      });
      expect(minWageRest.restBreakPayCents).toBe(825n);
      expect(minWageRest.nonProductivePayCents).toBe(1650n);

      // Manual adjustment validation & bounds
      expect(() =>
        calculateEmployeePayrollLine({
          payPlanType: 'HOURLY',
          rawFlaggedHoursHundredths: 0n,
          productiveMinutes: 60n,
          nonProductiveMinutes: 0n,
          restBreakMinutes: 0n,
          unpaidMealMinutes: 0n,
          adjustmentCents: MAX_MANUAL_ADJUSTMENT_CENTS + 1n,
          adjustmentReason: 'Too huge',
        }),
      ).toThrow(FinanceMathError);

      expect(() =>
        calculateEmployeePayrollLine({
          payPlanType: 'HOURLY',
          rawFlaggedHoursHundredths: 0n,
          productiveMinutes: 60n,
          nonProductiveMinutes: 0n,
          restBreakMinutes: 0n,
          unpaidMealMinutes: 0n,
          adjustmentHoursHundredths: MAX_MANUAL_ADJUSTMENT_HOURS_HUNDREDTHS + 1n,
          adjustmentReason: 'Too many hours',
        }),
      ).toThrow(FinanceMathError);

      expect(() =>
        calculateEmployeePayrollLine({
          payPlanType: 'HOURLY',
          rawFlaggedHoursHundredths: 0n,
          productiveMinutes: 60n,
          nonProductiveMinutes: 0n,
          restBreakMinutes: 0n,
          unpaidMealMinutes: 0n,
          adjustmentCents: 500n,
          adjustmentReason: '   ',
        }),
      ).toThrow(FinanceMathError);

      assertPayrollLineInvariants(flat);

      // Pure BigInt formatters
      expect(formatCentsAsDollars(12345n)).toBe('123.45');
      expect(formatCentsAsDollars(-50n)).toBe('-0.50');
      expect(formatHundredthsAsDecimal(0n)).toBe('0.00');
      expect(formatMinutesAsDecimalHours(90n)).toBe('1.50');
    });
  });
});
