import { createHash, randomUUID } from 'node:crypto';
import { seedV120FleetDemo, withTenantTx } from '@openmechanic/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEphemeralPg17, type EphemeralPgCluster } from './pg-harness.js';

describe('Stage 2A Immutability Triggers, Partial Uniqueness & DB Idempotency', () => {
  let pg: EphemeralPgCluster;

  beforeAll(async () => {
    pg = await startEphemeralPg17();
  });

  afterAll(async () => {
    if (pg) {
      await pg.cleanup();
    }
  });

  it('enforces ro_revisions non-DRAFT financial/snapshot immutability while allowing forward-only status transitions', async () => {
    const { shopAId, shopARoIds, advisorAId } = pg.seed;
    const roId = shopARoIds[1]!;

    const revId = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const snapshot = { roId, lines: [{ desc: 'Oil Change', totalCents: 9500 }] };
      const sha = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
      const res = await client.query<{ id: string }>(
        `INSERT INTO ro_revisions (
           shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
           authorized_ceiling_cents, parts_subtotal_cents, labor_subtotal_cents, grand_total_cents, created_by_user_id
         ) VALUES (
           $1, $2, 1, 'INITIAL_ESTIMATE', 'DRAFT', $3::jsonb, $4, 9500, 4500, 5000, 9500, $5
         ) RETURNING id`,
        [shopAId, roId, JSON.stringify(snapshot), sha, advisorAId],
      );
      return res.rows[0]!.id;
    });

    // While DRAFT, mutating draft financial total and transitioning DRAFT -> SENT succeeds
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `UPDATE ro_revisions
         SET grand_total_cents = 10500, authorized_ceiling_cents = 10500, status = 'SENT'
         WHERE id = $1`,
        [revId],
      );
    });

    // Once non-DRAFT (SENT), mutating snapshot or financial columns fails
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query('UPDATE ro_revisions SET grand_total_cents = 99999 WHERE id = $1', [revId]);
      }),
    ).rejects.toThrow(/Cannot mutate financial or snapshot columns on non-DRAFT ro_revisions/);

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE ro_revisions SET snapshot_jsonb = '{"tampered":true}'::jsonb WHERE id = $1`, [revId]);
      }),
    ).rejects.toThrow(/Cannot mutate financial or snapshot columns on non-DRAFT ro_revisions/);

    // Valid forward status transitions: SENT -> AUTHORIZED -> SUPERSEDED
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(`UPDATE ro_revisions SET status = 'AUTHORIZED' WHERE id = $1`, [revId]);
      await client.query(`UPDATE ro_revisions SET status = 'SUPERSEDED' WHERE id = $1`, [revId]);
    });

    // Backward or post-SUPERSEDED status transition is rejected
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE ro_revisions SET status = 'AUTHORIZED' WHERE id = $1`, [revId]);
      }),
    ).rejects.toThrow(/Invalid ro_revisions status transition/);

    // Trigger also blocks DELETE even for table owner
    await expect(
      pg.adminPool.query('DELETE FROM ro_revisions WHERE id = $1', [revId]),
    ).rejects.toThrow(/ro_revisions records cannot be deleted/);
  });

  it('locks finalized invoice billing columns, allows settlement updates, and allows void-and-reissue via partial unique index', async () => {
    const { shopAId, shopARoIds, advisorAId, customerAId } = pg.seed;
    const roId = shopARoIds[2]!;

    const revId = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO ro_revisions (
           shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
           authorized_ceiling_cents, parts_subtotal_cents, labor_subtotal_cents, tax_cents, grand_total_cents, created_by_user_id
         ) VALUES (
           $1, $2, 1, 'INITIAL_ESTIMATE', 'AUTHORIZED', '{"v":1}'::jsonb, 'abc123',
           54313, 30000, 20000, 2588, 52588, $3
         ) RETURNING id`,
        [shopAId, roId, advisorAId],
      );
      return res.rows[0]!.id;
    });

    const invoice1Id = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO invoices (
           shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
           parts_subtotal_cents, labor_subtotal_cents, tax_cents, grand_total_cents,
           amount_paid_cents, balance_due_cents, status, finalized_by_user_id
         ) VALUES (
           $1, $2, 1001, $3, '{"odometer_in":64255,"odometer_out":64260}'::jsonb,
           30000, 20000, 2588, 52588, 0, 52588, 'OPEN', $4
         ) RETURNING id`,
        [shopAId, roId, revId, advisorAId],
      );
      return res.rows[0]!.id;
    });

    // Billing/snapshot/tax columns reject UPDATE
    for (const [col, valSql] of [
      ['grand_total_cents', '100'],
      ['parts_subtotal_cents', '100'],
      ['tax_cents', '0'],
      ['invoice_number', '9999'],
      ['snapshot_jsonb', `'{"tampered":true}'::jsonb`],
    ] as const) {
      await expect(
        withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
          await client.query(`UPDATE invoices SET ${col} = ${valSql} WHERE id = $1`, [invoice1Id]);
        }),
      ).rejects.toThrow(/Cannot mutate immutable billing\/snapshot\/tax columns/);
    }

    // Trigger blocks DELETE even for table owner
    await expect(
      pg.adminPool.query('DELETE FROM invoices WHERE id = $1', [invoice1Id]),
    ).rejects.toThrow(/Finalized invoices cannot be deleted/);

    // Settlement columns update cleanly alongside payment insertion
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO payments (
           shop_id, invoice_id, ro_id, customer_id, idempotency_key, provider, tender_type,
           amount_cents, status, settled_at, created_by_user_id
         ) VALUES ($1, $2, $3, $4, 'pay_partial_1', 'CASH', 'CASH', 20000, 'SETTLED', now(), $5)`,
        [shopAId, invoice1Id, roId, customerAId, advisorAId],
      );
      await client.query(
        `UPDATE invoices
         SET amount_paid_cents = 20000, balance_due_cents = 32588, status = 'PARTIALLY_PAID'
         WHERE id = $1`,
        [invoice1Id],
      );
    });

    // Duplicate non-VOIDED invoice on same RO fails on partial unique index uq_invoices_shop_ro_active
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO invoices (
             shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
             grand_total_cents, balance_due_cents, status, finalized_by_user_id
           ) VALUES ($1, $2, 1002, $3, '{}'::jsonb, 52588, 52588, 'OPEN', $4)`,
          [shopAId, roId, revId, advisorAId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // Voiding without void_reason fails
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE invoices SET status = 'VOIDED', void_reason = '   ' WHERE id = $1`, [invoice1Id]);
      }),
    ).rejects.toThrow(/Voiding an invoice requires a non-empty void_reason/);

    // Voiding with reason succeeds and allows issuing a replacement invoice on the same RO
    const replacementId = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `UPDATE invoices SET status = 'VOIDED', void_reason = 'Re-billed under fleet account' WHERE id = $1`,
        [invoice1Id],
      );
      const res = await client.query<{ id: string }>(
        `INSERT INTO invoices (
           shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
           grand_total_cents, balance_due_cents, status, finalized_by_user_id
         ) VALUES ($1, $2, 1002, $3, '{"reissued":true}'::jsonb, 50000, 50000, 'OPEN', $4)
         RETURNING id`,
        [shopAId, roId, revId, advisorAId],
      );
      return res.rows[0]!.id;
    });
    expect(replacementId).not.toBe(invoice1Id);

    // Settling a VOIDED invoice is blocked by trigger
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE invoices SET status = 'PAID', amount_paid_cents = 52588 WHERE id = $1`, [
          invoice1Id,
        ]);
      }),
    ).rejects.toThrow(/Cannot mutate or settle a VOIDED invoice/);
  });

  it('supports partial multi-unit core_returns (unit_index = 1, 2) and rejects duplicate credit_memos.core_return_id', async () => {
    const { shopAId, shopARoIds, advisorAId, vendorAId } = pg.seed;
    const roId = shopARoIds[3]!;

    const setup = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const jobId = (
        await client.query<{ id: string }>(
          `INSERT INTO jobs (shop_id, ro_id, title, sort_order) VALUES ($1, $2, 'Caliper Pair', 1) RETURNING id`,
          [shopAId, roId],
        )
      ).rows[0]!.id;

      const lineItemId = (
        await client.query<{ id: string }>(
          `INSERT INTO line_items (
             shop_id, ro_id, job_id, line_type, part_condition, description, sku,
             qty, unit_cost_cents, unit_price_cents, core_cost_cents, core_price_cents,
             line_subtotal_cents, is_taxable, tax_category, sort_order
           ) VALUES (
             $1, $2, $3, 'PART', 'REBUILT', 'Brake Caliper', 'CAL-100',
             '2.0000', 8000, 16000, 5000, 5000, 32000, true, 'PARTS', 1
           ) RETURNING id`,
          [shopAId, roId, jobId],
        )
      ).rows[0]!.id;

      const revId = (
        await client.query<{ id: string }>(
          `INSERT INTO ro_revisions (
             shop_id, ro_id, revision_number, revision_type, status, snapshot_jsonb, snapshot_sha256,
             authorized_ceiling_cents, parts_subtotal_cents, cores_subtotal_cents, grand_total_cents, created_by_user_id
           ) VALUES ($1, $2, 1, 'INITIAL_ESTIMATE', 'AUTHORIZED', '{}'::jsonb, 'hash', 42000, 32000, 10000, 42000, $3)
           RETURNING id`,
          [shopAId, roId, advisorAId],
        )
      ).rows[0]!.id;

      const invoiceId = (
        await client.query<{ id: string }>(
          `INSERT INTO invoices (
             shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
             parts_subtotal_cents, cores_subtotal_cents, grand_total_cents, balance_due_cents, status, finalized_by_user_id
           ) VALUES ($1, $2, 1003, $3, '{}'::jsonb, 32000, 10000, 42000, 42000, 'OPEN', $4)
           RETURNING id`,
          [shopAId, roId, revId, advisorAId],
        )
      ).rows[0]!.id;

      const unit1Id = (
        await client.query<{ id: string }>(
          `INSERT INTO core_returns (
             shop_id, ro_id, ro_line_item_id, unit_index, vendor_id, part_sku, description,
             customer_core_cents, customer_core_tax_cents, vendor_core_cents
           ) VALUES ($1, $2, $3, 1, $4, 'CAL-100', 'Brake Caliper Core #1', 5000, 431, 5000)
           RETURNING id`,
          [shopAId, roId, lineItemId, vendorAId],
        )
      ).rows[0]!.id;

      const unit2Id = (
        await client.query<{ id: string }>(
          `INSERT INTO core_returns (
             shop_id, ro_id, ro_line_item_id, unit_index, vendor_id, part_sku, description,
             customer_core_cents, customer_core_tax_cents, vendor_core_cents
           ) VALUES ($1, $2, $3, 2, $4, 'CAL-100', 'Brake Caliper Core #2', 5000, 431, 5000)
           RETURNING id`,
          [shopAId, roId, lineItemId, vendorAId],
        )
      ).rows[0]!.id;

      return { lineItemId, invoiceId, unit1Id, unit2Id };
    });

    // Duplicate unit_index = 1 on same line item fails
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO core_returns (
             shop_id, ro_id, ro_line_item_id, unit_index, description, customer_core_cents
           ) VALUES ($1, $2, $3, 1, 'Duplicate Core #1', 5000)`,
          [shopAId, roId, setup.lineItemId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // Partial return: credit unit 1 while unit 2 remains CHARGED_TO_CUSTOMER
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `UPDATE core_returns SET customer_status = 'CREDITED_TO_CUSTOMER', credited_at = now() WHERE id = $1`,
        [setup.unit1Id],
      );
      await client.query(
        `INSERT INTO credit_memos (
           shop_id, invoice_id, credit_memo_number, reason, lines_jsonb,
           subtotal_cents, tax_cents, total_cents, core_return_id, created_by_user_id
         ) VALUES ($1, $2, 'CM-1001', 'Core return unit 1', '[{"unit":1}]'::jsonb, 5000, 431, 5431, $3, $4)`,
        [shopAId, setup.invoiceId, setup.unit1Id, advisorAId],
      );
    });

    // Duplicate credit_memo for the same core_return_id (unit 1) fails
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO credit_memos (
             shop_id, invoice_id, credit_memo_number, reason, lines_jsonb,
             subtotal_cents, tax_cents, total_cents, core_return_id, created_by_user_id
           ) VALUES ($1, $2, 'CM-1002', 'Double refund attempt', '[{"unit":1}]'::jsonb, 5000, 431, 5431, $3, $4)`,
          [shopAId, setup.invoiceId, setup.unit1Id, advisorAId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // Returning unit 2 later succeeds
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO credit_memos (
           shop_id, invoice_id, credit_memo_number, reason, lines_jsonb,
           subtotal_cents, tax_cents, total_cents, core_return_id, created_by_user_id
         ) VALUES ($1, $2, 'CM-1003', 'Core return unit 2', '[{"unit":2}]'::jsonb, 5000, 431, 5431, $3, $4)`,
        [shopAId, setup.invoiceId, setup.unit2Id, advisorAId],
      );
    });
  });

  it('enforces single-active-job tech_time_entries mutex and DB-level idempotency / webhook uniqueness', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId, techAId, shopARoIds, vendorAId, customerAId } = pg.seed;
    const ro1 = shopARoIds[4]!;
    const ro2 = shopARoIds[5]!;

    // Tech starts active JOB_WORK on ro1
    const activeEntryId = await withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO tech_time_entries (shop_id, tech_user_id, entry_kind, ro_id)
         VALUES ($1, $2, 'JOB_WORK', $3) RETURNING id`,
        [shopAId, techAId, ro1],
      );
      // Concurrent SHIFT_CLOCK is permitted alongside active JOB_WORK
      await client.query(
        `INSERT INTO tech_time_entries (shop_id, tech_user_id, entry_kind)
         VALUES ($1, $2, 'SHIFT_CLOCK')`,
        [shopAId, techAId],
      );
      return res.rows[0]!.id;
    });

    // Simultaneous second active JOB_WORK fails on uq_tech_time_entries_single_active_job
    await expect(
      withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
        await client.query(
          `INSERT INTO tech_time_entries (shop_id, tech_user_id, entry_kind, ro_id)
           VALUES ($1, $2, 'JOB_WORK', $3)`,
          [shopAId, techAId, ro2],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // Closing the active JOB_WORK entry allows starting a new JOB_WORK entry
    await withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
      await client.query(
        `UPDATE tech_time_entries SET ended_at = now(), clocked_minutes = 30 WHERE id = $1`,
        [activeEntryId],
      );
      await client.query(
        `INSERT INTO tech_time_entries (shop_id, tech_user_id, entry_kind, ro_id)
         VALUES ($1, $2, 'JOB_WORK', $3)`,
        [shopAId, techAId, ro2],
      );
    });

    // Duplicate idempotency_keys fails on (shop_id, scope, idempotency_key)
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO idempotency_keys (shop_id, scope, idempotency_key, request_hash, response_status)
         VALUES ($1, 'PO_SUBMIT', 'idem-po-1', 'sha256-req', 201)`,
        [shopAId],
      );
    });
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO idempotency_keys (shop_id, scope, idempotency_key, request_hash, response_status)
           VALUES ($1, 'PO_SUBMIT', 'idem-po-1', 'sha256-req', 201)`,
          [shopAId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // Duplicate webhook_events fails globally on (provider, provider_event_id)
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO webhook_events (shop_id, provider, provider_event_id, payload_jsonb)
         VALUES ($1, 'STRIPE', 'evt_12345', '{"type":"payment_intent.succeeded"}'::jsonb)`,
        [shopAId],
      );
    });
    await expect(
      withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        await client.query(
          `INSERT INTO webhook_events (shop_id, provider, provider_event_id, payload_jsonb)
           VALUES ($1, 'STRIPE', 'evt_12345', '{"type":"payment_intent.succeeded"}'::jsonb)`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // Duplicate purchase_orders.idempotency_key and payments.idempotency_key fail
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO purchase_orders (shop_id, po_number, ro_id, vendor_id, idempotency_key, status)
         VALUES ($1, 'PO-1001', $2, $3, 'po-submit-key-1', 'SUBMITTED')`,
        [shopAId, ro1, vendorAId],
      );
      await client.query(
        `INSERT INTO payments (
           shop_id, ro_id, customer_id, idempotency_key, provider, tender_type, amount_cents, status, created_by_user_id
         ) VALUES ($1, $2, $3, 'pay-dep-1', 'STRIPE', 'CARD', 10000, 'SETTLED', $4)`,
        [shopAId, ro1, customerAId, advisorAId],
      );
    });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO purchase_orders (shop_id, po_number, ro_id, vendor_id, idempotency_key, status)
           VALUES ($1, 'PO-1002', $2, $3, 'po-submit-key-1', 'SUBMITTED')`,
          [shopAId, ro1, vendorAId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO payments (
             shop_id, ro_id, customer_id, idempotency_key, provider, tender_type, amount_cents, status, created_by_user_id
           ) VALUES ($1, $2, $3, 'pay-dep-1', 'STRIPE', 'CARD', 10000, 'SETTLED', $4)`,
          [shopAId, ro1, customerAId, advisorAId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // Append-only audit_logs & authorization_events also enforce trigger for table owner
    const auditId = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO audit_logs (shop_id, actor_user_id, actor_role, entity_type, entity_id, action)
         VALUES ($1, $2, 'SERVICE_ADVISOR', 'ro', $3, 'TEST') RETURNING id`,
        [shopAId, advisorAId, randomUUID()],
      );
      return res.rows[0]!.id;
    });
    await expect(pg.adminPool.query('DELETE FROM audit_logs WHERE id = $1', [auditId])).rejects.toThrow(
      /strictly append-only/,
    );
  });

  it('enforces V1.18 REVOKE DELETE, APPROVED/LOCKED/VOIDED line immutability, locked tech_time_entries triggers, and atomic LOCKED -> VOIDED unlock', async () => {
    const { shopAId, multiShopOwnerId, techAId, shopARoIds } = pg.seed;
    const roId = shopARoIds[6]!;

    // 1. Seed a DRAFT payroll period, one line for techAId, and one closed tech_time_entries row inside the window
    const setup = await withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
      const periodId = (
        await client.query<{ id: string }>(
          `INSERT INTO payroll_periods (
             shop_id, cadence, period_start, period_end, period_start_at, period_end_at,
             status, employee_count, total_flagged_hours, total_clocked_minutes, total_gross_cents,
             payroll_disclaimer, created_by_user_id
           ) VALUES (
             $1, 'WEEKLY', '2026-10-05', '2026-10-11', '2026-10-05T07:00:00Z', '2026-10-12T07:00:00Z',
             'DRAFT', 1, 4.00, 240, 18000, 'CA Labor Code 226.2 summary.', $2
           ) RETURNING id`,
          [shopAId, multiShopOwnerId],
        )
      ).rows[0]!.id;

      const lineId = (
        await client.query<{ id: string }>(
          `INSERT INTO payroll_period_lines (
             shop_id, payroll_period_id, user_id, status, employee_name, employee_email,
             role_code, pay_plan_type, flagged_hours, productive_minutes, piece_earnings_cents, gross_pay_cents
           ) VALUES (
             $1, $2, $3, 'DRAFT', 'Tech A', 'tech@shopa.local',
             'TECH', 'FLAT_RATE', 4.00, 240, 18000, 18000
           ) RETURNING id`,
          [shopAId, periodId, techAId],
        )
      ).rows[0]!.id;

      const timeEntryId = (
        await client.query<{ id: string }>(
          `INSERT INTO tech_time_entries (
             shop_id, tech_user_id, entry_kind, ro_id, started_at, ended_at, clocked_minutes, flagged_hours
           ) VALUES (
             $1, $2, 'JOB_WORK', $3, '2026-10-06T16:00:00Z', '2026-10-06T20:00:00Z', 240, 0.00
           ) RETURNING id`,
          [shopAId, techAId, roId],
        )
      ).rows[0]!.id;

      return { periodId, lineId, timeEntryId };
    });

    // 2. REVOKE DELETE on payroll_periods and payroll_period_lines blocks DELETE for om_app (42501)
    for (const [tbl, id] of [
      ['payroll_periods', setup.periodId],
      ['payroll_period_lines', setup.lineId],
    ] as const) {
      await expect(
        withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
          await client.query(`DELETE FROM ${tbl} WHERE id = $1`, [id]);
        }),
      ).rejects.toMatchObject({ code: '42501' });
    }

    // Even adminPool (table owner) cannot DELETE payroll_periods
    await expect(
      pg.adminPool.query('DELETE FROM payroll_periods WHERE id = $1', [setup.periodId]),
    ).rejects.toThrow(/payroll_periods cannot be deleted/);

    // Duplicate non-VOIDED period for same (shop_id, period_start, period_end) fails with 23505
    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `INSERT INTO payroll_periods (
             shop_id, cadence, period_start, period_end, period_start_at, period_end_at,
             payroll_disclaimer, created_by_user_id
           ) VALUES (
             $1, 'WEEKLY', '2026-10-05', '2026-10-11', '2026-10-05T07:00:00Z', '2026-10-12T07:00:00Z',
             'Duplicate', $2
           )`,
          [shopAId, multiShopOwnerId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // 3. Approve period & line -> APPROVED line blocks financial/snapshot edits and DELETE (even for table owner)
    await withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
      await client.query(
        `UPDATE payroll_periods SET status = 'APPROVED', approved_by_user_id = $2, approved_at = now() WHERE id = $1`,
        [setup.periodId, multiShopOwnerId],
      );
      await client.query(
        `UPDATE payroll_period_lines SET status = 'APPROVED' WHERE id = $1`,
        [setup.lineId],
      );
    });

    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `UPDATE payroll_period_lines SET gross_pay_cents = 99999 WHERE id = $1`,
          [setup.lineId],
        );
      }),
    ).rejects.toThrow(/Cannot mutate financial or snapshot columns on APPROVED payroll_period_lines/);

    await expect(
      pg.adminPool.query('DELETE FROM payroll_period_lines WHERE id = $1', [setup.lineId]),
    ).rejects.toThrow(/Cannot delete APPROVED payroll_period_lines/);

    // 4. Lock period, lock line, and stamp tech_time_entries (is_locked_for_payroll = true)
    await withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
      await client.query(
        `UPDATE payroll_periods SET status = 'LOCKED', locked_by_user_id = $2, locked_at = now() WHERE id = $1`,
        [setup.periodId, multiShopOwnerId],
      );
      await client.query(
        `UPDATE payroll_period_lines SET status = 'LOCKED' WHERE id = $1`,
        [setup.lineId],
      );
      await client.query(
        `UPDATE tech_time_entries
         SET is_locked_for_payroll = true, pay_period_id = $2
         WHERE id = $1`,
        [setup.timeEntryId, setup.periodId],
      );
    });

    // LOCKED line blocks financial edits, status rollback (LOCKED -> APPROVED), and DELETE
    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `UPDATE payroll_period_lines SET adjustment_cents = 500 WHERE id = $1`,
          [setup.lineId],
        );
      }),
    ).rejects.toThrow(/Cannot mutate LOCKED payroll_period_lines/);

    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(`UPDATE payroll_periods SET status = 'APPROVED' WHERE id = $1`, [
          setup.periodId,
        ]);
      }),
    ).rejects.toThrow(/Invalid payroll_periods status transition from LOCKED to APPROVED/);

    await expect(
      pg.adminPool.query('DELETE FROM payroll_period_lines WHERE id = $1', [setup.lineId]),
    ).rejects.toThrow(/Cannot delete LOCKED payroll_period_lines/);

    // Locked tech_time_entries blocks UPDATE, unlocking without VOIDED parent, and DELETE
    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `UPDATE tech_time_entries SET clocked_minutes = 999 WHERE id = $1`,
          [setup.timeEntryId],
        );
      }),
    ).rejects.toThrow(/Cannot mutate payroll-locked tech_time_entries row/);

    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `UPDATE tech_time_entries SET is_locked_for_payroll = false, pay_period_id = NULL WHERE id = $1`,
          [setup.timeEntryId],
        );
      }),
    ).rejects.toThrow(/Cannot mutate payroll-locked tech_time_entries row/);

    await expect(
      pg.adminPool.query('DELETE FROM tech_time_entries WHERE id = $1', [setup.timeEntryId]),
    ).rejects.toThrow(/Cannot delete payroll-locked time entry/);

    // Voiding without void_reason is blocked by trigger
    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `UPDATE payroll_periods SET status = 'VOIDED', void_reason = '  ' WHERE id = $1`,
          [setup.periodId],
        );
      }),
    ).rejects.toThrow(/Voiding a payroll_period requires non-empty void_reason/);

    // 5. Atomic LOCKED -> VOIDED unlocks tech_time_entries cleanly within one transaction
    await withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
      await client.query(
        `UPDATE payroll_periods
         SET status = 'VOIDED', void_reason = 'Correction needed', voided_by_user_id = $2, voided_at = now()
         WHERE id = $1`,
        [setup.periodId, multiShopOwnerId],
      );
      await client.query(`UPDATE payroll_period_lines SET status = 'VOIDED' WHERE id = $1`, [
        setup.lineId,
      ]);
      await client.query(
        `UPDATE tech_time_entries
         SET is_locked_for_payroll = false, pay_period_id = NULL
         WHERE id = $1 AND pay_period_id = $2 AND is_locked_for_payroll = true`,
        [setup.timeEntryId, setup.periodId],
      );
    });

    // VOIDED period and line are permanently immutable
    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `UPDATE payroll_period_lines SET gross_pay_cents = 0 WHERE id = $1`,
          [setup.lineId],
        );
      }),
    ).rejects.toThrow(/Cannot mutate VOIDED payroll_period_lines/);

    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(`UPDATE payroll_periods SET void_reason = 'Tamper' WHERE id = $1`, [
          setup.periodId,
        ]);
      }),
    ).rejects.toThrow(/VOIDED payroll_periods are immutable/);

    // Unlocked tech_time_entries row is editable again, and partial unique index permits re-running the same week!
    await withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
      const updated = await client.query<{ clocked_minutes: number; is_locked_for_payroll: boolean }>(
        `UPDATE tech_time_entries
         SET clocked_minutes = 255
         WHERE id = $1
         RETURNING clocked_minutes, is_locked_for_payroll`,
        [setup.timeEntryId],
      );
      expect(updated.rows[0]).toEqual({ clocked_minutes: 255, is_locked_for_payroll: false });

      const replacement = await client.query<{ id: string }>(
        `INSERT INTO payroll_periods (
           shop_id, cadence, period_start, period_end, period_start_at, period_end_at,
           payroll_disclaimer, created_by_user_id
         ) VALUES (
           $1, 'WEEKLY', '2026-10-05', '2026-10-11', '2026-10-05T07:00:00Z', '2026-10-12T07:00:00Z',
           'Re-run after void', $2
         ) RETURNING id`,
        [shopAId, multiShopOwnerId],
      );
      expect(replacement.rows[0]!.id).not.toBe(setup.periodId);
    });
  });

  it('enforces V1.19 REVOKE UPDATE, DELETE (42501) on obd_scan_sessions, PERMANENT DTC status constraint, and plate_lookup_cache uniqueness (shop_id, state_code, plate_normalized)', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId, techAId, vehicleAId, shopARoIds } = pg.seed;
    const roId = shopARoIds[8]!;

    // 1. Insert append-only obd_scan_sessions row and a PERMANENT inspection_dtcs row
    const seeded = await withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
      const inspId = (
        await client.query<{ id: string }>(
          `INSERT INTO inspections (shop_id, ro_id, vehicle_id, template_name, tech_user_id)
           VALUES ($1, $2, $3, 'V1.19 Immutability Inspection', $4)
           RETURNING id`,
          [shopAId, roId, vehicleAId, techAId],
        )
      ).rows[0]!.id;

      const scanId = (
        await client.query<{ id: string }>(
          `INSERT INTO obd_scan_sessions (
             shop_id, ro_id, inspection_id, vehicle_id, scanned_by_user_id,
             scan_phase, transport_type, ecu_vin, vin_match_status,
             battery_voltage_mv, mil_on, confirmed_dtc_count, dtcs_jsonb
           ) VALUES (
             $1, $2, $3, $4, $5,
             'PRE_SCAN', 'MANUAL_PASTE', '1HGCV1F37JA000001', 'MATCH',
             12600, true, 1, '[{"code":"P0420","status":"PERMANENT"}]'::jsonb
           ) RETURNING id`,
          [shopAId, roId, inspId, vehicleAId, techAId],
        )
      ).rows[0]!.id;

      const dtcId = (
        await client.query<{ id: string }>(
          `INSERT INTO inspection_dtcs (
             shop_id, ro_id, inspection_id, vehicle_id, code, system, severity, status, description, last_scan_session_id, freeze_frame_jsonb
           ) VALUES (
             $1, $2, $3, $4, 'P0420', 'POWERTRAIN', 'WARNING', 'PERMANENT', 'Catalyst System Efficiency Below Threshold', $5, '{"engine_rpm":2450}'::jsonb
           ) RETURNING id`,
          [shopAId, roId, inspId, vehicleAId, scanId],
        )
      ).rows[0]!.id;

      return { inspId, scanId, dtcId };
    });

    expect(seeded.dtcId).toBeTruthy();

    // 2. REVOKE UPDATE, DELETE on obd_scan_sessions blocks om_app mutations with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `UPDATE obd_scan_sessions SET mil_on = false WHERE id = $1`,
          [seeded.scanId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`DELETE FROM obd_scan_sessions WHERE id = $1`, [seeded.scanId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 3. plate_lookup_cache enforces UNIQUE (shop_id, state_code, plate_normalized) per tenant
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO plate_lookup_cache (
           shop_id, state_code, plate_normalized, provider, vin, vin_check_digit_valid
         ) VALUES ($1, 'CA', '8XYZ999', 'sandbox_plate', '1FTFW1E80MFA00001', true)`,
        [shopAId],
      );
    });

    // Duplicate (shop_id, state_code, plate_normalized) in Shop A fails with 23505
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO plate_lookup_cache (
             shop_id, state_code, plate_normalized, provider, vin, vin_check_digit_valid
           ) VALUES ($1, 'CA', '8XYZ999', 'carfax', '1FTFW1E80MFA00001', true)`,
          [shopAId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // Same (state_code, plate_normalized) in Shop B succeeds cleanly (strictly tenant-scoped uniqueness)
    const shopBCacheId = await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO plate_lookup_cache (
           shop_id, state_code, plate_normalized, provider, vin, vin_check_digit_valid
         ) VALUES ($1, 'CA', '8XYZ999', 'sandbox_plate', '1FTFW1E80MFA00001', true)
         RETURNING id`,
        [shopBId],
      );
      return res.rows[0]!.id;
    });
    expect(shopBCacheId).toBeTruthy();
  });

  it('enforces V1.20 append-only fleet_po_authorizations (REVOKE UPDATE, DELETE + trigger), fleet_portal_tokens REVOKE DELETE, and FLEET_PORTAL_AUTH idempotency', async () => {
    const { shopAId, advisorAId } = pg.seed;
    const fleetDemo = await seedV120FleetDemo(pg.adminPool, pg.seed);

    const seeded = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const revRes = await client.query<{ id: string }>(
        `SELECT id FROM ro_revisions WHERE shop_id = $1 AND ro_id = $2 LIMIT 1`,
        [shopAId, fleetDemo.awaitingAuthRoId],
      );
      const revId = revRes.rows[0]!.id;

      const authEvtRes = await client.query<{ id: string }>(
        `INSERT INTO authorization_events (
           shop_id, ro_id, ro_revision_id, channel, authorizer_name, authorizer_contact,
           delta_cents, authorized_total_cents, recorded_by_user_id
         ) VALUES ($1, $2, $3, 'FLEET_PO', 'Travis Holden', 'ap@northbayfleet.example', 0, 118500, $4)
         RETURNING id`,
        [shopAId, fleetDemo.awaitingAuthRoId, revId, advisorAId],
      );

      const poAuthRes = await client.query<{ id: string }>(
        `INSERT INTO fleet_po_authorizations (
           shop_id, customer_id, ro_id, ro_revision_id, authorization_event_id,
           fleet_po_number, authorizer_name, authorizer_contact, authorized_total_cents, decision
         ) VALUES ($1, $2, $3, $4, $5, 'NBF-PO-2026-200', 'Travis Holden', 'ap@northbayfleet.example', 118500, 'APPROVED')
         RETURNING id`,
        [shopAId, fleetDemo.customerId, fleetDemo.awaitingAuthRoId, revId, authEvtRes.rows[0]!.id],
      );

      const tokRes = await client.query<{ id: string }>(
        `INSERT INTO fleet_portal_tokens (
           shop_id, customer_id, token_hash, label, expires_at
         ) VALUES ($1, $2, $3, 'Immutability Test Token', now() + interval '7 days')
         RETURNING id`,
        [shopAId, fleetDemo.customerId, createHash('sha256').update(`immut-${randomUUID()}`).digest()],
      );

      return {
        poAuthId: poAuthRes.rows[0]!.id,
        tokenId: tokRes.rows[0]!.id,
      };
    });

    // 1. REVOKE UPDATE, DELETE on fleet_po_authorizations blocks om_app mutations with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `UPDATE fleet_po_authorizations SET fleet_po_number = 'TAMPERED' WHERE id = $1`,
          [seeded.poAuthId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`DELETE FROM fleet_po_authorizations WHERE id = $1`, [seeded.poAuthId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 2. Append-only trigger blocks UPDATE & DELETE on fleet_po_authorizations even for table owner
    await expect(
      pg.adminPool.query(
        `UPDATE fleet_po_authorizations SET fleet_po_number = 'ADMIN-TAMPER' WHERE id = $1`,
        [seeded.poAuthId],
      ),
    ).rejects.toThrow(/append-only/i);

    await expect(
      pg.adminPool.query(`DELETE FROM fleet_po_authorizations WHERE id = $1`, [seeded.poAuthId]),
    ).rejects.toThrow(/append-only/i);

    // 3. REVOKE DELETE on fleet_portal_tokens blocks om_app DELETE (42501), while UPDATE (revocation) succeeds
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`DELETE FROM fleet_portal_tokens WHERE id = $1`, [seeded.tokenId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const rev = await client.query<{ revoked_at: Date | null }>(
        `UPDATE fleet_portal_tokens SET revoked_at = now() WHERE id = $1 RETURNING revoked_at`,
        [seeded.tokenId],
      );
      expect(rev.rows[0]?.revoked_at).toBeTruthy();
    });

    // 4. idempotency_keys supports FLEET_PORTAL_AUTH scope and enforces uniqueness
    const idemKey = `fleet-portal-auth-${randomUUID()}`;
    await withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
      await client.query(
        `INSERT INTO idempotency_keys (shop_id, scope, idempotency_key, request_hash, response_status)
         VALUES ($1, 'FLEET_PORTAL_AUTH', $2, 'hash-a', 200)`,
        [shopAId, idemKey],
      );
    });

    await expect(
      withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
        await client.query(
          `INSERT INTO idempotency_keys (shop_id, scope, idempotency_key, request_hash, response_status)
           VALUES ($1, 'FLEET_PORTAL_AUTH', $2, 'hash-b', 200)`,
          [shopAId, idemKey],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });
  });
});
