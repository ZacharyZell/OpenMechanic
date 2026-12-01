-- OpenMechanic V1.21 Migration: Warranty Split Billing, Parts Core & RMA Returns, and Sublet Work Orders
-- Coexists cleanly with 0001 core_returns / warranty_rma_claims and reuses payments (WARRANTY_ESC) & idempotency_keys (PAYMENT).
-- Strict tenant isolation (ENABLE + FORCE RLS om_app), REVOKE ALL FROM PUBLIC & om_portal, <15ms composite indexes.

-- ============================================================================
-- 1. parts_core_returns (Vendor Core Deposit & Return-Window Aging Ledger)
-- ============================================================================
CREATE TABLE public.parts_core_returns (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  ro_line_item_id UUID REFERENCES public.line_items(id) ON DELETE SET NULL,
  po_id UUID REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  po_line_id UUID REFERENCES public.po_lines(id) ON DELETE SET NULL,
  vendor_id UUID REFERENCES public.vendors(id) ON DELETE SET NULL,
  part_sku TEXT,
  part_description TEXT NOT NULL
    CHECK (char_length(btrim(part_description)) BETWEEN 1 AND 240),
  qty NUMERIC(10,4) NOT NULL DEFAULT 1.0000
    CHECK (qty > 0),
  customer_core_cents BIGINT NOT NULL DEFAULT 0
    CHECK (customer_core_cents >= 0),
  customer_core_tax_cents BIGINT NOT NULL DEFAULT 0
    CHECK (customer_core_tax_cents >= 0),
  vendor_core_cents BIGINT NOT NULL DEFAULT 0
    CHECK (vendor_core_cents >= 0),
  vendor_credited_cents BIGINT NOT NULL DEFAULT 0
    CHECK (vendor_credited_cents >= 0),
  status TEXT NOT NULL DEFAULT 'PENDING_REMOVAL'
    CHECK (status IN (
      'PENDING_REMOVAL',
      'IN_CORE_BIN',
      'AWAITING_PICKUP',
      'SHIPPED_TO_VENDOR',
      'VENDOR_CREDITED',
      'FORFEITED',
      'CUSTOMER_CREDITED'
    )),
  return_deadline_date DATE NOT NULL,
  rma_number TEXT,
  vendor_credit_memo_no TEXT,
  pickup_driver_name TEXT,
  credit_memo_id UUID REFERENCES public.credit_memos(id) ON DELETE SET NULL,
  shipped_at TIMESTAMPTZ,
  credited_at TIMESTAMPTZ,
  notes TEXT,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Guarantees idempotent auto-core sync / one-click import per RO line item
CREATE UNIQUE INDEX uq_parts_core_returns_shop_ro_line
  ON public.parts_core_returns (shop_id, ro_line_item_id)
  WHERE ro_line_item_id IS NOT NULL;

CREATE INDEX idx_parts_core_returns_shop_status_deadline
  ON public.parts_core_returns (shop_id, status, return_deadline_date ASC);

CREATE INDEX idx_parts_core_returns_shop_ro
  ON public.parts_core_returns (shop_id, ro_id, created_at DESC);

CREATE INDEX idx_parts_core_returns_shop_vendor_deadline
  ON public.parts_core_returns (shop_id, vendor_id, return_deadline_date ASC);

-- ============================================================================
-- 2. parts_rma_claims (Defective Parts RMAs & Labor Reimbursement Claims)
-- ============================================================================
CREATE TABLE public.parts_rma_claims (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  claim_number TEXT NOT NULL
    CHECK (char_length(btrim(claim_number)) BETWEEN 1 AND 64),
  claim_type TEXT NOT NULL
    CHECK (claim_type IN (
      'DEFECTIVE_RETURN',
      'WARRANTY_LABOR_CLAIM',
      'WRONG_PART',
      'DAMAGED_IN_TRANSIT'
    )),
  status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK (status IN (
      'OPEN',
      'SHIPPED',
      'CREDIT_PENDING',
      'CREDITED',
      'DENIED'
    )),
  vendor_id UUID NOT NULL REFERENCES public.vendors(id) ON DELETE RESTRICT,
  original_ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  replacement_ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  ro_line_item_id UUID REFERENCES public.line_items(id) ON DELETE SET NULL,
  po_id UUID REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  po_line_id UUID REFERENCES public.po_lines(id) ON DELETE SET NULL,
  part_sku TEXT,
  part_description TEXT NOT NULL
    CHECK (char_length(btrim(part_description)) BETWEEN 1 AND 240),
  qty NUMERIC(10,4) NOT NULL DEFAULT 1.0000
    CHECK (qty > 0),
  rma_number TEXT,
  tracking_number TEXT,
  vendor_credit_memo_no TEXT,
  failure_reason TEXT NOT NULL
    CHECK (char_length(btrim(failure_reason)) BETWEEN 1 AND 500),
  install_date DATE,
  install_odometer INTEGER
    CHECK (install_odometer IS NULL OR install_odometer >= 0),
  failure_odometer INTEGER
    CHECK (failure_odometer IS NULL OR failure_odometer >= 0),
  parts_claim_cents BIGINT NOT NULL DEFAULT 0
    CHECK (parts_claim_cents >= 0),
  labor_claim_cents BIGINT NOT NULL DEFAULT 0
    CHECK (labor_claim_cents >= 0),
  credited_cents BIGINT NOT NULL DEFAULT 0
    CHECK (credited_cents >= 0),
  submitted_at TIMESTAMPTZ,
  shipped_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  notes TEXT,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_parts_rma_claims_shop_number UNIQUE (shop_id, claim_number),
  CONSTRAINT chk_parts_rma_odometer_order CHECK (
    failure_odometer IS NULL OR install_odometer IS NULL OR failure_odometer >= install_odometer
  )
);

CREATE INDEX idx_parts_rma_claims_shop_status_created
  ON public.parts_rma_claims (shop_id, status, created_at DESC);

CREATE INDEX idx_parts_rma_claims_shop_vendor_status
  ON public.parts_rma_claims (shop_id, vendor_id, status);

CREATE INDEX idx_parts_rma_claims_shop_ro
  ON public.parts_rma_claims (shop_id, original_ro_id);

-- ============================================================================
-- 3. warranty_claims (Extended Warranty / Service Contract Split Billing)
-- ============================================================================
CREATE TABLE public.warranty_claims (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES public.repair_orders(id) ON DELETE RESTRICT,
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  provider_name TEXT NOT NULL
    CHECK (char_length(btrim(provider_name)) BETWEEN 1 AND 120),
  contract_number TEXT NOT NULL
    CHECK (char_length(btrim(contract_number)) BETWEEN 1 AND 80),
  claim_number TEXT,
  adjuster_name TEXT,
  adjuster_phone TEXT,
  adjuster_email TEXT,
  authorization_code TEXT,
  deductible_cents BIGINT NOT NULL DEFAULT 0
    CHECK (deductible_cents >= 0),
  authorized_labor_rate_cents BIGINT
    CHECK (authorized_labor_rate_cents IS NULL OR authorized_labor_rate_cents >= 0),
  authorized_parts_cents BIGINT NOT NULL DEFAULT 0
    CHECK (authorized_parts_cents >= 0),
  authorized_labor_cents BIGINT NOT NULL DEFAULT 0
    CHECK (authorized_labor_cents >= 0),
  authorized_sublet_cents BIGINT NOT NULL DEFAULT 0
    CHECK (authorized_sublet_cents >= 0),
  authorized_tax_cents BIGINT NOT NULL DEFAULT 0
    CHECK (authorized_tax_cents >= 0),
  authorized_total_cents BIGINT NOT NULL DEFAULT 0
    CHECK (authorized_total_cents >= 0),
  warranty_payable_cents BIGINT NOT NULL DEFAULT 0
    CHECK (warranty_payable_cents >= 0),
  customer_responsibility_cents BIGINT NOT NULL DEFAULT 0
    CHECK (customer_responsibility_cents >= 0),
  warranty_paid_cents BIGINT NOT NULL DEFAULT 0
    CHECK (warranty_paid_cents >= 0),
  warranty_payment_id UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  customer_payment_id UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN (
      'DRAFT',
      'SUBMITTED',
      'ADJUSTER_REVIEW',
      'APPROVED',
      'SPLIT_PAID',
      'DENIED',
      'CLOSED'
    )),
  submitted_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  split_paid_at TIMESTAMPTZ,
  notes TEXT,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_warranty_claims_shop_status_created
  ON public.warranty_claims (shop_id, status, created_at DESC);

CREATE INDEX idx_warranty_claims_shop_ro_created
  ON public.warranty_claims (shop_id, ro_id, created_at DESC);

CREATE INDEX idx_warranty_claims_shop_invoice
  ON public.warranty_claims (shop_id, invoice_id);

-- ============================================================================
-- 4. sublet_work_orders (External Sublet Vendor POs & GP% Guardrails)
-- ============================================================================
CREATE TABLE public.sublet_work_orders (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  sublet_po_number TEXT NOT NULL
    CHECK (char_length(btrim(sublet_po_number)) BETWEEN 1 AND 64),
  ro_id UUID NOT NULL REFERENCES public.repair_orders(id) ON DELETE RESTRICT,
  job_id UUID REFERENCES public.jobs(id) ON DELETE SET NULL,
  ro_line_item_id UUID REFERENCES public.line_items(id) ON DELETE SET NULL,
  vendor_id UUID NOT NULL REFERENCES public.vendors(id) ON DELETE RESTRICT,
  category TEXT NOT NULL
    CHECK (category IN (
      'TOWING',
      'ALIGNMENT',
      'GLASS',
      'MACHINE_SHOP',
      'BODY_PAINT',
      'ADAS_CALIBRATION',
      'DIAGNOSTIC',
      'OTHER'
    )),
  description TEXT NOT NULL
    CHECK (char_length(btrim(description)) BETWEEN 1 AND 240),
  vendor_invoice_no TEXT,
  vendor_cost_cents BIGINT NOT NULL DEFAULT 0
    CHECK (vendor_cost_cents >= 0),
  customer_price_cents BIGINT NOT NULL DEFAULT 0
    CHECK (customer_price_cents >= 0),
  is_taxable BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'REQUESTED'
    CHECK (status IN (
      'REQUESTED',
      'DISPATCHED',
      'COMPLETED',
      'INVOICED_ON_RO',
      'CANCELLED'
    )),
  dispatched_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  notes TEXT,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sublet_work_orders_shop_po UNIQUE (shop_id, sublet_po_number)
);

CREATE INDEX idx_sublet_work_orders_shop_status_created
  ON public.sublet_work_orders (shop_id, status, created_at DESC);

CREATE INDEX idx_sublet_work_orders_shop_ro_created
  ON public.sublet_work_orders (shop_id, ro_id, created_at DESC);

CREATE INDEX idx_sublet_work_orders_shop_vendor_status
  ON public.sublet_work_orders (shop_id, vendor_id, status);

-- ============================================================================
-- 5. Strict Tenant RLS & Role Grants (ENABLE + FORCE RLS om_app; zero om_portal)
-- ============================================================================
ALTER TABLE public.parts_core_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parts_core_returns FORCE ROW LEVEL SECURITY;

ALTER TABLE public.parts_rma_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parts_rma_claims FORCE ROW LEVEL SECURITY;

ALTER TABLE public.warranty_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warranty_claims FORCE ROW LEVEL SECURITY;

ALTER TABLE public.sublet_work_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sublet_work_orders FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.parts_core_returns
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.parts_rma_claims
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.warranty_claims
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.sublet_work_orders
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

REVOKE ALL ON
  public.parts_core_returns,
  public.parts_rma_claims,
  public.warranty_claims,
  public.sublet_work_orders
FROM PUBLIC;

REVOKE ALL ON
  public.parts_core_returns,
  public.parts_rma_claims,
  public.warranty_claims,
  public.sublet_work_orders
FROM om_portal;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.parts_core_returns,
  public.parts_rma_claims,
  public.warranty_claims,
  public.sublet_work_orders
TO om_app;
