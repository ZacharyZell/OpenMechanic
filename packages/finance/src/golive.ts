import {
  normalizeVin,
  validateVinCheckDigit,
  type CsvDryRunDataset,
  type CsvDryRunDuplicate,
  type CsvDryRunIssue,
  type CsvDryRunPreviewRow,
  type GoLiveCheckStatus,
  type GoLiveOverallStatus,
} from '@openmechanic/contracts';
import { FinanceMathError, parseDecimalScaled } from './rounding.js';

// ============================================================================
// V1.24 Pure Go-Live Readiness Scoring & Zero-Write CSV Dry-Run Analyzer
// Zero I/O, zero database writes, BigInt cent parsing for money.
// ============================================================================

export interface GoLiveCheckScoreInput {
  key: string;
  status: GoLiveCheckStatus;
  blocking: boolean;
  weight?: number;
}

export interface GoLiveReadinessScoreResult {
  scorePct: number;
  overallStatus: GoLiveOverallStatus;
  passCount: number;
  warningCount: number;
  blockingCount: number;
}

export interface ExistingCustomerKey {
  id: string;
  email?: string | null;
  phone_e164?: string | null;
}

export interface ExistingVehicleKey {
  id: string;
  vin?: string | null;
  license_plate?: string | null;
}

export interface ExistingPartKey {
  id: string;
  sku: string;
}

export interface AnalyzeCsvDryRunInput {
  dataset: CsvDryRunDataset;
  csvText: string;
  existingRecords?: {
    customers?: readonly ExistingCustomerKey[];
    vehicles?: readonly ExistingVehicleKey[];
    parts?: readonly ExistingPartKey[];
  };
  maxRows?: number;
  referenceYear?: number;
}

export interface AnalyzeCsvDryRunOutput {
  dry_run: true;
  dataset: CsvDryRunDataset;
  detected_headers: string[];
  total_rows: number;
  valid_rows: number;
  warning_rows: number;
  error_rows: number;
  duplicate_count: number;
  existing_db_duplicates: number;
  intra_csv_duplicates: number;
  issues: CsvDryRunIssue[];
  duplicates: CsvDryRunDuplicate[];
  preview_rows: CsvDryRunPreviewRow[];
}

const DEFAULT_CHECK_WEIGHT = 10;
const MAX_DRY_RUN_ROWS = 5_000;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VIN_FORMAT_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;

/**
 * Computes deterministic integer readiness score (0..100) and overall_status
 * (READY | WARNINGS | BLOCKED) across diagnostic checks.
 */
export function computeGoLiveReadinessScore(
  checks: readonly GoLiveCheckScoreInput[],
): GoLiveReadinessScoreResult {
  if (checks.length === 0) {
    return {
      scorePct: 0,
      overallStatus: 'BLOCKED',
      passCount: 0,
      warningCount: 0,
      blockingCount: 0,
    };
  }

  let totalWeight = 0;
  let earnedWeight = 0;
  let passCount = 0;
  let warningCount = 0;
  let failCount = 0;
  let blockingCount = 0;

  for (const check of checks) {
    const weight = check.weight ?? DEFAULT_CHECK_WEIGHT;
    if (!Number.isFinite(weight) || weight < 0) {
      throw new FinanceMathError(`Go-live check "${check.key}" weight must be >= 0`);
    }
    totalWeight += weight;

    if (check.status === 'PASS') {
      earnedWeight += weight;
      passCount += 1;
    } else if (check.status === 'WARN') {
      earnedWeight += Math.floor(weight / 2);
      warningCount += 1;
      if (check.blocking) {
        blockingCount += 1;
      }
    } else {
      failCount += 1;
      if (check.blocking) {
        blockingCount += 1;
      }
    }
  }

  const scorePct =
    totalWeight === 0
      ? 0
      : Math.max(0, Math.min(100, Math.round((earnedWeight * 100) / totalWeight)));

  let overallStatus: GoLiveOverallStatus = 'READY';
  if (blockingCount > 0 || failCount > 0) {
    overallStatus = 'BLOCKED';
  } else if (warningCount > 0) {
    overallStatus = 'WARNINGS';
  }

  return {
    scorePct,
    overallStatus,
    passCount,
    warningCount,
    blockingCount,
  };
}

/**
 * Pure RFC-4180 CSV parser (BOM strip, quoted cells, escaped quotes, CRLF/LF).
 */
