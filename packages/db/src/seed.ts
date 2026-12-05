import { createHash, scryptSync } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { Pool, PoolClient } from 'pg';
import { NHTSA_ODI_TSB_SAMPLES } from './data/nhtsa-tsb-sample.js';
import { US_MAINTENANCE_SCHEDULES } from './data/maintenance-schedules.js';
import { US_VEHICLE_SERVICE_SPECS_ALL } from './data/us-vehicle-specs.js';
import { BUILT_IN_WIRING_DIAGRAMS } from './data/repair-wiring-diagrams.js';
import { BUILT_IN_REPAIR_PROCEDURES } from './data/repair-procedures.js';
import { BUILT_IN_DTC_TREES } from './data/dtc-diagnostic-trees.js';

export interface SeedResult {
  orgAId: string;
  orgBId: string;
  shopAId: string;
  shopBId: string;
  advisorAId: string;
  techAId: string;
  advisorBId: string;
  multiShopOwnerId: string;
  customerAId: string;
  customerBId: string;
  vehicleAId: string;
  vehicleBId: string;
  vendorAId: string;
  vendorBId: string;
  fiftyLineRoId: string;
  shopARoIds: string[];
  shopBRoId: string;
  shopARevisionId: string;
  shopBRevisionId: string;
  rawApprovalTokenA: string;
  rawApprovalTokenB: string;
}

const LANE_STATUSES = [
  'INTAKE',
  'INSPECTION',
  'AWAITING_AUTH',
  'WAITING_PARTS',
  'IN_BAY',
  'QC_ROAD_TEST',
  'READY_PICKUP',
  'INVOICED',
  'CLOSED',
] as const;

/**
 * Seeds two isolated tenant organizations/shops:
 * - Shop A (`CA_BAR`): 100 Repair Orders across workflow lanes + 1 RO with 50 line items
 * - Shop B (`NY_82`): Independent shop with its own customers, vehicles, vendors, and RO
 * Runs as the table-owner/migrator pool before application RLS tests execute as `om_app`.
 */
export async function seedTwoShops(pool: Pool): Promise<SeedResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // System roles
    const roleCodes = ['OWNER', 'MANAGER', 'SERVICE_ADVISOR', 'PARTS_MANAGER', 'TECH', 'BOOKKEEPER'] as const;
    const roleIds = new Map<string, string>();
    for (const code of roleCodes) {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM roles WHERE shop_id IS NULL AND code = $1',
        [code],
      );
      if (existing.rows[0]) {
        roleIds.set(code, existing.rows[0].id);
      } else {
        const inserted = await client.query<{ id: string }>(
          'INSERT INTO roles (shop_id, code, permissions_jsonb) VALUES (NULL, $1, $2::jsonb) RETURNING id',
          [code, JSON.stringify([`${code.toLowerCase()}:*`])],
        );
        roleIds.set(code, inserted.rows[0]!.id);
      }
    }

    // Organizations
    const orgA = (
      await client.query<{ id: string }>(
        `INSERT INTO organizations (name, slug, billing_tier)
         VALUES ('Genuine Motors', 'genuine-motors', 'SELF_HOSTED') RETURNING id`,
      )
    ).rows[0]!.id;

    const orgB = (
      await client.query<{ id: string }>(
        `INSERT INTO organizations (name, slug, billing_tier)
         VALUES ('Empire State Wrench LLC', 'empire-state-wrench', 'CLOUD_PRO') RETURNING id`,
      )
    ).rows[0]!.id;

    // Shops
    const shopA = (
      await client.query<{ id: string }>(
        `INSERT INTO shops (
           organization_id, name, phone, address, state_code, compliance_profile,
           state_reg_label, state_reg_number, epa_number, warranty_terms_text,
           shop_supplies_disclosure_text, timezone, next_ro_number, next_invoice_number
         ) VALUES (
           $1, 'Genuine Motors', '+14153820368', '68 Hamilton Dr, Suite H, Novato, CA 94949',
           'CA', 'CA_BAR', 'BAR ARD #', 'ARD-00294812', 'CAL000492811',
           '24 months / 24,000 miles parts & labor warranty — ACDelco Repair Center & ASE Certified Technicians.',
           'Itemized shop consumables only per 16 CCR 3356.',
           'America/Los_Angeles', 1102, 1001
         ) RETURNING id`,
        [orgA],
      )
    ).rows[0]!.id;

    const shopB = (
      await client.query<{ id: string }>(
        `INSERT INTO shops (
           organization_id, name, phone, address, state_code, compliance_profile,
           state_reg_label, state_reg_number, epa_number, warranty_terms_text,
           shop_supplies_disclosure_text, timezone, next_ro_number, next_invoice_number
         ) VALUES (
           $1, 'Hudson Valley Motors', '+19145550200', '88 Main St, White Plains, NY 10601',
           'NY', 'NY_82', 'NY DMV Facility #', '7129402', 'NYD982716251',
           '12 months / 12,000 miles limited repair warranty.',
           'Shop supplies billed at 5% of labor up to $35.00.',
           'America/New_York', 2002, 2001
         ) RETURNING id`,
        [orgB],
      )
    ).rows[0]!.id;

    // Users
    const advisorA = (
      await client.query<{ id: string }>(
        `INSERT INTO users (organization_id, shop_id, email, password_hash, full_name, hourly_base_rate_cents, flat_rate_cents)
         VALUES ($1, $2, 'advisor@shopa.local', '$argon2id$v=19$m=65536,t=3,p=4$dummyhashA', 'Alex Rivera', 3500, 0)
         RETURNING id`,
        [orgA, shopA],
      )
    ).rows[0]!.id;

    const techA = (
      await client.query<{ id: string }>(
        `INSERT INTO users (organization_id, shop_id, email, password_hash, full_name, hourly_base_rate_cents, flat_rate_cents)
         VALUES ($1, $2, 'tech@shopa.local', '$argon2id$v=19$m=65536,t=3,p=4$dummyhashTechA', 'Casey Chen', 2800, 4800)
         RETURNING id`,
        [orgA, shopA],
      )
    ).rows[0]!.id;

    const advisorB = (
      await client.query<{ id: string }>(
        `INSERT INTO users (organization_id, shop_id, email, password_hash, full_name, hourly_base_rate_cents, flat_rate_cents)
         VALUES ($1, $2, 'advisor@shopb.local', '$argon2id$v=19$m=65536,t=3,p=4$dummyhashB', 'Morgan Patel', 3600, 0)
         RETURNING id`,
        [orgB, shopB],
      )
    ).rows[0]!.id;

    const multiShopOwner = (
      await client.query<{ id: string }>(
        `INSERT INTO users (organization_id, shop_id, email, password_hash, full_name, hourly_base_rate_cents, flat_rate_cents)
         VALUES ($1, $2, 'owner@multishop.local', '$argon2id$v=19$m=65536,t=3,p=4$dummyhashOwner', 'Jordan Taylor', 0, 0)
         RETURNING id`,
        [orgA, shopA],
      )
    ).rows[0]!.id;

    await client.query(
      `INSERT INTO user_shop_roles (shop_id, user_id, role_id) VALUES
       ($1, $2, $3),
       ($1, $4, $5),
       ($6, $7, $3),
       ($1, $8, $9),
       ($6, $8, $9)`,
      [
        shopA,
        advisorA,
        roleIds.get('SERVICE_ADVISOR'),
        techA,
        roleIds.get('TECH'),
        shopB,
        advisorB,
        multiShopOwner,
        roleIds.get('OWNER'),
      ],
    );

    // Tax Profiles
    await client.query(
      `INSERT INTO tax_jurisdiction_profiles (
         shop_id, name, parts_taxable, repair_labor_taxable, diag_labor_taxable,
         sublet_taxable, shop_supply_taxable, hazmat_taxable, core_taxable,
         refund_tax_on_core_return, tax_calculation_mode, combined_rate_ppm, components_jsonb, is_default
       ) VALUES (
         $1, 'Novato CA (Marin County) 9.25%', true, false, false, false, false, false, true, true,
         'BUCKET_HALF_UP', 92500,
         '[{"name":"CA State","ratePpm":60000},{"name":"Marin County / Novato District","ratePpm":32500}]'::jsonb,
         true
       ), (
         $2, 'Westchester NY 8.375%', true, true, true, true, true, true, true, true,
         'BUCKET_HALF_UP', 83750,
         '[{"name":"NY State","ratePpm":40000},{"name":"Westchester County","ratePpm":43750}]'::jsonb,
         true
       )`,
      [shopA, shopB],
    );

    // Matrices
    const laborMatrixA = (
      await client.query<{ id: string }>(
        `INSERT INTO labor_matrices (shop_id, name, base_rate_cents, mode, tiers_jsonb, is_default)
         VALUES ($1, 'Standard CA Retail', 18500, 'FLAT', '[]'::jsonb, true) RETURNING id`,
        [shopA],
      )
    ).rows[0]!.id;

    const partsMatrixA = (
      await client.query<{ id: string }>(
        `INSERT INTO parts_matrices (shop_id, name, mode, min_gp_floor_bps, tiers_jsonb, is_default)
         VALUES (
           $1, 'Standard Graduated Parts', 'COMPOUND_GRADUATED', 4000,
           '[{"minCostCents":0,"maxCostCents":5000,"multiplierBps":22000},{"minCostCents":5000,"maxCostCents":50000,"multiplierBps":16500}]'::jsonb,
           true
         ) RETURNING id`,
        [shopA],
      )
    ).rows[0]!.id;

    await client.query(
      `INSERT INTO labor_matrices (shop_id, name, base_rate_cents, mode, tiers_jsonb, is_default)
       VALUES ($1, 'NY Standard Retail', 17500, 'FLAT', '[]'::jsonb, true)`,
      [shopB],
    );
    await client.query(
      `INSERT INTO parts_matrices (shop_id, name, mode, min_gp_floor_bps, tiers_jsonb, is_default)
       VALUES ($1, 'NY Standard Multiplier', 'MULTIPLIER', 3500, '[{"minCostCents":0,"maxCostCents":1000000,"multiplierBps":18000}]'::jsonb, true)`,
      [shopB],
    );

    // Vendors & provider accounts
    const vendorA = (
      await client.query<{ id: string }>(
        `INSERT INTO vendors (shop_id, name, account_number, adapter_type, payment_terms)
         VALUES ($1, 'ACDelco / Bay Area GM Parts', 'ACD-94949', 'MANUAL', 'Net 30') RETURNING id`,
        [shopA],
      )
    ).rows[0]!.id;

    await client.query(
      `INSERT INTO vendors (shop_id, name, account_number, adapter_type, payment_terms) VALUES
       ($1, 'NAPA Auto Parts — Novato', 'NAPA-94949', 'MANUAL', 'Net 30'),
       ($1, 'O''Reilly First Call — Novato', 'ORL-94949', 'MANUAL', 'Net 30'),
       ($1, 'Worldpac Bay Area', 'WP-94949', 'MANUAL', 'Net 30')`,
      [shopA],
    );

    // Shop A (Genuine Motors) Inventory & Canned Jobs
    await client.query(
      `INSERT INTO inventory_items (
         shop_id, sku, brand, description, bin_location, qty_on_hand, reorder_point,
         avg_cost_cents, default_retail_cents, default_core_cents
       ) VALUES
       ($1, 'ACD-17D1363CH', 'ACDelco Gold', 'Ceramic Front Brake Pad Set', 'B-102', '6.0000', '2.0000', 4600, 9800, 0),
       ($1, 'ACD-18A2802', 'ACDelco Gold', 'Coated Front Brake Rotor', 'B-104', '8.0000', '2.0000', 5400, 11200, 0),
       ($1, 'ACD-PF63', 'ACDelco', 'GM Duraguard Spin-On Oil Filter', 'A-012', '24.0000', '6.0000', 650, 1595, 0),
       ($1, 'MOB-5W30-DEX', 'Mobil 1', '5W-30 Full Synthetic dexos1 (qt)', 'OIL-1', '96.0000', '24.0000', 625, 1395, 0),
       ($1, 'ACD-48AGM', 'ACDelco Gold', 'Group 48 AGM Automotive Battery', 'BAT-03', '3.0000', '1.0000', 14800, 26900, 2200)`,
      [shopA],
    );

    const cjSpecs = [
      {
        code: 'OIL-SYN',
        title: 'Full Synthetic Oil Service & 27-Pt Safety DVI',
        category: 'MAINTENANCE',
        customerDescription: 'Full synthetic dexos1 oil & filter replacement plus 27-point digital inspection.',
        defaultHours: '0.60',
        lines: [
          { type: 'PART', desc: 'ACDelco Oil Filter & Drain Plug Gasket', qty: '1.0000', hrs: '0.00', cost: 750, price: 1850 },
          { type: 'PART', desc: 'Full Synthetic Motor Oil (6 qt)', qty: '6.0000', hrs: '0.00', cost: 625, price: 1395 },
          { type: 'REPAIR_LABOR', desc: 'Oil, Filter & 27-Pt Inspection Labor', qty: '1.0000', hrs: '0.60', cost: 0, price: 18500 },
        ],
      },
      {
        code: 'DIAG-CHK',
        title: 'Advanced Computer & Electrical Diagnostic (L1)',
        category: 'DIAGNOSTICS',
        customerDescription: 'Oscilloscope, CAN-bus, and module scan pinout testing for electrical/drivability faults.',
        defaultHours: '1.50',
        lines: [
          { type: 'DIAGNOSTIC_LABOR', desc: 'Advanced Computer / Electrical Troubleshooting', qty: '1.0000', hrs: '1.50', cost: 0, price: 19500 },
        ],
      },
      {
        code: 'BRK-FRT',
        title: 'ACDelco Gold Front Brake Pads & Rotors',
        category: 'BRAKES',
        customerDescription: 'Replace front ceramic pads and coated rotors, clean/lube caliper slides, torque wheels.',
        defaultHours: '1.80',
        lines: [
          { type: 'PART', desc: 'ACDelco Gold Ceramic Front Brake Pad Set', qty: '1.0000', hrs: '0.00', cost: 4600, price: 9800 },
          { type: 'PART', desc: 'ACDelco Gold Coated Front Brake Rotors', qty: '2.0000', hrs: '0.00', cost: 5400, price: 11200 },
          { type: 'REPAIR_LABOR', desc: 'Front Brake Pad & Rotor Service', qty: '1.0000', hrs: '1.80', cost: 0, price: 18500 },
        ],
      },
      {
        code: 'GM-SMOG-PRE',
        title: 'CA Smog Check & Emissions Pre-Inspection',
        category: 'EMISSIONS',
        customerDescription: 'OBD-II readiness monitor verification, EVAP & visual emissions inspection.',
        defaultHours: '0.80',
        lines: [
          { type: 'DIAGNOSTIC_LABOR', desc: 'CA Smog Readiness & Visual Inspection', qty: '1.0000', hrs: '0.80', cost: 0, price: 18500 },
        ],
      },
      {
        code: 'GM-AC-EVAC',
        title: 'A/C Evacuate, Recharge & Dye Leak Check',
        category: 'HVAC',
        customerDescription: 'Recover refrigerant, pull vacuum leak test, recharge to OEM spec with UV dye.',
        defaultHours: '1.40',
        lines: [
          { type: 'PART', desc: 'R-134a / UV Dye Refrigerant Charge', qty: '1.0000', hrs: '0.00', cost: 2800, price: 6500 },
          { type: 'REPAIR_LABOR', desc: 'A/C System Evacuate, Recharge & Performance Test', qty: '1.0000', hrs: '1.40', cost: 0, price: 18500 },
        ],
      },
    ];

    for (const cj of cjSpecs) {
      const cjRes = await client.query<{ id: string }>(
        `INSERT INTO canned_jobs (shop_id, code, title, category, customer_description, default_hours)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [shopA, cj.code, cj.title, cj.category, cj.customerDescription, cj.defaultHours],
      );
      const cjId = cjRes.rows[0]!.id;
      for (let idx = 0; idx < cj.lines.length; idx++) {
        const line = cj.lines[idx]!;
        await client.query(
          `INSERT INTO canned_job_lines (
             shop_id, canned_job_id, line_type, description, qty, billed_hours, unit_cost_cents, unit_price_cents, sort_order
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [shopA, cjId, line.type, line.desc, line.qty, line.hrs, line.cost, line.price, idx + 1],
        );
      }
    }

    const vendorB = (
      await client.query<{ id: string }>(
        `INSERT INTO vendors (shop_id, name, account_number, adapter_type, payment_terms)
         VALUES ($1, 'NAPA White Plains', 'NP-4421', 'MANUAL', 'Net 30') RETURNING id`,
        [shopB],
      )
    ).rows[0]!.id;

    await client.query(
      `INSERT INTO shop_provider_accounts (shop_id, provider, provider_account_id)
       VALUES ($1, 'STRIPE', 'acct_shop_a_001'), ($2, 'STRIPE', 'acct_shop_b_002')`,
      [shopA, shopB],
    );

    // Customers & Vehicles
    const customerA = (
      await client.query<{ id: string }>(
        `INSERT INTO customers (
           shop_id, customer_type, first_name, last_name, phone_e164, email,
           sms_opt_in, default_labor_matrix_id, default_parts_matrix_id
         ) VALUES (
           $1, 'RETAIL', 'Elena', 'Vance', '+14155550199', 'elena@example.com', true, $2, $3
         ) RETURNING id`,
        [shopA, laborMatrixA, partsMatrixA],
      )
    ).rows[0]!.id;

    const customerB = (
      await client.query<{ id: string }>(
        `INSERT INTO customers (
           shop_id, customer_type, first_name, last_name, phone_e164, email, sms_opt_in
         ) VALUES (
           $1, 'RETAIL', 'Marcus', 'Sterling', '+19145550188', 'marcus@example.com', true
         ) RETURNING id`,
        [shopB],
      )
    ).rows[0]!.id;

    const vehicleA = (
      await client.query<{ id: string }>(
        `INSERT INTO vehicles (
           shop_id, customer_id, vin, vin_check_digit_valid, license_plate, plate_state,
           year, make, model, trim, engine, odometer_last, odometer_unit
         ) VALUES (
           $1, $2, '1HGCM82633A004352', true, '8XYZ123', 'CA',
           2019, 'Honda', 'Accord', 'EX-L', '1.5L Turbo I4', 64250, 'MI'
         ) RETURNING id`,
        [shopA, customerA],
      )
    ).rows[0]!.id;

    const vehicleB = (
      await client.query<{ id: string }>(
        `INSERT INTO vehicles (
           shop_id, customer_id, vin, vin_check_digit_valid, license_plate, plate_state,
           year, make, model, trim, engine, odometer_last, odometer_unit
         ) VALUES (
           $1, $2, '1FTFW1ET5DFC10312', true, 'NYK4482', 'NY',
           2020, 'Ford', 'F-150', 'XLT', '3.5L EcoBoost V6', 51800, 'MI'
         ) RETURNING id`,
        [shopB, customerB],
      )
    ).rows[0]!.id;

    // 100 Repair Orders in Shop A across workflow lanes
    const shopARoIds: string[] = [];
    for (let i = 0; i < 100; i++) {
      const laneStatus = LANE_STATUSES[i % LANE_STATUSES.length]!;
      const roNumber = 1001 + i;
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO repair_orders (
           shop_id, ro_number, customer_id, vehicle_id, advisor_user_id, lead_tech_user_id,
           bay_label, lane_status, odometer_in, customer_concern, promised_ceiling_cents
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
         ) RETURNING id`,
        [
          shopA,
          roNumber,
          customerA,
          vehicleA,
          advisorA,
          techA,
          `Bay ${(i % 6) + 1}`,
          laneStatus,
          64250 + i * 5,
          `Routine service and inspection #${roNumber}`,
          125000,
        ],
      );
      shopARoIds.push(inserted.rows[0]!.id);
    }

    // Populate the 50-line-item RO (first Shop A RO) across 5 jobs x 10 lines
    const fiftyLineRoId = shopARoIds[0]!;
    for (let j = 0; j < 5; j++) {
      const jobId = (
        await client.query<{ id: string }>(
          `INSERT INTO jobs (shop_id, ro_id, title, customer_description, tech_user_id, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [
            shopA,
            fiftyLineRoId,
            `Job ${j + 1}: Brake & Suspension Overhaul`,
            'Detailed inspection and replacement of worn components',
            techA,
            j + 1,
          ],
        )
      ).rows[0]!.id;

      for (let l = 0; l < 10; l++) {
        const sortOrder = j * 10 + l + 1;
        const isLabor = l % 2 === 1;
        await client.query(
          `INSERT INTO line_items (
             shop_id, ro_id, job_id, line_type, part_condition, description, sku,
             qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
             line_subtotal_cents, is_taxable, tax_category, labor_rate_cents, sort_order
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11, $12,
             $13, $14, $15, $16, $17
           )`,
          [
            shopA,
            fiftyLineRoId,
            jobId,
            isLabor ? 'REPAIR_LABOR' : 'PART',
            isLabor ? 'NONE' : 'OEM',
            isLabor ? `Labor operation #${sortOrder}` : `OEM Replacement Part #${sortOrder}`,
            isLabor ? null : `SKU-A-${String(sortOrder).padStart(3, '0')}`,
            isLabor ? '1.0000' : '1.0000',
            isLabor ? '1.20' : '0.00',
            isLabor ? '1.20' : '0.00',
            isLabor ? 0 : 4500,
            isLabor ? 18500 : 8900,
            isLabor ? 22200 : 8900,
            !isLabor,
            isLabor ? 'LABOR' : 'PARTS',
            isLabor ? 18500 : 0,
            sortOrder,
          ],
        );
      }
    }

    // Populate background jobs & line items on other Shop A ROs so line_items selectivity reflects production
    for (let r = 1; r <= 40; r++) {
      const otherRoId = shopARoIds[r]!;
      const otherJobId = (
        await client.query<{ id: string }>(
          `INSERT INTO jobs (shop_id, ro_id, title, tech_user_id, sort_order)
           VALUES ($1, $2, $3, $4, 1) RETURNING id`,
          [shopA, otherRoId, `Routine Maintenance #${r}`, techA],
        )
      ).rows[0]!.id;

      for (let k = 1; k <= 4; k++) {
        const isLabor = k % 2 === 0;
        await client.query(
          `INSERT INTO line_items (
             shop_id, ro_id, job_id, line_type, part_condition, description, sku,
             qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
             line_subtotal_cents, is_taxable, tax_category, labor_rate_cents, sort_order
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             '1.0000', $8, $8, $9, $10,
             $11, $12, $13, $14, $15
           )`,
          [
            shopA,
            otherRoId,
            otherJobId,
            isLabor ? 'REPAIR_LABOR' : 'PART',
            isLabor ? 'NONE' : 'OEM',
            isLabor ? `Maintenance Labor #${k}` : `Maintenance Part #${k}`,
            isLabor ? null : `MNT-${r}-${k}`,
            isLabor ? '0.50' : '0.00',
            isLabor ? 0 : 1200,
            isLabor ? 18500 : 2800,
            isLabor ? 9250 : 2800,
            !isLabor,
            isLabor ? 'LABOR' : 'PARTS',
            isLabor ? 18500 : 0,
            k,
          ],
        );
      }
    }

    // Revision & approval token for Shop A
    const revSnapshotA = { roNumber: 1001, items: 50, complianceProfile: 'CA_BAR' };
    const revHashA = createHash('sha256').update(JSON.stringify(revSnapshotA)).digest('hex');
    const shopARevisionId = (
      await client.query<{ id: string }>(
        `INSERT INTO ro_revisions (
           shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
           authorized_ceiling_cents, parts_subtotal_cents, labor_subtotal_cents, grand_total_cents, created_by_user_id
         ) VALUES (
           $1, $2, 1, 'INITIAL_ESTIMATE', 'DRAFT', $3::jsonb, $4,
           777500, 222500, 555000, 777500, $5
         ) RETURNING id`,
        [shopA, fiftyLineRoId, JSON.stringify(revSnapshotA), revHashA, advisorA],
      )
    ).rows[0]!.id;

    const rawApprovalTokenA = 'shopA_valid_portal_token_256bit_entropy_seed_value';
    const tokenHashA = createHash('sha256').update(rawApprovalTokenA).digest();
    await client.query(
      `INSERT INTO approval_tokens (shop_id, ro_id, ro_revision_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '7 days')`,
      [shopA, fiftyLineRoId, shopARevisionId, tokenHashA],
    );

    // Seed an active 27-point DVI on RO #1001 for Genuine Motors Bay & Customer Portal previews
    const inspectionAId = (
      await client.query<{ id: string }>(
        `INSERT INTO inspections (shop_id, ro_id, vehicle_id, tech_user_id, template_name, mode, status, tech_summary)
         VALUES ($1, $2, $3, $4, 'Genuine Motors 27-Point Safety & Electrical DVI', 'FULL_DVI', 'SUBMITTED', 'Front pads measured at 2mm inner; battery & charging voltage strong at 14.2V.')
         RETURNING id`,
        [shopA, fiftyLineRoId, vehicleA, techA],
      )
    ).rows[0]!.id;

    await client.query(
      `INSERT INTO inspection_items (
         shop_id, inspection_id, category, label, sort_order, condition, measurement_text, tech_note, advisor_note
       ) VALUES
       ($1, $2, 'Brakes & Tires', 'Front Brake Pads & Coated Rotors', 1, 'URGENT', '2mm LF / 2mm RF', 'Inner pads at 2mm wear sensor with heavy rotor lip.', 'Recommend ACDelco Gold ceramic pads & coated rotors.'),
       ($1, $2, 'HVAC & Cabin', 'Cabin & Engine Air Filters', 2, 'MONITOR', 'Dust / Leaf Debris', 'Light restriction on cabin pleats; replace before summer.', 'Optional maintenance item during current service.'),
       ($1, $2, 'Battery & Electrical', '12V Battery Load & Alternator Ripple Test', 3, 'PASS', '640 CCA / 14.2V', 'Battery state-of-health 96%, ripple < 25mV.', 'Passed ACDelco electrical system check.'),
       ($1, $2, 'Underhood Fluids', 'Cooling System, Belts & Hoses', 4, 'PASS', '-34°F / Clean', 'Coolant clean, serpentine belt free of cracks.', 'No leaks observed.')`,
      [shopA, inspectionAId],
    );

    // Shop B RO, Job, Line Item, Revision & Token
    const shopBRoId = (
      await client.query<{ id: string }>(
        `INSERT INTO repair_orders (
           shop_id, ro_number, customer_id, vehicle_id, advisor_user_id,
           bay_label, lane_status, odometer_in, customer_concern, promised_ceiling_cents
         ) VALUES (
           $1, 2001, $2, $3, $4, 'Bay 1', 'AWAITING_AUTH', 51800, 'Front brake noise', 65000
         ) RETURNING id`,
        [shopB, customerB, vehicleB, advisorB],
      )
    ).rows[0]!.id;

    const shopBJobId = (
      await client.query<{ id: string }>(
        `INSERT INTO jobs (shop_id, ro_id, title, sort_order)
         VALUES ($1, $2, 'Front Brake Pad & Rotor Service', 1) RETURNING id`,
        [shopB, shopBRoId],
      )
    ).rows[0]!.id;

    await client.query(
      `INSERT INTO line_items (
         shop_id, ro_id, job_id, line_type, part_condition, description, sku,
         qty, unit_cost_cents, unit_price_cents, line_subtotal_cents, is_taxable, tax_category, sort_order
       ) VALUES (
         $1, $2, $3, 'PART', 'OEM', 'Front Brake Rotor Set', 'NY-ROT-201',
         '2.0000', 7500, 14500, 29000, true, 'PARTS', 1
       )`,
      [shopB, shopBRoId, shopBJobId],
    );

    const revSnapshotB = { roNumber: 2001, items: 1, complianceProfile: 'NY_82' };
    const revHashB = createHash('sha256').update(JSON.stringify(revSnapshotB)).digest('hex');
    const shopBRevisionId = (
      await client.query<{ id: string }>(
        `INSERT INTO ro_revisions (
           shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
           authorized_ceiling_cents, parts_subtotal_cents, grand_total_cents, created_by_user_id
         ) VALUES (
           $1, $2, 1, 'INITIAL_ESTIMATE', 'SENT', $3::jsonb, $4,
           31429, 29000, 31429, $5
         ) RETURNING id`,
        [shopB, shopBRoId, JSON.stringify(revSnapshotB), revHashB, advisorB],
      )
    ).rows[0]!.id;

    const rawApprovalTokenB = 'shopB_valid_portal_token_256bit_entropy_seed_value';
    const tokenHashB = createHash('sha256').update(rawApprovalTokenB).digest();
    await client.query(
      `INSERT INTO approval_tokens (shop_id, ro_id, ro_revision_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '7 days')`,
      [shopB, shopBRoId, shopBRevisionId, tokenHashB],
    );

    await client.query('COMMIT');

    return {
      orgAId: orgA,
      orgBId: orgB,
      shopAId: shopA,
      shopBId: shopB,
      advisorAId: advisorA,
      techAId: techA,
      advisorBId: advisorB,
      multiShopOwnerId: multiShopOwner,
      customerAId: customerA,
      customerBId: customerB,
      vehicleAId: vehicleA,
      vehicleBId: vehicleB,
      vendorAId: vendorA,
      vendorBId: vendorB,
      fiftyLineRoId,
      shopARoIds,
      shopBRoId,
      shopARevisionId,
      shopBRevisionId,
      rawApprovalTokenA,
      rawApprovalTokenB,
    };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Enriches a freshly seeded Genuine Motors database with additional Novato / Marin County
 * customers, classic & modern vehicles, and active dispatch board concerns on ROs #1002–#1015.
 */
