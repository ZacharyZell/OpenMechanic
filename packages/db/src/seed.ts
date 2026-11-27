import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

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
}
