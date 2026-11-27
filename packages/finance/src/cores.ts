import type { CoreCustomerStatus } from '@openmechanic/contracts';
import { FinanceMathError, mulDivHalfUp } from './rounding.js';
import { RATE_PPM_SCALE } from './tax.js';

export interface CoreUnitSpec {
  unitIndex: number;
  roLineItemId: string;
  customerCoreCents: bigint;
  customerCoreTaxCents: bigint;
  vendorCoreCents: bigint;
  customerStatus: CoreCustomerStatus;
}

/**
 * Expands a core-bearing part line with positive integer qty into 1 row per unit
 * (unitIndex = 1..qty) so partial multi-unit core returns are tracked cleanly.
 */
export function expandCoreUnitsForLine(input: {
  roLineItemId: string;
  qty: number;
  unitCustomerCoreCents: bigint;
  unitVendorCoreCents: bigint;
  coreTaxable: boolean;
  combinedRatePpm: bigint;
}): CoreUnitSpec[] {
  if (!Number.isInteger(input.qty) || input.qty <= 0) {
    throw new FinanceMathError(
      `Core-bearing line qty must be a positive integer, got ${input.qty}`,
    );
  }
  if (input.unitCustomerCoreCents < 0n || input.unitVendorCoreCents < 0n) {
    throw new FinanceMathError('Core unit amounts must be >= 0n');
  }
  if (input.combinedRatePpm < 0n || input.combinedRatePpm > RATE_PPM_SCALE) {
    throw new FinanceMathError('combinedRatePpm out of valid range');
  }

  const unitTaxCents = input.coreTaxable
    ? mulDivHalfUp(input.unitCustomerCoreCents, input.combinedRatePpm, RATE_PPM_SCALE)
    : 0n;

  const units: CoreUnitSpec[] = [];
  for (let i = 1; i <= input.qty; i += 1) {
    units.push({
      unitIndex: i,
      roLineItemId: input.roLineItemId,
      customerCoreCents: input.unitCustomerCoreCents,
      customerCoreTaxCents: unitTaxCents,
      vendorCoreCents: input.unitVendorCoreCents,
      customerStatus: 'CHARGED_TO_CUSTOMER',
    });
  }
  return units;
}

export interface CoreReturnCreditResult {
  unitIndices: number[];
  subtotalCents: bigint;
  taxCents: bigint;
  totalCreditCents: bigint;
}

/**
 * Computes customer credit memo totals for a subset of returned core units.
 * Rejects units already CREDITED_TO_CUSTOMER or EXEMPT_WAIVED to prevent double-refunds.
 */
export function calculateCoreReturnCredit(input: {
  units: readonly Pick<
    CoreUnitSpec,
    'unitIndex' | 'customerCoreCents' | 'customerCoreTaxCents' | 'customerStatus'
  >[];
  refundTaxOnCoreReturn: boolean;
}): CoreReturnCreditResult {
  if (input.units.length === 0) {
    throw new FinanceMathError('At least one core unit is required for core return credit');
  }

  let subtotalCents = 0n;
  let taxCents = 0n;
  const unitIndices: number[] = [];
  const seen = new Set<number>();

  for (const u of input.units) {
    if (seen.has(u.unitIndex)) {
      throw new FinanceMathError(`Duplicate core unitIndex ${u.unitIndex}`);
    }
    seen.add(u.unitIndex);

    if (
      u.customerStatus === 'CREDITED_TO_CUSTOMER' ||
      u.customerStatus === 'EXEMPT_WAIVED'
    ) {
      throw new FinanceMathError(
        `Core unit #${u.unitIndex} cannot be credited from status ${u.customerStatus}`,
      );
    }

    subtotalCents += u.customerCoreCents;
    if (input.refundTaxOnCoreReturn) {
      taxCents += u.customerCoreTaxCents;
    }
    unitIndices.push(u.unitIndex);
  }

  return {
    unitIndices,
    subtotalCents,
    taxCents,
    totalCreditCents: subtotalCents + taxCents,
  };
}
