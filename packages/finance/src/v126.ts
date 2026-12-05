import type { DiscountTaxScope, LineType } from '@openmechanic/contracts';
import { FinanceMathError, maxBigInt, minBigInt, mulDivHalfUp } from './rounding.js';
import { RATE_PPM_SCALE, type TaxProfileSpec, isLineTypeTaxableByProfile } from './tax.js';

// ============================================================================
// V1.26 Pure BigInt CA CDTFA-401-A, QuickBooks Desktop DEPOSIT .iif & PTO Math
// ZERO IEEE-754 floating-point arithmetic is permitted.
// ============================================================================

export interface CaCdtfaInvoiceLineInput {
  id: string;
  lineType: LineType;
  lineSubtotalCents: bigint;
  isTaxableOverride?: boolean;
  discountAmountCents?: bigint;
  discountTaxScope?: DiscountTaxScope;
}

export interface CaCdtfaClassifyInvoiceInput {
  customerTaxExempt: boolean;
  taxExemptCertNo?: string | null;
  profile: TaxProfileSpec;
  lines: readonly CaCdtfaInvoiceLineInput[];
  collectedTaxCents: bigint;
}

export interface CaCdtfaInvoiceClassification {
  isReseller: boolean;
  resaleCertNo: string | null;
  partsTaxableCents: bigint;
  laborNonTaxableCents: bigint;
  laborTaxableCents: bigint;
  shopSuppliesTaxableCents: bigint;
  shopSuppliesNonTaxableCents: bigint;
  hazmatTaxableCents: bigint;
  hazmatNonTaxableCents: bigint;
  subletTaxableCents: bigint;
  subletNonTaxableCents: bigint;
  otherNonTaxableCents: bigint;
  salesToResellersCents: bigint;
  discountsCents: bigint;
  grossSalesCents: bigint;
  netTaxableSalesCents: bigint;
  collectedTaxCents: bigint;
  invoiceGrossTotalCents: bigint;
}

type CdtfaBucketKey =
  | 'PARTS_TAXABLE'
  | 'RESELLER_PARTS_SUBLET'
  | 'LABOR_NON_TAXABLE'
  | 'LABOR_TAXABLE'
  | 'SHOP_SUPPLIES_TAXABLE'
  | 'SHOP_SUPPLIES_NON_TAXABLE'
  | 'HAZMAT_TAXABLE'
  | 'HAZMAT_NON_TAXABLE'
  | 'SUBLET_TAXABLE'
  | 'SUBLET_NON_TAXABLE'
  | 'OTHER_NON_TAXABLE';

const CDTFA_BUCKET_ORDER: readonly CdtfaBucketKey[] = [
  'PARTS_TAXABLE',
  'RESELLER_PARTS_SUBLET',
  'LABOR_NON_TAXABLE',
  'LABOR_TAXABLE',
  'SHOP_SUPPLIES_TAXABLE',
  'SHOP_SUPPLIES_NON_TAXABLE',
  'HAZMAT_TAXABLE',
  'HAZMAT_NON_TAXABLE',
  'SUBLET_TAXABLE',
  'SUBLET_NON_TAXABLE',
  'OTHER_NON_TAXABLE',
];

function allocateCdtfaDiscount(
  discountCents: bigint,
  buckets: Record<CdtfaBucketKey, bigint>,
  eligible: readonly CdtfaBucketKey[],
): void {
  if (discountCents <= 0n) return;
  let totalEligible = 0n;
  for (const key of eligible) {
    totalEligible += buckets[key];
  }
  if (totalEligible <= 0n) return;

  const effectiveDiscount = minBigInt(discountCents, totalEligible);
  let allocatedSum = 0n;
  let largestKey: CdtfaBucketKey | null = null;
  let largestVal = -1n;

  const allocs: Record<CdtfaBucketKey, bigint> = Object.fromEntries(
    CDTFA_BUCKET_ORDER.map((k) => [k, 0n]),
  ) as Record<CdtfaBucketKey, bigint>;

  for (const key of eligible) {
    const val = buckets[key];
    if (val <= 0n) continue;
    const share = mulDivHalfUp(effectiveDiscount, val, totalEligible);
    const bounded = minBigInt(share, val);
    allocs[key] = bounded;
    allocatedSum += bounded;
    if (val > largestVal) {
      largestVal = val;
      largestKey = key;
    }
  }

  const residual = effectiveDiscount - allocatedSum;
  if (residual !== 0n && largestKey) {
    allocs[largestKey] = maxBigInt(0n, minBigInt(buckets[largestKey], allocs[largestKey] + residual));
  }

  for (const key of eligible) {
    buckets[key] = maxBigInt(0n, buckets[key] - allocs[key]);
  }
}