export async function seedGenuineMotorsDemoExtras(pool: Pool, seed: SeedResult): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const matrices = await client.query<{
      labor_id: string | null;
      parts_id: string | null;
    }>(
      `SELECT
         (SELECT id FROM labor_matrices WHERE shop_id = $1 AND is_default = true LIMIT 1) AS labor_id,
         (SELECT id FROM parts_matrices WHERE shop_id = $1 AND is_default = true LIMIT 1) AS parts_id`,
      [seed.shopAId],
    );
    const laborMatrixA = matrices.rows[0]?.labor_id ?? null;
    const partsMatrixA = matrices.rows[0]?.parts_id ?? null;

    const novatoRoster = [
      {
        first: 'David',
        last: 'Keller',
        phone: '+14155550142',
        email: 'david.keller@novato.example',
        vin: '1GKS2CKJ8JR214891',
        plate: '8MNR412',
        year: 2018,
        make: 'GMC',
        model: 'Yukon Denali',
        trim: '4WD',
        engine: '6.2L EcoTec3 V8',
        odo: 82410,
        concern: 'Intermittent P0300 misfire & parasitic battery draw — GM electrical diag',
      },
      {
        first: 'Sarah',
        last: 'Bennett',
        phone: '+14155550163',
        email: 'sarah.bennett@marin.example',
        vin: 'JTEBU5JR5M5882104',
        plate: '8TRD904',
        year: 2021,
        make: 'Toyota',
        model: '4Runner',
        trim: 'TRD Off-Road',
        engine: '4.0L V6',
        odo: 44120,
        concern: 'Front brake pulsation descending Hwy 101 + 45k service',
      },
      {
        first: 'Frank',
        last: 'Moretti',
        phone: '+14155550178',
        email: 'frank.moretti@hamilton.example',
        vin: '124379N501234',
        plate: '69SS454',
        year: 1969,
        make: 'Chevrolet',
        model: 'Camaro',
        trim: 'SS 396',
        engine: '6.5L Big-Block V8',
        odo: 54900,
        concern: 'Classic V8 timing/ignition tune-up, carb idle mixture & cooling check',
      },
      {
        first: 'Rachel',
        last: 'Kim',
        phone: '+14155550191',
        email: 'rachel.kim@ignacio.example',
        vin: '4S4BTANC4L3149208',
        plate: '8SUB771',
        year: 2020,
        make: 'Subaru',
        model: 'Outback',
        trim: 'Limited XT',
        engine: '2.4L Turbo Boxer',
        odo: 59300,
        concern: 'A/C blowing warm at idle & CA Smog readiness check',
      },
    ];

    const pairs: Array<{ customerId: string; vehicleId: string; concern: string; odo: number }> = [];
    for (const entry of novatoRoster) {
      const custRes = await client.query<{ id: string }>(
        `INSERT INTO customers (
           shop_id, customer_type, first_name, last_name, phone_e164, email,
           sms_opt_in, default_labor_matrix_id, default_parts_matrix_id
         ) VALUES ($1, 'RETAIL', $2, $3, $4, $5, true, $6, $7) RETURNING id`,
        [seed.shopAId, entry.first, entry.last, entry.phone, entry.email, laborMatrixA, partsMatrixA],
      );
      const cId = custRes.rows[0]!.id;
      const vehRes = await client.query<{ id: string }>(
        `INSERT INTO vehicles (
           shop_id, customer_id, vin, vin_check_digit_valid, license_plate, plate_state,
           year, make, model, trim, engine, odometer_last, odometer_unit
         ) VALUES ($1, $2, $3, true, $4, 'CA', $5, $6, $7, $8, $9, $10, 'MI') RETURNING id`,
        [seed.shopAId, cId, entry.vin, entry.plate, entry.year, entry.make, entry.model, entry.trim, entry.engine, entry.odo],
      );
      pairs.push({
        customerId: cId,
        vehicleId: vehRes.rows[0]!.id,
        concern: entry.concern,
        odo: entry.odo,
      });
    }

    for (let i = 1; i <= 14; i++) {
      const roId = seed.shopARoIds[i];
      if (!roId) continue;
      const pair = pairs[(i - 1) % pairs.length]!;
      await client.query(
        `UPDATE repair_orders
         SET customer_id = $1, vehicle_id = $2, odometer_in = $3, customer_concern = $4
         WHERE id = $5 AND shop_id = $6`,
        [pair.customerId, pair.vehicleId, pair.odo, pair.concern, roId, seed.shopAId],
      );
    }

    // -------------------------------------------------------------------------
    // V1.2 Demo Extras: Net-30 Fleet Account + Truck + Open Fleet A/R Invoice
    // -------------------------------------------------------------------------
    const fleetCustomerId = (
      await client.query<{ id: string }>(
        `INSERT INTO customers (
           shop_id, customer_type, first_name, last_name, company_name, phone_e164, email,
           sms_opt_in, fleet_credit_limit_cents, payment_terms_days,
           is_fleet, net_terms_days, credit_limit_cents, billing_email, account_code,
           default_labor_matrix_id, default_parts_matrix_id
         ) VALUES (
           $1, 'FLEET', 'Travis', 'Holden', 'North Bay Fleet & Contracting', '+14155550250',
           'ap@northbayfleet.example', true, 1500000, 30,
           true, 30, 1500000, 'ap@northbayfleet.example', 'NBF-001',
           $2, $3
         ) RETURNING id`,
        [seed.shopAId, laborMatrixA, partsMatrixA],
      )
    ).rows[0]!.id;

    const fleetVehicleId = (
      await client.query<{ id: string }>(
        `INSERT INTO vehicles (
           shop_id, customer_id, vin, vin_check_digit_valid, license_plate, plate_state,
           year, make, model, trim, engine, odometer_last, odometer_unit, override_labor_rate_cents,
           notes
         ) VALUES (
           $1, $2, '1GC4YNEY9NF128490', true, '8NBF250', 'CA',
           2022, 'Chevrolet', 'Silverado 2500HD', 'WT 4WD Crew Cab', '6.6L Duramax V8 Turbo Diesel',
           48620, 'MI', 16500, 'North Bay Fleet contract rate ($165/hr); Net-30 PO required.'
         ) RETURNING id`,
        [seed.shopAId, fleetCustomerId],
      )
    ).rows[0]!.id;

    const fleetRoId = (
      await client.query<{ id: string }>(
        `INSERT INTO repair_orders (
           shop_id, ro_number, customer_id, vehicle_id, advisor_user_id, lead_tech_user_id,
           bay_label, fleet_po_number, lane_status, odometer_in, odometer_out,
           customer_concern, promised_ceiling_cents, locked_financial_version
         ) VALUES (
           $1, 1101, $2, $3, $4, $5,
           'Bay 4', 'NBF-PO-2026-041', 'INVOICED', 48620, 48622,
           '6.6L Duramax diesel fuel filter service & heavy-duty front brake overhaul',
           100215, 1
         ) RETURNING id`,
        [seed.shopAId, fleetCustomerId, fleetVehicleId, seed.advisorAId, seed.techAId],
      )
    ).rows[0]!.id;

    const fleetJobId = (
      await client.query<{ id: string }>(
        `INSERT INTO jobs (
           shop_id, ro_id, title, customer_description, tech_user_id,
           approval_status, work_status, sort_order
         ) VALUES (
           $1, $2, 'Duramax Fuel Filter & HD Front Brake Service',
           'OEM diesel fuel filter replacement and heavy-duty front brake pad & rotor overhaul.',
           $3, 'AUTHORIZED', 'COMPLETED', 1
         ) RETURNING id`,
        [seed.shopAId, fleetRoId, seed.techAId],
      )
    ).rows[0]!.id;

    await client.query(
      `INSERT INTO line_items (
         shop_id, ro_id, job_id, line_type, part_condition, description, sku, brand,
         qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
         line_subtotal_cents, is_taxable, tax_category, labor_rate_cents,
         tech_user_id, is_locked_by_auth, sort_order
       ) VALUES
       ($1, $2, $3, 'PART', 'OEM', 'ACDelco Diesel Fuel Filter & Water Separator', 'ACD-TP1015', 'ACDelco',
        '1.0000', '0.00', '0.00', 4200, 8900, 8900, true, 'PARTS', 0, $4, true, 1),
       ($1, $2, $3, 'PART', 'OEM', 'ACDelco Gold HD Front Brake Pad & Rotor Kit', 'ACD-HD-2500', 'ACDelco Gold',
        '1.0000', '0.00', '0.00', 18500, 34500, 34500, true, 'PARTS', 0, $4, true, 2),
       ($1, $2, $3, 'REPAIR_LABOR', 'NONE', '6.6L Duramax Fuel Filter & HD Front Brake Overhaul', NULL, NULL,
        '1.0000', '3.20', '3.20', 0, 16500, 52800, false, 'LABOR', 16500, $4, true, 3)`,
      [seed.shopAId, fleetRoId, fleetJobId, seed.techAId],
    );

    const fleetSnapshot = {
      ro_number: 1101,
      invoice_number: 1001,
      fleet_po_number: 'NBF-PO-2026-041',
      customer_type: 'FLEET',
      company_name: 'North Bay Fleet & Contracting',
      parts_subtotal_cents: 43400,
      labor_subtotal_cents: 52800,
      tax_cents: 4015,
      grand_total_cents: 100215,
    };
    const fleetSnapHash = createHash('sha256').update(JSON.stringify(fleetSnapshot)).digest('hex');

    const fleetRevId = (
      await client.query<{ id: string }>(
        `INSERT INTO ro_revisions (
           shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
           authorized_ceiling_cents, parts_subtotal_cents, labor_subtotal_cents,
           tax_cents, grand_total_cents, created_by_user_id
         ) VALUES (
           $1, $2, 1, 'INITIAL_ESTIMATE', 'AUTHORIZED', $3::jsonb, $4,
           100215, 43400, 52800, 4015, 100215, $5
         ) RETURNING id`,
        [seed.shopAId, fleetRoId, JSON.stringify(fleetSnapshot), fleetSnapHash, seed.advisorAId],
      )
    ).rows[0]!.id;

    await client.query(
      `UPDATE jobs SET authorized_revision_id = $1 WHERE id = $2`,
      [fleetRevId, fleetJobId],
    );

    await client.query(
      `INSERT INTO authorization_events (
         shop_id, ro_id, ro_revision_id, channel, authorizer_name, authorizer_contact,
         old_parts_return_ack, delta_cents, authorized_total_cents, recorded_by_user_id
       ) VALUES (
         $1, $2, $3, 'FLEET_PO', 'Travis Holden', '+14155550250',
         true, 0, 100215, $4
       )`,
      [seed.shopAId, fleetRoId, fleetRevId, seed.advisorAId],
    );

    const fleetInvoiceId = (
      await client.query<{ id: string }>(
        `INSERT INTO invoices (
           shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
           parts_subtotal_cents, labor_subtotal_cents, sublet_subtotal_cents,
           fees_subtotal_cents, cores_subtotal_cents, discount_cents, tax_cents,
           grand_total_cents, amount_paid_cents, balance_due_cents, ar_due_date,
           status, finalized_at, finalized_by_user_id
         ) VALUES (
           $1, $2, 1001, $3, $4::jsonb,
           43400, 52800, 0, 0, 0, 0, 4015,
           100215, 0, 100215, now() + interval '18 days',
           'OPEN', now() - interval '12 days', $5
         ) RETURNING id`,
        [seed.shopAId, fleetRoId, fleetRevId, JSON.stringify(fleetSnapshot), seed.advisorAId],
      )
    ).rows[0]!.id;

    await client.query(
      `UPDATE repair_orders
       SET active_authorized_revision_id = $1, finalized_invoice_id = $2
       WHERE id = $3`,
      [fleetRevId, fleetInvoiceId, fleetRoId],
    );

    await client.query(
      `UPDATE shops
       SET next_invoice_number = GREATEST(next_invoice_number, 1002)
       WHERE id = $1`,
      [seed.shopAId],
    );

    // -------------------------------------------------------------------------
    // V1.2 Demo Extras: 1 DECLINED job on RO #1002 for Declined-Work Re-Quote
    // -------------------------------------------------------------------------
    const ro1002Id = seed.shopARoIds[1];
    let declinedJobId: string | null = null;
    if (ro1002Id) {
      declinedJobId = (
        await client.query<{ id: string }>(
          `INSERT INTO jobs (
             shop_id, ro_id, title, customer_description, tech_user_id,
             approval_status, work_status, sort_order
           ) VALUES (
             $1, $2, 'Rear Differential & Transfer Case Fluid Service',
             '80k-mile maintenance: drain & refill synthetic 75W-90 axle lubricant and Auto-Trac II transfer case fluid.',
             $3, 'DECLINED', 'NOT_STARTED', 2
           ) RETURNING id`,
          [seed.shopAId, ro1002Id, seed.techAId],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO line_items (
           shop_id, ro_id, job_id, line_type, part_condition, description, sku, brand,
           qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
           line_subtotal_cents, is_taxable, tax_category, labor_rate_cents,
           tech_user_id, sort_order
         ) VALUES
         ($1, $2, $3, 'PART', 'OEM', 'ACDelco 75W-90 Synthetic Axle & Auto-Trac II Fluid Kit', 'ACD-75W90-KT', 'ACDelco',
          '3.0000', '0.00', '0.00', 1650, 3400, 10200, true, 'PARTS', 0, $4, 5),
         ($1, $2, $3, 'REPAIR_LABOR', 'NONE', 'Rear Differential & Transfer Case Drain/Refill Labor', NULL, NULL,
          '1.0000', '1.20', '1.20', 0, 18500, 22200, false, 'LABOR', 18500, $4, 6)`,
        [seed.shopAId, ro1002Id, declinedJobId, seed.techAId],
      );
    }

    // -------------------------------------------------------------------------
    // V1.2 Demo Extras: 4 Appointments across Bays 1–4 (today & tomorrow PST)
    // -------------------------------------------------------------------------
    const keller = pairs[0]!;
    const bennett = pairs[1]!;
    const moretti = pairs[2]!;

    await client.query(
      `INSERT INTO appointments (
         shop_id, customer_id, vehicle_id, ro_id, advisor_user_id, tech_user_id,
         bay_label, scheduled_start, scheduled_end, estimated_hours, is_waiter,
         status, concern_summary, notes
       ) VALUES
       ($1, $2, $3, $4, $5, $6, 'Bay 1',
        (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') + interval '9 hours') AT TIME ZONE 'America/Los_Angeles',
        (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') + interval '10 hours 30 minutes') AT TIME ZONE 'America/Los_Angeles',
        '1.50', true, 'CONFIRMED',
        'Intermittent P0300 misfire & parasitic battery draw — GM electrical diag',
        'Customer waiting in lobby; bring GM MDI2 scan tool.'),
       ($1, $7, $8, NULL, $5, $6, 'Bay 2',
        (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') + interval '11 hours') AT TIME ZONE 'America/Los_Angeles',
        (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') + interval '13 hours') AT TIME ZONE 'America/Los_Angeles',
        '2.00', false, 'BOOKED',
        'Front brake pulsation descending Hwy 101 + 45k service',
        'Early drop-off requested; call with rotor runout measurements.'),
       ($1, $9, $10, NULL, $5, $6, 'Bay 3',
        (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') + interval '1 day 8 hours 30 minutes') AT TIME ZONE 'America/Los_Angeles',
        (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') + interval '1 day 11 hours') AT TIME ZONE 'America/Los_Angeles',
        '2.50', false, 'CONFIRMED',
        'Classic V8 timing/ignition tune-up, carb idle mixture & cooling check',
        '1969 Camaro SS 396 — use fender covers and verify dwell/timing light.'),
       ($1, $11, $12, NULL, $5, $6, 'Bay 4',
        (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') + interval '1 day 13 hours 30 minutes') AT TIME ZONE 'America/Los_Angeles',
        (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') + interval '1 day 15 hours') AT TIME ZONE 'America/Los_Angeles',
        '1.50', true, 'BOOKED',
        'Duramax 50k DEF system inspection & hydraulic brake fluid flush',
        'North Bay Fleet Net-30 PO #NBF-PO-2026-049.')`,
      [
        seed.shopAId,
        keller.customerId,
        keller.vehicleId,
        ro1002Id ?? null,
        seed.advisorAId,
        seed.techAId,
        bennett.customerId,
        bennett.vehicleId,
        moretti.customerId,
        moretti.vehicleId,
        fleetCustomerId,
        fleetVehicleId,
      ],
    );

    // -------------------------------------------------------------------------
    // V1.2 Demo Extras: 3 Advisor-Routed Customer Message Threads on Active ROs
    // -------------------------------------------------------------------------
    const ro1003Id = seed.shopARoIds[2];
    await client.query(
      `INSERT INTO customer_messages (
         shop_id, ro_id, customer_id, advisor_user_id, direction, channel,
         body, from_contact, to_contact, read_at, created_at
       ) VALUES
       ($1, $2, $3, $4, 'OUTBOUND', 'SMS',
        'Hi Elena, Genuine Motors here — Casey finished the 27-pt DVI on your Accord. Sending your brake photo report now.',
        '+14153820368', '+14155550199', now() - interval '2 hours', now() - interval '2 hours'),
       ($1, $2, $3, $4, 'INBOUND', 'SMS',
        'Thanks Alex! Are the ACDelco ceramic pads in stock today, and can I pick up by 4:30 PM?',
        '+14155550199', '+14153820368', NULL, now() - interval '45 minutes'),
       ($1, $5, $6, $4, 'INBOUND', 'CALL_NOTE',
        'Customer called at 10:15 AM: Yukon Denali cranks slowly after sitting overnight; approve parasitic draw test, decline diff/transfer case fluid for now.',
        '+14155550142', '+14153820368', now() - interval '90 minutes', now() - interval '90 minutes'),
       ($1, $5, $6, $4, 'OUTBOUND', 'SMS',
        'Got it David — we noted the differential fluid service as declined for now and Casey is running the GM parasitic draw pinout test.',
        '+14153820368', '+14155550142', now() - interval '60 minutes', now() - interval '60 minutes'),
       ($1, $7, $8, $4, 'INBOUND', 'SMS',
        'Hi Genuine Motors, checking on my 4Runner 45k service — any update on the front rotor measurements?',
        '+14155550163', '+14153820368', NULL, now() - interval '20 minutes')`,
      [
        seed.shopAId,
        seed.fiftyLineRoId,
        seed.customerAId,
        seed.advisorAId,
        ro1002Id ?? null,
        keller.customerId,
        ro1003Id ?? null,
        bennett.customerId,
      ],
    );

    // -------------------------------------------------------------------------
    // V1.3 Demo Extras: 8 Genuine Motors Vendor Catalog Items across Shop A vendors
    // -------------------------------------------------------------------------
    const vendorRes = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM vendors WHERE shop_id = $1 ORDER BY created_at ASC`,
      [seed.shopAId],
    );
    const findVendorId = (needle: string): string =>
      vendorRes.rows.find((v) => v.name.toLowerCase().includes(needle))?.id ?? seed.vendorAId;

    const acdelcoVendorId = findVendorId('acdelco');
    const napaVendorId = findVendorId('napa');
    const oreillyVendorId = findVendorId("o'reilly");
    const worldpacVendorId = findVendorId('worldpac');

    const catalogSpecs = [
      {
        vendorId: acdelcoVendorId,
        sku: 'ACD-PF63E',
        partNumber: 'PF63E',
        description: 'ACDelco Original Equipment Spin-On Oil Filter',
        brand: 'ACDelco',
        category: 'FILTERS',
        unitCostCents: 685,
        coreCents: 0,
        listPriceCents: 1695,
        packQty: 1,
        inStockQty: 24,
      },
      {
        vendorId: acdelcoVendorId,
        sku: 'ACD-41-110',
        partNumber: '41-110',
        description: 'ACDelco Iridium Spark Plug (GM LS/EcoTec3)',
        brand: 'ACDelco',
        category: 'IGNITION',
        unitCostCents: 740,
        coreCents: 0,
        listPriceCents: 1650,
        packQty: 1,
        inStockQty: 32,
      },
      {
        vendorId: worldpacVendorId,
        sku: 'BOSCH-BC1363',
        partNumber: 'BC1363',
        description: 'Bosch QuietCast Ceramic Front Disc Brake Pad Set',
        brand: 'Bosch',
        category: 'BRAKES',
        unitCostCents: 4450,
        coreCents: 0,
        listPriceCents: 9800,
        packQty: 1,
        inStockQty: 10,
      },
      {
        vendorId: worldpacVendorId,
        sku: 'BREMBO-09A82011',
        partNumber: '09.A820.11',
        description: 'Brembo UV Coated Vented Front Brake Rotor',
        brand: 'Brembo',
        category: 'BRAKES',
        unitCostCents: 6200,
        coreCents: 0,
        listPriceCents: 13400,
        packQty: 1,
        inStockQty: 8,
      },
      {
        vendorId: worldpacVendorId,
        sku: 'DENSO-3421',
        partNumber: 'IK20TT',
        description: 'Denso Iridium TT Long-Life Spark Plug',
        brand: 'Denso',
        category: 'IGNITION',
        unitCostCents: 695,
        coreCents: 0,
        listPriceCents: 1495,
        packQty: 1,
        inStockQty: 24,
      },
      {
        vendorId: worldpacVendorId,
        sku: 'MAHLE-OX388D',
        partNumber: 'OX 388D',
        description: 'Mahle Original Cartridge Oil Filter Element',
        brand: 'Mahle',
        category: 'FILTERS',
        unitCostCents: 940,
        coreCents: 0,
        listPriceCents: 2150,
        packQty: 1,
        inStockQty: 14,
      },
      {
        vendorId: napaVendorId,
        sku: 'MOB-120764',
        partNumber: '5W30-EP-QT',
        description: 'Mobil 1 Extended Performance 5W-30 Full Synthetic Motor Oil (1 Qt)',
        brand: 'Mobil 1',
        category: 'FLUIDS',
        unitCostCents: 645,
        coreCents: 0,
        listPriceCents: 1425,
        packQty: 1,
        inStockQty: 72,
      },
      {
        vendorId: oreillyVendorId,
        sku: 'BOSCH-15109',
        partNumber: '15109',
        description: 'Bosch Premium Direct-Fit Heated Oxygen Sensor',
        brand: 'Bosch',
        category: 'EMISSIONS',
        unitCostCents: 5800,
        coreCents: 0,
        listPriceCents: 12400,
        packQty: 1,
        inStockQty: 6,
      },
    ];

    for (const item of catalogSpecs) {
      await client.query(
        `INSERT INTO vendor_catalog_items (
           shop_id, vendor_id, sku, part_number, description, brand, category,
           unit_cost_cents, core_cents, list_price_cents, pack_qty, in_stock_qty
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (shop_id, vendor_id, sku) DO NOTHING`,
        [
          seed.shopAId,
          item.vendorId,
          item.sku,
          item.partNumber,
          item.description,
          item.brand,
          item.category,
          item.unitCostCents,
          item.coreCents,
          item.listPriceCents,
          item.packQty,
          item.inStockQty,
        ],
      );
    }

    // -------------------------------------------------------------------------
    // V1.4 Demo Extras: Public Booking Slug, 3 Retention Follow-Ups, 1 Online Request
    // -------------------------------------------------------------------------
    await client.query(
      `UPDATE shops
       SET public_slug = 'genuine-motors',
           online_booking_enabled = true
       WHERE id = $1`,
      [seed.shopAId],
    );

    await client.query(
      `INSERT INTO retention_followups (
         shop_id, customer_id, vehicle_id, source_ro_id, source_job_id, kind,
         title, reason_summary, due_date, estimated_cents, status
       ) VALUES
       ($1, $2, $3, $4, $5, 'DECLINED_JOB',
        'Rear Differential & Transfer Case Fluid Service (RO #1002)',
        'Declined during 2018 GMC Yukon Denali inspection at 82,410 mi — synthetic 75W-90 axle & Auto-Trac II transfer case service.',
        (now() AT TIME ZONE 'America/Los_Angeles')::date + 7, 32400, 'OPEN'),
       ($1, $6, $7, $8, NULL, 'OIL_SERVICE_DUE',
        'Full Synthetic 5W-30 Oil Service & 27-Pt Safety DVI',
        '2019 Honda Accord EX-L approaching 5,000-mile dexos1 synthetic oil & filter service window.',
        (now() AT TIME ZONE 'America/Los_Angeles')::date + 3, 21320, 'OPEN'),
       ($1, $9, $10, $11, NULL, 'ANNUAL_INSPECTION',
        'Annual CA Smog Readiness & 45k Brake Safety Check',
        '2021 Toyota 4Runner TRD Off-Road annual emissions pre-check and front rotor thickness inspection.',
        (now() AT TIME ZONE 'America/Los_Angeles')::date + 14, 16500, 'OPEN')
       ON CONFLICT (
         shop_id,
         vehicle_id,
         kind,
         COALESCE(source_job_id, source_ro_id, '00000000-0000-0000-0000-000000000000'::uuid)
       ) DO NOTHING`,
      [
        seed.shopAId,
        keller.customerId,
        keller.vehicleId,
        ro1002Id ?? null,
        declinedJobId,
        seed.customerAId,
        seed.vehicleAId,
        seed.fiftyLineRoId,
        bennett.customerId,
        bennett.vehicleId,
        ro1003Id ?? null,
      ],
    );

    const kim = pairs[3]!;
    const existingBookingReq = await client.query<{ id: string }>(
      `SELECT id FROM appointments WHERE shop_id = $1 AND request_ref = 'GM-BOOK-101' LIMIT 1`,
      [seed.shopAId],
    );
    if (existingBookingReq.rows.length === 0) {
      await client.query(
        `INSERT INTO appointments (
           shop_id, customer_id, vehicle_id, advisor_user_id,
           scheduled_start, scheduled_end, estimated_hours, is_waiter,
           status, source, request_ref, concern_summary, notes
         ) VALUES (
           $1, $2, $3, $4,
           (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') + interval '1 day 10 hours') AT TIME ZONE 'America/Los_Angeles',
           (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') + interval '1 day 11 hours 30 minutes') AT TIME ZONE 'America/Los_Angeles',
           '1.50', true,
           'REQUESTED', 'ONLINE_BOOKING', 'GM-BOOK-101',
           'Online Booking: 60k CVT & spark plug maintenance + A/C performance check',
           'Submitted via Genuine Motors online booking portal; customer prefers morning waiter bay.'
         )`,
        [seed.shopAId, kim.customerId, kim.vehicleId, seed.advisorAId],
      );
    }

    // -------------------------------------------------------------------------
    // V1.5 Demo Extras: RO #1001 DVI Tire/Brake/Battery Measurements & 2 DTCs
    // -------------------------------------------------------------------------
    const ro1001InspRes = await client.query<{ id: string }>(
      `SELECT id FROM inspections WHERE shop_id = $1 AND ro_id = $2 ORDER BY created_at ASC LIMIT 1`,
      [seed.shopAId, seed.fiftyLineRoId],
    );
    const ro1001InspectionId = ro1001InspRes.rows[0]?.id;
    if (ro1001InspectionId) {
      const measurementsPayload = {
        tires: {
          fl: { tread_32nds: 7, pressure_psi: 35, dot_code: '3823' },
          fr: { tread_32nds: 7, pressure_psi: 35, dot_code: '3823' },
          rl: { tread_32nds: 4, pressure_psi: 33, dot_code: '1922' },
          rr: { tread_32nds: 3, pressure_psi: 31, dot_code: '1922' },
        },
        brakes: {
          fl_mm: 2,
          fr_mm: 2,
          rl_mm: 5,
          rr_mm: 5,
        },
        battery: {
          measured_cca: 610,
          rated_cca: 650,
          voltage: 12.5,
          health_status: 'GOOD',
        },
      };

      await client.query(
        `UPDATE inspections
         SET measurements_jsonb = $1::jsonb
         WHERE id = $2
           AND shop_id = $3
           AND (
             measurements_jsonb = '{}'::jsonb
             OR measurements_jsonb->'brakes'->>'fl_mm' = '8'
           )`,
        [JSON.stringify(measurementsPayload), ro1001InspectionId, seed.shopAId],
      );

      await client.query(
        `INSERT INTO inspection_dtcs (
           shop_id, inspection_id, ro_id, vehicle_id, code, system, severity, status,
           description, freeze_frame_note, scan_tool_source
         ) VALUES
         ($1, $2, $3, $4, 'P0420', 'POWERTRAIN', 'WARNING', 'ACTIVE',
          'Catalyst System Efficiency Below Threshold (Bank 1)',
          'ECT 194°F · RPM 2,150 · Bank 1 Sensor 2 voltage oscillating with Sensor 1.',
          'OBD-II / CAN Scan'),
         ($1, $2, $3, $4, 'P0171', 'POWERTRAIN', 'CRITICAL', 'ACTIVE',
          'System Too Lean (Bank 1)',
          'LTFT B1 +18.7% · STFT B1 +9.4% at idle; inspect intake boot and MAF sensor.',
          'OBD-II / CAN Scan')
         ON CONFLICT (shop_id, inspection_id, code, status) DO NOTHING`,
        [seed.shopAId, ro1001InspectionId, seed.fiftyLineRoId, seed.vehicleAId],
      );
    }

    // -------------------------------------------------------------------------
    // V1.7 Demo Extras: 4 Supplier Branches, Interchange Codes, Marketplace POs,
    // Verified Supplier Reviews, 5 Job Intel Playbooks & Historical Time Entries
    // -------------------------------------------------------------------------
    await client.query(
      `UPDATE shops
       SET latitude = 38.0757,
           longitude = -122.5326
       WHERE id = $1`,
      [seed.shopAId],
    );

    const branchSpecs = [
      {
        vendorId: acdelcoVendorId,
        code: 'ACD-NOVATO',
        name: 'ACDelco Bay Area Hub — Novato',
        address: '450 Ignacio Blvd',
        city: 'Novato',
        state: 'CA',
        postal: '94949',
        phone: '+14155550310',
        lat: 38.0812,
        lng: -122.548,
        radius: 35,
        etaMin: 35,
        cutoff: '16:30:00',
        bps: 300,
      },
      {
        vendorId: napaVendorId,
        code: 'NAPA-NOV-01',
        name: 'NAPA Novato Hub',
        address: '7420 Redwood Blvd',
        city: 'Novato',
        state: 'CA',
        postal: '94945',
        phone: '+14155550320',
        lat: 38.0955,
        lng: -122.559,
        radius: 25,
        etaMin: 30,
        cutoff: '17:00:00',
        bps: 250,
      },
      {
        vendorId: oreillyVendorId,
        code: 'ORL-PET-02',
        name: "O'Reilly Petaluma DC",
        address: '1320 N McDowell Blvd',
        city: 'Petaluma',
        state: 'CA',
        postal: '94954',
        phone: '+17075550330',
        lat: 38.2324,
        lng: -122.6367,
        radius: 30,
        etaMin: 45,
        cutoff: '17:00:00',
        bps: 200,
      },
      {
        vendorId: worldpacVendorId,
        code: 'WP-SR-04',
        name: 'Worldpac San Rafael Branch',
        address: '150 Bellam Blvd',
        city: 'San Rafael',
        state: 'CA',
        postal: '94901',
        phone: '+14155550340',
        lat: 37.9735,
        lng: -122.5311,
        radius: 40,
        etaMin: 40,
        cutoff: '16:00:00',
        bps: 350,
      },
    ];

    const branchByCode = new Map<string, { id: string; vendorId: string; bps: number }>();
    for (const b of branchSpecs) {
      await client.query(
        `INSERT INTO supplier_branches (
           shop_id, vendor_id, branch_code, branch_name, address, city, state_code, postal_code,
           phone, latitude, longitude, delivery_radius_miles, hotshot_eta_minutes,
           cutoff_time_local, timezone, marketplace_commission_bps
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::time, 'America/Los_Angeles', $15)
         ON CONFLICT (shop_id, vendor_id, branch_code) DO NOTHING`,
        [
          seed.shopAId,
          b.vendorId,
          b.code,
          b.name,
          b.address,
          b.city,
          b.state,
          b.postal,
          b.phone,
          b.lat,
          b.lng,
          b.radius,
          b.etaMin,
          b.cutoff,
          b.bps,
        ],
      );
      const rowRes = await client.query<{ id: string }>(
        `SELECT id FROM supplier_branches WHERE shop_id = $1 AND vendor_id = $2 AND branch_code = $3 LIMIT 1`,
        [seed.shopAId, b.vendorId, b.code],
      );
      branchByCode.set(b.code, { id: rowRes.rows[0]!.id, vendorId: b.vendorId, bps: b.bps });
    }

    const acdelcoBranch = branchByCode.get('ACD-NOVATO')!;
    const napaBranch = branchByCode.get('NAPA-NOV-01')!;
    const oreillyBranch = branchByCode.get('ORL-PET-02')!;
    const worldpacBranch = branchByCode.get('WP-SR-04')!;

    // Link existing catalog items to branches & add OEM + ECONOMY tier items for full 4-tier matrix
    await client.query(
      `UPDATE vendor_catalog_items SET supplier_branch_id = $1 WHERE shop_id = $2 AND vendor_id = $3 AND supplier_branch_id IS NULL`,
      [acdelcoBranch.id, seed.shopAId, acdelcoVendorId],
    );
    await client.query(
      `UPDATE vendor_catalog_items SET supplier_branch_id = $1 WHERE shop_id = $2 AND vendor_id = $3 AND supplier_branch_id IS NULL`,
      [napaBranch.id, seed.shopAId, napaVendorId],
    );
    await client.query(
      `UPDATE vendor_catalog_items SET supplier_branch_id = $1 WHERE shop_id = $2 AND vendor_id = $3 AND supplier_branch_id IS NULL`,
      [oreillyBranch.id, seed.shopAId, oreillyVendorId],
    );
    await client.query(
      `UPDATE vendor_catalog_items SET supplier_branch_id = $1 WHERE shop_id = $2 AND vendor_id = $3 AND supplier_branch_id IS NULL`,
      [worldpacBranch.id, seed.shopAId, worldpacVendorId],
    );

    const extraCatalogItems = [
      {
        vendorId: acdelcoVendorId,
        branchId: acdelcoBranch.id,
        sku: 'GM-13514783',
        partNumber: '13514783',
        description: 'GM Genuine OEM Front Disc Brake Rotor & Pad Kit',
        brand: 'GM Genuine',
        category: 'BRAKES',
        unitCostCents: 11800,
        coreCents: 0,
        listPriceCents: 21500,
        inStockQty: 6,
      },
      {
        vendorId: napaVendorId,
        branchId: napaBranch.id,
        sku: 'NAPA-UP8521',
        partNumber: 'UP8521',
        description: 'NAPA Ultra Premium Adaptive Ceramic Front Brake Pad Set',
        brand: 'NAPA Adaptive',
        category: 'BRAKES',
        unitCostCents: 4900,
        coreCents: 0,
        listPriceCents: 10900,
        inStockQty: 9,
      },
      {
        vendorId: oreillyVendorId,
        branchId: oreillyBranch.id,
        sku: 'BRK-ECO-1363',
        partNumber: 'ECO1363',
        description: 'BrakeBest Select Semi-Metallic Front Pad Set',
        brand: 'BrakeBest',
        category: 'BRAKES',
        unitCostCents: 2650,
        coreCents: 0,
        listPriceCents: 5900,
        inStockQty: 18,
      },
      {
        vendorId: napaVendorId,
        branchId: napaBranch.id,
        sku: 'NAPA-BAT-H7',
        partNumber: 'H7-AGM',
        description: 'NAPA Legend AGM Group H7 (94R) Automotive Battery',
        brand: 'NAPA Legend',
        category: 'ELECTRICAL',
        unitCostCents: 15800,
        coreCents: 2200,
        listPriceCents: 27900,
        inStockQty: 4,
      },
    ];

    for (const item of extraCatalogItems) {
      await client.query(
        `INSERT INTO vendor_catalog_items (
           shop_id, vendor_id, supplier_branch_id, sku, part_number, description, brand, category,
           unit_cost_cents, core_cents, list_price_cents, pack_qty, in_stock_qty
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, $12)
         ON CONFLICT (shop_id, vendor_id, sku) DO NOTHING`,
        [
          seed.shopAId,
          item.vendorId,
          item.branchId,
          item.sku,
          item.partNumber,
          item.description,
          item.brand,
          item.category,
          item.unitCostCents,
          item.coreCents,
          item.listPriceCents,
          item.inStockQty,
        ],
      );
    }

    const catLookup = await client.query<{ id: string; sku: string }>(
      `SELECT id, sku FROM vendor_catalog_items WHERE shop_id = $1`,
      [seed.shopAId],
    );
    const catIdBySku = new Map(catLookup.rows.map((r) => [r.sku, r.id]));

    const interchangeSpecs = [
      {
        sku: 'GM-13514783',
        oem: '13514783',
        interchange: 'GM-13514783',
        brand: 'GM Genuine',
        tier: 'OEM',
        make: 'CHEVROLET',
        model: 'SILVERADO',
        yFrom: 2019,
        yTo: 2024,
        confidence: 98,
      },
      {
        sku: 'BOSCH-BC1363',
        oem: '13514783',
        interchange: 'BC1363',
        brand: 'Bosch',
        tier: 'OE_EQUIVALENT',
        make: 'HONDA',
        model: 'ACCORD',
        yFrom: 2018,
        yTo: 2022,
        confidence: 95,
      },
      {
        sku: 'NAPA-UP8521',
        oem: '13514783',
        interchange: 'UP8521',
        brand: 'NAPA Adaptive',
        tier: 'PREMIUM',
        make: 'HONDA',
        model: 'ACCORD',
        yFrom: 2018,
        yTo: 2022,
        confidence: 92,
      },
      {
        sku: 'BRK-ECO-1363',
        oem: '13514783',
        interchange: 'ECO1363',
        brand: 'BrakeBest',
        tier: 'ECONOMY',
        make: 'HONDA',
        model: 'ACCORD',
        yFrom: 2018,
        yTo: 2022,
        confidence: 85,
      },
      {
        sku: 'ACD-PF63E',
        oem: '12684038',
        interchange: 'PF63',
        brand: 'ACDelco',
        tier: 'OEM',
        make: 'GMC',
        model: 'YUKON',
        yFrom: 2015,
        yTo: 2023,
        confidence: 99,
      },
      {
        sku: 'NAPA-BAT-H7',
        oem: 'H7',
        interchange: 'H7-AGM',
        brand: 'NAPA Legend',
        tier: 'PREMIUM',
        make: null,
        model: null,
        yFrom: null,
        yTo: null,
        confidence: 94,
      },
    ];

    for (const ic of interchangeSpecs) {
      const catId = catIdBySku.get(ic.sku) ?? null;
      await client.query(
        `INSERT INTO part_interchange_codes (
           shop_id, vendor_catalog_item_id, oem_part_number, interchange_sku,
           brand, brand_tier, year_from, year_to, make_norm, model_norm,
           source_type, confidence_score
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'SHOP_UPLOAD', $11)
         ON CONFLICT (
           shop_id,
           oem_part_norm,
           interchange_sku_norm,
           brand_tier,
           COALESCE(vendor_catalog_item_id, '00000000-0000-0000-0000-000000000000'::uuid)
         ) DO NOTHING`,
        [
          seed.shopAId,
          catId,
          ic.oem,
          ic.interchange,
          ic.brand,
          ic.tier,
          ic.yFrom,
          ic.yTo,
          ic.make,
          ic.model,
          ic.confidence,
        ],
      );
    }

    // Seed Marketplace POs (1 on-track WAITING_PARTS, 1 late PARTS_LATE, 2 historical RECEIVED w/ reviews)
    const closedRo8 = seed.shopARoIds[8] ?? seed.fiftyLineRoId;
    const closedRo17 = seed.shopARoIds[17] ?? seed.fiftyLineRoId;
    const closedRo26 = seed.shopARoIds[26] ?? seed.fiftyLineRoId;
    const closedRo35 = seed.shopARoIds[35] ?? seed.fiftyLineRoId;

    const poSpecs = [
      {
        idemKey: 'mkt-demo-on-track-1002',
        poNumber: 'MKT-1002-NAPA',
        roId: ro1002Id ?? null,
        vendorId: napaBranch.vendorId,
        branchId: napaBranch.id,
        status: 'SUBMITTED',
        deliveryMethod: 'HOTSHOT_VAN',
        tracking: 'NAPA-HS-88412',
        orderedOffset: '-15 minutes',
        promisedOffset: '+35 minutes',
        dispatchedOffset: '-10 minutes',
        deliveredOffset: null as string | null,
        slaStatus: 'PENDING',
        bps: napaBranch.bps,
        feeCents: 245,
        sku: 'NAPA-UP8521',
        brand: 'NAPA Adaptive',
        desc: 'NAPA Ultra Premium Adaptive Ceramic Front Brake Pad Set',
        qty: '2.0000',
        qtyRec: '0.0000',
        cost: 4900,
        lineStatus: 'OPEN',
        review: null as null | { rating: number; fitment: boolean; onTime: boolean; comeback: boolean; comment: string },
      },
      {
        idemKey: 'mkt-demo-late-1003',
        poNumber: 'MKT-1003-ORL',
        roId: ro1003Id ?? null,
        vendorId: oreillyBranch.vendorId,
        branchId: oreillyBranch.id,
        status: 'SUBMITTED',
        deliveryMethod: 'COURIER',
        tracking: 'ORL-VAN-44901',
        orderedOffset: '-75 minutes',
        promisedOffset: '-25 minutes',
        dispatchedOffset: '-50 minutes',
        deliveredOffset: null as string | null,
        slaStatus: 'LATE',
        bps: oreillyBranch.bps,
        feeCents: 116,
        sku: 'BOSCH-15109',
        brand: 'Bosch',
        desc: 'Bosch Premium Direct-Fit Heated Oxygen Sensor',
        qty: '1.0000',
        qtyRec: '0.0000',
        cost: 5800,
        lineStatus: 'OPEN',
        review: null as null | { rating: number; fitment: boolean; onTime: boolean; comeback: boolean; comment: string },
      },
      {
        idemKey: 'mkt-demo-hist-napa',
        poNumber: 'MKT-1009-HIST1',
        roId: closedRo8,
        vendorId: napaBranch.vendorId,
        branchId: napaBranch.id,
        status: 'RECEIVED',
        deliveryMethod: 'HOTSHOT_VAN',
        tracking: 'NAPA-HS-77101',
        orderedOffset: '-4 days 1 hour',
        promisedOffset: '-4 days',
        dispatchedOffset: '-4 days 30 minutes',
        deliveredOffset: '-4 days 5 minutes',
        slaStatus: 'ON_TIME',
        bps: napaBranch.bps,
        feeCents: 490,
        sku: 'NAPA-UP8521',
        brand: 'NAPA Adaptive',
        desc: 'NAPA Ultra Premium Adaptive Ceramic Front Brake Pad Set',
        qty: '4.0000',
        qtyRec: '4.0000',
        cost: 4900,
        lineStatus: 'RECEIVED',
        review: {
          rating: 5,
          fitment: true,
          onTime: true,
          comeback: false,
          comment: 'Driver arrived 5 minutes ahead of ETA with exact GM/Honda pad kit.',
        },
      },
      {
        idemKey: 'mkt-demo-hist-wp',
        poNumber: 'MKT-1018-HIST2',
        roId: closedRo17,
        vendorId: worldpacBranch.vendorId,
        branchId: worldpacBranch.id,
        status: 'RECEIVED',
        deliveryMethod: 'HOTSHOT_VAN',
        tracking: 'WP-SR-99210',
        orderedOffset: '-2 days 1 hour',
        promisedOffset: '-2 days',
        dispatchedOffset: '-2 days 30 minutes',
        deliveredOffset: '-2 days 4 minutes',
        slaStatus: 'ON_TIME',
        bps: worldpacBranch.bps,
        feeCents: 742,
        sku: 'BREMBO-09A82011',
        brand: 'Brembo',
        desc: 'Brembo UV Coated Vented Front Brake Rotor',
        qty: '3.0000',
        qtyRec: '3.0000',
        cost: 6200,
        lineStatus: 'RECEIVED',
        review: {
          rating: 4,
          fitment: true,
          onTime: true,
          comeback: false,
          comment: 'OEM-grade Brembo coated rotors matched VIN fitment on first delivery.',
        },
      },
    ];

    for (const po of poSpecs) {
      await client.query(
        `INSERT INTO purchase_orders (
           shop_id, po_number, ro_id, vendor_id, supplier_branch_id, idempotency_key,
           vendor_order_id, status, delivery_method, tracking_number,
           ordered_at, promised_eta_at, dispatched_at, delivered_at,
           sla_status, marketplace_commission_bps, estimated_marketplace_fee_cents, po_source
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           now() + ($11)::interval, now() + ($12)::interval, now() + ($13)::interval,
           CASE WHEN $14::text IS NULL THEN NULL ELSE now() + ($14)::interval END,
           $15, $16, $17, 'MARKETPLACE'
         )
         ON CONFLICT (shop_id, idempotency_key) DO NOTHING`,
        [
          seed.shopAId,
          po.poNumber,
          po.roId,
          po.vendorId,
          po.branchId,
          po.idemKey,
          po.poNumber,
          po.status,
          po.deliveryMethod,
          po.tracking,
          po.orderedOffset,
          po.promisedOffset,
          po.dispatchedOffset,
          po.deliveredOffset,
          po.slaStatus,
          po.bps,
          po.feeCents,
        ],
      );

      const poRow = await client.query<{ id: string }>(
        `SELECT id FROM purchase_orders WHERE shop_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [seed.shopAId, po.idemKey],
      );
      const poId = poRow.rows[0]!.id;

      const existingLines = await client.query<{ id: string }>(
        `SELECT id FROM po_lines WHERE shop_id = $1 AND po_id = $2 LIMIT 1`,
        [seed.shopAId, poId],
      );
      if (existingLines.rows.length === 0) {
        await client.query(
          `INSERT INTO po_lines (
             shop_id, po_id, sku, brand, description, qty_ordered, qty_received,
             unit_cost_cents, core_cost_cents, status, received_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, 0, $9,
             CASE WHEN $9 = 'RECEIVED' THEN now() - interval '2 days' ELSE NULL END
           )`,
          [seed.shopAId, poId, po.sku, po.brand, po.desc, po.qty, po.qtyRec, po.cost, po.lineStatus],
        );
      }

      if (po.review) {
        await client.query(
          `INSERT INTO supplier_part_reviews (
             shop_id, vendor_id, supplier_branch_id, purchase_order_id, reviewer_user_id,
             rating, fitment_ok, delivery_on_time, comeback_flag, comment
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (shop_id, purchase_order_id) DO NOTHING`,
          [
            seed.shopAId,
            po.vendorId,
            po.branchId,
            poId,
            seed.advisorAId,
            po.review.rating,
            po.review.fitment,
            po.review.onTime,
            po.review.comeback,
            po.review.comment,
          ],
        );
      }
    }

    // Seed 5 Job Intel Playbooks (Honda Accord, GMC Yukon, Toyota 4Runner, P0420, P0171)
    const playbookSpecs = [
      {
        make: 'Honda',
        model: 'Accord',
        yearFrom: 2018,
        yearTo: 2022,
        engine: '1.5L Turbo I4',
        dtc: null as string | null,
        keyword: 'front brake pad rotor service',
        title: '2018-2022 Honda Accord Front Brake Pad & Rotor Overhaul',
        causes: [
          'Worn front ceramic pads (< 3mm) with rotor thickness variation causing pedal pulsation',
          'Dry or seized lower caliper slide pin bushings causing uneven inner pad taper',
        ],
        gotchas: [
          'Inspect lower caliper slide pin rubber dampening sleeves; replace swollen bushings to prevent drag.',
          'Use impact driver on JIS rotor retaining screws to avoid stripping before rotor removal.',
        ],
        companions: [
          { sku: 'ACD-17D1363CH', description: 'Front Brake Hardware & Abutment Clip Kit', qty: 1, reason: 'Replace corroded stainless abutment clips' },
          { sku: null, description: 'High-Temp Silicone Caliper Slide Grease', qty: 1, reason: 'Prevents pin seizure' },
        ],
        steps: [
          'Measure lateral rotor runout after hub wire-brush cleaning (< 0.002 in target).',
          'Torque caliper bracket bolts and wheel lug nuts to OEM spec with calibrated wrench.',
          'Perform electronic parking brake / VSA road-test bed-in verification.',
        ],
        hours: '1.80',
        sourceType: 'SHOP_AUTHORED',
        attribution: null as string | null,
        verifiedCount: 4,
      },
      {
        make: 'GMC',
        model: 'Yukon',
        yearFrom: 2015,
        yearTo: 2020,
        engine: '6.2L EcoTec3 V8',
        dtc: 'P0300',
        keyword: 'p0300 misfire parasitic battery draw',
        title: 'GMC Yukon 6.2L P0300 Misfire & Parasitic Draw Checklist',
        causes: [
          'Active Fuel Management (AFM/DOD) lifter collapse or sticky VLOM solenoid on bank 1/2',
          'Carbon-tracked spark plug wires or failing ignition coil under load',
          'Telematics/BCM wake loop keeping bus awake (> 50 mA sleep draw after 20 min)',
        ],
        gotchas: [
          'Always verify battery state-of-health (> 600 CCA) and voltage-drop test negative ground cable before pulling valve covers.',
          'Perform relative compression & cylinder misfire counter graph before quoting AFM lifter tear-down.',
        ],
        companions: [
          { sku: 'ACD-41-110', description: 'ACDelco Iridium Spark Plug (Set of 8)', qty: 8, reason: 'Inspect/replace fouled plugs during misfire diag' },
        ],
        steps: [
          'Record cold-start misfire counters on cylinders 1, 4, 6, 7 (AFM cylinders).',
          'Measure parasitic draw via fuse-voltage-drop chart without waking modules.',
        ],
        hours: '1.50',
        sourceType: 'SHOP_AUTHORED',
        attribution: null as string | null,
        verifiedCount: 3,
      },
      {
        make: 'Toyota',
        model: '4Runner',
        yearFrom: 2014,
        yearTo: 2024,
        engine: '4.0L V6',
        dtc: null as string | null,
        keyword: 'front brake pulsation 45k service',
        title: 'Toyota 4Runner Front Brake Pulsation & 4-Piston Caliper Inspection',
        causes: [
          'Thermal hot-spots on front vented rotors from highway descent braking',
          'Seized inboard caliper piston on 4-piston fixed front caliper',
        ],
        gotchas: [
          'Check all four pistons on fixed front caliper move smoothly before pressing pads; add 0.5h if rust-seized.',
          'Inspect front wheel bearing play while rotor is off to avoid repeat pulsation comeback.',
        ],
        companions: [
          { sku: 'BREMBO-09A82011', description: 'Coated Front Vented Brake Rotors (Pair)', qty: 2, reason: 'Prevents hub flange rust jacking' },
        ],
        steps: [
          'Verify caliper piston retraction force and dust boot integrity on both sides.',
          'Clean hub mounting face to bare metal and torque lug nuts in star pattern.',
        ],
        hours: '2.00',
        sourceType: 'SHOP_AUTHORED',
        attribution: null as string | null,
        verifiedCount: 2,
      },
      {
        make: null as string | null,
        model: null as string | null,
        yearFrom: null as number | null,
        yearTo: null as number | null,
        engine: null as string | null,
        dtc: 'P0420',
        keyword: 'p0420 catalyst efficiency emissions',
        title: 'Generic OBD-II P0420 Catalyst Efficiency Pre-Quote Verification',
        causes: [
          'Aged catalytic converter oxygen storage capacity degradation',
          'Upstream exhaust manifold or flex-pipe gasket leak skewing downstream O2 readings',
          'Sluggish or contaminated upstream air/fuel ratio sensor',
        ],
        gotchas: [
          'NEVER quote a catalytic converter before smoke-testing exhaust flange & verifying upstream A/F response.',
          'In California (CA BAR), verify CARB Executive Order (EO) part number eligibility before ordering.',
        ],
        companions: [
          { sku: 'BOSCH-15109', description: 'Downstream Heated Oxygen Sensor (Verify Bank 1)', qty: 1, reason: 'Rule out slow O2 switching' },
        ],
        steps: [
          'Graph B1S1 vs B1S2 voltage at 2,500 RPM steady cruise after full warm-up.',
          'Inspect exhaust gaskets and check for stored P0171/P0300 upstream faults.',
        ],
        hours: '1.20',
        sourceType: 'NHTSA_DERIVED',
        attribution: 'NHTSA / SAE J2012 Public Diagnostic Baseline',
        verifiedCount: 5,
      },
      {
        make: null as string | null,
        model: null as string | null,
        yearFrom: null as number | null,
        yearTo: null as number | null,
        engine: null as string | null,
        dtc: 'P0171',
        keyword: 'p0171 system too lean vacuum leak',
        title: 'Generic OBD-II P0171 System Too Lean Smoke & Fuel Trim Diagnostic',
        causes: [
          'Unmetered air leak at cracked rubber intake boot, PCV hose, or intake manifold gasket',
          'Contaminated MAF sensor wire reading low airflow',
          'Weak fuel pump pressure or restricted fuel filter under high load',
        ],
        gotchas: [
          'Compare LTFT at idle vs 2,500 RPM: high idle trim that drops at RPM points to vacuum leak; rising trim points to fuel/MAF.',
          'Always quote intake smoke test + fuel pressure check together (~1.4h diag).',
        ],
        companions: [
          { sku: null, description: 'Intake Air Boot & PCV Breather Hose Inspection', qty: 1, reason: 'Common hairline split underside' },
        ],
        steps: [
          'Record STFT + LTFT at idle and 2,500 RPM.',
          'Smoke-test intake tract at 1 psi and inspect MAF grams/sec at idle.',
        ],
        hours: '1.40',
        sourceType: 'SHOP_AUTHORED',
        attribution: null as string | null,
        verifiedCount: 4,
      },
    ];

    for (const pb of playbookSpecs) {
      const existingPb = await client.query<{ id: string }>(
        `SELECT id FROM job_intel_playbooks WHERE shop_id = $1 AND title = $2 LIMIT 1`,
        [seed.shopAId, pb.title],
      );
      if (existingPb.rows.length === 0) {
        await client.query(
          `INSERT INTO job_intel_playbooks (
             shop_id, make, model, year_from, year_to, engine_pattern, dtc_code,
             job_keyword, title, likely_causes_jsonb, pre_bid_gotchas,
             companion_parts_jsonb, tech_steps_jsonb, typical_hours,
             source_type, attribution_text, verified_count, last_verified_at,
             last_verified_by_user_id, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10::jsonb, $11::text[],
             $12::jsonb, $13::jsonb, $14,
             $15, $16, $17, now(), $18, $18
           )`,
          [
            seed.shopAId,
            pb.make,
            pb.model,
            pb.yearFrom,
            pb.yearTo,
            pb.engine,
            pb.dtc,
            pb.keyword,
            pb.title,
            JSON.stringify(pb.causes),
            pb.gotchas,
            JSON.stringify(pb.companions),
            JSON.stringify(pb.steps),
            pb.hours,
            pb.sourceType,
            pb.attribution,
            pb.verifiedCount,
            seed.techAId,
          ],
        );
      }
    }

    // Seed 4 historical completed jobs + JOB_WORK tech_time_entries for empirical labor time learning
    const histRos = [
      { roId: closedRo8, minutes: 118 },
      { roId: closedRo17, minutes: 126 },
      { roId: closedRo26, minutes: 134 },
      { roId: closedRo35, minutes: 142 },
    ];
    for (let idx = 0; idx < histRos.length; idx++) {
      const entry = histRos[idx]!;
      const existingJob = await client.query<{ id: string }>(
        `SELECT id FROM jobs WHERE shop_id = $1 AND ro_id = $2 AND title = 'Front Brake Pad & Rotor Service' LIMIT 1`,
        [seed.shopAId, entry.roId],
      );
      let histJobId = existingJob.rows[0]?.id;
      if (!histJobId) {
        histJobId = (
          await client.query<{ id: string }>(
            `INSERT INTO jobs (
               shop_id, ro_id, title, tech_user_id, approval_status, work_status, sort_order
             ) VALUES ($1, $2, 'Front Brake Pad & Rotor Service', $3, 'AUTHORIZED', 'COMPLETED', 2)
             RETURNING id`,
            [seed.shopAId, entry.roId, seed.techAId],
          )
        ).rows[0]!.id;

        await client.query(
          `INSERT INTO line_items (
             shop_id, ro_id, job_id, line_type, part_condition, description,
             qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
             line_subtotal_cents, is_taxable, tax_category, labor_rate_cents, tech_user_id, sort_order
           ) VALUES (
             $1, $2, $3, 'REPAIR_LABOR', 'NONE', 'Front Brake Pad & Rotor Service Labor',
             '1.0000', '1.50', '1.50', 0, 18500,
             27750, false, 'LABOR', 18500, $4, 1
           )`,
          [seed.shopAId, entry.roId, histJobId, seed.techAId],
        );
      }

      const existingTime = await client.query<{ id: string }>(
        `SELECT id FROM tech_time_entries WHERE shop_id = $1 AND job_id = $2 AND entry_kind = 'JOB_WORK' LIMIT 1`,
        [seed.shopAId, histJobId],
      );
      if (existingTime.rows.length === 0) {
        await client.query(
          `INSERT INTO tech_time_entries (
             shop_id, tech_user_id, entry_kind, ro_id, job_id,
             started_at, ended_at, clocked_minutes, flagged_hours
           ) VALUES (
             $1, $2, 'JOB_WORK', $3, $4,
             now() - make_interval(days => $5::int + 2),
             now() - make_interval(days => $5::int + 2) + make_interval(mins => $6::int),
             $6::int, '1.50'
           )`,
          [seed.shopAId, seed.techAId, entry.roId, histJobId, idx, entry.minutes],
        );
      }
    }

    // -------------------------------------------------------------------------
    // V1.8 Demo Extras: 15 Popular Objective Vehicle Mechanical Quick-Specs
    // -------------------------------------------------------------------------
    const quickSpecs = [
      {
        yearFrom: 2018,
        yearTo: 2022,
        make: 'Honda',
        model: 'Accord',
        engine: '1.5L Turbo I4',
        oilViscosity: '0W-20 Full Synthetic',
        oilCapacityQuarts: '3.7',
        oilFilterPart: 'Honda 15400-PLM-A02 / WIX 57356',
        drainPlugTorque: 29,
        lugNutTorque: 80,
        psiFront: 32,
        psiRear: 32,
        coolant: 'Honda Type 2 Blue OAT',
        plugGap: '0.030',
        bci: '51R',
        notes: 'Verify washer crush ring replacement on aluminum oil pan.',
      },
      {
        yearFrom: 2016,
        yearTo: 2021,
        make: 'Honda',
        model: 'Civic',
        engine: '2.0L I4',
        oilViscosity: '0W-20 Full Synthetic',
        oilCapacityQuarts: '4.4',
        oilFilterPart: 'Honda 15400-PLM-A02 / WIX 57356',
        drainPlugTorque: 29,
        lugNutTorque: 80,
        psiFront: 32,
        psiRear: 32,
        coolant: 'Honda Type 2 Blue OAT',
        plugGap: '0.044',
        bci: '51R',
        notes: 'Standard naturally aspirated K20C2 maintenance specs.',
      },
      {
        yearFrom: 2017,
        yearTo: 2022,
        make: 'Honda',
        model: 'CR-V',
        engine: '1.5L Turbo I4',
        oilViscosity: '0W-20 Full Synthetic',
        oilCapacityQuarts: '3.7',
        oilFilterPart: 'Honda 15400-PLM-A02 / WIX 57356',
        drainPlugTorque: 29,
        lugNutTorque: 80,
        psiFront: 33,
        psiRear: 30,
        coolant: 'Honda Type 2 Blue OAT',
        plugGap: '0.030',
        bci: '51R',
        notes: 'Reset Maintenance Minder A/B after oil service.',
      },
      {
        yearFrom: 2018,
        yearTo: 2024,
        make: 'Toyota',
        model: 'Camry',
        engine: '2.5L I4',
        oilViscosity: '0W-16 Full Synthetic',
        oilCapacityQuarts: '4.8 qt',
        oilFilterPart: 'Toyota 90915-YZZN1 / WIX WL10332',
        drainPlugTorque: 27,
        lugNutTorque: 76,
        psiFront: 35,
        psiRear: 35,
        coolant: 'Toyota Super Long Life Pink',
        plugGap: '0.043',
        bci: 'H5 (47)',
        notes: 'A25A-FKS requires 0W-16 ILSAC GF-6B.',
      },
      {
        yearFrom: 2019,
        yearTo: 2024,
        make: 'Toyota',
        model: 'RAV4',
        engine: '2.5L I4',
        oilViscosity: '0W-16 Full Synthetic',
        oilCapacityQuarts: '4.8 qt',
        oilFilterPart: 'Toyota 90915-YZZN1 / WIX WL10332',
        drainPlugTorque: 27,
        lugNutTorque: 76,
        psiFront: 35,
        psiRear: 35,
        coolant: 'Toyota Super Long Life Pink',
        plugGap: '0.043',
        bci: 'H5 (47)',
        notes: 'Check AWD rear differential & transfer case every 30k severe.',
      },
      {
        yearFrom: 2016,
        yearTo: 2023,
        make: 'Toyota',
        model: 'Tacoma',
        engine: '3.5L V6',
        oilViscosity: '0W-20 Full Synthetic',
        oilCapacityQuarts: '6.2 qt',
        oilFilterPart: 'Toyota 04152-YZZA1 / WIX 57047',
        drainPlugTorque: 30,
        lugNutTorque: 83,
        psiFront: 30,
        psiRear: 30,
        coolant: 'Toyota Super Long Life Pink',
        plugGap: '0.043',
        bci: '24F / 27F',
        notes: 'Cartridge housing torque 18 ft-lb; replace both housing O-rings.',
      },
      {
        yearFrom: 2014,
        yearTo: 2024,
        make: 'Toyota',
        model: '4Runner',
        engine: '4.0L V6',
        oilViscosity: '0W-20 Full Synthetic',
        oilCapacityQuarts: '6.6 qt',
        oilFilterPart: 'Toyota 04152-YZZA5 / WIX 57173',
        drainPlugTorque: 30,
        lugNutTorque: 83,
        psiFront: 32,
        psiRear: 32,
        coolant: 'Toyota Super Long Life Pink',
        plugGap: '0.043',
        bci: '24F / 27F',
        notes: 'Inspect front skid plate bolts before lowering.',
      },
      {
        yearFrom: 2015,
        yearTo: 2020,
        make: 'GMC',
        model: 'Yukon',
        engine: '6.2L EcoTec3 V8',
        oilViscosity: '0W-20 dexos1 Full Synthetic',
        oilCapacityQuarts: '8.0 qt',
        oilFilterPart: 'ACDelco PF63 / PF63E',
        drainPlugTorque: 18,
        lugNutTorque: 140,
        psiFront: 35,
        psiRear: 35,
        coolant: 'ACDelco Dex-Cool Orange',
        plugGap: '0.040',
        bci: 'H7 (94R)',
        notes: '8.0 qt fill with filter; 22-inch wheels also use 140 ft-lb lug torque.',
      },
      {
        yearFrom: 2020,
        yearTo: 2024,
        make: 'Chevrolet',
        model: 'Silverado 2500HD',
        engine: '6.6L Duramax V8 Turbo Diesel',
        oilViscosity: '15W-40 CK-4 Diesel',
        oilCapacityQuarts: '10.0 qt',
        oilFilterPart: 'ACDelco PF26 / Fuel TP1015',
        drainPlugTorque: 18,
        lugNutTorque: 140,
        psiFront: 60,
        psiRear: 80,
        coolant: 'ACDelco Dex-Cool Orange',
        plugGap: null,
        bci: 'H7 (Dual)',
        notes: 'Fleet HD tire placard: 60 PSI front / 80 PSI rear; dual AGM batteries.',
      },
      {
        yearFrom: 2019,
        yearTo: 2024,
        make: 'Chevrolet',
        model: 'Silverado 1500',
        engine: '5.3L EcoTec3 V8',
        oilViscosity: '0W-20 dexos1 Full Synthetic',
        oilCapacityQuarts: '8.0 qt',
        oilFilterPart: 'ACDelco PF63 / PF63E',
        drainPlugTorque: 18,
        lugNutTorque: 140,
        psiFront: 35,
        psiRear: 35,
        coolant: 'ACDelco Dex-Cool Orange',
        plugGap: '0.040',
        bci: 'H7 (94R)',
        notes: 'Reset oil life monitor via DIC after service.',
      },
      {
        yearFrom: 2018,
        yearTo: 2023,
        make: 'Ford',
        model: 'F-150',
        engine: '3.5L EcoBoost V6',
        oilViscosity: '5W-30 Full Synthetic',
        oilCapacityQuarts: '6.0 qt',
        oilFilterPart: 'Motorcraft FL-500S / WIX 57502',
        drainPlugTorque: 20,
        lugNutTorque: 150,
        psiFront: 35,
        psiRear: 35,
        coolant: 'Motorcraft Yellow VC-13-G',
        plugGap: '0.030',
        bci: 'H6 (48)',
        notes: 'Quarter-turn composite drain plug on newer pans — inspect O-ring.',
      },
      {
        yearFrom: 2020,
        yearTo: 2024,
        make: 'Subaru',
        model: 'Outback',
        engine: '2.4L Turbo Boxer',
        oilViscosity: '0W-20 Full Synthetic',
        oilCapacityQuarts: '4.8 qt',
        oilFilterPart: 'Subaru 15208AA170 / WIX 57055',
        drainPlugTorque: 31,
        lugNutTorque: 89,
        psiFront: 35,
        psiRear: 33,
        coolant: 'Subaru Super Coolant Blue',
        plugGap: '0.028',
        bci: '35',
        notes: 'Do not confuse engine oil drain plug with adjacent CVT drain plug.',
      },
      {
        yearFrom: 2019,
        yearTo: 2024,
        make: 'BMW',
        model: '3 Series',
        engine: '2.0L TwinPower Turbo I4',
        oilViscosity: '0W-20 BMW LL-17FE+',
        oilCapacityQuarts: '5.5 qt',
        oilFilterPart: 'Mahle OX 813/1 / Mann HU 6014/1 z',
        drainPlugTorque: 18,
        lugNutTorque: 103,
        psiFront: 32,
        psiRear: 35,
        coolant: 'BMW HT-12 Green',
        plugGap: '0.028',
        bci: 'H8 (49)',
        notes: 'Electronic oil level check via iDrive after warm-up; M14x1.25 wheel bolts 103 ft-lb.',
      },
      {
        yearFrom: 2019,
        yearTo: 2024,
        make: 'Ram',
        model: '1500',
        engine: '5.7L HEMI V8',
        oilViscosity: '5W-20 Full Synthetic',
        oilCapacityQuarts: '7.0 qt',
        oilFilterPart: 'Mopar MO-339 / WIX 57060',
        drainPlugTorque: 25,
        lugNutTorque: 130,
        psiFront: 39,
        psiRear: 39,
        coolant: 'Mopar OAT Purple 10-Year',
        plugGap: '0.043',
        bci: 'H7 (94R)',
        notes: '16 spark plugs (2 per cylinder) on 5.7L HEMI.',
      },
      {
        yearFrom: 2020,
        yearTo: 2024,
        make: 'Hyundai',
        model: 'Sonata',
        engine: '2.5L I4',
        oilViscosity: '0W-20 Full Synthetic',
        oilCapacityQuarts: '6.1 qt',
        oilFilterPart: 'Hyundai 26350-2S000 / WIX WL10516',
        drainPlugTorque: 29,
        lugNutTorque: 88,
        psiFront: 35,
        psiRear: 35,
        coolant: 'Hyundai Pink / Green Phosphate OAT',
        plugGap: '0.039',
        bci: 'H5 (47)',
        notes: 'Cartridge filter assembly under front lower splash shield.',
      },
    ];

    for (const spec of quickSpecs) {
      await client.query(
        `INSERT INTO vehicle_service_specs (
           year_from, year_to, make, model, engine,
           oil_viscosity, oil_capacity_quarts, oil_filter_part,
           drain_plug_torque_ft_lb, lug_nut_torque_ft_lb,
           tire_psi_front, tire_psi_rear, coolant_spec,
           spark_plug_gap_in, battery_bci_group, notes
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8,
           $9, $10,
           $11, $12, $13,
           $14, $15, $16
         )
         ON CONFLICT (lower(make), lower(model), year_from, year_to, coalesce(lower(engine), '')) DO NOTHING`,
        [
          spec.yearFrom,
          spec.yearTo,
          spec.make,
          spec.model,
          spec.engine,
          spec.oilViscosity,
          spec.oilCapacityQuarts,
          spec.oilFilterPart,
          spec.drainPlugTorque,
          spec.lugNutTorque,
          spec.psiFront,
          spec.psiRear,
          spec.coolant,
          spec.plugGap,
          spec.bci,
          spec.notes,
        ],
      );
    }

    // -------------------------------------------------------------------------
    // V1.9 Demo Extras: Shop Amenities, Public Mechanic Profiles, 6 Verified
    // Customer Reviews, and Completed RO Portal Review Token
    // -------------------------------------------------------------------------
    await client.query(
      `UPDATE shops
       SET amenities_jsonb = $1::jsonb,
           business_hours_jsonb = $2::jsonb
       WHERE id = $3`,
      [
        JSON.stringify(['WIFI', 'WAITER_LOUNGE', 'AFTER_HOURS_DROP', 'SHUTTLE']),
        JSON.stringify({
          mon: '08:00-17:00',
          tue: '08:00-17:00',
          wed: '08:00-17:00',
          thu: '08:00-17:00',
          fri: '08:00-17:00',
          sat: '08:30-14:00',
          sun: null,
        }),
        seed.shopAId,
      ],
    );

    const existingMarcus = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE lower(btrim(email)) = 'marcus@shopa.local' LIMIT 1`,
    );
    let marcusTechId = existingMarcus.rows[0]?.id;
    if (!marcusTechId) {
      marcusTechId = (
        await client.query<{ id: string }>(
          `INSERT INTO users (
             organization_id, shop_id, email, password_hash, full_name,
             hourly_base_rate_cents, flat_rate_cents, is_active
           ) VALUES (
             $1, $2, 'marcus@shopa.local', '$argon2id$v=19$m=65536,t=3,p=4$dummyhashMarcus',
             'Marcus Reyes', 2900, 4600, true
           ) RETURNING id`,
          [seed.orgAId, seed.shopAId],
        )
      ).rows[0]!.id;
    }

    const techRoleRow = await client.query<{ id: string }>(
      `SELECT id FROM roles WHERE shop_id IS NULL AND code = 'TECH' LIMIT 1`,
    );
    const techRoleId = techRoleRow.rows[0]?.id;
    if (techRoleId) {
      await client.query(
        `INSERT INTO user_shop_roles (shop_id, user_id, role_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (shop_id, user_id, role_id) DO NOTHING`,
        [seed.shopAId, marcusTechId, techRoleId],
      );
    }

    await client.query(
      `INSERT INTO mechanic_profiles (
         shop_id, user_id, display_name, title, bio, years_experience,
         ase_certifications, specialties, avatar_color, is_public, accepting_requests
       ) VALUES
       ($1, $2, 'Casey C.', 'Master Diagnostic & Brake Specialist',
        'ASE Master technician focused on factory-grade electrical pinout diagnostics, GM/Asian drivability, and precision brake service.',
        11, '["MASTER_A1_A8","L1","A5","A6","A8"]'::jsonb,
        '["Brakes & Suspension","Check Engine & Electrical","GM / Asian Imports"]'::jsonb,
        '#1D4ED8', true, true),
       ($1, $3, 'Marcus R.', 'Hybrid & Underbody Specialist',
        'High-voltage hybrid/EV safety certified technician specializing in suspension geometry, HVAC performance, and scheduled maintenance.',
        8, '["A4","A5","A7","L3"]'::jsonb,
        '["Hybrid & EV Systems","A/C & Cooling","Steering & Alignment"]'::jsonb,
        '#0F766E', true, true)
       ON CONFLICT (shop_id, user_id) DO NOTHING`,
      [seed.shopAId, seed.techAId, marcusTechId],
    );

    const closedRo44 = seed.shopARoIds[44] ?? seed.fiftyLineRoId;
    const closedRo53 = seed.shopARoIds[53] ?? seed.fiftyLineRoId;
    const closedRo62 = seed.shopARoIds[62] ?? seed.fiftyLineRoId;

    const reviewSpecs = [
      {
        roId: closedRo17,
        techId: seed.techAId,
        overall: 5,
        comm: 5,
        transp: 5,
        work: 5,
        time: 5,
        reviewer: 'Elena V.',
        vehicle: '2019 Honda Accord',
        service: 'Front Brake Pad & Rotor Service',
        comment: 'Photo inspection made everything crystal clear before I approved. Finished 20 minutes early!',
        response: 'Thank you Elena! Glad the digital brake photos helped.',
      },
      {
        roId: closedRo26,
        techId: seed.techAId,
        overall: 5,
        comm: 5,
        transp: 5,
        work: 5,
        time: 4,
        reviewer: 'David K.',
        vehicle: '2018 GMC Yukon',
        service: 'P0300 Misfire & Electrical Diagnostic',
        comment: 'Casey pinpointed a cracked intake gasket instead of guessing with parts. Saved me hundreds.',
        response: null as string | null,
      },
      {
        roId: closedRo35,
        techId: marcusTechId,
        overall: 5,
        comm: 5,
        transp: 5,
        work: 5,
        time: 5,
        reviewer: 'Sarah B.',
        vehicle: '2021 Toyota 4Runner',
        service: '45k Service & Brake Inspection',
        comment: 'Zero surprise fees on pickup — final invoice matched the written estimate to the penny.',
        response: null as string | null,
      },
      {
        roId: closedRo44,
        techId: marcusTechId,
        overall: 5,
        comm: 4,
        transp: 5,
        work: 5,
        time: 5,
        reviewer: 'Rachel K.',
        vehicle: '2020 Subaru Outback',
        service: 'A/C Performance & Cabin Filter Service',
        comment: 'Ice cold A/C again and Marcus showed the old cabin filter and pressure readings in the DVI.',
        response: null as string | null,
      },
      {
        roId: closedRo53,
        techId: seed.techAId,
        overall: 4,
        comm: 5,
        transp: 5,
        work: 5,
        time: 4,
        reviewer: 'Frank M.',
        vehicle: '1969 Chevrolet Camaro',
        service: 'Ignition Timing & Cooling Check',
        comment: 'Took real care with a classic big-block and documented compression numbers cleanly.',
        response: null as string | null,
      },
      {
        roId: closedRo62,
        techId: marcusTechId,
        overall: 5,
        comm: 5,
        transp: 5,
        work: 5,
        time: 5,
        reviewer: 'Travis H.',
        vehicle: '2022 Chevrolet Silverado 2500HD',
        service: 'Fleet Diesel Maintenance & Brake Check',
        comment: 'Fast turnaround for our crew truck with Net-30 fleet billing ready at checkout.',
        response: null as string | null,
      },
    ];

    for (const rv of reviewSpecs) {
      await client.query(
        `INSERT INTO customer_reviews (
           shop_id, ro_id, tech_user_id,
           overall_rating, communication_rating, transparency_rating,
           workmanship_rating, timeliness_rating,
           reviewer_display_name, vehicle_summary, service_summary,
           comment, shop_response_text, shop_responded_at,
           is_verified_ro, is_published
         ) VALUES (
           $1, $2, $3,
           $4, $5, $6, $7, $8,
           $9, $10, $11,
           $12, $13, CASE WHEN $13::text IS NOT NULL THEN now() - interval '1 day' ELSE NULL END,
           true, true
         )
         ON CONFLICT (shop_id, ro_id) DO NOTHING`,
        [
          seed.shopAId,
          rv.roId,
          rv.techId,
          rv.overall,
          rv.comm,
          rv.transp,
          rv.work,
          rv.time,
          rv.reviewer,
          rv.vehicle,
          rv.service,
          rv.comment,
          rv.response,
        ],
      );
    }

    // Completed CLOSED RO review portal token on closedRo8 (unreviewed so /approve/:token can submit a new review)
    const completedRevSnap = { roNumber: 1009, completed: true, complianceProfile: 'CA_BAR' };
    const completedRevHash = createHash('sha256')
      .update(JSON.stringify(completedRevSnap))
      .digest('hex');
    const existingRev8 = await client.query<{ id: string }>(
      `SELECT id FROM ro_revisions WHERE shop_id = $1 AND ro_id = $2 ORDER BY revision_number DESC LIMIT 1`,
      [seed.shopAId, closedRo8],
    );
    let rev8Id = existingRev8.rows[0]?.id;
    if (!rev8Id) {
      rev8Id = (
        await client.query<{ id: string }>(
          `INSERT INTO ro_revisions (
             shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
             authorized_ceiling_cents, labor_subtotal_cents, grand_total_cents, created_by_user_id
           ) VALUES (
             $1, $2, 1, 'INITIAL_ESTIMATE', 'AUTHORIZED', $3::jsonb, $4,
             27750, 27750, 27750, $5
           ) RETURNING id`,
          [seed.shopAId, closedRo8, JSON.stringify(completedRevSnap), completedRevHash, seed.advisorAId],
        )
      ).rows[0]!.id;
    }

    const rawCompletedReviewToken = 'shopA_completed_ro_review_token_seed_value';
    const completedReviewTokenHash = createHash('sha256')
      .update(rawCompletedReviewToken)
      .digest();
    await client.query(
      `INSERT INTO approval_tokens (shop_id, ro_id, ro_revision_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '30 days')
       ON CONFLICT (token_hash) DO NOTHING`,
      [seed.shopAId, closedRo8, rev8Id, completedReviewTokenHash],
    );

    // -------------------------------------------------------------------------
    // V1.10 Demo Extras: Scheduler Holidays, Staggered Shifts, Pending PTO,
    // Marketing Opt-Ins, Promo Coupons, Automation Rules & Attributed Campaign
    // -------------------------------------------------------------------------

    // 1. Future holiday (> 30 days out so near-term slots stay 100% open)
    await client.query(
      `INSERT INTO shop_schedule_exceptions (
         shop_id, exception_date, exception_type, label, notes, created_by_user_id
       ) VALUES (
         $1,
         (now() AT TIME ZONE 'America/Los_Angeles')::date + 45,
         'CLOSED',
         'Shop Appreciation & Equipment Calibration Day',
         'Annual shop closure for alignment rack calibration and team appreciation.',
         $2
       ) ON CONFLICT (shop_id, exception_date) DO NOTHING`,
      [seed.shopAId, seed.advisorAId],
    );

    // 2. Staggered Employee Weekly Schedules (12:00-13:00 vs 14:00-15:00 lunch so >=1 tech is free every slot)
    const scheduleRows: Array<{
      userId: string;
      dow: number;
      working: boolean;
      start: string;
      end: string;
      lunchStart: string | null;
      lunchEnd: string | null;
      bay: string;
    }> = [];

    for (let dow = 0; dow <= 6; dow++) {
      if (dow === 0) {
        scheduleRows.push({
          userId: seed.techAId,
          dow,
          working: false,
          start: '08:00:00',
          end: '17:00:00',
          lunchStart: null,
          lunchEnd: null,
          bay: 'Bay 1',
        });
        scheduleRows.push({
          userId: marcusTechId,
          dow,
          working: false,
          start: '08:30:00',
          end: '17:30:00',
          lunchStart: null,
          lunchEnd: null,
          bay: 'Bay 2',
        });
      } else if (dow === 6) {
        scheduleRows.push({
          userId: seed.techAId,
          dow,
          working: true,
          start: '08:30:00',
          end: '14:00:00',
          lunchStart: null,
          lunchEnd: null,
          bay: 'Bay 1',
        });
        scheduleRows.push({
          userId: marcusTechId,
          dow,
          working: true,
          start: '08:30:00',
          end: '14:00:00',
          lunchStart: null,
          lunchEnd: null,
          bay: 'Bay 2',
        });
      } else {
        scheduleRows.push({
          userId: seed.techAId,
          dow,
          working: true,
          start: '08:00:00',
          end: '17:00:00',
          lunchStart: '12:00:00',
          lunchEnd: '13:00:00',
          bay: 'Bay 1',
        });
        scheduleRows.push({
          userId: marcusTechId,
          dow,
          working: true,
          start: '08:30:00',
          end: '17:30:00',
          lunchStart: '14:00:00',
          lunchEnd: '15:00:00',
          bay: 'Bay 2',
        });
      }
    }

    for (const s of scheduleRows) {
      await client.query(
        `INSERT INTO employee_weekly_schedules (
           shop_id, user_id, day_of_week, is_working,
           shift_start_local, shift_end_local, lunch_start_local, lunch_end_local, primary_bay_label
         ) VALUES ($1, $2, $3, $4, $5::time, $6::time, $7::time, $8::time, $9)
         ON CONFLICT (shop_id, user_id, day_of_week) DO NOTHING`,
        [
          seed.shopAId,
          s.userId,
          s.dow,
          s.working,
          s.start,
          s.end,
          s.lunchStart,
          s.lunchEnd,
          s.bay,
        ],
      );
    }

    // 3. Pending PTO request (> 21d out so near-term slots remain open)
    await client.query(
      `INSERT INTO employee_time_off (
         shop_id, user_id, start_date, end_date, time_off_type, status, reason
       )
       SELECT
         $1, $2,
         (now() AT TIME ZONE 'America/Los_Angeles')::date + 25,
         (now() AT TIME ZONE 'America/Los_Angeles')::date + 26,
         'VACATION',
         'PENDING',
         'Long weekend family trip (Bay 2 covered by Casey)'
       WHERE NOT EXISTS (
         SELECT 1 FROM employee_time_off
         WHERE shop_id = $1 AND user_id = $2
           AND start_date = (now() AT TIME ZONE 'America/Los_Angeles')::date + 25
       )`,
      [seed.shopAId, marcusTechId],
    );

    // 4. Explicit Marketing Opt-Ins on 3 Shop A demo customers + deterministic unsubscribe hashes
    const elenaMarketingUnsubHash = createHash('sha256')
      .update('shopA_marketing_unsub_token_seed_value')
      .digest();
    const kellerUnsubHash = createHash('sha256')
      .update('shopA_unsub_elena_seed_token_value')
      .digest();
    const bennettUnsubHash = createHash('sha256')
      .update('shopA_unsub_bennett_seed_token_value')
      .digest();

    const optedInSeedCustomers = [
      { id: seed.customerAId, tokenHash: elenaMarketingUnsubHash },
      { id: keller.customerId, tokenHash: kellerUnsubHash },
      { id: bennett.customerId, tokenHash: bennettUnsubHash },
    ];
    for (const c of optedInSeedCustomers) {
      await client.query(
        `UPDATE customers
         SET marketing_sms_opt_in = true,
             marketing_email_opt_in = true,
             marketing_opt_in_updated_at = COALESCE(marketing_opt_in_updated_at, now()),
             unsubscribe_token_hash = COALESCE(unsubscribe_token_hash, $1)
         WHERE id = $2 AND shop_id = $3`,
        [c.tokenHash, c.id, seed.shopAId],
      );
    }

    // 5. Promo Coupons (BRAKE25 & OIL15 on storefront)
    await client.query(
      `INSERT INTO promo_coupons (
         shop_id, code, title, description, discount_type, discount_value,
         min_ro_subtotal_cents, max_discount_cents, applies_to_scope,
         expires_at, max_redemptions, redemption_count, show_on_storefront, is_active, created_by_user_id
       ) VALUES
       (
         $1, 'BRAKE25', '$25 Off Brake Pad & Rotor Service',
         'Valid on front or rear pad/rotor service totaling $150 or more before tax.',
         'FIXED_CENTS', 2500, 15000, NULL, 'ALL',
         now() + interval '60 days', 250, 1, true, true, $2
       ),
       (
         $1, 'OIL15', '15% Off Full Synthetic Oil & Filter Change',
         'Up to $30 savings on full-synthetic oil & OEM filter maintenance.',
         'PERCENT_BPS', 1500, 5000, 3000, 'ALL',
         now() + interval '60 days', 500, 0, true, true, $2
       )
       ON CONFLICT (shop_id, code) DO NOTHING`,
      [seed.shopAId, seed.advisorAId],
    );

    const promoRows = await client.query<{ id: string; code: string }>(
      `SELECT id, code FROM promo_coupons WHERE shop_id = $1 AND code IN ('BRAKE25', 'OIL15')`,
      [seed.shopAId],
    );
    const brake25Id = promoRows.rows.find((r) => r.code === 'BRAKE25')?.id ?? null;
    const oil15Id = promoRows.rows.find((r) => r.code === 'OIL15')?.id ?? null;

    // 6. Default Automation Rules (all 6 canonical rule types; 2 active by default)
    const automationSeeds = [
      {
        ruleType: 'APPT_REMINDER_48H',
        name: '48-Hour Appointment Reminder',
        channel: 'SMS',
        enabled: true,
        delayHours: 48,
        delayDays: 0,
        cadenceDays: 0,
        cadenceMiles: null as number | null,
        template:
          'Reminder from {{shop_name}}: Your service appointment is scheduled for {{appointment_window}}. Reply C to confirm.',
        promoId: null as string | null,
      },
      {
        ruleType: 'APPT_REMINDER_2H',
        name: '2-Hour Bay Ready Reminder',
        channel: 'SMS',
        enabled: false,
        delayHours: 2,
        delayDays: 0,
        cadenceDays: 0,
        cadenceMiles: null as number | null,
        template:
          'Hi {{first_name}}, {{shop_name}} has your bay ready in ~2 hours ({{appointment_window}}). See you soon!',
        promoId: null as string | null,
      },
      {
        ruleType: 'OIL_SERVICE_DUE',
        name: 'Oil Service Due Reminder',
        channel: 'BOTH',
        enabled: false,
        delayHours: 0,
        delayDays: 180,
        cadenceDays: 180,
        cadenceMiles: 5000,
        template:
          'Hi {{first_name}}, your {{vehicle_summary}} is due for routine synthetic oil service at {{shop_name}}. Use {{promo_code}}!',
        promoId: oil15Id,
      },
      {
        ruleType: 'DECLINED_JOB_FOLLOWUP',
        name: 'Declined Work 14-Day Follow-Up',
        channel: 'SMS',
        enabled: false,
        delayHours: 0,
        delayDays: 14,
        cadenceDays: 90,
        cadenceMiles: null as number | null,
        template:
          'Hi {{first_name}}, checking back on the recommended service for your {{vehicle_summary}} at {{shop_name}}. Mention {{promo_code}} for savings.',
        promoId: brake25Id,
      },
      {
        ruleType: 'POST_VISIT_REVIEW',
        name: '24-Hour Post-Visit Review Invite',
        channel: 'SMS',
        enabled: true,
        delayHours: 24,
        delayDays: 0,
        cadenceDays: 30,
        cadenceMiles: null as number | null,
        template:
          'Thanks for visiting {{shop_name}}, {{first_name}}! Share quick feedback on your visit: {{review_url}}',
        promoId: null as string | null,
      },
      {
        ruleType: 'WIN_BACK_INACTIVE',
        name: '180-Day Inactive Customer Win-Back',
        channel: 'EMAIL',
        enabled: false,
        delayHours: 0,
        delayDays: 180,
        cadenceDays: 180,
        cadenceMiles: null as number | null,
        template:
          'We miss seeing your {{vehicle_summary}} at {{shop_name}}! Book an inspection with code {{promo_code}}.',
        promoId: brake25Id,
      },
    ];

    for (const rule of automationSeeds) {
      await client.query(
        `INSERT INTO automation_rules (
           shop_id, rule_type, name, channel, is_enabled,
           delay_hours, delay_days, cadence_days, cadence_miles,
           message_template, promo_coupon_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (shop_id, rule_type) DO NOTHING`,
        [
          seed.shopAId,
          rule.ruleType,
          rule.name,
          rule.channel,
          rule.enabled,
          rule.delayHours,
          rule.delayDays,
          rule.cadenceDays,
          rule.cadenceMiles,
          rule.template,
          rule.promoId,
        ],
      );
    }

    // 7. Completed sample campaign + closed RO attribution for immediate /counter/campaigns ROI
    let sampleCampaignId = (
      await client.query<{ id: string }>(
        `SELECT id FROM campaigns
         WHERE shop_id = $1 AND name = 'Spring Brake Safety & Filter Check'
         LIMIT 1`,
        [seed.shopAId],
      )
    ).rows[0]?.id;

    if (!sampleCampaignId) {
      sampleCampaignId = (
        await client.query<{ id: string }>(
          `INSERT INTO campaigns (
             shop_id, name, channel, segment_type, segment_filter_jsonb,
             subject_line, message_body, promo_coupon_id, status, sent_at,
             recipients_targeted, sent_count, failed_count, suppressed_count, created_by_user_id
           ) VALUES (
             $1, 'Spring Brake Safety & Filter Check', 'SMS', 'ALL_OPTED_IN', '{}'::jsonb,
             NULL,
             'Hi {{first_name}}, book a brake & cabin filter inspection this month at {{shop_name}} and use {{promo_code}} for $25 off!',
             $2, 'SENT', now() - interval '6 days',
             3, 3, 0, 0, $3
           ) RETURNING id`,
          [seed.shopAId, brake25Id, seed.advisorAId],
        )
      ).rows[0]!.id;
    }

    if (brake25Id) {
      await client.query(
        `UPDATE repair_orders
         SET promo_coupon_id = COALESCE(promo_coupon_id, $1),
             attributed_campaign_id = COALESCE(attributed_campaign_id, $2)
         WHERE id = $3 AND shop_id = $4`,
        [brake25Id, sampleCampaignId, closedRo17, seed.shopAId],
      );

      // Ensure closedRo17 has a finalized PAID invoice so attributed gross revenue renders in ROI cards
      const existingInv17 = await client.query<{ id: string }>(
        `SELECT id FROM invoices WHERE shop_id = $1 AND ro_id = $2 LIMIT 1`,
        [seed.shopAId, closedRo17],
      );
      if (existingInv17.rows.length === 0) {
        const promoSnap = { roId: closedRo17, promoCode: 'BRAKE25', grandTotalCents: 42500 };
        const promoHash = createHash('sha256').update(JSON.stringify(promoSnap)).digest('hex');
        let rev17Id = (
          await client.query<{ id: string }>(
            `SELECT id FROM ro_revisions WHERE shop_id = $1 AND ro_id = $2 ORDER BY revision_number DESC LIMIT 1`,
            [seed.shopAId, closedRo17],
          )
        ).rows[0]?.id;
        if (!rev17Id) {
          rev17Id = (
            await client.query<{ id: string }>(
              `INSERT INTO ro_revisions (
                 shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
                 authorized_ceiling_cents, parts_subtotal_cents, labor_subtotal_cents, discount_cents, tax_cents,
                 grand_total_cents, created_by_user_id
               ) VALUES (
                 $1, $2, 1, 'INITIAL_ESTIMATE', 'AUTHORIZED', $3::jsonb, $4,
                 42500, 22000, 21000, 2500, 2000, 42500, $5
               ) RETURNING id`,
              [seed.shopAId, closedRo17, JSON.stringify(promoSnap), promoHash, seed.advisorAId],
            )
          ).rows[0]!.id;
        }

        const inv17Id = (
          await client.query<{ id: string }>(
            `INSERT INTO invoices (
               shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
               parts_subtotal_cents, labor_subtotal_cents, sublet_subtotal_cents,
               fees_subtotal_cents, cores_subtotal_cents, discount_cents, tax_cents,
               grand_total_cents, amount_paid_cents, balance_due_cents,
               status, finalized_at, finalized_by_user_id
             ) VALUES (
               $1, $2, 1002, $3, $4::jsonb,
               22000, 21000, 0, 0, 0, 2500, 2000,
               42500, 42500, 0,
               'PAID', now() - interval '4 days', $5
             ) RETURNING id`,
            [seed.shopAId, closedRo17, rev17Id, JSON.stringify(promoSnap), seed.advisorAId],
          )
        ).rows[0]!.id;

        await client.query(
          `UPDATE repair_orders
           SET active_authorized_revision_id = COALESCE(active_authorized_revision_id, $1),
               finalized_invoice_id = COALESCE(finalized_invoice_id, $2)
           WHERE id = $3 AND shop_id = $4`,
          [rev17Id, inv17Id, closedRo17, seed.shopAId],
        );

        await client.query(
          `UPDATE shops
           SET next_invoice_number = GREATEST(next_invoice_number, 1003)
           WHERE id = $1`,
          [seed.shopAId],
        );
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  } finally {
    client.release();
  }

  // V1.12 Objective Automotive Data Hub Catalogs (1,000+ specs, 150+ intervals, 28+ NHTSA TSBs)
  await seedObjectiveCatalogs(pool);

  // V1.13 Stockroom Tires, Opening Movements, DOT TIN Registrations & NHTSA Sync Schedule
  await seedV113DemoExtras(pool, seed);

  // V1.14 Built-In Generic Repair Info Catalogs (5 SVGs, 12 SOPs, 12 DTC Trees) + Shop A Confirmed Fixes
  await seedV114RepairCatalogs(pool);
  await seedV114DemoExtras(pool, seed);

  // V1.20 Commercial Fleet Portal, PM/DOT Schedules & Awaiting-Auth Fleet Estimate
  await seedV120FleetDemo(pool, seed);

  // V1.21 Warranty Split Billing, Parts Core & RMA Returns, and Sublet Work Orders
  await seedV121WarrantyCoreDemo(pool, seed);

  // V1.22 After-Hours Key-Drop Kiosk, Loaner Car Agreements & Shuttle Dispatch
  await seedV122KioskLoanerDemo(pool, seed);

  // V1.23 Multi-Location Owner Rollup & Inter-Shop Parts Transfers
  await seedV123MultiShopDemo(pool, seed);

  // V1.24 Real-Shop Go-Live Hardening & Production Readiness
  await seedV124GoLiveDemo(pool, seed);

  // V1.25 Dad-Proof UX Overhaul Data Alignment & DVI Media Fixture
  await seedV125UxDemo(pool, seed);

  // V1.26 Bookkeeper Daily Closeout, CA CDTFA Sales Tax & Weekly Mon-Fri ADP/PTO
  await seedV126BookkeeperDemo(pool, seed);

  // V1.27 Team, Employee Profiles, Staff Login & Granular Permissions
  await seedV127TeamDemo(pool, seed);
}

export interface SeedV113DemoExtrasResult {
  tireSkusSeeded: number;
  openingMovementsInserted: number;
  dotRegistrationsSeeded: number;
  schedulesSeeded: number;
}

/**
 * Idempotently populates V1.13 Shop A stockroom tire SKUs, opening inventory movements,
 * 49 CFR § 574.5 DOT TIN registrations (1 recent, 1 aged > 6 yrs), and 1 NHTSA schedule.
 * Leaves seedTwoShops() untouched.
 */
export async function seedV113DemoExtras(
  poolOrClient: Pool | PoolClient,
  seed: Pick<SeedResult, 'shopAId' | 'advisorAId' | 'vehicleAId'>,
): Promise<SeedV113DemoExtrasResult> {
  const isPool = !('release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function');
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    // 1. Tag baseline Shop A inventory items with accurate V1.13 categories
    await client.query(
      `UPDATE public.inventory_items
       SET category = 'BATTERY'
       WHERE shop_id = $1 AND sku = 'ACD-48AGM' AND category = 'PART'`,
      [seed.shopAId],
    );
    await client.query(
      `UPDATE public.inventory_items
       SET category = 'FLUID'
       WHERE shop_id = $1 AND sku = 'MOB-5W30-DEX' AND category = 'PART'`,
      [seed.shopAId],
    );

    // 2. Seed 4 TIRE stockroom SKUs with positive stock
    const tireSkus = [
      {
        sku: 'MICH-DEF2-2256517',
        brand: 'Michelin',
        desc: 'Defender 2 All-Season Touring Tire',
        size: '225/65R17',
        bin: 'TIRE-R1',
        qty: '8.0000',
        reorder: '4.0000',
        cost: 13800,
        retail: 19400,
      },
      {
        sku: 'GY-ASSUR-2355518',
        brand: 'Goodyear',
        desc: 'Assurance WeatherReady All-Weather Tire',
        size: '235/55R18',
        bin: 'TIRE-R1',
        qty: '8.0000',
        reorder: '4.0000',
        cost: 14900,
        retail: 20900,
      },
      {
        sku: 'BFG-KO2-2657017',
        brand: 'BFGoodrich',
        desc: 'All-Terrain T/A KO2 Light Truck Tire',
        size: '265/70R17',
        bin: 'TIRE-R2',
        qty: '6.0000',
        reorder: '4.0000',
        cost: 21800,
        retail: 28900,
      },
      {
        sku: 'CONT-DWS06-2454018',
        brand: 'Continental',
        desc: 'ExtremeContact DWS06 Plus UHP Tire',
        size: '245/40R18',
        bin: 'TIRE-R2',
        qty: '4.0000',
        reorder: '2.0000',
        cost: 16400,
        retail: 22900,
      },
    ];

    let tireSkusSeeded = 0;
    for (const t of tireSkus) {
      const res = await client.query(
        `INSERT INTO public.inventory_items (
           shop_id, sku, brand, description, bin_location,
           qty_on_hand, reorder_point, avg_cost_cents, default_retail_cents,
           default_core_cents, category, part_condition, tire_size, is_tire
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           0, 'TIRE', 'NEW_AFTERMARKET', $10, true
         )
         ON CONFLICT (shop_id, sku) DO NOTHING`,
        [seed.shopAId, t.sku, t.brand, t.desc, t.bin, t.qty, t.reorder, t.cost, t.retail, t.size],
      );
      tireSkusSeeded += res.rowCount ?? 0;
    }

    // 3. Seed OPENING_BALANCE ledger rows if Shop A has zero inventory_movements yet
    let openingMovementsInserted = 0;
    const existingMovements = await client.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.inventory_movements WHERE shop_id = $1`,
      [seed.shopAId],
    );
    if ((existingMovements.rows[0]?.cnt ?? 0) === 0) {
      const itemsRes = await client.query<{
        id: string;
        qty_on_hand: string;
        qty_reserved: string;
        avg_cost_cents: string;
        bin_location: string | null;
      }>(
        `SELECT id, qty_on_hand, qty_reserved, avg_cost_cents, bin_location
         FROM public.inventory_items
         WHERE shop_id = $1
         ORDER BY sku ASC`,
        [seed.shopAId],
      );
      for (const item of itemsRes.rows) {
        const qtyScaled = BigInt(Math.round(Number(item.qty_on_hand) * 10000));
        const unitCost = BigInt(item.avg_cost_cents ?? '0');
        const valueDelta = (qtyScaled * unitCost + 5000n) / 10000n;
        await client.query(
          `INSERT INTO public.inventory_movements (
             shop_id, inventory_item_id, movement_type,
             qty_delta, qty_after, reserved_after,
             unit_cost_cents, value_delta_cents, bin_location, reason, created_by_user_id
           ) VALUES ($1, $2, 'OPENING_BALANCE', $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            seed.shopAId,
            item.id,
            item.qty_on_hand,
            item.qty_on_hand,
            item.qty_reserved,
            unitCost.toString(),
            valueDelta.toString(),
            item.bin_location,
            'Initial stockroom balance import',
            seed.advisorAId,
          ],
        );
        openingMovementsInserted += 1;
      }
    }

    // 4. Seed 2 Tire DOT TIN registrations (1 recent + 1 aged > 6 years) on Shop A demo vehicles
    const michelinItemRes = await client.query<{ id: string }>(
      `SELECT id FROM public.inventory_items WHERE shop_id = $1 AND sku = 'MICH-DEF2-2256517' LIMIT 1`,
      [seed.shopAId],
    );
    const michelinId = michelinItemRes.rows[0]?.id ?? null;

    const dotSeeds = [
      {
        vehicleId: seed.vehicleAId,
        position: 'FL',
        dotTin: 'B94WH82X2425',
        plantCode: 'B94WH82X',
        wwyy: '2425',
        week: 24,
        year: 2025,
        brand: 'Michelin',
        model: 'Defender 2',
        size: '225/65R17',
        tread: '10.0',
        odo: 48200,
        roadHazard: true,
        tpmsMode: 'AUTO_DRIVE',
        tpmsNotes: 'Drive above 16 mph for 10 minutes after tire pressure calibration.',
      },
      {
        vehicleId: seed.vehicleAId,
        position: 'SPARE',
        dotTin: 'AP8J1118',
        plantCode: 'AP8J',
        wwyy: '1118',
        week: 11,
        year: 2018,
        brand: 'Michelin',
        model: 'Defender LTX',
        size: '225/65R17',
        tread: '7.5',
        odo: 48200,
        roadHazard: false,
        tpmsMode: 'OBD_TOOL',
        tpmsNotes: 'Tire exceeds 6-year age threshold — recommend replacement quote.',
      },
    ];

    let dotRegistrationsSeeded = 0;
    for (const d of dotSeeds) {
      const res = await client.query(
        `INSERT INTO public.tire_dot_registrations (
           shop_id, vehicle_id, inventory_item_id, position,
           dot_tin, plant_code, date_code_wwyy, manufactured_week, manufactured_year,
           tire_brand, tire_model, tire_size, tread_depth_32nds, mounted_odometer,
           road_hazard_enrolled, road_hazard_expires_at, road_hazard_max_miles,
           tpms_relearn_mode, tpms_reset_notes, registration_status, created_by_user_id
         )
         SELECT
           $1, $2, $3, $4,
           $5, $6, $7, $8, $9,
           $10, $11, $12, $13, $14,
           $15, CASE WHEN $15 THEN now() + interval '3 years' ELSE NULL END, CASE WHEN $15 THEN 45000 ELSE NULL END,
           $16, $17, 'REGISTERED', $18
         WHERE NOT EXISTS (
           SELECT 1 FROM public.tire_dot_registrations
           WHERE shop_id = $1 AND vehicle_id = $2 AND dot_tin = $5
         )`,
        [
          seed.shopAId,
          d.vehicleId,
          michelinId,
          d.position,
          d.dotTin,
          d.plantCode,
          d.wwyy,
          d.week,
          d.year,
          d.brand,
          d.model,
          d.size,
          d.tread,
          d.odo,
          d.roadHazard,
          d.tpmsMode,
          d.tpmsNotes,
          seed.advisorAId,
        ],
      );
      dotRegistrationsSeeded += res.rowCount ?? 0;
    }

    // 5. Seed 1 SSRF-allowlisted NHTSA ODI background sync schedule for Shop A
    const schedRes = await client.query(
      `INSERT INTO public.nhtsa_sync_schedules (
         shop_id, feed_url, interval_minutes, is_enabled, next_run_at
       ) VALUES (
         $1, 'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt', 1440, true, now() + interval '1 day'
       )
       ON CONFLICT (coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid), feed_url)
       DO NOTHING`,
      [seed.shopAId],
    );
    const schedulesSeeded = schedRes.rowCount ?? 0;

    if (isPool) {
      await client.query('COMMIT');
    }

    return {
      tireSkusSeeded,
      openingMovementsInserted,
      dotRegistrationsSeeded,
      schedulesSeeded,
    };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}

export interface SeedObjectiveCatalogsResult {
  specsUpserted: number;
  maintenanceSchedulesInserted: number;
  tsbsUpserted: number;
}

/**
 * Idempotently populates objective North American vehicle service specs (1,000+ trims),
 * maintenance intervals (150+ schedules), and public-domain NHTSA ODI TSB summaries (28+ rows)
 * using UNNEST batch SQL. Leaves seedTwoShops() completely untouched.
 */
export async function seedObjectiveCatalogs(
  poolOrClient: Pool | PoolClient,
  options: { shopId?: string | null } = {},
): Promise<SeedObjectiveCatalogsResult> {
  const isPool = !('release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function');
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);
  const shopId = options.shopId ?? null;

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    let specsUpserted = 0;
    for (let i = 0; i < US_VEHICLE_SERVICE_SPECS_ALL.length; i += 250) {
      const chunk = US_VEHICLE_SERVICE_SPECS_ALL.slice(i, i + 250);
      await client.query(
        `INSERT INTO public.vehicle_service_specs (
           year_from, year_to, make, model, engine, fuel_type,
           oil_viscosity, oil_capacity_quarts, oil_filter_part,
           drain_plug_torque_ft_lb, lug_nut_torque_ft_lb,
           tire_psi_front, tire_psi_rear, coolant_spec,
           transmission_fluid_spec, brake_fluid_spec,
           spark_plug_gap_in, battery_bci_group, notes
         )
         SELECT * FROM UNNEST(
           $1::int[], $2::int[], $3::text[], $4::text[], $5::text[], $6::text[],
           $7::text[], $8::text[], $9::text[],
           $10::int[], $11::int[],
           $12::int[], $13::int[], $14::text[],
           $15::text[], $16::text[],
           $17::text[], $18::text[], $19::text[]
         )
         ON CONFLICT (lower(make), lower(model), year_from, year_to, coalesce(lower(engine), ''))
         DO UPDATE SET
           fuel_type = COALESCE(vehicle_service_specs.fuel_type, EXCLUDED.fuel_type),
           transmission_fluid_spec = COALESCE(vehicle_service_specs.transmission_fluid_spec, EXCLUDED.transmission_fluid_spec),
           brake_fluid_spec = COALESCE(vehicle_service_specs.brake_fluid_spec, EXCLUDED.brake_fluid_spec),
           updated_at = now()`,
        [
          chunk.map((s) => s.yearFrom),
          chunk.map((s) => s.yearTo),
          chunk.map((s) => s.make),
          chunk.map((s) => s.model),
          chunk.map((s) => s.engine),
          chunk.map((s) => s.fuelType),
          chunk.map((s) => s.oilViscosity),
          chunk.map((s) => s.oilCapacityQuarts),
          chunk.map((s) => s.oilFilterPart),
          chunk.map((s) => s.drainPlugTorqueFtLb),
          chunk.map((s) => s.lugNutTorqueFtLb),
          chunk.map((s) => s.tirePsiFront),
          chunk.map((s) => s.tirePsiRear),
          chunk.map((s) => s.coolantSpec),
          chunk.map((s) => s.transmissionFluidSpec),
          chunk.map((s) => s.brakeFluidSpec),
          chunk.map((s) => s.sparkPlugGapIn),
          chunk.map((s) => s.batteryBciGroup),
          chunk.map((s) => s.notes),
        ],
      );
      specsUpserted += chunk.length;
    }

    let maintenanceSchedulesInserted = 0;
    for (let i = 0; i < US_MAINTENANCE_SCHEDULES.length; i += 250) {
      const chunk = US_MAINTENANCE_SCHEDULES.slice(i, i + 250);
      const res = await client.query(
        `INSERT INTO public.vehicle_maintenance_schedules (
           shop_id, year_from, year_to, make, model, engine, fuel_type,
           service_code, title, category, interval_miles, interval_months,
           is_severe_duty, notes
         )
         SELECT * FROM UNNEST(
           $1::uuid[], $2::int[], $3::int[], $4::text[], $5::text[], $6::text[], $7::text[],
           $8::text[], $9::text[], $10::text[], $11::int[], $12::int[],
           $13::boolean[], $14::text[]
         )
         ON CONFLICT (
           coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid),
           lower(make),
           lower(model),
           coalesce(year_from, 0),
           coalesce(year_to, 0),
           coalesce(lower(fuel_type), ''),
           coalesce(lower(engine), ''),
           service_code,
           is_severe_duty
         ) DO NOTHING`,
        [
          chunk.map(() => shopId),
          chunk.map((m) => m.yearFrom),
          chunk.map((m) => m.yearTo),
          chunk.map((m) => m.make),
          chunk.map((m) => m.model),
          chunk.map((m) => m.engine),
          chunk.map((m) => m.fuelType),
          chunk.map((m) => m.serviceCode),
          chunk.map((m) => m.title),
          chunk.map((m) => m.category),
          chunk.map((m) => m.intervalMiles),
          chunk.map((m) => m.intervalMonths),
          chunk.map((m) => m.isSevereDuty),
          chunk.map((m) => m.notes),
        ],
      );
      maintenanceSchedulesInserted += res.rowCount ?? 0;
    }

    let tsbsUpserted = 0;
    for (let i = 0; i < NHTSA_ODI_TSB_SAMPLES.length; i += 250) {
      const chunk = NHTSA_ODI_TSB_SAMPLES.slice(i, i + 250);
      await client.query(
        `INSERT INTO public.nhtsa_tsb_records (
           tsb_id, nhtsa_id, document_id, make, model, model_year,
           component, summary, issue_date, mfr_comm_type, source_url
         )
         SELECT * FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int[],
           $7::text[], $8::text[], $9::text[], $10::text[], $11::text[]
         )
         ON CONFLICT (lower(make), lower(model), coalesce(model_year, 0), tsb_id, coalesce(nhtsa_id, ''))
         DO UPDATE SET
           document_id = COALESCE(EXCLUDED.document_id, nhtsa_tsb_records.document_id),
           component = COALESCE(EXCLUDED.component, nhtsa_tsb_records.component),
           summary = EXCLUDED.summary,
           issue_date = COALESCE(EXCLUDED.issue_date, nhtsa_tsb_records.issue_date),
           mfr_comm_type = COALESCE(EXCLUDED.mfr_comm_type, nhtsa_tsb_records.mfr_comm_type),
           source_url = EXCLUDED.source_url,
           updated_at = now()`,
        [
          chunk.map((t) => t.tsbId),
          chunk.map((t) => t.nhtsaId),
          chunk.map((t) => t.documentId),
          chunk.map((t) => t.make),
          chunk.map((t) => t.model),
          chunk.map((t) => t.modelYear),
          chunk.map((t) => t.component),
          chunk.map((t) => t.summary),
          chunk.map((t) => t.issueDate),
          chunk.map((t) => t.mfrCommType),
          chunk.map((t) => t.sourceUrl),
        ],
      );
      tsbsUpserted += chunk.length;
    }

    if (isPool) {
      await client.query('COMMIT');
    }

    return { specsUpserted, maintenanceSchedulesInserted, tsbsUpserted };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}

export interface SeedV114CatalogsResult {
  wiringDiagramsInserted: number;
  proceduresInserted: number;
  dtcTreesInserted: number;
}

/**
 * Idempotently seeds the built-in V1.14 global generic repair info catalogs
 * (`shop_id = NULL`, `source_type = 'BUILT_IN'`, 17 U.S.C. § 102(b) generic engineering):
 * 5 interactive SVG wiring schematics, 12 generic SOPs, and 12 classic SAE J2012 DTC trees.
 * Leaves seedTwoShops() 100% untouched.
 */
export async function seedV114RepairCatalogs(
  poolOrClient: Pool | PoolClient,
): Promise<SeedV114CatalogsResult> {
  const isPool = !('release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function');
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    let wiringDiagramsInserted = 0;
    for (const diag of BUILT_IN_WIRING_DIAGRAMS) {
      const res = await client.query(
        `INSERT INTO public.repair_wiring_diagrams (
           shop_id, title, system_category, make, model, year_from, year_to, engine,
           diagram_format, svg_content, pinouts_jsonb, wire_legend_jsonb, source_type, is_active
         ) VALUES (
           NULL, $1, $2, $3, $4, $5, $6, $7,
           'SVG', $8, $9::jsonb, $10::jsonb, 'BUILT_IN', true
         )
         ON CONFLICT (
           coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid),
           lower(title),
           lower(coalesce(make, '')),
           lower(coalesce(model, '')),
           coalesce(year_from, 0),
           coalesce(year_to, 0)
         ) DO NOTHING`,
        [
          diag.title,
          diag.systemCategory,
          diag.make,
          diag.model,
          diag.yearFrom,
          diag.yearTo,
          diag.engine,
          diag.svgContent,
          JSON.stringify(diag.pinouts),
          JSON.stringify(diag.wireLegend),
        ],
      );
      wiringDiagramsInserted += res.rowCount ?? 0;
    }

    let proceduresInserted = 0;
    for (const proc of BUILT_IN_REPAIR_PROCEDURES) {
      const res = await client.query(
        `INSERT INTO public.repair_procedures (
           shop_id, title, system_category, make, model, year_from, year_to, engine,
           estimated_hours, special_tools_jsonb, torque_specs_jsonb, cautions_jsonb, steps_jsonb,
           source_type, is_active
         ) VALUES (
           NULL, $1, $2, $3, $4, $5, $6, $7,
           $8, $9::jsonb, $10::jsonb, $11::jsonb, $12::jsonb,
           'BUILT_IN', true
         )
         ON CONFLICT (
           coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid),
           lower(title),
           lower(coalesce(make, '')),
           lower(coalesce(model, '')),
           coalesce(year_from, 0),
           coalesce(year_to, 0)
         ) DO NOTHING`,
        [
          proc.title,
          proc.systemCategory,
          proc.make,
          proc.model,
          proc.yearFrom,
          proc.yearTo,
          proc.engine,
          proc.estimatedHours.toFixed(2),
          JSON.stringify(proc.specialTools),
          JSON.stringify(proc.torqueSpecs),
          JSON.stringify(proc.cautions),
          JSON.stringify(proc.steps),
        ],
      );
      proceduresInserted += res.rowCount ?? 0;
    }

    let dtcTreesInserted = 0;
    for (const tree of BUILT_IN_DTC_TREES) {
      const res = await client.query(
        `INSERT INTO public.dtc_diagnostic_trees (
           shop_id, dtc_code, make, model, year_from, year_to,
           title, system_category, summary, symptoms_jsonb, branches_jsonb,
           source_type, is_active
         ) VALUES (
           NULL, $1, $2, $3, $4, $5,
           $6, $7, $8, $9::jsonb, $10::jsonb,
           'BUILT_IN', true
         )
         ON CONFLICT (
           coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid),
           lower(dtc_code),
           lower(coalesce(make, '')),
           lower(coalesce(model, '')),
           coalesce(year_from, 0),
           coalesce(year_to, 0)
         ) DO NOTHING`,
        [
          tree.dtcCode,
          tree.make,
          tree.model,
          tree.yearFrom,
          tree.yearTo,
          tree.title,
          tree.systemCategory,
          tree.summary,
          JSON.stringify(tree.symptoms),
          JSON.stringify(tree.branches),
        ],
      );
      dtcTreesInserted += res.rowCount ?? 0;
    }

    if (isPool) {
      await client.query('COMMIT');
    }

    return { wiringDiagramsInserted, proceduresInserted, dtcTreesInserted };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}

export interface SeedV114DemoExtrasResult {
  confirmedFixesSeeded: number;
}

/**
 * Idempotently populates V1.14 Shop A demo confirmed fixes (zero wholesale costs or customer PII).
 * Leaves seedTwoShops() untouched.
 */
export async function seedV114DemoExtras(
  poolOrClient: Pool | PoolClient,
  seed: SeedResult,
): Promise<SeedV114DemoExtrasResult> {
  const isPool = !('release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function');
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    const demoFixes = [
      {
        dtcCode: 'P0420',
        make: 'Toyota',
        model: 'Camry',
        yearFrom: 2018,
        yearTo: 2024,
        engine: '2.5L A25A-FKS',
        symptom: 'MIL on with catalyst efficiency below threshold and steady upstream oscillation mirroring downstream sensor',
        fixTitle: 'Replace Bank 1 Catalytic Converter & Downstream O2 Sensor',
        parts: [
          { sku: 'CAT-CAM25-B1', brand: 'Walker', description: 'Direct-Fit Bank 1 Catalytic Converter Assembly', qty: 1, unit_price_cents: 78500 },
          { sku: 'DEN-234-4902', brand: 'Denso', description: 'Downstream Oxygen Sensor (B1S2)', qty: 1, unit_price_cents: 16500 },
        ],
        hours: '2.40',
        successCount: 4,
      },
      {
        dtcCode: 'P0171',
        make: 'Honda',
        model: 'CR-V',
        yearFrom: 2017,
        yearTo: 2022,
        engine: '1.5L Turbo I4',
        symptom: 'Lean idle trim > +16%, smooths out above 2,200 RPM with slight whistle near airbox',
        fixTitle: 'Replace Cracked Turbo Intake Air Duct & Clean MAF Sensor',
        parts: [
          { sku: 'HON-17228-5PA', brand: 'OE-Equivalent', description: 'Intake Resonator-to-Throttle Air Duct', qty: 1, unit_price_cents: 9400 },
        ],
        hours: '1.10',
        successCount: 6,
      },
      {
        dtcCode: 'P0300',
        make: 'GMC',
        model: 'Yukon Denali',
        yearFrom: 2019,
        yearTo: 2024,
        engine: '6.2L L87 V8',
        symptom: 'Cold-start rough idle with intermittent flashing MIL and Mode $06 misfires on cylinders 1 & 7',
        fixTitle: 'Replace Carbon-Tracked Ignition Coils & Iridium Spark Plug Set',
        parts: [
          { sku: 'ACD-41-162', brand: 'ACDelco', description: 'Iridium Spark Plugs (V8 Set of 8)', qty: 8, unit_price_cents: 1850 },
          { sku: 'ACD-D514A', brand: 'ACDelco', description: 'Square Ignition Coil Pack', qty: 2, unit_price_cents: 9800 },
        ],
        hours: '2.20',
        successCount: 3,
      },
    ];

    let confirmedFixesSeeded = 0;
    for (const fix of demoFixes) {
      const res = await client.query(
        `INSERT INTO public.confirmed_fixes (
           shop_id, dtc_code, make, model, year_from, year_to, engine,
           symptom, fix_title, verified_parts_jsonb, median_labor_hours, success_count,
           source_ro_id, is_auto_harvested, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10::jsonb, $11, $12,
           NULL, false, $13
         )
         ON CONFLICT (shop_id, lower(dtc_code), lower(make), lower(model), lower(fix_title))
         WHERE source_ro_id IS NULL
         DO NOTHING`,
        [
          seed.shopAId,
          fix.dtcCode,
          fix.make,
          fix.model,
          fix.yearFrom,
          fix.yearTo,
          fix.engine,
          fix.symptom,
          fix.fixTitle,
          JSON.stringify(fix.parts),
          fix.hours,
          fix.successCount,
          seed.advisorAId,
        ],
      );
      confirmedFixesSeeded += res.rowCount ?? 0;
    }

    if (isPool) {
      await client.query('COMMIT');
    }

    return { confirmedFixesSeeded };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}

export interface SeedV120FleetDemoResult {
  customerId: string;
  silveradoVehicleId: string;
  transitVehicleId: string;
  pmRulesSeeded: number;
  awaitingAuthRoId: string | null;
  demoPortalToken: string;
}

/**
 * Idempotently populates V1.20 Commercial Fleet Portal policies, PM/DOT schedules,
 * 2nd fleet unit, awaiting-authorization estimate, and deterministic demo portal token.
 * Leaves seedTwoShops() untouched (0 diff lines).
 */
export async function seedV120FleetDemo(
  poolOrClient: Pool | PoolClient,
  seed: SeedResult,
): Promise<SeedV120FleetDemoResult> {
  const isPool = !('release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function');
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    // 1. Reuse or create Shop A's North Bay Fleet & Contracting customer (0009 fleet columns)
    const existingCust = await client.query<{ id: string }>(
      `SELECT id
       FROM public.customers
       WHERE shop_id = $1
         AND (company_name = 'North Bay Fleet & Contracting' OR account_code = 'NBF-001')
       ORDER BY created_at ASC
       LIMIT 1`,
      [seed.shopAId],
    );

    let customerId: string;
    if (existingCust.rows[0]) {
      customerId = existingCust.rows[0].id;
      await client.query(
        `UPDATE public.customers
         SET is_fleet = true,
             customer_type = 'FLEET',
             net_terms_days = CASE WHEN COALESCE(net_terms_days, 0) > 0 THEN net_terms_days ELSE 30 END,
             credit_limit_cents = COALESCE(NULLIF(credit_limit_cents, 0), 1500000),
             billing_email = COALESCE(billing_email, 'ap@northbayfleet.example'),
             account_code = COALESCE(account_code, 'NBF-001')
         WHERE id = $1 AND shop_id = $2`,
        [customerId, seed.shopAId],
      );
    } else {
      customerId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.customers (
             shop_id, customer_type, first_name, last_name, company_name, phone_e164, email,
             sms_opt_in, fleet_credit_limit_cents, payment_terms_days,
             is_fleet, net_terms_days, credit_limit_cents, billing_email, account_code
           ) VALUES (
             $1, 'FLEET', 'Travis', 'Holden', 'North Bay Fleet & Contracting', '+14155550250',
             'ap@northbayfleet.example', true, 1500000, 30,
             true, 30, 1500000, 'ap@northbayfleet.example', 'NBF-001'
           ) RETURNING id`,
          [seed.shopAId],
        )
      ).rows[0]!.id;
    }

    // 2. Reuse or create Silverado 2500HD
    const existingSilverado = await client.query<{ id: string }>(
      `SELECT id FROM public.vehicles
       WHERE shop_id = $1 AND customer_id = $2 AND vin = '1GC4YNEY9NF128490'
       LIMIT 1`,
      [seed.shopAId, customerId],
    );
    const silveradoVehicleId = existingSilverado.rows[0]
      ? existingSilverado.rows[0].id
      : (
          await client.query<{ id: string }>(
            `INSERT INTO public.vehicles (
               shop_id, customer_id, vin, vin_check_digit_valid, license_plate, plate_state,
               year, make, model, trim, engine, odometer_last, odometer_unit, override_labor_rate_cents,
               notes
             ) VALUES (
               $1, $2, '1GC4YNEY9NF128490', true, '8NBF250', 'CA',
               2022, 'Chevrolet', 'Silverado 2500HD', 'WT 4WD Crew Cab', '6.6L Duramax V8 Turbo Diesel',
               48620, 'MI', 16500, 'North Bay Fleet contract rate ($165/hr); Net-30 PO required.'
             ) RETURNING id`,
            [seed.shopAId, customerId],
          )
        ).rows[0]!.id;

    // 3. Reuse or create 2nd commercial fleet vehicle: 2023 Ford Transit 350 HD
    //    Keep updated_at earlier than Silverado so existing CRM tests expecting vehicles[0] = Silverado remain deterministic.
    const existingTransit = await client.query<{ id: string }>(
      `SELECT id FROM public.vehicles
       WHERE shop_id = $1 AND vin = '1FDRU8PG9PKA44120'
       LIMIT 1`,
      [seed.shopAId],
    );
    const transitVehicleId = existingTransit.rows[0]
      ? existingTransit.rows[0].id
      : (
          await client.query<{ id: string }>(
            `INSERT INTO public.vehicles (
               shop_id, customer_id, vin, vin_check_digit_valid, license_plate, plate_state,
               year, make, model, trim, engine, odometer_last, odometer_unit, override_labor_rate_cents,
               notes, created_at, updated_at
             ) VALUES (
               $1, $2, '1FDRU8PG9PKA44120', true, '9NBF350', 'CA',
               2023, 'Ford', 'Transit 350 HD', 'Base Box Van', '3.5L EcoBoost V6',
               62480, 'MI', 16500, 'Commercial delivery van — FMCSA DOT & PM-B tracked.',
               now() - interval '2 minutes', now() - interval '2 minutes'
             ) RETURNING id`,
            [seed.shopAId, customerId],
          )
        ).rows[0]!.id;

    // 4. Upsert fleet_account_policies
    await client.query(
      `INSERT INTO public.fleet_account_policies (
         shop_id, customer_id, po_required, po_regex_pattern, auto_approve_cap_cents,
         require_dot_tracking, pm_due_soon_miles, pm_due_soon_days, dot_expiring_window_days,
         fleet_manager_name, fleet_manager_phone, fleet_manager_email, billing_cycle_day, notes
       ) VALUES (
         $1, $2, true, '^NBF-PO-[0-9]{4}-[0-9]{2,}$', 150000,
         true, 500, 14, 30,
         'Travis Holden', '+14155550250', 'ap@northbayfleet.example', 1,
         'Standard Net-30 fleet account; PO format NBF-PO-YYYY-## required on every estimate authorization.'
       )
       ON CONFLICT (shop_id, customer_id) DO NOTHING`,
      [seed.shopAId, customerId],
    );

    // 5. Idempotently insert 4 PM & DOT rules spanning OVERDUE, EXPIRING_30D, DUE_SOON, COMPLIANT
    const pmSpecs = [
      {
        vehicleId: silveradoVehicleId,
        pmTier: 'PM_A',
        title: 'Oil & Fuel Filter Service',
        intervalMiles: 5000,
        intervalDays: 180,
        lastServiceOdometer: 43500,
        lastDaysAgo: 150,
        nextDueMileage: 48500,
        nextDaysOffset: 30,
        dotTracked: false,
        dotLastDaysAgo: null as number | null,
        dotDueOffset: null as number | null,
        inspector: null as string | null,
        decal: null as string | null,
      },
      {
        vehicleId: silveradoVehicleId,
        pmTier: 'DOT_ANNUAL',
        title: 'FMCSA 49 CFR 396.17 Annual DOT Inspection',
        intervalMiles: null as number | null,
        intervalDays: 365,
        lastServiceOdometer: 40100,
        lastDaysAgo: 347,
        nextDueMileage: null as number | null,
        nextDaysOffset: 18,
        dotTracked: true,
        dotLastDaysAgo: 347,
        dotDueOffset: 18,
        inspector: 'R. Vance',
        decal: 'DOT-2025-441',
      },
      {
        vehicleId: transitVehicleId,
        pmTier: 'PM_B',
        title: 'Intermediate Chassis, Tires & Brake Inspection',
        intervalMiles: 10000,
        intervalDays: 180,
        lastServiceOdometer: 52800,
        lastDaysAgo: 120,
        nextDueMileage: 62800,
        nextDaysOffset: 60,
        dotTracked: false,
        dotLastDaysAgo: null,
        dotDueOffset: null,
        inspector: null,
        decal: null,
      },
      {
        vehicleId: transitVehicleId,
        pmTier: 'DOT_ANNUAL',
        title: 'FMCSA Annual DOT Inspection',
        intervalMiles: null,
        intervalDays: 365,
        lastServiceOdometer: 51000,
        lastDaysAgo: 155,
        nextDueMileage: null,
        nextDaysOffset: 210,
        dotTracked: true,
        dotLastDaysAgo: 155,
        dotDueOffset: 210,
        inspector: 'R. Vance',
        decal: 'DOT-2026-882',
      },
    ];

    let pmRulesSeeded = 0;
    for (const rule of pmSpecs) {
      const existingRule = await client.query<{ id: string }>(
        `SELECT id FROM public.fleet_vehicle_pm_rules
         WHERE shop_id = $1 AND vehicle_id = $2 AND pm_tier = $3 AND title = $4
         LIMIT 1`,
        [seed.shopAId, rule.vehicleId, rule.pmTier, rule.title],
      );
      if (!existingRule.rows[0]) {
        await client.query(
          `INSERT INTO public.fleet_vehicle_pm_rules (
             shop_id, customer_id, vehicle_id, pm_tier, title,
             interval_miles, interval_days, last_service_odometer,
             last_service_date, next_due_mileage, next_due_date,
             dot_inspection_tracked, dot_last_inspected_date, dot_annual_due_date,
             dot_inspector_name, dot_decal_number
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8,
             (CURRENT_DATE - ($9::int * interval '1 day'))::date,
             $10,
             (CURRENT_DATE + ($11::int * interval '1 day'))::date,
             $12,
             CASE WHEN $13::int IS NULL THEN NULL ELSE (CURRENT_DATE - ($13::int * interval '1 day'))::date END,
             CASE WHEN $14::int IS NULL THEN NULL ELSE (CURRENT_DATE + ($14::int * interval '1 day'))::date END,
             $15, $16
           )`,
          [
            seed.shopAId,
            customerId,
            rule.vehicleId,
            rule.pmTier,
            rule.title,
            rule.intervalMiles,
            rule.intervalDays,
            rule.lastServiceOdometer,
            rule.lastDaysAgo,
            rule.nextDueMileage,
            rule.nextDaysOffset,
            rule.dotTracked,
            rule.dotLastDaysAgo,
            rule.dotDueOffset,
            rule.inspector,
            rule.decal,
          ],
        );
        pmRulesSeeded += 1;
      }
    }

    // 6. Create 1 AWAITING_AUTH RO (ro_number = 1102 or next free) on Transit 350 HD if none pending
    const existingPendingRo = await client.query<{ id: string }>(
      `SELECT id FROM public.repair_orders
       WHERE shop_id = $1 AND customer_id = $2 AND lane_status = 'AWAITING_AUTH'
       LIMIT 1`,
      [seed.shopAId, customerId],
    );

    let awaitingAuthRoId: string | null = existingPendingRo.rows[0]?.id ?? null;
    if (!awaitingAuthRoId) {
      const shopInfo = await client.query<{ next_ro_number: number }>(
        `SELECT next_ro_number FROM public.shops WHERE id = $1 FOR UPDATE`,
        [seed.shopAId],
      );
      const maxExisting = await client.query<{ max_ro: number }>(
        `SELECT COALESCE(MAX(ro_number), 1101) AS max_ro FROM public.repair_orders WHERE shop_id = $1`,
        [seed.shopAId],
      );
      const roNumber = Math.max(
        1102,
        shopInfo.rows[0]?.next_ro_number ?? 1102,
        (maxExisting.rows[0]?.max_ro ?? 1101) + 1,
      );

      awaitingAuthRoId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.repair_orders (
             shop_id, ro_number, customer_id, vehicle_id, advisor_user_id, lead_tech_user_id,
             bay_label, lane_status, odometer_in, customer_concern, promised_ceiling_cents
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             'Bay 3', 'AWAITING_AUTH', 62480,
             '60k PM-B chassis inspection, rear brake pad replacement, and tire rotation',
             118356
           ) RETURNING id`,
          [seed.shopAId, roNumber, customerId, transitVehicleId, seed.advisorAId, seed.techAId],
        )
      ).rows[0]!.id;

      await client.query(
        `UPDATE public.shops
         SET next_ro_number = GREATEST(next_ro_number, $2)
         WHERE id = $1`,
        [seed.shopAId, roNumber + 1],
      );

      const jobId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.jobs (
             shop_id, ro_id, title, customer_description, tech_user_id,
             approval_status, work_status, sort_order
           ) VALUES (
             $1, $2, 'PM-B Chassis Service & Rear Brake Pad Replacement',
             'Full intermediate commercial PM-B inspection, severe-duty rear brake pads, and fluid top-off.',
             $3, 'PENDING', 'NOT_STARTED', 1
           ) RETURNING id`,
          [seed.shopAId, awaitingAuthRoId, seed.techAId],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO public.line_items (
           shop_id, ro_id, job_id, line_type, part_condition, description, sku, brand,
           qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
           line_subtotal_cents, is_taxable, tax_category, labor_rate_cents,
           tech_user_id, is_locked_by_auth, sort_order
         ) VALUES
         ($1, $2, $3, 'PART', 'OEM', 'Motorcraft Severe-Duty Rear Brake Pad & Hardware Kit', 'BRK-TRANSIT-350', 'Motorcraft',
          '1.0000', '0.00', '0.00', 21000, 52500, 52500, true, 'PARTS', 0, $4, false, 1),
         ($1, $2, $3, 'REPAIR_LABOR', 'NONE', 'PM-B Commercial Van Service & Rear Brake Replacement', NULL, NULL,
          '1.0000', '3.50', '3.50', 0, 16000, 56000, false, 'LABOR', 16000, $4, false, 2),
         ($1, $2, $3, 'SHOP_SUPPLY', 'NONE', 'Shop Supplies & Environmental Disposal', NULL, NULL,
          '1.0000', '0.00', '0.00', 0, 5000, 5000, false, 'FEE', 0, $4, false, 3)`,
        [seed.shopAId, awaitingAuthRoId, jobId, seed.techAId],
      );

      const snap = {
        ro_number: roNumber,
        parts_subtotal_cents: 52500,
        labor_subtotal_cents: 56000,
        fees_subtotal_cents: 5000,
        tax_cents: 4856,
        grand_total_cents: 118356,
      };
      const snapHash = createHash('sha256').update(JSON.stringify(snap)).digest('hex');

      await client.query(
        `INSERT INTO public.ro_revisions (
           shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
           authorized_ceiling_cents, parts_subtotal_cents, labor_subtotal_cents,
           fees_subtotal_cents, tax_cents, grand_total_cents, created_by_user_id
         ) VALUES (
           $1, $2, 1, 'INITIAL_ESTIMATE', 'SENT', $3::jsonb, $4,
           118356, 52500, 56000, 5000, 4856, 118356, $5
         )`,
        [seed.shopAId, awaitingAuthRoId, JSON.stringify(snap), snapHash, seed.advisorAId],
      );
    }

    // 7. Deterministic demo portal token (hash-only storage)
    const demoPortalToken = 'v120-north-bay-fleet-demo-token';
    const tokenHash = createHash('sha256').update(demoPortalToken).digest();
    await client.query(
      `INSERT INTO public.fleet_portal_tokens (
         shop_id, customer_id, token_hash, label, recipient_name, recipient_email,
         can_approve_estimates, can_view_statements, can_view_dot_compliance,
         created_by_user_id, expires_at
       ) VALUES (
         $1, $2, $3, 'North Bay Fleet Demo Portal', 'Travis Holden', 'ap@northbayfleet.example',
         true, true, true, $4, now() + interval '90 days'
       )
       ON CONFLICT (token_hash) DO NOTHING`,
      [seed.shopAId, customerId, tokenHash, seed.advisorAId],
    );

    if (isPool) {
      await client.query('COMMIT');
    }

    return {
      customerId,
      silveradoVehicleId,
      transitVehicleId,
      pmRulesSeeded,
      awaitingAuthRoId,
      demoPortalToken,
    };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}

export interface SeedV121WarrantyCoreDemoResult {
  roId: string;
  invoiceId: string;
  warrantyClaimId: string;
  subletWorkOrderId: string;
  coresSeeded: number;
  rmaClaimId: string;
}

/**
 * Idempotently populates V1.21 Shop A warranty split-pay claim, overdue/expiring/open
 * parts core returns, defective RMA labor claim, and alignment sublet work order.
 * Leaves seedTwoShops() untouched (0 diff lines).
 */
export async function seedV121WarrantyCoreDemo(
  poolOrClient: Pool | PoolClient,
  seed?: Partial<SeedResult>,
): Promise<SeedV121WarrantyCoreDemoResult> {
  const isPool = !('release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function');
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    const shopAId =
      seed?.shopAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.shops ORDER BY created_at ASC LIMIT 1`,
        )
      ).rows[0]!.id;

    const advisorAId =
      seed?.advisorAId ??
      (
        await client.query<{ user_id: string }>(
          `SELECT usr.user_id FROM public.user_shop_roles usr
           JOIN public.roles r ON r.id = usr.role_id
           WHERE usr.shop_id = $1 AND r.code IN ('SERVICE_ADVISOR', 'MANAGER', 'OWNER')
           ORDER BY usr.created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]!.user_id;

    const techAId =
      seed?.techAId ??
      (
        await client.query<{ user_id: string }>(
          `SELECT usr.user_id FROM public.user_shop_roles usr
           JOIN public.roles r ON r.id = usr.role_id
           WHERE usr.shop_id = $1 AND r.code = 'TECH'
           ORDER BY usr.created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]?.user_id ??
      advisorAId;

    const customerAId =
      seed?.customerAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.customers
           WHERE shop_id = $1 AND customer_type = 'RETAIL'
           ORDER BY created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]!.id;

    const vehicleAId =
      seed?.vehicleAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.vehicles
           WHERE shop_id = $1 AND customer_id = $2
           ORDER BY created_at ASC LIMIT 1`,
          [shopAId, customerAId],
        )
      ).rows[0]!.id;

    const vendorAId =
      seed?.vendorAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.vendors
           WHERE shop_id = $1
           ORDER BY created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]!.id;

    const napaVendorId =
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.vendors
           WHERE shop_id = $1 AND name ILIKE '%NAPA%'
           ORDER BY created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]?.id ?? vendorAId;

    const worldpacVendorId =
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.vendors
           WHERE shop_id = $1 AND name ILIKE '%Worldpac%'
           ORDER BY created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]?.id ?? vendorAId;

    // 1. Sublet alignment vendor
    const existingSubletVendor = await client.query<{ id: string }>(
      `SELECT id FROM public.vendors
       WHERE shop_id = $1 AND name = 'North Bay Alignment & Calibration'
       LIMIT 1`,
      [shopAId],
    );
    const northBayAlignmentVendorId = existingSubletVendor.rows[0]
      ? existingSubletVendor.rows[0].id
      : (
          await client.query<{ id: string }>(
            `INSERT INTO public.vendors (shop_id, name, account_number, adapter_type, payment_terms)
             VALUES ($1, 'North Bay Alignment & Calibration', 'NBAC-94949', 'MANUAL', 'Net 15')
             RETURNING id`,
            [shopAId],
          )
        ).rows[0]!.id;

    // 2. Idempotently find or create Warranty & Sublet Demo RO + Finalized Invoice
    const existingClaim = await client.query<{
      id: string;
      ro_id: string;
      invoice_id: string | null;
    }>(
      `SELECT id, ro_id, invoice_id
       FROM public.warranty_claims
       WHERE shop_id = $1
         AND contract_number = 'AVC-9941820'
         AND claim_number = 'CLM-2026-7710'
       LIMIT 1`,
      [shopAId],
    );

    let roId: string;
    let invoiceId: string;
    let jobId: string;
    let partLineItemId: string | null = null;
    let subletLineItemId: string | null = null;

    if (existingClaim.rows[0]?.ro_id && existingClaim.rows[0]?.invoice_id) {
      roId = existingClaim.rows[0].ro_id;
      invoiceId = existingClaim.rows[0].invoice_id;
      const lines = await client.query<{ id: string; line_type: string; job_id: string | null }>(
        `SELECT id, line_type, job_id FROM public.line_items WHERE shop_id = $1 AND ro_id = $2 ORDER BY sort_order ASC`,
        [shopAId, roId],
      );
      jobId = lines.rows[0]?.job_id ?? '';
      partLineItemId = lines.rows.find((l) => l.line_type === 'PART')?.id ?? null;
      subletLineItemId = lines.rows.find((l) => l.line_type === 'SUBLET')?.id ?? null;
    } else {
      const shopInfo = await client.query<{ next_ro_number: number; next_invoice_number: number }>(
        `SELECT next_ro_number, next_invoice_number FROM public.shops WHERE id = $1 FOR UPDATE`,
        [shopAId],
      );
      const maxRo = await client.query<{ max_ro: number }>(
        `SELECT COALESCE(MAX(ro_number), 1102) AS max_ro FROM public.repair_orders WHERE shop_id = $1`,
        [shopAId],
      );
      const maxInv = await client.query<{ max_inv: number }>(
        `SELECT COALESCE(MAX(invoice_number), 1002) AS max_inv FROM public.invoices WHERE shop_id = $1`,
        [shopAId],
      );
      const roNumber = Math.max(
        1103,
        shopInfo.rows[0]?.next_ro_number ?? 1103,
        (maxRo.rows[0]?.max_ro ?? 1102) + 1,
      );
      const invoiceNumber = Math.max(
        1003,
        shopInfo.rows[0]?.next_invoice_number ?? 1003,
        (maxInv.rows[0]?.max_inv ?? 1002) + 1,
      );

      roId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.repair_orders (
             shop_id, ro_number, customer_id, vehicle_id, advisor_user_id, lead_tech_user_id,
             bay_label, lane_status, odometer_in, odometer_out,
             customer_concern, promised_ceiling_cents, locked_financial_version
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             'Bay 2', 'INVOICED', 64310, 64314,
             'Charging system warning light & alignment pull under extended service contract',
             137004, 1
           ) RETURNING id`,
          [shopAId, roNumber, customerAId, vehicleAId, advisorAId, techAId],
        )
      ).rows[0]!.id;

      await client.query(
        `UPDATE public.shops
         SET next_ro_number = GREATEST(next_ro_number, $2),
             next_invoice_number = GREATEST(next_invoice_number, $3)
         WHERE id = $1`,
        [shopAId, roNumber + 1, invoiceNumber + 1],
      );

      jobId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.jobs (
             shop_id, ro_id, title, customer_description, tech_user_id,
             approval_status, work_status, sort_order
           ) VALUES (
             $1, $2, 'Extended Warranty Powertrain & Alignment Repair',
             'Remanufactured high-output alternator, drive belt service, and 4-wheel laser alignment.',
             $3, 'AUTHORIZED', 'COMPLETED', 1
           ) RETURNING id`,
          [shopAId, roId, techAId],
        )
      ).rows[0]!.id;

      const insertedLines = await client.query<{ id: string; line_type: string }>(
        `INSERT INTO public.line_items (
           shop_id, ro_id, job_id, line_type, part_condition, description, sku, brand,
           vendor_id, qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
           core_cost_cents, core_price_cents, line_subtotal_cents, is_taxable, tax_category,
           labor_rate_cents, tech_user_id, is_locked_by_auth, sort_order
         ) VALUES
         ($1, $2, $3, 'PART', 'OEM', 'ACDelco Remanufactured High-Output Alternator', 'ALT-GM-160A', 'ACDelco',
          $4, '1.0000', '0.00', '0.00', 31500, 54000,
          5500, 5500, 59500, true, 'PARTS', 0, $5, true, 1),
         ($1, $2, $3, 'REPAIR_LABOR', 'NONE', 'Alternator & Drive Belt Replacement', NULL, NULL,
          NULL, '1.0000', '3.00', '3.00', 0, 18500,
          0, 0, 55500, false, 'LABOR', 18500, $5, true, 2),
         ($1, $2, $3, 'SUBLET', 'NONE', '4-Wheel Laser Alignment & Steering Angle Calibration', NULL, NULL,
          $6, '1.0000', '0.00', '0.00', 9500, 16500,
          0, 0, 16500, false, 'SUBLET', 0, $5, true, 3)
         RETURNING id, line_type`,
        [shopAId, roId, jobId, vendorAId, techAId, northBayAlignmentVendorId],
      );
      partLineItemId = insertedLines.rows.find((l) => l.line_type === 'PART')?.id ?? null;
      subletLineItemId = insertedLines.rows.find((l) => l.line_type === 'SUBLET')?.id ?? null;

      const snap = {
        ro_number: roNumber,
        invoice_number: invoiceNumber,
        parts_subtotal_cents: 54000,
        cores_subtotal_cents: 5500,
        labor_subtotal_cents: 55500,
        sublet_subtotal_cents: 16500,
        tax_cents: 5504,
        grand_total_cents: 137004,
      };
      const snapHash = createHash('sha256').update(JSON.stringify(snap)).digest('hex');

      const revId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.ro_revisions (
             shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
             authorized_ceiling_cents, parts_subtotal_cents, cores_subtotal_cents,
             labor_subtotal_cents, sublet_subtotal_cents, tax_cents, grand_total_cents, created_by_user_id
           ) VALUES (
             $1, $2, 1, 'INITIAL_ESTIMATE', 'AUTHORIZED', $3::jsonb, $4,
             137004, 54000, 5500, 55500, 16500, 5504, 137004, $5
           ) RETURNING id`,
          [shopAId, roId, JSON.stringify(snap), snapHash, advisorAId],
        )
      ).rows[0]!.id;

      await client.query(`UPDATE public.jobs SET authorized_revision_id = $1 WHERE id = $2`, [
        revId,
        jobId,
      ]);

      await client.query(
        `INSERT INTO public.authorization_events (
           shop_id, ro_id, ro_revision_id, channel, authorizer_name, authorizer_contact,
           old_parts_return_ack, delta_cents, authorized_total_cents, recorded_by_user_id
         ) VALUES (
           $1, $2, $3, 'IN_PERSON_SIGN', 'Elena Vance', '+14155550191',
           true, 0, 137004, $4
         )`,
        [shopAId, roId, revId, advisorAId],
      );

      invoiceId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.invoices (
             shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
             parts_subtotal_cents, labor_subtotal_cents, sublet_subtotal_cents,
             fees_subtotal_cents, cores_subtotal_cents, discount_cents, tax_cents,
             grand_total_cents, amount_paid_cents, balance_due_cents, status,
             finalized_at, finalized_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5::jsonb,
             54000, 55500, 16500, 0, 5500, 0, 5504,
             137004, 0, 137004, 'OPEN', now() - interval '1 day', $6
           ) RETURNING id`,
          [shopAId, roId, invoiceNumber, revId, JSON.stringify(snap), advisorAId],
        )
      ).rows[0]!.id;

      await client.query(
        `UPDATE public.repair_orders
         SET active_authorized_revision_id = $1, finalized_invoice_id = $2
         WHERE id = $3`,
        [revId, invoiceId, roId],
      );
    }

    // 3. Seed 3 realistic parts_core_returns rows (OVERDUE, EXPIRING_7D, OPEN)
    let coresSeeded = 0;
    if (partLineItemId) {
      const c1 = await client.query(
        `INSERT INTO public.parts_core_returns (
           shop_id, ro_id, ro_line_item_id, vendor_id, part_sku, part_description,
           qty, customer_core_cents, customer_core_tax_cents, vendor_core_cents,
           status, return_deadline_date, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, 'ALT-GM-160A', 'ACDelco Reman Alternator Core (160A)',
           1.0000, 5500, 509, 5500, 'IN_CORE_BIN', (CURRENT_DATE - interval '7 days')::date, $5
         )
         ON CONFLICT (shop_id, ro_line_item_id) WHERE ro_line_item_id IS NOT NULL DO NOTHING`,
        [shopAId, roId, partLineItemId, vendorAId, advisorAId],
      );
      coresSeeded += c1.rowCount ?? 0;
    }

    const extraCores = [
      {
        vendorId: napaVendorId,
        sku: 'STR-22841',
        desc: 'Reman Electric Steering Rack Core',
        custCents: 12500,
        taxCents: 1156,
        vendCents: 12500,
        status: 'AWAITING_PICKUP',
        deadlineOffset: 3,
        driver: 'D. Ortiz (NAPA Route)',
        rma: null as string | null,
      },
      {
        vendorId: vendorAId,
        sku: 'ACD-48AGM',
        desc: 'Group 48 AGM Battery Core',
        custCents: 2200,
        taxCents: 204,
        vendCents: 2200,
        status: 'SHIPPED_TO_VENDOR',
        deadlineOffset: 21,
        driver: null as string | null,
        rma: 'CORE-RMA-8841',
      },
    ];

    for (const core of extraCores) {
      const exists = await client.query<{ id: string }>(
        `SELECT id FROM public.parts_core_returns
         WHERE shop_id = $1 AND part_sku = $2 AND part_description = $3
         LIMIT 1`,
        [shopAId, core.sku, core.desc],
      );
      if (!exists.rows[0]) {
        await client.query(
          `INSERT INTO public.parts_core_returns (
             shop_id, vendor_id, part_sku, part_description, qty,
             customer_core_cents, customer_core_tax_cents, vendor_core_cents,
             status, return_deadline_date, rma_number, pickup_driver_name,
             shipped_at, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, 1.0000,
             $5, $6, $7, $8,
             (CURRENT_DATE + ($9::int * interval '1 day'))::date,
             $10, $11,
             CASE WHEN $8 = 'SHIPPED_TO_VENDOR' THEN now() - interval '2 days' ELSE NULL END,
             $12
           )`,
          [
            shopAId,
            core.vendorId,
            core.sku,
            core.desc,
            core.custCents,
            core.taxCents,
            core.vendCents,
            core.status,
            core.deadlineOffset,
            core.rma,
            core.driver,
            advisorAId,
          ],
        );
        coresSeeded += 1;
      }
    }

    // 4. Seed 1 Defective RMA & Labor Claim
    await client.query(
      `INSERT INTO public.parts_rma_claims (
         shop_id, claim_number, claim_type, status, vendor_id, original_ro_id,
         part_sku, part_description, qty, rma_number, tracking_number, failure_reason,
         install_date, install_odometer, failure_odometer, parts_claim_cents, labor_claim_cents,
         credited_cents, submitted_at, shipped_at, created_by_user_id
       ) VALUES (
         $1, 'RMA-2026-0412', 'WARRANTY_LABOR_CLAIM', 'CREDIT_PENDING', $2, $3,
         'WP-BOSCH-HPFP', 'Bosch High-Pressure Fuel Pump (Defective Out-of-Box)', 1.0000,
         'WP-RMA-77491', '1Z999AA10192837465',
         'Internal check-valve bleed-down causing extended hot crank immediately post-install',
         (CURRENT_DATE - interval '14 days')::date, 48100, 48112,
         42500, 27750, 0, now() - interval '4 days', now() - interval '3 days', $4
       )
       ON CONFLICT (shop_id, claim_number) DO NOTHING`,
      [shopAId, worldpacVendorId, roId, advisorAId],
    );
    const rmaClaimId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.parts_rma_claims WHERE shop_id = $1 AND claim_number = 'RMA-2026-0412' LIMIT 1`,
        [shopAId],
      )
    ).rows[0]!.id;

    // 5. Seed 1 Extended Warranty Claim awaiting split pay
    let warrantyClaimId = existingClaim.rows[0]?.id;
    if (!warrantyClaimId) {
      warrantyClaimId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.warranty_claims (
             shop_id, ro_id, invoice_id, provider_name, contract_number, claim_number,
             adjuster_name, adjuster_phone, adjuster_email, authorization_code,
             deductible_cents, authorized_labor_rate_cents, authorized_parts_cents,
             authorized_labor_cents, authorized_sublet_cents, authorized_tax_cents,
             authorized_total_cents, warranty_payable_cents, customer_responsibility_cents,
             warranty_paid_cents, status, submitted_at, approved_at, created_by_user_id
           ) VALUES (
             $1, $2, $3, 'Assurant Vehicle Care', 'AVC-9941820', 'CLM-2026-7710',
             'Marcus Bell', '+18005550174', 'claims@assurant-demo.example', 'AUTH-AVC-4402',
             10000, 17500, 54000, 52500, 16500, 5504,
             128504, 118504, 18500, 0, 'APPROVED',
             now() - interval '2 days', now() - interval '1 day', $4
           ) RETURNING id`,
          [shopAId, roId, invoiceId, advisorAId],
        )
      ).rows[0]!.id;
    }

    // 6. Seed 1 Sublet Work Order
    await client.query(
      `INSERT INTO public.sublet_work_orders (
         shop_id, sublet_po_number, ro_id, job_id, ro_line_item_id, vendor_id,
         category, description, vendor_invoice_no, vendor_cost_cents, customer_price_cents,
         is_taxable, status, dispatched_at, completed_at, created_by_user_id
       ) VALUES (
         $1, 'SUB-2026-019', $2, $3, $4, $5,
         'ALIGNMENT', '4-Wheel Laser Alignment & Steering Angle Calibration', 'NBAC-5510',
         9500, 16500, false, 'INVOICED_ON_RO',
         now() - interval '2 days', now() - interval '1 day', $6
       )
       ON CONFLICT (shop_id, sublet_po_number) DO NOTHING`,
      [shopAId, roId, jobId || null, subletLineItemId, northBayAlignmentVendorId, advisorAId],
    );
    const subletWorkOrderId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.sublet_work_orders WHERE shop_id = $1 AND sublet_po_number = 'SUB-2026-019' LIMIT 1`,
        [shopAId],
      )
    ).rows[0]!.id;

    if (isPool) {
      await client.query('COMMIT');
    }

    return {
      roId,
      invoiceId,
      warrantyClaimId,
      subletWorkOrderId,
      coresSeeded,
      rmaClaimId,
    };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}

export interface SeedV122KioskLoanerDemoResult {
  kioskDropoffIds: string[];
  loanerVehicleIds: string[];
  loanerAgreementId: string | null;
  shuttleRequestIds: string[];
}

/**
 * Idempotently populates V1.22 Shop A after-hours key-drop queue, courtesy loaner fleet,
 * active loaner agreement, and shuttle dispatch queue. Leaves seedTwoShops() untouched (0 diff).
 */
export async function seedV122KioskLoanerDemo(
  poolOrClient: Pool | PoolClient,
  seed?: Partial<SeedResult>,
): Promise<SeedV122KioskLoanerDemoResult> {
  const isPool = !('release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function');
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  const demoSignatureSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 60" width="240" height="60"><path d="M18 42 Q44 12 72 38 T138 28 T212 34" fill="none" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/></svg>';

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    const shopRow = seed?.shopAId
      ? (
          await client.query<{ id: string; name: string; address: string | null }>(
            `SELECT id, name, address FROM public.shops WHERE id = $1 LIMIT 1`,
            [seed.shopAId],
          )
        ).rows[0]!
      : (
          await client.query<{ id: string; name: string; address: string | null }>(
            `SELECT id, name, address FROM public.shops ORDER BY created_at ASC LIMIT 1`,
          )
        ).rows[0]!;

    const shopAId = shopRow.id;
    const shopAddressLabel = shopRow.address
      ? `${shopRow.name} — ${shopRow.address}`
      : `${shopRow.name} — 412 Bel Marin Keys Blvd, Novato, CA`;

    const advisorAId =
      seed?.advisorAId ??
      (
        await client.query<{ user_id: string }>(
          `SELECT usr.user_id FROM public.user_shop_roles usr
           JOIN public.roles r ON r.id = usr.role_id
           WHERE usr.shop_id = $1 AND r.code IN ('SERVICE_ADVISOR', 'MANAGER', 'OWNER')
           ORDER BY usr.created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]!.user_id;

    const customerAId =
      seed?.customerAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.customers
           WHERE shop_id = $1 AND customer_type = 'RETAIL'
           ORDER BY created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]!.id;

    const vehicleAId =
      seed?.vehicleAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.vehicles
           WHERE shop_id = $1 AND customer_id = $2
           ORDER BY created_at ASC LIMIT 1`,
          [shopAId, customerAId],
        )
      ).rows[0]?.id ??
      null;

    const roAId =
      seed?.shopARoIds?.[0] ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.repair_orders
           WHERE shop_id = $1 AND customer_id = $2
           ORDER BY created_at ASC LIMIT 1`,
          [shopAId, customerAId],
        )
      ).rows[0]?.id ??
      null;

    // 1. Ensure shops.after_hours_kiosk_enabled = true on Shop A
    await client.query(
      `UPDATE public.shops SET after_hours_kiosk_enabled = true WHERE id = $1`,
      [shopAId],
    );

    // 2. Idempotently insert 2 kiosk_dropoffs
    await client.query(
      `INSERT INTO public.kiosk_dropoffs (
         shop_id, key_tag_code, customer_name, customer_phone, customer_email, sms_opt_in,
         vehicle_year, vehicle_make, vehicle_model, vehicle_color, license_plate, plate_state,
         odometer, concern_summary, walkaround_notes, signature_svg,
         authorized_diag_cents, authorization_accepted, authorized_at,
         dropoff_locker_number, status
       ) VALUES (
         $1, 'KD-101', 'Jordan Morales', '+14155550188', 'jordan.morales@demo.example', true,
         2021, 'Subaru', 'Outback', 'Silver', '8SUB901', 'CA',
         54210, 'Check engine light flashing above 50 mph and slight brake pedal pulsation.',
         'Minor scuff on passenger rear bumper corner.', $2,
         18500, true, now() - interval '3 hours',
         'Locker 3', 'WAITING_KEYS'
       )
       ON CONFLICT (shop_id, key_tag_code) DO NOTHING`,
      [shopAId, demoSignatureSvg],
    );

    await client.query(
      `INSERT INTO public.kiosk_dropoffs (
         shop_id, key_tag_code, customer_name, customer_phone, sms_opt_in,
         customer_id, vehicle_id, vehicle_year, vehicle_make, vehicle_model, vehicle_color,
         license_plate, plate_state, odometer, concern_summary, walkaround_notes, signature_svg,
         authorized_diag_cents, authorization_accepted, authorized_at,
         dropoff_locker_number, key_received_at, status
       ) VALUES (
         $1, 'KD-102', 'Elena Vance', '+14155550142', true,
         $2, $3, 2019, 'Honda', 'Accord', 'Blue',
         '7HON412', 'CA', 64420, '60k maintenance service & rear brake squeal when reversing.',
         'Clean body walkaround.', $4,
         0, true, now() - interval '2 hours',
         'Locker 1', now() - interval '1 hour', 'CHECKED_IN'
       )
       ON CONFLICT (shop_id, key_tag_code) DO NOTHING`,
      [shopAId, customerAId, vehicleAId, demoSignatureSvg],
    );

    const dropoffRows = await client.query<{ id: string }>(
      `SELECT id FROM public.kiosk_dropoffs
       WHERE shop_id = $1 AND key_tag_code IN ('KD-101', 'KD-102')
       ORDER BY key_tag_code ASC`,
      [shopAId],
    );

    // 3. Idempotently insert 2 loaner_vehicles (LNR-01 CHECKED_OUT, LNR-02 AVAILABLE EXPIRING_30D)
    await client.query(
      `INSERT INTO public.loaner_vehicles (
         shop_id, unit_number, year, make, model, color, vin, license_plate, plate_state,
         current_odometer, fuel_level_pct, daily_rate_cents, included_miles_per_day,
         excess_mile_rate_cents, fuel_full_tank_fee_cents, late_daily_fee_cents,
         insurance_policy_number, insurance_expires_date, registration_expires_date, status
       ) VALUES (
         $1, 'LNR-01', 2023, 'Toyota', 'Corolla LE', 'White', '5YFB4MDE3PP000101',
         '9LNR101', 'CA', 18420, 100, 0, 100, 50, 8000, 4500,
         'OM-FLEET-101', (CURRENT_DATE + interval '180 days')::date, (CURRENT_DATE + interval '240 days')::date,
         'CHECKED_OUT'
       )
       ON CONFLICT (shop_id, unit_number) DO NOTHING`,
      [shopAId],
    );

    await client.query(
      `INSERT INTO public.loaner_vehicles (
         shop_id, unit_number, year, make, model, color, vin, license_plate, plate_state,
         current_odometer, fuel_level_pct, daily_rate_cents, included_miles_per_day,
         excess_mile_rate_cents, fuel_full_tank_fee_cents, late_daily_fee_cents,
         insurance_policy_number, insurance_expires_date, registration_expires_date, status
       ) VALUES (
         $1, 'LNR-02', 2024, 'Mazda', 'CX-5 Select', 'Gray', 'JM3KFBCM8R0000202',
         '9LNR202', 'CA', 9150, 100, 3500, 120, 50, 8500, 5500,
         'OM-FLEET-202', (CURRENT_DATE + interval '15 days')::date, (CURRENT_DATE + interval '210 days')::date,
         'AVAILABLE'
       )
       ON CONFLICT (shop_id, unit_number) DO NOTHING`,
      [shopAId],
    );

    const loanerRows = await client.query<{ id: string; unit_number: string }>(
      `SELECT id, unit_number FROM public.loaner_vehicles
       WHERE shop_id = $1 AND unit_number IN ('LNR-01', 'LNR-02')
       ORDER BY unit_number ASC`,
      [shopAId],
    );
    const lnr01Id = loanerRows.rows.find((r) => r.unit_number === 'LNR-01')!.id;

    // 4. Insert 1 active loaner agreement on LNR-01 if none active
    const existingActiveAg = await client.query<{ id: string }>(
      `SELECT id FROM public.loaner_agreements
       WHERE shop_id = $1 AND loaner_vehicle_id = $2 AND status IN ('ACTIVE', 'OVERDUE')
       LIMIT 1`,
      [shopAId, lnr01Id],
    );
    let loanerAgreementId: string | null = existingActiveAg.rows[0]?.id ?? null;
    if (!loanerAgreementId) {
      await client.query(
        `INSERT INTO public.loaner_agreements (
           shop_id, agreement_number, loaner_vehicle_id, ro_id, customer_id,
           driver_license_number, driver_license_state, driver_license_expires_date,
           customer_insurance_carrier, customer_insurance_policy_no, customer_insurance_expires_date,
           status, checked_out_at, due_back_at, odometer_out, fuel_out_pct,
           daily_rate_cents, included_miles_per_day, excess_mile_rate_cents,
           fuel_full_tank_fee_cents, late_daily_fee_cents,
           damage_notes_out, signature_svg, signed_at, checked_out_by_user_id
         ) VALUES (
           $1, 'LA-2026-001', $2, $3, $4,
           'D7492018', 'CA', (CURRENT_DATE + interval '540 days')::date,
           'State Farm', 'SF-9920144', (CURRENT_DATE + interval '120 days')::date,
           'ACTIVE', now() - interval '1 day', now() + interval '1 day', 18420, 100,
           0, 100, 50, 8000, 4500,
           'Clean exterior; minor curb scuff on front-right wheel cover.',
           $5, now() - interval '1 day', $6
         )
         ON CONFLICT (shop_id, agreement_number) DO NOTHING`,
        [shopAId, lnr01Id, roAId, customerAId, demoSignatureSvg, advisorAId],
      );
      loanerAgreementId =
        (
          await client.query<{ id: string }>(
            `SELECT id FROM public.loaner_agreements WHERE shop_id = $1 AND agreement_number = 'LA-2026-001' LIMIT 1`,
            [shopAId],
          )
        ).rows[0]?.id ?? null;
    }

    // 5. Idempotently insert 2 shuttle_requests
    const shuttleSpecs = [
      {
        passengerName: 'Marcus Sterling',
        passengerPhone: '+14155550191',
        direction: 'DROP_OFF',
        pickupAddress: shopAddressLabel,
        dropoffAddress: '880 Rowland Blvd, Suite 200, Novato, CA',
        windowStartSql: `now() + interval '30 minutes'`,
        windowEndSql: `now() + interval '60 minutes'`,
        customerId: null as string | null,
        roId: null as string | null,
        assignedDriverUserId: null as string | null,
        status: 'REQUESTED',
        dispatchedAtSql: 'NULL',
      },
      {
        passengerName: 'Elena Vance',
        passengerPhone: '+14155550142',
        direction: 'PICK_UP',
        pickupAddress: '1450 Grant Ave, Novato, CA',
        dropoffAddress: shopAddressLabel,
        windowStartSql: `now() + interval '2 hours'`,
        windowEndSql: `now() + interval '2 hours 30 minutes'`,
        customerId: customerAId,
        roId: roAId,
        assignedDriverUserId: advisorAId,
        status: 'ASSIGNED',
        dispatchedAtSql: `now() - interval '10 minutes'`,
      },
    ];

    const shuttleRequestIds: string[] = [];
    for (const ride of shuttleSpecs) {
      const existingRide = await client.query<{ id: string }>(
        `SELECT id FROM public.shuttle_requests
         WHERE shop_id = $1 AND passenger_name = $2 AND direction = $3
         LIMIT 1`,
        [shopAId, ride.passengerName, ride.direction],
      );
      if (existingRide.rows[0]) {
        shuttleRequestIds.push(existingRide.rows[0].id);
      } else {
        const insertedRide = await client.query<{ id: string }>(
          `INSERT INTO public.shuttle_requests (
             shop_id, ro_id, customer_id, passenger_name, passenger_phone, direction,
             pickup_address, dropoff_address, scheduled_window_start, scheduled_window_end,
             passenger_count, needs_child_seat, assigned_driver_user_id, status,
             dispatched_at, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, ${ride.windowStartSql}, ${ride.windowEndSql},
             1, false, $9, $10, ${ride.dispatchedAtSql}, $11
           ) RETURNING id`,
          [
            shopAId,
            ride.roId,
            ride.customerId,
            ride.passengerName,
            ride.passengerPhone,
            ride.direction,
            ride.pickupAddress,
            ride.dropoffAddress,
            ride.assignedDriverUserId,
            ride.status,
            advisorAId,
          ],
        );
        shuttleRequestIds.push(insertedRide.rows[0]!.id);
      }
    }

    if (isPool) {
      await client.query('COMMIT');
    }

    return {
      kioskDropoffIds: dropoffRows.rows.map((r) => r.id),
      loanerVehicleIds: loanerRows.rows.map((r) => r.id),
      loanerAgreementId,
      shuttleRequestIds,
    };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}

