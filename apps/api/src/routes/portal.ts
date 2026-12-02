import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AuthorizedTeardownMetaSchema,
  CreatePortalReviewBodySchema,
  PublicCustomerReviewDTOSchema,
  toPortalApprovalDTO,
} from '@openmechanic/contracts';
import {
  assertTransitionRepairOrder,
  assertTransitionRoRevision,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import {
  computeRoFinancialSummary,
  loadCustomerAndVehiclePricing,
  loadShopPricingContext,
  sha256Json,
  toBigInt,
  toSafeNumber,
  type DbLineItemRow,
} from '../financial-service.js';
import { reconcileRoPartStock, type RoStockReservationDelta } from '../inventory-service.js';
import { qtyToMicro } from '@openmechanic/finance';
import { loadDecryptedIntegrationCredentials } from './integrations.js';
import { buildShopLogoUrl } from './settings.js';

const PortalAuthorizeBodySchema = z.object({
  authorizer_name: z.string().trim().min(1),
  authorizer_contact: z.string().trim().optional().default('portal'),
  signature_svg: z.string().trim().min(1),
  old_parts_return_ack: z
    .union([
      z.boolean(),
      z.enum(['NOT_REQUESTED', 'RETURN_REQUESTED', 'WAIVED', 'EXEMPT_CORE_OR_WARRANTY']),
    ])
    .optional()
    .default(false),
  old_parts_return_pref: z
    .enum(['NOT_REQUESTED', 'RETURN_REQUESTED', 'WAIVED', 'EXEMPT_CORE_OR_WARRANTY'])
    .optional(),
  authorized_job_ids: z.array(z.string().uuid()).optional(),
  approved_job_ids: z.array(z.string().uuid()).optional(),
  declined_job_ids: z.array(z.string().uuid()).optional(),
  idempotency_key: z.string().trim().min(1).optional(),
});

async function resolvePortalToken(ctx: AppContext, rawToken: string) {
  const tokenHash = createHash('sha256').update(rawToken).digest();
  const res = await ctx.portalPool.query<{
    shop_id: string;
    ro_id: string;
    ro_revision_id: string;
  }>('SELECT shop_id, ro_id, ro_revision_id FROM public.resolve_approval_token($1)', [tokenHash]);
  const resolved = res.rows[0];
  if (!resolved) {
    throw new ApiError(404, 'PORTAL_TOKEN_INVALID', 'Approval link is invalid, expired, or revoked');
  }
  return { ...resolved, tokenHash };
}

async function resolveReviewToken(ctx: AppContext, rawToken: string) {
  const tokenHash = createHash('sha256').update(rawToken).digest();
  const res = await ctx.portalPool.query<{
    shop_id: string;
    ro_id: string;
    ro_revision_id: string;
  }>('SELECT shop_id, ro_id, ro_revision_id FROM public.resolve_driver_review_token($1)', [tokenHash]);
  const resolved = res.rows[0];
  if (!resolved) {
    throw new ApiError(404, 'PORTAL_TOKEN_INVALID', 'Review link is invalid, expired, or revoked');
  }
  return { ...resolved, tokenHash };
}

export function registerPortalRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/portal/:token', async (request, reply) => {
    const { token } = request.params as { token: string };
    const resolved = await resolvePortalToken(ctx, token);

    const dto = await runTenantTx(ctx, resolved.shop_id, 'portal_guest', async (client) => {
      await client.query(
        'UPDATE approval_tokens SET last_viewed_at = now() WHERE token_hash = $1',
        [resolved.tokenHash],
      );

      const shopRes = await client.query('SELECT * FROM shops WHERE id = $1', [resolved.shop_id]);
      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1', [resolved.ro_id]);
      const revRes = await client.query('SELECT * FROM ro_revisions WHERE id = $1', [resolved.ro_revision_id]);
      const tokenRes = await client.query<{ expires_at: string }>(
        'SELECT expires_at FROM approval_tokens WHERE token_hash = $1',
        [resolved.tokenHash],
      );

      const shop = shopRes.rows[0];
      const ro = roRes.rows[0];
      const revision = revRes.rows[0];
      if (!shop || !ro || !revision) {
        throw new ApiError(404, 'PORTAL_DATA_NOT_FOUND', 'Approval estimate not found');
      }

      const custRes = await client.query('SELECT * FROM customers WHERE id = $1', [ro.customer_id]);
      const vehRes = await client.query('SELECT * FROM vehicles WHERE id = $1', [ro.vehicle_id]);
      const jobsRes = await client.query('SELECT * FROM jobs WHERE ro_id = $1 ORDER BY sort_order ASC', [ro.id]);
      const linesRes = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
        [ro.id],
      );
      const insRes = await client.query<{
        id: string;
        measurements_jsonb: Record<string, unknown> | null;
      }>(
        'SELECT id, measurements_jsonb FROM inspections WHERE ro_id = $1 ORDER BY created_at DESC LIMIT 1',
        [ro.id],
      );

      let dviItems: Array<Record<string, unknown> & { media?: Array<Record<string, unknown>> }> =
        [];
      let dtcRows: Array<{
        id: string;
        code: string;
        system: 'POWERTRAIN' | 'BODY' | 'CHASSIS' | 'NETWORK';
        severity: 'CRITICAL' | 'WARNING' | 'INFO';
        status: 'ACTIVE' | 'PENDING' | 'HISTORY' | 'CLEARED';
        description: string;
        freeze_frame_note: string | null;
        scan_tool_source: string | null;
        linked_job_id: string | null;
      }> = [];
      let measurements: Record<string, unknown> | undefined;

      const ins = insRes.rows[0];
      if (ins) {
        const rawMeas = ins.measurements_jsonb;
        if (rawMeas && typeof rawMeas === 'object' && Object.keys(rawMeas).length > 0) {
          measurements = rawMeas;
        }
        const itemsRes = await client.query(
          'SELECT * FROM inspection_items WHERE inspection_id = $1 ORDER BY sort_order ASC',
          [ins.id],
        );
        const mediaRes = await client.query(
          `SELECT * FROM inspection_media
           WHERE inspection_id = $1 AND upload_status = 'UPLOADED' AND needs_advisor_review = false
           ORDER BY created_at ASC`,
          [ins.id],
        );
        const dtcQueryRes = await client.query(
          `SELECT id, code, system, severity, status, description,
                  freeze_frame_note, scan_tool_source, linked_job_id
           FROM inspection_dtcs
           WHERE inspection_id = $1
           ORDER BY created_at ASC`,
          [ins.id],
        );
        dtcRows = dtcQueryRes.rows;

        const baseOrigin = ctx.config.appOrigin.replace(/\/+$/, '');
        dviItems = itemsRes.rows.map((item) => ({
          ...item,
          media: mediaRes.rows
            .filter((m) => m.inspection_item_id === item.id)
            .map((m) => ({
              id: m.id,
              inspection_item_id: m.inspection_item_id,
              media_type: m.media_type,
              url: `${baseOrigin}/api/v1/media/${m.id}/blob?token=${encodeURIComponent(token)}`,
              thumb_url: null,
              duration_sec: m.duration_sec ?? null,
            })),
        }));

        // Single-source-of-truth brake measurement reconciliation vs URGENT brake findings
        const urgentFrontBrake = dviItems.find(
          (it) =>
            it['condition'] === 'URGENT' &&
            /(front\s*brake|brake\s*pad|rotor|caliper)/i.test(String(it['label'] ?? '')),
        );
        if (urgentFrontBrake) {
          const mText = String(urgentFrontBrake['measurement_text'] ?? '');
          const lfMatch = /(?:LF|FL)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*mm/i.exec(mText);
          const rfMatch = /(?:RF|FR)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*mm/i.exec(mText);
          const anyMmMatch = /(\d+(?:\.\d+)?)\s*mm/i.exec(mText);
          const baseMeas = measurements ?? {};
          const brakesObj =
            baseMeas['brakes'] && typeof baseMeas['brakes'] === 'object'
              ? { ...(baseMeas['brakes'] as Record<string, unknown>) }
              : {};
          const targetFl = lfMatch ? Number(lfMatch[1]) : anyMmMatch ? Number(anyMmMatch[1]) : 2;
          const targetFr = rfMatch ? Number(rfMatch[1]) : anyMmMatch ? Number(anyMmMatch[1]) : 2;
          const curFl = typeof brakesObj['fl_mm'] === 'number' ? brakesObj['fl_mm'] : null;
          const curFr = typeof brakesObj['fr_mm'] === 'number' ? brakesObj['fr_mm'] : null;
          if (curFl === null || curFl > targetFl) brakesObj['fl_mm'] = targetFl;
          if (curFr === null || curFr > targetFr) brakesObj['fr_mm'] = targetFr;
          measurements = { ...baseMeas, brakes: brakesObj };
        }
      }

      const linesByJob = new Map<string, Array<Record<string, unknown>>>();
      for (const li of linesRes.rows) {
        const list = linesByJob.get(li.job_id) ?? [];
        list.push({
          ...li,
          qty: Number(li.qty),
          billed_hours: Number(li.billed_hours),
          unit_price_cents: toSafeNumber(li.unit_price_cents),
          core_price_cents: toSafeNumber(li.core_price_cents),
          discount_cents: toSafeNumber(li.discount_cents),
          line_subtotal_cents: toSafeNumber(li.line_subtotal_cents),
        });
        linesByJob.set(li.job_id, list);
      }

      const custRow = custRes.rows[0] ?? {};
      let effectiveTaxCents = toSafeNumber(revision.tax_cents);
      let effectiveGrandTotalCents = toSafeNumber(revision.grand_total_cents);

      if (
        effectiveTaxCents === 0 &&
        !Boolean(custRow.tax_exempt) &&
        linesRes.rows.some((li) => Boolean(li.is_taxable))
      ) {
        const pricingCtx = await loadShopPricingContext(client, resolved.shop_id);
        if (pricingCtx.taxProfile.combinedRatePpm > 0n) {
          const declinedJobIds = new Set(
            jobsRes.rows
              .filter((j) => j.approval_status === 'DECLINED')
              .map((j) => String(j.id)),
          );
          const computed = computeRoFinancialSummary({
            lines: linesRes.rows,
            pricingCtx,
            customerTaxExempt: Boolean(custRow.tax_exempt),
            taxExemptCertNo: custRow.tax_exempt_cert_no ? String(custRow.tax_exempt_cert_no) : null,
            authorizedCeilingCents: toBigInt(revision.authorized_ceiling_cents),
            hasActiveAuthorizedRevision: false,
            excludeDeclinedJobIds: declinedJobIds.size > 0 ? declinedJobIds : undefined,
          });
          if (computed.tax_cents > 0) {
            effectiveTaxCents = computed.tax_cents;
            effectiveGrandTotalCents = computed.grand_total_cents;
          }
        }
      }

      return toPortalApprovalDTO({
        shop: {
          ...shop,
          state_reg_label: shop.state_reg_label ?? 'State Reg #',
          phone: shop.phone ?? '',
          address: shop.address ?? '',
          logo_url: buildShopLogoUrl(
            shop.id as string,
            shop.logo_storage_key,
            shop.logo_updated_at,
          ),
        },
        customer: custRow,
        vehicle: vehRes.rows[0] ?? {},
        ro: {
          ...ro,
          promised_at: ro.promised_at ? new Date(ro.promised_at as string).toISOString() : null,
        },
        revision: {
          ...revision,
          parts_subtotal_cents: toSafeNumber(revision.parts_subtotal_cents),
          labor_subtotal_cents: toSafeNumber(revision.labor_subtotal_cents),
          sublet_subtotal_cents: toSafeNumber(revision.sublet_subtotal_cents),
          fees_subtotal_cents: toSafeNumber(revision.fees_subtotal_cents),
          cores_subtotal_cents: toSafeNumber(revision.cores_subtotal_cents),
          discount_cents: toSafeNumber(revision.discount_cents),
          tax_cents: effectiveTaxCents,
          grand_total_cents: effectiveGrandTotalCents,
          created_at: new Date(revision.created_at as string).toISOString(),
        },
        dvi_items: dviItems,
        jobs: jobsRes.rows.map((j) => ({
          ...j,
          line_items: linesByJob.get(j.id as string) ?? [],
        })),
        ...(measurements !== undefined ? { measurements } : {}),
        ...(dtcRows.length > 0 ? { dtcs: dtcRows } : {}),
        expires_at: new Date(tokenRes.rows[0]!.expires_at).toISOString(),
      });
    });

    return reply.send(dto);
  });

  app.post('/v1/portal/:token/authorize', async (request, reply) => {
    const { token } = request.params as { token: string };
    const body = PortalAuthorizeBodySchema.parse(request.body);
    const headerIdem = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) ||
      body.idempotency_key ||
      `portal:${createHash('sha256').update(token).digest('hex').slice(0, 24)}`;

    const resolved = await resolvePortalToken(ctx, token);
    const requestedAuthJobs = body.authorized_job_ids ?? body.approved_job_ids;
    const requestHash = sha256Json({
      revisionId: resolved.ro_revision_id,
      authorizedJobIds: requestedAuthJobs ?? null,
      declinedJobIds: body.declined_job_ids ?? null,
    });

    const out = await runTenantTx(ctx, resolved.shop_id, 'portal_guest', async (client) => {
      // Idempotency check
      const existingIdem = await client.query<{
        request_hash: string;
        response_status: number;
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT request_hash, response_status, response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'PORTAL_AUTH' AND idempotency_key = $2`,
        [resolved.shop_id, idempotencyKey],
      );
      if (existingIdem.rows[0]) {
        return {
          payload: existingIdem.rows[0].response_jsonb,
          replayed: true,
        };
      }

      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        resolved.ro_id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');

      if (ro.is_teardown) {
        AuthorizedTeardownMetaSchema.parse(ro.teardown_meta_jsonb);
      }

      const revRes = await client.query('SELECT * FROM ro_revisions WHERE id = $1 FOR UPDATE', [
        resolved.ro_revision_id,
      ]);
      const rev = revRes.rows[0];
      if (!rev) throw new ApiError(404, 'REVISION_NOT_FOUND', 'Revision not found');

      if (rev.status === 'AUTHORIZED') {
        const existingAuth = await client.query(
          'SELECT * FROM authorization_events WHERE ro_revision_id = $1 ORDER BY authorized_at DESC LIMIT 1',
          [rev.id],
        );
        return {
          payload: {
            authorized: true,
            ro_id: ro.id,
            ro_revision_id: rev.id,
            lane_status: ro.lane_status,
            authorization_event: existingAuth.rows[0] ?? null,
          },
          replayed: true,
        };
      }

      assertTransitionRoRevision(rev.status, 'AUTHORIZED');

      // Supersede any older AUTHORIZED revision
      const priorAuthRevs = await client.query<{ id: string; grand_total_cents: string }>(
        `SELECT id, grand_total_cents FROM ro_revisions
         WHERE ro_id = $1 AND status = 'AUTHORIZED' AND id <> $2`,
        [ro.id, rev.id],
      );
      let previousTotalCents = 0n;
      for (const prev of priorAuthRevs.rows) {
        previousTotalCents = toBigInt(prev.grand_total_cents);
        assertTransitionRoRevision('AUTHORIZED', 'SUPERSEDED');
        await client.query(`UPDATE ro_revisions SET status = 'SUPERSEDED' WHERE id = $1`, [
          prev.id,
        ]);
      }

      const jobsRes = await client.query('SELECT * FROM jobs WHERE ro_id = $1 ORDER BY sort_order ASC', [
        ro.id,
      ]);
      const authSet = requestedAuthJobs ? new Set(requestedAuthJobs) : null;
      const declineSet = new Set(body.declined_job_ids ?? []);

      const declinedIds = new Set<string>();
      const stockTransitionDeltas: RoStockReservationDelta[] = [];
      for (const job of jobsRes.rows) {
        const jobId = job.id as string;
        const wasActive =
          job.approval_status !== 'DECLINED' && job.approval_status !== 'DEFERRED';
        let nextApproval: 'AUTHORIZED' | 'DECLINED';
        if (declineSet.has(jobId)) {
          nextApproval = 'DECLINED';
          declinedIds.add(jobId);
        } else if (authSet && !authSet.has(jobId)) {
          nextApproval = 'DECLINED';
          declinedIds.add(jobId);
        } else {
          nextApproval = 'AUTHORIZED';
        }
        const nextActive = nextApproval !== 'DECLINED';

        await client.query(
          `UPDATE jobs
           SET approval_status = $1,
               authorized_revision_id = CASE WHEN $1 = 'AUTHORIZED' THEN $2 ELSE authorized_revision_id END,
               version = version + 1,
               updated_at = now()
           WHERE id = $3`,
          [nextApproval, rev.id, jobId],
        );
        if (nextApproval === 'AUTHORIZED') {
          await client.query(
            'UPDATE line_items SET is_locked_by_auth = true WHERE job_id = $1',
            [jobId],
          );
        }

        if (wasActive !== nextActive) {
          const trackedRes = await client.query<{
            id: string;
            inventory_item_id: string;
            qty: string;
          }>(
            `SELECT id, inventory_item_id, qty
             FROM line_items
             WHERE job_id = $1 AND line_type = 'PART' AND inventory_item_id IS NOT NULL`,
            [jobId],
          );
          for (const li of trackedRes.rows) {
            const qMicro = qtyToMicro(li.qty);
            if (qMicro <= 0n) continue;
            stockTransitionDeltas.push({
              inventoryItemId: li.inventory_item_id,
              reserveDeltaMicro: nextActive ? qMicro : -qMicro,
              roId: ro.id as string,
              roLineItemId: li.id,
              reason: nextActive
                ? 'Customer portal approved previously declined job'
                : 'Customer declined job via portal',
            });
          }
        }
      }

      if (stockTransitionDeltas.length > 0) {
        await reconcileRoPartStock({
          client,
          shopId: resolved.shop_id,
          userId: null,
          deltas: stockTransitionDeltas,
        });
      }

      const linesRes = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
        [ro.id],
      );
      const pricingCtx = await loadShopPricingContext(client, resolved.shop_id);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        ro.customer_id as string,
        ro.vehicle_id as string,
      );

      const authorizedTotals = computeRoFinancialSummary({
        lines: linesRes.rows,
        pricingCtx,
        customerTaxExempt: custVehPricing.customerTaxExempt,
        taxExemptCertNo: custVehPricing.taxExemptCertNo,
        authorizedCeilingCents: 0n,
        hasActiveAuthorizedRevision: false,
        excludeDeclinedJobIds: declinedIds.size > 0 ? declinedIds : undefined,
      });

      const authorizedTotalCents = BigInt(authorizedTotals.grand_total_cents);
      const deltaCents = authorizedTotalCents - previousTotalCents;

      await client.query(`UPDATE ro_revisions SET status = 'AUTHORIZED' WHERE id = $1`, [rev.id]);

      const oldPartsAckBool =
        typeof body.old_parts_return_ack === 'boolean'
          ? body.old_parts_return_ack
          : body.old_parts_return_ack === 'RETURN_REQUESTED';

      const authInsert = await client.query(
        `INSERT INTO authorization_events (
           shop_id, ro_id, ro_revision_id, channel, authorizer_name, authorizer_contact,
           ip_address, user_agent, signature_svg_or_s3_key, old_parts_return_ack,
           delta_cents, authorized_total_cents, recorded_by_user_id
         ) VALUES ($1, $2, $3, 'PORTAL_ESIGN', $4, $5, $6, $7, $8, $9, $10, $11, NULL)
         RETURNING *`,
        [
          resolved.shop_id,
          ro.id,
          rev.id,
          body.authorizer_name,
          body.authorizer_contact,
          request.ip,
          request.headers['user-agent'] ?? null,
          body.signature_svg,
          oldPartsAckBool,
          deltaCents.toString(),
          authorizedTotalCents.toString(),
        ],
      );

      // Check if unreceived PO lines exist -> WAITING_PARTS vs IN_BAY
      const openPoRes = await client.query<{ cnt: string }>(
        `SELECT count(*) AS cnt FROM purchase_orders
         WHERE ro_id = $1 AND status NOT IN ('RECEIVED', 'BILLED', 'CANCELLED')`,
        [ro.id],
      );
      const hasPendingParts = Number(openPoRes.rows[0]?.cnt ?? '0') > 0;
      const targetLane = hasPendingParts ? 'WAITING_PARTS' : 'IN_BAY';

      let nextLane = ro.lane_status as string;
      if (ro.lane_status === 'AWAITING_AUTH' || ro.lane_status === 'WAITING_PARTS') {
        if (ro.lane_status !== targetLane) {
          assertTransitionRepairOrder(ro.lane_status, targetLane);
          nextLane = targetLane;
        }
      } else if (ro.lane_status === 'INTAKE' || ro.lane_status === 'INSPECTION') {
        assertTransitionRepairOrder(ro.lane_status, 'AWAITING_AUTH');
        assertTransitionRepairOrder('AWAITING_AUTH', targetLane);
        nextLane = targetLane;
      }

      const nextOldPartsPref =
        body.old_parts_return_pref ??
        (typeof body.old_parts_return_ack === 'string'
          ? body.old_parts_return_ack
          : oldPartsAckBool
            ? 'RETURN_REQUESTED'
            : ro.old_parts_return_pref);

      await client.query(
        `UPDATE repair_orders
         SET active_authorized_revision_id = $1,
             promised_ceiling_cents = $2,
             lane_status = $3,
             old_parts_return_pref = $4,
             locked_financial_version = locked_financial_version + 1,
             version = version + 1,
             updated_at = now()
         WHERE id = $5`,
        [
          rev.id,
          authorizedTotalCents.toString(),
          nextLane,
          nextOldPartsPref,
          ro.id,
        ],
      );

      await appendAuditLog(client, {
        shopId: resolved.shop_id,
        actorUserId: null,
        actorRole: 'PORTAL_CUSTOMER',
        entityType: 'ro_revision',
        entityId: rev.id as string,
        action: 'PORTAL_AUTHORIZE',
        after: {
          authorizer_name: body.authorizer_name,
          authorized_total_cents: Number(authorizedTotalCents),
          lane_status: nextLane,
        },
        ipAddress: request.ip,
      });

      const responsePayload = {
        authorized: true,
        ro_id: ro.id,
        ro_revision_id: rev.id,
        lane_status: nextLane,
        authorized_total_cents: Number(authorizedTotalCents),
        promised_at: ro.promised_at ? new Date(ro.promised_at as string).toISOString() : null,
        authorization_event: {
          ...authInsert.rows[0]!,
          delta_cents: toSafeNumber(authInsert.rows[0]!.delta_cents),
          authorized_total_cents: toSafeNumber(authInsert.rows[0]!.authorized_total_cents),
        },
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'PORTAL_AUTH', $2, $3, 200, $4::jsonb)
         ON CONFLICT (shop_id, scope, idempotency_key) DO NOTHING`,
        [resolved.shop_id, idempotencyKey, requestHash, JSON.stringify(responsePayload)],
      );

      return { payload: responsePayload, replayed: false };
    });

    if (!out.replayed) {
      ctx.events.publish(resolved.shop_id, 'portal.customer_authorized', {
        roId: resolved.ro_id,
        revisionId: resolved.ro_revision_id,
      });
    }

    return reply.send({ ...out.payload, idempotent_replay: out.replayed });
  });

  app.post('/v1/portal/:token/checkout', async (request, reply) => {
    const { token } = request.params as { token: string };
    const body = (request.body ?? {}) as {
      idempotency_key?: string;
      amount_cents?: number;
      return_url?: string;
      success_url?: string;
      cancel_url?: string;
    };

    const headerKey = request.headers['idempotency-key'];
    const resolved = await resolvePortalToken(ctx, token);
    const rawIdemKey =
      (typeof headerKey === 'string' && headerKey.trim()) ||
      body.idempotency_key?.trim() ||
      `checkout:${resolved.ro_revision_id}`;
    const idempotencyKey = `portal_checkout:${rawIdemKey}`;
    const requestHash = sha256Json({
      roId: resolved.ro_id,
      revisionId: resolved.ro_revision_id,
      idempotencyKey,
    });

    const out = await runTenantTx(ctx, resolved.shop_id, 'portal_guest', async (client) => {
      const existingIdem = await client.query<{
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'PAYMENT' AND idempotency_key = $2`,
        [resolved.shop_id, idempotencyKey],
      );
      if (existingIdem.rows[0]) {
        return {
          payload: existingIdem.rows[0].response_jsonb,
          replayed: true,
        };
      }

      const shopRes = await client.query<{ name: string }>('SELECT name FROM shops WHERE id = $1', [
        resolved.shop_id,
      ]);
      const roRes = await client.query<{
        id: string;
        ro_number: number;
        customer_id: string;
        vehicle_id: string;
      }>(
        'SELECT id, ro_number, customer_id, vehicle_id FROM repair_orders WHERE id = $1',
        [resolved.ro_id],
      );
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      const invRes = await client.query<{
        id: string;
        invoice_number: number;
        balance_due_cents: string;
        grand_total_cents: string;
        status: string;
      }>(
        `SELECT id, invoice_number, balance_due_cents, grand_total_cents, status
         FROM invoices
         WHERE ro_id = $1 AND status <> 'VOIDED'
         ORDER BY finalized_at DESC
         LIMIT 1`,
        [ro.id],
      );
      const inv = invRes.rows[0] ?? null;

      let amountCents = 0;
      if (inv) {
        amountCents = toSafeNumber(inv.balance_due_cents) || toSafeNumber(inv.grand_total_cents);
      } else {
        const revRes = await client.query<{ grand_total_cents: string }>(
          'SELECT grand_total_cents FROM ro_revisions WHERE id = $1',
          [resolved.ro_revision_id],
        );
        amountCents = toSafeNumber(revRes.rows[0]?.grand_total_cents);
        if (amountCents <= 0) {
          const pricingCtx = await loadShopPricingContext(client, resolved.shop_id);
          const custVehPricing = await loadCustomerAndVehiclePricing(
            client,
            ro.customer_id,
            ro.vehicle_id,
          );
          const linesRes = await client.query<DbLineItemRow>(
            'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
            [ro.id],
          );
          const fs = computeRoFinancialSummary({
            lines: linesRes.rows,
            pricingCtx,
            customerTaxExempt: custVehPricing.customerTaxExempt,
            taxExemptCertNo: custVehPricing.taxExemptCertNo,
            authorizedCeilingCents: 0n,
            hasActiveAuthorizedRevision: false,
          });
          amountCents = fs.grand_total_cents;
        }
      }

      const stripeCreds = await loadDecryptedIntegrationCredentials(
        client,
        ctx,
        resolved.shop_id,
        'stripe',
      );

      const digest = createHash('sha256')
        .update(`${resolved.shop_id}:${ro.id}:${idempotencyKey}`)
        .digest('hex')
        .slice(0, 20);

      const hasStripe = Boolean(stripeCreds?.['secret_key']);
      const sessionId = hasStripe ? `cs_byo_${digest}` : `rcpt_${digest}`;
      const mode = hasStripe ? 'STRIPE_HOSTED' : 'SELF_HOSTED_RECEIPT';
      const status = hasStripe ? 'PENDING' : 'SETTLED';
      const finalAmountCents =
        typeof body.amount_cents === 'number' && Number.isFinite(body.amount_cents) && body.amount_cents > 0
          ? Math.round(body.amount_cents)
          : amountCents;
      const checkoutUrl = hasStripe
        ? `${ctx.config.appOrigin}/portal/${encodeURIComponent(token)}?checkout_session=${sessionId}`
        : `${ctx.config.appOrigin}/portal/${encodeURIComponent(token)}?receipt=${sessionId}`;

      const payload: Record<string, unknown> = {
        checkout_id: sessionId,
        session_id: sessionId,
        mode,
        status,
        amount_cents: finalAmountCents,
        currency: 'usd',
        shop_name: shopRes.rows[0]?.name ?? 'OpenMechanic Shop',
        ro_id: ro.id,
        ro_number: ro.ro_number,
        invoice_id: inv?.id ?? null,
        invoice_number: inv?.invoice_number ?? null,
        publishable_key: hasStripe ? (stripeCreds?.['publishable_key'] ?? null) : null,
        checkout_url: checkoutUrl,
        receipt_number: hasStripe ? null : `RCPT-${ro.ro_number}-${digest.slice(0, 6).toUpperCase()}`,
        created_at: new Date().toISOString(),
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'PAYMENT', $2, $3, 200, $4::jsonb)
         ON CONFLICT (shop_id, scope, idempotency_key) DO NOTHING`,
        [resolved.shop_id, idempotencyKey, requestHash, JSON.stringify(payload)],
      );

      await appendAuditLog(client, {
        shopId: resolved.shop_id,
        actorUserId: null,
        actorRole: 'CUSTOMER_PORTAL',
        entityType: 'portal_checkout',
        entityId: ro.id,
        action: 'PORTAL_CHECKOUT_CREATED',
        after: {
          session_id: sessionId,
          mode,
          amount_cents: amountCents,
          invoice_id: inv?.id ?? null,
        },
        ipAddress: request.ip,
      });

      return { payload, replayed: false };
    });

    return reply.send({ ...out.payload, idempotent_replay: out.replayed });
  });

  app.get('/v1/portal/:token/review-eligibility', async (request, reply) => {
    const { token } = request.params as { token: string };
    const resolved = await resolveReviewToken(ctx, token);

    const payload = await runTenantTx(ctx, resolved.shop_id, 'portal_guest', async (client) => {
      const roRes = await client.query<{
        id: string;
        ro_number: number;
        lane_status: string;
        lead_tech_user_id: string | null;
        year: number | null;
        make: string | null;
        model: string | null;
        tech_display_name: string | null;
      }>(
        `SELECT ro.id, ro.ro_number, ro.lane_status, ro.lead_tech_user_id,
                v.year, v.make, v.model, mp.display_name AS tech_display_name
         FROM repair_orders ro
         JOIN vehicles v ON v.id = ro.vehicle_id
         LEFT JOIN mechanic_profiles mp
           ON mp.shop_id = ro.shop_id AND mp.user_id = ro.lead_tech_user_id AND mp.is_public = true
         WHERE ro.id = $1`,
        [resolved.ro_id],
      );
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'PORTAL_DATA_NOT_FOUND', 'Repair order not found');
      }

      const revRes = await client.query<{
        id: string;
        tech_user_id: string | null;
        tech_display_name: string | null;
        overall_rating: number;
        communication_rating: number;
        transparency_rating: number;
        workmanship_rating: number;
        timeliness_rating: number;
        reviewer_display_name: string;
        vehicle_summary: string;
        service_summary: string | null;
        comment: string | null;
        shop_response_text: string | null;
        shop_responded_at: string | null;
        created_at: string;
      }>(
        `SELECT cr.*, mp.display_name AS tech_display_name
         FROM customer_reviews cr
         LEFT JOIN mechanic_profiles mp
           ON mp.shop_id = cr.shop_id AND mp.user_id = cr.tech_user_id
         WHERE cr.ro_id = $1
         LIMIT 1`,
        [ro.id],
      );
      const existingRow = revRes.rows[0] ?? null;
      const isCompleted = ['READY_PICKUP', 'INVOICED', 'CLOSED'].includes(ro.lane_status);
      const existingReview = existingRow
        ? PublicCustomerReviewDTOSchema.parse({
            id: existingRow.id,
            tech_user_id: existingRow.tech_user_id,
            tech_display_name: existingRow.tech_display_name,
            overall_rating: Number(existingRow.overall_rating),
            communication_rating: Number(existingRow.communication_rating),
            transparency_rating: Number(existingRow.transparency_rating),
            workmanship_rating: Number(existingRow.workmanship_rating),
            timeliness_rating: Number(existingRow.timeliness_rating),
            reviewer_display_name: existingRow.reviewer_display_name,
            vehicle_summary: existingRow.vehicle_summary,
            service_summary: existingRow.service_summary,
            comment: existingRow.comment,
            shop_response_text: existingRow.shop_response_text,
            shop_responded_at: existingRow.shop_responded_at
              ? new Date(existingRow.shop_responded_at).toISOString()
              : null,
            is_verified_ro: true,
            created_at: new Date(existingRow.created_at).toISOString(),
          })
        : null;

      return {
        eligible: isCompleted && !existingReview,
        can_review: isCompleted && !existingReview,
        reason: existingReview
          ? ('ALREADY_REVIEWED' as const)
          : !isCompleted
            ? ('RO_NOT_COMPLETED' as const)
            : null,
        ro_number: ro.ro_number,
        lane_status: ro.lane_status,
        tech_user_id: ro.lead_tech_user_id,
        tech_display_name: ro.tech_display_name,
        vehicle_summary: [ro.year, ro.make, ro.model].filter(Boolean).join(' ') || 'Vehicle',
        existing_review: existingReview,
      };
    });

    return reply.send(payload);
  });

  app.post('/v1/portal/:token/review', async (request, reply) => {
    const { token } = request.params as { token: string };
    const body = CreatePortalReviewBodySchema.parse(request.body ?? {});
    const resolved = await resolveReviewToken(ctx, token);

    const review = await runTenantTx(ctx, resolved.shop_id, 'portal_guest', async (client) => {
      const roRes = await client.query<{
        id: string;
        ro_number: number;
        lane_status: string;
        customer_id: string;
        vehicle_id: string;
        lead_tech_user_id: string | null;
      }>(
        `SELECT id, ro_number, lane_status, customer_id, vehicle_id, lead_tech_user_id
         FROM repair_orders
         WHERE id = $1
         FOR UPDATE`,
        [resolved.ro_id],
      );
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'PORTAL_DATA_NOT_FOUND', 'Repair order not found');
      }
      if (!['READY_PICKUP', 'INVOICED', 'CLOSED'].includes(ro.lane_status)) {
        throw new ApiError(
          422,
          'RO_NOT_COMPLETED',
          'Reviews can only be submitted once service is ready for pickup or invoiced',
        );
      }

      const existingCheck = await client.query<{ id: string }>(
        'SELECT id FROM customer_reviews WHERE ro_id = $1 LIMIT 1',
        [ro.id],
      );
      if (existingCheck.rows[0]) {
        throw new ApiError(
          409,
          'REVIEW_ALREADY_EXISTS',
          'A verified review has already been submitted for this repair order',
        );
      }

      const custRes = await client.query<{
        first_name: string | null;
        last_name: string | null;
        company_name: string | null;
      }>('SELECT first_name, last_name, company_name FROM customers WHERE id = $1', [
        ro.customer_id,
      ]);
      const cust = custRes.rows[0];
      const firstName = cust?.first_name?.trim() || '';
      const lastInitial = cust?.last_name?.trim()?.slice(0, 1) || '';
      const reviewerDisplayName =
        cust?.company_name?.trim() ||
        (firstName ? (lastInitial ? `${firstName} ${lastInitial}.` : firstName) : 'Verified Driver');

      const vehRes = await client.query<{
        year: number | null;
        make: string | null;
        model: string | null;
      }>('SELECT year, make, model FROM vehicles WHERE id = $1', [ro.vehicle_id]);
      const veh = vehRes.rows[0];
      const vehicleSummary =
        [veh?.year, veh?.make, veh?.model].filter(Boolean).join(' ') || 'Vehicle';

      let insertedRow: Record<string, unknown>;
      try {
        const ins = await client.query(
          `INSERT INTO customer_reviews (
             shop_id, ro_id, tech_user_id,
             overall_rating, communication_rating, transparency_rating,
             workmanship_rating, timeliness_rating,
             reviewer_display_name, vehicle_summary, service_summary, comment,
             is_verified_ro, is_published
           ) VALUES (
             $1, $2, $3,
             $4, $5, $6,
             $7, $8,
             $9, $10, $11, $12,
             true, true
           )
           RETURNING *`,
          [
            resolved.shop_id,
            ro.id,
            ro.lead_tech_user_id,
            body.overall_rating,
            body.communication_rating,
            body.transparency_rating,
            body.workmanship_rating,
            body.timeliness_rating,
            reviewerDisplayName,
            vehicleSummary,
            body.service_summary ?? null,
            body.comment ?? null,
          ],
        );
        insertedRow = ins.rows[0]!;
      } catch (err) {
        if ((err as { code?: string })?.code === '23505') {
          throw new ApiError(
            409,
            'REVIEW_ALREADY_EXISTS',
            'A verified review has already been submitted for this repair order',
          );
        }
        throw err;
      }

      const techRes = ro.lead_tech_user_id
        ? await client.query<{ display_name: string }>(
            'SELECT display_name FROM mechanic_profiles WHERE user_id = $1 AND is_public = true LIMIT 1',
            [ro.lead_tech_user_id],
          )
        : null;

      await appendAuditLog(client, {
        shopId: resolved.shop_id,
        actorUserId: null,
        actorRole: 'CUSTOMER_PORTAL',
        entityType: 'customer_review',
        entityId: insertedRow.id as string,
        action: 'CREATE_CUSTOMER_REVIEW',
        after: {
          ro_id: ro.id,
          ro_number: ro.ro_number,
          overall_rating: body.overall_rating,
        },
        ipAddress: request.ip,
      });

      return PublicCustomerReviewDTOSchema.parse({
        id: insertedRow.id,
        tech_user_id: insertedRow.tech_user_id ?? null,
        tech_display_name: techRes?.rows[0]?.display_name ?? null,
        overall_rating: Number(insertedRow.overall_rating),
        communication_rating: Number(insertedRow.communication_rating),
        transparency_rating: Number(insertedRow.transparency_rating),
        workmanship_rating: Number(insertedRow.workmanship_rating),
        timeliness_rating: Number(insertedRow.timeliness_rating),
        reviewer_display_name: insertedRow.reviewer_display_name,
        vehicle_summary: insertedRow.vehicle_summary,
        service_summary: insertedRow.service_summary ?? null,
        comment: insertedRow.comment ?? null,
        shop_response_text: null,
        shop_responded_at: null,
        is_verified_ro: true,
        created_at: new Date(insertedRow.created_at as string).toISOString(),
      });
    });

    return reply.code(201).send({ review });
  });
}