/**
 * Classifies one finalized invoice into CA CDTFA-401-A & Publication 25 buckets:
 * - Parts (Taxable) separate
 * - REPAIR_LABOR + DIAGNOSTIC_LABOR combined into 1 non-taxable Labor bucket
 * - Shop Supplies separate
 * - Hazmat / Env (incl. Tire fees) separate
 * - Sublet separated (Taxable vs Non-Taxable)
 * - Sales to Resellers (w/ Resale Cert #) separate
 * - ZERO separate Core, Tire/Battery, or Fleet buckets.
 */
export function classifyCaCdtfaInvoiceLines(
  input: CaCdtfaClassifyInvoiceInput,
): CaCdtfaInvoiceClassification {
  if (input.collectedTaxCents < 0n) {
    throw new FinanceMathError('collectedTaxCents must be >= 0n');
  }

  const cert = input.taxExemptCertNo?.trim() || null;
  const isReseller = input.customerTaxExempt && cert !== null;

  const buckets: Record<CdtfaBucketKey, bigint> = Object.fromEntries(
    CDTFA_BUCKET_ORDER.map((k) => [k, 0n]),
  ) as Record<CdtfaBucketKey, bigint>;

  const pendingDiscounts: Array<{ amount: bigint; scope: DiscountTaxScope }> = [];

  for (const line of input.lines) {
    if (line.lineType === 'DISCOUNT') {
      const amt =
        line.discountAmountCents !== undefined
          ? line.discountAmountCents
          : line.lineSubtotalCents < 0n
            ? -line.lineSubtotalCents
            : line.lineSubtotalCents;
      if (amt < 0n) {
        throw new FinanceMathError(`Discount amount cannot be negative for line ${line.id}`);
      }
      pendingDiscounts.push({
        amount: amt,
        scope: line.discountTaxScope ?? 'PRO_RATA_BY_SUBTOTAL',
      });
      continue;
    }

    if (line.lineSubtotalCents < 0n) {
      throw new FinanceMathError(`Line ${line.id} subtotal cannot be negative`);
    }
    const amt = line.lineSubtotalCents;
    const isTaxable =
      !input.customerTaxExempt &&
      (line.isTaxableOverride !== undefined
        ? line.isTaxableOverride
        : isLineTypeTaxableByProfile(line.lineType, input.profile));

    switch (line.lineType) {
      case 'PART':
        if (isReseller) {
          buckets.RESELLER_PARTS_SUBLET += amt;
        } else if (isTaxable) {
          buckets.PARTS_TAXABLE += amt;
        } else {
          buckets.OTHER_NON_TAXABLE += amt;
        }
        break;

      case 'REPAIR_LABOR':
      case 'DIAGNOSTIC_LABOR':
        if (isTaxable) {
          buckets.LABOR_TAXABLE += amt;
        } else {
          buckets.LABOR_NON_TAXABLE += amt;
        }
        break;

      case 'SHOP_SUPPLY':
        if (isReseller) {
          buckets.RESELLER_PARTS_SUBLET += amt;
        } else if (isTaxable) {
          buckets.SHOP_SUPPLIES_TAXABLE += amt;
        } else {
          buckets.SHOP_SUPPLIES_NON_TAXABLE += amt;
        }
        break;

      case 'HAZMAT_FEE':
      case 'TIRE_FEE':
        if (isReseller) {
          buckets.RESELLER_PARTS_SUBLET += amt;
        } else if (isTaxable) {
          buckets.HAZMAT_TAXABLE += amt;
        } else {
          buckets.HAZMAT_NON_TAXABLE += amt;
        }
        break;

      case 'SUBLET':
        if (isReseller) {
          buckets.RESELLER_PARTS_SUBLET += amt;
        } else if (isTaxable) {
          buckets.SUBLET_TAXABLE += amt;
        } else {
          buckets.SUBLET_NON_TAXABLE += amt;
        }
        break;

      case 'CORE_DEPOSIT':
        buckets.OTHER_NON_TAXABLE += amt;
        break;
    }
  }

  let totalDiscountCents = 0n;
  for (const disc of pendingDiscounts) {
    totalDiscountCents += disc.amount;
    if (disc.scope === 'PARTS_ONLY') {
      allocateCdtfaDiscount(disc.amount, buckets, ['PARTS_TAXABLE', 'RESELLER_PARTS_SUBLET']);
    } else if (disc.scope === 'LABOR_ONLY') {
      allocateCdtfaDiscount(disc.amount, buckets, ['LABOR_NON_TAXABLE', 'LABOR_TAXABLE']);
    } else {
      allocateCdtfaDiscount(disc.amount, buckets, CDTFA_BUCKET_ORDER);
    }
  }

  const netTaxableSalesCents =
    buckets.PARTS_TAXABLE +
    buckets.LABOR_TAXABLE +
    buckets.SHOP_SUPPLIES_TAXABLE +
    buckets.HAZMAT_TAXABLE +
    buckets.SUBLET_TAXABLE;

  const grossSalesCents =
    netTaxableSalesCents +
    buckets.RESELLER_PARTS_SUBLET +
    buckets.LABOR_NON_TAXABLE +
    buckets.SHOP_SUPPLIES_NON_TAXABLE +
    buckets.HAZMAT_NON_TAXABLE +
    buckets.SUBLET_NON_TAXABLE +
    buckets.OTHER_NON_TAXABLE;

  return {
    isReseller,
    resaleCertNo: isReseller ? cert : null,
    partsTaxableCents: buckets.PARTS_TAXABLE,
    laborNonTaxableCents: buckets.LABOR_NON_TAXABLE,
    laborTaxableCents: buckets.LABOR_TAXABLE,
    shopSuppliesTaxableCents: buckets.SHOP_SUPPLIES_TAXABLE,
    shopSuppliesNonTaxableCents: buckets.SHOP_SUPPLIES_NON_TAXABLE,
    hazmatTaxableCents: buckets.HAZMAT_TAXABLE,
    hazmatNonTaxableCents: buckets.HAZMAT_NON_TAXABLE,
    subletTaxableCents: buckets.SUBLET_TAXABLE,
    subletNonTaxableCents: buckets.SUBLET_NON_TAXABLE,
    otherNonTaxableCents: buckets.OTHER_NON_TAXABLE,
    salesToResellersCents: buckets.RESELLER_PARTS_SUBLET,
    discountsCents: totalDiscountCents,
    grossSalesCents,
    netTaxableSalesCents,
    collectedTaxCents: input.collectedTaxCents,
    invoiceGrossTotalCents: grossSalesCents + input.collectedTaxCents,
  };
}