export interface SeedV123MultiShopDemoResult {
  orgAId: string;
  shopAId: string;
  shopA2Id: string;
  partsUserId: string;
  transferId: string;
}

/**
 * Idempotently populates V1.23 Multi-Location Enterprise Rollup & Inter-Shop Parts Transfer demo data:
 * creates Shop A2 ("Petaluma Branch") inside Org A (never touching Org B), grants OWNER / SERVICE_ADVISOR
 * / PARTS_MANAGER roles across Shop A & Shop A2, seeds Shop A2 stockroom items + closed invoice & WIP RO,
 * and creates seeded transfer TRF-2026-001. Leaves seedTwoShops() completely untouched.
 */
export async function seedV123MultiShopDemo(
  poolOrClient: Pool | PoolClient,
  seed?: Partial<SeedResult>,
): Promise<SeedV123MultiShopDemoResult> {
  const isPool = !(
    'release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function'
  );
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    const shopARow = seed?.shopAId
      ? (
          await client.query<{
            id: string;
            organization_id: string;
            public_slug: string | null;
          }>(
            `SELECT id, organization_id, public_slug FROM public.shops WHERE id = $1 LIMIT 1`,
            [seed.shopAId],
          )
        ).rows[0]!
      : (
          await client.query<{
            id: string;
            organization_id: string;
            public_slug: string | null;
          }>(
            `SELECT id, organization_id, public_slug FROM public.shops ORDER BY created_at ASC LIMIT 1`,
          )
        ).rows[0]!;

    const shopAId = shopARow.id;
    const orgAId = seed?.orgAId ?? shopARow.organization_id;
    const branchSlug = shopARow.public_slug
      ? `${shopARow.public_slug}-petaluma`
      : 'branch-petaluma';

    const multiShopOwnerId =
      seed?.multiShopOwnerId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.users WHERE lower(btrim(email)) = 'owner@multishop.local' LIMIT 1`,
        )
      ).rows[0]?.id ??
      null;

    const advisorAId =
      seed?.advisorAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.users WHERE lower(btrim(email)) = 'advisor@shopa.local' LIMIT 1`,
        )
      ).rows[0]?.id ??
      (
        await client.query<{ user_id: string }>(
          `SELECT usr.user_id FROM public.user_shop_roles usr
           JOIN public.roles r ON r.id = usr.role_id
           WHERE usr.shop_id = $1 AND r.code IN ('SERVICE_ADVISOR', 'MANAGER', 'OWNER')
           ORDER BY usr.created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]!.user_id;

    // 1. Idempotently find or insert Shop A2 (Petaluma Branch) inside orgAId
    let shopA2Id = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.shops
         WHERE organization_id = $1 AND (public_slug = $2 OR name = 'Petaluma Branch')
         ORDER BY created_at ASC LIMIT 1`,
        [orgAId, branchSlug],
      )
    ).rows[0]?.id;

    if (!shopA2Id) {
      shopA2Id = (
        await client.query<{ id: string }>(
          `INSERT INTO public.shops (
             organization_id, name, public_slug, phone, address, state_code, compliance_profile,
             state_reg_label, state_reg_number, timezone, next_ro_number, next_invoice_number
           ) VALUES (
             $1, 'Petaluma Branch', $2, '+17075550144', '1200 Petaluma Blvd N, Petaluma, CA 94952',
             'CA', 'CA_BAR', 'BAR ARD #', 'ARD-00319405', 'America/Los_Angeles', 2001, 2001
           ) RETURNING id`,
          [orgAId, branchSlug],
        )
      ).rows[0]!.id;
    }

    // Default tax profile, labor matrix, and parts matrix on Shop A2 if missing
    await client.query(
      `INSERT INTO public.tax_jurisdiction_profiles (
         shop_id, name, parts_taxable, repair_labor_taxable, diag_labor_taxable,
         sublet_taxable, shop_supply_taxable, hazmat_taxable, core_taxable,
         refund_tax_on_core_return, tax_calculation_mode, combined_rate_ppm, components_jsonb, is_default
       )
       SELECT
         $1, 'Petaluma CA (Sonoma County) 9.00%', true, false, false,
         false, false, false, true,
         true, 'BUCKET_HALF_UP', 90000,
         '[{"name":"CA State","ratePpm":60000},{"name":"Sonoma County / Petaluma","ratePpm":30000}]'::jsonb,
         true
       WHERE NOT EXISTS (
         SELECT 1 FROM public.tax_jurisdiction_profiles WHERE shop_id = $1 AND is_default = true
       )`,
      [shopA2Id],
    );

    const existingLaborMatrix = await client.query<{ id: string }>(
      `SELECT id FROM public.labor_matrices WHERE shop_id = $1 AND is_default = true LIMIT 1`,
      [shopA2Id],
    );
    const laborMatrixA2Id = existingLaborMatrix.rows[0]
      ? existingLaborMatrix.rows[0].id
      : (
          await client.query<{ id: string }>(
            `INSERT INTO public.labor_matrices (shop_id, name, base_rate_cents, mode, tiers_jsonb, is_default)
             VALUES ($1, 'Standard Petaluma Retail', 17900, 'FLAT', '[]'::jsonb, true)
             RETURNING id`,
            [shopA2Id],
          )
        ).rows[0]!.id;

    const existingPartsMatrix = await client.query<{ id: string }>(
      `SELECT id FROM public.parts_matrices WHERE shop_id = $1 AND is_default = true LIMIT 1`,
      [shopA2Id],
    );
    const partsMatrixA2Id = existingPartsMatrix.rows[0]
      ? existingPartsMatrix.rows[0].id
      : (
          await client.query<{ id: string }>(
            `INSERT INTO public.parts_matrices (shop_id, name, mode, min_gp_floor_bps, tiers_jsonb, is_default)
             VALUES (
               $1, 'Standard Graduated Parts', 'COMPOUND_GRADUATED', 4000,
               '[{"minCostCents":0,"maxCostCents":5000,"multiplierBps":22000},{"minCostCents":5000,"maxCostCents":50000,"multiplierBps":16500}]'::jsonb,
               true
             )
             RETURNING id`,
            [shopA2Id],
          )
        ).rows[0]!.id;

    // 2. Role grants inside Org A (never touching Org B) + Parts Manager account
    const roleRows = await client.query<{ id: string; code: string }>(
      `SELECT id, code FROM public.roles WHERE shop_id IS NULL AND code IN ('OWNER', 'SERVICE_ADVISOR', 'PARTS_MANAGER')`,
    );
    const roleMap = new Map(roleRows.rows.map((r) => [r.code, r.id]));

    if (multiShopOwnerId && roleMap.has('OWNER')) {
      await client.query(
        `INSERT INTO public.user_shop_roles (shop_id, user_id, role_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (shop_id, user_id, role_id) DO NOTHING`,
        [shopA2Id, multiShopOwnerId, roleMap.get('OWNER')!],
      );
    }

    if (roleMap.has('SERVICE_ADVISOR')) {
      await client.query(
        `INSERT INTO public.user_shop_roles (shop_id, user_id, role_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (shop_id, user_id, role_id) DO NOTHING`,
        [shopA2Id, advisorAId, roleMap.get('SERVICE_ADVISOR')!],
      );
    }

    await client.query(
      `INSERT INTO public.users (organization_id, shop_id, email, password_hash, full_name, is_active)
       VALUES ($1, $2, 'parts@shopa.local', '$argon2id$v=19$m=65536,t=3,p=4$dummyhashPartsA', 'Sam Brooks', true)
       ON CONFLICT (email) DO NOTHING`,
      [orgAId, shopAId],
    );
    const partsUserId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.users WHERE lower(btrim(email)) = 'parts@shopa.local' LIMIT 1`,
      )
    ).rows[0]!.id;

    if (roleMap.has('PARTS_MANAGER')) {
      const partsRoleId = roleMap.get('PARTS_MANAGER')!;
      await client.query(
        `INSERT INTO public.user_shop_roles (shop_id, user_id, role_id)
         VALUES ($1, $2, $3), ($4, $2, $3)
         ON CONFLICT (shop_id, user_id, role_id) DO NOTHING`,
        [shopAId, partsUserId, partsRoleId, shopA2Id],
      );
    }

    // 3. Shop A2 Stockroom Items + Opening Balances
    await client.query(
      `INSERT INTO public.inventory_items (
         shop_id, sku, brand, description, bin_location, qty_on_hand, reorder_point,
         avg_cost_cents, default_retail_cents, default_core_cents
       ) VALUES
       ($1, 'ACD-17D1363CH', 'ACDelco Gold', 'ACDelco Gold Ceramic Front Brake Pad Set', 'P-101', '2.0000', '2.0000', 4600, 9800, 0),
       ($1, 'ACD-PF63', 'ACDelco', 'ACDelco GM Duraguard Spin-On Oil Filter', 'P-010', '4.0000', '6.0000', 650, 1595, 0),
       ($1, 'MOB-5W30-DEX', 'Mobil 1', 'Mobil 1 5W-30 Full Synthetic dexos1 (qt)', 'P-OIL', '24.0000', '12.0000', 625, 1395, 0)
       ON CONFLICT (shop_id, sku) DO NOTHING`,
      [shopA2Id],
    );

    const a2MovCount = (
      await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.inventory_movements WHERE shop_id = $1`,
        [shopA2Id],
      )
    ).rows[0]!.cnt;

    if (a2MovCount === 0) {
      await client.query(
        `INSERT INTO public.inventory_movements (
           shop_id, inventory_item_id, movement_type, qty_delta, qty_after, reserved_after,
           unit_cost_cents, value_delta_cents, bin_location, reason, created_by_user_id
         )
         SELECT
           ii.shop_id,
           ii.id,
           'OPENING_BALANCE',
           ii.qty_on_hand,
           ii.qty_on_hand,
           0.0000,
           ii.avg_cost_cents,
           ((ROUND(ii.qty_on_hand * 10000)::bigint * ii.avg_cost_cents + 5000) / 10000),
           ii.bin_location,
           'Initial Petaluma branch opening stockroom balance',
           $2
         FROM public.inventory_items ii
         WHERE ii.shop_id = $1
         ORDER BY ii.sku ASC`,
        [shopA2Id, partsUserId],
      );
    }

    // 4. Shop A2 Benchmark Closed Invoice (RO #2001) & Open WIP (RO #2002)
    const a2RoCount = (
      await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.repair_orders WHERE shop_id = $1`,
        [shopA2Id],
      )
    ).rows[0]!.cnt;

    if (a2RoCount === 0) {
      const custA2Id = (
        await client.query<{ id: string }>(
          `INSERT INTO public.customers (
             shop_id, customer_type, first_name, last_name, phone_e164, email,
             sms_opt_in, default_labor_matrix_id, default_parts_matrix_id
           ) VALUES (
             $1, 'RETAIL', 'Claire', 'Bennett', '+17075550192', 'claire.bennett@demo.example',
             true, $2, $3
           ) RETURNING id`,
          [shopA2Id, laborMatrixA2Id, partsMatrixA2Id],
        )
      ).rows[0]!.id;

      const vehA2Id = (
        await client.query<{ id: string }>(
          `INSERT INTO public.vehicles (
             shop_id, customer_id, vin, vin_check_digit_valid, license_plate, plate_state,
             year, make, model, trim, engine, odometer_last, odometer_unit
           ) VALUES (
             $1, $2, 'JF2SKAJC0LH412345', false, '8PET204', 'CA',
             2020, 'Subaru', 'Forester', 'Limited', '2.5L H4', 48120, 'MI'
           ) RETURNING id`,
          [shopA2Id, custA2Id],
        )
      ).rows[0]!.id;

      const closedRoId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.repair_orders (
             shop_id, ro_number, customer_id, vehicle_id, advisor_user_id,
             bay_label, lane_status, odometer_in, odometer_out, customer_concern, promised_ceiling_cents
           ) VALUES (
             $1, 2001, $2, $3, $4, 'Bay 1', 'CLOSED', 48120, 48124,
             'Front brake service & 48k maintenance inspection', 50000
           ) RETURNING id`,
          [shopA2Id, custA2Id, vehA2Id, advisorAId],
        )
      ).rows[0]!.id;

      const closedJobId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.jobs (
             shop_id, ro_id, title, customer_description, approval_status, work_status, sort_order
           ) VALUES (
             $1, $2, 'Front Brake Pad Service & Inspection',
             'Replace front ceramic pads and inspect rotors', 'AUTHORIZED', 'COMPLETED', 1
           ) RETURNING id`,
          [shopA2Id, closedRoId],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO public.line_items (
           shop_id, ro_id, job_id, line_type, part_condition, description, sku,
           qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
           line_subtotal_cents, is_taxable, tax_category, labor_rate_cents, sort_order
         ) VALUES
         ($1, $2, $3, 'PART', 'OEM', 'Ceramic Front Brake Pad Set', 'ACD-17D1363CH', '2.0000', '0.00', '0.00', 4600, 5100, 10200, true, 'PARTS', 0, 1),
         ($1, $2, $3, 'REPAIR_LABOR', 'NONE', 'Front Brake Service Labor (2.00h)', null, '1.0000', '2.00', '2.00', 0, 17900, 35800, false, 'LABOR', 17900, 2)`,
        [shopA2Id, closedRoId, closedJobId],
      );

      const snapshotObj = {
        roNumber: 2001,
        partsSubtotalCents: 10200,
        laborSubtotalCents: 35800,
        taxCents: 2950,
        grandTotalCents: 48950,
      };
      const snapshotSha = createHash('sha256')
        .update(JSON.stringify(snapshotObj))
        .digest('hex');

      const revId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.ro_revisions (
             shop_id, ro_id, revision_number, revision_type, status,
             snapshot_jsonb, snapshot_sha256, authorized_ceiling_cents,
             parts_subtotal_cents, labor_subtotal_cents, tax_cents, grand_total_cents,
             created_by_user_id
           ) VALUES (
             $1, $2, 1, 'INITIAL_ESTIMATE', 'AUTHORIZED',
             $3::jsonb, $4, 48950,
             10200, 35800, 2950, 48950, $5
           ) RETURNING id`,
          [shopA2Id, closedRoId, JSON.stringify(snapshotObj), snapshotSha, advisorAId],
        )
      ).rows[0]!.id;

      const invoiceId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.invoices (
             shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
             parts_subtotal_cents, labor_subtotal_cents, tax_cents, grand_total_cents,
             amount_paid_cents, balance_due_cents, status, finalized_by_user_id
           ) VALUES (
             $1, $2, 2001, $3, $4::jsonb,
             10200, 35800, 2950, 48950,
             48950, 0, 'PAID', $5
           ) RETURNING id`,
          [shopA2Id, closedRoId, revId, JSON.stringify(snapshotObj), advisorAId],
        )
      ).rows[0]!.id;

      await client.query(
        `UPDATE public.repair_orders
         SET active_authorized_revision_id = $2, finalized_invoice_id = $3
         WHERE id = $1`,
        [closedRoId, revId, invoiceId],
      );

      // Open WIP RO #2002
      const wipRoId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.repair_orders (
             shop_id, ro_number, customer_id, vehicle_id, advisor_user_id,
             bay_label, lane_status, odometer_in, customer_concern, promised_ceiling_cents
           ) VALUES (
             $1, 2002, $2, $3, $4, 'Bay 2', 'IN_BAY', 48310,
             'Suspension squeak over speed bumps & tire rotation', 35000
           ) RETURNING id`,
          [shopA2Id, custA2Id, vehA2Id, advisorAId],
        )
      ).rows[0]!.id;

      const wipJobId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.jobs (
             shop_id, ro_id, title, customer_description, approval_status, work_status, sort_order
           ) VALUES (
             $1, $2, 'Front Sway Bar Link & Rotation',
             'Inspect sway bar links and rotate all 4 tires', 'AUTHORIZED', 'IN_PROGRESS', 1
           ) RETURNING id`,
          [shopA2Id, wipRoId],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO public.line_items (
           shop_id, ro_id, job_id, line_type, part_condition, description,
           qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
           line_subtotal_cents, is_taxable, tax_category, labor_rate_cents, sort_order
         ) VALUES (
           $1, $2, $3, 'REPAIR_LABOR', 'NONE', 'Sway Bar Link Replacement & Rotation (1.50h)',
           '1.0000', '1.50', '1.50', 0, 17900, 26850, false, 'LABOR', 17900, 1
         )`,
        [shopA2Id, wipRoId, wipJobId],
      );

      await client.query(
        `UPDATE public.shops
         SET next_ro_number = GREATEST(next_ro_number, 2003),
             next_invoice_number = GREATEST(next_invoice_number, 2002)
         WHERE id = $1`,
        [shopA2Id],
      );
    }

    // 5. Idempotently insert seeded inter_shop_transfer TRF-2026-001 (Shop A -> Shop A2)
    await client.query(
      `INSERT INTO public.inter_shop_transfers (
         organization_id, transfer_number, from_shop_id, to_shop_id, status,
         total_cost_cents, notes, requested_by_user_id
       ) VALUES (
         $1, 'TRF-2026-001', $2, $3, 'REQUESTED',
         10800, 'Branch stock replenishment for front brake job', $4
       )
       ON CONFLICT (organization_id, transfer_number) DO NOTHING`,
      [orgAId, shopAId, shopA2Id, advisorAId],
    );

    const transferId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.inter_shop_transfers
         WHERE organization_id = $1 AND transfer_number = 'TRF-2026-001'
         LIMIT 1`,
        [orgAId],
      )
    ).rows[0]!.id;

    const sourceRotor = await client.query<{
      id: string;
      sku: string;
      brand: string | null;
      description: string;
      avg_cost_cents: string | number;
    }>(
      `SELECT id, sku, brand, description, avg_cost_cents
       FROM public.inventory_items
       WHERE shop_id = $1 AND sku = 'ACD-18A2802'
       LIMIT 1`,
      [shopAId],
    );

    if (sourceRotor.rows[0]) {
      const item = sourceRotor.rows[0];
      const unitCostCents = Number(item.avg_cost_cents);
      const lineCostCents = unitCostCents * 2;
      await client.query(
        `INSERT INTO public.inter_shop_transfer_lines (
           transfer_id, source_stock_item_id, sku, brand, description,
           qty_requested_micro, unit_cost_cents, line_cost_cents, sort_order
         ) VALUES (
           $1, $2, $3, $4, $5,
           20000, $6, $7, 0
         )
         ON CONFLICT (transfer_id, source_stock_item_id) DO NOTHING`,
        [
          transferId,
          item.id,
          item.sku,
          item.brand,
          item.description,
          unitCostCents,
          lineCostCents,
        ],
      );
    }

    if (isPool) {
      await client.query('COMMIT');
    }

    return {
      orgAId,
      shopAId,
      shopA2Id,
      partsUserId,
      transferId,
    };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}


