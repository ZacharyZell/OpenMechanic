import type { DiscountTaxScope, LineType } from '@openmechanic/contracts';
import { FinanceMathError, mulDivHalfUp } from './rounding.js';

export const QTY_MICRO_SCALE = 10_000n;
export const HOURS_HUNDREDTHS_SCALE = 100n;

export interface LineSubtotalInput {
  lineType: LineType;
  /** Quantity scaled by 10,000 (e.g., 1.0000 = 10_000n, 2.5 = 25_000n). */
  qtyMicro: bigint;
  /** Unit price in integer cents. */
  unitPriceCents: bigint;
  /** Core deposit per unit in integer cents (never marked up). */
  corePriceCents?: bigint;
  /** Billed labor hours scaled by 100 (e.g., 1.50 hrs = 150n). */
  hoursHundredths: bigint;
  /** Effective labor rate in integer cents per hour. */
  laborRateCents: bigint;
  /** Line-level discount in integer cents (>= 0n). */
  discountCents: bigint;
  /** Required when lineType === 'DISCOUNT'. */
  discountTaxScope?: DiscountTaxScope | null;
}

export interface LineSubtotalResult {
  grossLineCents: bigint;
  discountCents: bigint;
  lineSubtotalCents: bigint;
  coreSubtotalCents: bigint;
}

/**
 * Deterministic BigInt line subtotal calculator.
 * - Labor lines use mulDivHalfUp(hoursHundredths, laborRateCents, 100n).
 * - Parts/sublet/fee/core lines use mulDivHalfUp(qtyMicro, unitPriceCents, 10_000n).
 * - Core-bearing parts require positive integer qty (qtyMicro % 10_000n === 0n).
 */
export function calculateLineSubtotal(input: LineSubtotalInput): LineSubtotalResult {
  if (input.discountCents < 0n) {
    throw new FinanceMathError('Line discountCents must be >= 0n');
  }
  if (input.unitPriceCents < 0n || input.laborRateCents < 0n) {
    throw new FinanceMathError('Unit price and labor rate must be >= 0n');
  }
  if (input.qtyMicro < 0n || input.hoursHundredths < 0n) {
    throw new FinanceMathError('Quantity and billed hours must be >= 0n');
  }

  const corePriceCents = input.corePriceCents ?? 0n;
  if (corePriceCents < 0n) {
    throw new FinanceMathError('corePriceCents must be >= 0n');
  }

  if (input.lineType === 'DISCOUNT') {
    if (!input.discountTaxScope) {
      throw new FinanceMathError(
        'DISCOUNT line items must specify discountTaxScope',
      );
    }
    const magnitude =
      input.discountCents > 0n
        ? input.discountCents
        : mulDivHalfUp(input.qtyMicro, input.unitPriceCents, QTY_MICRO_SCALE);
    return {
      grossLineCents: -magnitude,
      discountCents: magnitude,
      lineSubtotalCents: -magnitude,
      coreSubtotalCents: 0n,
    };
  }

  if (input.lineType === 'REPAIR_LABOR' || input.lineType === 'DIAGNOSTIC_LABOR') {
    const grossLineCents = mulDivHalfUp(
      input.hoursHundredths,
      input.laborRateCents,
      HOURS_HUNDREDTHS_SCALE,
    );
    const lineSubtotalCents = grossLineCents - input.discountCents;
    if (lineSubtotalCents < 0n) {
      throw new FinanceMathError(
        `Labor line subtotal cannot be negative (${lineSubtotalCents})`,
      );
    }
    return {
      grossLineCents,
      discountCents: input.discountCents,
      lineSubtotalCents,
      coreSubtotalCents: 0n,
    };
  }

  if (
    (input.lineType === 'CORE_DEPOSIT' || corePriceCents > 0n) &&
    (input.qtyMicro <= 0n || input.qtyMicro % QTY_MICRO_SCALE !== 0n)
  ) {
    throw new FinanceMathError(
      'Core-bearing parts and CORE_DEPOSIT lines require positive integer quantity',
    );
  }

  const grossLineCents = mulDivHalfUp(
    input.qtyMicro,
    input.unitPriceCents,
    QTY_MICRO_SCALE,
  );
  const lineSubtotalCents = grossLineCents - input.discountCents;
  if (lineSubtotalCents < 0n) {
    throw new FinanceMathError(
      `Line subtotal cannot be negative (${lineSubtotalCents})`,
    );
  }

  const coreSubtotalCents =
    corePriceCents > 0n
      ? mulDivHalfUp(input.qtyMicro, corePriceCents, QTY_MICRO_SCALE)
      : 0n;

  return {
    grossLineCents,
    discountCents: input.discountCents,
    lineSubtotalCents,
    coreSubtotalCents,
  };
}