export interface Cdtfa401ASummaryInput {
  rows: readonly CaCdtfaInvoiceClassification[];
  combinedRatePpm: bigint;
  stateRatePpm?: bigint;
  countyRatePpm?: bigint;
  localRatePpm?: bigint;
}

export interface Cdtfa401ASummaryResult {
  line1TotalGrossSalesCents: bigint;
  line4SalesForResaleCents: bigint;
  line6NonTaxableLaborCents: bigint;
  line10OtherDeductionsCents: bigint;
  line11TotalDeductionsCents: bigint;
  line12NetTaxableSalesCents: bigint;
  line13StateTaxCents: bigint;
  line14CountyTaxCents: bigint;
  line15LocalTaxCents: bigint;
  line16DistrictTaxCents: bigint;
  line17TotalCalculatedTaxCents: bigint;
  line18ExcessTaxCollectedCents: bigint;
  line19TotalTaxDueCents: bigint;
  collectedTaxCents: bigint;
  partsTaxableCents: bigint;
  laborNonTaxableCents: bigint;
  shopSuppliesCents: bigint;
  hazmatEnvFeesCents: bigint;
  subletTaxableCents: bigint;
  subletNonTaxableCents: bigint;
  salesToResellersCents: bigint;
  discountsCents: bigint;
}

