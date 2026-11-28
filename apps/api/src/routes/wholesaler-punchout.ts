import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  CreateWholesalerPunchoutBodySchema,
  ImportWholesalerCartBodySchema,
  ImportWholesalerCartResponseSchema,
  WholesalerCommissionLedgerResponseSchema,
  WholesalerCommissionLedgerRowSchema,
  WholesalerPunchoutSessionSchema,
  type WholesalerCartItemInput,
  type WholesalerProvider,
  type WholesalerPunchoutSessionDto,
} from '@openmechanic/contracts';
import {
  calculateMarketplaceFeeCents,
  calculatePartSellPrice,
  calculatePoPartsSubtotalCents,
  qtyToMicro,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth, requireRoles } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import {
  loadCustomerAndVehiclePricing,
  loadShopPricingContext,
  resolveNewLineItemFinancials,
  sha256Json,
  toBigInt,
  toSafeNumber,
} from '../financial-service.js';
import { loadDecryptedIntegrationCredentials, maskSecretValue } from './integrations.js';

const WHOLESALER_PROVIDER_META: Record<
  WholesalerProvider,
  { name: string; adapterType: 'PARTSTECH' | 'NEXPART' | 'WORLDPAC'; commissionBps: number }
> = {
  partstech: { name: 'PartsTech Punchout', adapterType: 'PARTSTECH', commissionBps: 150 },
  nexpart: { name: 'WHI Nexpart (NEXLINK / ORDERLINK)', adapterType: 'NEXPART', commissionBps: 125 },
  worldpac: { name: 'Worldpac speedDIAL 2.0', adapterType: 'WORLDPAC', commissionBps: 150 },
};

async function resolveWholesalerCredStatus(
  client: PoolClient,
  ctx: AppContext,
  shopId: string,
  provider: WholesalerProvider,
): Promise<{
  provider: WholesalerProvider;
  name: string;
  configured: boolean;
  masked_preview: string | null;
  missing_fields: string[];
  creds: Record<string, string> | null;
}> {
  const dbCreds = await loadDecryptedIntegrationCredentials(client, ctx, shopId, provider).catch(
    () => null,
  );
  const merged: Record<string, string> = { ...(dbCreds ?? {}) };
  const missing: string[] = [];

  if (provider === 'partstech') {
    if (!merged['api_key'] && !merged['apiKey'] && process.env['PARTSTECH_API_KEY']) {
      merged['api_key'] = process.env['PARTSTECH_API_KEY']!;
    }
    if (!merged['partner_key'] && !merged['partnerKey'] && process.env['PARTSTECH_PARTNER_KEY']) {
      merged['partner_key'] = process.env['PARTSTECH_PARTNER_KEY']!;
    }
    const hasApi = Boolean((merged['api_key'] || merged['apiKey'])?.trim());
    const hasPartner = Boolean(
      (merged['partner_key'] || merged['partnerKey'] || merged['account_number'] || merged['accountNumber'])?.trim(),
    );
    if (!hasApi) missing.push('api_key');
    if (!hasPartner) missing.push('partner_key');
  } else if (provider === 'nexpart') {
    if (!merged['partner_id'] && !merged['partnerId'] && process.env['NEXPART_PARTNER_ID']) {
      merged['partner_id'] = process.env['NEXPART_PARTNER_ID']!;
    }
    if (!merged['username'] && !merged['user_name'] && process.env['NEXPART_USERNAME']) {
      merged['username'] = process.env['NEXPART_USERNAME']!;
    }
    if (!merged['password'] && !merged['api_key'] && process.env['NEXPART_API_KEY']) {
      merged['api_key'] = process.env['NEXPART_API_KEY']!;
    }
    const hasPartner = Boolean(
      (merged['partner_id'] || merged['partnerId'] || merged['seller_id'] || merged['sellerId'])?.trim(),
    );
    const hasUser = Boolean((merged['username'] || merged['user_name'])?.trim());
    const hasPass = Boolean((merged['password'] || merged['api_key'] || merged['apiKey'])?.trim());
    if (!hasPartner) missing.push('partner_id');
    if (!hasUser) missing.push('username');
    if (!hasPass) missing.push('password');
  } else {
    if (!merged['api_token'] && !merged['api_key'] && process.env['WORLDPAC_API_KEY']) {
      merged['api_token'] = process.env['WORLDPAC_API_KEY']!;
    }
    if (!merged['account_number'] && !merged['accountNumber'] && process.env['WORLDPAC_ACCOUNT_NUMBER']) {
      merged['account_number'] = process.env['WORLDPAC_ACCOUNT_NUMBER']!;
    }
    const hasToken = Boolean(
      (merged['api_token'] || merged['apiToken'] || merged['api_key'] || merged['apiKey'] || merged['password'])?.trim(),
    );
    const hasAcct = Boolean((merged['account_number'] || merged['accountNumber'])?.trim());
    if (!hasToken) missing.push('api_token');
    if (!hasAcct) missing.push('account_number');
  }

  const configured = missing.length === 0;
  return {
    provider,
    name: WHOLESALER_PROVIDER_META[provider].name,
    configured,
    masked_preview: configured
      ? maskSecretValue(
          merged['api_key'] || merged['apiKey'] || merged['api_token'] || merged['username'],
        )
      : null,
    missing_fields: missing,
    creds: configured ? merged : null,
  };
}

