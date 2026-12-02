-- OpenMechanic V1.25 Migration: Dad-Proof UX Hardening (Z70)
-- 1. Single-active SHIFT_CLOCK and break partial unique indexes on tech_time_entries.
-- 2. Reconcile retail customers.net_terms_days = payment_terms_days.
-- 3. Create kiosk_walkaround_photos with strict 22P02-safe ENABLE + FORCE RLS (om_app only).
-- 4. Update get_org_shop_rollup_metrics to count completed labor only when clocked work exists.

-- ============================================================================
-- 1. Single-Active Shift & Break Partial Unique Indexes (tech_time_entries)
-- ============================================================================
WITH ranked_shifts AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY shop_id, tech_user_id
      ORDER BY started_at DESC, id DESC
    ) AS rn
  FROM public.tech_time_entries
  WHERE ended_at IS NULL
    AND entry_kind = 'SHIFT_CLOCK'
    AND is_locked_for_payroll = false
)
UPDATE public.tech_time_entries t
SET ended_at = COALESCE(t.ended_at, t.started_at),
    clocked_minutes = COALESCE(t.clocked_minutes, 0)
FROM ranked_shifts r
WHERE t.id = r.id
  AND r.rn > 1;

WITH ranked_breaks AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY shop_id, tech_user_id
      ORDER BY started_at DESC, id DESC
    ) AS rn
  FROM public.tech_time_entries
  WHERE ended_at IS NULL
    AND entry_kind IN ('NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK')
    AND is_locked_for_payroll = false
)
UPDATE public.tech_time_entries t
SET ended_at = COALESCE(t.ended_at, t.started_at),
    clocked_minutes = COALESCE(t.clocked_minutes, 0)
FROM ranked_breaks r
WHERE t.id = r.id
  AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_tech_time_entries_single_active_shift
  ON public.tech_time_entries (shop_id, tech_user_id)
  WHERE ended_at IS NULL AND entry_kind = 'SHIFT_CLOCK';

CREATE UNIQUE INDEX IF NOT EXISTS uq_tech_time_entries_single_active_break
  ON public.tech_time_entries (shop_id, tech_user_id)
  WHERE ended_at IS NULL AND entry_kind IN ('NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK');

-- ============================================================================
-- 2. Reconcile Retail Customer Payment Terms (payment_terms_days -> net_terms_days)
-- ============================================================================
UPDATE public.customers
SET net_terms_days = payment_terms_days
WHERE customer_type = 'RETAIL'
  AND COALESCE(is_fleet, false) = false
  AND net_terms_days IS DISTINCT FROM payment_terms_days;

-- ============================================================================
-- 3. Public Kiosk Walkaround Photo Blobs (om_app FORCE RLS, zero om_portal grants)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.kiosk_walkaround_photos (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL
    CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size INTEGER NOT NULL
    CHECK (byte_size > 0 AND byte_size <= 2097152),
  blob_bytes BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_kiosk_walkaround_photos_shop_created
  ON public.kiosk_walkaround_photos (shop_id, created_at DESC);

ALTER TABLE public.kiosk_walkaround_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kiosk_walkaround_photos FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.kiosk_walkaround_photos;
CREATE POLICY tenant_isolation ON public.kiosk_walkaround_photos
  FOR ALL TO om_app
  USING (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

REVOKE ALL ON public.kiosk_walkaround_photos FROM PUBLIC, om_portal;
GRANT SELECT, INSERT, DELETE ON public.kiosk_walkaround_photos TO om_app;

-- ============================================================================
-- 4. Fix get_org_shop_rollup_metrics Open-Estimate Flagged-Hour Inflation
-- ============================================================================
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
      COALESCE(
        SUM(ROUND(li.flagged_hours * 100)::bigint) FILTER (
          WHERE li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')
            AND j.work_status = 'COMPLETED'
            AND ro.lane_status IN ('IN_BAY', 'QC_ROAD_TEST', 'READY_PICKUP', 'INVOICED', 'CLOSED')
        ),
        0
      )::bigint AS completed_line_flagged_hundredths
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
      WHEN COALESCE(ts.tech_clocked_minutes, 0) > 0 THEN COALESCE(ls.completed_line_flagged_hundredths, 0)
      ELSE 0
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