export function buildCdtfa401ASummary(
  input: Cdtfa401ASummaryInput,
): Cdtfa401ASummaryResult {
  if (input.combinedRatePpm < 0n) {
    throw new FinanceMathError('combinedRatePpm must be >= 0n');
  }
  const stateRatePpm = input.stateRatePpm ?? 60_000n; // 6.00%
  const countyRatePpm = input.countyRatePpm ?? 2_500n; // 0.25%
  const localRatePpm = input.localRatePpm ?? 10_000n; // 1.00%
  const baseCombined = stateRatePpm + countyRatePpm + localRatePpm;
  const districtRatePpm = maxBigInt(0n, input.combinedRatePpm - baseCombined);

  let line1TotalGrossSalesCents = 0n;
  let line4SalesForResaleCents = 0n;
  let line6NonTaxableLaborCents = 0n;
  let line10OtherDeductionsCents = 0n;
  let collectedTaxCents = 0n;

  let partsTaxableCents = 0n;
  let shopSuppliesCents = 0n;
  let hazmatEnvFeesCents = 0n;
  let subletTaxableCents = 0n;
  let subletNonTaxableCents = 0n;
  let discountsCents = 0n;

  for (const r of input.rows) {
    line1TotalGrossSalesCents += r.grossSalesCents;
    line4SalesForResaleCents += r.salesToResellersCents;
    line6NonTaxableLaborCents += r.laborNonTaxableCents;
    line10OtherDeductionsCents +=
      r.shopSuppliesNonTaxableCents +
      r.hazmatNonTaxableCents +
      r.subletNonTaxableCents +
      r.otherNonTaxableCents;
    collectedTaxCents += r.collectedTaxCents;

    partsTaxableCents += r.partsTaxableCents;
    shopSuppliesCents += r.shopSuppliesTaxableCents + r.shopSuppliesNonTaxableCents;
    hazmatEnvFeesCents += r.hazmatTaxableCents + r.hazmatNonTaxableCents;
    subletTaxableCents += r.subletTaxableCents;
    subletNonTaxableCents += r.subletNonTaxableCents;
    discountsCents += r.discountsCents;
  }

  const line11TotalDeductionsCents =
    line4SalesForResaleCents + line6NonTaxableLaborCents + line10OtherDeductionsCents;
  const line12NetTaxableSalesCents = maxBigInt(
    0n,
    line1TotalGrossSalesCents - line11TotalDeductionsCents,
  );

  const line13StateTaxCents = mulDivHalfUp(
    line12NetTaxableSalesCents,
    stateRatePpm,
    RATE_PPM_SCALE,
  );
  const line14CountyTaxCents = mulDivHalfUp(
    line12NetTaxableSalesCents,
    countyRatePpm,
    RATE_PPM_SCALE,
  );
  const line15LocalTaxCents = mulDivHalfUp(
    line12NetTaxableSalesCents,
    localRatePpm,
    RATE_PPM_SCALE,
  );
  const line16DistrictTaxCents = mulDivHalfUp(
    line12NetTaxableSalesCents,
    districtRatePpm,
    RATE_PPM_SCALE,
  );
  const line17TotalCalculatedTaxCents =
    line13StateTaxCents +
    line14CountyTaxCents +
    line15LocalTaxCents +
    line16DistrictTaxCents;

  const line18ExcessTaxCollectedCents = maxBigInt(
    0n,
    collectedTaxCents - line17TotalCalculatedTaxCents,
  );
  const line19TotalTaxDueCents =
    line17TotalCalculatedTaxCents + line18ExcessTaxCollectedCents;

  return {
    line1TotalGrossSalesCents,
    line4SalesForResaleCents,
    line6NonTaxableLaborCents,
    line10OtherDeductionsCents,
    line11TotalDeductionsCents,
    line12NetTaxableSalesCents,
    line13StateTaxCents,
    line14CountyTaxCents,
    line15LocalTaxCents,
    line16DistrictTaxCents,
    line17TotalCalculatedTaxCents,
    line18ExcessTaxCollectedCents,
    line19TotalTaxDueCents,
    collectedTaxCents,
    partsTaxableCents,
    laborNonTaxableCents: line6NonTaxableLaborCents,
    shopSuppliesCents,
    hazmatEnvFeesCents,
    subletTaxableCents,
    subletNonTaxableCents,
    salesToResellersCents: line4SalesForResaleCents,
    discountsCents,
  };
}

// ----------------------------------------------------------------------------
// 2. QuickBooks Desktop Balanced TRNSTYPE=DEPOSIT .iif Builder
// ----------------------------------------------------------------------------

