/**
 * Pure BigInt fixed-point rounding primitives.
 * ZERO IEEE-754 floating-point arithmetic is permitted for money.
 */

export class FinanceMathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FinanceMathError';
  }
}

/**
 * Computes round_half_away_from_zero((a * b) / denom) using exact BigInt arithmetic
 * without truncating division prior to rounding.
 */
export function mulDivHalfUp(a: bigint, b: bigint, denom: bigint): bigint {
  if (denom <= 0n) {
    throw new FinanceMathError(`mulDivHalfUp denominator must be > 0n, got ${denom}`);
  }
  const product = a * b;
  if (product === 0n) {
    return 0n;
  }

  const quotient = product / denom;
  const remainder = product % denom;
  const absRem = remainder < 0n ? -remainder : remainder;

  if (2n * absRem >= denom) {
    return product < 0n ? quotient - 1n : quotient + 1n;
  }
  return quotient;
}

/**
 * Parses a decimal string or finite number into a BigInt scaled by 10^scaleDecimals
 * using exact decimal digit manipulation (never float * 10^n multiplication).
 */
export function parseDecimalScaled(
  value: bigint | number | string,
  scaleDecimals: number,
): bigint {
  if (typeof value === 'bigint') {
    return value * 10n ** BigInt(scaleDecimals);
  }

  const raw = typeof value === 'number' ? value.toString() : value.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) {
    throw new FinanceMathError(`Invalid decimal value "${raw}"`);
  }

  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');

  const paddedFrac = (fracPart + '0'.repeat(scaleDecimals + 1)).slice(
    0,
    scaleDecimals + 1,
  );
  const keptFrac = paddedFrac.slice(0, scaleDecimals);
  const roundDigit = Number(paddedFrac[scaleDecimals] ?? '0');

  let scaled = BigInt(intPart + keptFrac);
  if (roundDigit >= 5) {
    scaled += 1n;
  }
  return negative ? -scaled : scaled;
}

export function qtyToMicro(qty: bigint | number | string): bigint {
  return typeof qty === 'bigint' ? qty : parseDecimalScaled(qty, 4);
}

export function hoursToHundredths(hours: bigint | number | string): bigint {
  return typeof hours === 'bigint' ? hours : parseDecimalScaled(hours, 2);
}

export function minBigInt(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function maxBigInt(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

/**
 * Parses a human currency input string (e.g. "45.00", "$45.00", "$1,234.5", ".50")
 * into non-negative BigInt integer cents using pure string digit manipulation.
 * Never uses IEEE-754 parseFloat and rejects invalid or negative inputs with null.
 */
export function parseCurrencyInputToCents(raw: string): bigint | null {
  if (typeof raw !== 'string') {
    return null;
  }
  let cleaned = raw.replace(/[$,\s]/g, '').trim();
  if (cleaned === '') {
    return null;
  }
  if (cleaned.startsWith('.')) {
    cleaned = `0${cleaned}`;
  }
  if (cleaned.endsWith('.')) {
    cleaned = `${cleaned}0`;
  }
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) {
    return null;
  }
  return parseDecimalScaled(cleaned, 2);
}
