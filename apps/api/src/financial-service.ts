import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  ComplianceProfile,
  DiscountTaxScope,
  LaborMatrixMode,
  LineType,
  PartsMatrixMode,
  TaxCalculationMode,
} from '@openmechanic/contracts';
import {
  BPS_SCALE,
  calculateLineSubtotal,
  calculatePartSellPrice,
  calculatePartsGpBps,
  calculateRoTotalsAndTax,
  hoursToHundredths,
  isLineTypeTaxableByProfile,
  mulDivHalfUp,
  qtyToMicro,
  resolveLaborRateCents,
  validateBarCeilingOverrun,
  type LaborMatrixSpec,
  type PartsMatrixSpec,
  type TaxProfileSpec,
} from '@openmechanic/finance';

export function toBigInt(val: string | number | bigint | null | undefined): bigint {
  if (val === null || val === undefined) return 0n;
  if (typeof val === 'bigint') return val;
  if (typeof val === 'number') return BigInt(Math.trunc(val));
  const trimmed = val.trim();
  return trimmed === '' ? 0n : BigInt(trimmed);
}

export function toSafeNumber(val: string | number | bigint | null | undefined): number {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'number') return val;
  if (typeof val === 'bigint') return Number(val);
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : 0;
}

export interface DbShopRow {
  id: string;
  organization_id: string;
  name: string;
  phone: string | null;
  address: string | null;
  state_code: string;
  compliance_profile: ComplianceProfile;
  state_reg_label: string | null;
  state_reg_number: string | null;
  epa_number: string | null;
  warranty_terms_text: string | null;
  shop_supplies_disclosure_text: string | null;
  timezone: string;
  next_ro_number: number;
  next_invoice_number: number;
  ro_number_offset: number;
  invoice_number_offset: number;
  logo_storage_key?: string | null;
  logo_mime_type?: string | null;
  logo_updated_at?: string | null;
}

export interface DbLineItemRow {
  id: string;
  shop_id: string;
  ro_id: string;
  job_id: string;
  line_type: LineType;
  discount_tax_scope: DiscountTaxScope | null;
  part_condition: string;
  description: string;
  sku: string | null;
  brand: string | null;
  vendor_id: string | null;
  inventory_item_id: string | null;
  po_line_id: string | null;
  qty: string;
  billed_hours: string;
  flagged_hours: string;
  unit_cost_cents: string;
  unit_price_cents: string;
  core_cost_cents: string;
  core_price_cents: string;
  discount_cents: string;
  line_subtotal_cents: string;
  is_taxable: boolean;
  tax_category: string;
  labor_rate_cents: string;
  matrix_tier_label: string | null;
  tech_user_id: string | null;
  is_locked_by_auth: boolean;
  sort_order: number;
  version: number;
}

export interface ShopPricingContext {
  shop: DbShopRow;
  taxProfile: TaxProfileSpec;
  defaultLaborMatrix: LaborMatrixSpec | null;
  defaultPartsMatrix: PartsMatrixSpec | null;
  shopBaseRateCents: bigint;
}

interface RawMatrixTier {
  minCostCents?: number | string;
  maxCostCents?: number | string | null;
  multiplierBps?: number | string;
  targetGpBps?: number | string;
  minHoursHundredths?: number | string;
  maxHoursHundredths?: number | string | null;
  rateCents?: number | string;
  label?: string;
}

export function parsePartsMatrixRow(row: {
  mode: string;
  min_gp_floor_bps: number;
  tiers_jsonb: unknown;
}): PartsMatrixSpec {
  const rawTiers = Array.isArray(row.tiers_jsonb) ? (row.tiers_jsonb as RawMatrixTier[]) : [];
  return {
    mode: row.mode as PartsMatrixMode,
    minGpFloorBps: BigInt(row.min_gp_floor_bps ?? 0),
    tiers: rawTiers.map((t) => ({
      minCostCents: toBigInt(t.minCostCents ?? 0),
      maxCostCents: t.maxCostCents !== undefined && t.maxCostCents !== null ? toBigInt(t.maxCostCents) : null,
      multiplierBps: t.multiplierBps !== undefined ? toBigInt(t.multiplierBps) : undefined,
      targetGpBps: t.targetGpBps !== undefined ? toBigInt(t.targetGpBps) : undefined,
      label: t.label,
    })),
  };
}