export interface QbdDepositAccountSettings {
  bankAccountName: string;
  ccClearingAccount: string;
  partsSalesAccount: string;
  partsCogsAccount: string;
  inventoryAssetAccount: string;
  laborSalesAccount: string;
  subletSalesAccount: string;
  shopSuppliesAccount: string;
  hazmatFeesAccount: string;
  salesTaxPayableAccount: string;
  discountsGivenAccount: string;
  includeCogsJournalInIif: boolean;
}

export interface QbdDepositRoInput {
  roNumber: number;
  customerName: string;
  partsCents: bigint;
  partsCogsCents: bigint;
  laborCents: bigint;
  subletCents: bigint;
  shopSuppliesCents: bigint;
  hazmatCents: bigint;
  taxCents: bigint;
  discountCents: bigint;
  grandTotalCents: bigint;
  payments: readonly {
    tenderType: string;
    amountCents: bigint;
    cardLast4?: string | null;
    authCode?: string | null;
  }[];
}

export function sanitizeIifField(raw: string): string {
  return raw.replace(/[\t\r\n]+/g, ' ').trim();
}

export function formatSignedCentsForIif(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole.toString()}.${frac}`;
}

interface DepositSplitTarget {
  account: string;
  roNumber: number;
  customerName: string;
  memo: string;
  method: string;
  docNum: string;
  /** Signed IIF SPL amount: credit revenue/tax is negative, debit discount is positive */
  amountCents: bigint;
}

function buildProportionalRoSplits(
  ro: QbdDepositRoInput,
  paymentAmountCents: bigint,
  methodLabel: string,
  docNum: string,
  settings: QbdDepositAccountSettings,
): DepositSplitTarget[] {
  const netBase = ro.grandTotalCents > 0n ? ro.grandTotalCents : paymentAmountCents;
  const scaleBucket = (val: bigint): bigint =>
    netBase > 0n && paymentAmountCents !== netBase
      ? mulDivHalfUp(val, paymentAmountCents, netBase)
      : val;

  const rawItems: Array<{ account: string; label: string; signedAmount: bigint; isCogsMemo?: boolean }> = [
    {
      account: settings.partsSalesAccount,
      label:
        !settings.includeCogsJournalInIif && ro.partsCogsCents > 0n
          ? `RO #${ro.roNumber} Parts (COGS: $${formatSignedCentsForIif(scaleBucket(ro.partsCogsCents))})`
          : `RO #${ro.roNumber} Parts`,
      signedAmount: -scaleBucket(ro.partsCents),
      isCogsMemo: true,
    },
    {
      account: settings.laborSalesAccount,
      label: `RO #${ro.roNumber} Labor`,
      signedAmount: -scaleBucket(ro.laborCents),
    },
    {
      account: settings.subletSalesAccount,
      label: `RO #${ro.roNumber} Sublet`,
      signedAmount: -scaleBucket(ro.subletCents),
    },
    {
      account: settings.shopSuppliesAccount,
      label: `RO #${ro.roNumber} Shop Supplies`,
      signedAmount: -scaleBucket(ro.shopSuppliesCents),
    },
    {
      account: settings.hazmatFeesAccount,
      label: `RO #${ro.roNumber} Hazmat`,
      signedAmount: -scaleBucket(ro.hazmatCents),
    },
    {
      account: settings.salesTaxPayableAccount,
      label: `RO #${ro.roNumber} Sales Tax`,
      signedAmount: -scaleBucket(ro.taxCents),
    },
    {
      account: settings.discountsGivenAccount,
      label: `RO #${ro.roNumber} Discount`,
      signedAmount: scaleBucket(ro.discountCents),
    },
  ].filter((item) => item.signedAmount !== 0n);

  // Reconcile rounding or short/overpayment delta against exact settled paymentAmountCents
  // Required invariant: +paymentAmountCents + sum(signedAmount) === 0n
  let currentSplSum = 0n;
  for (const item of rawItems) {
    currentSplSum += item.signedAmount;
  }
  const targetSplSum = -paymentAmountCents;
  const delta = targetSplSum - currentSplSum;

  if (delta !== 0n) {
    if (rawItems.length > 0 && paymentAmountCents === ro.grandTotalCents) {
      // Absorb half-up split rounding on the largest magnitude credit line
      let bestIdx = 0;
      let bestMag = -1n;
      for (let i = 0; i < rawItems.length; i += 1) {
        const mag = rawItems[i]!.signedAmount < 0n ? -rawItems[i]!.signedAmount : rawItems[i]!.signedAmount;
        if (mag > bestMag) {
          bestMag = mag;
          bestIdx = i;
        }
      }
      rawItems[bestIdx]!.signedAmount += delta;
    } else {
      // Cash over/short or out-of-balance mismatch keeps revenue splits intact & posts exact balancing line
      rawItems.push({
        account: settings.discountsGivenAccount,
        label: `RO #${ro.roNumber} Payment Over/Short Variance`,
        signedAmount: delta,
      });
    }
  }

  const out: DepositSplitTarget[] = rawItems.map((item) => ({
    account: item.account,
    roNumber: ro.roNumber,
    customerName: ro.customerName,
    memo: item.label,
    method: methodLabel,
    docNum,
    amountCents: item.signedAmount,
  }));

  if (settings.includeCogsJournalInIif && ro.partsCogsCents > 0n) {
    const scaledCogs = scaleBucket(ro.partsCogsCents);
    if (scaledCogs > 0n) {
      out.push({
        account: settings.partsCogsAccount,
        roNumber: ro.roNumber,
        customerName: ro.customerName,
        memo: `RO #${ro.roNumber} Parts COGS`,
        method: methodLabel,
        docNum,
        amountCents: scaledCogs,
      });
      out.push({
        account: settings.inventoryAssetAccount,
        roNumber: ro.roNumber,
        customerName: ro.customerName,
        memo: `RO #${ro.roNumber} Inventory Relief`,
        method: methodLabel,
        docNum,
        amountCents: -scaledCogs,
      });
    }
  }

  return out;
}

