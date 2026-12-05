import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { calculatePartSellPrice, type PartsMatrixSpec } from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { loadShopPricingContext, toSafeNumber } from '../financial-service.js';

const ImportVendorCatalogBodySchema = z.object({
  csv_text: z.string().min(1),
});

function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const text = csvText.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

/**
 * Parses integer cents or decimal dollar string (e.g. "$24.50" -> 2450n) using pure string/BigInt math.
 */
function parseMoneyToCents(raw: string | undefined, treatNumericAsCents: boolean): bigint {
  const cleaned = (raw ?? '').trim().replace(/[$,\s]/g, '');
  if (!cleaned) return 0n;

  if (treatNumericAsCents && /^-?\d+$/.test(cleaned)) {
    const v = BigInt(cleaned);
    return v < 0n ? 0n : v;
  }

  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!match) return 0n;
  if (match[1] === '-') return 0n;
  const whole = BigInt(match[2]!);
  const fracRaw = (match[3] ?? '').padEnd(2, '0');
  const centsTwo = BigInt(fracRaw.slice(0, 2));
  const roundUp = fracRaw.length > 2 && Number(fracRaw[2]) >= 5 ? 1n : 0n;
  return whole * 100n + centsTwo + roundUp;
}

function parseOptionalInt(raw: string | undefined): number | null {
  const cleaned = (raw ?? '').trim();
  if (!cleaned) return null;
  const n = Number.parseInt(cleaned, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function computeCatalogSellPrice(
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
  const fallback = fallbackListCents !== null && fallbackListCents > 0n ? fallbackListCents : costCents;
  return {
    sellPriceCents: Number(fallback),
    matrixTierLabel: null,
  };
}

export function registerCatalogRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/v1/vendors/:vendorId/catalog/import', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.inventory_manage');
    const { vendorId } = request.params as { vendorId: string };
    const body = ImportVendorCatalogBodySchema.parse(request.body ?? {});

    const parsedRows = parseCsvRows(body.csv_text);
    if (parsedRows.length < 2) {
      throw new ApiError(
        400,
        'CSV_EMPTY',
        'CSV must contain a header row and at least one catalog item row',
      );
    }

    const headers = parsedRows[0]!.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
    const colIndex = (...names: string[]): number => {
      for (const n of names) {
        const idx = headers.indexOf(n);
        if (idx >= 0) return idx;
      }
      return -1;
    };

    const skuIdx = colIndex('sku', 'vendor_sku', 'item_sku');
    const partNumIdx = colIndex('part_number', 'part_no', 'mpn');
    const descIdx = colIndex('description', 'desc', 'name', 'title');
    const brandIdx = colIndex('brand', 'manufacturer', 'mfg');
    const catIdx = colIndex('category', 'group');
    const costCentsIdx = colIndex('unit_cost_cents', 'cost_cents');
    const costDollarIdx = colIndex('unit_cost', 'cost', 'price_cost');
    const coreCentsIdx = colIndex('core_cents', 'core_cost_cents');
    const coreDollarIdx = colIndex('core', 'core_price', 'core_cost');
    const listCentsIdx = colIndex('list_price_cents', 'msrp_cents');
    const listDollarIdx = colIndex('list_price', 'msrp', 'list');
    const packIdx = colIndex('pack_qty', 'pack');
    const stockIdx = colIndex('in_stock_qty', 'stock_qty', 'qty', 'stock');

    if (skuIdx < 0 || descIdx < 0) {
      throw new ApiError(
        400,
        'CSV_MISSING_COLUMNS',
        'CSV header must include sku and description columns',
      );
    }

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const vendorRes = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM vendors WHERE id = $1',
        [vendorId],
      );
      const vendor = vendorRes.rows[0];
      if (!vendor) {
        throw new ApiError(404, 'VENDOR_NOT_FOUND', 'Vendor not found');
      }

      const importedItems: Array<Record<string, unknown>> = [];
      let importedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      const errors: string[] = [];

      for (const [rowIdx, cells] of parsedRows.slice(1).entries()) {
        const sku = (cells[skuIdx] ?? '').trim();
        const description = (cells[descIdx] ?? '').trim();
        if (!sku || !description) {
          skippedCount += 1;
          errors.push(`Row ${rowIdx + 2}: missing sku or description`);
          continue;
        }

        const partNumber = partNumIdx >= 0 ? (cells[partNumIdx] ?? '').trim() || sku : sku;
        const brand = brandIdx >= 0 ? (cells[brandIdx] ?? '').trim() || null : null;
        const category = catIdx >= 0 ? (cells[catIdx] ?? '').trim() || null : null;

        const unitCostCents =
          costCentsIdx >= 0
            ? parseMoneyToCents(cells[costCentsIdx], true)
            : costDollarIdx >= 0
              ? parseMoneyToCents(cells[costDollarIdx], false)
              : 0n;

        const coreCents =
          coreCentsIdx >= 0
            ? parseMoneyToCents(cells[coreCentsIdx], true)
            : coreDollarIdx >= 0
              ? parseMoneyToCents(cells[coreDollarIdx], false)
              : 0n;

        const hasListVal =
          (listCentsIdx >= 0 && Boolean(cells[listCentsIdx]?.trim())) ||
          (listDollarIdx >= 0 && Boolean(cells[listDollarIdx]?.trim()));
        const listPriceCents = !hasListVal
          ? null
          : listCentsIdx >= 0 && cells[listCentsIdx]?.trim()
            ? parseMoneyToCents(cells[listCentsIdx], true)
            : parseMoneyToCents(cells[listDollarIdx], false);

        const packQty = Math.max(1, parseOptionalInt(packIdx >= 0 ? cells[packIdx] : undefined) ?? 1);
        const inStockQty = stockIdx >= 0 ? parseOptionalInt(cells[stockIdx]) : null;

        const upsert = await client.query(
          `INSERT INTO vendor_catalog_items (
             shop_id, vendor_id, sku, part_number, description, brand, category,
             unit_cost_cents, core_cents, list_price_cents, pack_qty, in_stock_qty, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
           ON CONFLICT (shop_id, vendor_id, sku) DO UPDATE SET
             part_number = EXCLUDED.part_number,
             description = EXCLUDED.description,
             brand = EXCLUDED.brand,
             category = EXCLUDED.category,
             unit_cost_cents = EXCLUDED.unit_cost_cents,
             core_cents = EXCLUDED.core_cents,
             list_price_cents = EXCLUDED.list_price_cents,
             pack_qty = EXCLUDED.pack_qty,
             in_stock_qty = EXCLUDED.in_stock_qty,
             updated_at = now()
           RETURNING *, (xmax = 0) AS inserted`,
          [
            session.shopId,
            vendorId,
            sku,
            partNumber,
            description,
            brand,
            category,
            unitCostCents.toString(),
            coreCents.toString(),
            listPriceCents !== null ? listPriceCents.toString() : null,
            packQty,
            inStockQty,
          ],
        );

        const row = upsert.rows[0]!;
        if (row.inserted) {
          importedCount += 1;
        } else {
          updatedCount += 1;
        }
        const { inserted: _ignoredInserted, ...cleanRow } = row;
        importedItems.push({
          ...cleanRow,
          unit_cost_cents: toSafeNumber(cleanRow.unit_cost_cents),
          core_cents: toSafeNumber(cleanRow.core_cents),
          list_price_cents:
            cleanRow.list_price_cents !== null ? toSafeNumber(cleanRow.list_price_cents) : null,
        });
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'vendor_catalog',
        entityId: vendorId,
        action: 'IMPORT_VENDOR_CATALOG',
        after: {
          vendor_id: vendorId,
          vendor_name: vendor.name,
          imported_count: importedCount,
          updated_count: updatedCount,
          skipped_count: skippedCount,
        },
        ipAddress: request.ip,
      });

      return {
        vendor_id: vendorId,
        vendor_name: vendor.name,
        imported_count: importedCount,
        updated_count: updatedCount,
        skipped_count: skippedCount,
        errors,
        items: importedItems,
      };
    });

    return reply.code(201).send(result);
  });

  app.get('/v1/parts/catalog-search', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { q?: string; vendor_id?: string; limit?: string };
    const q = (query.q ?? '').trim();
    const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit ?? '40', 10) || 40));

    const results = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const likePattern = `%${q}%`;

      // 1. Shop inventory items (unless filtered to a specific external vendor)
      const invRows = query.vendor_id
        ? []
        : (
            await client.query<{
              id: string;
              sku: string;
              brand: string | null;
              description: string;
              bin_location: string | null;
              qty_on_hand: string;
              avg_cost_cents: string;
              default_retail_cents: string;
              default_core_cents: string;
            }>(
              `SELECT id, sku, brand, description, bin_location, qty_on_hand,
                      avg_cost_cents, default_retail_cents, default_core_cents
               FROM inventory_items
               WHERE ($1 = '' OR sku ILIKE $2 OR description ILIKE $2 OR COALESCE(brand, '') ILIKE $2)
               ORDER BY sku ASC
               LIMIT $3`,
              [q, likePattern, limit],
            )
          ).rows;

      // 2. Imported vendor catalog items
      const vciParams: unknown[] = [q, likePattern];
      let vendorClause = '';
      if (query.vendor_id) {
        vciParams.push(query.vendor_id);
        vendorClause = `AND vci.vendor_id = $${vciParams.length}`;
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
        category: string | null;
        unit_cost_cents: string;
        core_cents: string;
        list_price_cents: string | null;
        pack_qty: number;
        in_stock_qty: number | null;
      }>(
        `SELECT vci.id, vci.vendor_id, v.name AS vendor_name, vci.sku, vci.part_number,
                vci.description, vci.brand, vci.category, vci.unit_cost_cents,
                vci.core_cents, vci.list_price_cents, vci.pack_qty, vci.in_stock_qty
         FROM vendor_catalog_items vci
         JOIN vendors v ON v.id = vci.vendor_id
         WHERE ($1 = '' OR vci.sku ILIKE $2 OR COALESCE(vci.part_number, '') ILIKE $2 OR vci.description ILIKE $2 OR COALESCE(vci.brand, '') ILIKE $2 OR COALESCE(vci.category, '') ILIKE $2)
           ${vendorClause}
         ORDER BY vci.sku ASC
         LIMIT $${vciParams.length}`,
        vciParams,
      );

      const unified: Array<Record<string, unknown>> = [];

      for (const inv of invRows) {
        const costCents = BigInt(inv.avg_cost_cents ?? '0');
        const listCents = BigInt(inv.default_retail_cents ?? '0');
        const { sellPriceCents, matrixTierLabel } = computeCatalogSellPrice(
          costCents,
          listCents,
          pricingCtx.defaultPartsMatrix,
        );
        unified.push({
          id: inv.id,
          source: 'INVENTORY',
          vendor_id: null,
          vendor_name: 'Shop Inventory',
          sku: inv.sku,
          part_number: inv.sku,
          description: inv.description,
          brand: inv.brand,
          category: inv.bin_location ? `Bin ${inv.bin_location}` : 'In Stock',
          unit_cost_cents: Number(costCents),
          core_cents: toSafeNumber(inv.default_core_cents),
          list_price_cents: Number(listCents),
          matrix_retail_cents: sellPriceCents,
          sell_price_cents: sellPriceCents,
          matrix_tier_label: matrixTierLabel,
          pack_qty: 1,
          qty_on_hand: Number(inv.qty_on_hand),
          in_stock_qty: Math.floor(Number(inv.qty_on_hand)),
        });
      }

      for (const vc of vciRes.rows) {
        const costCents = BigInt(vc.unit_cost_cents ?? '0');
        const listCents = vc.list_price_cents !== null ? BigInt(vc.list_price_cents) : null;
        const { sellPriceCents, matrixTierLabel } = computeCatalogSellPrice(
          costCents,
          listCents,
          pricingCtx.defaultPartsMatrix,
        );
        unified.push({
          id: vc.id,
          source: 'VENDOR_CATALOG',
          vendor_id: vc.vendor_id,
          vendor_name: vc.vendor_name,
          sku: vc.sku,
          part_number: vc.part_number,
          description: vc.description,
          brand: vc.brand,
          category: vc.category,
          unit_cost_cents: Number(costCents),
          core_cents: toSafeNumber(vc.core_cents),
          list_price_cents: listCents !== null ? Number(listCents) : null,
          matrix_retail_cents: sellPriceCents,
          sell_price_cents: sellPriceCents,
          matrix_tier_label: matrixTierLabel,
          pack_qty: vc.pack_qty,
          qty_on_hand: null,
          in_stock_qty: vc.in_stock_qty,
        });
      }

      return unified.slice(0, limit);
    });

    return reply.send({ query: q, items: results });
  });
}