export function parseRfc4180Csv(csvText: string): {
  headers: string[];
  rows: Array<Record<string, string>>;
} {
  const cleanText = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;
  const rawRows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i += 1) {
    const ch = cleanText[i]!;
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c.length > 0)) {
        rawRows.push(currentRow);
      }
      currentRow = [];
      currentCell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c.length > 0)) {
        rawRows.push(currentRow);
      }
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  currentRow.push(currentCell.trim());
  if (currentRow.some((c) => c.length > 0)) {
    rawRows.push(currentRow);
  }

  if (rawRows.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = rawRows[0]!.map((h) => h.trim()).filter((h) => h.length > 0);
  const rows: Array<Record<string, string>> = [];
  for (let r = 1; r < rawRows.length; r += 1) {
    const vals = rawRows[r]!;
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      const header = headers[c]!;
      rec[header] = vals[c] ?? '';
    }
    rows.push(rec);
  }

  return { headers, rows };
}

function normHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function buildRowLookup(rec: Record<string, string>): Map<string, string> {
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(rec)) {
    const trimmed = v.trim();
    if (trimmed !== '') {
      map.set(normHeader(k), trimmed);
    }
  }
  return map;
}

function pick(lookup: Map<string, string>, candidates: readonly string[]): string | null {
  for (const cand of candidates) {
    const hit = lookup.get(normHeader(cand));
    if (hit !== undefined && hit !== '') {
      return hit;
    }
  }
  return null;
}

export function normalizeCsvPhoneE164(raw: string | null): {
  e164: string | null;
  invalid: boolean;
} {
  if (!raw) {
    return { e164: null, invalid: false };
  }
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) {
    return { e164: `+1${digits}`, invalid: false };
  }
  if (digits.length === 11 && digits.startsWith('1')) {
    return { e164: `+${digits}`, invalid: false };
  }
  if (digits.length >= 11 && digits.length <= 15) {
    return { e164: `+${digits}`, invalid: false };
  }
  return { e164: null, invalid: true };
}

/**
 * Parses money strings (e.g. "$45.99", "1,250.00") into exact BigInt cents
 * using string digit manipulation (zero IEEE-754 float math).
 */
export function parseMoneyCentsFromCsv(
  raw: string | null,
): { ok: true; cents: bigint } | { ok: false; message: string } {
  if (!raw) {
    return { ok: true, cents: 0n };
  }
  const cleaned = raw.replace(/[$,\s]/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    return { ok: false, message: `Invalid currency amount "${raw}"` };
  }
  const cents = parseDecimalScaled(cleaned, 2);
  if (cents < 0n) {
    return { ok: false, message: `Negative currency amount "${raw}" is not allowed` };
  }
  return { ok: true, cents };
}

function parseQtyValue(
  raw: string | null,
): { ok: true; qty: number } | { ok: false; message: string } {
  if (!raw) {
    return { ok: true, qty: 0 };
  }
  const cleaned = raw.replace(/[,\s]/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    return { ok: false, message: `Invalid quantity "${raw}"` };
  }
  const micro = parseDecimalScaled(cleaned, 4);
  if (micro < 0n) {
    return { ok: false, message: `Negative quantity "${raw}" is not allowed` };
  }
  return { ok: true, qty: Number(micro) / 10_000 };
}

/**
 * Zero-write CSV normalization, validation, and duplicate detection for
 * CUSTOMERS, VEHICLES, and PARTS.
 */
