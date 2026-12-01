-- OpenMechanic V1.23 Migration: Multi-Location Rollup & Inter-Shop Parts Transfers
-- Strict dual-shop FORCE RLS (om_app only when app.current_shop_id IN (from_shop_id, to_shop_id))
-- with 22P02-safe UUID regex CASE guard, same-organization composite FK guard,
-- hardened SECURITY DEFINER rollup RPCs, inventory_movements TRANSFER_OUT/TRANSFER_IN support,
-- and <15ms composite indexes.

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

-- Using explicit OR + UUID-regex CASE guard allows BitmapOr index scans and prevents 22P02 on non-UUID settings
CREATE POLICY tenant_isolation ON public.inter_shop_transfers
  FOR ALL TO om_app
  USING (
    from_shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
    OR to_shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    from_shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
    OR to_shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

CREATE POLICY tenant_isolation ON public.inter_shop_transfer_lines
  FOR ALL TO om_app
  USING (
    EXISTS (
      SELECT 1 FROM public.inter_shop_transfers t
      WHERE t.id = inter_shop_transfer_lines.transfer_id
        AND (
          t.from_shop_id = (
            CASE
              WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
              ELSE NULL::uuid
            END
          )
          OR t.to_shop_id = (
            CASE
              WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
              ELSE NULL::uuid
            END
          )
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.inter_shop_transfers t
      WHERE t.id = inter_shop_transfer_lines.transfer_id
        AND (
          t.from_shop_id = (
            CASE
              WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
              ELSE NULL::uuid
            END
          )
          OR t.to_shop_id = (
            CASE
              WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
              ELSE NULL::uuid
            END
          )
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