export function parseLaborMatrixRow(row: {
  base_rate_cents: string | number;
  mode: string;
  tiers_jsonb: unknown;
}): LaborMatrixSpec {
  const rawTiers = Array.isArray(row.tiers_jsonb) ? (row.tiers_jsonb as RawMatrixTier[]) : [];
  return {
    baseRateCents: toBigInt(row.base_rate_cents),
    mode: row.mode as LaborMatrixMode,
    tiers: rawTiers.map((t) => ({
      minHoursHundredths: toBigInt(t.minHoursHundredths ?? 0),
      maxHoursHundredths:
        t.maxHoursHundredths !== undefined && t.maxHoursHundredths !== null
          ? toBigInt(t.maxHoursHundredths)
          : null,
      rateCents: t.rateCents !== undefined ? toBigInt(t.rateCents) : undefined,
      multiplierBps: t.multiplierBps !== undefined ? toBigInt(t.multiplierBps) : undefined,
      label: t.label,
    })),
  };
}

export async function loadShopPricingContext(
  client: PoolClient,
  shopId: string,
): Promise<ShopPricingContext> {
  const shopRes = await client.query<DbShopRow>(
    `SELECT id, organization_id, name, phone, address, state_code, compliance_profile,
            state_reg_label, state_reg_number, epa_number, warranty_terms_text,
            shop_supplies_disclosure_text, timezone, next_ro_number, next_invoice_number,
            ro_number_offset, invoice_number_offset, logo_storage_key, logo_mime_type,
            logo_updated_at
     FROM shops WHERE id = $1`,
    [shopId],
  );
  const shop = shopRes.rows[0];
  if (!shop) {
    throw new Error(`Shop ${shopId} not found`);
  }

  const taxRes = await client.query<{
    parts_taxable: boolean;
    repair_labor_taxable: boolean;
    diag_labor_taxable: boolean;
    sublet_taxable: boolean;
    shop_supply_taxable: boolean;
    hazmat_taxable: boolean;
    core_taxable: boolean;
    refund_tax_on_core_return: boolean;
    tax_calculation_mode: TaxCalculationMode;
    combined_rate_ppm: number;
    components_jsonb: unknown;
  }>(
    `SELECT parts_taxable, repair_labor_taxable, diag_labor_taxable, sublet_taxable,
            shop_supply_taxable, hazmat_taxable, core_taxable, refund_tax_on_core_return,
            tax_calculation_mode, combined_rate_ppm, components_jsonb
     FROM tax_jurisdiction_profiles
     WHERE shop_id = $1
     ORDER BY is_default DESC, created_at ASC
     LIMIT 1`,
    [shopId],
  );

  const taxRow = taxRes.rows[0];
  const rawComponents = Array.isArray(taxRow?.components_jsonb)
    ? (taxRow.components_jsonb as Array<{
        name?: string;
        level?: 'STATE' | 'COUNTY' | 'CITY' | 'SPECIAL';
        ratePpm?: number;
        rate_ppm?: number;
      }>)
    : [];

  const taxProfile: TaxProfileSpec = taxRow
    ? {
        partsTaxable: taxRow.parts_taxable,
        repairLaborTaxable: taxRow.repair_labor_taxable,
        diagLaborTaxable: taxRow.diag_labor_taxable,
        subletTaxable: taxRow.sublet_taxable,
        shopSupplyTaxable: taxRow.shop_supply_taxable,
        hazmatTaxable: taxRow.hazmat_taxable,
        coreTaxable: taxRow.core_taxable,
        refundTaxOnCoreReturn: taxRow.refund_tax_on_core_return,
        taxCalculationMode: taxRow.tax_calculation_mode,
        combinedRatePpm: BigInt(taxRow.combined_rate_ppm),
        components:
          rawComponents.length > 0
            ? rawComponents.map((c, idx) => ({
                name: c.name ?? `Component ${idx + 1}`,
                level: c.level ?? (idx === 0 ? 'STATE' : 'COUNTY'),
                ratePpm: BigInt(c.ratePpm ?? c.rate_ppm ?? 0),
              }))
            : undefined,
      }
    : {
        partsTaxable: true,
        repairLaborTaxable: shop.state_code === 'NY',
        diagLaborTaxable: shop.state_code === 'NY',
        subletTaxable: shop.state_code === 'NY',
        shopSupplyTaxable: shop.state_code === 'NY',
        hazmatTaxable: shop.state_code === 'NY',
        coreTaxable: true,
        refundTaxOnCoreReturn: true,
        taxCalculationMode: 'BUCKET_HALF_UP',
        combinedRatePpm: 85000n,
      };

  const laborRes = await client.query<{
    base_rate_cents: string;
    mode: string;
    tiers_jsonb: unknown;
  }>(
    `SELECT base_rate_cents, mode, tiers_jsonb
     FROM labor_matrices
     WHERE shop_id = $1
     ORDER BY is_default DESC, created_at ASC
     LIMIT 1`,
    [shopId],
  );
  const defaultLaborMatrix = laborRes.rows[0] ? parseLaborMatrixRow(laborRes.rows[0]) : null;

  const partsRes = await client.query<{
    mode: string;
    min_gp_floor_bps: number;
    tiers_jsonb: unknown;
  }>(
    `SELECT mode, min_gp_floor_bps, tiers_jsonb
     FROM parts_matrices
     WHERE shop_id = $1
     ORDER BY is_default DESC, created_at ASC
     LIMIT 1`,
    [shopId],
  );
  const defaultPartsMatrix = partsRes.rows[0] ? parsePartsMatrixRow(partsRes.rows[0]) : null;

  return {
    shop,
    taxProfile,
    defaultLaborMatrix,
    defaultPartsMatrix,
    shopBaseRateCents: defaultLaborMatrix?.baseRateCents ?? 17500n,
  };
}

