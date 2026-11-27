import type { FastifyInstance } from 'fastify';
import { ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import {
  computeRoFinancialSummary,
  loadCustomerAndVehiclePricing,
  loadShopPricingContext,
  toBigInt,
  toSafeNumber,
  type DbLineItemRow,
} from '../financial-service.js';
import { buildShopLogoUrl } from './settings.js';

export function registerPrintRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/repair-orders/:id/print-payload', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const payload = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1', [id]);
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        ro.customer_id as string,
        ro.vehicle_id as string,
      );

      const custRes = await client.query('SELECT * FROM customers WHERE id = $1', [ro.customer_id]);
      const vehRes = await client.query('SELECT * FROM vehicles WHERE id = $1', [ro.vehicle_id]);
      const jobsRes = await client.query(
        'SELECT * FROM jobs WHERE ro_id = $1 ORDER BY sort_order ASC, created_at ASC',
        [id],
      );
      const linesRes = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC, created_at ASC',
        [id],
      );
      const revsRes = await client.query(
        'SELECT * FROM ro_revisions WHERE ro_id = $1 ORDER BY revision_number DESC',
        [id],
      );
      const authRes = await client.query(
        'SELECT * FROM authorization_events WHERE ro_id = $1 ORDER BY authorized_at ASC',
        [id],
      );
      const invRes = await client.query(
        `SELECT * FROM invoices WHERE ro_id = $1 AND status <> 'VOIDED' ORDER BY finalized_at DESC LIMIT 1`,
        [id],
      );

      const invoice = invRes.rows[0] ?? null;
      let payments: Array<Record<string, unknown>> = [];
      let creditMemos: Array<Record<string, unknown>> = [];

      if (invoice) {
        const payRes = await client.query(
          `SELECT id, provider, tender_type, amount_cents, tip_cents, card_last4, auth_code, status, settled_at
           FROM payments WHERE invoice_id = $1 ORDER BY created_at ASC`,
          [invoice.id],
        );
        payments = payRes.rows.map((p) => ({
          id: p.id,
          provider: p.provider,
          tender_type: p.tender_type,
          amount_cents: toSafeNumber(p.amount_cents),
          tip_cents: toSafeNumber(p.tip_cents),
          card_last4: p.card_last4,
          auth_code: p.auth_code,
          status: p.status,
          settled_at: p.settled_at,
        }));

        const cmRes = await client.query(
          `SELECT id, credit_memo_number, reason, subtotal_cents, tax_cents, total_cents, created_at
           FROM credit_memos WHERE invoice_id = $1 ORDER BY created_at ASC`,
          [invoice.id],
        );
        creditMemos = cmRes.rows.map((cm) => ({
          id: cm.id,
          credit_memo_number: cm.credit_memo_number,
          reason: cm.reason,
          subtotal_cents: toSafeNumber(cm.subtotal_cents),
          tax_cents: toSafeNumber(cm.tax_cents),
          total_cents: toSafeNumber(cm.total_cents),
          created_at: cm.created_at,
        }));
      }

      const activeRev = revsRes.rows.find(
        (r) => r.id === ro.active_authorized_revision_id || r.status === 'AUTHORIZED',
      );
      const activeAuth = activeRev
        ? authRes.rows.find((a) => a.ro_revision_id === activeRev.id)
        : undefined;
      const authorizedCeilingCents = activeRev
        ? toBigInt(
            activeAuth?.authorized_total_cents ??
              (toBigInt(ro.promised_ceiling_cents) > 0n
                ? ro.promised_ceiling_cents
                : activeRev.authorized_ceiling_cents),
          )
        : toBigInt(ro.promised_ceiling_cents);

      const declinedJobIds = new Set(
        jobsRes.rows
          .filter((j) => j.approval_status === 'DECLINED')
          .map((j) => j.id as string),
      );

      const fs = computeRoFinancialSummary({
        lines: linesRes.rows,
        pricingCtx,
        customerTaxExempt: custVehPricing.customerTaxExempt,
        taxExemptCertNo: custVehPricing.taxExemptCertNo,
        authorizedCeilingCents,
        hasActiveAuthorizedRevision: Boolean(activeRev),
        excludeDeclinedJobIds: declinedJobIds.size > 0 ? declinedJobIds : undefined,
      });

      const cust = custRes.rows[0]!;
      const veh = vehRes.rows[0]!;

      // Strictly redact unit_cost_cents, core_cost_cents, vendor_id, flagged_hours, GP%, tech_note
      const sanitizedLinesByJob = new Map<string, Array<Record<string, unknown>>>();
      for (const li of linesRes.rows) {
        const list = sanitizedLinesByJob.get(li.job_id) ?? [];
        list.push({
          id: li.id,
          line_type: li.line_type,
          part_condition: li.part_condition,
          description: li.description,
          sku: li.sku,
          brand: li.brand,
          qty: Number(li.qty),
          billed_hours: Number(li.billed_hours),
          unit_price_cents: toSafeNumber(li.unit_price_cents),
          core_price_cents: toSafeNumber(li.core_price_cents),
          discount_cents: toSafeNumber(li.discount_cents),
          line_subtotal_cents: toSafeNumber(li.line_subtotal_cents),
          is_taxable: li.is_taxable,
          sort_order: li.sort_order,
        });
        sanitizedLinesByJob.set(li.job_id, list);
      }

      const grandTotalCents = invoice
        ? toSafeNumber(invoice.grand_total_cents)
        : fs.grand_total_cents;
      const amountPaidCents = invoice ? toSafeNumber(invoice.amount_paid_cents) : 0;
      const balanceDueCents = invoice ? toSafeNumber(invoice.balance_due_cents) : grandTotalCents;

      const mappedAuths = authRes.rows.map((a) => ({
        id: a.id,
        shop_id: a.shop_id,
        ro_id: a.ro_id,
        ro_revision_id: a.ro_revision_id,
        channel: a.channel,
        authorizer_name: a.authorizer_name,
        authorizer_contact: a.authorizer_contact,
        ip_address: a.ip_address ?? null,
        user_agent: a.user_agent ?? null,
        old_parts_return_ack: a.old_parts_return_ack,
        delta_cents: toSafeNumber(a.delta_cents),
        authorized_total_cents: toSafeNumber(a.authorized_total_cents),
        recorded_by_user_id: a.recorded_by_user_id ?? null,
        authorized_at: a.authorized_at,
        signature_svg_or_s3_key: a.signature_svg_or_s3_key,
      }));

      return {
        document_kind: invoice ? ('INVOICE' as const) : ('ESTIMATE' as const),
        document_type: invoice ? ('FINAL_INVOICE' as const) : ('ESTIMATE' as const),
        generated_at: new Date().toISOString(),
        shop: {
          name: pricingCtx.shop.name,
          phone: pricingCtx.shop.phone ?? '',
          address: pricingCtx.shop.address ?? '',
          state_code: pricingCtx.shop.state_code,
          compliance_profile: pricingCtx.shop.compliance_profile,
          state_reg_label: pricingCtx.shop.state_reg_label ?? 'State Reg #',
          state_reg_number: pricingCtx.shop.state_reg_number,
          epa_number: pricingCtx.shop.epa_number,
          warranty_terms_text: pricingCtx.shop.warranty_terms_text,
          shop_supplies_disclosure_text: pricingCtx.shop.shop_supplies_disclosure_text,
          logo_url: buildShopLogoUrl(
            pricingCtx.shop.id,
            pricingCtx.shop.logo_storage_key,
            pricingCtx.shop.logo_updated_at,
          ),
        },
        customer: {
          display_name:
            (cust.company_name as string | null) ||
            `${cust.first_name ?? ''} ${cust.last_name ?? ''}`.trim(),
          company_name: cust.company_name ?? null,
          customer_type: cust.customer_type,
          phone_e164: cust.phone_e164,
          email: cust.email,
          tax_exempt: Boolean(cust.tax_exempt),
          tax_exempt_cert_no: cust.tax_exempt_cert_no ?? null,
        },
        vehicle: {
          year: veh.year,
          make: veh.make,
          model: veh.model,
          trim: veh.trim,
          vin: veh.vin,
          license_plate: veh.license_plate,
          plate_state: veh.plate_state,
          engine: veh.engine,
          odometer_in: ro.odometer_in,
          odometer_out: ro.odometer_out,
          odometer_unit: veh.odometer_unit,
        },
        ro: {
          id: ro.id,
          ro_number: ro.ro_number,
          lane_status: ro.lane_status,
          odometer_in: ro.odometer_in,
          odometer_out: ro.odometer_out,
          customer_concern: ro.customer_concern,
          is_teardown: Boolean(ro.is_teardown),
          teardown_meta: ro.teardown_meta_jsonb ?? null,
          old_parts_return_pref: ro.old_parts_return_pref,
          promised_at: ro.promised_at,
          created_at: ro.created_at,
        },
        jobs: jobsRes.rows.map((j) => ({
          id: j.id,
          option_tier: j.option_tier,
          title: j.title,
          customer_description: j.customer_description,
          approval_status: j.approval_status,
          work_status: j.work_status,
          line_items: sanitizedLinesByJob.get(j.id as string) ?? [],
        })),
        totals: {
          parts_subtotal_cents: invoice
            ? toSafeNumber(invoice.parts_subtotal_cents)
            : fs.parts_subtotal_cents,
          labor_subtotal_cents: invoice
            ? toSafeNumber(invoice.labor_subtotal_cents)
            : fs.labor_subtotal_cents,
          sublet_subtotal_cents: invoice
            ? toSafeNumber(invoice.sublet_subtotal_cents)
            : fs.sublet_subtotal_cents,
          fees_subtotal_cents: invoice
            ? toSafeNumber(invoice.fees_subtotal_cents)
            : fs.fees_subtotal_cents,
          cores_subtotal_cents: invoice
            ? toSafeNumber(invoice.cores_subtotal_cents)
            : fs.cores_subtotal_cents,
          discount_cents: invoice
            ? toSafeNumber(invoice.discount_cents)
            : fs.discount_cents,
          tax_cents: invoice ? toSafeNumber(invoice.tax_cents) : fs.tax_cents,
          grand_total_cents: grandTotalCents,
          amount_paid_cents: amountPaidCents,
          balance_due_cents: balanceDueCents,
          authorized_ceiling_cents: Number(authorizedCeilingCents),
          component_taxes: fs.component_taxes,
        },
        authorizations: mappedAuths,
        authorization_events: mappedAuths,
        invoice: invoice
          ? {
              id: invoice.id,
              invoice_number: invoice.invoice_number,
              status: invoice.status,
              amount_paid_cents: amountPaidCents,
              balance_due_cents: balanceDueCents,
              finalized_at: invoice.finalized_at,
            }
          : null,
        payments,
        credit_memos: creditMemos,
      };
    });

    return reply.send(payload);
  });

  app.get('/v1/repair-orders/:id/print-data', async (request, reply) => {
    const { id } = request.params as { id: string };
    const res = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${encodeURIComponent(id)}/print-payload`,
      headers: {
        ...(request.headers.cookie ? { cookie: request.headers.cookie } : {}),
        ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
      },
    });
    return reply.code(res.statusCode).send(res.json());
  });

  app.get('/v1/repair-orders/:id/stickers', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const query = request.query as {
      interval_miles?: string;
      interval_months?: string;
      oil_spec?: string;
    };

    const intervalMiles = Math.max(
      1000,
      Number.parseInt(query.interval_miles ?? '5000', 10) || 5000,
    );
    const intervalMonths = Math.max(
      1,
      Number.parseInt(query.interval_months ?? '6', 10) || 6,
    );

    const sticker = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query<{
        id: string;
        ro_number: number;
        vehicle_id: string;
        odometer_in: number | null;
        odometer_out: number | null;
        created_at: string;
      }>(
        'SELECT id, ro_number, vehicle_id, odometer_in, odometer_out, created_at FROM repair_orders WHERE id = $1',
        [id],
      );
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      const shopRes = await client.query<{ name: string; phone: string | null }>(
        'SELECT name, phone FROM shops WHERE id = $1',
        [session.shopId],
      );
      const vehRes = await client.query<{
        year: number | null;
        make: string | null;
        model: string | null;
        trim: string | null;
        vin: string | null;
        license_plate: string | null;
        odometer_last: number | null;
      }>(
        'SELECT year, make, model, trim, vin, license_plate, odometer_last FROM vehicles WHERE id = $1',
        [ro.vehicle_id],
      );
      const linesRes = await client.query<{ description: string }>(
        'SELECT description FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
        [id],
      );

      const shop = shopRes.rows[0];
      const veh = vehRes.rows[0];
      const currentMileage =
        ro.odometer_out ?? ro.odometer_in ?? veh?.odometer_last ?? null;
      const nextServiceMileage =
        currentMileage !== null ? currentMileage + intervalMiles : null;

      const serviceDateObj = new Date();
      const nextDateObj = new Date(serviceDateObj.getTime());
      nextDateObj.setMonth(nextDateObj.getMonth() + intervalMonths);

      let oilSpec = query.oil_spec?.trim() || '';
      if (!oilSpec) {
        const oilLine = linesRes.rows.find((l) =>
          /\b(0w-?16|0w-?20|5w-?20|5w-?30|5w-?40|10w-?30|synthetic|motor oil|oil change)\b/i.test(
            l.description,
          ),
        );
        if (oilLine) {
          const gradeMatch = /\b(0W-?16|0W-?20|5W-?20|5W-?30|5W-?40|10W-?30)\b/i.exec(
            oilLine.description,
          );
          oilSpec = gradeMatch ? `${gradeMatch[1]!.toUpperCase()} Full Synthetic` : oilLine.description.slice(0, 40);
        } else {
          oilSpec = '5W-30 Full Synthetic';
        }
      }

      const vehicleDisplay =
        [veh?.year, veh?.make, veh?.model, veh?.trim].filter(Boolean).join(' ') ||
        'Customer Vehicle';

      return {
        roId: ro.id,
        roNumber: ro.ro_number,
        shopName: shop?.name ?? 'OpenMechanic Shop',
        shopPhone: shop?.phone ?? '',
        vehicleDisplay,
        vin: veh?.vin ?? null,
        plate: veh?.license_plate ?? null,
        serviceDate: serviceDateObj.toISOString().slice(0, 10),
        nextServiceDate: nextDateObj.toISOString().slice(0, 10),
        currentMileage,
        nextServiceMileage,
        odometerUnit: 'MI' as const,
        oilSpec,
        intervalMiles,
        intervalMonths,
      };
    });

    return reply.send(sticker);
  });
}
