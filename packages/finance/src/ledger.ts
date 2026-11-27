import type {
  ComplianceProfile,
  InvoiceStatus,
  PaymentStatus,
} from '@openmechanic/contracts';
import { BPS_SCALE } from './matrices.js';
import { FinanceMathError, maxBigInt, minBigInt, mulDivHalfUp } from './rounding.js';

export interface LedgerPaymentEntry {
  amountCents: bigint;
  status: PaymentStatus;
}

export interface LedgerRefundEntry {
  amountCents: bigint;
  status: PaymentStatus;
}

export interface LedgerCreditMemoEntry {
  totalCents: bigint;
}

export interface InvoiceBalanceResult {
  grandTotalCents: bigint;
  settledPaymentsCents: bigint;
  settledRefundsCents: bigint;
  creditMemosCents: bigint;
  amountPaidCents: bigint;
  balanceDueCents: bigint;
  derivedStatus: InvoiceStatus;
}

/**
 * Canonical invoice balance equation (§ 3.3 #7):
 * balance_due_cents = grand_total_cents - sum(settled_payments) + sum(settled_refunds) - sum(credit_memos).
 */
export function calculateInvoiceBalance(input: {
  grandTotalCents: bigint;
  payments: readonly LedgerPaymentEntry[];
  refunds: readonly LedgerRefundEntry[];
  creditMemos: readonly LedgerCreditMemoEntry[];
  isVoided?: boolean;
}): InvoiceBalanceResult {
  if (input.grandTotalCents < 0n) {
    throw new FinanceMathError('grandTotalCents must be >= 0n');
  }

  let settledPaymentsCents = 0n;
  for (const p of input.payments) {
    if (p.amountCents < 0n) {
      throw new FinanceMathError('Payment amountCents must be >= 0n');
    }
    if (p.status === 'SETTLED') {
      settledPaymentsCents += p.amountCents;
    }
  }

  let settledRefundsCents = 0n;
  for (const r of input.refunds) {
    if (r.amountCents < 0n) {
      throw new FinanceMathError('Refund amountCents must be >= 0n');
    }
    if (r.status === 'SETTLED') {
      settledRefundsCents += r.amountCents;
    }
  }

  let creditMemosCents = 0n;
  for (const cm of input.creditMemos) {
    if (cm.totalCents < 0n) {
      throw new FinanceMathError('CreditMemo totalCents must be >= 0n');
    }
    creditMemosCents += cm.totalCents;
  }

  const amountPaidCents = settledPaymentsCents - settledRefundsCents;
  const balanceDueCents =
    input.grandTotalCents -
    settledPaymentsCents +
    settledRefundsCents -
    creditMemosCents;

  let derivedStatus: InvoiceStatus;
  if (input.isVoided) {
    derivedStatus = 'VOIDED';
  } else if (balanceDueCents <= 0n) {
    derivedStatus = 'PAID';
  } else if (amountPaidCents > 0n || creditMemosCents > 0n) {
    derivedStatus = 'PARTIALLY_PAID';
  } else {
    derivedStatus = 'OPEN';
  }

  return {
    grandTotalCents: input.grandTotalCents,
    settledPaymentsCents,
    settledRefundsCents,
    creditMemosCents,
    amountPaidCents,
    balanceDueCents,
    derivedStatus,
  };
}

// ---------------------------------------------------------------------------
// US State BAR Estimate Ceiling Overrun Validator (L-04 / Guardrail #4)
// ---------------------------------------------------------------------------

export const FL_559_MIN_ALLOWANCE_CENTS = 1000n; // $10.00
export const FL_559_MAX_ALLOWANCE_CENTS = 5000n; // $50.00
export const FL_559_RATE_BPS = 1000n; // 10.00%

export interface BarCeilingValidationInput {
  complianceProfile: ComplianceProfile;
  authorizedCeilingCents: bigint;
  proposedTotalCents: bigint;
  /** Optional shop-configured percentage tolerance (bps) when profile === 'STANDARD'. */
  standardAllowanceBps?: bigint;
  /** Optional FL § 559.909 statutory tolerance opt-in (defaults to true). */
  fl559ToleranceEnabled?: boolean;
}

export interface BarCeilingValidationResult {
  allowed: boolean;
  requiresReauthorization: boolean;
  overageCents: bigint;
  maxPermittedOverageCents: bigint;
  effectiveCeilingCents: bigint;
}

/**
 * Validates whether a proposed RO total is within the statutory BAR estimate ceiling:
 * - CA_BAR / NY_82: $0 tolerance (any $0.01+ overage requires prior authorization).
 * - FL_559: max($10, 10%) capped at $50 above authorized_ceiling_cents.
 * - STANDARD: configurable shop percentage allowance (defaults to 0%).
 */
export function validateBarCeilingOverrun(
  input: BarCeilingValidationInput,
): BarCeilingValidationResult {
  if (input.authorizedCeilingCents < 0n || input.proposedTotalCents < 0n) {
    throw new FinanceMathError('Ceiling and proposed totals must be >= 0n');
  }

  let maxPermittedOverageCents = 0n;

  switch (input.complianceProfile) {
    case 'CA_BAR':
    case 'NY_82': {
      maxPermittedOverageCents = 0n;
      break;
    }
    case 'FL_559': {
      const enabled = input.fl559ToleranceEnabled ?? true;
      if (!enabled) {
        maxPermittedOverageCents = 0n;
      } else {
        const tenPercent = mulDivHalfUp(
          input.authorizedCeilingCents,
          FL_559_RATE_BPS,
          BPS_SCALE,
        );
        const floorApplied = maxBigInt(FL_559_MIN_ALLOWANCE_CENTS, tenPercent);
        maxPermittedOverageCents = minBigInt(
          FL_559_MAX_ALLOWANCE_CENTS,
          floorApplied,
        );
      }
      break;
    }
    case 'STANDARD': {
      const bps = input.standardAllowanceBps ?? 0n;
      if (bps < 0n) {
        throw new FinanceMathError('standardAllowanceBps must be >= 0n');
      }
      maxPermittedOverageCents =
        bps > 0n
          ? mulDivHalfUp(input.authorizedCeilingCents, bps, BPS_SCALE)
          : 0n;
      break;
    }
  }

  const effectiveCeilingCents =
    input.authorizedCeilingCents + maxPermittedOverageCents;
  const rawOverage = input.proposedTotalCents - input.authorizedCeilingCents;
  const overageCents = rawOverage > 0n ? rawOverage : 0n;
  const allowed = input.proposedTotalCents <= effectiveCeilingCents;

  return {
    allowed,
    requiresReauthorization: !allowed,
    overageCents,
    maxPermittedOverageCents,
    effectiveCeilingCents,
  };
}
