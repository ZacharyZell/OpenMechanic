import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  STATE_TAX_PROFILES,
  buildCdtfa401ASummary,
  buildQbdDepositIif,
  calculateEmployeePayrollLine,
  classifyCaCdtfaInvoiceLines,
  computeJan1SickReset,
  computeMonFriWeekAndPayday,
  computeWeeklyVacationAccrualMinutes,
  resolveVacationMilestoneTier,
  type QbdDepositAccountSettings,
} from '../src/index.js';

const DEFAULT_QBD_SETTINGS: QbdDepositAccountSettings = {
  bankAccountName: 'Checking',
  ccClearingAccount: 'Merchant Card Batch',
  partsSalesAccount: 'Parts Sales',
  partsCogsAccount: 'Cost of Goods Sold:Parts',
  inventoryAssetAccount: 'Inventory Asset',
  laborSalesAccount: 'Labor Income',
  subletSalesAccount: 'Sublet Labor Income',
  shopSuppliesAccount: 'Shop Supplies',
  hazmatFeesAccount: 'Hazmat Fees',
  salesTaxPayableAccount: 'Sales Tax Payable',
  discountsGivenAccount: 'Discounts Given',
  includeCogsJournalInIif: false,
};

const CA_NOVATO_PROFILE = {
  ...STATE_TAX_PROFILES.CA,
  taxCalculationMode: 'BUCKET_HALF_UP' as const,
  combinedRatePpm: 92_500n,
};

function parseIifCents(raw: string): bigint {
  const neg = raw.startsWith('-');
  const unsigned = neg ? raw.slice(1) : raw;
  const [w = '0', f = '00'] = unsigned.split('.');
  const cents = BigInt(w) * 100n + BigInt(f.padEnd(2, '0').slice(0, 2));
  return neg ? -cents : cents;
}

