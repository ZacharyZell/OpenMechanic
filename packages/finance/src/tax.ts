import type {
  DiscountTaxScope,
  LineType,
  TaxCalculationMode,
} from '@openmechanic/contracts';
import { FinanceMathError, minBigInt, mulDivHalfUp } from './rounding.js';

export const RATE_PPM_SCALE = 1_000_000n;

export interface TaxComponentSpec {
  name: string;
  level: 'STATE' | 'COUNTY' | 'CITY' | 'SPECIAL';
  ratePpm: bigint;
}

export interface TaxProfileSpec {
  partsTaxable: boolean;
  repairLaborTaxable: boolean;
  diagLaborTaxable: boolean;
  subletTaxable: boolean;
  shopSupplyTaxable: boolean;
  hazmatTaxable: boolean;
  coreTaxable: boolean;
  refundTaxOnCoreReturn: boolean;
  taxCalculationMode: TaxCalculationMode;
  combinedRatePpm: bigint;
  components?: readonly TaxComponentSpec[];
}

export const STATE_TAX_PROFILES = {
  CA: {
    partsTaxable: true,
    repairLaborTaxable: false,
    diagLaborTaxable: false,
    subletTaxable: false,
    shopSupplyTaxable: false,
    hazmatTaxable: false,
    coreTaxable: true,
    refundTaxOnCoreReturn: true,
  },
  TX: {
    partsTaxable: true,
    repairLaborTaxable: false,
    diagLaborTaxable: false,
    subletTaxable: false,
    shopSupplyTaxable: false,
    hazmatTaxable: false,
    coreTaxable: true,
    refundTaxOnCoreReturn: true,
  },
  FL: {
    partsTaxable: true,
    repairLaborTaxable: false,
    diagLaborTaxable: false,
    subletTaxable: false,
    shopSupplyTaxable: false,
    hazmatTaxable: false,
    coreTaxable: true,
    refundTaxOnCoreReturn: true,
  },
  VA: {
    partsTaxable: true,
    repairLaborTaxable: false,
    diagLaborTaxable: false,
    subletTaxable: false,
    shopSupplyTaxable: false,
    hazmatTaxable: false,
    coreTaxable: true,
    refundTaxOnCoreReturn: true,
  },
  NY: {
    partsTaxable: true,
    repairLaborTaxable: true,
    diagLaborTaxable: true,
    subletTaxable: true,
    shopSupplyTaxable: true,
    hazmatTaxable: true,
    coreTaxable: true,
    refundTaxOnCoreReturn: true,
  },
  OH: {
    partsTaxable: true,
    repairLaborTaxable: true,
    diagLaborTaxable: true,
    subletTaxable: true,
    shopSupplyTaxable: true,
    hazmatTaxable: true,
    coreTaxable: true,
    refundTaxOnCoreReturn: true,
  },
  NM: {
    partsTaxable: true,
    repairLaborTaxable: true,
    diagLaborTaxable: true,
    subletTaxable: true,
    shopSupplyTaxable: true,
    hazmatTaxable: true,
    coreTaxable: true,
    refundTaxOnCoreReturn: true,
  },
} as const;

export interface TaxableLineInput {
  id: string;
  lineType: LineType;
  /** Net of line-level discount (for non-DISCOUNT lines), >= 0n. */
  lineSubtotalCents: bigint;
  /** Optional core deposit attached to a PART line, >= 0n. */
  coreSubtotalCents?: bigint;
  /** Optional explicit override of profile taxability for this line. */
  isTaxableOverride?: boolean;
  /** For DISCOUNT lines: magnitude >= 0n (if lineSubtotalCents is negative, abs is used). */
  discountAmountCents?: bigint;
  /** Required for DISCOUNT lines. */
  discountTaxScope?: DiscountTaxScope;
}

export interface RoTaxCalculationInput {
  profile: TaxProfileSpec;
  customerTaxExempt: boolean;
  taxExemptCertNo?: string | null;
  lines: readonly TaxableLineInput[];
}

export interface ComponentTaxBreakdown {
  name: string;
  level: 'STATE' | 'COUNTY' | 'CITY' | 'SPECIAL';
  ratePpm: bigint;
  taxCents: bigint;
}