function buildSandboxSampleCart(
  provider: WholesalerProvider,
  vehicle: { year: number | null; make: string | null; model: string | null },
): WholesalerCartItemInput[] {
  const vehLabel = [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
  if (provider === 'worldpac') {
    return [
      {
        sku: 'WP-REMAN-ALT-902',
        part_number: 'AL902X',
        brand: 'Bosch Reman',
        description: `Remanufactured Alternator (${vehLabel})`,
        part_condition: 'REBUILT',
        qty: 1,
        unit_cost_cents: 18500,
        core_cost_cents: 4500,
        list_price_cents: 32900,
        bin_location: 'WP-SANDBOX-A1',
      },
      {
        sku: 'WP-BELT-6PK1890',
        part_number: '6PK1890',
        brand: 'Continental',
        description: `Serpentine Drive Belt (${vehLabel})`,
        part_condition: 'NEW',
        qty: 1,
        unit_cost_cents: 2450,
        core_cost_cents: 0,
        list_price_cents: 4600,
        bin_location: 'WP-SANDBOX-B3',
      },
    ];
  }
  if (provider === 'nexpart') {
    return [
      {
        sku: 'NX-CAL-18B4910',
        part_number: '18-B4910',
        brand: 'Cardone Reman',
        description: `Remanufactured Front Brake Caliper (${vehLabel})`,
        part_condition: 'REBUILT',
        qty: 1,
        unit_cost_cents: 9800,
        core_cost_cents: 3500,
        list_price_cents: 17500,
        bin_location: 'NX-SANDBOX-C2',
      },
    ];
  }
  return [
    {
      sku: 'PT-BRK-CAL-401',
      part_number: 'FRC11401',
      brand: 'Raybestos Element3',
      description: `Remanufactured Disc Brake Caliper w/ Core (${vehLabel})`,
      part_condition: 'REBUILT',
      qty: 1,
      unit_cost_cents: 12000,
      core_cost_cents: 4000,
      list_price_cents: 21800,
      bin_location: 'PT-SANDBOX-01',
    },
    {
      sku: 'PT-PAD-CER-905',
      part_number: 'EHT905H',
      brand: 'Raybestos',
      description: `Ceramic Front Brake Pad Set (${vehLabel})`,
      part_condition: 'NEW',
      qty: 1,
      unit_cost_cents: 4800,
      core_cost_cents: 0,
      list_price_cents: 9200,
      bin_location: 'PT-SANDBOX-02',
    },
  ];
}

function formatPunchoutSessionRow(r: Record<string, unknown>): WholesalerPunchoutSessionDto {
  return WholesalerPunchoutSessionSchema.parse({
    id: r.id,
    shop_id: r.shop_id,
    ro_id: (r.ro_id as string | null) ?? null,
    job_id: (r.job_id as string | null) ?? null,
    provider: r.provider,
    mode: r.mode,
    status: r.status,
    session_token: String(r.session_token),
    launch_url: (r.launch_url as string | null) ?? null,
    callback_url: (r.callback_url as string | null) ?? null,
    vin: (r.vin as string | null) ?? null,
    year: r.year !== null && r.year !== undefined ? Number(r.year) : null,
    make: (r.make as string | null) ?? null,
    model: (r.model as string | null) ?? null,
    cart_items_jsonb: Array.isArray(r.cart_items_jsonb) ? r.cart_items_jsonb : [],
    imported_po_id: (r.imported_po_id as string | null) ?? null,
    idempotency_key: (r.idempotency_key as string | null) ?? null,
    created_by_user_id: (r.created_by_user_id as string | null) ?? null,
    imported_at: r.imported_at ? new Date(String(r.imported_at)).toISOString() : null,
    expires_at: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
    created_at: new Date(String(r.created_at)).toISOString(),
    updated_at: new Date(String(r.updated_at)).toISOString(),
  });
}

export function registerWholesalerPunchoutRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/wholesaler/status', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const providers = [];
      for (const p of ['partstech', 'nexpart', 'worldpac'] as WholesalerProvider[]) {
        const st = await resolveWholesalerCredStatus(client, ctx, session.shopId, p);
        providers.push({
          provider: st.provider,
          name: st.name,
          configured: st.configured,
          masked_preview: st.masked_preview,
          missing_fields: st.missing_fields,
          scraping_forbidden: true as const,
          sandbox_available: true as const,
        });
      }

      const sessRes = await client.query(
        `SELECT * FROM wholesaler_punchout_sessions
         ORDER BY created_at DESC
         LIMIT 20`,
      );

      const sessions = sessRes.rows.map((r) => formatPunchoutSessionRow(r));
      return {
        providers,
        recent_sessions: sessions,
        sessions,
      };
    });

    return reply.send(out);
  });

  app.post('/v1/wholesaler/punchout/sessions', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'PARTS_MANAGER', 'SERVICE_ADVISOR']);
    const body = CreateWholesalerPunchoutBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      let vin = body.vin ?? null;
      let year = body.year ?? null;
      let make = body.make ?? null;
      let model = body.model ?? null;

      if (body.ro_id) {
        const roRes = await client.query<{
          id: string;
          vin: string | null;
          year: number | null;
          make: string | null;
          model: string | null;
        }>(
          `SELECT ro.id, v.vin, v.year, v.make, v.model
           FROM repair_orders ro
           JOIN vehicles v ON v.id = ro.vehicle_id
           WHERE ro.id = $1`,
          [body.ro_id],
        );
        const ro = roRes.rows[0];
        if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
        vin = vin ?? ro.vin;
        year = year ?? ro.year;
        make = make ?? ro.make;
        model = model ?? ro.model;
      }

      if (body.job_id && body.ro_id) {
        const jobRes = await client.query('SELECT id FROM jobs WHERE id = $1 AND ro_id = $2', [
          body.job_id,
          body.ro_id,
        ]);
        if (!jobRes.rows[0]) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job not found on this RO');
      }

      const credStatus = await resolveWholesalerCredStatus(client, ctx, session.shopId, body.provider);
      if (body.mode === 'LIVE' && !credStatus.configured) {
        throw new ApiError(
          428,
          'PARTNER_CREDENTIALS_REQUIRED',
          `${credStatus.name} requires partner API credentials configured in Shop Settings`,
          {
            provider: body.provider,
            missing_fields: credStatus.missing_fields,
            scraping_forbidden: true,
            sandbox_available: true,
          },
        );
      }

      const isSandbox = body.mode === 'SANDBOX';
      const sessionToken = `${isSandbox ? 'sandbox' : 'live'}-${body.provider}-${randomUUID().slice(0, 12)}`;
      const launchUrl = isSandbox
        ? null
        : body.provider === 'partstech'
          ? `https://app.partstech.com/punchout?session=${encodeURIComponent(sessionToken)}`
          : body.provider === 'nexpart'
            ? `https://nexpart.whisolutions.com/punchout?session=${encodeURIComponent(sessionToken)}`
            : `https://speeddial.worldpac.com/punchout?session=${encodeURIComponent(sessionToken)}`;
      const sampleCart = isSandbox
        ? buildSandboxSampleCart(body.provider, { year, make, model })
        : [];
      const expiresAt = new Date(Date.now() + 2 * 3600_000).toISOString();

      const ins = await client.query(
        `INSERT INTO wholesaler_punchout_sessions (
           shop_id, ro_id, job_id, provider, mode, status, session_token,
           launch_url, callback_url, vin, year, make, model,
           cart_items_jsonb, created_by_user_id, expires_at
         ) VALUES (
           $1, $2, $3, $4, $5, 'OPEN', $6,
           $7, $8, $9, $10, $11, $12,
           $13::jsonb, $14, $15::timestamptz
         )
         RETURNING *`,
        [
          session.shopId,
          body.ro_id ?? null,
          body.job_id ?? null,
          body.provider,
          body.mode,
          sessionToken,
          launchUrl,
          body.callback_url ?? null,
          vin,
          year,
          make,
          model,
          JSON.stringify(sampleCart),
          session.userId,
          expiresAt,
        ],
      );

      const formatted = formatPunchoutSessionRow(ins.rows[0]!);
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'wholesaler_punchout_session',
        entityId: formatted.id,
        action: 'CREATE_WHOLESALER_PUNCHOUT_SESSION',
        after: {
          provider: formatted.provider,
          mode: formatted.mode,
          ro_id: formatted.ro_id,
        },
        ipAddress: request.ip,
      });

      return {
        session: formatted,
        ...(isSandbox
          ? { sandbox_warning: 'SANDBOX PREVIEW — NOT A LIVE DISTRIBUTOR ORDER' }
          : {}),
      };
    });

    ctx.events.publish(session.shopId, 'wholesaler.updated', {
      sessionId: out.session.id,
      provider: out.session.provider,
    });
    return reply.code(201).send(out);
  });

  app.post('/v1/wholesaler/punchout/sessions/:id/import', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'PARTS_MANAGER', 'SERVICE_ADVISOR']);
    const { id } = request.params as { id: string };
    const body = ImportWholesalerCartBodySchema.parse(request.body ?? {});

    const headerIdem = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) || body.idempotency_key?.trim() || '';
    if (!idempotencyKey) {
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header or body.idempotency_key is required on wholesaler cart import',
      );
    }

    const requestHash = sha256Json({
      punchoutSessionId: id,
      roId: body.ro_id ?? null,
      jobId: body.job_id ?? null,
      items: body.items,
    });

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      await client.query(
        `SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('whs:' || $1 || ':' || $2))`,
        [session.shopId, idempotencyKey],
      );

      const existingIdem = await client.query<{
        request_hash: string;
        response_status: number;
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT request_hash, response_status, response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'WHOLESALER_CART_IMPORT' AND idempotency_key = $2`,
        [session.shopId, idempotencyKey],
      );
      if (existingIdem.rows[0]) {
        if (existingIdem.rows[0].request_hash !== requestHash) {
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used for a different wholesaler cart import',
          );
        }
        return {
          status: 200,
          payload: ImportWholesalerCartResponseSchema.parse({
            ...existingIdem.rows[0].response_jsonb,
            idempotent_replay: true,
          }),
          replayed: true,
          roId: null as string | null,
          poId: null as string | null,
        };
      }

      const punchRes = await client.query(
        'SELECT * FROM wholesaler_punchout_sessions WHERE id = $1 FOR UPDATE',
        [id],
      );
      const punchout = punchRes.rows[0];
      if (!punchout) {
        throw new ApiError(404, 'PUNCHOUT_SESSION_NOT_FOUND', 'Wholesaler punchout session not found');
      }
      if (punchout.status === 'IMPORTED') {
        throw new ApiError(
          409,
          'PUNCHOUT_ALREADY_IMPORTED',
          'Wholesaler punchout session has already been imported into a purchase order',
        );
      }
      if (punchout.status === 'CANCELLED' || punchout.status === 'EXPIRED') {
        throw new ApiError(
          422,
          'PUNCHOUT_SESSION_CLOSED',
          `Cannot import punchout session in status ${punchout.status}`,
        );
      }

      const provider = punchout.provider as WholesalerProvider;
      const meta = WHOLESALER_PROVIDER_META[provider];
      const pricingCtx = await loadShopPricingContext(client, session.shopId);

      const effectiveRoId = body.ro_id ?? (punchout.ro_id as string | null) ?? null;
      let effectiveJobId = body.job_id ?? (punchout.job_id as string | null) ?? null;
      let custVehPricing: Awaited<ReturnType<typeof loadCustomerAndVehiclePricing>> | null = null;
      let nextSortOrder = 1;

      if (effectiveRoId) {
        const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
          effectiveRoId,
        ]);
        const ro = roRes.rows[0];
        if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
        if (ro.lane_status === 'INVOICED' || ro.lane_status === 'CLOSED' || ro.lane_status === 'VOIDED') {
          throw new ApiError(
            422,
            'RO_LOCKED',
            `Cannot import parts onto repair order in ${ro.lane_status} status`,
          );
        }

        if (effectiveJobId) {
          const jRes = await client.query('SELECT id FROM jobs WHERE id = $1 AND ro_id = $2', [
            effectiveJobId,
            effectiveRoId,
          ]);
          if (!jRes.rows[0]) {
            throw new ApiError(404, 'JOB_NOT_FOUND', 'Target job not found on this repair order');
          }
        } else {
          const jRes = await client.query<{ id: string }>(
            'SELECT id FROM jobs WHERE ro_id = $1 ORDER BY sort_order ASC, created_at ASC LIMIT 1',
            [effectiveRoId],
          );
          effectiveJobId = jRes.rows[0]?.id ?? null;
          if (!effectiveJobId) {
            throw new ApiError(422, 'JOB_REQUIRED', 'Repair order has no job for imported parts');
          }
        }

        custVehPricing = await loadCustomerAndVehiclePricing(
          client,
          ro.customer_id as string,
          ro.vehicle_id as string,
        );
        const sortRes = await client.query<{ max_sort: number | null }>(
          'SELECT MAX(sort_order) AS max_sort FROM line_items WHERE ro_id = $1',
          [effectiveRoId],
        );
        nextSortOrder = (sortRes.rows[0]?.max_sort ?? 0) + 1;
      }

      let vendorId = body.vendor_id ?? null;
      if (vendorId) {
        const vCheck = await client.query('SELECT id FROM vendors WHERE id = $1', [vendorId]);
        if (!vCheck.rows[0]) throw new ApiError(404, 'VENDOR_NOT_FOUND', 'Vendor not found in shop');
      } else {
        const vRes = await client.query<{ id: string }>(
          `SELECT id FROM vendors WHERE adapter_type = $1 AND is_active = true ORDER BY created_at ASC LIMIT 1`,
          [meta.adapterType],
        );
        if (vRes.rows[0]) {
          vendorId = vRes.rows[0].id;
        } else {
          const newV = await client.query<{ id: string }>(
            `INSERT INTO vendors (shop_id, name, adapter_type, is_active)
             VALUES ($1, $2, $3, true)
             RETURNING id`,
            [session.shopId, meta.name, meta.adapterType],
          );
          vendorId = newV.rows[0]!.id;
        }
      }

      let commissionBps = meta.commissionBps;
      if (body.supplier_branch_id) {
        const bRes = await client.query<{ marketplace_commission_bps: number }>(
          'SELECT marketplace_commission_bps FROM supplier_branches WHERE id = $1',
          [body.supplier_branch_id],
        );
        if (!bRes.rows[0]) {
          throw new ApiError(404, 'SUPPLIER_BRANCH_NOT_FOUND', 'Supplier branch not found');
        }
        commissionBps = bRes.rows[0].marketplace_commission_bps;
      }

      const partsSubtotalCents = calculatePoPartsSubtotalCents(
        body.items.map((item) => ({
          qtyMicro: qtyToMicro(item.qty),
          unitCostCents: BigInt(item.unit_cost_cents),
        })),
      );
      const estimatedFeeCents = calculateMarketplaceFeeCents({
        partsSubtotalCents,
        commissionBps,
      });

      const poNumber = `WHS-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 6).toUpperCase()}`;
      const isSandbox = punchout.mode === 'SANDBOX';
      const now = new Date();
      const poRes = await client.query(
        `INSERT INTO purchase_orders (
           shop_id, vendor_id, supplier_branch_id, ro_id, po_number, idempotency_key,
           status, vendor_order_id, ordered_at, delivery_method, sla_status,
           marketplace_commission_bps, estimated_marketplace_fee_cents, po_source, is_sandbox
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9::timestamptz, $10, 'PENDING',
           $11, $12, $13, $14
         )
         RETURNING *`,
        [
          session.shopId,
          vendorId,
          body.supplier_branch_id ?? null,
          effectiveRoId,
          poNumber,
          `whs:${idempotencyKey}`,
          body.auto_submit_po ? 'SUBMITTED' : 'DRAFT',
          body.auto_submit_po ? `${meta.adapterType}-${randomUUID().slice(0, 8).toUpperCase()}` : null,
          body.auto_submit_po ? now.toISOString() : null,
          body.delivery_method,
          commissionBps,
          estimatedFeeCents.toString(),
          meta.adapterType,
          isSandbox,
        ],
      );
      const po = poRes.rows[0]!;

      const importedLines: Array<Record<string, unknown>> = [];
      let roUpdated = false;

      for (const item of body.items) {
        let roLineItemId: string | null = null;
        let computedUnitSellCents: number;
        let lineSubtotalCents: number;
        let matrixTierLabel: string | null = null;

        if (effectiveRoId && effectiveJobId && custVehPricing) {
          const resolved = resolveNewLineItemFinancials({
            lineType: 'PART',
            qty: item.qty,
            billedHours: 0,
            unitCostCents: item.unit_cost_cents,
            corePriceCents: item.core_cost_cents,
            pricingCtx,
            customerLaborMatrix: custVehPricing.customerLaborMatrix,
            customerPartsMatrix: custVehPricing.customerPartsMatrix,
            vehicleOverrideRateCents: custVehPricing.vehicleOverrideRateCents,
          });
          computedUnitSellCents = Number(resolved.unitPriceCents);
          lineSubtotalCents = Number(resolved.lineSubtotalCents);
          matrixTierLabel = resolved.matrixTierLabel;

          const effectiveTaxable = custVehPricing.customerTaxExempt ? false : resolved.isTaxable;
          const liRes = await client.query<{ id: string }>(
            `INSERT INTO line_items (
               shop_id, ro_id, job_id, line_type, part_condition, description,
               sku, brand, vendor_id, qty, billed_hours, flagged_hours,
               unit_cost_cents, unit_price_cents, core_cost_cents, core_price_cents,
               discount_cents, line_subtotal_cents, is_taxable, tax_category,
               labor_rate_cents, matrix_tier_label, sort_order
             ) VALUES (
               $1, $2, $3, 'PART', $4, $5,
               $6, $7, $8, $9, 0.00, 0.00,
               $10, $11, $12, $12,
               0, $13, $14, $15,
               0, $16, $17
             )
             RETURNING id`,
            [
              session.shopId,
              effectiveRoId,
              effectiveJobId,
              item.part_condition,
              item.description,
              item.sku,
              item.brand ?? null,
              vendorId,
              item.qty.toFixed(4),
              item.unit_cost_cents,
              resolved.unitPriceCents.toString(),
              item.core_cost_cents,
              resolved.lineSubtotalCents.toString(),
              effectiveTaxable,
              resolved.taxCategory,
              resolved.matrixTierLabel,
              nextSortOrder++,
            ],
          );
          roLineItemId = liRes.rows[0]!.id;
          roUpdated = true;
        } else {
          if (item.unit_cost_cents > 0 && pricingCtx.defaultPartsMatrix) {
            const calc = calculatePartSellPrice(
              BigInt(item.unit_cost_cents),
              pricingCtx.defaultPartsMatrix,
            );
            computedUnitSellCents = Number(calc.unitSellCents);
            matrixTierLabel = calc.tierLabel;
          } else {
            computedUnitSellCents = item.unit_cost_cents;
          }
          lineSubtotalCents = Math.round(item.qty * computedUnitSellCents);
        }

        const poLineRes = await client.query(
          `INSERT INTO po_lines (
             shop_id, po_id, ro_line_item_id, sku, brand, description,
             qty_ordered, unit_cost_cents, core_cost_cents, status, bin_location
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'OPEN', $10)
           RETURNING *`,
          [
            session.shopId,
            po.id,
            roLineItemId,
            item.sku,
            item.brand ?? null,
            item.description,
            item.qty.toFixed(4),
            item.unit_cost_cents,
            item.core_cost_cents,
            item.bin_location ?? null,
          ],
        );
        const insertedPoLine = poLineRes.rows[0]!;
        if (roLineItemId) {
          await client.query('UPDATE line_items SET po_line_id = $1 WHERE id = $2', [
            insertedPoLine.id,
            roLineItemId,
          ]);
        }

        importedLines.push({
          ...insertedPoLine,
          qty_ordered: Number(insertedPoLine.qty_ordered),
          unit_cost_cents: toSafeNumber(insertedPoLine.unit_cost_cents),
          core_cost_cents: toSafeNumber(insertedPoLine.core_cost_cents),
          computed_unit_sell_cents: computedUnitSellCents,
          line_subtotal_cents: lineSubtotalCents,
          matrix_tier_label: matrixTierLabel,
        });
      }

      if (roUpdated && effectiveRoId) {
        await client.query(
          'UPDATE repair_orders SET version = version + 1, updated_at = now() WHERE id = $1',
          [effectiveRoId],
        );
      }

      const updPunchRes = await client.query(
        `UPDATE wholesaler_punchout_sessions
         SET status = 'IMPORTED',
             ro_id = COALESCE($1, ro_id),
             job_id = COALESCE($2, job_id),
             imported_po_id = $3,
             idempotency_key = $4,
             cart_items_jsonb = $5::jsonb,
             imported_at = now(),
             updated_at = now()
         WHERE id = $6
         RETURNING *`,
        [
          effectiveRoId,
          effectiveJobId,
          po.id,
          idempotencyKey,
          JSON.stringify(body.items),
          id,
        ],
      );

      const formattedPo = {
        ...po,
        marketplace_commission_bps: Number(po.marketplace_commission_bps ?? 0),
        estimated_marketplace_fee_cents: toSafeNumber(po.estimated_marketplace_fee_cents),
        is_sandbox: Boolean(po.is_sandbox),
      };

      const payload = ImportWholesalerCartResponseSchema.parse({
        session: formatPunchoutSessionRow(updPunchRes.rows[0]!),
        purchase_order: formattedPo,
        imported_lines: importedLines,
        ro_updated: roUpdated,
      });

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'WHOLESALER_CART_IMPORT', $2, $3, 201, $4::jsonb)`,
        [session.shopId, idempotencyKey, requestHash, JSON.stringify(payload)],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'wholesaler_punchout_session',
        entityId: id,
        action: 'IMPORT_WHOLESALER_CART',
        after: {
          po_id: po.id,
          po_number: poNumber,
          ro_id: effectiveRoId,
          line_count: importedLines.length,
          is_sandbox: isSandbox,
        },
        ipAddress: request.ip,
      });

      return {
        status: 201,
        payload,
        replayed: false,
        roId: roUpdated ? effectiveRoId : null,
        poId: po.id as string,
      };
    });

    if (!out.replayed) {
      ctx.events.publish(session.shopId, 'wholesaler.updated', {
        sessionId: id,
        poId: out.poId,
      });
      if (out.poId) {
        ctx.events.publish(session.shopId, 'po.submitted', { poId: out.poId });
      }
      if (out.roId) {
        ctx.events.publish(session.shopId, 'ro.updated', { roId: out.roId });
      }
    }

    return reply.code(out.status).send(out.payload);
  });

  app.get('/v1/wholesaler/commissions', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        po_id: string;
        po_number: string;
        po_source: string;
        is_sandbox: boolean;
        status: string;
        vendor_name: string;
        branch_name: string | null;
        ro_id: string | null;
        parts_subtotal_cents: string;
        core_total_cents: string;
        marketplace_commission_bps: number;
        estimated_marketplace_fee_cents: string;
        ordered_at: string | Date | null;
        created_at: string | Date;
      }>(
        `SELECT po.id AS po_id,
                po.po_number,
                po.po_source,
                po.is_sandbox,
                po.status,
                v.name AS vendor_name,
                sb.branch_name,
                po.ro_id,
                COALESCE(SUM(ROUND(pl.qty_ordered * pl.unit_cost_cents))::bigint, 0::bigint) AS parts_subtotal_cents,
                COALESCE(SUM(ROUND(pl.qty_ordered * pl.core_cost_cents))::bigint, 0::bigint) AS core_total_cents,
                po.marketplace_commission_bps,
                po.estimated_marketplace_fee_cents,
                po.ordered_at,
                po.created_at
         FROM purchase_orders po
         JOIN vendors v ON v.id = po.vendor_id
         LEFT JOIN supplier_branches sb ON sb.id = po.supplier_branch_id
         LEFT JOIN po_lines pl ON pl.po_id = po.id
         WHERE po.po_source IN ('MARKETPLACE', 'PARTSTECH', 'NEXPART', 'WORLDPAC')
           AND po.status <> 'CANCELLED'
         GROUP BY po.id, v.name, sb.branch_name
         ORDER BY po.created_at DESC
         LIMIT 100`,
      );

      let livePartsSpend = 0n;
      let liveEstimatedFee = 0n;
      let sandboxPartsSpend = 0n;
      let sandboxEstimatedFee = 0n;

      const rows = res.rows.map((r) => {
        const partsSub = toBigInt(r.parts_subtotal_cents);
        const feeCents = toBigInt(r.estimated_marketplace_fee_cents);
        if (r.is_sandbox) {
          sandboxPartsSpend += partsSub;
          sandboxEstimatedFee += feeCents;
        } else {
          livePartsSpend += partsSub;
          liveEstimatedFee += feeCents;
        }
        return WholesalerCommissionLedgerRowSchema.parse({
          po_id: r.po_id,
          po_number: r.po_number,
          po_source: r.po_source,
          is_sandbox: Boolean(r.is_sandbox),
          status: r.status,
          vendor_name: r.vendor_name,
          branch_name: r.branch_name ?? null,
          ro_id: r.ro_id ?? null,
          parts_subtotal_cents: toSafeNumber(partsSub),
          core_total_cents: toSafeNumber(r.core_total_cents),
          marketplace_commission_bps: Number(r.marketplace_commission_bps ?? 0),
          estimated_marketplace_fee_cents: toSafeNumber(feeCents),
          ordered_at: r.ordered_at ? new Date(r.ordered_at).toISOString() : null,
          created_at: new Date(r.created_at).toISOString(),
        });
      });

      return WholesalerCommissionLedgerResponseSchema.parse({
        rows,
        summary: {
          live_parts_spend_cents: toSafeNumber(livePartsSpend),
          live_estimated_fee_cents: toSafeNumber(liveEstimatedFee),
          sandbox_parts_spend_cents: toSafeNumber(sandboxPartsSpend),
          sandbox_estimated_fee_cents: toSafeNumber(sandboxEstimatedFee),
          total_po_count: rows.length,
        },
      });
    });

    return reply.send(out);
  });
}