export interface SeedV124GoLiveDemoResult {
  shopAId: string;
  backupDrillId: string;
  readinessSnapshotId: string;
}

/**
 * Idempotently populates V1.24 Shop A baseline Go-Live diagnostics:
 * 1 PASSED AES-256-GCM backup verification drill + 1 baseline readiness snapshot.
 * Leaves seedTwoShops() completely untouched.
 */
export async function seedV124GoLiveDemo(
  poolOrClient: Pool | PoolClient,
  seed?: Partial<SeedResult>,
): Promise<SeedV124GoLiveDemoResult> {
  const isPool = !(
    'release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function'
  );
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    const shopAId =
      seed?.shopAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.shops ORDER BY created_at ASC LIMIT 1`,
        )
      ).rows[0]!.id;

    const runByUserId =
      seed?.multiShopOwnerId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.users WHERE lower(btrim(email)) = 'owner@multishop.local' LIMIT 1`,
        )
      ).rows[0]?.id ??
      seed?.advisorAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.users WHERE shop_id = $1 ORDER BY created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]?.id ??
      null;

    const tableCounts = (
      await client.query<{
        customers: number;
        vehicles: number;
        repair_orders: number;
        invoices: number;
        inventory_items: number;
        canned_jobs: number;
        vendors: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM public.customers WHERE shop_id = $1) AS customers,
           (SELECT COUNT(*)::int FROM public.vehicles WHERE shop_id = $1) AS vehicles,
           (SELECT COUNT(*)::int FROM public.repair_orders WHERE shop_id = $1) AS repair_orders,
           (SELECT COUNT(*)::int FROM public.invoices WHERE shop_id = $1) AS invoices,
           (SELECT COUNT(*)::int FROM public.inventory_items WHERE shop_id = $1) AS inventory_items,
           (SELECT COUNT(*)::int FROM public.canned_jobs WHERE shop_id = $1) AS canned_jobs,
           (SELECT COUNT(*)::int FROM public.vendors WHERE shop_id = $1) AS vendors`,
        [shopAId],
      )
    ).rows[0]!;

    const drillSha = createHash('sha256')
      .update(`v124-seed-drill:${shopAId}:${JSON.stringify(tableCounts)}`)
      .digest('hex');

    await client.query(
      `INSERT INTO public.backup_verification_drills (
         shop_id, encryption_algo, sha256_checksum, verified_table_counts_jsonb,
         restore_duration_ms, status, error_summary, run_by_user_id
       )
       SELECT $1, 'AES-256-GCM', $2, $3::jsonb, 14, 'PASSED', NULL, $4
       WHERE NOT EXISTS (
         SELECT 1 FROM public.backup_verification_drills WHERE shop_id = $1
       )`,
      [shopAId, drillSha, JSON.stringify(tableCounts), runByUserId],
    );

    const backupDrillId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.backup_verification_drills
         WHERE shop_id = $1
         ORDER BY verified_at DESC LIMIT 1`,
        [shopAId],
      )
    ).rows[0]!.id;

    const baselineChecks = [
      {
        key: 'database_migration_head',
        category: 'DATABASE',
        label: 'PostgreSQL Migration Head (0024)',
        status: 'PASS',
        blocking: true,
        detail: 'Migration 0024_golive_backup_and_diagnostics.sql applied and verified.',
        fix_href: '#z69-readiness-scorecard',
        fix_label: 'Re-check',
      },
      {
        key: 'rls_tenant_isolation',
        category: 'SECURITY',
        label: 'FORCE ROW LEVEL SECURITY Isolation',
        status: 'PASS',
        blocking: true,
        detail: 'Core & Go-Live tenant tables enforce FORCE RLS for om_app.',
        fix_href: '#z69-readiness-scorecard',
        fix_label: 'Verified',
      },
      {
        key: 'storage_writability',
        category: 'DATABASE',
        label: 'Media & Backup Storage Writability',
        status: 'PASS',
        blocking: true,
        detail: 'Tenant storage path verified writable for backup & media assets.',
        fix_href: '#z69-backup-drill',
        fix_label: 'Verified',
      },
      {
        key: 'shop_profile_compliance',
        category: 'SHOP_CONFIG',
        label: 'Shop Profile & State Regulatory Disclosure',
        status: 'PASS',
        blocking: true,
        detail: 'Business address, phone, state code, and registration number configured.',
        fix_href: '/counter/settings',
        fix_label: 'Shop Settings',
      },
      {
        key: 'pricing_tax_matrices',
        category: 'FINANCE_TAX',
        label: 'Tax Jurisdiction, Labor & Parts Matrices',
        status: 'PASS',
        blocking: true,
        detail: 'Default tax profile, labor matrix, parts matrix, and canned jobs ready.',
        fix_href: '/counter/onboarding?step=rates_and_jobs',
        fix_label: 'Review Rates',
      },
      {
        key: 'backup_verification_drill',
        category: 'BACKUP',
        label: 'AES-256-GCM Backup Verification Drill',
        status: 'PASS',
        blocking: false,
        detail: 'Latest AES-256-GCM in-memory restore drill PASSED within 7 days.',
        fix_href: '#z69-backup-drill',
        fix_label: 'Run Drill',
      },
      {
        key: 'print_hardware_headers',
        category: 'PRINTING',
        label: 'Thermal 80mm, Oil Sticker & Key Tag Headers',
        status: 'PASS',
        blocking: false,
        detail: 'Shop contact header complete for thermal & sticker calibration.',
        fix_href: '#z69-print-calibration',
        fix_label: 'Calibrate',
      },
      {
        key: 'integrations_preflight',
        category: 'INTEGRATIONS',
        label: 'Live Integration Connectors (Twilio / Stripe / QBO)',
        status: 'WARN',
        blocking: false,
        detail: 'No external messaging/payment/accounting integration enabled yet.',
        fix_href: '/counter/settings?tab=byo_integrations',
        fix_label: 'Configure',
      },
    ];

    await client.query(
      `INSERT INTO public.golive_readiness_checks (
         shop_id, overall_status, score_pct, checks_jsonb, run_by_user_id
       )
       SELECT $1, 'WARNINGS', 98, $2::jsonb, $3
       WHERE NOT EXISTS (
         SELECT 1 FROM public.golive_readiness_checks WHERE shop_id = $1
       )`,
      [shopAId, JSON.stringify(baselineChecks), runByUserId],
    );

    const readinessSnapshotId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.golive_readiness_checks
         WHERE shop_id = $1
         ORDER BY created_at DESC LIMIT 1`,
        [shopAId],
      )
    ).rows[0]!.id;

    if (isPool) {
      await client.query('COMMIT');
    }

    return {
      shopAId,
      backupDrillId,
      readinessSnapshotId,
    };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}


function crc32Png(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32Png(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildDemoBrakeInspectionPngBuffer(width = 32, height = 24): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      const dx = x - width / 2;
      const dy = y - height / 2;
      const distSq = dx * dx + dy * dy;
      if (distSq <= 64 && distSq >= 16) {
        // Metallic brake rotor ring
        raw[px] = 165;
        raw[px + 1] = 175;
        raw[px + 2] = 188;
      } else if (x >= width / 2 + 4 && y >= 5 && y <= 18) {
        // Red/amber brake pad wear indicator callout
        raw[px] = 214;
        raw[px + 1] = 69;
        raw[px + 2] = 48;
      } else {
        raw[px] = 34;
        raw[px + 1] = 42;
        raw[px + 2] = 54;
      }
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface SeedV125UxDemoResult {
  shopAId: string;
  ro1001MediaId: string | null;
  flagEntriesSeeded: number;
}

/**
 * Idempotently aligns demo fixtures for V1.25 Dad-Proof UX:
 * 1. Ensures RO #1001 Front Brake DVI item has >= 1 UPLOADED PNG inspection_media photo.
 * 2. Syncs RO #1001 ro_revisions CA 9.25% parts tax (tax_cents = 20581, grand_total_cents = 798081).
 * 3. Strips duplicate ' qt' suffix in vehicle_service_specs rows if present.
 * 4. Seeds realistic FLAT_RATE_FLAG + SHIFT_CLOCK entries for techA (~9.00h / 8.67h = ~103.8%).
 * 5. Ensures Elena Vance (RETAIL) uses Due on Receipt (payment_terms_days = 0, net_terms_days = 0).
 * 6. Aligns RO #1102 fleet revision tax_cents = 4856, grand_total_cents = 118356.
 * Leaves seedTwoShops() completely untouched.
 */
export async function seedV125UxDemo(
  poolOrClient: Pool | PoolClient,
  seed?: Partial<SeedResult>,
): Promise<SeedV125UxDemoResult> {
  const isPool = !(
    'release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function'
  );
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    const shopAId =
      seed?.shopAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.shops ORDER BY created_at ASC LIMIT 1`,
        )
      ).rows[0]!.id;

    const techAId =
      seed?.techAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.users WHERE lower(btrim(email)) = 'tech@shopa.local' LIMIT 1`,
        )
      ).rows[0]?.id ??
      null;

    const fiftyLineRoId =
      seed?.fiftyLineRoId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.repair_orders WHERE shop_id = $1 AND ro_number = 1001 LIMIT 1`,
          [shopAId],
        )
      ).rows[0]?.id ??
      null;

    // 1. Ensure RO #1001 inspection has 2mm front brake measurements & 1 real UPLOADED PNG photo
    let ro1001MediaId: string | null = null;
    if (fiftyLineRoId) {
      const inspRes = await client.query<{ id: string }>(
        `SELECT id FROM public.inspections WHERE shop_id = $1 AND ro_id = $2 ORDER BY created_at ASC LIMIT 1`,
        [shopAId, fiftyLineRoId],
      );
      const inspectionId = inspRes.rows[0]?.id;
      if (inspectionId) {
        const frontBrakeItem = (
          await client.query<{ id: string }>(
            `SELECT id FROM public.inspection_items
             WHERE shop_id = $1 AND inspection_id = $2
               AND label ILIKE '%Front Brake%'
             ORDER BY sort_order ASC LIMIT 1`,
            [shopAId, inspectionId],
          )
        ).rows[0];

        if (frontBrakeItem) {
          const existingMedia = await client.query<{ id: string; s3_key: string }>(
            `SELECT id, s3_key FROM public.inspection_media
             WHERE shop_id = $1 AND inspection_id = $2 AND inspection_item_id = $3
               AND upload_status = 'UPLOADED' AND needs_advisor_review = false
             ORDER BY created_at ASC LIMIT 1`,
            [shopAId, inspectionId, frontBrakeItem.id],
          );

          const pngBuf = buildDemoBrakeInspectionPngBuffer();
          const mediaKey =
            existingMedia.rows[0]?.s3_key ??
            `shops/${shopAId}/inspections/${inspectionId}/demo-front-brake-pads.png`;

          // Write PNG + metadata sidecar for LocalDiskMediaStore when MEDIA_STORAGE_DIR is configured
          const candidateDirs = Array.from(
            new Set(
              [
                process.env['MEDIA_STORAGE_DIR']?.trim(),
                join(tmpdir(), 'openmechanic-media'),
              ].filter((d): d is string => Boolean(d)),
            ),
          );
          const eTag = `"${createHash('md5').update(pngBuf).digest('hex')}"`;
          for (const baseDir of candidateDirs) {
            try {
              const objPath = resolve(baseDir, 'objects', mediaKey);
              await mkdir(dirname(objPath), { recursive: true });
              await writeFile(objPath, pngBuf);
              await writeFile(
                `${objPath}.meta.json`,
                JSON.stringify({
                  contentType: 'image/png',
                  eTag,
                  byteSize: pngBuf.length,
                }),
                'utf8',
              );
            } catch {
              // ignore non-writable fallback paths
            }
          }

          if (existingMedia.rows[0]) {
            ro1001MediaId = existingMedia.rows[0].id;
          } else {
            const clientMediaUuid = createHash('sha256')
              .update(`v125-demo-brake-photo:${shopAId}:${inspectionId}`)
              .digest('hex')
              .replace(
                /^(.{8})(.{4})(.{3})(.{3})(.{12}).*$/,
                '$1-$2-4$3-8$4-$5',
              );

            const insertedMedia = await client.query<{ id: string }>(
              `INSERT INTO public.inspection_media (
                 shop_id, inspection_id, inspection_item_id, client_media_uuid,
                 media_type, s3_key, mime_type, byte_size, upload_status, needs_advisor_review
               ) VALUES (
                 $1, $2, $3, $4::uuid,
                 'PHOTO', $5, 'image/png', $6, 'UPLOADED', false
               )
               ON CONFLICT (shop_id, client_media_uuid) DO UPDATE
               SET upload_status = 'UPLOADED',
                   needs_advisor_review = false
               RETURNING id`,
              [
                shopAId,
                inspectionId,
                frontBrakeItem.id,
                clientMediaUuid,
                mediaKey,
                pngBuf.length,
              ],
            );
            ro1001MediaId = insertedMedia.rows[0]!.id;
          }
        }
      }

      // 2. Sync RO #1001 ro_revisions CA 9.25% parts tax ($205.81 -> $7,980.81 total)
      await client.query(
        `UPDATE public.ro_revisions
         SET tax_cents = 20581,
             grand_total_cents = 798081,
             authorized_ceiling_cents = 798081
         WHERE shop_id = $1
           AND ro_id = $2
           AND tax_cents = 0
           AND parts_subtotal_cents = 222500
           AND labor_subtotal_cents = 555000`,
        [shopAId, fiftyLineRoId],
      );
    }

    // 3. Strip duplicate trailing ' qt' in vehicle_service_specs oil_capacity_quarts
    await client.query(
      `UPDATE public.vehicle_service_specs
       SET oil_capacity_quarts = regexp_replace(oil_capacity_quarts, '\\s+qt$', '', 'i')
       WHERE oil_capacity_quarts ~* '^[0-9]+(\\.[0-9]+)?\\s+qt$'`,
    );

    // 4. Seed realistic SHIFT_CLOCK + FLAT_RATE_FLAG entries for techAId (~9.00h / 8.67h = ~103.8%)
    let flagEntriesSeeded = 0;
    if (techAId) {
      const existingFlags = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.tech_time_entries
         WHERE shop_id = $1 AND tech_user_id = $2 AND entry_kind = 'FLAT_RATE_FLAG'`,
        [shopAId, techAId],
      );

      if (existingFlags.rows[0]!.cnt === 0) {
        const histJobs = await client.query<{ id: string; ro_id: string; started_at: Date }>(
          `SELECT j.id, j.ro_id, MIN(t.started_at) AS started_at
           FROM public.tech_time_entries t
           JOIN public.jobs j ON j.id = t.job_id AND j.shop_id = t.shop_id
           WHERE t.shop_id = $1
             AND t.tech_user_id = $2
             AND t.entry_kind = 'JOB_WORK'
             AND j.work_status = 'COMPLETED'
           GROUP BY j.id, j.ro_id
           ORDER BY MIN(t.started_at) ASC
           LIMIT 4`,
          [shopAId, techAId],
        );

        const flagHoursList = ['2.00', '2.20', '2.30', '2.50'];
        for (let i = 0; i < histJobs.rows.length; i += 1) {
          const row = histJobs.rows[i]!;
          const flaggedHours = flagHoursList[i] ?? '2.25';
          await client.query(
            `INSERT INTO public.tech_time_entries (
               shop_id, tech_user_id, entry_kind, ro_id, job_id,
               started_at, ended_at, clocked_minutes, flagged_hours, override_reason
             ) VALUES (
               $1, $2, 'FLAT_RATE_FLAG', $3, $4,
               $5, $5, 0, $6::numeric, 'Completed bay job flat-rate hours'
             )`,
            [shopAId, techAId, row.ro_id, row.id, row.started_at, flaggedHours],
          );
          flagEntriesSeeded += 1;
        }
      }

      const existingShift = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.tech_time_entries
         WHERE shop_id = $1 AND tech_user_id = $2 AND entry_kind = 'SHIFT_CLOCK'`,
        [shopAId, techAId],
      );
      if (existingShift.rows[0]!.cnt === 0) {
        await client.query(
          `INSERT INTO public.tech_time_entries (
             shop_id, tech_user_id, entry_kind,
             started_at, ended_at, clocked_minutes, override_reason
           ) VALUES (
             $1, $2, 'SHIFT_CLOCK',
             now() - interval '2 days', now() - interval '2 days', 0,
             'Completed shift summary'
           )`,
          [shopAId, techAId],
        );
      }
    }

    // 5. Ensure Elena Vance (RETAIL) uses Due on Receipt (payment_terms_days = 0, net_terms_days = 0)
    await client.query(
      `UPDATE public.customers
       SET payment_terms_days = 0,
           net_terms_days = 0
       WHERE shop_id = $1
         AND customer_type = 'RETAIL'
         AND (payment_terms_days IS DISTINCT FROM 0 OR net_terms_days IS DISTINCT FROM 0)`,
      [shopAId],
    );

    // 6. Ensure RO #1102 fleet snapshot tax matches CA 9.25% parts tax ($48.56) + $50.00 Shop Supplies = $1,183.56
    await client.query(
      `UPDATE public.ro_revisions rev
       SET tax_cents = 4856,
           grand_total_cents = 118356,
           authorized_ceiling_cents = 118356
       FROM public.repair_orders ro
       WHERE rev.shop_id = ro.shop_id
         AND rev.ro_id = ro.id
         AND ro.shop_id = $1
         AND rev.parts_subtotal_cents = 52500
         AND rev.labor_subtotal_cents = 56000
         AND rev.fees_subtotal_cents = 5000
         AND rev.tax_cents = 5000
         AND rev.grand_total_cents = 118500`,
      [shopAId],
    );

    await client.query(
      `UPDATE public.repair_orders
       SET promised_ceiling_cents = 118356
       WHERE shop_id = $1
         AND promised_ceiling_cents = 118500`,
      [shopAId],
    );

    // 7. Defensive guard: ensure all Shop A vehicles have YMM populated
    await client.query(
      `UPDATE public.vehicles
       SET year = COALESCE(year, 2020),
           make = COALESCE(NULLIF(btrim(make), ''), 'Honda'),
           model = COALESCE(NULLIF(btrim(model), ''), 'Accord')
       WHERE shop_id = $1
         AND (year IS NULL OR make IS NULL OR btrim(make) = '' OR model IS NULL OR btrim(model) = '')`,
      [shopAId],
    );

    if (isPool) {
      await client.query('COMMIT');
    }

    return {
      shopAId,
      ro1001MediaId,
      flagEntriesSeeded,
    };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}

