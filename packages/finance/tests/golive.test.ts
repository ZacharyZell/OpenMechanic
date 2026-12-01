import { describe, expect, it } from 'vitest';
import {
  FinanceMathError,
  analyzeCsvDryRunRows,
  computeGoLiveReadinessScore,
  parseMoneyCentsFromCsv,
} from '../src/index.js';

describe('V1.24 Go-Live Readiness Scoring & Zero-Write CSV Dry-Run Analyzer', () => {
  it('computes deterministic readiness scores for READY, WARNINGS, BLOCKED, empty, and invalid weights', () => {
    expect(computeGoLiveReadinessScore([])).toEqual({
      scorePct: 0,
      overallStatus: 'BLOCKED',
      passCount: 0,
      warningCount: 0,
      blockingCount: 0,
    });

    expect(
      computeGoLiveReadinessScore([
        { key: 'db', status: 'PASS', blocking: true, weight: 20 },
        { key: 'rls', status: 'PASS', blocking: true, weight: 20 },
      ]),
    ).toEqual({
      scorePct: 100,
      overallStatus: 'READY',
      passCount: 2,
      warningCount: 0,
      blockingCount: 0,
    });

    expect(
      computeGoLiveReadinessScore([
        { key: 'db', status: 'PASS', blocking: true, weight: 20 },
        { key: 'drill', status: 'WARN', blocking: false, weight: 20 },
      ]),
    ).toEqual({
      scorePct: 75,
      overallStatus: 'WARNINGS',
      passCount: 1,
      warningCount: 1,
      blockingCount: 0,
    });

    expect(
      computeGoLiveReadinessScore([
        { key: 'db', status: 'PASS', blocking: true, weight: 20 },
        { key: 'tax', status: 'FAIL', blocking: true, weight: 20 },
      ]),
    ).toEqual({
      scorePct: 50,
      overallStatus: 'BLOCKED',
      passCount: 1,
      warningCount: 0,
      blockingCount: 1,
    });

    expect(() =>
      computeGoLiveReadinessScore([{ key: 'bad', status: 'PASS', blocking: false, weight: -1 }]),
    ).toThrow(FinanceMathError);
  });

  it('analyzes CUSTOMERS CSV with BOM, quoted commas, E.164 normalization, and EXISTING_DB vs INTRA_CSV duplicates', () => {
    const csv = `\uFEFFCustomer Name,Phone Number,Email Address\r\n"Rivera, Alex",(415) 555-0101,alex@example.com\r\nJordan Lee,4155550101,bad-email\r\n,123,\r\nTaylor Brooks,707-555-0144,elena@example.com`;
    const res = analyzeCsvDryRunRows({
      dataset: 'CUSTOMERS',
      csvText: csv,
      existingRecords: {
        customers: [
          {
            id: '01933c9e-1111-7000-8000-000000000010',
            email: 'elena@example.com',
            phone_e164: '+14155550199',
          },
        ],
      },
    });

    expect(res.dry_run).toBe(true);
    expect(res.total_rows).toBe(4);
    expect(res.valid_rows).toBe(1);
    expect(res.warning_rows).toBe(1); // Taylor Brooks duplicate against EXISTING_DB
    expect(res.error_rows).toBe(2); // Jordan Lee bad-email + row 3 missing name & contact
    expect(res.intra_csv_duplicates).toBe(1);
    expect(res.existing_db_duplicates).toBe(1);
    expect(res.duplicates.map((d) => d.match_source)).toEqual(['INTRA_CSV', 'EXISTING_DB']);
    expect(res.preview_rows[0]?.normalized).toMatchObject({
      phone_e164: '+14155550101',
      email: 'alex@example.com',
    });
  });

  it('analyzes VEHICLES CSV enforcing ISO 3779 VIN check digits and plate/VIN duplicates', () => {
    const csv = [
      'VIN,Year,Make,Model,License Plate',
      '1HGCM82633A004352,2019,Honda,Accord,8XYZ123', // valid check digit + existing DB dup
      '1HGCM82630A004352,2019,Honda,Accord,9BAD999', // invalid check digit
      'BAD-VIN-IOQ,2021,Ford,F-150,7ABC111', // invalid format
      ',2022,Subaru,Outback,9SUB101', // fallback YMM + plate
      ',2022,Subaru,Outback,9SUB101', // intra-CSV plate dup
    ].join('\n');

    const res = analyzeCsvDryRunRows({
      dataset: 'VEHICLES',
      csvText: csv,
      existingRecords: {
        vehicles: [
          {
            id: '01933c9e-2222-7000-8000-000000000020',
            vin: '1HGCM82633A004352',
            license_plate: '8XYZ123',
          },
        ],
      },
    });

    expect(res.total_rows).toBe(5);
    expect(res.valid_rows).toBe(1); // row 4 valid
    expect(res.warning_rows).toBe(2); // row 1 existing DB dup, row 5 intra-CSV plate dup
    expect(res.error_rows).toBe(2);
    expect(res.issues.map((i) => i.code)).toContain('INVALID_VIN_CHECK_DIGIT');
    expect(res.issues.map((i) => i.code)).toContain('INVALID_VIN_FORMAT');
    expect(res.existing_db_duplicates).toBe(1);
    expect(res.intra_csv_duplicates).toBe(1);
  });

  it('analyzes PARTS CSV using exact BigInt dollar parsing without IEEE-754 float drift', () => {
    expect(parseMoneyCentsFromCsv('$1,250.99')).toEqual({ ok: true, cents: 125_099n });
    expect(parseMoneyCentsFromCsv('-5.00').ok).toBe(false);

    const csv = [
      'Part Number,Part Name,Brand,Bin,Qty On Hand,Unit Cost,Retail Price',
      'acd-18a2802,Coated Brake Rotor,ACDelco,B-104,4,"$54.00","$112.00"',
      'LOW-MARGIN-1,Shop Clamp,Generic,Z-1,2,"$20.00","$15.00"',
      'BAD-QTY,Broken Row,Generic,Z-2,-3,"$10.00","$20.00"',
    ].join('\n');

    const res = analyzeCsvDryRunRows({
      dataset: 'PARTS',
      csvText: csv,
      existingRecords: {
        parts: [{ id: '01933c9e-3333-7000-8000-000000000030', sku: 'ACD-18A2802' }],
      },
    });

    expect(res.total_rows).toBe(3);
    expect(res.existing_db_duplicates).toBe(1);
    expect(res.warning_rows).toBe(2); // row 1 existing DB dup, row 2 BELOW_COST_RETAIL
    expect(res.error_rows).toBe(1); // row 3 NEGATIVE_QTY
    expect(res.issues.map((i) => i.code)).toContain('BELOW_COST_RETAIL');
    expect(res.issues.map((i) => i.code)).toContain('NEGATIVE_QTY');
    expect(res.preview_rows[0]?.normalized).toMatchObject({
      sku: 'ACD-18A2802',
      unit_cost_cents: 5400,
      default_retail_cents: 11200,
    });
  });
});
