import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  CreateMarketplaceOrderBodySchema,
  CreatePartInterchangeBodySchema,
  CreateSupplierBranchBodySchema,
  CreateSupplierPartReviewBodySchema,
} from '@openmechanic/contracts';
import {
  calculateMarketplaceFeeCents,
  calculatePartSellPrice,
  calculatePoPartsSubtotalCents,
  computePromisedEtaAt,
  evaluatePoSlaStatus,
  qtyToMicro,
  type PartsMatrixSpec,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { loadShopPricingContext, sha256Json, toBigInt, toSafeNumber } from '../financial-service.js';

function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function computeOfferSellPrice(
  costCents: bigint,
  fallbackListCents: bigint | null,
  partsMatrix: PartsMatrixSpec | null,
): { sellPriceCents: number; matrixTierLabel: string | null } {
  if (costCents > 0n && partsMatrix && partsMatrix.tiers.length > 0) {
    const calc = calculatePartSellPrice(costCents, partsMatrix);
    return {
      sellPriceCents: Number(calc.unitSellCents),
      matrixTierLabel: calc.tierLabel,
    };
  }
  const fallback =
    fallbackListCents !== null && fallbackListCents > 0n ? fallbackListCents : costCents;
  return {
    sellPriceCents: Number(fallback),
    matrixTierLabel: null,
  };
}

const EMPTY_SCORECARD = {
  avg_rating: null,
  review_count: 0,
  on_time_pct: null,
  fitment_accuracy_pct: null,
};

interface VendorScorecardAggregate {
  vendor_id: string;
  avg_rating: number | null;
  review_count: number;
  on_time_pct: number | null;
  fitment_accuracy_pct: number | null;
  comeback_rate_pct: number | null;
}

async function loadVendorScorecardMap(
  client: PoolClient,
  windowDays = 90,
): Promise<Map<string, VendorScorecardAggregate>> {
  const poAgg = await client.query<{
    vendor_id: string;
    delivered_cnt: string;
    on_time_cnt: string;
  }>(
    `SELECT vendor_id,
            count(*) FILTER (WHERE delivered_at IS NOT NULL OR sla_status IN ('ON_TIME', 'LATE', 'MISSED')) AS delivered_cnt,
            count(*) FILTER (WHERE sla_status = 'ON_TIME') AS on_time_cnt
     FROM purchase_orders
     WHERE created_at >= now() - ($1::int * interval '1 day')
       AND status <> 'CANCELLED'
     GROUP BY vendor_id`,
    [windowDays],
  );

  const revAgg = await client.query<{
    vendor_id: string;
    review_cnt: string;
    avg_rating: string | null;
    fitment_ok_cnt: string;
    comeback_cnt: string;
  }>(
    `SELECT vendor_id,
            count(*) AS review_cnt,
            AVG(rating)::numeric(10,2) AS avg_rating,
            count(*) FILTER (WHERE fitment_ok = true) AS fitment_ok_cnt,
            count(*) FILTER (WHERE comeback_flag = true) AS comeback_cnt
     FROM supplier_part_reviews
     WHERE created_at >= now() - ($1::int * interval '1 day')
     GROUP BY vendor_id`,
    [windowDays],
  );

  const map = new Map<string, VendorScorecardAggregate>();
  const ensure = (vendorId: string): VendorScorecardAggregate => {
    let entry = map.get(vendorId);
    if (!entry) {
      entry = {
        vendor_id: vendorId,
        avg_rating: null,
        review_count: 0,
        on_time_pct: null,
        fitment_accuracy_pct: null,
        comeback_rate_pct: null,
      };
      map.set(vendorId, entry);
    }
    return entry;
  };

  for (const row of poAgg.rows) {
    const delivered = Number(row.delivered_cnt);
    const onTime = Number(row.on_time_cnt);
    const entry = ensure(row.vendor_id);
    entry.on_time_pct = delivered > 0 ? Number(((onTime / delivered) * 100).toFixed(1)) : null;
  }

  for (const row of revAgg.rows) {
    const cnt = Number(row.review_cnt);
    const entry = ensure(row.vendor_id);
    entry.review_count = cnt;
    entry.avg_rating = row.avg_rating !== null ? Number(row.avg_rating) : null;
    entry.fitment_accuracy_pct =
      cnt > 0 ? Number(((Number(row.fitment_ok_cnt) / cnt) * 100).toFixed(1)) : null;
    entry.comeback_rate_pct =
      cnt > 0 ? Number(((Number(row.comeback_cnt) / cnt) * 100).toFixed(1)) : null;
  }

  return map;
}

function isCutoffPassedInTimezone(cutoffTimeLocal: string, timezone: string, now: Date): boolean {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = fmt.formatToParts(now);
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '00';
  const currentLocal = `${get('hour')}:${get('minute')}:${get('second')}`;
  const normCutoff = cutoffTimeLocal.length === 5 ? `${cutoffTimeLocal}:00` : cutoffTimeLocal;
  return currentLocal > normCutoff;
}

export function registerMarketplaceRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/marketplace/search', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      q?: string;
      oem_part_number?: string;
      vin?: string;
      year?: string;
      make?: string;
      model?: string;
      brand_tier?: string;
      vendor_id?: string;
      max_radius_miles?: string;
      shop_lat?: string;
      shop_lng?: string;
      in_stock_only?: string;
      limit?: string;
    };

    const rawQuery = (query.q ?? query.oem_part_number ?? '').trim();
    const normCode = normalizeCode(query.oem_part_number ?? rawQuery);
    const maxRadiusMiles = Math.min(
      500,
      Math.max(1, Number.parseFloat(query.max_radius_miles ?? '50') || 50),
    );
    const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit ?? '40', 10) || 40));
    const yearFilter = query.year ? Number.parseInt(query.year, 10) : null;
    const makeFilter = query.make?.trim().toLowerCase() || null;
    const modelFilter = query.model?.trim().toLowerCase() || null;
    const brandTierFilter = query.brand_tier?.trim().toUpperCase() || null;
    const vendorFilter = query.vendor_id?.trim() || null;
    const inStockOnly = query.in_stock_only === 'true';

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const shopRes = await client.query<{
        latitude: number | null;
        longitude: number | null;
      }>('SELECT latitude, longitude FROM shops WHERE id = $1', [session.shopId]);
      const shopCoords = shopRes.rows[0] ?? { latitude: null, longitude: null };

      const lat0 =
        query.shop_lat !== undefined && Number.isFinite(Number(query.shop_lat))
          ? Number(query.shop_lat)
          : shopCoords.latitude;
      const lng0 =
        query.shop_lng !== undefined && Number.isFinite(Number(query.shop_lng))
          ? Number(query.shop_lng)
          : shopCoords.longitude;
      const hasAnchor = lat0 !== null && lng0 !== null;

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const scorecards = await loadVendorScorecardMap(client, 90);
      const now = new Date();

      const cosLat = hasAnchor ? Math.max(0.1, Math.cos((lat0 * Math.PI) / 180)) : 1;
      const deltaLat = maxRadiusMiles / 69.0;
      const deltaLng = maxRadiusMiles / (69.0 * cosLat);

      const likeText = `%${rawQuery}%`;
      const likeNorm = `%${normCode}%`;
      const prefixNorm = `${normCode}%`;

      // 1. Interchange matches joined with vendor_catalog_items + vendors + supplier_branches
      const icParams: unknown[] = [
        normCode,
        prefixNorm,
        likeNorm,
        rawQuery,
        likeText,
        hasAnchor ? lat0 : null,
        hasAnchor ? lng0 : null,
        hasAnchor ? lat0 - deltaLat : null,
        hasAnchor ? lat0 + deltaLat : null,
        hasAnchor ? lng0 - deltaLng : null,
        hasAnchor ? lng0 + deltaLng : null,
        maxRadiusMiles,
      ];
      const icExtra: string[] = [];
      if (brandTierFilter) {
        icParams.push(brandTierFilter);
        icExtra.push(`AND pic.brand_tier = $${icParams.length}`);
      }
      if (vendorFilter) {
        icParams.push(vendorFilter);
        icExtra.push(`AND vci.vendor_id = $${icParams.length}`);
      }
      if (inStockOnly) {
        icExtra.push(`AND COALESCE(vci.in_stock_qty, 0) > 0`);
      }
      if (yearFilter && Number.isFinite(yearFilter)) {
        icParams.push(yearFilter);
        icExtra.push(
          `AND (pic.year_from IS NULL OR pic.year_from <= $${icParams.length}) AND (pic.year_to IS NULL OR pic.year_to >= $${icParams.length})`,
        );
      }
      if (makeFilter) {
        icParams.push(makeFilter);
        icExtra.push(`AND (pic.make_norm IS NULL OR lower(pic.make_norm) = $${icParams.length})`);
      }
      if (modelFilter) {
        icParams.push(modelFilter);
        icExtra.push(`AND (pic.model_norm IS NULL OR lower(pic.model_norm) = $${icParams.length})`);
      }
      icParams.push(limit);

      const icRes = await client.query<{
        interchange_id: string;
        oem_part_number: string;
        interchange_sku: string;
        ic_brand: string | null;
        brand_tier: 'OEM' | 'OE_EQUIVALENT' | 'PREMIUM' | 'ECONOMY';
        source_type: string;
        confidence_score: number;
        catalog_id: string | null;
        vendor_id: string | null;
        vendor_name: string | null;
        sku: string | null;
        part_number: string | null;
        description: string | null;
        vci_brand: string | null;
        unit_cost_cents: string | null;
        core_cents: string | null;
        list_price_cents: string | null;
        pack_qty: number | null;
        in_stock_qty: number | null;
        supplier_branch_id: string | null;
        branch_code: string | null;
        branch_name: string | null;
        delivery_radius_miles: number | null;
        hotshot_eta_minutes: number | null;
        cutoff_time_local: string | null;
        timezone: string | null;
        supports_hotshot: boolean | null;
        supports_will_call: boolean | null;
        marketplace_commission_bps: number | null;
        distance_miles: number | null;
      }>(
        `SELECT pic.id AS interchange_id, pic.oem_part_number, pic.interchange_sku,
                pic.brand AS ic_brand, pic.brand_tier, pic.source_type, pic.confidence_score,
                vci.id AS catalog_id, vci.vendor_id, v.name AS vendor_name,
                vci.sku, vci.part_number, vci.description, vci.brand AS vci_brand,
                vci.unit_cost_cents, vci.core_cents, vci.list_price_cents, vci.pack_qty, vci.in_stock_qty,
                sb.id AS supplier_branch_id, sb.branch_code, sb.branch_name,
                sb.delivery_radius_miles, sb.hotshot_eta_minutes, sb.cutoff_time_local::text AS cutoff_time_local,
                sb.timezone, sb.supports_hotshot, sb.supports_will_call, sb.marketplace_commission_bps,
                CASE
                  WHEN $6::double precision IS NOT NULL AND sb.latitude IS NOT NULL AND sb.longitude IS NOT NULL THEN
                    3958.7613 * acos(LEAST(1.0, GREATEST(-1.0,
                      cos(radians($6)) * cos(radians(sb.latitude)) * cos(radians(sb.longitude) - radians($7))
                      + sin(radians($6)) * sin(radians(sb.latitude))
                    )))
                  ELSE NULL
                END AS distance_miles
         FROM part_interchange_codes pic
         LEFT JOIN vendor_catalog_items vci ON vci.id = pic.vendor_catalog_item_id
         LEFT JOIN vendors v ON v.id = vci.vendor_id
         LEFT JOIN supplier_branches sb ON sb.id = vci.supplier_branch_id
         WHERE (
           $1 = ''
           OR pic.oem_part_norm = $1
           OR pic.interchange_sku_norm = $1
           OR pic.oem_part_norm LIKE $2
           OR pic.interchange_sku_norm LIKE $2
           OR (length($1) >= 3 AND (pic.oem_part_norm LIKE $3 OR pic.interchange_sku_norm LIKE $3))
           OR ($4 <> '' AND (COALESCE(vci.description, '') ILIKE $5 OR COALESCE(pic.brand, '') ILIKE $5))
         )
         AND (
           $6::double precision IS NULL
           OR sb.id IS NULL
           OR sb.latitude IS NULL
           OR (
             sb.latitude BETWEEN $8 AND $9
             AND sb.longitude BETWEEN $10 AND $11
             AND (
               3958.7613 * acos(LEAST(1.0, GREATEST(-1.0,
                 cos(radians($6)) * cos(radians(sb.latitude)) * cos(radians(sb.longitude) - radians($7))
                 + sin(radians($6)) * sin(radians(sb.latitude))
               )))
             ) <= LEAST($12::double precision, sb.delivery_radius_miles::double precision)
           )
         )
         ${icExtra.join('\n')}
         ORDER BY distance_miles ASC NULLS LAST, pic.confidence_score DESC, vci.unit_cost_cents ASC NULLS LAST
         LIMIT $${icParams.length}`,
        icParams,
      );

      const offers: Array<Record<string, unknown>> = [];
      const seenCatalogIds = new Set<string>();

      for (const row of icRes.rows) {
        if (row.catalog_id) seenCatalogIds.add(row.catalog_id);
        const costCents = BigInt(row.unit_cost_cents ?? '0');
        const listCents = row.list_price_cents !== null ? BigInt(row.list_price_cents) : null;
        const { sellPriceCents, matrixTierLabel } = computeOfferSellPrice(
          costCents,
          listCents,
          pricingCtx.defaultPartsMatrix,
        );
        const commissionBps = row.marketplace_commission_bps ?? 0;
        const estFeeCents = calculateMarketplaceFeeCents({
          partsSubtotalCents: costCents,
          commissionBps,
        });
        const eta =
          row.supplier_branch_id && row.cutoff_time_local && row.timezone && row.hotshot_eta_minutes
            ? computePromisedEtaAt({
                orderedAt: now,
                cutoffTimeLocal: row.cutoff_time_local,
                timezone: row.timezone,
                hotshotEtaMinutes: row.hotshot_eta_minutes,
              }).toISOString()
            : null;
        const cutoffPassed =
          row.cutoff_time_local && row.timezone
            ? isCutoffPassedInTimezone(row.cutoff_time_local, row.timezone, now)
            : false;

        offers.push({
          id: row.catalog_id ?? row.interchange_id,
          interchange_id: row.interchange_id,
          source: 'INTERCHANGE_MATCH',
          vendor_id: row.vendor_id,
          vendor_name: row.vendor_name ?? 'Verified Supplier',
          supplier_branch_id: row.supplier_branch_id,
          branch_name: row.branch_name,
          branch_code: row.branch_code,
          distance_miles:
            row.distance_miles !== null ? Number(Number(row.distance_miles).toFixed(1)) : null,
          delivery_radius_miles: row.delivery_radius_miles,
          hotshot_eta_minutes: row.hotshot_eta_minutes,
          cutoff_time_local: row.cutoff_time_local,
          promised_eta_at: eta,
          cutoff_passed: cutoffPassed,
          delivery_method: row.supports_hotshot === false ? 'WILL_CALL' : 'HOTSHOT_VAN',
          sku: row.sku ?? row.interchange_sku,
          part_number: row.part_number ?? row.interchange_sku,
          oem_part_number: row.oem_part_number,
          brand: row.vci_brand ?? row.ic_brand,
          brand_tier: row.brand_tier,
          description: row.description ?? `${row.ic_brand ?? ''} ${row.interchange_sku}`.trim(),
          unit_cost_cents: Number(costCents),
          core_cents: toSafeNumber(row.core_cents),
          list_price_cents: listCents !== null ? Number(listCents) : null,
          sell_price_cents: sellPriceCents,
          matrix_retail_cents: sellPriceCents,
          matrix_tier_label: matrixTierLabel,
          in_stock_qty: row.in_stock_qty,
          pack_qty: row.pack_qty ?? 1,
          marketplace_commission_bps: commissionBps,
          estimated_marketplace_fee_cents: Number(estFeeCents),
          source_type: row.source_type,
          scorecard: row.vendor_id
            ? (scorecards.get(row.vendor_id) ?? EMPTY_SCORECARD)
            : EMPTY_SCORECARD,
        });
      }

      // 2. Direct vendor_catalog_items search (if brand_tier is null)
      if (!brandTierFilter) {
        const vciParams: unknown[] = [
          rawQuery,
          likeText,
          hasAnchor ? lat0 : null,
          hasAnchor ? lng0 : null,
          hasAnchor ? lat0 - deltaLat : null,
          hasAnchor ? lat0 + deltaLat : null,
          hasAnchor ? lng0 - deltaLng : null,
          hasAnchor ? lng0 + deltaLng : null,
          maxRadiusMiles,
        ];
        const vciExtra: string[] = [];
        if (vendorFilter) {
          vciParams.push(vendorFilter);
          vciExtra.push(`AND vci.vendor_id = $${vciParams.length}`);
        }
        if (inStockOnly) {
          vciExtra.push(`AND COALESCE(vci.in_stock_qty, 0) > 0`);
        }
        vciParams.push(limit);

        const vciRes = await client.query<{
          id: string;
          vendor_id: string;
          vendor_name: string;
          sku: string;
          part_number: string | null;
          description: string;
          brand: string | null;
          unit_cost_cents: string;
          core_cents: string;
          list_price_cents: string | null;
          pack_qty: number;
          in_stock_qty: number | null;
          supplier_branch_id: string | null;
          branch_code: string | null;
          branch_name: string | null;
          delivery_radius_miles: number | null;
          hotshot_eta_minutes: number | null;
          cutoff_time_local: string | null;
          timezone: string | null;
          supports_hotshot: boolean | null;
          marketplace_commission_bps: number | null;
          distance_miles: number | null;
        }>(
          `SELECT vci.id, vci.vendor_id, v.name AS vendor_name, vci.sku, vci.part_number,
                  vci.description, vci.brand, vci.unit_cost_cents, vci.core_cents,
                  vci.list_price_cents, vci.pack_qty, vci.in_stock_qty,
                  sb.id AS supplier_branch_id, sb.branch_code, sb.branch_name,
                  sb.delivery_radius_miles, sb.hotshot_eta_minutes, sb.cutoff_time_local::text AS cutoff_time_local,
                  sb.timezone, sb.supports_hotshot, sb.marketplace_commission_bps,
                  CASE
                    WHEN $3::double precision IS NOT NULL AND sb.latitude IS NOT NULL AND sb.longitude IS NOT NULL THEN
                      3958.7613 * acos(LEAST(1.0, GREATEST(-1.0,
                        cos(radians($3)) * cos(radians(sb.latitude)) * cos(radians(sb.longitude) - radians($4))
                        + sin(radians($3)) * sin(radians(sb.latitude))
                      )))
                    ELSE NULL
                  END AS distance_miles
           FROM vendor_catalog_items vci
           JOIN vendors v ON v.id = vci.vendor_id
           LEFT JOIN supplier_branches sb ON sb.id = vci.supplier_branch_id
           WHERE ($1 = '' OR vci.sku ILIKE $2 OR COALESCE(vci.part_number, '') ILIKE $2 OR vci.description ILIKE $2 OR COALESCE(vci.brand, '') ILIKE $2)
             AND (
               $3::double precision IS NULL
               OR sb.id IS NULL
               OR sb.latitude IS NULL
               OR (
                 sb.latitude BETWEEN $5 AND $6
                 AND sb.longitude BETWEEN $7 AND $8
                 AND (
                   3958.7613 * acos(LEAST(1.0, GREATEST(-1.0,
                     cos(radians($3)) * cos(radians(sb.latitude)) * cos(radians(sb.longitude) - radians($4))
                     + sin(radians($3)) * sin(radians(sb.latitude))
                   )))
                 ) <= LEAST($9::double precision, sb.delivery_radius_miles::double precision)
               )
             )
             ${vciExtra.join('\n')}
           ORDER BY distance_miles ASC NULLS LAST, vci.sku ASC
           LIMIT $${vciParams.length}`,
          vciParams,
        );

        for (const vc of vciRes.rows) {
          if (seenCatalogIds.has(vc.id)) continue;
          const costCents = BigInt(vc.unit_cost_cents ?? '0');
          const listCents = vc.list_price_cents !== null ? BigInt(vc.list_price_cents) : null;
          const { sellPriceCents, matrixTierLabel } = computeOfferSellPrice(
            costCents,
            listCents,
            pricingCtx.defaultPartsMatrix,
          );
          const commissionBps = vc.marketplace_commission_bps ?? 0;
          const estFeeCents = calculateMarketplaceFeeCents({
            partsSubtotalCents: costCents,
            commissionBps,
          });
          const eta =
            vc.supplier_branch_id && vc.cutoff_time_local && vc.timezone && vc.hotshot_eta_minutes
              ? computePromisedEtaAt({
                  orderedAt: now,
                  cutoffTimeLocal: vc.cutoff_time_local,
                  timezone: vc.timezone,
                  hotshotEtaMinutes: vc.hotshot_eta_minutes,
                }).toISOString()
              : null;

          offers.push({
            id: vc.id,
            source: 'MARKETPLACE_CATALOG',
            vendor_id: vc.vendor_id,
            vendor_name: vc.vendor_name,
            supplier_branch_id: vc.supplier_branch_id,
            branch_name: vc.branch_name,
            branch_code: vc.branch_code,
            distance_miles:
              vc.distance_miles !== null ? Number(Number(vc.distance_miles).toFixed(1)) : null,
            delivery_radius_miles: vc.delivery_radius_miles,
            hotshot_eta_minutes: vc.hotshot_eta_minutes,
            cutoff_time_local: vc.cutoff_time_local,
            promised_eta_at: eta,
            cutoff_passed:
              vc.cutoff_time_local && vc.timezone
                ? isCutoffPassedInTimezone(vc.cutoff_time_local, vc.timezone, now)
                : false,
            delivery_method: vc.supports_hotshot === false ? 'WILL_CALL' : 'HOTSHOT_VAN',
            sku: vc.sku,
            part_number: vc.part_number,
            oem_part_number: null,
            brand: vc.brand,
            brand_tier: null,
            description: vc.description,
            unit_cost_cents: Number(costCents),
            core_cents: toSafeNumber(vc.core_cents),
            list_price_cents: listCents !== null ? Number(listCents) : null,
            sell_price_cents: sellPriceCents,
            matrix_retail_cents: sellPriceCents,
            matrix_tier_label: matrixTierLabel,
            in_stock_qty: vc.in_stock_qty,
            pack_qty: vc.pack_qty,
            marketplace_commission_bps: commissionBps,
            estimated_marketplace_fee_cents: Number(estFeeCents),
            source_type: 'SUPPLIER_FEED',
            scorecard: scorecards.get(vc.vendor_id) ?? EMPTY_SCORECARD,
          });
        }
      }

      // 3. Shop On-Hand Inventory
      if (!brandTierFilter && !vendorFilter) {
        const invRes = await client.query<{
          id: string;
          sku: string;
          brand: string | null;
          description: string;
          qty_on_hand: string;
          avg_cost_cents: string;
          default_retail_cents: string;
          default_core_cents: string;
        }>(
          `SELECT id, sku, brand, description, qty_on_hand, avg_cost_cents,
                  default_retail_cents, default_core_cents
           FROM inventory_items
           WHERE ($1 = '' OR sku ILIKE $2 OR description ILIKE $2 OR COALESCE(brand, '') ILIKE $2)
             AND ($3::boolean = false OR qty_on_hand > 0)
           ORDER BY sku ASC
           LIMIT $4`,
          [rawQuery, likeText, inStockOnly, Math.min(20, limit)],
        );

        for (const inv of invRes.rows) {
          const costCents = BigInt(inv.avg_cost_cents ?? '0');
          const listCents = BigInt(inv.default_retail_cents ?? '0');
          const { sellPriceCents, matrixTierLabel } = computeOfferSellPrice(
            costCents,
            listCents,
            pricingCtx.defaultPartsMatrix,
          );
          offers.push({
            id: inv.id,
            source: 'INVENTORY',
            vendor_id: null,
            vendor_name: 'Shop On-Hand Inventory',
            supplier_branch_id: null,
            branch_name: 'In-Shop Stock',
            branch_code: 'LOCAL',
            distance_miles: 0,
            delivery_radius_miles: null,
            hotshot_eta_minutes: 0,
            cutoff_time_local: null,
            promised_eta_at: now.toISOString(),
            cutoff_passed: false,
            delivery_method: 'WILL_CALL',
            sku: inv.sku,
            part_number: inv.sku,
            oem_part_number: null,
            brand: inv.brand,
            brand_tier: null,
            description: inv.description,
            unit_cost_cents: Number(costCents),
            core_cents: toSafeNumber(inv.default_core_cents),
            list_price_cents: Number(listCents),
            sell_price_cents: sellPriceCents,
            matrix_retail_cents: sellPriceCents,
            matrix_tier_label: matrixTierLabel,
            in_stock_qty: Math.floor(Number(inv.qty_on_hand)),
            pack_qty: 1,
            marketplace_commission_bps: 0,
            estimated_marketplace_fee_cents: 0,
            source_type: 'SHOP_STOCK',
            scorecard: EMPTY_SCORECARD,
          });
        }
      }

      return {
        query: rawQuery,
        normalized_code: normCode,
        shop_coordinates: { latitude: lat0 ?? null, longitude: lng0 ?? null },
        items: offers.slice(0, limit),
      };
    });

    return reply.send(data);
  });

  app.get('/v1/marketplace/branches', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const branches = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `SELECT sb.*, v.name AS vendor_name
         FROM supplier_branches sb
         JOIN vendors v ON v.id = sb.vendor_id
         ORDER BY sb.branch_name ASC`,
      );
      return res.rows;
    });

    return reply.send({ branches });
  });

  app.post('/v1/marketplace/branches', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.inventory_manage');
    const body = CreateSupplierBranchBodySchema.parse(request.body ?? {});

    const branch = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const vendRes = await client.query<{ id: string }>(
        'SELECT id FROM vendors WHERE id = $1',
        [body.vendor_id],
      );
      if (!vendRes.rows[0]) {
        throw new ApiError(404, 'VENDOR_NOT_FOUND', 'Vendor not found');
      }

      const ins = await client.query(
        `INSERT INTO supplier_branches (
           shop_id, vendor_id, branch_code, branch_name, address, city, state_code,
           postal_code, phone, latitude, longitude, delivery_radius_miles,
           hotshot_eta_minutes, cutoff_time_local, timezone, supports_hotshot,
           supports_will_call, marketplace_commission_bps
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12,
           $13, $14::time, $15, $16,
           $17, $18
         )
         ON CONFLICT (shop_id, vendor_id, branch_code) DO UPDATE SET
           branch_name = EXCLUDED.branch_name,
           address = EXCLUDED.address,
           city = EXCLUDED.city,
           state_code = EXCLUDED.state_code,
           postal_code = EXCLUDED.postal_code,
           phone = EXCLUDED.phone,
           latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude,
           delivery_radius_miles = EXCLUDED.delivery_radius_miles,
           hotshot_eta_minutes = EXCLUDED.hotshot_eta_minutes,
           cutoff_time_local = EXCLUDED.cutoff_time_local,
           timezone = EXCLUDED.timezone,
           supports_hotshot = EXCLUDED.supports_hotshot,
           supports_will_call = EXCLUDED.supports_will_call,
           marketplace_commission_bps = EXCLUDED.marketplace_commission_bps,
           updated_at = now()
         RETURNING *`,
        [
          session.shopId,
          body.vendor_id,
          body.branch_code,
          body.branch_name,
          body.address ?? null,
          body.city ?? null,
          body.state_code ?? null,
          body.postal_code ?? null,
          body.phone ?? null,
          body.latitude ?? null,
          body.longitude ?? null,
          body.delivery_radius_miles,
          body.hotshot_eta_minutes,
          body.cutoff_time_local,
          body.timezone,
          body.supports_hotshot,
          body.supports_will_call,
          body.marketplace_commission_bps,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'supplier_branch',
        entityId: ins.rows[0]!.id as string,
        action: 'UPSERT_SUPPLIER_BRANCH',
        after: {
          vendor_id: body.vendor_id,
          branch_code: body.branch_code,
          marketplace_commission_bps: body.marketplace_commission_bps,
        },
        ipAddress: request.ip,
      });

      return ins.rows[0]!;
    });

    return reply.code(201).send({ branch });
  });

  app.post('/v1/marketplace/interchange', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.inventory_manage');
    const body = CreatePartInterchangeBodySchema.parse(request.body ?? {});

    const interchange = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      if (body.vendor_catalog_item_id) {
        const vciRes = await client.query<{ id: string }>(
          'SELECT id FROM vendor_catalog_items WHERE id = $1',
          [body.vendor_catalog_item_id],
        );
        if (!vciRes.rows[0]) {
          throw new ApiError(404, 'CATALOG_ITEM_NOT_FOUND', 'Vendor catalog item not found');
        }
      }

      const ins = await client.query(
        `INSERT INTO part_interchange_codes (
           shop_id, vendor_catalog_item_id, oem_part_number, interchange_sku,
           brand, brand_tier, year_from, year_to, make_norm, model_norm,
           engine_spec, source_type, confidence_score
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (
           shop_id,
           oem_part_norm,
           interchange_sku_norm,
           brand_tier,
           COALESCE(vendor_catalog_item_id, '00000000-0000-0000-0000-000000000000'::uuid)
         ) DO UPDATE SET
           brand = COALESCE(EXCLUDED.brand, part_interchange_codes.brand),
           confidence_score = EXCLUDED.confidence_score
         RETURNING *`,
        [
          session.shopId,
          body.vendor_catalog_item_id ?? null,
          body.oem_part_number,
          body.interchange_sku,
          body.brand ?? null,
          body.brand_tier,
          body.year_from ?? null,
          body.year_to ?? null,
          body.make_norm?.toLowerCase() ?? null,
          body.model_norm?.toLowerCase() ?? null,
          body.engine_spec ?? null,
          body.source_type,
          body.confidence_score,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'part_interchange',
        entityId: ins.rows[0]!.id as string,
        action: 'CREATE_PART_INTERCHANGE',
        after: {
          oem_part_number: body.oem_part_number,
          interchange_sku: body.interchange_sku,
          brand_tier: body.brand_tier,
        },
        ipAddress: request.ip,
      });

      return ins.rows[0]!;
    });

    return reply.code(201).send({ interchange });
  });

  app.post('/v1/marketplace/orders', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.po_order_receive');
    const body = CreateMarketplaceOrderBodySchema.parse(request.body ?? {});

    const headerKey = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerKey === 'string' && headerKey.trim()) || body.idempotency_key?.trim() || '';
    if (!idempotencyKey) {
      throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    }

    const requestHash = sha256Json(body);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      // Serialize concurrent retries with the same shop + idempotency key
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('mkt:' || $1 || ':' || $2))`,
        [session.shopId, idempotencyKey],
      );

      const existingIdem = await client.query<{
        request_hash: string;
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT request_hash, response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'MARKETPLACE_ORDER' AND idempotency_key = $2`,
        [session.shopId, idempotencyKey],
      );
      if (existingIdem.rows[0]) {
        if (existingIdem.rows[0].request_hash !== requestHash) {
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key already used with a different marketplace order payload',
          );
        }
        return {
          payload: existingIdem.rows[0].response_jsonb,
          replayed: true,
        };
      }

      const vendorRes = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM vendors WHERE id = $1',
        [body.vendor_id],
      );
      const vendor = vendorRes.rows[0];
      if (!vendor) {
        throw new ApiError(404, 'VENDOR_NOT_FOUND', 'Vendor not found');
      }

      let branch: {
        id: string;
        vendor_id: string;
        branch_name: string;
        hotshot_eta_minutes: number;
        cutoff_time_local: string;
        timezone: string;
        marketplace_commission_bps: number;
      } | null = null;

      if (body.supplier_branch_id) {
        const bRes = await client.query<{
          id: string;
          vendor_id: string;
          branch_name: string;
          hotshot_eta_minutes: number;
          cutoff_time_local: string;
          timezone: string;
          marketplace_commission_bps: number;
        }>(
          `SELECT id, vendor_id, branch_name, hotshot_eta_minutes,
                  cutoff_time_local::text AS cutoff_time_local, timezone, marketplace_commission_bps
           FROM supplier_branches WHERE id = $1`,
          [body.supplier_branch_id],
        );
        branch = bRes.rows[0] ?? null;
        if (!branch) {
          throw new ApiError(404, 'SUPPLIER_BRANCH_NOT_FOUND', 'Supplier branch not found');
        }
        if (branch.vendor_id !== body.vendor_id) {
          throw new ApiError(
            400,
            'BRANCH_VENDOR_MISMATCH',
            'Selected supplier_branch_id does not belong to vendor_id',
          );
        }
      }

      if (body.ro_id) {
        const roRes = await client.query<{ id: string }>(
          'SELECT id FROM repair_orders WHERE id = $1',
          [body.ro_id],
        );
        if (!roRes.rows[0]) {
          throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
        }
      }

      const now = new Date();
      const commissionBps = branch ? branch.marketplace_commission_bps : 0;
      const partsSubtotalCents = calculatePoPartsSubtotalCents(
        body.lines.map((l) => ({
          qtyMicro: qtyToMicro(l.qty_ordered),
          unitCostCents: BigInt(l.unit_cost_cents),
        })),
      );
      const estimatedFeeCents = calculateMarketplaceFeeCents({
        partsSubtotalCents,
        commissionBps,
      });

      const promisedEtaAt = body.expected_at
        ? new Date(body.expected_at)
        : branch
          ? computePromisedEtaAt({
              orderedAt: now,
              cutoffTimeLocal: branch.cutoff_time_local,
              timezone: branch.timezone,
              hotshotEtaMinutes: branch.hotshot_eta_minutes,
            })
          : null;

      const poNumber = `MKT-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 6).toUpperCase()}`;
      const status = body.auto_submit ? 'SUBMITTED' : 'DRAFT';
      const vendorOrderId = body.auto_submit ? poNumber : null;

      const poRes = await client.query(
        `INSERT INTO purchase_orders (
           shop_id, vendor_id, supplier_branch_id, ro_id, po_number, idempotency_key,
           status, vendor_order_id, ordered_at, expected_at, promised_eta_at,
           delivery_method, sla_status, marketplace_commission_bps, estimated_marketplace_fee_cents,
           po_source
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9::timestamptz, $10::timestamptz, $10::timestamptz,
           $11, 'PENDING', $12, $13,
           $14
         )
         RETURNING *`,
        [
          session.shopId,
          body.vendor_id,
          body.supplier_branch_id ?? null,
          body.ro_id ?? null,
          poNumber,
          `marketplace:${idempotencyKey}`,
          status,
          vendorOrderId,
          body.auto_submit ? now.toISOString() : null,
          promisedEtaAt ? promisedEtaAt.toISOString() : null,
          body.delivery_method,
          commissionBps,
          estimatedFeeCents.toString(),
          body.po_source,
        ],
      );
      const po = poRes.rows[0]!;

      const insertedLines: Array<Record<string, unknown>> = [];
      for (const line of body.lines) {
        const lineRes = await client.query(
          `INSERT INTO po_lines (
             shop_id, po_id, ro_line_item_id, sku, brand, description,
             qty_ordered, unit_cost_cents, core_cost_cents, status, bin_location
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'OPEN', $10)
           RETURNING *`,
          [
            session.shopId,
            po.id,
            line.ro_line_item_id ?? null,
            line.sku,
            line.brand ?? null,
            line.description,
            line.qty_ordered.toFixed(4),
            line.unit_cost_cents,
            line.core_cost_cents ?? 0,
            line.bin_location ?? null,
          ],
        );
        const insertedLine = lineRes.rows[0]!;
        if (line.ro_line_item_id) {
          await client.query(
            'UPDATE line_items SET po_line_id = $1 WHERE id = $2',
            [insertedLine.id, line.ro_line_item_id],
          );
        }
        insertedLines.push({
          ...insertedLine,
          qty_ordered: Number(insertedLine.qty_ordered),
          qty_received: Number(insertedLine.qty_received),
          qty_returned: Number(insertedLine.qty_returned),
          unit_cost_cents: toSafeNumber(insertedLine.unit_cost_cents),
          core_cost_cents: toSafeNumber(insertedLine.core_cost_cents),
        });
      }

      const slaEval = evaluatePoSlaStatus({
        status: po.status as string,
        promisedEtaAt,
        deliveredAt: null,
        hasBackorderedLine: false,
        now,
      });

      const responsePayload: Record<string, unknown> = {
        purchase_order: {
          ...po,
          vendor_name: vendor.name,
          branch_name: branch?.branch_name ?? null,
          estimated_marketplace_fee_cents: toSafeNumber(po.estimated_marketplace_fee_cents),
          effective_sla_status: slaEval.effective,
          late_minutes: slaEval.lateMinutes,
          lines: insertedLines,
        },
        lines: insertedLines,
        commission_summary: {
          parts_subtotal_cents: Number(partsSubtotalCents),
          marketplace_commission_bps: commissionBps,
          estimated_marketplace_fee_cents: Number(estimatedFeeCents),
        },
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'MARKETPLACE_ORDER', $2, $3, 201, $4::jsonb)`,
        [session.shopId, idempotencyKey, requestHash, JSON.stringify(responsePayload)],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'purchase_order',
        entityId: po.id as string,
        action: 'CREATE_MARKETPLACE_ORDER',
        after: {
          po_number: poNumber,
          vendor_id: body.vendor_id,
          supplier_branch_id: body.supplier_branch_id ?? null,
          parts_subtotal_cents: Number(partsSubtotalCents),
          marketplace_commission_bps: commissionBps,
          estimated_marketplace_fee_cents: Number(estimatedFeeCents),
        },
        ipAddress: request.ip,
      });

      return { payload: responsePayload, replayed: false };
    });

    if (!out.replayed) {
      const poObj = out.payload['purchase_order'] as { id: string; ro_id?: string | null };
      ctx.events.publish(session.shopId, 'po.submitted', {
        poId: poObj.id,
        roId: poObj.ro_id ?? null,
      });
    }

    return reply
      .code(out.replayed ? 200 : 201)
      .send({ ...out.payload, idempotent_replay: out.replayed });
  });

  app.get('/v1/marketplace/suppliers/scorecards', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { window_days?: string; vendor_id?: string };
    const windowDays = Math.min(
      365,
      Math.max(7, Number.parseInt(query.window_days ?? '90', 10) || 90),
    );

    const scorecards = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const vendorParams: unknown[] = [];
      let vendorWhere = '';
      if (query.vendor_id) {
        vendorParams.push(query.vendor_id);
        vendorWhere = 'WHERE id = $1';
      }

      const vendorsRes = await client.query<{ id: string; name: string; account_number: string | null }>(
        `SELECT id, name, account_number FROM vendors ${vendorWhere} ORDER BY name ASC`,
        vendorParams,
      );

      const branchesRes = await client.query<{
        id: string;
        vendor_id: string;
        branch_code: string;
        branch_name: string;
        city: string | null;
        state_code: string | null;
        delivery_radius_miles: number;
        hotshot_eta_minutes: number;
        cutoff_time_local: string;
        marketplace_commission_bps: number;
      }>(
        `SELECT id, vendor_id, branch_code, branch_name, city, state_code,
                delivery_radius_miles, hotshot_eta_minutes, cutoff_time_local::text AS cutoff_time_local,
                marketplace_commission_bps
         FROM supplier_branches
         ORDER BY branch_name ASC`,
      );

      const posRes = await client.query<{
        id: string;
        vendor_id: string;
        status: string;
        sla_status: string;
        promised_eta_at: string | null;
        delivered_at: string | null;
        estimated_marketplace_fee_cents: string;
      }>(
        `SELECT id, vendor_id, status, sla_status, promised_eta_at, delivered_at,
                estimated_marketplace_fee_cents
         FROM purchase_orders
         WHERE created_at >= now() - ($1::int * interval '1 day')
           AND status <> 'CANCELLED'`,
        [windowDays],
      );

      const poIds = posRes.rows.map((p) => p.id);
      const spendByPo = new Map<string, bigint>();
      if (poIds.length > 0) {
        const linesRes = await client.query<{
          po_id: string;
          qty_ordered: string;
          qty_received: string;
          qty_returned: string;
          unit_cost_cents: string;
          status: string;
        }>(
          `SELECT po_id, qty_ordered, qty_received, qty_returned, unit_cost_cents, status
           FROM po_lines WHERE po_id = ANY($1::uuid[])`,
          [poIds],
        );
        for (const l of linesRes.rows) {
          if (l.status === 'CANCELLED') continue;
          const netQty =
            Number(l.qty_received) > 0
              ? Math.max(0, Number(l.qty_received) - Number(l.qty_returned))
              : Number(l.qty_ordered);
          const lineCost = calculatePoPartsSubtotalCents([
            {
              qtyMicro: qtyToMicro(netQty),
              unitCostCents: toBigInt(l.unit_cost_cents),
            },
          ]);
          spendByPo.set(l.po_id, (spendByPo.get(l.po_id) ?? 0n) + lineCost);
        }
      }

      const reviewsRes = await client.query<{
        vendor_id: string;
        rating: number;
        fitment_ok: boolean;
        delivery_on_time: boolean;
        comeback_flag: boolean;
      }>(
        `SELECT vendor_id, rating, fitment_ok, delivery_on_time, comeback_flag
         FROM supplier_part_reviews
         WHERE created_at >= now() - ($1::int * interval '1 day')`,
        [windowDays],
      );

      return vendorsRes.rows.map((v) => {
        const branches = branchesRes.rows.filter((b) => b.vendor_id === v.id);
        const pos = posRes.rows.filter((p) => p.vendor_id === v.id);
        const revs = reviewsRes.rows.filter((r) => r.vendor_id === v.id);

        let deliveredOrders = 0;
        let onTimeOrders = 0;
        let lateOrders = 0;
        let varianceSum = 0;
        let varianceCount = 0;
        let totalPartsSpend = 0n;
        let totalEstFee = 0n;

        for (const p of pos) {
          totalPartsSpend += spendByPo.get(p.id) ?? 0n;
          totalEstFee += toBigInt(p.estimated_marketplace_fee_cents);
          if (p.delivered_at || p.sla_status === 'ON_TIME' || p.sla_status === 'LATE' || p.sla_status === 'MISSED') {
            deliveredOrders += 1;
            if (p.sla_status === 'ON_TIME') onTimeOrders += 1;
            if (p.sla_status === 'LATE' || p.sla_status === 'MISSED') lateOrders += 1;
            if (p.delivered_at && p.promised_eta_at) {
              const diffMin = Math.round(
                (Date.parse(p.delivered_at) - Date.parse(p.promised_eta_at)) / 60_000,
              );
              varianceSum += diffMin;
              varianceCount += 1;
            }
          }
        }

        const revCnt = revs.length;
        const avgRating =
          revCnt > 0
            ? Number((revs.reduce((s, r) => s + r.rating, 0) / revCnt).toFixed(2))
            : null;
        const fitmentAccuracyPct =
          revCnt > 0
            ? Number(((revs.filter((r) => r.fitment_ok).length / revCnt) * 100).toFixed(1))
            : null;
        const comebackRatePct =
          revCnt > 0
            ? Number(((revs.filter((r) => r.comeback_flag).length / revCnt) * 100).toFixed(1))
            : null;

        return {
          vendor_id: v.id,
          vendor_name: v.name,
          account_number: v.account_number,
          branches,
          total_orders: pos.length,
          delivered_orders: deliveredOrders,
          on_time_orders: onTimeOrders,
          late_orders: lateOrders,
          on_time_pct:
            deliveredOrders > 0
              ? Number(((onTimeOrders / deliveredOrders) * 100).toFixed(1))
              : null,
          avg_delivery_variance_minutes:
            varianceCount > 0 ? Math.round(varianceSum / varianceCount) : null,
          review_count: revCnt,
          avg_rating: avgRating,
          fitment_accuracy_pct: fitmentAccuracyPct,
          comeback_rate_pct: comebackRatePct,
          total_parts_spend_cents: Number(totalPartsSpend),
          total_estimated_marketplace_fee_cents: Number(totalEstFee),
        };
      });
    });

    return reply.send({ window_days: windowDays, scorecards });
  });

  app.get('/v1/marketplace/reviews', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      vendor_id?: string;
      supplier_branch_id?: string;
      purchase_order_id?: string;
    };

    const reviews = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];

      if (query.vendor_id) {
        params.push(query.vendor_id);
        clauses.push(`spr.vendor_id = $${params.length}`);
      }
      if (query.supplier_branch_id) {
        params.push(query.supplier_branch_id);
        clauses.push(`spr.supplier_branch_id = $${params.length}`);
      }
      if (query.purchase_order_id) {
        params.push(query.purchase_order_id);
        clauses.push(`spr.purchase_order_id = $${params.length}`);
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

      const res = await client.query(
        `SELECT spr.*, po.po_number, v.name AS vendor_name,
                sb.branch_name, u.full_name AS reviewer_name
         FROM supplier_part_reviews spr
         JOIN purchase_orders po ON po.id = spr.purchase_order_id
         JOIN vendors v ON v.id = spr.vendor_id
         LEFT JOIN supplier_branches sb ON sb.id = spr.supplier_branch_id
         JOIN users u ON u.id = spr.reviewer_user_id
         ${whereSql}
         ORDER BY spr.created_at DESC
         LIMIT 100`,
        params,
      );
      return res.rows;
    });

    return reply.send({ reviews });
  });

  app.post('/v1/marketplace/reviews', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateSupplierPartReviewBodySchema.parse(request.body ?? {});

    const review = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const poRes = await client.query<{
        id: string;
        vendor_id: string;
        supplier_branch_id: string | null;
        status: string;
      }>(
        'SELECT id, vendor_id, supplier_branch_id, status FROM purchase_orders WHERE id = $1 FOR UPDATE',
        [body.purchase_order_id],
      );
      const po = poRes.rows[0];
      if (!po) {
        throw new ApiError(404, 'PO_NOT_FOUND', 'Purchase order not found');
      }
      if (!['PARTIALLY_RECEIVED', 'RECEIVED', 'BILLED'].includes(po.status)) {
        throw new ApiError(
          422,
          'PO_NOT_FULFILLED',
          'Only received or billed purchase orders can be reviewed',
        );
      }

      const existingRes = await client.query<{ id: string }>(
        'SELECT id FROM supplier_part_reviews WHERE purchase_order_id = $1',
        [body.purchase_order_id],
      );
      if (existingRes.rows[0]) {
        throw new ApiError(
          409,
          'REVIEW_ALREADY_EXISTS',
          'A verified review has already been recorded for this purchase order',
        );
      }

      const branchId = body.supplier_branch_id ?? po.supplier_branch_id ?? null;
      if (branchId) {
        const bRes = await client.query<{ id: string; vendor_id: string }>(
          'SELECT id, vendor_id FROM supplier_branches WHERE id = $1',
          [branchId],
        );
        if (!bRes.rows[0] || bRes.rows[0].vendor_id !== po.vendor_id) {
          throw new ApiError(
            400,
            'BRANCH_VENDOR_MISMATCH',
            'supplier_branch_id does not match PO vendor',
          );
        }
      }

      const ins = await client.query(
        `INSERT INTO supplier_part_reviews (
           shop_id, vendor_id, supplier_branch_id, purchase_order_id, reviewer_user_id,
           rating, fitment_ok, delivery_on_time, comeback_flag, comment
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          session.shopId,
          po.vendor_id,
          branchId,
          po.id,
          session.userId,
          body.rating,
          body.fitment_ok,
          body.delivery_on_time,
          body.comeback_flag,
          body.comment ?? null,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'supplier_part_review',
        entityId: ins.rows[0]!.id as string,
        action: 'CREATE_SUPPLIER_PART_REVIEW',
        after: {
          purchase_order_id: po.id,
          vendor_id: po.vendor_id,
          rating: body.rating,
          fitment_ok: body.fitment_ok,
        },
        ipAddress: request.ip,
      });

      return ins.rows[0]!;
    });

    return reply.code(201).send({ review });
  });
}