/**
 * Builds a strictly zero-sum QuickBooks Desktop TRNSTYPE=DEPOSIT .iif file
 * grouped into Credit Card Batch, Checks, and Cash (excluding FLEET_ON_ACCOUNT / WARRANTY_ESC).
 * Verifies TRNS + sum(SPL) === 0n in BigInt for every block.
 */
export function buildQbdDepositIif(input: {
  batchDateMmDdYyyy: string;
  settings: QbdDepositAccountSettings;
  ros: readonly QbdDepositRoInput[];
}): string {
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(input.batchDateMmDdYyyy)) {
    throw new FinanceMathError('batchDateMmDdYyyy must be MM/DD/YYYY');
  }

  type BatchKey = 'CARD' | 'CHECK' | 'CASH';
  const batches: Record<
    BatchKey,
    { label: string; headerAcct: string; totalCents: bigint; splits: DepositSplitTarget[] }
  > = {
    CARD: {
      label: 'Daily Credit Card Batch',
      headerAcct: input.settings.bankAccountName,
      totalCents: 0n,
      splits: [],
    },
    CHECK: {
      label: 'Daily Check Deposit Batch',
      headerAcct: input.settings.bankAccountName,
      totalCents: 0n,
      splits: [],
    },
    CASH: {
      label: 'Daily Cash Deposit Batch',
      headerAcct: input.settings.bankAccountName,
      totalCents: 0n,
      splits: [],
    },
  };

  for (const ro of input.ros) {
    for (const pmt of ro.payments) {
      if (pmt.amountCents <= 0n) continue;
      if (pmt.tenderType === 'FLEET_ON_ACCOUNT' || pmt.tenderType === 'WARRANTY_ESC') {
        continue;
      }

      let batchKey: BatchKey = 'CASH';
      let methodLabel = 'Cash';
      let docNum = `RO-${ro.roNumber}`;
      if (pmt.tenderType === 'CARD' || pmt.tenderType === 'ACH') {
        batchKey = 'CARD';
        methodLabel = pmt.tenderType === 'ACH' ? 'ACH' : 'Card';
        docNum = pmt.cardLast4 ? `****${pmt.cardLast4}` : `RO-${ro.roNumber}`;
      } else if (pmt.tenderType === 'CHECK') {
        batchKey = 'CHECK';
        methodLabel = 'Check';
        docNum = pmt.authCode ? sanitizeIifField(pmt.authCode) : `RO-${ro.roNumber}`;
      }

      batches[batchKey].totalCents += pmt.amountCents;
      batches[batchKey].splits.push(
        ...buildProportionalRoSplits(ro, pmt.amountCents, methodLabel, docNum, input.settings),
      );
    }
  }

  const lines: string[] = [
    '!TRNS\tTRNSID\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO',
    '!SPL\tSPLID\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO\tPAYMETH',
    '!ENDTRNS',
  ];

  for (const key of ['CARD', 'CHECK', 'CASH'] as const) {
    const batch = batches[key];
    if (batch.totalCents <= 0n || batch.splits.length === 0) {
      continue;
    }

    let splitSum = 0n;
    for (const s of batch.splits) {
      splitSum += s.amountCents;
    }
    if (batch.totalCents + splitSum !== 0n) {
      throw new FinanceMathError(
        `QuickBooks IIF DEPOSIT block "${batch.label}" is unbalanced: TRNS=${batch.totalCents}, SPL=${splitSum}`,
      );
    }

    lines.push(
      [
        'TRNS',
        '',
        'DEPOSIT',
        input.batchDateMmDdYyyy,
        sanitizeIifField(batch.headerAcct),
        '',
        formatSignedCentsForIif(batch.totalCents),
        sanitizeIifField(`DEP-${input.batchDateMmDdYyyy.replace(/\//g, '')}-${key}`),
        sanitizeIifField(batch.label),
      ].join('\t'),
    );

    for (const spl of batch.splits) {
      lines.push(
        [
          'SPL',
          '',
          'DEPOSIT',
          input.batchDateMmDdYyyy,
          sanitizeIifField(spl.account),
          sanitizeIifField(spl.customerName),
          formatSignedCentsForIif(spl.amountCents),
          sanitizeIifField(spl.docNum),
          sanitizeIifField(spl.memo),
          sanitizeIifField(spl.method),
        ].join('\t'),
      );
    }

    lines.push('ENDTRNS');
  }

  return `${lines.join('\r\n')}\r\n`;
}