export interface RoTotalsAndTaxResult {
  partsSubtotalCents: bigint;
  laborSubtotalCents: bigint;
  subletSubtotalCents: bigint;
  feesSubtotalCents: bigint;
  coresSubtotalCents: bigint;
  discountCents: bigint;
  taxableBaseCents: bigint;
  nonTaxableBaseCents: bigint;
  taxCents: bigint;
  componentTaxes: ComponentTaxBreakdown[];
  grandTotalCents: bigint;
  taxExemptApplied: boolean;
}

type BucketKey =
  | 'PARTS_TAXABLE'
  | 'PARTS_NON_TAXABLE'
  | 'LABOR_TAXABLE'
  | 'LABOR_NON_TAXABLE'
  | 'SUBLET_TAXABLE'
  | 'SUBLET_NON_TAXABLE'
  | 'FEES_TAXABLE'
  | 'FEES_NON_TAXABLE'
  | 'CORE_TAXABLE'
  | 'CORE_NON_TAXABLE';

const CANONICAL_BUCKET_ORDER: readonly BucketKey[] = [
  'PARTS_TAXABLE',
  'PARTS_NON_TAXABLE',
  'LABOR_TAXABLE',
  'LABOR_NON_TAXABLE',
  'SUBLET_TAXABLE',
  'SUBLET_NON_TAXABLE',
  'FEES_TAXABLE',
  'FEES_NON_TAXABLE',
  'CORE_TAXABLE',
  'CORE_NON_TAXABLE',
];

const TAXABLE_BUCKET_KEYS: ReadonlySet<BucketKey> = new Set([
  'PARTS_TAXABLE',
  'LABOR_TAXABLE',
  'SUBLET_TAXABLE',
  'FEES_TAXABLE',
  'CORE_TAXABLE',
]);

const NON_TAXABLE_BUCKET_KEYS: readonly BucketKey[] = [
  'PARTS_NON_TAXABLE',
  'LABOR_NON_TAXABLE',
  'SUBLET_NON_TAXABLE',
  'FEES_NON_TAXABLE',
  'CORE_NON_TAXABLE',
];

export function isLineTypeTaxableByProfile(
  lineType: LineType,
  profile: TaxProfileSpec,
): boolean {
  switch (lineType) {
    case 'PART':
      return profile.partsTaxable;
    case 'REPAIR_LABOR':
      return profile.repairLaborTaxable;
    case 'DIAGNOSTIC_LABOR':
      return profile.diagLaborTaxable;
    case 'SUBLET':
      return profile.subletTaxable;
    case 'SHOP_SUPPLY':
      return profile.shopSupplyTaxable;
    case 'HAZMAT_FEE':
    case 'TIRE_FEE':
      return profile.hazmatTaxable;
    case 'CORE_DEPOSIT':
      return profile.coreTaxable;
    case 'DISCOUNT':
      return false;
  }
}

interface DiscountBucketAllocation {
  allocated: Record<BucketKey, bigint>;
  appliedTotal: bigint;
}

function allocateDiscountAcrossBuckets(
  discountCents: bigint,
  buckets: Record<BucketKey, bigint>,
  eligibleKeys: readonly BucketKey[],
): DiscountBucketAllocation {
  const allocated = Object.fromEntries(
    CANONICAL_BUCKET_ORDER.map((k) => [k, 0n]),
  ) as Record<BucketKey, bigint>;

  if (discountCents <= 0n) {
    return { allocated, appliedTotal: 0n };
  }

  let totalEligible = 0n;
  for (const k of eligibleKeys) {
    totalEligible += buckets[k];
  }
  if (totalEligible <= 0n) {
    return { allocated, appliedTotal: 0n };
  }

  const effectiveDiscount = minBigInt(discountCents, totalEligible);
  let sumAllocated = 0n;

  for (const k of eligibleKeys) {
    const val = buckets[k];
    if (val > 0n) {
      const share = mulDivHalfUp(effectiveDiscount, val, totalEligible);
      const capped = minBigInt(share, val);
      allocated[k] = capped;
      sumAllocated += capped;
    }
  }

  // Deterministic largest-bucket remainder adjustment preserving exact sum
  let remainder = effectiveDiscount - sumAllocated;
  if (remainder !== 0n) {
    const rankedKeys = [...eligibleKeys]
      .filter((k) => buckets[k] > 0n)
      .sort((a, b) => {
        if (buckets[a] > buckets[b]) return -1;
        if (buckets[a] < buckets[b]) return 1;
        return CANONICAL_BUCKET_ORDER.indexOf(a) - CANONICAL_BUCKET_ORDER.indexOf(b);
      });

    for (const k of rankedKeys) {
      if (remainder === 0n) break;
      if (remainder > 0n) {
        const headroom = buckets[k] - allocated[k];
        if (headroom > 0n) {
          const delta = minBigInt(remainder, headroom);
          allocated[k] += delta;
          remainder -= delta;
        }
      } else {
        const reducible = allocated[k];
        if (reducible > 0n) {
          const delta = minBigInt(-remainder, reducible);
          allocated[k] -= delta;
          remainder += delta;
        }
      }
    }
  }

  return { allocated, appliedTotal: effectiveDiscount };
}

