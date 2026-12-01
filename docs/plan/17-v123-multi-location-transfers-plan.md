# OpenMechanic V1.23 Architecture & Implementation Plan: Multi-Location Owner Rollup Dashboard & Inter-Shop Parts Transfers (`v0.23.0` / `Z68`)

> **Owner:** V1.23 Architect (`@v123-architect`)  
> **Target Release:** OpenMechanic V1.23 (`v0.23.0`)  
> **Stage:** V1.23 Stage 1 Strategic Architecture & Contract Freeze (Gate 1 Target)  
> **Reference Codebase Inspected:**
> - [packages/db/migrations/0001_initial_schema.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0001_initial_schema.sql)
> - [packages/db/migrations/0002_rls_and_triggers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0002_rls_and_triggers.sql)
> - [packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql)
> - [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts)
> - [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts)
> - [packages/db/src/client.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.ts)
> - [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts)
> - [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts)
> - [packages/finance/src/inventory.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/inventory.ts)
> - [packages/finance/src/payroll.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/payroll.ts)
> - [packages/finance/src/matrices.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/matrices.ts)
> - [apps/api/src/db.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/db.ts)
> - [apps/api/src/auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts)
> - [apps/api/src/events.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/events.ts)
> - [apps/api/src/inventory-service.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/inventory-service.ts)
> - [apps/api/src/lib/csv.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/lib/csv.ts)
> - [apps/api/src/routes/reports.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/reports.ts)
> - [apps/api/src/routes/parts.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/parts.ts)
> - [apps/api/src/routes/setup.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/setup.ts)
> - [apps/web/src/components/counter/CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx)

---

## 1. Executive Summary & V1.23 Invariants

OpenMechanic V1.23 (`v0.23.0`, UI milestone `Z68`) delivers **Multi-Location Enterprise Analytics & Inter-Shop Parts Transfers** while preserving strict single-database multi-tenant isolation:

1. **PostgreSQL 17 Schema, Dual-Shop RLS & Hardened `SECURITY DEFINER` RPCs (`0023_multi_location_and_transfers.sql` + `packages/db/src/schema.ts` + `packages/db/src/seed.ts`):**
   - Adds `uq_shops_id_org` (`UNIQUE (id, organization_id)`) on `public.shops` so `inter_shop_transfers` enforces same-organization integrity at the foreign-key layer alongside `CHECK (from_shop_id <> to_shop_id)`.
   - Adds `inter_shop_transfers` (`status IN ('REQUESTED', 'APPROVED', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED')`, `total_cost_cents BIGINT`) and `inter_shop_transfer_lines` (`qty_requested_micro BIGINT`, `qty_shipped_micro BIGINT`, `qty_received_micro BIGINT`, `unit_cost_cents BIGINT`, `source_stock_item_id`, `destination_stock_item_id`).
   - Extends `inventory_movements.movement_type` CHECK constraint to include `'TRANSFER_OUT'` and `'TRANSFER_IN'`.
   - Enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app` policy allowing access strictly when `current_setting('app.current_shop_id', true)` matches `from_shop_id` or `to_shop_id`, `22P02`-safe via `NULLIF(..., '')::uuid`), `REVOKE ALL FROM PUBLIC, om_portal`, and `< 15 ms` composite indexes (`0` `Seq Scan`).
   - Adds two hardened `SECURITY DEFINER` functions (`SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC, om_portal; GRANT EXECUTE TO om_app;`):
     - `public.get_user_org_authorized_shops(p_user_id uuid, p_org_id uuid)`
     - `public.get_org_shop_rollup_metrics(p_user_id uuid, p_org_id uuid, p_from timestamptz, p_to timestamptz)`
     Both strictly enforce the caller's `user_shop_roles` inside `p_org_id` so multi-org owners (e.g., `owner@multishop.local` who holds roles in both `orgA` and `orgB`) never bleed metrics across organizations.
   - **Zero `seedTwoShops()` Edits:** `0` diff lines in `seedTwoShops()`; adds standalone idempotent `seedV123MultiShopDemo(poolOrClient, seed)` creating Shop A2 (`Petaluma Branch` inside `orgAId`), granting `OWNER` / `SERVICE_ADVISOR` / `PARTS_MANAGER` roles to Shop A users inside `orgAId`, seeding stockroom items & closed invoice metrics on Shop A2, and seeding `TRF-2026-001`.
2. **Strict Contracts & Pure `BigInt` Enterprise Math (`packages/contracts/src/v123.ts`, `packages/finance/src/enterprise.ts`):**
   - Pure Zod `.strict()` DTOs and transfer workflow schemas in `packages/contracts/src/v123.ts`.
   - Pure `BigInt` integer-cent math in `packages/finance/src/enterprise.ts`:
     - `computeEnterpriseShopKpis`: exact `BigInt` ARO, Parts GP bps, Total GP bps, Effective Labor Rate (ELR), and Tech Efficiency bps.
     - `consolidateEnterpriseRollup`: sums raw numerators/denominators across authorized shops before computing consolidated ratios (never averages averages).
     - `computeTransferInventoryWeightedAvgCostCents` & `computeStockConservationDelta`: exact `BigInt` weighted-average receiving cost and atomic stockroom conservation validator.
     - Backed by a **10,000-run `fast-check` property test** with `25_000` ms timeout.
3. **Disjoint Backend API (`apps/api/src/routes/enterprise.ts`) & Web UI (`Z68`):**
   - `GET /v1/enterprise/rollup` (JSON + `?format=csv` formula-safe RFC-4180 CSV), `GET /v1/enterprise/transfers`, `GET /v1/enterprise/source-stock?shop_id=...`, `POST /v1/enterprise/transfers`, `POST .../approve`, `POST .../ship`, `POST .../receive`, `POST .../cancel` with atomic stockroom conservation, `TECH` `403` RBAC, and cross-org `403` protection.
   - Web UI (`/counter/enterprise`, sidebar label `Multi-Location`, `data-testid="nav-enterprise"`, accessible to `OWNER | MANAGER | BOOKKEEPER | PARTS_MANAGER`) with Executive KPI Ribbon, Side-by-Side Shop Benchmarking Cards & Table, CSV Export, and Inter-Shop Transfer workflow (`Create -> Approve -> Ship -> Receive`).

### Anti-Regression Guardrails
- **Zero `seedTwoShops()` Edits:** `0` diff lines in `seedTwoShops()`.
- **Zero Breaking Enum Changes:** Do not modify `RoleCodeValues` (`6` canonical roles) or `IdempotencyScopeValues` (`11` scopes). Only append `'TRANSFER_OUT'`, `'TRANSFER_IN'` to `InventoryMovementTypeValues` in [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts).
- **`BigInt` Integer-Cent Math:** Zero IEEE-754 floating-point dollar math in `packages/finance/src/enterprise.ts` or backend persistence.
- **Strict Tenant Isolation:** Every stockroom mutation (`ship` on `from_shop_id`, `receive` on `to_shop_id`) executes inside `runTenantTx` under the respective shop's `app.current_shop_id` after verifying `user_shop_roles` within `session.organizationId`.
- **`DEBRAND_CLEAN` & `NO_SECRET_LITERALS`:** Zero legacy brand strings or secret literals anywhere.

---

## 2. Stage 2A: Migration `0023_multi_location_and_transfers.sql`, Drizzle Schema & Seed

**Target Files (`db-builder`):**
- `packages/db/migrations/0023_multi_location_and_transfers.sql`
- `packages/db/src/schema.ts` (append Section `30. V1.23 Multi-Location Rollup & Inter-Shop Parts Transfers` + export in `schema`)
- `packages/db/src/seed.ts` (add `seedV123MultiShopDemo` ONLY; invoke from `seedGenuineMotorsDemoExtras`; **`0` diff lines in `seedTwoShops()`**)
- `packages/db/src/client.test.ts` (assert Drizzle `getTableName` exports for `interShopTransfers` and `interShopTransferLines`)

### 2.1 Exact Migration SQL (`packages/db/migrations/0023_multi_location_and_transfers.sql`)

```sql
-- OpenMechanic V1.23 Migration: Multi-Location Rollup & Inter-Shop Parts Transfers
-- Strict dual-shop FORCE RLS (om_app only when app.current_shop_id IN (from_shop_id, to_shop_id)),
-- same-organization composite FK guard, hardened SECURITY DEFINER rollup RPCs,
-- inventory_movements TRANSFER_OUT/TRANSFER_IN support, and <15ms composite indexes.