export async function loadCustomerAndVehiclePricing(
  client: PoolClient,
  customerId: string,
  vehicleId: string,
): Promise<{
  customerTaxExempt: boolean;
  taxExemptCertNo: string | null;
  customerFeeExempt: boolean;
  customerLaborMatrix: LaborMatrixSpec | null;
  customerPartsMatrix: PartsMatrixSpec | null;
  vehicleOverrideRateCents: bigint | null;
}> {
  const custRes = await client.query<{
    tax_exempt: boolean;
    tax_exempt_cert_no: string | null;
    fee_exempt: boolean;
    default_labor_matrix_id: string | null;
    default_parts_matrix_id: string | null;
  }>(
    `SELECT tax_exempt, tax_exempt_cert_no, fee_exempt,
            default_labor_matrix_id, default_parts_matrix_id
     FROM customers WHERE id = $1`,
    [customerId],
  );
  const cust = custRes.rows[0];

  const vehRes = await client.query<{ override_labor_rate_cents: string | null }>(
    `SELECT override_labor_rate_cents FROM vehicles WHERE id = $1`,
    [vehicleId],
  );
  const veh = vehRes.rows[0];

  let customerLaborMatrix: LaborMatrixSpec | null = null;
  if (cust?.default_labor_matrix_id) {
    const lm = await client.query<{
      base_rate_cents: string;
      mode: string;
      tiers_jsonb: unknown;
    }>(`SELECT base_rate_cents, mode, tiers_jsonb FROM labor_matrices WHERE id = $1`, [
      cust.default_labor_matrix_id,
    ]);
    if (lm.rows[0]) customerLaborMatrix = parseLaborMatrixRow(lm.rows[0]);
  }

  let customerPartsMatrix: PartsMatrixSpec | null = null;
  if (cust?.default_parts_matrix_id) {
    const pm = await client.query<{
      mode: string;
      min_gp_floor_bps: number;
      tiers_jsonb: unknown;
    }>(`SELECT mode, min_gp_floor_bps, tiers_jsonb FROM parts_matrices WHERE id = $1`, [
      cust.default_parts_matrix_id,
    ]);
    if (pm.rows[0]) customerPartsMatrix = parsePartsMatrixRow(pm.rows[0]);
  }

  return {
    customerTaxExempt: Boolean(cust?.tax_exempt),
    taxExemptCertNo: cust?.tax_exempt_cert_no ?? null,
    customerFeeExempt: Boolean(cust?.fee_exempt),
    customerLaborMatrix,
    customerPartsMatrix,
    vehicleOverrideRateCents:
      veh?.override_labor_rate_cents !== null && veh?.override_labor_rate_cents !== undefined
        ? toBigInt(veh.override_labor_rate_cents)
        : null,
  };
}

