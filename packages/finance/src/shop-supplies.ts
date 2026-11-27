import type { ComplianceProfile, ShopSupplyBasis } from '@openmechanic/contracts';
import { BPS_SCALE } from './matrices.js';
import { FinanceMathError, maxBigInt, minBigInt, mulDivHalfUp } from './rounding.js';

export class ShopSupplyComplianceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShopSupplyComplianceError';
  }
}

export interface ShopSupplyRuleSpec {
  enabled: boolean;
  basis: ShopSupplyBasis;
  rateBps: bigint;
  flatCents: bigint;
  perTireCents: bigint;
  minCents: bigint;
  maxCapCents: bigint | null;
  /** True when the shop itemizes consumables rather than charging an unitemized percentage. */
  itemizedOnly: boolean;
}

export interface ShopSupplyInput {
  complianceProfile: ComplianceProfile;
  customerFeeExempt: boolean;
  rule: ShopSupplyRuleSpec;
  laborSubtotalCents: bigint;
  partsSubtotalCents: bigint;
  tireCount?: bigint;
}

export interface ShopSupplyResult {
  feeCents: bigint;
  suppressed: boolean;
  suppressedReason:
    | 'DISABLED'
    | 'CUSTOMER_FEE_EXEMPT'
    | 'NO_ELIGIBLE_BASIS'
    | null;
}

const PERCENTAGE_BASES: ReadonlySet<ShopSupplyBasis> = new Set([
  'LABOR',
  'PARTS',
  'PARTS_AND_LABOR',
]);

export function isShopSupplyRuleAllowed(
  complianceProfile: ComplianceProfile,
  rule: Pick<ShopSupplyRuleSpec, 'enabled' | 'basis' | 'itemizedOnly'>,
): boolean {
  if (!rule.enabled) {
    return true;
  }
  if (
    complianceProfile === 'CA_BAR' &&
    PERCENTAGE_BASES.has(rule.basis) &&
    !rule.itemizedOnly
  ) {
    return false;
  }
  return true;
}

/**
 * Calculates shop supplies / environmental fees with fee_exempt suppression,
 * empty-basis suppression, min/max cap clamping, and CA_BAR unitemized percentage block (16 CCR § 3356).
 */
export function calculateShopSuppliesFee(
  input: ShopSupplyInput,
): ShopSupplyResult {
  const { rule } = input;
  if (rule.rateBps < 0n || rule.flatCents < 0n || rule.perTireCents < 0n || rule.minCents < 0n) {
    throw new FinanceMathError('Shop supply rule amounts must be >= 0n');
  }
  if (rule.maxCapCents !== null && rule.maxCapCents < rule.minCents) {
    throw new FinanceMathError('Shop supply maxCapCents cannot be less than minCents');
  }

  if (!isShopSupplyRuleAllowed(input.complianceProfile, rule)) {
    throw new ShopSupplyComplianceError(
      'CA_BAR compliance blocks unitemized percentage shop supplies fees (16 CCR § 3356); itemize consumables or enable itemizedOnly disclosure mode',
    );
  }

  if (!rule.enabled) {
    return { feeCents: 0n, suppressed: true, suppressedReason: 'DISABLED' };
  }

  if (input.customerFeeExempt) {
    return {
      feeCents: 0n,
      suppressed: true,
      suppressedReason: 'CUSTOMER_FEE_EXEMPT',
    };
  }

  let rawFee = 0n;
  const tireCount = input.tireCount ?? 0n;

  switch (rule.basis) {
    case 'LABOR': {
      if (input.laborSubtotalCents <= 0n) {
        return {
          feeCents: 0n,
          suppressed: true,
          suppressedReason: 'NO_ELIGIBLE_BASIS',
        };
      }
      rawFee = mulDivHalfUp(input.laborSubtotalCents, rule.rateBps, BPS_SCALE);
      break;
    }
    case 'PARTS': {
      if (input.partsSubtotalCents <= 0n) {
        return {
          feeCents: 0n,
          suppressed: true,
          suppressedReason: 'NO_ELIGIBLE_BASIS',
        };
      }
      rawFee = mulDivHalfUp(input.partsSubtotalCents, rule.rateBps, BPS_SCALE);
      break;
    }
    case 'PARTS_AND_LABOR': {
      const basis = input.laborSubtotalCents + input.partsSubtotalCents;
      if (basis <= 0n) {
        return {
          feeCents: 0n,
          suppressed: true,
          suppressedReason: 'NO_ELIGIBLE_BASIS',
        };
      }
      rawFee = mulDivHalfUp(basis, rule.rateBps, BPS_SCALE);
      break;
    }
    case 'FLAT': {
      if (input.laborSubtotalCents + input.partsSubtotalCents <= 0n) {
        return {
          feeCents: 0n,
          suppressed: true,
          suppressedReason: 'NO_ELIGIBLE_BASIS',
        };
      }
      rawFee = rule.flatCents;
      break;
    }
    case 'PER_TIRE': {
      if (tireCount <= 0n) {
        return {
          feeCents: 0n,
          suppressed: true,
          suppressedReason: 'NO_ELIGIBLE_BASIS',
        };
      }
      rawFee = tireCount * rule.perTireCents;
      break;
    }
  }

  if (rawFee === 0n && rule.minCents === 0n) {
    return { feeCents: 0n, suppressed: false, suppressedReason: null };
  }

  let feeCents = maxBigInt(rawFee, rule.minCents);
  if (rule.maxCapCents !== null) {
    feeCents = minBigInt(feeCents, rule.maxCapCents);
  }

  return {
    feeCents,
    suppressed: false,
    suppressedReason: null,
  };
}