-- ============================================================================
-- 0. Composite Shop(id, organization_id) Anchor & Inventory Movement Types
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.shops'::regclass
      AND conname = 'uq_shops_id_org'
  ) THEN
    ALTER TABLE public.shops
      ADD CONSTRAINT uq_shops_id_org UNIQUE (id, organization_id);
  END IF;
END $$;

DO $$
DECLARE c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.inventory_movements'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%OPENING_BALANCE%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.inventory_movements DROP CONSTRAINT %I', c_name);
  END IF;
END $$;

ALTER TABLE public.inventory_movements
  ADD CONSTRAINT inventory_movements_movement_type_check
  CHECK (
    movement_type IN (
      'OPENING_BALANCE',
      'RECEIVE_PO',
      'RO_RESERVE',
      'RO_RELEASE',
      'RO_CONSUME',
      'CYCLE_COUNT',
      'ADJUSTMENT',
      'TRANSFER_OUT',
      'TRANSFER_IN'
    )
  );

-- ============================================================================
-- 1. inter_shop_transfers (Same-Organization Stockroom Transfer Header)
-- ============================================================================
CREATE TABLE public.inter_shop_transfers (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transfer_number TEXT NOT NULL
    CHECK (char_length(btrim(transfer_number)) BETWEEN 3 AND 48),
  from_shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE RESTRICT,
  to_shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'REQUESTED'
    CHECK (status IN ('REQUESTED', 'APPROVED', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED')),
  total_cost_cents BIGINT NOT NULL DEFAULT 0
    CHECK (total_cost_cents >= 0),
  notes TEXT
    CHECK (notes IS NULL OR char_length(notes) <= 1500),
  requested_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  approved_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  shipped_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  received_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  cancelled_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at TIMESTAMPTZ,
  shipped_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT
    CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_inter_shop_transfers_distinct_shops CHECK (from_shop_id <> to_shop_id),
  CONSTRAINT uq_inter_shop_transfers_org_number UNIQUE (organization_id, transfer_number),
  CONSTRAINT fk_inter_shop_transfers_from_org
    FOREIGN KEY (from_shop_id, organization_id) REFERENCES public.shops(id, organization_id) ON DELETE RESTRICT,
  CONSTRAINT fk_inter_shop_transfers_to_org
    FOREIGN KEY (to_shop_id, organization_id) REFERENCES public.shops(id, organization_id) ON DELETE RESTRICT
);

CREATE INDEX idx_inter_shop_transfers_from_shop
  ON public.inter_shop_transfers (from_shop_id, status, created_at DESC);

CREATE INDEX idx_inter_shop_transfers_to_shop
  ON public.inter_shop_transfers (to_shop_id, status, created_at DESC);

CREATE INDEX idx_inter_shop_transfers_org_created
  ON public.inter_shop_transfers (organization_id, created_at DESC);

-- ============================================================================
-- 2. inter_shop_transfer_lines (Micro-Scaled Qty & Unit Cost Line Items)
-- ============================================================================
CREATE TABLE public.inter_shop_transfer_lines (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  transfer_id UUID NOT NULL REFERENCES public.inter_shop_transfers(id) ON DELETE CASCADE,
  source_stock_item_id UUID NOT NULL REFERENCES public.inventory_items(id) ON DELETE RESTRICT,
  destination_stock_item_id UUID REFERENCES public.inventory_items(id) ON DELETE SET NULL,
  sku TEXT NOT NULL
    CHECK (char_length(btrim(sku)) BETWEEN 1 AND 120),
  brand TEXT,
  description TEXT NOT NULL
    CHECK (char_length(btrim(description)) BETWEEN 1 AND 400),
  qty_requested_micro BIGINT NOT NULL
    CHECK (qty_requested_micro > 0),
  qty_shipped_micro BIGINT NOT NULL DEFAULT 0
    CHECK (qty_shipped_micro >= 0),
  qty_received_micro BIGINT NOT NULL DEFAULT 0
    CHECK (qty_received_micro >= 0),
  unit_cost_cents BIGINT NOT NULL DEFAULT 0
    CHECK (unit_cost_cents >= 0),
  line_cost_cents BIGINT NOT NULL DEFAULT 0
    CHECK (line_cost_cents >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_transfer_lines_shipped_le_requested CHECK (qty_shipped_micro <= qty_requested_micro),
  CONSTRAINT chk_transfer_lines_received_le_shipped CHECK (qty_received_micro <= qty_shipped_micro),
  CONSTRAINT uq_inter_shop_transfer_lines_source UNIQUE (transfer_id, source_stock_item_id)
);

CREATE INDEX idx_inter_shop_transfer_lines_transfer
  ON public.inter_shop_transfer_lines (transfer_id, sort_order ASC);

CREATE INDEX idx_inter_shop_transfer_lines_source
  ON public.inter_shop_transfer_lines (source_stock_item_id);

CREATE INDEX idx_inter_shop_transfer_lines_dest
  ON public.inter_shop_transfer_lines (destination_stock_item_id)
  WHERE destination_stock_item_id IS NOT NULL;

-- ============================================================================
-- 3. Strict Dual-Shop RLS & Least-Privilege Grants (ENABLE + FORCE RLS)
-- ============================================================================
ALTER TABLE public.inter_shop_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inter_shop_transfers FORCE ROW LEVEL SECURITY;

ALTER TABLE public.inter_shop_transfer_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inter_shop_transfer_lines FORCE ROW LEVEL SECURITY;

-- Using explicit OR allows PostgreSQL BitmapOr across from_shop_id and to_shop_id indexes (0 Seq Scan)
CREATE POLICY tenant_isolation ON public.inter_shop_transfers
  FOR ALL TO om_app
  USING (
    from_shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    OR to_shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
  )
  WITH CHECK (
    from_shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    OR to_shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
  );

CREATE POLICY tenant_isolation ON public.inter_shop_transfer_lines
  FOR ALL TO om_app
  USING (
    EXISTS (
      SELECT 1 FROM public.inter_shop_transfers t
      WHERE t.id = inter_shop_transfer_lines.transfer_id
        AND (
          t.from_shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
          OR t.to_shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.inter_shop_transfers t
      WHERE t.id = inter_shop_transfer_lines.transfer_id
        AND (
          t.from_shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
          OR t.to_shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
        )
    )
  );

REVOKE ALL ON
  public.inter_shop_transfers,
  public.inter_shop_transfer_lines
FROM PUBLIC, om_portal;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.inter_shop_transfers,
  public.inter_shop_transfer_lines
TO om_app;

-- ============================================================================
-- 4. Hardened SECURITY DEFINER Org Authorization & Rollup RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_user_org_authorized_shops(
  p_user_id uuid,
  p_org_id uuid
)
RETURNS TABLE (
  shop_id uuid,
  organization_id uuid,
  shop_name text,
  state_code text,
  timezone text,
  compliance_profile text,
  public_slug text,
  role_code text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    sub.shop_id,
    sub.organization_id,
    sub.shop_name,
    sub.state_code,
    sub.timezone,
    sub.compliance_profile,
    sub.public_slug,
    sub.role_code
  FROM (
    SELECT DISTINCT ON (s.id)
      s.id AS shop_id,
      s.organization_id,
      s.name AS shop_name,
      s.state_code,
      s.timezone,
      s.compliance_profile,
      s.public_slug,
      r.code AS role_code
    FROM public.user_shop_roles usr
    JOIN public.users u ON u.id = usr.user_id
    JOIN public.shops s ON s.id = usr.shop_id
    JOIN public.roles r ON r.id = usr.role_id
    WHERE usr.user_id = p_user_id
      AND u.is_active = true
      AND s.organization_id = p_org_id
    ORDER BY
      s.id,
      CASE r.code
        WHEN 'OWNER' THEN 1
        WHEN 'MANAGER' THEN 2
        WHEN 'PARTS_MANAGER' THEN 3
        WHEN 'BOOKKEEPER' THEN 4
        WHEN 'SERVICE_ADVISOR' THEN 5
        ELSE 6
      END ASC
  ) sub
  ORDER BY sub.shop_name ASC;
$$;

REVOKE ALL ON FUNCTION public.get_user_org_authorized_shops(uuid, uuid) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.get_user_org_authorized_shops(uuid, uuid) TO om_app;

CREATE OR REPLACE FUNCTION public.get_org_shop_rollup_metrics(
  p_user_id uuid,
  p_org_id uuid,
  p_from timestamptz,
  p_to timestamptz
)
RETURNS TABLE (
  shop_id uuid,
  shop_name text,
  state_code text,
  ro_count bigint,
  open_wip_count bigint,
  open_wip_cents bigint,
  closed_invoice_count bigint,
  invoiced_total_cents bigint,
  sales_tax_collected_cents bigint,
  parts_revenue_cents bigint,
  parts_cost_cents bigint,
  labor_revenue_cents bigint,
  labor_billed_hundredths bigint,
  total_revenue_cents bigint,
  total_cost_cents bigint,
  tech_flagged_hundredths bigint,
  tech_clocked_minutes bigint,
  inventory_sku_count bigint,
  inventory_value_cents bigint,
  inbound_transfers_open_count bigint,
  outbound_transfers_open_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH auth_shops AS (
    SELECT DISTINCT s.id AS shop_id, s.name AS shop_name, s.state_code
    FROM public.user_shop_roles usr
    JOIN public.users u ON u.id = usr.user_id
    JOIN public.shops s ON s.id = usr.shop_id
    JOIN public.roles r ON r.id = usr.role_id
    WHERE usr.user_id = p_user_id
      AND u.is_active = true
      AND s.organization_id = p_org_id
      AND r.code IN ('OWNER', 'MANAGER', 'BOOKKEEPER', 'PARTS_MANAGER')
  ),
  ro_stats AS (
    SELECT
      ro.shop_id,
      COUNT(*) FILTER (
        WHERE ro.lane_status <> 'VOIDED'
          AND ro.created_at >= p_from
          AND ro.created_at <= p_to
      )::bigint AS ro_count,
      COUNT(*) FILTER (
        WHERE ro.lane_status IN (
          'INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'WAITING_PARTS',
          'IN_BAY', 'QC_ROAD_TEST', 'READY_PICKUP'
        )
      )::bigint AS open_wip_count
    FROM public.repair_orders ro
    JOIN auth_shops a ON a.shop_id = ro.shop_id
    GROUP BY ro.shop_id
  ),
  wip_value AS (
    SELECT
      ro.shop_id,
      COALESCE(SUM(li.line_subtotal_cents), 0)::bigint AS open_wip_cents
    FROM public.repair_orders ro
    JOIN auth_shops a ON a.shop_id = ro.shop_id
    JOIN public.line_items li ON li.ro_id = ro.id AND li.shop_id = ro.shop_id
    JOIN public.jobs j ON j.id = li.job_id AND j.shop_id = ro.shop_id
    WHERE ro.lane_status IN (
      'INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'WAITING_PARTS',
      'IN_BAY', 'QC_ROAD_TEST', 'READY_PICKUP'
    )
      AND j.approval_status <> 'DECLINED'
    GROUP BY ro.shop_id
  ),
  inv_stats AS (
    SELECT
      i.shop_id,
      COUNT(*)::bigint AS closed_invoice_count,
      COALESCE(SUM(i.grand_total_cents), 0)::bigint AS invoiced_total_cents,
      COALESCE(SUM(i.tax_cents), 0)::bigint AS sales_tax_collected_cents
    FROM public.invoices i
    JOIN auth_shops a ON a.shop_id = i.shop_id
    WHERE i.status <> 'VOIDED'
      AND i.finalized_at >= p_from
      AND i.finalized_at <= p_to
    GROUP BY i.shop_id
  ),
  line_stats AS (
    SELECT
      li.shop_id,
      COALESCE(SUM(li.line_subtotal_cents) FILTER (WHERE li.line_type = 'PART'), 0)::bigint AS parts_revenue_cents,
      COALESCE(SUM(
        ((ROUND(li.qty * 10000)::bigint * li.unit_cost_cents + 5000) / 10000)
      ) FILTER (WHERE li.line_type = 'PART'), 0)::bigint AS parts_cost_cents,
      COALESCE(SUM(li.line_subtotal_cents) FILTER (WHERE li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')), 0)::bigint AS labor_revenue_cents,
      COALESCE(SUM(ROUND(li.billed_hours * 100)::bigint) FILTER (WHERE li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')), 0)::bigint AS labor_billed_hundredths,
      COALESCE(SUM(
        CASE
          WHEN li.line_type = 'DISCOUNT' THEN -ABS(li.line_subtotal_cents)
          WHEN li.line_type = 'CORE_DEPOSIT' THEN 0
          ELSE li.line_subtotal_cents
        END
      ), 0)::bigint AS total_revenue_cents,
      COALESCE(SUM(
        CASE
          WHEN li.line_type IN ('DISCOUNT', 'CORE_DEPOSIT') THEN 0
          ELSE ((ROUND(li.qty * 10000)::bigint * li.unit_cost_cents + 5000) / 10000)
        END
      ), 0)::bigint AS total_cost_cents,
      COALESCE(SUM(ROUND(li.flagged_hours * 100)::bigint) FILTER (WHERE li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')), 0)::bigint AS line_flagged_hundredths
    FROM public.line_items li
    JOIN auth_shops a ON a.shop_id = li.shop_id
    JOIN public.repair_orders ro ON ro.id = li.ro_id AND ro.shop_id = li.shop_id
    JOIN public.jobs j ON j.id = li.job_id AND j.shop_id = li.shop_id
    WHERE ro.lane_status <> 'VOIDED'
      AND j.approval_status <> 'DECLINED'
      AND ro.created_at >= p_from
      AND ro.created_at <= p_to
    GROUP BY li.shop_id
  ),
  time_stats AS (
    SELECT
      t.shop_id,
      COALESCE(SUM(t.clocked_minutes) FILTER (WHERE t.entry_kind IN ('JOB_WORK', 'SHIFT_CLOCK')), 0)::bigint AS tech_clocked_minutes,
      COALESCE(SUM(ROUND(t.flagged_hours * 100)::bigint) FILTER (WHERE t.entry_kind IN ('FLAT_RATE_FLAG', 'FLAG_ADJUSTMENT')), 0)::bigint AS punch_flagged_hundredths
    FROM public.tech_time_entries t
    JOIN auth_shops a ON a.shop_id = t.shop_id
    WHERE t.started_at >= p_from
      AND t.started_at <= p_to
    GROUP BY t.shop_id
  ),
  stock_stats AS (
    SELECT
      ii.shop_id,
      COUNT(*)::bigint AS inventory_sku_count,
      COALESCE(SUM((ROUND(ii.qty_on_hand * 10000)::bigint * ii.avg_cost_cents + 5000) / 10000), 0)::bigint AS inventory_value_cents
    FROM public.inventory_items ii
    JOIN auth_shops a ON a.shop_id = ii.shop_id
    GROUP BY ii.shop_id
  ),
  transfer_in AS (
    SELECT
      t.to_shop_id AS shop_id,
      COUNT(*) FILTER (WHERE t.status IN ('REQUESTED', 'APPROVED', 'IN_TRANSIT'))::bigint AS inbound_open_count
    FROM public.inter_shop_transfers t
    JOIN auth_shops a ON a.shop_id = t.to_shop_id
    WHERE t.organization_id = p_org_id
    GROUP BY t.to_shop_id
  ),
  transfer_out AS (
    SELECT
      t.from_shop_id AS shop_id,
      COUNT(*) FILTER (WHERE t.status IN ('REQUESTED', 'APPROVED', 'IN_TRANSIT'))::bigint AS outbound_open_count
    FROM public.inter_shop_transfers t
    JOIN auth_shops a ON a.shop_id = t.from_shop_id
    WHERE t.organization_id = p_org_id
    GROUP BY t.from_shop_id
  )
  SELECT
    a.shop_id,
    a.shop_name,
    a.state_code,
    COALESCE(rs.ro_count, 0)::bigint AS ro_count,
    COALESCE(rs.open_wip_count, 0)::bigint AS open_wip_count,
    COALESCE(wv.open_wip_cents, 0)::bigint AS open_wip_cents,
    COALESCE(iv.closed_invoice_count, 0)::bigint AS closed_invoice_count,
    COALESCE(iv.invoiced_total_cents, 0)::bigint AS invoiced_total_cents,
    COALESCE(iv.sales_tax_collected_cents, 0)::bigint AS sales_tax_collected_cents,
    COALESCE(ls.parts_revenue_cents, 0)::bigint AS parts_revenue_cents,
    COALESCE(ls.parts_cost_cents, 0)::bigint AS parts_cost_cents,
    COALESCE(ls.labor_revenue_cents, 0)::bigint AS labor_revenue_cents,
    COALESCE(ls.labor_billed_hundredths, 0)::bigint AS labor_billed_hundredths,
    COALESCE(ls.total_revenue_cents, 0)::bigint AS total_revenue_cents,
    COALESCE(ls.total_cost_cents, 0)::bigint AS total_cost_cents,
    CASE
      WHEN COALESCE(ts.punch_flagged_hundredths, 0) > 0 THEN ts.punch_flagged_hundredths
      ELSE COALESCE(ls.line_flagged_hundredths, 0)
    END::bigint AS tech_flagged_hundredths,
    COALESCE(ts.tech_clocked_minutes, 0)::bigint AS tech_clocked_minutes,
    COALESCE(ss.inventory_sku_count, 0)::bigint AS inventory_sku_count,
    COALESCE(ss.inventory_value_cents, 0)::bigint AS inventory_value_cents,
    COALESCE(ti.inbound_open_count, 0)::bigint AS inbound_transfers_open_count,
    COALESCE(tout.outbound_open_count, 0)::bigint AS outbound_transfers_open_count
  FROM auth_shops a
  LEFT JOIN ro_stats rs ON rs.shop_id = a.shop_id
  LEFT JOIN wip_value wv ON wv.shop_id = a.shop_id
  LEFT JOIN inv_stats iv ON iv.shop_id = a.shop_id
  LEFT JOIN line_stats ls ON ls.shop_id = a.shop_id
  LEFT JOIN time_stats ts ON ts.shop_id = a.shop_id
  LEFT JOIN stock_stats ss ON ss.shop_id = a.shop_id
  LEFT JOIN transfer_in ti ON ti.shop_id = a.shop_id
  LEFT JOIN transfer_out tout ON tout.shop_id = a.shop_id
  ORDER BY a.shop_name ASC;
$$;

REVOKE ALL ON FUNCTION public.get_org_shop_rollup_metrics(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.get_org_shop_rollup_metrics(uuid, uuid, timestamptz, timestamptz) TO om_app;
```

### 2.2 Drizzle Schema Additions (`packages/db/src/schema.ts`)

Append Section `30. V1.23 Multi-Location Rollup & Inter-Shop Parts Transfers` to [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts) and include both tables in the `schema` export:
- `interShopTransfers = pgTable('inter_shop_transfers', ...)` using `bigint('total_cost_cents', { mode: 'bigint' })`, `organizationId`, `transferNumber`, `fromShopId`, `toShopId`, `status`, actor user columns, timestamps, and `cancelReason`.
- `interShopTransferLines = pgTable('inter_shop_transfer_lines', ...)` using `bigint(..., { mode: 'bigint' })` for `qtyRequestedMicro`, `qtyShippedMicro`, `qtyReceivedMicro`, `unitCostCents`, `lineCostCents`, plus `transferId`, `sourceStockItemId`, `destinationStockItemId`, `sku`, `brand`, `description`, `sortOrder`.
- Assert `getTableName(interShopTransfers) === 'inter_shop_transfers'` and `getTableName(interShopTransferLines) === 'inter_shop_transfer_lines'` in [packages/db/src/client.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.test.ts).

### 2.3 Standalone Idempotent Demo Seed (`seedV123MultiShopDemo`)

**Invariant:** `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) MUST have **`0` diff lines**.

Add `export interface SeedV123MultiShopDemoResult` and `export async function seedV123MultiShopDemo(poolOrClient: Pool | PoolClient, seed?: Partial<SeedResult>): Promise<SeedV123MultiShopDemoResult>` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), and call `await seedV123MultiShopDemo(pool, seed);` at the end of `seedGenuineMotorsDemoExtras(pool, seed)`.

`seedV123MultiShopDemo` idempotently seeds inside `orgAId`:
1. **Shop A2 (`Petaluma Branch`):**
   - Lookup by `(organization_id = orgAId, public_slug = 'genuine-motors-petaluma')` (or `name = 'Petaluma Branch'`).
   - If absent, inserts `shops` row inside `orgAId`: `name = 'Petaluma Branch'`, `public_slug = 'genuine-motors-petaluma'`, `phone = '+17075550144'`, `address = '1200 Petaluma Blvd N, Petaluma, CA 94952'`, `state_code = 'CA'`, `compliance_profile = 'CA_BAR'`, `state_reg_label = 'BAR ARD #'`, `state_reg_number = 'ARD-00319405'`, `timezone = 'America/Los_Angeles'`, `next_ro_number = 2001`, `next_invoice_number = 2001`.
   - Seeds default `tax_jurisdiction_profiles` (`Petaluma CA (Sonoma County) 9.00%`), `labor_matrices` (`Standard Petaluma Retail`, `17900`), and `parts_matrices` (`Standard Graduated Parts`, `COMPOUND_GRADUATED`, `4000` bps floor) if missing.
2. **Shop A & Shop A2 Role Grants (`user_shop_roles`, `ON CONFLICT (shop_id, user_id, role_id) DO NOTHING`):**
   - Grants `OWNER` on Shop A2 to `multiShopOwnerId` (`owner@multishop.local`).
   - Grants `SERVICE_ADVISOR` on Shop A2 to `advisorAId` (`advisor@shopa.local`).
   - Idempotently creates `parts@shopa.local` (`Sam Brooks`, `organization_id = orgAId`, `shop_id = shopAId`, `password_hash = '$argon2id$v=19$m=65536,t=3,p=4$dummyhashPartsA'`) and grants `PARTS_MANAGER` on **both** Shop A and Shop A2.
3. **Shop A2 Stockroom Items (`inventory_items`, `ON CONFLICT (shop_id, sku) DO NOTHING`):**
   - `ACD-17D1363CH` (`ACDelco Gold Ceramic Front Brake Pad Set`, bin `P-101`, `qty_on_hand = 2.0000`, `reorder_point = 2.0000`, `avg_cost_cents = 4600`, `default_retail_cents = 9800`)
   - `ACD-PF63` (`ACDelco GM Duraguard Spin-On Oil Filter`, bin `P-010`, `qty_on_hand = 4.0000`, `reorder_point = 6.0000`, `avg_cost_cents = 650`, `default_retail_cents = 1595`)
   - `MOB-5W30-DEX` (`Mobil 1 5W-30 Full Synthetic dexos1 (qt)`, bin `P-OIL`, `qty_on_hand = 24.0000`, `reorder_point = 12.0000`, `avg_cost_cents = 625`, `default_retail_cents = 1395`)
   - Records initial `OPENING_BALANCE` rows in `inventory_movements` if Shop A2 has `0` movements.
4. **Shop A2 Benchmark Revenue & WIP Sample (idempotent if Shop A2 has `0` ROs):**
   - Creates 1 retail customer (`Claire Bennett`), 1 vehicle (`2020 Subaru Forester`), 1 `CLOSED` RO (`ro_number = 2001`) + authorized `ro_revisions` + finalized `invoices` (`grand_total_cents = 48950`, `tax_cents = 2950`) + `line_items` (`PART` + `REPAIR_LABOR` `2.00h`) + 1 `IN_BAY` open WIP RO (`ro_number = 2002`) so Shop A2 displays live comparative metrics next to Shop A (`Genuine Motors`).
5. **Seeded Inter-Shop Transfer (`TRF-2026-001`):**
   - `ON CONFLICT (organization_id, transfer_number) DO NOTHING`: `from_shop_id = shopAId` (`Genuine Motors`), `to_shop_id = shopA2Id` (`Petaluma Branch`), `status = 'REQUESTED'`, `requested_by_user_id = advisorAId`, `notes = 'Branch stock replenishment for front brake job'`.
   - Line 1: `ACD-18A2802` (`Coated Front Brake Rotor`), `source_stock_item_id = Shop A's ACD-18A2802`, `qty_requested_micro = 20000` (`2.0000`), `unit_cost_cents = 5400`, `line_cost_cents = 10800`, `total_cost_cents = 10800`.

---

## 3. Stage 2A Contracts (`packages/contracts/src/v123.ts`) & Pure `BigInt` Finance (`packages/finance/src/enterprise.ts`)

### 3.1 Contracts (`packages/contracts/src/v123.ts` & `packages/contracts/src/enums.ts`)

1. In [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts), append `'TRANSFER_OUT'` and `'TRANSFER_IN'` to `InventoryMovementTypeValues`.
2. Export from `packages/contracts/src/v123.ts` and add `export * from './v123.js';` to [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts):
   - `InterShopTransferStatusValues = ['REQUESTED', 'APPROVED', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED'] as const`
   - `EnterpriseShopRollupMetricsSchema` & `EnterpriseConsolidatedRollupSchema` & `EnterpriseRollupResponseSchema`:
     - All monetary fields as integer cents (`aro_cents`, `invoiced_total_cents`, `parts_revenue_cents`, `parts_cost_cents`, `labor_revenue_cents`, `effective_labor_rate_cents`, `total_revenue_cents`, `total_cost_cents`, `open_wip_cents`, `inventory_value_cents`, `sales_tax_collected_cents`).
     - Basis-point integer ratios (`parts_gp_bps`, `total_gp_bps`, `tech_efficiency_bps`) + numeric display percentages (`parts_gp_percent`, `total_gp_percent`, `tech_efficiency_percent`).
   - `EnterpriseSourceStockItemDtoSchema`: `id`, `shop_id`, `sku`, `brand`, `description`, `bin_location`, `qty_on_hand`, `qty_reserved`, `qty_available`, `avg_cost_cents`, `default_retail_cents`.
   - `InterShopTransferLineDtoSchema` & `InterShopTransferDtoSchema` (includes `from_shop_name`, `to_shop_name`, `lines`).
   - Strict `.strict()` request body schemas:
     - `CreateInterShopTransferBodySchema`: `{ from_shop_id, to_shop_id, notes?, lines: [{ source_stock_item_id, qty_requested }] }` (`from_shop_id !== to_shop_id`, `1..50` lines, unique `source_stock_item_id`).
     - `ApproveInterShopTransferBodySchema`: `{ notes? }`.
     - `ShipInterShopTransferBodySchema`: `{ notes?, lines?: [{ line_id, qty_shipped }] }`.
     - `ReceiveInterShopTransferBodySchema`: `{ notes?, lines?: [{ line_id, qty_received, destination_bin_location? }] }`.
     - `CancelInterShopTransferBodySchema`: `{ reason }` (`min 2`, `max 500`).

### 3.2 Pure `BigInt` Enterprise & Transfer Math (`packages/finance/src/enterprise.ts`)

Export from `packages/finance/src/enterprise.ts` and re-export in [packages/finance/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/index.ts):

1. **`computeEnterpriseShopKpis(input: EnterpriseShopRawMetricsInput): EnterpriseShopKpisResult`**
   - Inputs (all `bigint`): `roCount`, `openWipCount`, `openWipCents`, `closedInvoiceCount`, `invoicedTotalCents`, `salesTaxCollectedCents`, `partsRevenueCents`, `partsCostCents`, `laborRevenueCents`, `laborBilledHundredths`, `totalRevenueCents`, `totalCostCents`, `techFlaggedHundredths`, `techClockedMinutes`, `inventorySkuCount`, `inventoryValueCents`.
   - Validates all count/revenue/cost/hours inputs are `>= 0n` (throws `FinanceMathError` on negative inputs).
   - Pure `BigInt` calculations:
     - `aroCents = closedInvoiceCount > 0n ? mulDivHalfUp(invoicedTotalCents, 1n, closedInvoiceCount) : 0n`
     - `partsGpBps = partsRevenueCents > 0n ? mulDivHalfUpSigned(partsRevenueCents - partsCostCents, BPS_SCALE, partsRevenueCents) : 0n`
     - `totalGpBps = totalRevenueCents > 0n ? mulDivHalfUpSigned(totalRevenueCents - totalCostCents, BPS_SCALE, totalRevenueCents) : 0n`
     - `effectiveLaborRateCents = laborBilledHundredths > 0n ? mulDivHalfUp(laborRevenueCents, 100n, laborBilledHundredths) : 0n`
     - `techEfficiencyBps = calculateEfficiencyBps(techFlaggedHundredths, techClockedMinutes)`
2. **`consolidateEnterpriseRollup(shops: readonly EnterpriseShopRawMetricsInput[]): EnterpriseConsolidatedRollupResult`**
   - Aggregates raw `BigInt` sums across all shops (`shopCount = shops.length`), then calls `computeEnterpriseShopKpis` on the summed raw metrics so consolidated ARO, Parts GP%, Total GP%, ELR, and Tech Efficiency% are exact weighted ratios.
3. **`computeTransferLineCostCents(qtyMicro: bigint, unitCostCents: bigint): bigint`**
   - Delegates to `calculateInventoryExtendedValueCents(qtyMicro, unitCostCents)`.
4. **`computeTransferInventoryWeightedAvgCostCents(input: WeightedMovingAverageCostInput): bigint`**
   - Delegates to `calculateWeightedMovingAverageCostCents(input)` from [packages/finance/src/inventory.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/inventory.ts).
5. **`computeStockConservationDelta(input: TransferStockConservationInput): TransferStockConservationResult`**
   - Validates `shippedMicro > 0n`, `shippedMicro <= sourceBeforeOnHandMicro - sourceBeforeReservedMicro` (throws `InsufficientStockError` otherwise), `0n <= receivedMicro <= shippedMicro` (throws `FinanceMathError` otherwise).
   - Computes `sourceAfterOnHandMicro = sourceBeforeOnHandMicro - shippedMicro`, `destAfterOnHandMicro = destBeforeOnHandMicro + receivedMicro`, and `varianceMicro = shippedMicro - receivedMicro` (`0n` when fully received, proving `sourceAfterOnHandMicro + destAfterOnHandMicro === sourceBeforeOnHandMicro + destBeforeOnHandMicro`).
6. **10,000-Run Property Test (`packages/finance/tests/enterprise.property.test.ts`):**
   - Uses `fast-check` with `{ numRuns: 10000 }` and Vitest timeout `25_000` ms.
   - Asserts exact additive total conservation across arbitrary shop arrays, weighted consolidated ratio bounds, weighted-average unit cost bounds (`min(existingAvg, receivedCost) <= newAvg <= max(existingAvg, receivedCost)`), and exact stockroom conservation on transfer ship/receive.

---

## 4. Stage 2B: Disjoint Backend API (`apps/api/src/routes/enterprise.ts`)

**Target Files (`api-builder`):**
- `apps/api/src/events.ts` (add `'enterprise.transfer_updated'` to `DomainEventType`)
- `apps/api/src/routes/enterprise.ts` (`registerEnterpriseRoutes(app, ctx)`)
- `apps/api/src/server.ts` (register `registerEnterpriseRoutes(app, ctx)`)
- `apps/api/tests/enterprise.test.ts`

### 4.1 Endpoints, RBAC & Cross-Org Protection Matrix

All routes require `requireAuth(request, ctx.config)` and validate caller memberships strictly within `session.organizationId` via `public.get_user_org_authorized_shops(session.userId, session.organizationId)`.

| Method & Path | Allowed Roles | `TECH` / Cross-Org | Core Behavior & Invariants |
| :--- | :--- | :--- | :--- |
| `GET /v1/enterprise/rollup` | `OWNER`, `MANAGER`, `BOOKKEEPER`, `PARTS_MANAGER` | `TECH` -> **`403`**; `SERVICE_ADVISOR` -> **`403`**; foreign `?shop_id=` or `?organization_id=` -> **`403 CROSS_ORG_FORBIDDEN`** | Calls `public.get_org_shop_rollup_metrics(session.userId, session.organizationId, fromIso, toIso)`. Computes per-shop KPIs & consolidated rollup via `packages/finance/src/enterprise.ts`. Supports `?format=csv` returning formula-safe RFC-4180 CSV via `serializeCsvRfc4180`. |
| `GET /v1/enterprise/transfers` | `OWNER`, `MANAGER`, `BOOKKEEPER`, `PARTS_MANAGER`, `SERVICE_ADVISOR` | `TECH` -> **`403`**; foreign `?shop_id=` -> **`403 CROSS_ORG_FORBIDDEN`** | Queries authorized org shops inside `runTenantTx(ctx, shopId, session.userId, ...)` (respecting dual-shop `FORCE RLS`), deduplicates by `id`, filters optional `?status=`, joins shop names & `inter_shop_transfer_lines`. |
| `GET /v1/enterprise/source-stock?shop_id=...` | `OWNER`, `MANAGER`, `BOOKKEEPER`, `PARTS_MANAGER`, `SERVICE_ADVISOR` | `TECH` -> **`403`**; foreign `shop_id` -> **`403 CROSS_ORG_FORBIDDEN`** | Verifies `shop_id` is in `get_user_org_authorized_shops` inside `session.organizationId`, then runs `runTenantTx(ctx, shopId, session.userId, ...)` to list `inventory_items` with computed `qty_available`. |
| `POST /v1/enterprise/transfers` | `OWNER`, `MANAGER`, `PARTS_MANAGER`, `SERVICE_ADVISOR` | `TECH` -> **`403`**; `BOOKKEEPER` -> **`403`**; foreign `from_shop_id` or `to_shop_id` -> **`403 CROSS_ORG_FORBIDDEN`** | Rejects `from_shop_id === to_shop_id` (`400`). Verifies both shops belong to `session.organizationId` and caller holds org shop membership. Inside `runTenantTx(ctx, from_shop_id, ...)`, locks source `inventory_items`, checks `available >= requested` (`409 INSUFFICIENT_STOCK`), snapshots `unit_cost_cents`, inserts `REQUESTED` transfer + lines + `audit_logs`, publishes `enterprise.transfer_updated` on both shops. |
| `POST /v1/enterprise/transfers/:id/approve` | `OWNER`, `MANAGER`, `PARTS_MANAGER` | `TECH` / `BOOKKEEPER` / `SERVICE_ADVISOR` -> **`403`** | Resolves transfer in caller's authorized org shops (`404` if not visible under RLS), verifies caller has `OWNER \| MANAGER \| PARTS_MANAGER` on `from_shop_id` (`403` otherwise), transitions `REQUESTED -> APPROVED` (`409` otherwise), writes `audit_logs`, publishes `enterprise.transfer_updated`. |
| `POST /v1/enterprise/transfers/:id/ship` | `OWNER`, `MANAGER`, `PARTS_MANAGER` | `TECH` / `BOOKKEEPER` / `SERVICE_ADVISOR` -> **`403`** | Inside `runTenantTx(ctx, from_shop_id, ...)`: locks transfer (`APPROVED -> IN_TRANSIT`, else `409`), locks lines & source `inventory_items` sorted, enforces `computeStockConservationDelta`, decrements `qty_on_hand`, inserts immutable `TRANSFER_OUT` `inventory_movements`, updates `qty_shipped_micro` & `total_cost_cents`, writes `audit_logs`, publishes `enterprise.transfer_updated` + `inventory.updated`. |
| `POST /v1/enterprise/transfers/:id/receive` | `OWNER`, `MANAGER`, `PARTS_MANAGER` | `TECH` / `BOOKKEEPER` / `SERVICE_ADVISOR` -> **`403`** | Inside `runTenantTx(ctx, to_shop_id, ...)`: locks transfer (`IN_TRANSIT -> RECEIVED`, else `409`), locks lines, enforces `0 <= qty_received <= qty_shipped` (`422 RECEIVED_EXCEEDS_SHIPPED`), locks/creates destination `inventory_items` by `(to_shop_id, sku)`, updates `qty_on_hand` + `avg_cost_cents` via `computeTransferInventoryWeightedAvgCostCents`, inserts immutable `TRANSFER_IN` `inventory_movements`, links `destination_stock_item_id`, writes `audit_logs`, publishes `enterprise.transfer_updated` + `inventory.updated`. |
| `POST /v1/enterprise/transfers/:id/cancel` | `OWNER`, `MANAGER`, `PARTS_MANAGER` | `TECH` / `BOOKKEEPER` / `SERVICE_ADVISOR` -> **`403`** | Allowed only in `REQUESTED` or `APPROVED` (`409 TRANSFER_ALREADY_IN_TRANSIT` if `IN_TRANSIT`). Sets `CANCELLED` + `cancel_reason`, writes `audit_logs`, publishes `enterprise.transfer_updated`. |

---

## 5. Stage 2B: Web UI (`apps/web` — `Z68`)

**Target Files (`counter-ui-builder`):**
- `apps/web/src/lib/api-client.ts` (add `enterpriseApi` + TypeScript DTOs for rollup, source stock, and inter-shop transfers)
- `apps/web/src/components/counter/CounterShell.tsx`:
  - Add `sectionLabel` for `pathname.startsWith('/counter/enterprise') ? 'Multi-Location Rollup & Transfers' : ...`.
  - Add `'Multi-Location'` entry in `shopOfficeLinks` (`href: '/counter/enterprise'`, `testId: 'nav-enterprise'`, `Icon: Building2`) filtered so it renders for `OWNER | MANAGER | BOOKKEEPER | PARTS_MANAGER`.
- `apps/web/src/app/(counter)/counter/enterprise/page.tsx`
- `apps/web/src/components/counter/enterprise/EnterpriseHubClient.tsx`

### 5.1 Multi-Location Workspace (`/counter/enterprise`, `data-testid="z68-enterprise-hub"`)

1. **Role Guard:** If signed-in user's `role_code` is not in `['OWNER', 'MANAGER', 'BOOKKEEPER', 'PARTS_MANAGER']` (e.g., `TECH` or `SERVICE_ADVISOR`), renders an inline `403` Access Restricted card (`data-testid="z68-enterprise-forbidden"`) and skips rollup/transfer queries.
2. **Header & Controls:**
   - Title: `Multi-Location Rollup & Transfers`
   - Period presets (`30D`, `90D`, `YTD`) + Shop Scope selector (`All Locations` or individual authorized shop)
   - **Export CSV** button (`data-testid="enterprise-export-csv-btn"`) downloading `/v1/enterprise/rollup?format=csv`.
3. **Executive KPI Ribbon (`data-testid="z68-kpi-ribbon"`, `tabular-nums`):**
   - 6 high-contrast KPI tiles: **Consolidated Revenue** (invoiced total + closed invoice count), **Consolidated ARO**, **Consolidated GP%** (Total GP% + Parts GP% subtext), **Effective Labor Rate (ELR)**, **Tech Efficiency %**, **Org Stockroom Value & Open WIP**.
4. **Side-by-Side Shop Benchmarking (`data-testid="z68-shop-benchmark"`):**
   - Side-by-side shop cards (`Genuine Motors`, `Petaluma Branch`) highlighting ARO, GP%, ELR, Tech Efficiency%, Open WIP, and Open Transfers.
   - Comparative Benchmarking Table (`overflow-x-auto` wrapper with responsive mobile card fallback so `0px` page overflow at `344px`/`720px`/`1440px`).
5. **Inter-Shop Parts Transfers (`data-testid="z68-transfers-section"`):**
   - **+ New Transfer** modal (`data-testid="enterprise-new-transfer-btn"`): choose `From Shop` -> dynamically fetches `/v1/enterprise/source-stock?shop_id=...` -> pick `To Shop`, select SKU(s) and quantity, submit `POST /v1/enterprise/transfers`.
   - Transfer queue showing `TRF-2026-001` and newly created transfers with status filter chips, line-item breakdown (`SKU`, `qty_requested / shipped / received`, unit cost, total cost), and contextual action buttons (`Approve`, `Ship`, `Receive`, `Cancel`) gated to `OWNER | MANAGER | PARTS_MANAGER`.

---

## 6. Stage 3 QA, RLS/EXPLAIN `< 15 ms`, Visual Close-Ups & `v0.23.0` Release Checklist

### 6.1 Database RLS, `SECURITY DEFINER` & EXPLAIN Latency Proofs (`tests/rls/`)
- **`tests/rls/rls-penetration.test.ts`:**
  1. Assert `inter_shop_transfers` and `inter_shop_transfer_lines` have `relrowsecurity = true` and `relforcerowsecurity = true`.
  2. Assert `om_portal` receives `42501` on direct `SELECT`, `INSERT`, `UPDATE`, `DELETE` on both tables AND on `EXECUTE` for `get_user_org_authorized_shops` and `get_org_shop_rollup_metrics`.
  3. Assert `om_app` dual-shop isolation: Shop A & Shop A2 both see Shop A <-> Shop A2 transfers; Shop B (`orgB`) sees `0` Org A transfers and gets `42501` on `INSERT`/`UPDATE`/`DELETE` targeting Org A transfers/lines.
  4. Assert unset/`''` `app.current_shop_id` never raises `22P02` and fails closed (`0` rows).
- **`tests/rls/security-definer-crypto.test.ts`:**
  1. Assert `get_user_org_authorized_shops` and `get_org_shop_rollup_metrics` have `prosecdef = true`, `search_path=pg_catalog, public`, `PUBLIC` revoked, `om_portal` revoked, `om_app` granted.
  2. Assert `multiShopOwner` calling `get_user_org_authorized_shops(multiShopOwnerId, orgAId)` and `get_org_shop_rollup_metrics(multiShopOwnerId, orgAId, ...)` ONLY sees Shop A & Shop A2 (never Shop B in `orgB`), `advisorA` calling with `orgBId` gets `0` rows, and `techA` calling `get_org_shop_rollup_metrics` gets `0` rows.
- **`tests/rls/explain-latency.test.ts`:**
  - Call `seedV123MultiShopDemo(pg.adminPool, pg.seed)`.
  - With `SET LOCAL enable_seqscan = off`, assert `Execution Time < 15 ms` and `0` `Seq Scan` across `idx_inter_shop_transfers_from_shop` / `idx_inter_shop_transfers_to_shop` (BitmapOr), `idx_inter_shop_transfers_org_created`, and `idx_inter_shop_transfer_lines_transfer`.

### 6.2 Unit, Property & API Integration Tests
- **`packages/contracts/tests/v123.test.ts`:** Zod `.strict()` validation, same-shop rejection, transfer line qty/uniqueness bounds.
- **`packages/finance/tests/enterprise.test.ts` & `packages/finance/tests/enterprise.property.test.ts`:**
  - Unit boundary tests (zero-invoice ARO `0n`, zero-hour ELR `0n`, weighted GP%, weighted-average transfer receiving cost, stock conservation failure on over-receive or insufficient unreserved stock).
  - **10,000-run `fast-check` property test** (`25_000` ms timeout) asserting zero cent drift and invariant conservation.
- **`apps/api/tests/enterprise.test.ts`:**
  - `GET /v1/enterprise/rollup`: JSON rollup accuracy across Shop A & Shop A2, `?format=csv` formula-injection neutralization (`=SUM`, `+`, `-`, `@` prefixed with `'`), `TECH` & `SERVICE_ADVISOR` `403`, cross-org `403` when querying Shop B.
  - Inter-shop transfers: `TECH` `403` on all enterprise routes, cross-org `403` when targeting Shop B, `409 INSUFFICIENT_STOCK` rollback on ship exceeding available qty, full `Create -> Approve -> Ship -> Receive` verifying exact atomic stockroom conservation (`delta_shopA + delta_shopA2 === 0`), immutable `TRANSFER_OUT` / `TRANSFER_IN` `inventory_movements`, weighted-average cost update on destination SKU, new SKU creation when destination SKU doesn't exist yet, and `Cancel` blocking once `IN_TRANSIT`.

### 6.3 Playwright E2E, `axe-core`, Responsive & Visual Close-Ups (`tests/e2e/stage25-v123.spec.ts`)
1. **Owner Rollup & Benchmarking (`/counter/enterprise`):**
   - Sign in via `demo-owner-login` (`owner@multishop.local`), click `nav-enterprise` (`Multi-Location`).
   - Verify Executive KPI Ribbon (`z68-kpi-ribbon`), side-by-side Shop Benchmarking (`Genuine Motors` and `Petaluma Branch`), and CSV Export download.
2. **Inter-Shop Transfer Workflow (`Create -> Approve -> Ship -> Receive`):**
   - Create a transfer from `Genuine Motors` to `Petaluma Branch` (selecting a stocked SKU via `/v1/enterprise/source-stock`), verify `REQUESTED` status, click **Approve**, click **Ship**, click **Receive**, verify `RECEIVED` status and updated stockroom balances.
3. **RBAC Guard Check:**
   - Sign in via `demo-tech-login`, confirm `nav-enterprise` is hidden and direct navigation to `/counter/enterprise` renders `z68-enterprise-forbidden`.
4. **Responsive & `axe-core` Sweep:**
   - Sweep `/counter/enterprise` across `1440px`, `720px`, and `344px` in both `daylight` and `underlift` themes (`0px` horizontal overflow, `0` `axe-core` violations).
5. **1:1 Cropped Visual Close-Ups (`saveLocatorCloseup`):**
   - `Z68-enterprise-rollup-light-1440.png`
   - `Z68-enterprise-benchmark-dark-1440.png`
   - `Z68-enterprise-transfers-light-1440.png`
   - `Z68-enterprise-mobile-344.png`
   - `Z68-closeup-transfer-workflow-dark.png`

### 6.4 `v0.23.0` Release Checklist
- [ ] `git diff packages/db/src/seed.ts` shows **`0` diff lines** inside `seedTwoShops()`.
- [ ] `pnpm typecheck` passes with `0` errors.
- [ ] `pnpm build` passes across all workspace packages and Next.js static/dynamic pages.
- [ ] `pnpm test` passes (including `enterprise.property.test.ts` 10,000 runs, `rls-penetration.test.ts`, `security-definer-crypto.test.ts`, `explain-latency.test.ts` `< 15 ms` / `0 Seq Scan`, and `enterprise.test.ts`).
- [ ] `pnpm --filter @openmechanic/e2e test:e2e` passes all specs including `stage25-v123.spec.ts` (`0` `axe-core` violations, `0px` overflow across `1440px`/`720px`/`344px`, and all `Z68-*.png` screenshots inspected).
- [ ] `DEBRAND_CLEAN` & `NO_SECRET_LITERALS` scans return `0` matches.