export interface SeedV126BookkeeperDemoResult {
  shopAId: string;
  bookkeeperUserId: string;
  businessDate: string;
  seededRoNumbers: number[];
  lastWeekPayrollPeriodId: string;
  ptoProfilesSeeded: number;
}

/**
 * Idempotently seeds realistic V1.26 Bookkeeper Daily Closeout, CA CDTFA-401-A
 * Sales Tax, and Weekly Mon-Fri ADP/PTO demo fixtures for Shop A:
 * 1. bookkeeper@shopa.local (Sandra Morales) with BOOKKEEPER role + closeout/payroll settings.
 * 2. 4 finalized TODAY ROs (#1120-#1123): Card+Cash split w/ tip + Tire Fee + Sublet,
 *    Tax-Exempt Reseller (Apex Independent Garage), Net-30 Fleet A/R, and Customer+Warranty
 *    split w/ Core Deposit + Hazmat Fee. Bumps shops.next_ro_number / next_invoice_number >= 1124.
 * 3. 3 employee_pto_profiles, 1 PENDING SICK + 1 APPROVED VACATION PTO requests + ledger openings.
 * 4. LAST_WEEK Mon-Fri 40h SHIFT_CLOCK entries + APPROVED LAST_WEEK payroll_period
 *    (leaving THIS_WEEK un-persisted and today's SHIFT_CLOCK open-free).
 * Leaves seedTwoShops() completely untouched.
 */