export function resolveNewLineItemFinancials(input: {
  lineType: LineType;
  qty: number | string;
  billedHours: number | string;
  unitCostCents: number;
  unitPriceCents?: number;
  corePriceCents?: number;
  discountCents?: number;
  discountTaxScope?: DiscountTaxScope | null;
  laborRateCents?: number;
  isTaxableOverride?: boolean;
  pricingCtx: ShopPricingContext;
  customerLaborMatrix: LaborMatrixSpec | null;
  customerPartsMatrix: PartsMatrixSpec | null;
  vehicleOverrideRateCents: bigint | null;
}): {
  unitPriceCents: bigint;
  laborRateCents: bigint;
  lineSubtotalCents: bigint;
  coreSubtotalCents: bigint;
  isTaxable: boolean;
  taxCategory: string;
  matrixTierLabel: string | null;
} {
  const qtyMicro = qtyToMicro(input.qty);
  const hoursHundredths = hoursToHundredths(input.billedHours);
  const unitCostCents = BigInt(input.unitCostCents);
  const corePriceCents = BigInt(input.corePriceCents ?? 0);
  const discountCents = BigInt(input.discountCents ?? 0);

  let unitPriceCents =
    input.unitPriceCents !== undefined ? BigInt(input.unitPriceCents) : 0n;
  let laborRateCents =
    input.laborRateCents !== undefined ? BigInt(input.laborRateCents) : 0n;
  let matrixTierLabel: string | null = null;

  if (input.lineType === 'PART') {
    if (input.unitPriceCents === undefined) {
      const partsMatrix =
        input.customerPartsMatrix ?? input.pricingCtx.defaultPartsMatrix;
      if (partsMatrix && unitCostCents > 0n) {
        const markup = calculatePartSellPrice(unitCostCents, partsMatrix);
        unitPriceCents = markup.unitSellCents;
        matrixTierLabel = markup.tierLabel;
      } else {
        unitPriceCents = unitCostCents;
      }
    }
  } else if (
    input.lineType === 'REPAIR_LABOR' ||
    input.lineType === 'DIAGNOSTIC_LABOR'
  ) {
    const resolved = resolveLaborRateCents({
      hoursHundredths,
      lineOverrideRateCents:
        input.laborRateCents !== undefined ? BigInt(input.laborRateCents) : null,
      vehicleOverrideRateCents: input.vehicleOverrideRateCents,
      customerMatrix: input.customerLaborMatrix,
      shopMatrix: input.pricingCtx.defaultLaborMatrix,
      shopBaseRateCents: input.pricingCtx.shopBaseRateCents,
    });
    laborRateCents = resolved.rateCents;
    matrixTierLabel = resolved.tierLabel;
    if (input.unitPriceCents === undefined) {
      unitPriceCents = laborRateCents;
    }
  }

  const lineCalc = calculateLineSubtotal({
    lineType: input.lineType,
    qtyMicro,
    unitPriceCents,
    corePriceCents,
    hoursHundredths,
    laborRateCents,
    discountCents,
    discountTaxScope: input.discountTaxScope,
  });

  const defaultTaxable = isLineTypeTaxableByProfile(
    input.lineType,
    input.pricingCtx.taxProfile,
  );
  const isTaxable =
    input.isTaxableOverride !== undefined ? input.isTaxableOverride : defaultTaxable;

  const taxCategory = (() => {
    switch (input.lineType) {
      case 'PART':
        return 'PARTS';
      case 'REPAIR_LABOR':
        return 'LABOR';
      case 'DIAGNOSTIC_LABOR':
        return 'DIAG_LABOR';
      case 'SUBLET':
        return 'SUBLET';
      case 'SHOP_SUPPLY':
      case 'HAZMAT_FEE':
      case 'TIRE_FEE':
        return 'FEE';
      case 'CORE_DEPOSIT':
        return 'CORE';
      case 'DISCOUNT':
        return 'EXEMPT';
    }
  })();

  return {
    unitPriceCents,
    laborRateCents,
    lineSubtotalCents: lineCalc.lineSubtotalCents,
    coreSubtotalCents: lineCalc.coreSubtotalCents,
    isTaxable,
    taxCategory,
    matrixTierLabel,
  };
}