// ----------------------------------------------------------------------------
// 3. Mon–Fri Workweek Payday, Hire-Date Vacation Milestones & CA Jan-1 Sick Reset
// ----------------------------------------------------------------------------

function parseYmdUtc(ymd: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    throw new FinanceMathError(`Invalid YYYY-MM-DD date "${ymd}"`);
  }
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== ymd) {
    throw new FinanceMathError(`Invalid calendar date "${ymd}"`);
  }
  return d;
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const d = parseYmdUtc(ymd);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/**
 * Computes Mon–Fri pay period boundaries, following Monday prep cutoff, and
 * following Friday payday (periodEnd + paydayOffsetDays, default 7).
 */
export function computeMonFriWeekAndPayday(
  anchorYmd: string,
  paydayOffsetDays = 7,
): {
  periodStartYmd: string;
  periodEndYmd: string;
  paydayYmd: string;
  prepCutoffYmd: string;
} {
  if (!Number.isInteger(paydayOffsetDays) || paydayOffsetDays < 0 || paydayOffsetDays > 31) {
    throw new FinanceMathError('paydayOffsetDays must be an integer between 0 and 31');
  }
  const d = parseYmdUtc(anchorYmd);
  const dow = d.getUTCDay(); // 0=Sun, 1=Mon..5=Fri, 6=Sat
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const periodStartYmd = addDaysYmd(anchorYmd, diffToMon);
  const periodEndYmd = addDaysYmd(periodStartYmd, 4); // Friday
  const prepCutoffYmd = addDaysYmd(periodEndYmd, 3); // Following Monday
  const paydayYmd = addDaysYmd(periodEndYmd, paydayOffsetDays); // Default following Friday (+7d)
  return {
    periodStartYmd,
    periodEndYmd,
    paydayYmd,
    prepCutoffYmd,
  };
}

export interface VacationMilestoneTierInput {
  minYears: number;
  annualHours: number;
}

export interface ResolvedVacationMilestone {
  completedYears: number;
  tierMinYears: number;
  annualHours: number;
  annualMinutes: bigint;
}

/**
 * Resolves an employee's completed whole tenure years (leap-year safe: Feb 29 hires
 * hit their anniversary on Feb 28 in non-leap years / Mar 1 after) and picks the
 * highest matching vacation milestone tier.
 */