export function analyzeCsvDryRunRows(
  input: AnalyzeCsvDryRunInput,
): AnalyzeCsvDryRunOutput {
  const maxRows = input.maxRows ?? MAX_DRY_RUN_ROWS;
  const referenceYear = input.referenceYear ?? new Date().getUTCFullYear();
  const { headers, rows } = parseRfc4180Csv(input.csvText);
  const slicedRows = rows.slice(0, maxRows);

  const issues: CsvDryRunIssue[] = [];
  const duplicates: CsvDryRunDuplicate[] = [];
  const previewRows: CsvDryRunPreviewRow[] = [];

  if (rows.length > maxRows) {
    issues.push({
      row_number: maxRows + 1,
      severity: 'WARNING',
      code: 'ROW_LIMIT_TRUNCATED',
      field: 'csv_text',
      message: `CSV exceeded ${maxRows} rows; truncated preview to first ${maxRows} data rows`,
    });
  }

  let validRows = 0;
  let warningRows = 0;
  let errorRows = 0;
  let existingDbDuplicates = 0;
  let intraCsvDuplicates = 0;

  const existingEmailMap = new Map<string, string>();
  const existingPhoneMap = new Map<string, string>();
  for (const c of input.existingRecords?.customers ?? []) {
    if (c.email) existingEmailMap.set(c.email.trim().toLowerCase(), c.id);
    if (c.phone_e164) existingPhoneMap.set(c.phone_e164.trim(), c.id);
  }

  const existingVinMap = new Map<string, string>();
  const existingPlateMap = new Map<string, string>();
  for (const v of input.existingRecords?.vehicles ?? []) {
    if (v.vin) existingVinMap.set(normalizeVin(v.vin), v.id);
    if (v.license_plate) {
      existingPlateMap.set(v.license_plate.trim().toUpperCase(), v.id);
    }
  }

  const existingSkuMap = new Map<string, string>();
  for (const p of input.existingRecords?.parts ?? []) {
    if (p.sku) existingSkuMap.set(p.sku.trim().toUpperCase(), p.id);
  }

  const seenEmails = new Set<string>();
  const seenPhones = new Set<string>();
  const seenVins = new Set<string>();
  const seenPlates = new Set<string>();
  const seenSkus = new Set<string>();

  for (let idx = 0; idx < slicedRows.length; idx += 1) {
    const rowNumber = idx + 1;
    const lookup = buildRowLookup(slicedRows[idx]!);
    let hasError = false;
    let hasWarning = false;
    let isDuplicate = false;

    const addIssue = (
      severity: 'ERROR' | 'WARNING',
      code: string,
      field: string,
      message: string,
    ) => {
      issues.push({ row_number: rowNumber, severity, code, field, message });
      if (severity === 'ERROR') hasError = true;
      else hasWarning = true;
    };

    const addDuplicate = (
      matchSource: 'INTRA_CSV' | 'EXISTING_DB',
      field: string,
      matchKey: string,
      existingId: string | null,
    ) => {
      duplicates.push({
        row_number: rowNumber,
        match_source: matchSource,
        match_key: matchKey,
        field,
        existing_id: existingId,
      });
      isDuplicate = true;
      hasWarning = true;
      if (matchSource === 'EXISTING_DB') existingDbDuplicates += 1;
      else intraCsvDuplicates += 1;
    };

    let normalized: Record<string, unknown> = {};

    if (input.dataset === 'CUSTOMERS') {
      let firstName = pick(lookup, ['first_name', 'firstname', 'first']);
      let lastName = pick(lookup, ['last_name', 'lastname', 'last']);
      const fullName = pick(lookup, [
        'customer_name',
        'cust_name',
        'full_name',
        'name',
        'contact_name',
      ]);
      const companyName = pick(lookup, ['company_name', 'company', 'fleet_name', 'business_name']);

      if (!firstName && !lastName && fullName) {
        const parts = fullName.trim().split(/\s+/);
        firstName = parts[0] ?? null;
        lastName = parts.length > 1 ? parts.slice(1).join(' ') : '-';
      }

      if (!firstName && companyName) {
        firstName = companyName;
        lastName = lastName ?? '-';
      } else if (firstName && !lastName) {
        lastName = '-';
      }

      if (!firstName) {
        addIssue('ERROR', 'MISSING_NAME', 'first_name', 'Missing customer or company name');
      }

      const rawEmail = pick(lookup, ['email', 'email_address', 'primary_email']);
      const normalizedEmail = rawEmail ? rawEmail.trim().toLowerCase() : null;
      if (normalizedEmail && !EMAIL_REGEX.test(normalizedEmail)) {
        addIssue('ERROR', 'INVALID_EMAIL', 'email', `Malformed email "${rawEmail}"`);
      }

      const rawPhone = pick(lookup, [
        'phone_e164',
        'phone',
        'phone_number',
        'mobile_phone',
        'cell_phone',
        'primary_phone',
      ]);
      const phoneCheck = normalizeCsvPhoneE164(rawPhone);
      if (phoneCheck.invalid) {
        addIssue(
          'WARNING',
          'INVALID_PHONE',
          'phone',
          `Unparseable or short phone number "${rawPhone}"`,
        );
      }

      if (!normalizedEmail && !phoneCheck.e164) {
        addIssue(
          'ERROR',
          'MISSING_CONTACT',
          'phone',
          'At least one valid phone number or email address is required',
        );
      }

      if (normalizedEmail && EMAIL_REGEX.test(normalizedEmail)) {
        const existingId = existingEmailMap.get(normalizedEmail);
        if (existingId) {
          addDuplicate('EXISTING_DB', 'email', normalizedEmail, existingId);
        } else if (seenEmails.has(normalizedEmail)) {
          addDuplicate('INTRA_CSV', 'email', normalizedEmail, null);
        } else {
          seenEmails.add(normalizedEmail);
        }
      }

      if (phoneCheck.e164) {
        const existingId = existingPhoneMap.get(phoneCheck.e164);
        if (existingId) {
          addDuplicate('EXISTING_DB', 'phone_e164', phoneCheck.e164, existingId);
        } else if (seenPhones.has(phoneCheck.e164)) {
          addDuplicate('INTRA_CSV', 'phone_e164', phoneCheck.e164, null);
        } else {
          seenPhones.add(phoneCheck.e164);
        }
      }

      normalized = {
        first_name: firstName,
        last_name: lastName,
        company_name: companyName,
        email: normalizedEmail,
        phone_e164: phoneCheck.e164,
        customer_type: companyName ? 'FLEET' : 'RETAIL',
      };
    } else if (input.dataset === 'VEHICLES') {
      const rawVin = pick(lookup, ['vin', 'vin_number', 'vehicle_vin']);
      const normalizedVin = rawVin ? normalizeVin(rawVin) : null;
      const rawPlate = pick(lookup, ['license_plate', 'plate', 'plate_no', 'tag']);
      const normalizedPlate = rawPlate ? rawPlate.trim().toUpperCase() : null;
      const plateState = pick(lookup, ['plate_state', 'state', 'license_state']);
      const rawYear = pick(lookup, ['year', 'model_year', 'vehicle_year']);
      const make = pick(lookup, ['make', 'vehicle_make']);
      const model = pick(lookup, ['model', 'vehicle_model']);

      let parsedYear: number | null = null;
      if (rawYear) {
        if (!/^\d{4}$/.test(rawYear)) {
          addIssue('ERROR', 'INVALID_YEAR', 'year', `Invalid vehicle year "${rawYear}"`);
        } else {
          const y = Number.parseInt(rawYear, 10);
          if (y < 1900 || y > referenceYear + 2) {
            addIssue(
              'ERROR',
              'INVALID_YEAR',
              'year',
              `Vehicle year ${y} outside 1900..${referenceYear + 2}`,
            );
          } else {
            parsedYear = y;
          }
        }
      }

      let vinCheckValid: boolean | null = null;
      if (normalizedVin) {
        if (!VIN_FORMAT_REGEX.test(normalizedVin)) {
          addIssue(
            'ERROR',
            'INVALID_VIN_FORMAT',
            'vin',
            `VIN "${rawVin}" must be 17 valid characters (excluding I, O, Q)`,
          );
          vinCheckValid = false;
        } else if (!validateVinCheckDigit(normalizedVin)) {
          addIssue(
            'ERROR',
            'INVALID_VIN_CHECK_DIGIT',
            'vin',
            `VIN "${normalizedVin}" failed ISO 3779 position-9 check digit`,
          );
          vinCheckValid = false;
        } else {
          vinCheckValid = true;
        }
      }

      if (!normalizedVin && !(make && model)) {
        addIssue(
          'ERROR',
          'MISSING_VEHICLE_IDENTITY',
          'vin',
          'Provide either a 17-character VIN or both vehicle Make and Model',
        );
      }

      if (normalizedVin && VIN_FORMAT_REGEX.test(normalizedVin)) {
        const existingId = existingVinMap.get(normalizedVin);
        if (existingId) {
          addDuplicate('EXISTING_DB', 'vin', normalizedVin, existingId);
        } else if (seenVins.has(normalizedVin)) {
          addDuplicate('INTRA_CSV', 'vin', normalizedVin, null);
        } else {
          seenVins.add(normalizedVin);
        }
      } else if (normalizedPlate) {
        const existingId = existingPlateMap.get(normalizedPlate);
        if (existingId) {
          addDuplicate('EXISTING_DB', 'license_plate', normalizedPlate, existingId);
        } else if (seenPlates.has(normalizedPlate)) {
          addDuplicate('INTRA_CSV', 'license_plate', normalizedPlate, null);
        } else {
          seenPlates.add(normalizedPlate);
        }
      }

      normalized = {
        vin: normalizedVin,
        vin_check_digit_valid: vinCheckValid,
        license_plate: normalizedPlate,
        plate_state: plateState ? plateState.trim().toUpperCase() : null,
        year: parsedYear,
        make,
        model,
      };
    } else {
      // PARTS
      const rawSku = pick(lookup, ['sku', 'part_number', 'part_no', 'item_number', 'part_sku']);
      const normalizedSku = rawSku ? rawSku.trim().toUpperCase() : null;
      const description = pick(lookup, [
        'description',
        'part_name',
        'item_description',
        'name',
      ]);
      const brand = pick(lookup, ['brand', 'manufacturer', 'mfg']);
      const binLocation = pick(lookup, ['bin_location', 'bin', 'location', 'shelf']);
      const category = pick(lookup, ['category', 'part_category']);

      if (!normalizedSku) {
        addIssue('ERROR', 'MISSING_SKU', 'sku', 'Missing part SKU / part number');
      }
      if (!description) {
        addIssue('ERROR', 'MISSING_DESCRIPTION', 'description', 'Missing part description');
      }

      const qtyCheck = parseQtyValue(
        pick(lookup, ['qty_on_hand', 'on_hand', 'qty', 'quantity']),
      );
      if (!qtyCheck.ok) {
        addIssue('ERROR', 'NEGATIVE_QTY', 'qty_on_hand', qtyCheck.message);
      }

      const reorderCheck = parseQtyValue(pick(lookup, ['reorder_point', 'min_qty']));
      if (!reorderCheck.ok) {
        addIssue('ERROR', 'NEGATIVE_QTY', 'reorder_point', reorderCheck.message);
      }

      const costCheck = parseMoneyCentsFromCsv(
        pick(lookup, ['avg_cost', 'unit_cost', 'cost', 'wholesale', 'avg_cost_dollars']),
      );
      if (!costCheck.ok) {
        addIssue('ERROR', 'NEGATIVE_PRICE', 'unit_cost', costCheck.message);
      }

      const retailCheck = parseMoneyCentsFromCsv(
        pick(lookup, ['default_retail', 'retail_price', 'unit_price', 'retail', 'price']),
      );
      if (!retailCheck.ok) {
        addIssue('ERROR', 'NEGATIVE_PRICE', 'default_retail', retailCheck.message);
      }

      if (
        costCheck.ok &&
        retailCheck.ok &&
        retailCheck.cents > 0n &&
        retailCheck.cents < costCheck.cents
      ) {
        addIssue(
          'WARNING',
          'BELOW_COST_RETAIL',
          'default_retail',
          'Default retail price is lower than unit cost',
        );
      }

      if (normalizedSku) {
        const existingId = existingSkuMap.get(normalizedSku);
        if (existingId) {
          addDuplicate('EXISTING_DB', 'sku', normalizedSku, existingId);
        } else if (seenSkus.has(normalizedSku)) {
          addDuplicate('INTRA_CSV', 'sku', normalizedSku, null);
        } else {
          seenSkus.add(normalizedSku);
        }
      }

      normalized = {
        sku: normalizedSku,
        description,
        brand,
        bin_location: binLocation,
        category: category ? category.toUpperCase() : 'PART',
        qty_on_hand: qtyCheck.ok ? qtyCheck.qty : 0,
        reorder_point: reorderCheck.ok ? reorderCheck.qty : 0,
        unit_cost_cents: costCheck.ok ? Number(costCheck.cents) : 0,
        default_retail_cents: retailCheck.ok ? Number(retailCheck.cents) : 0,
      };
    }

    let rowStatus: 'VALID' | 'WARNING' | 'ERROR' = 'VALID';
    if (hasError) {
      rowStatus = 'ERROR';
      errorRows += 1;
    } else if (hasWarning) {
      rowStatus = 'WARNING';
      warningRows += 1;
    } else {
      validRows += 1;
    }

    previewRows.push({
      row_number: rowNumber,
      status: rowStatus,
      is_duplicate: isDuplicate,
      normalized,
    });
  }

  return {
    dry_run: true,
    dataset: input.dataset,
    detected_headers: headers,
    total_rows: slicedRows.length,
    valid_rows: validRows,
    warning_rows: warningRows,
    error_rows: errorRows,
    duplicate_count: duplicates.length,
    existing_db_duplicates: existingDbDuplicates,
    intra_csv_duplicates: intraCsvDuplicates,
    issues,
    duplicates,
    preview_rows: previewRows,
  };
}