export async function seedV126BookkeeperDemo(
  poolOrClient: Pool | PoolClient,
  seed?: Partial<SeedResult>,
): Promise<SeedV126BookkeeperDemoResult> {
  const isPool = !(
    'release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function'
  );
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    const shopRow = (
      seed?.shopAId
        ? await client.query<{ id: string; organization_id: string; timezone: string }>(
            `SELECT id, organization_id, timezone FROM public.shops WHERE id = $1 LIMIT 1`,
            [seed.shopAId],
          )
        : await client.query<{ id: string; organization_id: string; timezone: string }>(
            `SELECT id, organization_id, timezone FROM public.shops ORDER BY created_at ASC LIMIT 1`,
          )
    ).rows[0]!;

    const shopAId = shopRow.id;
    const orgAId = shopRow.organization_id;
    const shopTz = shopRow.timezone || 'America/Los_Angeles';

    // Resolve existing Shop A staff & customers
    const advisorAId =
      seed?.advisorAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.users WHERE lower(btrim(email)) = 'advisor@shopa.local' LIMIT 1`,
        )
      ).rows[0]!.id;

    const techAId =
      seed?.techAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.users WHERE lower(btrim(email)) = 'tech@shopa.local' LIMIT 1`,
        )
      ).rows[0]!.id;

    const customerAId =
      seed?.customerAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.customers
           WHERE shop_id = $1 AND customer_type = 'RETAIL'
           ORDER BY created_at ASC LIMIT 1`,
          [shopAId],
        )
      ).rows[0]!.id;

    const vehicleAId =
      seed?.vehicleAId ??
      (
        await client.query<{ id: string }>(
          `SELECT id FROM public.vehicles
           WHERE shop_id = $1 AND customer_id = $2
           ORDER BY created_at ASC LIMIT 1`,
          [shopAId, customerAId],
        )
      ).rows[0]!.id;

    // Compute Shop local date anchors in America/Los_Angeles
    const dateAnchors = (
      await client.query<{
        today_date: string;
        local_year: number;
        last_week_mon: string;
        last_week_fri: string;
        next_week_wed: string;
        next_week_fri: string;
      }>(
        `SELECT
           ((now() AT TIME ZONE $1)::date)::text AS today_date,
           EXTRACT(YEAR FROM (now() AT TIME ZONE $1)::date)::int AS local_year,
           (date_trunc('week', ((now() AT TIME ZONE $1)::date)::timestamp)::date - 7)::text AS last_week_mon,
           (date_trunc('week', ((now() AT TIME ZONE $1)::date)::timestamp)::date - 3)::text AS last_week_fri,
           (date_trunc('week', ((now() AT TIME ZONE $1)::date)::timestamp)::date + 9)::text AS next_week_wed,
           (date_trunc('week', ((now() AT TIME ZONE $1)::date)::timestamp)::date + 11)::text AS next_week_fri`,
        [shopTz],
      )
    ).rows[0]!;

    // 1. Seed bookkeeper@shopa.local (Sandra Morales) + BOOKKEEPER role
    await client.query(
      `INSERT INTO public.users (
         organization_id, shop_id, email, password_hash, full_name,
         hourly_base_rate_cents, flat_rate_cents, is_active
       ) VALUES (
         $1, $2, 'bookkeeper@shopa.local',
         '$argon2id$v=19$m=65536,t=3,p=4$dummyhashBookkeeperA',
         'Sandra Morales', 3600, 0, true
       )
       ON CONFLICT (email) DO NOTHING`,
      [orgAId, shopAId],
    );

    const bookkeeperUserId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.users WHERE lower(btrim(email)) = 'bookkeeper@shopa.local' LIMIT 1`,
      )
    ).rows[0]!.id;

    const bookkeeperRoleId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.roles
         WHERE (shop_id IS NULL OR shop_id = $1) AND code = 'BOOKKEEPER'
         ORDER BY shop_id NULLS LAST LIMIT 1`,
        [shopAId],
      )
    ).rows[0]?.id;

    if (bookkeeperRoleId) {
      await client.query(
        `INSERT INTO public.user_shop_roles (shop_id, user_id, role_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (shop_id, user_id, role_id) DO NOTHING`,
        [shopAId, bookkeeperUserId, bookkeeperRoleId],
      );
    }

    // 2. Seed Shop A closeout & payroll V1.26 settings
    await client.query(
      `INSERT INTO public.shop_closeout_settings (
         shop_id, qbd_deposit_bank_account, qbd_undeposited_funds_account,
         qbd_clearing_account, qbd_parts_cogs_account, qbd_inventory_asset_account,
         qbd_payroll_wage_account, qbd_payroll_pto_account, qbd_payroll_liability_account,
         enable_iif_cogs_split
       ) VALUES (
         $1, 'Checking', 'Undeposited Funds', 'OpenMechanic Daily Clearing',
         'Cost of Goods Sold:Parts', 'Inventory Asset',
         'Payroll Expenses:Wages', 'Payroll Expenses:PTO & Sick', 'Payroll Liabilities', true
       )
       ON CONFLICT (shop_id) DO NOTHING`,
      [shopAId],
    );

    await client.query(
      `INSERT INTO public.shop_payroll_settings (
         shop_id, cadence, week_start_day, payday_day_of_week,
         overtime_threshold_minutes, overtime_multiplier_bps, ca_226_2_enabled,
         minimum_wage_cents, flag_attribution_mode, default_export_provider,
         adp_company_code, adp_batch_id,
         pto_sick_annual_minutes, pto_vacation_accrual_mode, pto_require_approval_for_adp,
         adp_regular_code, adp_overtime_code, adp_sick_code, adp_vacation_code, adp_pto_other_code
       ) VALUES (
         $1, 'WEEKLY', 1, 5,
         2400, 15000, true,
         1650, 'FLAG_ON_COMPLETE', 'ADP',
         'OM-CA-01', 'OMWEEKLY',
         2400, 'MILESTONE_ANNUAL', true,
         'REG', 'OT', 'SICK', 'VAC', 'PTO'
       )
       ON CONFLICT (shop_id) DO NOTHING`,
      [shopAId],
    );

    // Ensure active pay plans for Tech, Advisor, and Bookkeeper
    const ensurePayPlan = async (
      userId: string,
      payPlanType: string,
      hourlyRateCents: number,
      flatRateCents: number,
    ) => {
      const existingPlan = await client.query<{ id: string }>(
        `SELECT id FROM public.employee_pay_plans
         WHERE shop_id = $1 AND user_id = $2 AND is_active = true
         LIMIT 1`,
        [shopAId, userId],
      );
      if (existingPlan.rows.length === 0) {
        await client.query(
          `INSERT INTO public.employee_pay_plans (
             shop_id, user_id, pay_plan_type, hourly_rate_cents, flat_rate_cents,
             non_productive_rate_cents, payroll_external_id, is_active
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, true)`,
          [
            shopAId,
            userId,
            payPlanType,
            hourlyRateCents,
            flatRateCents,
            hourlyRateCents,
            `ADP-${userId.slice(0, 6).toUpperCase()}`,
          ],
        );
      }
    };

    await ensurePayPlan(techAId, 'FLAT_RATE', 2800, 4300);
    await ensurePayPlan(advisorAId, 'HOURLY', 3500, 0);
    await ensurePayPlan(bookkeeperUserId, 'HOURLY', 3600, 0);

    // 3. Ensure Reseller & Fleet customers/vehicles for TODAY finalized ROs (#1120-#1123)
    let resellerCustomerId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.customers
         WHERE shop_id = $1 AND company_name = 'Apex Independent Garage'
         LIMIT 1`,
        [shopAId],
      )
    ).rows[0]?.id;

    if (!resellerCustomerId) {
      resellerCustomerId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.customers (
             shop_id, customer_type, is_fleet, first_name, last_name, company_name,
             phone_e164, email, tax_exempt, tax_exempt_cert_no, payment_terms_days, net_terms_days
           ) VALUES (
             $1, 'RETAIL', false, 'Apex', 'Garage', 'Apex Independent Garage',
             '+14155550191', 'purchasing@apexgarage.example', true, 'SR-EA-248105-91', 30, 30
           ) RETURNING id`,
          [shopAId],
        )
      ).rows[0]!.id;
    }

    let resellerVehicleId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.vehicles
         WHERE shop_id = $1 AND customer_id = $2
         ORDER BY created_at ASC LIMIT 1`,
        [shopAId, resellerCustomerId],
      )
    ).rows[0]?.id;

    if (!resellerVehicleId) {
      resellerVehicleId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.vehicles (
             shop_id, customer_id, vin, year, make, model, trim, engine, license_plate, plate_state
           ) VALUES (
             $1, $2, '1FTFW1E84MFA01121', 2021, 'Ford', 'F-150', 'XLT', '3.5L V6', 'CA8APX1', 'CA'
           ) RETURNING id`,
          [shopAId, resellerCustomerId],
        )
      ).rows[0]!.id;
    }

    // Use a distinct RETAIL Net-30 commercial account so 'North Bay Fleet & Contracting' remains
    // Shop A's sole FLEET customer with open_ar_cents untouched at 100215 (v12/v125 parity).
    let fleetCustomerId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.customers
         WHERE shop_id = $1 AND company_name = 'Bayshore Logistics & Contracting'
         LIMIT 1`,
        [shopAId],
      )
    ).rows[0]?.id;

    if (!fleetCustomerId) {
      fleetCustomerId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.customers (
             shop_id, customer_type, is_fleet, first_name, last_name, company_name,
             phone_e164, email, fleet_credit_limit_cents, payment_terms_days, net_terms_days
           ) VALUES (
             $1, 'RETAIL', false, 'Marcus', 'Vega', 'Bayshore Logistics & Contracting',
             '+14155550193', 'ap@bayshorelogistics.example', 1500000, 30, 30
           ) RETURNING id`,
          [shopAId],
        )
      ).rows[0]!.id;
    }

    let fleetVehicleId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.vehicles
         WHERE shop_id = $1 AND customer_id = $2
         ORDER BY created_at ASC LIMIT 1`,
        [shopAId, fleetCustomerId],
      )
    ).rows[0]?.id;

    if (!fleetVehicleId) {
      fleetVehicleId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.vehicles (
             shop_id, customer_id, vin, year, make, model, trim, engine, license_plate, plate_state
           ) VALUES (
             $1, $2, '1GC4YNEY2NF001122', 2022, 'Chevrolet', 'Silverado 2500HD', 'WT', '6.6L V8', 'CA9NBF2', 'CA'
           ) RETURNING id`,
          [shopAId, fleetCustomerId],
        )
      ).rows[0]!.id;
    }

    type LineSeedSpec = {
      lineType: string;
      partCondition: string;
      description: string;
      sku: string | null;
      qty: string;
      billedHours: string;
      flaggedHours: string;
      unitCostCents: number;
      unitPriceCents: number;
      coreCostCents: number;
      corePriceCents: number;
      lineSubtotalCents: number;
      isTaxable: boolean;
      taxCategory: string;
      laborRateCents: number;
    };

    type PaymentSeedSpec = {
      suffix: string;
      provider: string;
      tenderType: string;
      amountCents: number;
      tipCents: number;
      cardLast4: string | null;
      authCode: string | null;
      offsetHours: string;
    };

    type RoSeedSpec = {
      roNumber: number;
      customerId: string;
      vehicleId: string;
      concern: string;
      bayLabel: string;
      hourOffset: string;
      partsCents: number;
      laborCents: number;
      subletCents: number;
      feesCents: number;
      coresCents: number;
      taxCents: number;
      grandTotalCents: number;
      invoiceStatus: 'PAID' | 'OPEN';
      amountPaidCents: number;
      balanceDueCents: number;
      isFleetNet30: boolean;
      jobTitle: string;
      lines: LineSeedSpec[];
      payments: PaymentSeedSpec[];
    };

    const todayRoSpecs: RoSeedSpec[] = [
      {
        roNumber: 1120,
        customerId: customerAId,
        vehicleId: vehicleAId,
        concern: 'Rear tire replacement, alignment & wheel calibration',
        bayLabel: 'Bay 1',
        hourOffset: '9 hours 30 minutes',
        partsCents: 50000,
        laborCents: 35000,
        subletCents: 7500,
        feesCents: 350,
        coresCents: 0,
        taxCents: 4625,
        grandTotalCents: 97475,
        invoiceStatus: 'PAID',
        amountPaidCents: 97475,
        balanceDueCents: 0,
        isFleetNet30: false,
        jobTitle: 'Tires, Alignment & Calibration Package',
        lines: [
          {
            lineType: 'PART',
            partCondition: 'OEM',
            description: 'Michelin Defender 2 All-Season Tire (235/55R18)',
            sku: 'MICH-DEF2-2355518',
            qty: '2.0000',
            billedHours: '0.00',
            flaggedHours: '0.00',
            unitCostCents: 15000,
            unitPriceCents: 25000,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 50000,
            isTaxable: true,
            taxCategory: 'PARTS',
            laborRateCents: 0,
          },
          {
            lineType: 'REPAIR_LABOR',
            partCondition: 'NONE',
            description: 'Mount, Balance & Four-Wheel Alignment',
            sku: null,
            qty: '1.0000',
            billedHours: '2.00',
            flaggedHours: '2.00',
            unitCostCents: 0,
            unitPriceCents: 17500,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 35000,
            isTaxable: false,
            taxCategory: 'LABOR',
            laborRateCents: 17500,
          },
          {
            lineType: 'SUBLET',
            partCondition: 'NONE',
            description: 'Specialty Wheel Sensor Calibration Sublet',
            sku: 'SUBLET-CAL-1120',
            qty: '1.0000',
            billedHours: '0.00',
            flaggedHours: '0.00',
            unitCostCents: 4000,
            unitPriceCents: 7500,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 7500,
            isTaxable: false,
            taxCategory: 'SUBLET',
            laborRateCents: 0,
          },
          {
            lineType: 'TIRE_FEE',
            partCondition: 'NONE',
            description: 'CA Waste Tire Fee (CDTFA Exempt)',
            sku: 'CA-TIRE-FEE',
            qty: '2.0000',
            billedHours: '0.00',
            flaggedHours: '0.00',
            unitCostCents: 0,
            unitPriceCents: 175,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 350,
            isTaxable: false,
            taxCategory: 'FEE',
            laborRateCents: 0,
          },
        ],
        payments: [
          {
            suffix: 'card',
            provider: 'STRIPE',
            tenderType: 'CARD',
            amountCents: 67475,
            tipCents: 2500,
            cardLast4: '4242',
            authCode: 'AUTH1120A',
            offsetHours: '9 hours 35 minutes',
          },
          {
            suffix: 'cash',
            provider: 'CASH',
            tenderType: 'CASH',
            amountCents: 30000,
            tipCents: 0,
            cardLast4: null,
            authCode: null,
            offsetHours: '9 hours 36 minutes',
          },
        ],
      },
      {
        roNumber: 1121,
        customerId: resellerCustomerId,
        vehicleId: resellerVehicleId,
        concern: 'Resale transmission valve body assembly & solenoid diag (SR-EA-248105-91)',
        bayLabel: 'Bay 2',
        hourOffset: '11 hours',
        partsCents: 62000,
        laborCents: 16500,
        subletCents: 0,
        feesCents: 0,
        coresCents: 0,
        taxCents: 0,
        grandTotalCents: 78500,
        invoiceStatus: 'PAID',
        amountPaidCents: 78500,
        balanceDueCents: 0,
        isFleetNet30: false,
        jobTitle: 'Reseller Tax-Exempt Transmission Valve Body Service',
        lines: [
          {
            lineType: 'PART',
            partCondition: 'OEM',
            description: 'OEM 10R80 Transmission Valve Body Assembly (Resale)',
            sku: 'FORD-10R80-VB',
            qty: '1.0000',
            billedHours: '0.00',
            flaggedHours: '0.00',
            unitCostCents: 38000,
            unitPriceCents: 62000,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 62000,
            isTaxable: false,
            taxCategory: 'PARTS',
            laborRateCents: 0,
          },
          {
            lineType: 'DIAGNOSTIC_LABOR',
            partCondition: 'NONE',
            description: 'Transmission Solenoid Strategy & Pressure Test',
            sku: null,
            qty: '1.0000',
            billedHours: '1.00',
            flaggedHours: '1.00',
            unitCostCents: 0,
            unitPriceCents: 16500,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 16500,
            isTaxable: false,
            taxCategory: 'DIAG_LABOR',
            laborRateCents: 16500,
          },
        ],
        payments: [
          {
            suffix: 'ach',
            provider: 'ACH',
            tenderType: 'ACH',
            amountCents: 78500,
            tipCents: 0,
            cardLast4: null,
            authCode: 'ACH-APEX-1121',
            offsetHours: '11 hours 5 minutes',
          },
        ],
      },
      {
        roNumber: 1122,
        customerId: fleetCustomerId,
        vehicleId: fleetVehicleId,
        concern: 'Net-30 fleet rear axle rotor & pad replacement',
        bayLabel: 'Bay 3',
        hourOffset: '13 hours 15 minutes',
        partsCents: 40000,
        laborCents: 33000,
        subletCents: 0,
        feesCents: 2500,
        coresCents: 0,
        taxCents: 3700,
        grandTotalCents: 79200,
        invoiceStatus: 'OPEN',
        amountPaidCents: 0,
        balanceDueCents: 79200,
        isFleetNet30: true,
        jobTitle: 'Fleet Rear Brake Rotor & Pad Overhaul',
        lines: [
          {
            lineType: 'PART',
            partCondition: 'NEW',
            description: 'Heavy-Duty Rear Brake Rotor & Ceramic Pad Kit',
            sku: 'HD-BRAKE-2500R',
            qty: '1.0000',
            billedHours: '0.00',
            flaggedHours: '0.00',
            unitCostCents: 21000,
            unitPriceCents: 40000,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 40000,
            isTaxable: true,
            taxCategory: 'PARTS',
            laborRateCents: 0,
          },
          {
            lineType: 'REPAIR_LABOR',
            partCondition: 'NONE',
            description: 'Fleet Rear Axle Brake Overhaul',
            sku: null,
            qty: '1.0000',
            billedHours: '2.00',
            flaggedHours: '2.00',
            unitCostCents: 0,
            unitPriceCents: 16500,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 33000,
            isTaxable: false,
            taxCategory: 'LABOR',
            laborRateCents: 16500,
          },
          {
            lineType: 'SHOP_SUPPLY',
            partCondition: 'NONE',
            description: 'Shop Supplies & Brake Hardware',
            sku: 'FEE-SUPPLIES',
            qty: '1.0000',
            billedHours: '0.00',
            flaggedHours: '0.00',
            unitCostCents: 0,
            unitPriceCents: 2500,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 2500,
            isTaxable: false,
            taxCategory: 'FEE',
            laborRateCents: 0,
          },
        ],
        payments: [
          {
            suffix: 'fleetar',
            provider: 'FLEET_AR',
            tenderType: 'FLEET_ON_ACCOUNT',
            amountCents: 79200,
            tipCents: 0,
            cardLast4: null,
            authCode: 'PO-NBF-1122',
            offsetHours: '13 hours 20 minutes',
          },
        ],
      },
      {
        roNumber: 1123,
        customerId: customerAId,
        vehicleId: vehicleAId,
        concern: 'Remanufactured alternator warranty split repair with diagnostic & hazmat',
        bayLabel: 'Bay 4',
        hourOffset: '15 hours',
        partsCents: 30000,
        laborCents: 31250,
        subletCents: 0,
        feesCents: 1200,
        coresCents: 0,
        taxCents: 2775,
        grandTotalCents: 65225,
        invoiceStatus: 'PAID',
        amountPaidCents: 65225,
        balanceDueCents: 0,
        isFleetNet30: false,
        jobTitle: 'Remanufactured Alternator & Charging System Service',
        lines: [
          {
            lineType: 'PART',
            partCondition: 'REBUILT',
            description: 'Remanufactured High-Output Alternator Assembly',
            sku: 'REMAN-ALT-160A',
            qty: '1.0000',
            billedHours: '0.00',
            flaggedHours: '0.00',
            unitCostCents: 16000,
            unitPriceCents: 30000,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 30000,
            isTaxable: true,
            taxCategory: 'PARTS',
            laborRateCents: 0,
          },
          {
            lineType: 'DIAGNOSTIC_LABOR',
            partCondition: 'NONE',
            description: 'Charging System Voltage & Diode Ripple Diagnostic',
            sku: null,
            qty: '1.0000',
            billedHours: '0.29',
            flaggedHours: '0.29',
            unitCostCents: 0,
            unitPriceCents: 5000,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 5000,
            isTaxable: false,
            taxCategory: 'DIAG_LABOR',
            laborRateCents: 17500,
          },
          {
            lineType: 'REPAIR_LABOR',
            partCondition: 'NONE',
            description: 'Alternator Replacement & Load Verification',
            sku: null,
            qty: '1.0000',
            billedHours: '1.50',
            flaggedHours: '1.50',
            unitCostCents: 0,
            unitPriceCents: 17500,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 26250,
            isTaxable: false,
            taxCategory: 'LABOR',
            laborRateCents: 17500,
          },
          {
            lineType: 'HAZMAT_FEE',
            partCondition: 'NONE',
            description: 'Electrical Terminal & Hazmat Handling Fee',
            sku: 'FEE-HAZMAT-1123',
            qty: '1.0000',
            billedHours: '0.00',
            flaggedHours: '0.00',
            unitCostCents: 0,
            unitPriceCents: 1200,
            coreCostCents: 0,
            corePriceCents: 0,
            lineSubtotalCents: 1200,
            isTaxable: false,
            taxCategory: 'FEE',
            laborRateCents: 0,
          },
        ],
        payments: [
          {
            suffix: 'check',
            provider: 'CHECK',
            tenderType: 'CHECK',
            amountCents: 25225,
            tipCents: 0,
            cardLast4: null,
            authCode: 'CHK-4418',
            offsetHours: '15 hours 5 minutes',
          },
          {
            suffix: 'warranty',
            provider: 'MANUAL_TERMINAL',
            tenderType: 'WARRANTY_ESC',
            amountCents: 40000,
            tipCents: 0,
            cardLast4: null,
            authCode: 'WARR-ESC-908',
            offsetHours: '15 hours 6 minutes',
          },
        ],
      },
    ];

    for (const spec of todayRoSpecs) {
      const existingRo = await client.query<{ id: string }>(
        `SELECT id FROM public.repair_orders WHERE shop_id = $1 AND ro_number = $2 LIMIT 1`,
        [shopAId, spec.roNumber],
      );

      let roId = existingRo.rows[0]?.id;
      if (!roId) {
        roId = (
          await client.query<{ id: string }>(
            `INSERT INTO public.repair_orders (
               shop_id, ro_number, customer_id, vehicle_id, advisor_user_id, lead_tech_user_id,
               bay_label, fleet_po_number, lane_status, odometer_in, odometer_out,
               customer_concern, promised_ceiling_cents
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               $7, $8, 'INVOICED', 74200, 74205,
               $9, $10
             ) RETURNING id`,
            [
              shopAId,
              spec.roNumber,
              spec.customerId,
              spec.vehicleId,
              advisorAId,
              techAId,
              spec.bayLabel,
              spec.isFleetNet30 ? 'PO-NBF-1122' : null,
              spec.concern,
              spec.grandTotalCents,
            ],
          )
        ).rows[0]!.id;

        const snap = {
          ro_number: spec.roNumber,
          parts_subtotal_cents: spec.partsCents,
          labor_subtotal_cents: spec.laborCents,
          sublet_subtotal_cents: spec.subletCents,
          fees_subtotal_cents: spec.feesCents,
          cores_subtotal_cents: spec.coresCents,
          tax_cents: spec.taxCents,
          grand_total_cents: spec.grandTotalCents,
        };
        const snapHash = createHash('sha256').update(JSON.stringify(snap)).digest('hex');

        const revId = (
          await client.query<{ id: string }>(
            `INSERT INTO public.ro_revisions (
               shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
               authorized_ceiling_cents, parts_subtotal_cents, labor_subtotal_cents,
               sublet_subtotal_cents, fees_subtotal_cents, cores_subtotal_cents,
               tax_cents, grand_total_cents, created_by_user_id
             ) VALUES (
               $1, $2, 1, 'INITIAL_ESTIMATE', 'AUTHORIZED', $3::jsonb, $4,
               $5, $6, $7, $8, $9, $10, $11, $12, $13
             ) RETURNING id`,
            [
              shopAId,
              roId,
              JSON.stringify(snap),
              snapHash,
              spec.grandTotalCents,
              spec.partsCents,
              spec.laborCents,
              spec.subletCents,
              spec.feesCents,
              spec.coresCents,
              spec.taxCents,
              spec.grandTotalCents,
              advisorAId,
            ],
          )
        ).rows[0]!.id;

        const jobId = (
          await client.query<{ id: string }>(
            `INSERT INTO public.jobs (
               shop_id, ro_id, title, customer_description, tech_user_id,
               approval_status, work_status, authorized_revision_id, sort_order
             ) VALUES (
               $1, $2, $3, $4, $5,
               'AUTHORIZED', 'COMPLETED', $6, 1
             ) RETURNING id`,
            [shopAId, roId, spec.jobTitle, spec.concern, techAId, revId],
          )
        ).rows[0]!.id;

        let sortOrder = 1;
        for (const line of spec.lines) {
          await client.query(
            `INSERT INTO public.line_items (
               shop_id, ro_id, job_id, line_type, part_condition, description, sku,
               qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
               core_cost_cents, core_price_cents, line_subtotal_cents,
               is_taxable, tax_category, labor_rate_cents, tech_user_id, is_locked_by_auth, sort_order
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7,
               $8, $9, $10, $11, $12,
               $13, $14, $15,
               $16, $17, $18, $19, true, $20
             )`,
            [
              shopAId,
              roId,
              jobId,
              line.lineType,
              line.partCondition,
              line.description,
              line.sku,
              line.qty,
              line.billedHours,
              line.flaggedHours,
              line.unitCostCents,
              line.unitPriceCents,
              line.coreCostCents,
              line.corePriceCents,
              line.lineSubtotalCents,
              line.isTaxable,
              line.taxCategory,
              line.laborRateCents,
              techAId,
              sortOrder++,
            ],
          );
        }

        const invoiceId = (
          await client.query<{ id: string }>(
            `INSERT INTO public.invoices (
               shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
               parts_subtotal_cents, labor_subtotal_cents, sublet_subtotal_cents,
               fees_subtotal_cents, cores_subtotal_cents, discount_cents, tax_cents,
               grand_total_cents, amount_paid_cents, balance_due_cents,
               ar_due_date, status, finalized_at, finalized_by_user_id
             ) VALUES (
               $1, $2, $3, $4, $5::jsonb,
               $6, $7, $8,
               $9, $10, 0, $11,
               $12, $13, $14,
               CASE WHEN $15::boolean THEN now() + interval '30 days' ELSE NULL END,
               $16,
               (((now() AT TIME ZONE $17)::date)::timestamp + $18::interval) AT TIME ZONE $17,
               $19
             ) RETURNING id`,
            [
              shopAId,
              roId,
              spec.roNumber,
              revId,
              JSON.stringify(snap),
              spec.partsCents,
              spec.laborCents,
              spec.subletCents,
              spec.feesCents,
              spec.coresCents,
              spec.taxCents,
              spec.grandTotalCents,
              spec.amountPaidCents,
              spec.balanceDueCents,
              spec.isFleetNet30,
              spec.invoiceStatus,
              shopTz,
              spec.hourOffset,
              advisorAId,
            ],
          )
        ).rows[0]!.id;

        await client.query(
          `UPDATE public.repair_orders
           SET active_authorized_revision_id = $2,
               finalized_invoice_id = $3,
               locked_financial_version = 1
           WHERE id = $1`,
          [roId, revId, invoiceId],
        );

        for (const pmt of spec.payments) {
          await client.query(
            `INSERT INTO public.payments (
               shop_id, invoice_id, ro_id, customer_id, idempotency_key,
               provider, tender_type, amount_cents, tip_cents,
               card_last4, auth_code, status, settled_at, created_by_user_id
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8, $9,
               $10, $11, 'SETTLED',
               (((now() AT TIME ZONE $12)::date)::timestamp + $13::interval) AT TIME ZONE $12,
               $14
             )
             ON CONFLICT (shop_id, idempotency_key) DO NOTHING`,
            [
              shopAId,
              invoiceId,
              roId,
              spec.customerId,
              `v126-ro-${spec.roNumber}-${pmt.suffix}`,
              pmt.provider,
              pmt.tenderType,
              pmt.amountCents,
              pmt.tipCents,
              pmt.cardLast4,
              pmt.authCode,
              shopTz,
              pmt.offsetHours,
              advisorAId,
            ],
          );
        }
      }

      // Ensure ro_bookkeeper_audits row exists in PENDING status for Sandra's closeout checklist
      await client.query(
        `INSERT INTO public.ro_bookkeeper_audits (
           shop_id, ro_id, business_date, audit_status
         ) VALUES (
           $1, $2, $3::date, 'PENDING'
         )
         ON CONFLICT (shop_id, ro_id) DO NOTHING`,
        [shopAId, roId, dateAnchors.today_date],
      );
    }

    // Bump next_ro_number / next_invoice_number so creating new ROs starts >= 1124
    await client.query(
      `UPDATE public.shops
       SET next_ro_number = GREATEST(next_ro_number, 1124),
           next_invoice_number = GREATEST(next_invoice_number, 1124)
       WHERE id = $1`,
      [shopAId],
    );

    // Ensure today has an OPEN closeout batch ready for Sandra to verify & close
    await client.query(
      `INSERT INTO public.daily_closeout_batches (
         shop_id, business_date, status, ro_count,
         card_settled_cents, cash_settled_cents, check_settled_cents, ach_settled_cents,
         fleet_ar_charged_cents, warranty_esc_cents, tips_cents, sales_tax_cents, parts_cogs_cents
       ) VALUES (
         $1, $2::date, 'OPEN', 4,
         67475, 30000, 25225, 78500,
         79200, 40000, 2500, 11100, 105000
       )
       ON CONFLICT (shop_id, business_date) DO NOTHING`,
      [shopAId, dateAnchors.today_date],
    );

    // 4. Seed 3 employee_pto_profiles + opening ANNUAL_RESET ledger entries
    const ptoProfileSpecs = [
      {
        userId: advisorAId,
        hireDate: '2022-04-15',
        sickMinutes: 2400,
        vacationMinutes: 3840,
      },
      {
        userId: techAId,
        hireDate: '2019-06-01',
        sickMinutes: 1920,
        vacationMinutes: 5760,
      },
      {
        userId: bookkeeperUserId,
        hireDate: '2025-02-01',
        sickMinutes: 2400,
        vacationMinutes: 1920,
      },
    ];

    let ptoProfilesSeeded = 0;
    for (const prof of ptoProfileSpecs) {
      await client.query(
        `INSERT INTO public.employee_pto_profiles (
           shop_id, user_id, hire_date, sick_balance_minutes, vacation_balance_minutes,
           last_sick_reset_year, last_vacation_accrued_week
         ) VALUES ($1, $2, $3::date, $4, $5, $6, $7::date)
         ON CONFLICT (shop_id, user_id) DO NOTHING`,
        [
          shopAId,
          prof.userId,
          prof.hireDate,
          prof.sickMinutes,
          prof.vacationMinutes,
          dateAnchors.local_year,
          dateAnchors.last_week_mon,
        ],
      );
      ptoProfilesSeeded += 1;

      const ledgerCount = (
        await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM public.pto_ledger_entries
           WHERE shop_id = $1 AND user_id = $2`,
          [shopAId, prof.userId],
        )
      ).rows[0]!.cnt;

      if (ledgerCount === 0) {
        await client.query(
          `INSERT INTO public.pto_ledger_entries (
             shop_id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes,
             effective_date, notes, created_by_user_id
           ) VALUES
           ($1, $2, 'SICK', 'ANNUAL_RESET', $3, $3, make_date($4, 1, 1), 'CA SB 616 Jan 1 annual sick grant', $5),
           ($1, $2, 'VACATION', 'BOOKKEEPER_ADJUSTMENT', $6, $6, $7::date, 'Opening accrued vacation balance', $5)`,
          [
            shopAId,
            prof.userId,
            prof.sickMinutes,
            dateAnchors.local_year,
            bookkeeperUserId,
            prof.vacationMinutes,
            dateAnchors.last_week_mon,
          ],
        );
      }
    }

    // 5. Seed 1 PENDING SICK + 1 APPROVED VACATION PTO requests
    const existingPendingSick = await client.query<{ id: string }>(
      `SELECT id FROM public.pto_requests
       WHERE shop_id = $1 AND user_id = $2 AND pto_type = 'SICK' AND status = 'PENDING'
       LIMIT 1`,
      [shopAId, techAId],
    );
    if (existingPendingSick.rows.length === 0) {
      await client.query(
        `INSERT INTO public.pto_requests (
           shop_id, user_id, pto_type, start_date, end_date, requested_minutes, status, reason
         ) VALUES (
           $1, $2, 'SICK', $3::date, $3::date, 480, 'PENDING',
           'Dental appointment and follow-up recovery'
         )`,
        [shopAId, techAId, dateAnchors.next_week_wed],
      );
    }

    const existingApprovedVac = await client.query<{ id: string }>(
      `SELECT id FROM public.pto_requests
       WHERE shop_id = $1 AND user_id = $2 AND pto_type = 'VACATION' AND status = 'APPROVED'
       LIMIT 1`,
      [shopAId, advisorAId],
    );
    if (existingApprovedVac.rows.length === 0) {
      await client.query(
        `INSERT INTO public.pto_requests (
           shop_id, user_id, pto_type, start_date, end_date, requested_minutes,
           status, reason, decision_notes, reviewed_by_user_id, reviewed_at
         ) VALUES (
           $1, $2, 'VACATION', $3::date, $3::date, 480,
           'APPROVED', 'Family travel Friday', 'Approved by Sandra Morales for payroll run',
           $4, now() - interval '2 days'
         )`,
        [shopAId, advisorAId, dateAnchors.next_week_fri, bookkeeperUserId],
      );
    }

    // 6. Seed LAST_WEEK APPROVED Mon-Fri payroll_periods row + Mon-Fri 40h SHIFT_CLOCK entries
    // IMPORTANT: Leave THIS_WEEK un-persisted and leave today's SHIFT_CLOCK open-free!
    const existingLastWeekPeriod = await client.query<{ id: string }>(
      `SELECT id FROM public.payroll_periods
       WHERE shop_id = $1 AND period_start = $2::date AND period_end = $3::date AND status <> 'VOIDED'
       LIMIT 1`,
      [shopAId, dateAnchors.last_week_mon, dateAnchors.last_week_fri],
    );

    let lastWeekPayrollPeriodId = existingLastWeekPeriod.rows[0]?.id;
    if (!lastWeekPayrollPeriodId) {
      lastWeekPayrollPeriodId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.payroll_periods (
             shop_id, cadence, period_start, period_end, period_start_at, period_end_at,
             status, employee_count, total_flagged_hours, total_clocked_minutes, total_gross_cents,
             payroll_disclaimer, approved_by_user_id, approved_at, created_by_user_id
           ) VALUES (
             $1, 'WEEKLY', $2::date, $3::date,
             ($2::date::timestamp) AT TIME ZONE $4,
             (($3::date + 1)::timestamp) AT TIME ZONE $4,
             'APPROVED', 2, 42.50, 4800, 322750,
             'OpenMechanic calculates gross hours and PTO only; statutory payroll tax withholding is processed externally in ADP/Gusto.',
             $5, now() - interval '2 days', $5
           ) RETURNING id`,
          [
            shopAId,
            dateAnchors.last_week_mon,
            dateAnchors.last_week_fri,
            shopTz,
            bookkeeperUserId,
          ],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO public.payroll_period_lines (
           shop_id, payroll_period_id, user_id, status,
           employee_name, employee_email, role_code, payroll_external_id, pay_plan_type,
           billed_hours, flagged_hours, productive_minutes, regular_minutes, overtime_minutes,
           efficiency_bps, piece_earnings_cents, hourly_earnings_cents, gross_pay_cents
         ) VALUES
         ($1, $2, $3, 'APPROVED', 'Jordan Tech', 'tech@shopa.local', 'TECH', 'ADP-TECH-01', 'FLAT_RATE',
          42.50, 42.50, 2400, 2400, 0, 10625, 182750, 0, 182750),
         ($1, $2, $4, 'APPROVED', 'Alex Rivera', 'advisor@shopa.local', 'SERVICE_ADVISOR', 'ADP-ADV-01', 'HOURLY',
          0.00, 0.00, 2400, 2400, 0, 10000, 0, 140000, 140000)
         ON CONFLICT (shop_id, payroll_period_id, user_id) DO NOTHING`,
        [shopAId, lastWeekPayrollPeriodId, techAId, advisorAId],
      );
    }

    // Seed Mon-Fri 8h/day (40h) closed SHIFT_CLOCK entries for LAST_WEEK for techAId & advisorAId
    for (const empId of [techAId, advisorAId]) {
      for (let dayOffset = 0; dayOffset < 5; dayOffset++) {
        const dayStr = (
          await client.query<{ d: string }>(
            `SELECT ($1::date + $2::int)::text AS d`,
            [dateAnchors.last_week_mon, dayOffset],
          )
        ).rows[0]!.d;

        const existingDayShift = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM public.tech_time_entries
           WHERE shop_id = $1 AND tech_user_id = $2 AND entry_kind = 'SHIFT_CLOCK'
             AND (started_at AT TIME ZONE $3)::date = $4::date`,
          [shopAId, empId, shopTz, dayStr],
        );

        if (existingDayShift.rows[0]!.cnt === 0) {
          await client.query(
            `INSERT INTO public.tech_time_entries (
               shop_id, tech_user_id, entry_kind, started_at, ended_at,
               clocked_minutes, is_locked_for_payroll, pay_period_id, override_reason
             ) VALUES (
               $1, $2, 'SHIFT_CLOCK',
               (($4::date::timestamp + interval '8 hours') AT TIME ZONE $3),
               (($4::date::timestamp + interval '16 hours') AT TIME ZONE $3),
               480, true, $5, 'V1.26 LAST_WEEK Mon-Fri 8h shift'
             )`,
            [shopAId, empId, shopTz, dayStr, lastWeekPayrollPeriodId],
          );
        }
      }
    }

    if (isPool) {
      await client.query('COMMIT');
    }

    return {
      shopAId,
      bookkeeperUserId,
      businessDate: dateAnchors.today_date,
      seededRoNumbers: [1120, 1121, 1122, 1123],
      lastWeekPayrollPeriodId,
      ptoProfilesSeeded,
    };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}

export interface SeedV127TeamDemoResult {
  shopAId: string;
  managerUserId: string;
  techPinSeeded: boolean;
  profilesUpdated: number;
}

function hashSeedPinScrypt(pin: string, saltSeed: string): string {
  const salt = createHash('sha256').update(saltSeed).digest('hex').slice(0, 32);
  const derived = scryptSync(pin, salt, 64).toString('hex');
  return `$scrypt$${salt}$${derived}`;
}

/**
 * Idempotently enriches Shop A demo staff for V1.27 Team, Staff Login & Granular Permissions:
 * 1. Sets a demo 4-digit Bay PIN ('2468' hashed with $scrypt$) on tech@shopa.local if unset.
 * 2. Populates realistic phone & job_title metadata on Shop A staff without changing
 *    existing passwords, emails, roles, must_change_password, or RO/invoice/payroll counts.
 * 3. Adds 1 Shop A MANAGER (manager@shopa.local, Dana Mercer, demo PIN '1357').
 * Leaves seedTwoShops() completely untouched.
 */
export async function seedV127TeamDemo(
  poolOrClient: Pool | PoolClient,
  seed?: Partial<SeedResult>,
): Promise<SeedV127TeamDemoResult> {
  const isPool = !(
    'release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function'
  );
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    const shopRow = (
      seed?.shopAId
        ? await client.query<{ id: string; organization_id: string }>(
            `SELECT id, organization_id FROM public.shops WHERE id = $1 LIMIT 1`,
            [seed.shopAId],
          )
        : await client.query<{ id: string; organization_id: string }>(
            `SELECT id, organization_id FROM public.shops ORDER BY created_at ASC LIMIT 1`,
          )
    ).rows[0]!;

    const shopAId = shopRow.id;
    const orgAId = shopRow.organization_id;

    const techPinHash = hashSeedPinScrypt('2468', `v127-tech-pin:${shopAId}`);
    const managerPinHash = hashSeedPinScrypt('1357', `v127-manager-pin:${shopAId}`);

    // 1. Seed tech@shopa.local Bay PIN ('2468') if not yet set & enrich profile metadata
    const techUpdate = await client.query(
      `UPDATE public.users
       SET pin_hash = COALESCE(pin_hash, $1),
           phone = COALESCE(NULLIF(btrim(phone), ''), '+14155550112'),
           job_title = COALESCE(NULLIF(btrim(job_title), ''), 'Master Technician')
       WHERE lower(btrim(email)) = 'tech@shopa.local'
         AND (pin_hash IS NULL OR phone IS NULL OR btrim(phone) = '' OR job_title IS NULL OR btrim(job_title) = '')`,
      [techPinHash],
    );

    const profileSpecs = [
      {
        email: 'owner@multishop.local',
        phone: '+14155550110',
        jobTitle: 'Shop Owner',
      },
      {
        email: 'advisor@shopa.local',
        phone: '+14155550111',
        jobTitle: 'Lead Service Advisor',
      },
      {
        email: 'parts@shopa.local',
        phone: '+14155550113',
        jobTitle: 'Parts Manager',
      },
      {
        email: 'bookkeeper@shopa.local',
        phone: '+14155550114',
        jobTitle: 'Bookkeeper & Office Manager',
      },
    ];

    let profilesUpdated = techUpdate.rowCount ?? 0;
    for (const prof of profileSpecs) {
      const res = await client.query(
        `UPDATE public.users
         SET phone = COALESCE(NULLIF(btrim(phone), ''), $2),
             job_title = COALESCE(NULLIF(btrim(job_title), ''), $3)
         WHERE lower(btrim(email)) = $1
           AND (phone IS NULL OR btrim(phone) = '' OR job_title IS NULL OR btrim(job_title) = '')`,
        [prof.email, prof.phone, prof.jobTitle],
      );
      profilesUpdated += res.rowCount ?? 0;
    }

    // 2. Add 1 Shop A MANAGER account (manager@shopa.local, Dana Mercer, PIN '1357')
    await client.query(
      `INSERT INTO public.users (
         organization_id, shop_id, email, password_hash, full_name,
         hourly_base_rate_cents, flat_rate_cents, pin_hash,
         phone, job_title, must_change_password, is_active
       ) VALUES (
         $1, $2, 'manager@shopa.local',
         '$argon2id$v=19$m=65536,t=3,p=4$dummyhashManagerA',
         'Dana Mercer', 4200, 0, $3,
         '+14155550115', 'Shop Manager', false, true
       )
       ON CONFLICT (email) DO NOTHING`,
      [orgAId, shopAId, managerPinHash],
    );

    const managerUserId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.users WHERE lower(btrim(email)) = 'manager@shopa.local' LIMIT 1`,
      )
    ).rows[0]!.id;

    const managerRoleId = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.roles
         WHERE (shop_id IS NULL OR shop_id = $1) AND code = 'MANAGER'
         ORDER BY shop_id NULLS LAST LIMIT 1`,
        [shopAId],
      )
    ).rows[0]?.id;

    if (managerRoleId) {
      await client.query(
        `INSERT INTO public.user_shop_roles (shop_id, user_id, role_id, is_active)
         VALUES ($1, $2, $3, true)
         ON CONFLICT (shop_id, user_id, role_id) DO NOTHING`,
        [shopAId, managerUserId, managerRoleId],
      );
    }

    if (isPool) {
      await client.query('COMMIT');
    }

    return {
      shopAId,
      managerUserId,
      techPinSeeded: true,
      profilesUpdated,
    };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}