export function resolveVacationMilestoneTier(
  hireDateYmd: string,
  asOfYmd: string,
  milestones: readonly VacationMilestoneTierInput[],
): ResolvedVacationMilestone {
  const hire = parseYmdUtc(hireDateYmd);
  const asOf = parseYmdUtc(asOfYmd);

  if (milestones.length === 0) {
    throw new FinanceMathError('At least one vacation milestone tier is required');
  }

  let completedYears = asOf.getUTCFullYear() - hire.getUTCFullYear();
  const hireMonth = hire.getUTCMonth();
  const hireDay = hire.getUTCDate();
  const asOfMonth = asOf.getUTCMonth();
  const asOfDay = asOf.getUTCDate();

  if (asOfMonth < hireMonth || (asOfMonth === hireMonth && asOfDay < hireDay)) {
    completedYears -= 1;
  }
  completedYears = Math.max(0, completedYears);

  let selected = milestones[0]!;
  let highestMin = -1;
  for (const tier of milestones) {
    if (tier.minYears < 0 || tier.annualHours < 0) {
      throw new FinanceMathError('Vacation milestone years and annualHours must be >= 0');
    }
    if (completedYears >= tier.minYears && tier.minYears >= highestMin) {
      highestMin = tier.minYears;
      selected = tier;
    }
  }

  return {
    completedYears,
    tierMinYears: selected.minYears,
    annualHours: selected.annualHours,
    annualMinutes: BigInt(selected.annualHours) * 60n,
  };
}

/**
 * Computes week-52 drift-free BigInt weekly vacation accrual minutes using cumulative
 * target entitlement through `weeksCompletedInYear` out of 52 weeks.
 */
export function computeWeeklyVacationAccrualMinutes(input: {
  annualMinutes: bigint;
  weeksCompletedInYear: number;
  alreadyAccruedYtdMinutes: bigint;
  currentBalanceMinutes: bigint;
  capMultiplierBps?: bigint | null;
}): {
  accrualMinutes: bigint;
  nextYtdMinutes: bigint;
  nextBalanceMinutes: bigint;
} {
  if (input.annualMinutes < 0n || input.alreadyAccruedYtdMinutes < 0n || input.currentBalanceMinutes < 0n) {
    throw new FinanceMathError('Vacation accrual minute inputs must be >= 0n');
  }
  if (!Number.isInteger(input.weeksCompletedInYear) || input.weeksCompletedInYear < 0 || input.weeksCompletedInYear > 52) {
    throw new FinanceMathError('weeksCompletedInYear must be an integer in 0..52');
  }

  const targetYtdMinutes = mulDivHalfUp(
    input.annualMinutes,
    BigInt(input.weeksCompletedInYear),
    52n,
  );
  const rawAccrual = maxBigInt(0n, targetYtdMinutes - input.alreadyAccruedYtdMinutes);

  let accrualMinutes = rawAccrual;
  if (input.capMultiplierBps !== undefined && input.capMultiplierBps !== null) {
    if (input.capMultiplierBps < 10_000n) {
      throw new FinanceMathError('capMultiplierBps must be >= 10_000n');
    }
    const maxBalance = mulDivHalfUp(input.annualMinutes, input.capMultiplierBps, 10_000n);
    const headroom = maxBigInt(0n, maxBalance - input.currentBalanceMinutes);
    accrualMinutes = minBigInt(rawAccrual, headroom);
  }

  return {
    accrualMinutes,
    nextYtdMinutes: input.alreadyAccruedYtdMinutes + accrualMinutes,
    nextBalanceMinutes: input.currentBalanceMinutes + accrualMinutes,
  };
}

/**
 * Computes CA SB 616 Jan-1 front-load Paid Sick Leave reset:
 * when allowRollover=false (CA Jan-1 40h front-load), prior unused sick balance expires
 * to 0 before granting frontloadMinutes (2,400 = 40.00h).
 */
export function computeJan1SickReset(input: {
  currentBalanceMinutes: bigint;
  frontloadMinutes?: bigint;
  allowRollover?: boolean;
}): {
  expiredMinutes: bigint;
  grantedMinutes: bigint;
  nextBalanceMinutes: bigint;
} {
  const frontloadMinutes = input.frontloadMinutes ?? 2400n;
  const allowRollover = input.allowRollover ?? false;

  if (input.currentBalanceMinutes < 0n || frontloadMinutes < 0n) {
    throw new FinanceMathError('Sick reset minute values must be >= 0n');
  }

  if (allowRollover) {
    return {
      expiredMinutes: 0n,
      grantedMinutes: frontloadMinutes,
      nextBalanceMinutes: input.currentBalanceMinutes + frontloadMinutes,
    };
  }

  return {
    expiredMinutes: input.currentBalanceMinutes,
    grantedMinutes: frontloadMinutes,
    nextBalanceMinutes: frontloadMinutes,
  };
}