/**
 * Computes RO subtotals, split-tax bases, discount_tax_scope allocations,
 * component taxes in rate_ppm (10^-6), and grand total using pure BigInt math.
 */
export function calculateRoTotalsAndTax(
  input: RoTaxCalculationInput,
): RoTotalsAndTaxResult {
  const { profile } = input;
  if (profile.combinedRatePpm < 0n || profile.combinedRatePpm > RATE_PPM_SCALE) {
    throw new FinanceMathError(
      `combinedRatePpm must be in [0, 1_000_000], got ${profile.combinedRatePpm}`,
    );
  }
  if (profile.components && profile.components.length > 0) {
    let compSum = 0n;
    for (const c of profile.components) {
      if (c.ratePpm < 0n || c.ratePpm > RATE_PPM_SCALE) {
        throw new FinanceMathError(`Component ${c.name} ratePpm out of range`);
      }
      compSum += c.ratePpm;
    }
    if (compSum !== profile.combinedRatePpm) {
      throw new FinanceMathError(
        `Sum of tax components (${compSum}) must equal combinedRatePpm (${profile.combinedRatePpm})`,
      );
    }
  }

  const taxExemptApplied =
    input.customerTaxExempt &&
    Boolean(input.taxExemptCertNo && input.taxExemptCertNo.trim().length > 0);

  const buckets: Record<BucketKey, bigint> = {
    PARTS_TAXABLE: 0n,
    PARTS_NON_TAXABLE: 0n,
    LABOR_TAXABLE: 0n,
    LABOR_NON_TAXABLE: 0n,
    SUBLET_TAXABLE: 0n,
    SUBLET_NON_TAXABLE: 0n,
    FEES_TAXABLE: 0n,
    FEES_NON_TAXABLE: 0n,
    CORE_TAXABLE: 0n,
    CORE_NON_TAXABLE: 0n,
  };

  let partsSubtotalCents = 0n;
  let laborSubtotalCents = 0n;
  let subletSubtotalCents = 0n;
  let feesSubtotalCents = 0n;
  let coresSubtotalCents = 0n;

  interface TaxableSegment {
    bucket: BucketKey;
    amountCents: bigint;
  }
  const taxableSegments: TaxableSegment[] = [];
  const discountLines: Array<{ amountCents: bigint; scope: DiscountTaxScope }> = [];

  for (const line of input.lines) {
    if (line.lineType === 'DISCOUNT') {
      const mag =
        line.discountAmountCents !== undefined
          ? line.discountAmountCents
          : line.lineSubtotalCents < 0n
            ? -line.lineSubtotalCents
            : line.lineSubtotalCents;
      if (mag < 0n) {
        throw new FinanceMathError('DISCOUNT line magnitude must be >= 0n');
      }
      const scope = line.discountTaxScope ?? 'PRO_RATA_BY_SUBTOTAL';
      if (mag > 0n) {
        discountLines.push({ amountCents: mag, scope });
      }
      continue;
    }

    if (line.lineSubtotalCents < 0n) {
      throw new FinanceMathError(
        `Non-discount line ${line.id} cannot have negative subtotal`,
      );
    }

    const coreAmt = line.coreSubtotalCents ?? 0n;
    if (coreAmt < 0n) {
      throw new FinanceMathError(`Line ${line.id} coreSubtotalCents cannot be negative`);
    }

    const lineTaxable =
      line.isTaxableOverride !== undefined
        ? line.isTaxableOverride
        : isLineTypeTaxableByProfile(line.lineType, profile);

    let bucket: BucketKey;
    switch (line.lineType) {
      case 'PART':
        partsSubtotalCents += line.lineSubtotalCents;
        bucket = lineTaxable ? 'PARTS_TAXABLE' : 'PARTS_NON_TAXABLE';
        break;
      case 'REPAIR_LABOR':
      case 'DIAGNOSTIC_LABOR':
        laborSubtotalCents += line.lineSubtotalCents;
        bucket = lineTaxable ? 'LABOR_TAXABLE' : 'LABOR_NON_TAXABLE';
        break;
      case 'SUBLET':
        subletSubtotalCents += line.lineSubtotalCents;
        bucket = lineTaxable ? 'SUBLET_TAXABLE' : 'SUBLET_NON_TAXABLE';
        break;
      case 'SHOP_SUPPLY':
      case 'HAZMAT_FEE':
      case 'TIRE_FEE':
        feesSubtotalCents += line.lineSubtotalCents;
        bucket = lineTaxable ? 'FEES_TAXABLE' : 'FEES_NON_TAXABLE';
        break;
      case 'CORE_DEPOSIT':
        coresSubtotalCents += line.lineSubtotalCents;
        bucket = lineTaxable ? 'CORE_TAXABLE' : 'CORE_NON_TAXABLE';
        break;
    }

    buckets[bucket] += line.lineSubtotalCents;
    if (TAXABLE_BUCKET_KEYS.has(bucket) && line.lineSubtotalCents > 0n) {
      taxableSegments.push({ bucket, amountCents: line.lineSubtotalCents });
    }

    if (coreAmt > 0n) {
      coresSubtotalCents += coreAmt;
      const coreBucket: BucketKey = profile.coreTaxable
        ? 'CORE_TAXABLE'
        : 'CORE_NON_TAXABLE';
      buckets[coreBucket] += coreAmt;
      if (profile.coreTaxable) {
        taxableSegments.push({ bucket: 'CORE_TAXABLE', amountCents: coreAmt });
      }
    }
  }

  // Apply RO/job-level DISCOUNT lines sequentially across remaining bucket balances,
  // tracking only the actually applied discount so base conservation & non-negative totals always hold.
  const remainingBuckets: Record<BucketKey, bigint> = { ...buckets };
  const bucketDiscountApplied = Object.fromEntries(
    CANONICAL_BUCKET_ORDER.map((k) => [k, 0n]),
  ) as Record<BucketKey, bigint>;
  let appliedDiscountCents = 0n;

  for (const d of discountLines) {
    const eligibleKeys: readonly BucketKey[] =
      d.scope === 'PARTS_ONLY'
        ? ['PARTS_TAXABLE', 'PARTS_NON_TAXABLE']
        : d.scope === 'LABOR_ONLY'
          ? ['LABOR_TAXABLE', 'LABOR_NON_TAXABLE']
          : d.scope === 'PRE_TAX_NON_TAXABLE'
            ? NON_TAXABLE_BUCKET_KEYS
            : CANONICAL_BUCKET_ORDER;

    const { allocated, appliedTotal } = allocateDiscountAcrossBuckets(
      d.amountCents,
      remainingBuckets,
      eligibleKeys,
    );

    appliedDiscountCents += appliedTotal;
    for (const k of CANONICAL_BUCKET_ORDER) {
      remainingBuckets[k] -= allocated[k];
      bucketDiscountApplied[k] += allocated[k];
    }
  }

  let taxableBaseCents = 0n;
  let nonTaxableBaseCents = 0n;

  for (const k of CANONICAL_BUCKET_ORDER) {
    if (TAXABLE_BUCKET_KEYS.has(k)) {
      taxableBaseCents += remainingBuckets[k];
    } else {
      nonTaxableBaseCents += remainingBuckets[k];
    }
  }

  const preDiscountSubtotal =
    partsSubtotalCents +
    laborSubtotalCents +
    subletSubtotalCents +
    feesSubtotalCents +
    coresSubtotalCents;

  let taxCents = 0n;
  const componentTaxes: ComponentTaxBreakdown[] = [];

  if (taxExemptApplied) {
    nonTaxableBaseCents += taxableBaseCents;
    taxableBaseCents = 0n;
    if (profile.components) {
      for (const comp of profile.components) {
        componentTaxes.push({
          name: comp.name,
          level: comp.level,
          ratePpm: comp.ratePpm,
          taxCents: 0n,
        });
      }
    }
  } else if (profile.taxCalculationMode === 'BUCKET_HALF_UP') {
    if (profile.components && profile.components.length > 0) {
      for (const comp of profile.components) {
        const compTax = mulDivHalfUp(taxableBaseCents, comp.ratePpm, RATE_PPM_SCALE);
        taxCents += compTax;
        componentTaxes.push({
          name: comp.name,
          level: comp.level,
          ratePpm: comp.ratePpm,
          taxCents: compTax,
        });
      }
    } else {
      taxCents = mulDivHalfUp(
        taxableBaseCents,
        profile.combinedRatePpm,
        RATE_PPM_SCALE,
      );
    }
  } else {
    // LINE_HALF_UP: allocate bucket discount proportionally per segment in that bucket,
    // with deterministic largest-segment remainder so sum of line taxable bases == taxableBaseCents.
    const segmentDiscounts = new Array<bigint>(taxableSegments.length).fill(0n);

    for (const bucketKey of CANONICAL_BUCKET_ORDER) {
      if (!TAXABLE_BUCKET_KEYS.has(bucketKey)) continue;
      const totalBucketDisc = bucketDiscountApplied[bucketKey];
      const totalBucketGross = buckets[bucketKey];
      if (totalBucketDisc <= 0n || totalBucketGross <= 0n) continue;

      const indices = taxableSegments
        .map((seg, idx) => ({ seg, idx }))
        .filter((item) => item.seg.bucket === bucketKey);

      let sumSegDisc = 0n;
      for (const { seg, idx } of indices) {
        const share = mulDivHalfUp(totalBucketDisc, seg.amountCents, totalBucketGross);
        const capped = minBigInt(share, seg.amountCents);
        segmentDiscounts[idx] = capped;
        sumSegDisc += capped;
      }

      let rem = totalBucketDisc - sumSegDisc;
      if (rem !== 0n) {
        const ranked = [...indices].sort((a, b) =>
          a.seg.amountCents > b.seg.amountCents
            ? -1
            : a.seg.amountCents < b.seg.amountCents
              ? 1
              : a.idx - b.idx,
        );
        for (const { seg, idx } of ranked) {
          if (rem === 0n) break;
          if (rem > 0n) {
            const headroom = seg.amountCents - (segmentDiscounts[idx] ?? 0n);
            if (headroom > 0n) {
              const delta = minBigInt(rem, headroom);
              segmentDiscounts[idx] = (segmentDiscounts[idx] ?? 0n) + delta;
              rem -= delta;
            }
          } else {
            const reducible = segmentDiscounts[idx] ?? 0n;
            if (reducible > 0n) {
              const delta = minBigInt(-rem, reducible);
              segmentDiscounts[idx] = reducible - delta;
              rem += delta;
            }
          }
        }
      }
    }

    const compTotals = (profile.components ?? []).map((comp) => ({
      name: comp.name,
      level: comp.level,
      ratePpm: comp.ratePpm,
      taxCents: 0n,
    }));

    for (let i = 0; i < taxableSegments.length; i += 1) {
      const seg = taxableSegments[i];
      if (!seg) continue;
      const netSeg = seg.amountCents - (segmentDiscounts[i] ?? 0n);
      if (netSeg <= 0n) continue;

      if (compTotals.length > 0) {
        for (const comp of compTotals) {
          const lineCompTax = mulDivHalfUp(netSeg, comp.ratePpm, RATE_PPM_SCALE);
          comp.taxCents += lineCompTax;
          taxCents += lineCompTax;
        }
      } else {
        taxCents += mulDivHalfUp(netSeg, profile.combinedRatePpm, RATE_PPM_SCALE);
      }
    }

    componentTaxes.push(...compTotals);
  }

  const grandTotalCents = preDiscountSubtotal - appliedDiscountCents + taxCents;

  return {
    partsSubtotalCents,
    laborSubtotalCents,
    subletSubtotalCents,
    feesSubtotalCents,
    coresSubtotalCents,
    discountCents: appliedDiscountCents,
    taxableBaseCents,
    nonTaxableBaseCents,
    taxCents,
    componentTaxes,
    grandTotalCents,
    taxExemptApplied,
  };
}