describe('V1.26 Bookkeeper Closeout, CA CDTFA-401-A & Mon–Fri PTO Math', () => {
  it('classifies CA CDTFA-401-A lines accurately combining Repair+Diag labor and separating Supplies/Hazmat/Sublet/Resellers', () => {
    const ro1120 = classifyCaCdtfaInvoiceLines({
      customerTaxExempt: false,
      profile: CA_NOVATO_PROFILE,
      collectedTaxCents: 3885n,
      lines: [
        { id: '1', lineType: 'PART', lineSubtotalCents: 42000n },
        { id: '2', lineType: 'REPAIR_LABOR', lineSubtotalCents: 37000n },
        { id: '3', lineType: 'DIAGNOSTIC_LABOR', lineSubtotalCents: 18500n },
        { id: '4', lineType: 'SHOP_SUPPLY', lineSubtotalCents: 2500n },
      ],
    });
    expect(ro1120.partsTaxableCents).toBe(42000n);
    expect(ro1120.laborNonTaxableCents).toBe(55500n); // combined Repair + Diag
    expect(ro1120.shopSuppliesNonTaxableCents).toBe(2500n);
    expect(ro1120.invoiceGrossTotalCents).toBe(103885n);

    const ro1121 = classifyCaCdtfaInvoiceLines({
      customerTaxExempt: false,
      profile: CA_NOVATO_PROFILE,
      collectedTaxCents: 2683n,
      lines: [
        { id: '1', lineType: 'PART', lineSubtotalCents: 16000n },
        { id: '2', lineType: 'SUBLET', lineSubtotalCents: 15000n, isTaxableOverride: true },
        { id: '3', lineType: 'SUBLET', lineSubtotalCents: 12000n, isTaxableOverride: false },
        { id: '4', lineType: 'HAZMAT_FEE', lineSubtotalCents: 1800n },
        {
          id: '5',
          lineType: 'DISCOUNT',
          lineSubtotalCents: -2000n,
          discountAmountCents: 2000n,
          discountTaxScope: 'PARTS_ONLY',
        },
      ],
    });
    expect(ro1121.partsTaxableCents).toBe(14000n);
    expect(ro1121.subletTaxableCents).toBe(15000n);
    expect(ro1121.subletNonTaxableCents).toBe(12000n);
    expect(ro1121.hazmatNonTaxableCents).toBe(1800n);
    expect(ro1121.netTaxableSalesCents).toBe(29000n);

    const ro1123Reseller = classifyCaCdtfaInvoiceLines({
      customerTaxExempt: true,
      taxExemptCertNo: 'SR-CH-230-88412',
      profile: CA_NOVATO_PROFILE,
      collectedTaxCents: 0n,
      lines: [
        { id: '1', lineType: 'PART', lineSubtotalCents: 64000n },
        { id: '2', lineType: 'REPAIR_LABOR', lineSubtotalCents: 18500n },
      ],
    });
    expect(ro1123Reseller.isReseller).toBe(true);
    expect(ro1123Reseller.salesToResellersCents).toBe(64000n);
    expect(ro1123Reseller.laborNonTaxableCents).toBe(18500n);
    expect(ro1123Reseller.netTaxableSalesCents).toBe(0n);

    const summary = buildCdtfa401ASummary({
      rows: [ro1120, ro1121, ro1123Reseller],
      combinedRatePpm: 92_500n,
    });
    expect(summary.line1TotalGrossSalesCents).toBe(
      summary.line11TotalDeductionsCents + summary.line12NetTaxableSalesCents,
    );
    expect(summary.line12NetTaxableSalesCents).toBe(42000n + 29000n);
    expect(summary.line17TotalCalculatedTaxCents).toBe(
      summary.line13StateTaxCents +
        summary.line14CountyTaxCents +
        summary.line15LocalTaxCents +
        summary.line16DistrictTaxCents,
    );
  });

  it('builds balanced zero-sum QuickBooks Desktop DEPOSIT .iif excluding On-Account Fleet', () => {
    const iif = buildQbdDepositIif({
      batchDateMmDdYyyy: '12/05/2026',
      settings: { ...DEFAULT_QBD_SETTINGS, includeCogsJournalInIif: true },
      ros: [
        {
          roNumber: 1120,
          customerName: 'Jordan\tMorales',
          partsCents: 42000n,
          partsCogsCents: 21000n,
          laborCents: 55500n,
          subletCents: 0n,
          shopSuppliesCents: 2500n,
          hazmatCents: 0n,
          taxCents: 3885n,
          discountCents: 0n,
          grandTotalCents: 103885n,
          payments: [{ tenderType: 'CARD', amountCents: 103885n, cardLast4: '4242' }],
        },
        {
          roNumber: 1123,
          customerName: 'Bay Auto Body',
          partsCents: 64000n,
          partsCogsCents: 34000n,
          laborCents: 18500n,
          subletCents: 0n,
          shopSuppliesCents: 0n,
          hazmatCents: 0n,
          taxCents: 0n,
          discountCents: 0n,
          grandTotalCents: 82500n,
          payments: [{ tenderType: 'FLEET_ON_ACCOUNT', amountCents: 82500n }],
        },
      ],
    });

    expect(iif).not.toContain('Bay Auto Body'); // On Account excluded
    expect(iif).toContain('TRNS\t\tDEPOSIT\t12/05/2026\tChecking');
    expect(iif).toContain('Jordan Morales'); // tab sanitized
    expect(iif.endsWith('\r\n')).toBe(true);

    let trnsSum = 0n;
    for (const line of iif.split('\r\n')) {
      const cols = line.split('\t');
      if (cols[0] === 'TRNS' || cols[0] === 'SPL') {
        trnsSum += parseIifCents(cols[6]!);
      }
    }
    expect(trnsSum).toBe(0n);
  });

  it('computes Mon–Fri week/payday, hire-date milestones, week-52 drift-free accrual, Jan-1 reset & PTO payroll lines', () => {
    expect(computeMonFriWeekAndPayday('2026-12-02', 7)).toEqual({
      periodStartYmd: '2026-11-30',
      periodEndYmd: '2026-12-04',
      paydayYmd: '2026-12-11',
      prepCutoffYmd: '2026-12-07',
    });

    const tiers = [
      { minYears: 0, annualHours: 0 },
      { minYears: 1, annualHours: 40 },
      { minYears: 3, annualHours: 80 },
      { minYears: 5, annualHours: 120 },
    ];
    expect(resolveVacationMilestoneTier('2023-10-05', '2026-12-05', tiers).annualHours).toBe(80);
    expect(resolveVacationMilestoneTier('2024-02-29', '2025-02-28', tiers).completedYears).toBe(0);
    expect(resolveVacationMilestoneTier('2024-02-29', '2025-03-01', tiers).completedYears).toBe(1);

    // Jan-1 40h reset expires unused prior sick leave
    expect(computeJan1SickReset({ currentBalanceMinutes: 960n })).toEqual({
      expiredMinutes: 960n,
      grantedMinutes: 2400n,
      nextBalanceMinutes: 2400n,
    });

    // PTO adds pay to grossPayCents without increasing overtimeMinutes
    const ptoLine = calculateEmployeePayrollLine({
      payPlanType: 'HOURLY',
      rawFlaggedHoursHundredths: 0n,
      productiveMinutes: 2160n, // 36h worked
      nonProductiveMinutes: 0n,
      restBreakMinutes: 0n,
      unpaidMealMinutes: 0n,
      hourlyRateCents: 3000n,
      sickMinutesUsed: 240n, // 4h sick
      vacationMinutesUsed: 240n, // 4h vac -> total 44h w/ 0 OT!
      ptoHourlyRateCents: 3000n,
    });
    expect(ptoLine.overtimeMinutes).toBe(0n);
    expect(ptoLine.sickPayCents).toBe(12000n);
    expect(ptoLine.vacationPayCents).toBe(12000n);
    expect(ptoLine.grossPayCents).toBe(108000n + 24000n);
  });

  it(
    'Property 18 (10,000 runs): QBD IIF DEPOSIT blocks always sum to 0n and 52-week vacation accrual reaches exact annualMinutes',
    () => {
      fc.assert(
        fc.property(
          fc.bigInt({ min: 0n, max: 500_000n }),
          fc.bigInt({ min: 0n, max: 500_000n }),
          fc.bigInt({ min: 0n, max: 100_000n }),
          fc.bigInt({ min: 0n, max: 50_000n }),
          fc.integer({ min: 1, max: 3 }), // pay share denominator
          fc.constantFrom(0, 40, 80, 120),
          (partsCents, laborCents, suppliesCents, discountCap, shareDiv, annualHours) => {
            const subtotal = partsCents + laborCents + suppliesCents;
            const discountCents = subtotal > 0n ? discountCap % (subtotal + 1n) : 0n;
            const taxCents = (partsCents * 925n) / 10_000n;
            const grandTotal = subtotal - discountCents + taxCents;

            if (grandTotal > 0n) {
              const p1 = grandTotal / BigInt(shareDiv) || grandTotal;
              const p2 = grandTotal - p1;
              const payments =
                p2 > 0n
                  ? [
                      { tenderType: 'CARD', amountCents: p1 },
                      { tenderType: 'CASH', amountCents: p2 },
                    ]
                  : [{ tenderType: 'CARD', amountCents: p1 }];

              const iif = buildQbdDepositIif({
                batchDateMmDdYyyy: '12/05/2026',
                settings: DEFAULT_QBD_SETTINGS,
                ros: [
                  {
                    roNumber: 1200,
                    customerName: 'Property Test Customer',
                    partsCents,
                    partsCogsCents: partsCents / 2n,
                    laborCents,
                    subletCents: 0n,
                    shopSuppliesCents: suppliesCents,
                    hazmatCents: 0n,
                    taxCents,
                    discountCents,
                    grandTotalCents: grandTotal,
                    payments,
                  },
                ],
              });

              let sum = 0n;
              for (const line of iif.split('\r\n')) {
                const cols = line.split('\t');
                if (cols[0] === 'TRNS' || cols[0] === 'SPL') {
                  sum += parseIifCents(cols[6]!);
                }
              }
              expect(sum).toBe(0n);
            }

            // Week-52 drift-free vacation accrual verification
            const annualMinutes = BigInt(annualHours) * 60n;
            let ytd = 0n;
            let bal = 0n;
            for (let w = 1; w <= 52; w += 1) {
              const step = computeWeeklyVacationAccrualMinutes({
                annualMinutes,
                weeksCompletedInYear: w,
                alreadyAccruedYtdMinutes: ytd,
                currentBalanceMinutes: bal,
              });
              ytd = step.nextYtdMinutes;
              bal = step.nextBalanceMinutes;
            }
            expect(ytd).toBe(annualMinutes);
            expect(bal).toBe(annualMinutes);
          },
        ),
        { numRuns: 10_000 },
      );
    },
    25_000,
  );
});