export interface RoFinancialSummary {
  parts_subtotal_cents: number;
  labor_subtotal_cents: number;
  sublet_subtotal_cents: number;
  fees_subtotal_cents: number;
  cores_subtotal_cents: number;
  discount_cents: number;
  taxable_base_cents: number;
  non_taxable_base_cents: number;
  tax_cents: number;
  grand_total_cents: number;
  tax_exempt_applied: boolean;
  component_taxes: Array<{
    name: string;
    level: string;
    rate_ppm: number;
    tax_cents: number;
  }>;
  counter_metrics: {
    parts_retail_cents: number;
    parts_cost_cents: number;
    parts_gp_bps: number;
    parts_gp_percent: number;
    labor_retail_cents: number;
    total_billed_hours: number;
    effective_labor_rate_cents: number;
    total_cost_cents: number;
    total_gp_bps: number;
    total_gp_percent: number;
  };
  bar_ceiling: {
    compliance_profile: ComplianceProfile;
    authorized_ceiling_cents: number;
    proposed_total_cents: number;
    overage_cents: number;
    max_permitted_overage_cents: number;
    effective_ceiling_cents: number;
    allowed: boolean;
    requires_reauthorization: boolean;
  };
}

export function computeRoFinancialSummary(input: {
  lines: readonly DbLineItemRow[];
  pricingCtx: ShopPricingContext;
  customerTaxExempt: boolean;
  taxExemptCertNo: string | null;
  authorizedCeilingCents: bigint;
  hasActiveAuthorizedRevision: boolean;
  excludeDeclinedJobIds?: ReadonlySet<string>;
}): RoFinancialSummary {
  const activeLines = input.excludeDeclinedJobIds
    ? input.lines.filter((l) => !input.excludeDeclinedJobIds!.has(l.job_id))
    : input.lines;

  let partsCostCents = 0n;
  let totalCostCents = 0n;
  let totalBilledHoursHundredths = 0n;

  const taxLines = activeLines.map((line) => {
    const qtyMicro = qtyToMicro(line.qty);
    const unitCost = toBigInt(line.unit_cost_cents);
    const lineCost = mulDivHalfUp(qtyMicro, unitCost, 10_000n);
    const corePrice = toBigInt(line.core_price_cents);
    const coreSubtotal =
      corePrice > 0n ? mulDivHalfUp(qtyMicro, corePrice, 10_000n) : 0n;

    if (line.line_type === 'PART') {
      partsCostCents += lineCost;
    }
    if (line.line_type !== 'CORE_DEPOSIT' && line.line_type !== 'DISCOUNT') {
      totalCostCents += lineCost;
    }
    if (
      line.line_type === 'REPAIR_LABOR' ||
      line.line_type === 'DIAGNOSTIC_LABOR'
    ) {
      totalBilledHoursHundredths += hoursToHundredths(line.billed_hours);
    }

    return {
      id: line.id,
      lineType: line.line_type,
      lineSubtotalCents: toBigInt(line.line_subtotal_cents),
      coreSubtotalCents: coreSubtotal,
      isTaxableOverride: line.is_taxable,
      discountAmountCents:
        line.line_type === 'DISCOUNT' ? toBigInt(line.discount_cents) : undefined,
      discountTaxScope: line.discount_tax_scope ?? undefined,
    };
  });

  const totals = calculateRoTotalsAndTax({
    profile: input.pricingCtx.taxProfile,
    customerTaxExempt: input.customerTaxExempt,
    taxExemptCertNo: input.taxExemptCertNo,
    lines: taxLines,
  });

  const partsGpBps = calculatePartsGpBps({
    partsRetailCents: totals.partsSubtotalCents,
    partsCostCents,
  });

  const effectiveLaborRateCents =
    totalBilledHoursHundredths > 0n
      ? mulDivHalfUp(totals.laborSubtotalCents, 100n, totalBilledHoursHundredths)
      : 0n;

  const nonCoreRevenueCents =
    totals.partsSubtotalCents +
    totals.laborSubtotalCents +
    totals.subletSubtotalCents +
    totals.feesSubtotalCents -
    totals.discountCents;

  const totalGpBps =
    nonCoreRevenueCents > 0n
      ? mulDivHalfUp(
          nonCoreRevenueCents - totalCostCents,
          BPS_SCALE,
          nonCoreRevenueCents,
        )
      : 0n;

  const barResult = input.hasActiveAuthorizedRevision
    ? validateBarCeilingOverrun({
        complianceProfile: input.pricingCtx.shop.compliance_profile,
        authorizedCeilingCents: input.authorizedCeilingCents,
        proposedTotalCents: totals.grandTotalCents,
      })
    : {
        allowed: true,
        requiresReauthorization: false,
        overageCents: 0n,
        maxPermittedOverageCents: 0n,
        effectiveCeilingCents: totals.grandTotalCents,
      };

  return {
    parts_subtotal_cents: Number(totals.partsSubtotalCents),
    labor_subtotal_cents: Number(totals.laborSubtotalCents),
    sublet_subtotal_cents: Number(totals.subletSubtotalCents),
    fees_subtotal_cents: Number(totals.feesSubtotalCents),
    cores_subtotal_cents: Number(totals.coresSubtotalCents),
    discount_cents: Number(totals.discountCents),
    taxable_base_cents: Number(totals.taxableBaseCents),
    non_taxable_base_cents: Number(totals.nonTaxableBaseCents),
    tax_cents: Number(totals.taxCents),
    grand_total_cents: Number(totals.grandTotalCents),
    tax_exempt_applied: totals.taxExemptApplied,
    component_taxes: totals.componentTaxes.map((c) => ({
      name: c.name,
      level: c.level,
      rate_ppm: Number(c.ratePpm),
      tax_cents: Number(c.taxCents),
    })),
    counter_metrics: {
      parts_retail_cents: Number(totals.partsSubtotalCents),
      parts_cost_cents: Number(partsCostCents),
      parts_gp_bps: Number(partsGpBps),
      parts_gp_percent: Number(partsGpBps) / 100,
      labor_retail_cents: Number(totals.laborSubtotalCents),
      total_billed_hours: Number(totalBilledHoursHundredths) / 100,
      effective_labor_rate_cents: Number(effectiveLaborRateCents),
      total_cost_cents: Number(totalCostCents),
      total_gp_bps: Number(totalGpBps),
      total_gp_percent: Number(totalGpBps) / 100,
    },
    bar_ceiling: {
      compliance_profile: input.pricingCtx.shop.compliance_profile,
      authorized_ceiling_cents: Number(input.authorizedCeilingCents),
      proposed_total_cents: Number(totals.grandTotalCents),
      overage_cents: Number(barResult.overageCents),
      max_permitted_overage_cents: Number(barResult.maxPermittedOverageCents),
      effective_ceiling_cents: Number(barResult.effectiveCeilingCents),
      allowed: barResult.allowed,
      requires_reauthorization: barResult.requiresReauthorization,
    },
  };
}

export function sha256Json(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
