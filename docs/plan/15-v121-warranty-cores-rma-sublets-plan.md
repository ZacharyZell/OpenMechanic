# OpenMechanic V1.21 Architecture & Implementation Plan: Warranty Split Billing, Parts Core & RMA Returns, and Sublet Vendor Manager (`v0.21.0` / `Z66`)

> **Owner:** V1.21 Architect (`@v121-architect`)  
> **Target Release:** OpenMechanic V1.21 (`v0.21.0`)  
> **Stage:** V1.21 Stage 1 Strategic Architecture & Contract Freeze (Gate 1 Target)  
> **Reference Codebase Inspected:**
> - [packages/db/migrations/0001_initial_schema.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0001_initial_schema.sql)
> - [packages/db/migrations/0002_rls_and_triggers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0002_rls_and_triggers.sql)
> - [packages/db/migrations/0020_fleet_portal_and_pm.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0020_fleet_portal_and_pm.sql)
> - [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts)
> - [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts)
> - [packages/db/src/client.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.test.ts)
> - [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts)
> - [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts)
> - [packages/contracts/src/v115.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v115.ts)
> - [packages/contracts/tests/contracts.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/tests/contracts.test.ts)
> - [packages/finance/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/index.ts)
> - [packages/finance/src/cores.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/cores.ts)
> - [packages/finance/src/ledger.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/ledger.ts)
> - [packages/finance/src/state-machines.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/state-machines.ts)
> - [packages/finance/tests/finance.property.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/tests/finance.property.test.ts)
> - [apps/api/src/auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts)
> - [apps/api/src/events.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/events.ts)
> - [apps/api/src/server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts)
> - [apps/api/src/qbo-service.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/qbo-service.ts)
> - [apps/api/src/routes/parts.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/parts.ts)
> - [apps/api/src/routes/invoices-exports.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/invoices-exports.ts)
> - [apps/api/src/routes/accounting-sync.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/accounting-sync.ts)
> - [apps/api/src/routes/repair-orders.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/repair-orders.ts)
> - [apps/web/src/components/counter/CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx)
> - [apps/web/src/components/counter/RoModals.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/RoModals.tsx)
> - [apps/web/src/app/(counter)/counter/ro/[id]/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/ro/%5Bid%5D/page.tsx)
> - [apps/web/src/app/(counter)/counter/parts/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/parts/page.tsx)

---

## 1. Executive Summary & V1.21 Invariants

OpenMechanic V1.21 (`v0.21.0`, UI milestone `Z66`) delivers an integrated **Warranty Split Billing, Parts Core & RMA Returns, and Sublet Vendor Manager** hub designed for independent auto repair shops handling extended service contracts, vendor core deposits with return windows, defective parts/labor reimbursement claims, and outside sublet POs:

1. **PostgreSQL 17 Schema, RLS & Idempotent Demo Seed (`0021_warranty_cores_rma_and_sublets.sql` + `packages/db/src/schema.ts` + `packages/db/src/seed.ts`):**
   - Adds four strictly tenant-scoped tables: `parts_core_returns`, `parts_rma_claims`, `warranty_claims`, and `sublet_work_orders`.
   - **Backward-Compatible Coexistence:** Leaves `0001_initial_schema.sql` tables (`core_returns`, `warranty_rma_claims`, `payments`, `credit_memos`, `idempotency_keys`) and existing `/v1/core-returns` routes 100% intact so zero existing V1.x tests regress.
   - Enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app`), `REVOKE ALL FROM PUBLIC, om_portal`, and `< 15 ms` composite indexes (`0` `Seq Scan`).
   - **Post-Seed Isolation:** `0` diff lines in `seedTwoShops()`; adds standalone idempotent `seedV121WarrantyCoreDemo(poolOrClient, seed)`.
2. **Strict Contracts & Pure `BigInt` Finance Engine (`packages/contracts/src/v121.ts`, `packages/finance/src/warranty-cores.ts`):**
   - Pure Zod `.strict()` DTOs and request schemas in `packages/contracts/src/v121.ts` (preserving `IdempotencyScopeValues` length `11` and `QboCoaMappingSchema` `8` slots in `enums.ts` and `v115.ts` so existing contract test assertions remain green).
   - Pure `BigInt` integer-cent financial math in `packages/finance/src/warranty-cores.ts`:
     - `computeWarrantyInvoiceSplit`: enforces the ironclad split-billing invariant `warrantyPayableCents + customerPayableCents === grandTotalCents`.
     - `evaluateCoreAgingStatus`: deterministic UTC calendar day aging (`OVERDUE`, `EXPIRING_7D`, `OPEN`, `CREDITED`, `FORFEITED`).
     - `computeRmaClaimVariance`: parts + labor claim vs credited recovery variance and basis-point recovery rate.
     - `computeSubletMargin`: vendor cost vs customer price GP%, profit cents, and GP floor guardrail.
   - Includes a **10,000-run `fast-check` property test** with `25_000` ms timeout verifying zero cent drift across all invariants.
3. **Disjoint Backend API (`apps/api/src/routes/warranty-cores-sublets.ts`):**
   - Strict RBAC (`TECH` receives `403 FORBIDDEN` on claims, credits, warranty split-pay, and sublet financial writes; `OWNER | MANAGER | SERVICE_ADVISOR | PARTS_MANAGER | BOOKKEEPER` hold domain-appropriate permissions).
   - One-click / automatic RO core sync into `parts_core_returns`, RMA claim lifecycle + recovery tracking, atomic warranty split-payment posting (`WARRANTY_ESC` + optional customer share in `payments`, `calculateInvoiceBalance`, `audit_logs`, idempotent `PAYMENT` scope, and QBO COA mapping hook via `qbo_sync_settings`), and sublet work order RO line syncing (`SUBLET`).
4. **Web Counter Hub & RO Inline Summary (`apps/web` — `Z66`):**
   - Dedicated `/counter/warranties` hub (`Warranty, Cores & Sublets` sidebar nav item `nav-warranties` with 4 tabs: **Parts Cores & Aging**, **Defective RMAs & Labor Claims**, **Extended Warranty Claims & Split Billing**, **Sublet Work Orders**).
   - Bidirectional cross-links on `/counter/parts` (`parts-open-warranties-hub`).
   - Inline **Warranty Claim & Sublet Summary** card (`z66-ro-warranty-sublet-summary`) on `/counter/ro/[id]`.

### Explicit Anti-Regression & Safety Invariants
- **Zero `seedTwoShops()` Edits:** `0` diff lines in `seedTwoShops()`; all V1.21 demo rows live exclusively in `seedV121WarrantyCoreDemo()`.
- **Zero Existing Enum / QBO Slot Breakage:** Existing tests (`packages/contracts/tests/contracts.test.ts` & `v120.test.ts`) assert exact lengths/values for `IdempotencyScopeValues` (`11` items, already includes `'PAYMENT'`) and `QboCoaMappingSchema` (`8` slots, already includes `clearingBankAccount`, `subletSalesAccount`, `coreLiabilityAccount`), and `payments.tender_type` already includes `'WARRANTY_ESC'` with `payments.provider` supporting `'ACH' | 'CHECK' | 'MANUAL_TERMINAL' | 'CARD'`. V1.21 reuses those canonical primitives without breaking existing contract assertions.
- **`BigInt` Integer-Cent Math:** Zero IEEE-754 dollar floats anywhere in `packages/finance/src/warranty-cores.ts` or backend ledger math.
- **`DEBRAND_CLEAN`:** Zero occurrences of banned legacy brand strings in any file.

---

## 2. Stage 2A: Migration `0021_warranty_cores_rma_and_sublets.sql`, Drizzle Schema & Seed

**Target Files (`db-builder`):**
- `packages/db/migrations/0021_warranty_cores_rma_and_sublets.sql`
- `packages/db/src/schema.ts` (append Section 28 tables + export from `schema`)
- `packages/db/src/seed.ts` (add `seedV121WarrantyCoreDemo` ONLY; `0` diff lines in `seedTwoShops`)
- `packages/db/src/client.test.ts` (assert Drizzle table exports for all 4 new tables)

### 2.1 Exact Migration SQL (`packages/db/migrations/0021_warranty_cores_rma_and_sublets.sql`)

```sql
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
```

### 2.2 Drizzle Schema Additions (`packages/db/src/schema.ts`)

Append Section `28. V1.21 Warranty Split Billing, Parts Core & RMA Returns, and Sublet Work Orders` to [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts):
- `partsCoreReturns = pgTable('parts_core_returns', ...)` using `bigint(..., { mode: 'bigint' })` for `customerCoreCents`, `customerCoreTaxCents`, `vendorCoreCents`, `vendorCreditedCents`, `numeric('qty', { precision: 10, scale: 4 })`, and `date('return_deadline_date')`.
- `partsRmaClaims = pgTable('parts_rma_claims', ...)` using `bigint(..., { mode: 'bigint' })` for `partsClaimCents`, `laborClaimCents`, `creditedCents`.
- `warrantyClaims = pgTable('warranty_claims', ...)` using `bigint(..., { mode: 'bigint' })` for `deductibleCents`, `authorizedLaborRateCents`, `authorizedPartsCents`, `authorizedLaborCents`, `authorizedSubletCents`, `authorizedTaxCents`, `authorizedTotalCents`, `warrantyPayableCents`, `customerResponsibilityCents`, `warrantyPaidCents`.
- `subletWorkOrders = pgTable('sublet_work_orders', ...)` using `bigint(..., { mode: 'bigint' })` for `vendorCostCents`, `customerPriceCents`.
- Include all 4 tables in the exported `schema` object in `packages/db/src/schema.ts` (which is re-exported by `packages/db/src/index.ts`) and assert `getTableName(...)` for all 4 in `packages/db/src/client.test.ts`.

### 2.3 Standalone Idempotent Demo Seed (`seedV121WarrantyCoreDemo`)

**Invariant:** `seedTwoShops()` MUST have **`0` diff lines**.

Add `export interface SeedV121WarrantyCoreDemoResult` and `export async function seedV121WarrantyCoreDemo(poolOrClient: Pool | PoolClient, seed: SeedResult): Promise<SeedV121WarrantyCoreDemoResult>` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), and invoke `await seedV121WarrantyCoreDemo(pool, seed);` at the end of `seedGenuineMotorsDemoExtras(pool, seed)` (matching `seedV120FleetDemo` at [seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts#L3111)).

`seedV121WarrantyCoreDemo` idempotently seeds for Shop A (`Genuine Motors`):
1. **Vendors Lookup / Sublet Vendor Setup:**
   - Reuses Shop A's existing `vendorAId` (`ACDelco / Bay Area GM Parts`), `NAPA Auto Parts — Novato`, and `Worldpac Bay Area` from `vendors`.
   - Idempotently creates sublet vendor `'North Bay Alignment & Calibration'` (`account_number = 'NBAC-94949'`, `adapter_type = 'MANUAL'`, `payment_terms = 'Net 15'`) if missing.
2. **Shop A Warranty & Sublet Demo RO + Finalized Invoice:**
   - Idempotently finds or creates RO `#1103` (or next free `ro_number >= 1103`, `lane_status = 'INVOICED'`, customer `Elena Vance` / `seed.customerAId`, vehicle `seed.vehicleAId`) with:
     - Authorized job `'Extended Warranty Powertrain & Alignment Repair'` (`approval_status = 'AUTHORIZED'`, `work_status = 'COMPLETED'`),
     - Line items:
       1. `PART` (`OEM`, `'ACDelco Remanufactured High-Output Alternator'`, `sku = 'ALT-GM-160A'`, `qty = 1`, `unit_cost_cents = 31500`, `unit_price_cents = 54000`, `core_cost_cents = 5500`, `core_price_cents = 5500`, `line_subtotal_cents = 59500`, `is_taxable = true`, `tax_category = 'PARTS'`),
       2. `REPAIR_LABOR` (`'Alternator & Drive Belt Replacement'`, `billed_hours = 3.00`, `labor_rate_cents = 18500`, `unit_price_cents = 18500`, `line_subtotal_cents = 55500`, `is_taxable = false`, `tax_category = 'LABOR'`),
       3. `SUBLET` (`'4-Wheel Laser Alignment & Steering Angle Calibration'`, `vendor_id = northBayAlignmentVendorId`, `unit_cost_cents = 9500`, `unit_price_cents = 16500`, `line_subtotal_cents = 16500`, `is_taxable = false`, `tax_category = 'SUBLET'`),
     - Authorized `ro_revisions` (`status = 'AUTHORIZED'`) + `authorization_events` (`channel = 'IN_PERSON_SIGN'`) + finalized `invoices` row (`status = 'OPEN'`, `parts_subtotal_cents = 54000`, `cores_subtotal_cents = 5500`, `labor_subtotal_cents = 55500`, `sublet_subtotal_cents = 16500`, `tax_cents = 5504`, `grand_total_cents = 137004`, `amount_paid_cents = 0`, `balance_due_cents = 137004`).
3. **3 Realistic `parts_core_returns` Rows (spanning `OVERDUE`, `EXPIRING_7D`, `OPEN`):**
   - **Overdue (`OVERDUE`):** `part_sku = 'ALT-GM-160A'`, `part_description = 'ACDelco Reman Alternator Core (160A)'`, `customer_core_cents = 5500`, `customer_core_tax_cents = 509`, `vendor_core_cents = 5500`, `status = 'IN_CORE_BIN'`, `return_deadline_date = CURRENT_DATE - 7`, linked to `roId` and the `PART` line item (idempotent via `uq_parts_core_returns_shop_ro_line`).
   - **Expiring 7 Days (`EXPIRING_7D`):** `part_sku = 'STR-22841'`, `part_description = 'Reman Electric Steering Rack Core'`, `customer_core_cents = 12500`, `customer_core_tax_cents = 1156`, `vendor_core_cents = 12500`, `status = 'AWAITING_PICKUP'`, `return_deadline_date = CURRENT_DATE + 3`, `pickup_driver_name = 'D. Ortiz (NAPA Route)'`, linked to `NAPA Auto Parts — Novato` (idempotent by `(shop_id, part_sku, part_description)`).
   - **Open (`OPEN`):** `part_sku = 'ACD-48AGM'`, `part_description = 'Group 48 AGM Battery Core'`, `customer_core_cents = 2200`, `customer_core_tax_cents = 204`, `vendor_core_cents = 2200`, `status = 'SHIPPED_TO_VENDOR'`, `rma_number = 'CORE-RMA-8841'`, `return_deadline_date = CURRENT_DATE + 21`, linked to `vendorAId`.
4. **1 Defective RMA & Labor Claim (`parts_rma_claims`):**
   - `claim_number = 'RMA-2026-0412'`, `claim_type = 'WARRANTY_LABOR_CLAIM'`, `status = 'CREDIT_PENDING'`, `vendor_id = worldpacVendorId`, `original_ro_id = roId`, `part_sku = 'WP-BOSCH-HPFP'`, `part_description = 'Bosch High-Pressure Fuel Pump (Defective Out-of-Box)'`, `rma_number = 'WP-RMA-77491'`, `tracking_number = '1Z999AA10192837465'`, `failure_reason = 'Internal check-valve bleed-down causing extended hot crank immediately post-install'`, `install_odometer = 48100`, `failure_odometer = 48112`, `parts_claim_cents = 42500`, `labor_claim_cents = 27750`, `credited_cents = 0` (`ON CONFLICT (shop_id, claim_number) DO NOTHING`).
5. **1 Extended Warranty Claim Awaiting Split Pay (`warranty_claims`):**
   - `ro_id = roId`, `invoice_id = invoiceId`, `provider_name = 'Assurant Vehicle Care'`, `contract_number = 'AVC-9941820'`, `claim_number = 'CLM-2026-7710'`, `adjuster_name = 'Marcus Bell'`, `adjuster_phone = '+18005550174'`, `adjuster_email = 'claims@assurant-demo.example'`, `authorization_code = 'AUTH-AVC-4402'`, `deductible_cents = 10000`, `authorized_labor_rate_cents = 17500`, `authorized_parts_cents = 54000`, `authorized_labor_cents = 52500`, `authorized_sublet_cents = 16500`, `authorized_tax_cents = 5504`, `authorized_total_cents = 128504`, `warranty_payable_cents = 118504`, `customer_responsibility_cents = 18500` (`118504 + 18500 === 137004` grand total!), `warranty_paid_cents = 0`, `status = 'APPROVED'` (idempotent check by `(shop_id, contract_number, claim_number)`).
6. **1 Sublet Work Order (`sublet_work_orders`):**
   - `sublet_po_number = 'SUB-2026-019'`, `ro_id = roId`, `ro_line_item_id = subletLineItemId`, `vendor_id = northBayAlignmentVendorId`, `category = 'ALIGNMENT'`, `description = '4-Wheel Laser Alignment & Steering Angle Calibration'`, `vendor_invoice_no = 'NBAC-5510'`, `vendor_cost_cents = 9500`, `customer_price_cents = 16500`, `is_taxable = false`, `status = 'INVOICED_ON_RO'` (`ON CONFLICT (shop_id, sublet_po_number) DO NOTHING`).

---

## 3. Stage 2A Contracts (`packages/contracts/src/v121.ts`) & Pure `BigInt` Finance (`packages/finance/src/warranty-cores.ts`)

### 3.1 Contracts (`packages/contracts/src/v121.ts`)

Export all V1.21 schemas/types from `packages/contracts/src/v121.ts` and add `export * from './v121.js';` to [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts):

- **Enums & Constants:**
  - `PartsCoreReturnStatusValues = ['PENDING_REMOVAL', 'IN_CORE_BIN', 'AWAITING_PICKUP', 'SHIPPED_TO_VENDOR', 'VENDOR_CREDITED', 'FORFEITED', 'CUSTOMER_CREDITED'] as const`
  - `CoreAgingBucketValues = ['OVERDUE', 'EXPIRING_7D', 'OPEN', 'CREDITED', 'FORFEITED'] as const`
  - `PartsRmaClaimTypeValues = ['DEFECTIVE_RETURN', 'WARRANTY_LABOR_CLAIM', 'WRONG_PART', 'DAMAGED_IN_TRANSIT'] as const`
  - `PartsRmaClaimStatusValues = ['OPEN', 'SHIPPED', 'CREDIT_PENDING', 'CREDITED', 'DENIED'] as const`
  - `WarrantyClaimStatusValues = ['DRAFT', 'SUBMITTED', 'ADJUSTER_REVIEW', 'APPROVED', 'SPLIT_PAID', 'DENIED', 'CLOSED'] as const`
  - `SubletCategoryValues = ['TOWING', 'ALIGNMENT', 'GLASS', 'MACHINE_SHOP', 'BODY_PAINT', 'ADAS_CALIBRATION', 'DIAGNOSTIC', 'OTHER'] as const`
  - `SubletWorkOrderStatusValues = ['REQUESTED', 'DISPATCHED', 'COMPLETED', 'INVOICED_ON_RO', 'CANCELLED'] as const`
  - `MIN_SUBLET_GP_FLOOR_BPS = 2000` (20.00% advisory GP floor)
- **Strict Request Schemas (`.strict()`):**
  - `CreatePartsCoreReturnBodySchema`: `ro_id?`, `ro_line_item_id?`, `po_id?`, `po_line_id?`, `vendor_id?`, `part_sku?`, `part_description`, `qty` (positive, default `1`), `customer_core_cents`, `customer_core_tax_cents?`, `vendor_core_cents`, `return_deadline_date` (`YYYY-MM-DD`), `status?`, `notes?`.
  - `SyncCoresFromRoBodySchema`: `ro_id?` (optional UUID; when omitted syncs across open/invoiced Shop A ROs), `default_return_window_days` (`1..180`, default `30`).
  - `PatchPartsCoreReturnBodySchema`: `status?`, `rma_number?`, `vendor_credit_memo_no?`, `vendor_credited_cents?`, `pickup_driver_name?`, `return_deadline_date?`, `issue_customer_credit_memo?`, `notes?`.
  - `CreatePartsRmaClaimBodySchema`: `claim_type`, `vendor_id`, `original_ro_id?`, `replacement_ro_id?`, `ro_line_item_id?`, `po_id?`, `po_line_id?`, `part_sku?`, `part_description`, `qty?`, `rma_number?`, `tracking_number?`, `failure_reason`, `install_date?`, `install_odometer?`, `failure_odometer?`, `parts_claim_cents`, `labor_claim_cents?`, `notes?` (with `.refine()` enforcing `failure_odometer >= install_odometer` when both are non-null).
  - `PatchPartsRmaClaimBodySchema`: `status?`, `rma_number?`, `tracking_number?`, `vendor_credit_memo_no?`, `parts_claim_cents?`, `labor_claim_cents?`, `credited_cents?`, `notes?`.
  - `CreateWarrantyClaimBodySchema`: `ro_id`, `provider_name`, `contract_number`, `claim_number?`, `adjuster_name?`, `adjuster_phone?`, `adjuster_email?`, `authorization_code?`, `deductible_cents`, `authorized_labor_rate_cents?`, `authorized_parts_cents`, `authorized_labor_cents`, `authorized_sublet_cents?`, `authorized_tax_cents?`, `status?`, `notes?`.
  - `PatchWarrantyClaimBodySchema`: all editable fields (`provider_name?`, `contract_number?`, `claim_number?`, `adjuster_*?`, `authorization_code?`, `deductible_cents?`, `authorized_*_cents?`, `status?`, `notes?`).
  - `WarrantySplitPayBodySchema`:
    - `idempotency_key?: string` (also accepted via `Idempotency-Key` header)
    - `warranty_provider?: z.enum(['ACH', 'CHECK', 'MANUAL_TERMINAL', 'CARD']).default('ACH')`
    - `warranty_ref_number?: string | null`
    - `collect_customer_share?: boolean` (default `false`)
    - `customer_payment?: { provider: PaymentProviderType; tender_type: Exclude<TenderType, 'WARRANTY_ESC'>; card_last4?: string | null; auth_code?: string | null } | null`
  - `CreateSubletWorkOrderBodySchema`: `ro_id`, `job_id?`, `vendor_id`, `category`, `description`, `vendor_invoice_no?`, `vendor_cost_cents`, `customer_price_cents`, `is_taxable?`, `notes?`.
  - `PatchSubletWorkOrderBodySchema`: `vendor_id?`, `category?`, `description?`, `vendor_invoice_no?`, `vendor_cost_cents?`, `customer_price_cents?`, `is_taxable?`, `status?`, `notes?`.
  - `SyncSubletToRoBodySchema`: `job_id` (required UUID when `ro_line_item_id` is null; optional if updating linked line item).
- **DTOs:** `PartsCoreReturnDtoSchema`, `PartsRmaClaimDtoSchema`, `WarrantyClaimDtoSchema`, `SubletWorkOrderDtoSchema`, `WarrantyHubSummaryDtoSchema`, `RoWarrantySubletSummaryDtoSchema`.

### 3.2 Pure `BigInt` Finance Math (`packages/finance/src/warranty-cores.ts`)

Export from `packages/finance/src/warranty-cores.ts` and re-export in [packages/finance/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/index.ts):

1. **`computeWarrantyInvoiceSplit(input)`**
   ```ts
   export interface WarrantyInvoiceSplitInput {
     grandTotalCents: bigint;
     authorizedTotalCents: bigint;
     deductibleCents: bigint;
   }

   export interface WarrantyInvoiceSplitResult {
     grandTotalCents: bigint;
     authorizedTotalCents: bigint;
     deductibleCents: bigint;
     grossCoveredCents: bigint;
     effectiveDeductibleAppliedCents: bigint;
     uncoveredDeltaCents: bigint;
     warrantyPayableCents: bigint;
     customerPayableCents: bigint;
   }
   ```
   - Validates `grandTotalCents >= 0n`, `authorizedTotalCents >= 0n`, `deductibleCents >= 0n` (throws `FinanceMathError` otherwise).
   - Math:
     - `grossCoveredCents = minBigInt(grandTotalCents, authorizedTotalCents)`
     - `warrantyPayableCents = grossCoveredCents > deductibleCents ? grossCoveredCents - deductibleCents : 0n`
     - `customerPayableCents = grandTotalCents - warrantyPayableCents`
     - `effectiveDeductibleAppliedCents = grossCoveredCents - warrantyPayableCents`
     - `uncoveredDeltaCents = grandTotalCents - grossCoveredCents`
   - **Invariant (guaranteed for all non-negative `BigInt` inputs):**
     `warrantyPayableCents + customerPayableCents === grandTotalCents` AND `customerPayableCents === effectiveDeductibleAppliedCents + uncoveredDeltaCents`.

2. **`evaluateCoreAgingStatus(input)`**
   ```ts
   export interface CoreAgingInput {
     status: PartsCoreReturnStatus;
     returnDeadlineDate: string | Date;
     asOfDate: string | Date;
     expiringWindowDays?: number; // default 7
   }
   ```
   - Normalizes dates to UTC integer epoch days (`Math.floor(Date.UTC(y, m, d) / 86_400_000)`).
   - If `status === 'VENDOR_CREDITED' || status === 'CUSTOMER_CREDITED'` -> `{ agingStatus: 'CREDITED', daysRemaining, isActionable: false }`.
   - If `status === 'FORFEITED'` -> `{ agingStatus: 'FORFEITED', daysRemaining, isActionable: false }`.
   - Else `daysRemaining = deadlineEpochDay - asOfEpochDay`:
     - `daysRemaining < 0` -> `'OVERDUE'`, `isActionable: true`
     - `daysRemaining <= expiringWindowDays` -> `'EXPIRING_7D'`, `isActionable: true`
     - Otherwise -> `'OPEN'`, `isActionable: true`.

3. **`computeRmaClaimVariance(input)`**
   - Validates `partsClaimCents >= 0n`, `laborClaimCents >= 0n`, `creditedCents >= 0n`.
   - `totalClaimCents = partsClaimCents + laborClaimCents`
   - `varianceCents = totalClaimCents - creditedCents` (positive = unrecovered shortfall; negative = vendor over-credit)
   - `recoveryBps = totalClaimCents > 0n ? Number(mulDivHalfUp(creditedCents, 10_000n, totalClaimCents)) : 0`.

4. **`computeSubletMargin(input)`**
   - Validates `vendorCostCents >= 0n`, `customerPriceCents >= 0n`, `minGpFloorBps >= 0 && minGpFloorBps <= 10_000`.
   - `profitCents = customerPriceCents - vendorCostCents`
   - `gpBps = customerPriceCents > 0n ? Number(mulDivHalfUp(profitCents, 10_000n, customerPriceCents)) : (vendorCostCents > 0n ? -10_000 : 0)`
   - `gpPercent = gpBps / 100`
   - `meetsFloor = customerPriceCents === 0n ? vendorCostCents === 0n : gpBps >= minGpFloorBps`.

5. **10,000-Run Property Test (`packages/finance/tests/warranty-cores.property.test.ts`):**
   - Uses `fast-check` with `{ numRuns: 10000 }` and explicit Vitest timeout `25_000` ms (`it('...', () => { fc.assert(..., { numRuns: 10000 }); }, 25_000);`, matching [finance.property.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/tests/finance.property.test.ts#L881-L883)).
   - Verifies:
     - `warrantyPayableCents + customerPayableCents === grandTotalCents` across arbitrary 0..$50,000 invoices, authorizations, and deductibles;
     - `warrantyPayableCents >= 0n`, `customerPayableCents >= 0n`, `warrantyPayableCents <= authorizedTotalCents`;
     - `evaluateCoreAgingStatus` monotonicity (`deadline < asOf` => `'OVERDUE'`, `0 <= diff <= 7` => `'EXPIRING_7D'`, `diff > 7` => `'OPEN'`);
     - `computeRmaClaimVariance` conservation (`creditedCents + varianceCents === totalClaimCents`);
     - `computeSubletMargin` zero-drift profit conservation and `meetsFloor` boundary consistency.

---

## 4. Stage 2B: Disjoint Backend API (`apps/api/src/routes/warranty-cores-sublets.ts`)

**Target Files (`api-builder`):**
- `apps/api/src/events.ts` (add `'warranty.updated' | 'core.updated' | 'rma.updated' | 'sublet.updated'` to `DomainEventType`)
- `apps/api/src/routes/warranty-cores-sublets.ts` (`registerWarrantyCoresSubletsRoutes(app, ctx)`)
- `apps/api/src/server.ts` (register `registerWarrantyCoresSubletsRoutes(app, ctx)`)
- `apps/api/tests/warranty-cores-sublets.test.ts`

### 4.1 Endpoints & Exact RBAC Matrix

All endpoints require `requireAuth(request, ctx.config)` and execute inside `runTenantTx(ctx, session.shopId, session.userId, ...)`:

| Method & Path | Allowed Roles (`requireRoles`) | `TECH` Result | Core Behavior |
| :--- | :--- | :--- | :--- |
| `GET /v1/warranty-hub/summary` | All staff (`OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER`, `TECH`) | `200` (read-only) | Returns hub KPI counters: overdue/expiring/open core counts + unrecovered core dollars, open/pending RMA count + unrecovered RMA dollars, approved-awaiting-split-pay warranty count + receivable cents, active sublet count + average GP%. |
| `GET /v1/parts-cores` | All staff | `200` (read-only) | Lists `parts_core_returns` joined with `repair_orders` (`ro_number`) and `vendors` (`name`), computing `aging_status` and `days_remaining` via `evaluateCoreAgingStatus`. Supports `?status=&aging=&vendor_id=&ro_id=`. |
| `POST /v1/parts-cores` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Creates a tracked core return with `return_deadline_date`, appends `audit_logs` (`CREATE_PARTS_CORE_RETURN`), publishes `core.updated`, returns `201`. |
| `POST /v1/parts-cores/sync-from-ro` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Auto-syncs / 1-click imports `line_items` with `core_cost_cents > 0 OR core_price_cents > 0 OR line_type = 'CORE_DEPOSIT'` (scoped to `body.ro_id` or active shop ROs) into `parts_core_returns` using `ON CONFLICT (shop_id, ro_line_item_id) WHERE ro_line_item_id IS NOT NULL DO NOTHING`. Computes tax via shop `tax_jurisdiction_profiles` (`core_taxable`). Appends `audit_logs` (`SYNC_PARTS_CORES_FROM_RO`), returns `{ synced_count, skipped_count, cores }`. |
| `PATCH /v1/parts-cores/:id` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Updates status (`IN_CORE_BIN`, `AWAITING_PICKUP`, `SHIPPED_TO_VENDOR`, `VENDOR_CREDITED`, `FORFEITED`, `CUSTOMER_CREDITED`), `rma_number`, `vendor_credit_memo_no`, `vendor_credited_cents`, `pickup_driver_name`. When `issue_customer_credit_memo: true` and `ro_id` has a non-voided invoice, checks `credit_memos` idempotency, respects `refund_tax_on_core_return`, inserts `credit_memos` + recomputes invoice balance via `calculateInvoiceBalance`. Appends `audit_logs` (`UPDATE_PARTS_CORE_RETURN`), publishes `core.updated`. |
| `GET /v1/parts-rmas` | All staff | `200` (read-only) | Lists `parts_rma_claims` joined with `vendors` and `repair_orders`, enriched with `computeRmaClaimVariance`. Supports `?status=&claim_type=&vendor_id=&ro_id=`. |
| `POST /v1/parts-rmas` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Auto-generates `claim_number` (`RMA-YYYY-XXXX`), inserts `parts_rma_claims`, appends `audit_logs` (`CREATE_PARTS_RMA_CLAIM`), publishes `rma.updated`, returns `201`. |
| `PATCH /v1/parts-rmas/:id` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Updates RMA #, tracking #, vendor credit memo #, `credited_cents`, `status` (`OPEN \| SHIPPED \| CREDIT_PENDING \| CREDITED \| DENIED`), timestamps (`shipped_at`, `resolved_at`), appends `audit_logs` (`UPDATE_PARTS_RMA_CLAIM`), publishes `rma.updated`. |
| `GET /v1/warranty-claims` | All staff | `200` (read-only) | Lists `warranty_claims` joined with `repair_orders` (`ro_number`), `customers`, `vehicles`, and `invoices` (`grand_total_cents`, `balance_due_cents`, `status`), enriched with live `computeWarrantyInvoiceSplit`. Supports `?status=&ro_id=`. |
| `POST /v1/warranty-claims` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER` | **`403 FORBIDDEN`** (also `403` for `PARTS_MANAGER`) | Validates RO exists in `session.shopId`, computes initial `authorized_total_cents` (sum of authorized buckets) and `computeWarrantyInvoiceSplit` against active invoice (or current RO grand total via `computeRoFinancialSummary`), inserts `warranty_claims`, appends `audit_logs` (`CREATE_WARRANTY_CLAIM`), publishes `warranty.updated`, returns `201`. |
| `PATCH /v1/warranty-claims/:id` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Blocks mutation of financial amounts once `status === 'SPLIT_PAID'` (`422 CLAIM_ALREADY_SPLIT_PAID`), recomputes split against RO/invoice grand total, appends `audit_logs` (`UPDATE_WARRANTY_CLAIM`), publishes `warranty.updated`. |
| `POST /v1/warranty-claims/:id/split-pay` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Transactional split-payment posting (`WARRANTY_ESC` + optional customer payment + `audit_logs` + QBO mapping hook). See § 4.2. |
| `GET /v1/sublets` | All staff | `200` (read-only) | Lists `sublet_work_orders` joined with `vendors` and `repair_orders`, enriched with `computeSubletMargin`. Supports `?status=&category=&vendor_id=&ro_id=`. |
| `POST /v1/sublets` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Auto-generates `sublet_po_number` (`SUB-YYYY-XXX`), validates `ro_id` & `vendor_id` belong to `session.shopId`, inserts `sublet_work_orders`, appends `audit_logs` (`CREATE_SUBLET_WORK_ORDER`), publishes `sublet.updated`, returns `201`. |
| `PATCH /v1/sublets/:id` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Updates vendor, category, cost/price, vendor invoice #, or status (`REQUESTED \| DISPATCHED \| COMPLETED \| INVOICED_ON_RO \| CANCELLED`), updates linked `line_items` cost/price if still unlocked, appends `audit_logs`, publishes `sublet.updated`. |
| `POST /v1/sublets/:id/sync-to-ro` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Inserts or updates a `line_items` row (`line_type = 'SUBLET'`, `tax_category = 'SUBLET'`, `unit_cost_cents = vendor_cost_cents`, `unit_price_cents = customer_price_cents`, `line_subtotal_cents = customer_price_cents`) on the RO's target `job_id`. Rejects `422 RO_ESTIMATE_LOCKED` if RO has active `AUTHORIZED` revision without an editable `DRAFT` revision. Sets `ro_line_item_id`, appends `audit_logs` (`SYNC_SUBLET_TO_RO`), publishes `sublet.updated` + `ro.updated`. |
| `GET /v1/repair-orders/:roId/warranty-sublet-summary` | All staff | `200` (read-only) | Aggregates `warranty_claims`, `sublet_work_orders`, `parts_core_returns`, and `parts_rma_claims` for `:roId` in a single tenant transaction for `/counter/ro/[id]` inline summary card. |

### 4.2 Transactional Warranty Split-Payment Flow (`POST /v1/warranty-claims/:id/split-pay`)

1. **Idempotency Guard:** Extract `Idempotency-Key` header or `body.idempotency_key` (`400 IDEMPOTENCY_KEY_REQUIRED` if absent). Compute `requestHash = sha256Json({ claimId: id, ...body, idempotency_key })`. Query `idempotency_keys` where `shop_id = $1 AND scope = 'PAYMENT' AND idempotency_key = $2`:
   - Existing row with differing `request_hash` -> `409 IDEMPOTENCY_KEY_REUSED`.
   - Existing row with matching `request_hash` -> return `{ ...response_jsonb, idempotent_replay: true }`.
2. **Lock Claim, RO & Finalized Invoice:**
   - `SELECT * FROM warranty_claims WHERE id = $1 FOR UPDATE` (`404 WARRANTY_CLAIM_NOT_FOUND`).
   - Reject `422 CLAIM_ALREADY_SPLIT_PAID` if `claim.status === 'SPLIT_PAID'`.
   - Reject `422 CLAIM_NOT_APPROVED` if `claim.status === 'DENIED'`.
   - `SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE`.
   - `SELECT * FROM invoices WHERE ro_id = $1 AND status <> 'VOIDED' FOR UPDATE` (`422 INVOICE_REQUIRED` if no active finalized invoice exists).
3. **Compute Exact `BigInt` Split:**
   - Call `computeWarrantyInvoiceSplit({ grandTotalCents: toBigInt(inv.grand_total_cents), authorizedTotalCents: toBigInt(claim.authorized_total_cents), deductibleCents: toBigInt(claim.deductible_cents) })`.
   - Clamp `warrantyPayableCents` against current `balance_due_cents` (`actualWarrantyPostCents = minBigInt(split.warrantyPayableCents, toBigInt(inv.balance_due_cents))`) so prior customer deposits never cause an overpayment!
4. **Post `WARRANTY_ESC` (and Optional Customer Share) Into `payments`:**
   - If `actualWarrantyPostCents > 0n`: insert into `payments` with `provider = body.warranty_provider` (`'ACH' | 'CHECK' | 'MANUAL_TERMINAL' | 'CARD'`), `tender_type = 'WARRANTY_ESC'`, `amount_cents = actualWarrantyPostCents`, `auth_code = body.warranty_ref_number ?? claim.authorization_code ?? claim.claim_number`, `idempotency_key = 'warranty-esc:' + idempotencyKey`, `status = 'SETTLED'`, `settled_at = now()`.
   - If `body.collect_customer_share && body.customer_payment` and remaining customer balance `> 0n`: insert a second `payments` row in the same transaction with `idempotency_key = 'warranty-cust:' + idempotencyKey`, `tender_type = body.customer_payment.tender_type`, `provider = body.customer_payment.provider`, `status = 'SETTLED'`.
5. **Recompute Invoice Balance & Advance RO Lane:**
   - Load all `payments`, `refunds`, `credit_memos` for `inv.id` and call `calculateInvoiceBalance(...)`.
   - Update `invoices` (`amount_paid_cents`, `balance_due_cents`, `status`).
   - If `bal.derivedStatus === 'PAID'` (or customer payment used `FLEET_ON_ACCOUNT`) and `ro.lane_status === 'INVOICED'`, call `assertTransitionRepairOrder('INVOICED', 'CLOSED')` and update `repair_orders.lane_status = 'CLOSED'`.
6. **Update `warranty_claims`, Append `audit_logs` & QBO Mapping Hook:**
   - Update `warranty_claims` (`status = 'SPLIT_PAID'`, `invoice_id = inv.id`, `warranty_payable_cents = split.warrantyPayableCents`, `customer_responsibility_cents = split.customerPayableCents`, `warranty_paid_cents = actualWarrantyPostCents`, `warranty_payment_id`, `customer_payment_id`, `split_paid_at = now()`, `updated_at = now()`).
   - **QBO Mapping Hook:** Query `qbo_sync_settings` (`coa_mapping_jsonb`) via `QboCoaMappingSchema.parse(...)`. Resolve `clearingBankAccount` (for `WARRANTY_ESC` escrow settlement), `subletSalesAccount`, and `coreLiabilityAccount`. If `warrantyPaymentId` was created, insert/upsert a `'PENDING'` entry in `accounting_sync_records` (`provider = 'quickbooks'`, `entity_type = 'PAYMENT'`, `local_entity_id = warrantyPaymentId`, `mode = 'SANDBOX'`, `status = 'PENDING'`, `payload_sha256 = sha256Json(...)` `ON CONFLICT (shop_id, provider, entity_type, local_entity_id) DO NOTHING`) so the shop's QBO Sync Queue picks up the `WARRANTY_ESC` split tender cleanly on next push!
   - Append `audit_logs` (`entityType = 'warranty_claim'`, `entityId = id`, `action = 'WARRANTY_SPLIT_PAY'`, recording `warranty_payable_cents`, `customer_responsibility_cents`, `warranty_payment_id`, `customer_payment_id`, `qbo_clearing_account`).
   - Record `idempotency_keys` (`scope = 'PAYMENT'`, `response_status = 200`).
   - Publish SSE events: `invoice.payment_recorded`, `warranty.updated`, and (if closed) `ro.lane_changed`.

---

## 5. Stage 2B: Web Counter UI (`apps/web` — `Z66`)

**Target Files (`counter-ui-builder`):**
- `apps/web/src/lib/api-client.ts` (add `warrantyHubApi` + TypeScript DTO interfaces for V1.21)
- `apps/web/src/components/counter/CounterShell.tsx` (add `'Warranty, Cores & Sublets'` nav item with `testId: 'nav-warranties'` in `dailyDeskLinks`, icon `ShieldCheck`, and header `sectionLabel` for `/counter/warranties`)
- `apps/web/src/app/(counter)/counter/warranties/page.tsx` (Dedicated Hub Page)
- `apps/web/src/components/counter/warranties/WarrantyHubClient.tsx` (4-tab client workspace)
- `apps/web/src/components/counter/RoWarrantySubletSummary.tsx` (Inline RO summary card)
- `apps/web/src/app/(counter)/counter/parts/page.tsx` (add cross-links `data-testid="parts-open-warranties-hub"` in header + Cores tab banner)
- `apps/web/src/app/(counter)/counter/ro/[id]/page.tsx` (mount `<RoWarrantySubletSummary />` below `<RoLineItemGrid />`)

### 5.1 `/counter/warranties` Hub (`data-testid="z66-warranty-hub"`)

- **Header & KPI Strip:**
  - Title: `Warranty, Cores & Sublets`
  - 4 KPI cards (`tabular-nums`):
    1. **Core Aging Risk:** count of `OVERDUE` + `EXPIRING_7D` cores and pending vendor recovery dollars.
    2. **Open RMA Claims:** count + unrecovered `parts + labor` dollars (`varianceCents`).
    3. **Warranty Split Receivables:** `APPROVED` claims awaiting `WARRANTY_ESC` split-pay + pending receivable dollars.
    4. **Active Sublet POs:** count + average GP% badge.
- **4 Workspace Tabs:**
  1. **`Parts Cores & Aging` (`data-testid="warranties-tab-cores"`):**
     - **Sync Cores from ROs** button (`data-testid="sync-cores-from-ro-btn"`) + **+ Log Core Return** button.
     - Filter pills: `ALL`, `OVERDUE`, `EXPIRING_7D`, `OPEN`, `CREDITED`.
     - Table/mobile-card list with Part & SKU (`mono-code`), RO #, Vendor, Return Deadline + Aging Badge (`OVERDUE` urgent, `EXPIRING_7D` monitor, `OPEN` accent, `CREDITED` pass), Customer Core (`tabular-nums`), Vendor Core, Status, and 1-click actions (`Mark Shipped`, `Record Vendor Credit`, `Credit Customer`).
  2. **`Defective RMAs & Labor Claims` (`data-testid="warranties-tab-rmas"`):**
     - **+ New RMA Claim** button (`data-testid="new-rma-claim-btn"`).
     - Displays claim #, type badge (`DEFECTIVE_RETURN`, `WARRANTY_LABOR_CLAIM`, `WRONG_PART`, `DAMAGED_IN_TRANSIT`), vendor, part SKU, install -> failure odometer delta, `Parts Claim`, `Labor Claim`, `Credited`, `Variance`, and status transitions (`Mark Shipped`, `Mark Credit Pending`, `Record Credit`, `Deny`).
  3. **`Extended Warranty Claims & Split Billing` (`data-testid="warranties-tab-claims"`):**
     - **+ New Warranty Claim** button (`data-testid="new-warranty-claim-btn"`).
     - Claim cards (`data-testid="z66-warranty-split-card"`): Provider (`Assurant Vehicle Care`), Contract # (`mono-code`), Claim #, Adjuster, Deductible, Authorized Breakdown (Parts / Labor / Sublet / Tax / Total), live **Split Billing Preview** (`Warranty Share (WARRANTY_ESC)` vs `Customer Share (Deductible + Delta)` summing strictly to Invoice Total), and **Post Split Payment (`WARRANTY_ESC`)** button (`data-testid="post-warranty-split-pay-btn-${claim.id}"`) opening a clean split-pay confirmation modal (optional customer tender checkbox + Idempotency-Key).
  4. **`Sublet Work Orders` (`data-testid="warranties-tab-sublets"`):**
     - **+ New Sublet PO** button (`data-testid="new-sublet-btn"`).
     - Displays `sublet_po_number` (`mono-code`), RO #, Vendor, Category badge, `Vendor Cost`, `Customer Price`, live **GP%** badge (highlighting `< 20%` floor warning), status actions (`Dispatch`, `Complete`, `Cancel`), and **Sync to RO** (`data-testid="sublet-sync-ro-btn-${s.id}"`).

### 5.2 `/counter/parts` Cross-Links & `/counter/ro/[id]` Inline Summary

- **`/counter/parts`:** Add `<Link href="/counter/warranties?tab=cores" data-testid="parts-open-warranties-hub">` in the page header and inside the `Cores & Returns` tab callout banner so counter staff can jump seamlessly between PO receiving and Vendor Core Aging / RMA Labor Claims.
- **`/counter/ro/[id]`:** Render `<RoWarrantySubletSummary roId={ro.id} activeInvoice={activeInvoice} onRefreshRo={() => loadRo(true)} />` (`data-testid="z66-ro-warranty-sublet-summary"`) showing:
  - Extended Warranty Claim summary (Provider, Contract #, Claim #, `Warranty Share`, `Customer Share`, `SPLIT_PAID` / `APPROVED` badge, 1-click **Post Split Payment** or **Manage in Hub →** link to `/counter/warranties?tab=claims&ro_id=${ro.id}`).
  - Linked Sublet Work Orders (`sublet_po_number`, vendor, cost/price/GP%, status, **Manage Sublets →**).
  - Linked Parts Core Returns (`OVERDUE` / `EXPIRING_7D` / `OPEN` pill + **Manage Cores →**).
- **Responsive & Accessibility Rules (`Z66`):**
  - Every new page, modal, and card MUST maintain `0px` horizontal overflow across `1440px`, `720px`, and `344px` viewports (use responsive flex/grid wrapping + `overflow-x-auto` table wrappers or stacked mobile cards at `< sm`).
  - Both `daylight` and `underlift` themes must pass `axe-core` WCAG 2.2 AA contrast & accessibility checks with `0` violations.

---

## 6. Stage 3 QA, RLS/EXPLAIN `< 15 ms`, Visual Close-Ups & `v0.21.0` Release Checklist

### 6.1 Database RLS & EXPLAIN Latency Proofs (`tests/rls/`)

- **`tests/rls/rls-penetration.test.ts`:**
  1. Assert `parts_core_returns`, `parts_rma_claims`, `warranty_claims`, and `sublet_work_orders` all have `relrowsecurity = true` and `relforcerowsecurity = true`.
  2. Assert `om_portal` receives `42501` (`insufficient_privilege`) on direct `SELECT`, `INSERT`, `UPDATE`, and `DELETE` across all 4 tables.
  3. Assert `om_app` cross-shop isolation: Shop A sees `0` Shop B rows, cross-tenant `INSERT`/`UPDATE` throws `42501`, and empty `app.current_shop_id` returns `0` rows without `22P02`.
- **`tests/rls/explain-latency.test.ts`:**
  - Call `seedV121WarrantyCoreDemo(pg.adminPool, pg.seed)`.
  - With `SET LOCAL enable_seqscan = off`, assert `Execution Time < 15 ms` and `0` `Seq Scan` on:
    1. `parts_core_returns` aging query via `idx_parts_core_returns_shop_status_deadline` and RO lookup via `idx_parts_core_returns_shop_ro`.
    2. `parts_rma_claims` status query via `idx_parts_rma_claims_shop_status_created`.
    3. `warranty_claims` status query via `idx_warranty_claims_shop_status_created` and RO query via `idx_warranty_claims_shop_ro_created`.
    4. `sublet_work_orders` status query via `idx_sublet_work_orders_shop_status_created` and RO query via `idx_sublet_work_orders_shop_ro_created`.

### 6.2 Unit, Property, & API Integration Tests

- **`packages/contracts/tests/v121.test.ts`:** Validate all V1.21 Zod schemas, `.strict()` rejections, and odometer ordering refinement.
- **`packages/finance/tests/warranty-cores.test.ts` & `packages/finance/tests/warranty-cores.property.test.ts`:**
  - Unit boundary tests (`deductible > authorized`, `authorized > grandTotal`, zero-dollar edge cases, UTC midnight aging boundaries `-1d`/`0d`/`7d`/`8d`, negative sublet GP%, zero-price sublet).
  - **10,000-run `fast-check` property test** (`25_000` ms timeout) asserting `warrantyPayableCents + customerPayableCents === grandTotalCents` and zero cent drift.
- **`apps/api/tests/warranty-cores-sublets.test.ts`:**
  - **RBAC:** `TECH` receives `403 FORBIDDEN` on `POST /v1/parts-cores`, `POST /v1/parts-cores/sync-from-ro`, `PATCH /v1/parts-cores/:id`, `POST /v1/parts-rmas`, `PATCH /v1/parts-rmas/:id`, `POST /v1/warranty-claims`, `PATCH /v1/warranty-claims/:id`, `POST /v1/warranty-claims/:id/split-pay`, `POST /v1/sublets`, `PATCH /v1/sublets/:id`, and `POST /v1/sublets/:id/sync-to-ro`. `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, and `BOOKKEEPER` succeed on their permitted endpoints.
  - **Core Sync & Credit Memo:** `POST /v1/parts-cores/sync-from-ro` imports RO core lines idempotently (`skipped_count` on second call); `PATCH` with `issue_customer_credit_memo: true` creates `credit_memos` and updates invoice balance.
  - **Warranty Split-Pay:** `POST /v1/warranty-claims/:id/split-pay` requires `Idempotency-Key` (`400` if missing), posts `WARRANTY_ESC` payment into `payments`, updates invoice `amount_paid_cents`/`balance_due_cents`/`status`, creates `audit_logs` (`WARRANTY_SPLIT_PAY`) + `accounting_sync_records` QBO hook, replays cleanly on duplicate key, and rejects `409 IDEMPOTENCY_KEY_REUSED` on payload mismatch.
  - **Sublet Work Order & RO Sync:** Create sublet -> verify GP% -> sync to RO (`SUBLET` line item) -> verify BAR lock (`422` when RO estimate locked).

### 6.3 Playwright E2E, `axe-core`, Responsive & Visual Close-Ups (`tests/e2e/stage23-v121.spec.ts`)

1. **Navigation & Cross-Links:**
   - Sign in as Shop A Owner/Advisor, click sidebar `nav-warranties` (`Warranty, Cores & Sublets`) -> `/counter/warranties`.
   - Visit `/counter/parts`, verify `parts-open-warranties-hub` cross-link navigates to `/counter/warranties`.
2. **4-Tab Functional Flow:**
   - **Tab 1 (Cores):** Verify seeded `OVERDUE` (`ALT-GM-160A`), `EXPIRING_7D` (`STR-22841`), and `OPEN` (`ACD-48AGM`) badges; click **Sync Cores from ROs** (`sync-cores-from-ro-btn`); transition `STR-22841` to `SHIPPED_TO_VENDOR` and record vendor credit memo.
   - **Tab 2 (RMAs):** Verify seeded `RMA-2026-0412` (`$702.50` claim), create a new `DEFECTIVE_RETURN` RMA claim (`new-rma-claim-btn`), record partial vendor credit and verify variance badge updates.
   - **Tab 3 (Warranty Split Billing):** Verify seeded `Assurant Vehicle Care` (`AVC-9941820`) claim showing exact split (`$1,185.04` Warranty / `$185.00` Customer = `$1,370.04`), click **Post Split Payment (`WARRANTY_ESC`)**, confirm `SPLIT_PAID` status and updated invoice balance (`$185.00` remaining).
   - **Tab 4 (Sublet Work Orders):** Verify seeded `SUB-2026-019` (`42.42% GP`), create a new `TOWING` sublet PO (`new-sublet-btn`), and sync to an editable RO (`SUBLET` line item).
3. **RO Detail Inline Summary (`/counter/ro/[id]`):**
   - Navigate to the seeded Warranty/Sublet RO (`#1103`) and verify `z66-ro-warranty-sublet-summary` displays the `SPLIT_PAID` warranty breakdown, `SUB-2026-019` sublet summary, and `ALT-GM-160A` core return status.
4. **Responsive & `axe-core` Sweep:**
   - Sweep `/counter/warranties`, `/counter/parts`, and `/counter/ro/[id]` at `1440px`, `720px`, and `344px` in both `daylight` and `underlift` themes (`0px` horizontal overflow, `0` `axe-core` contrast/a11y violations).
5. **1:1 Cropped Visual Close-Ups (`saveLocatorCloseup`):**
   - `Z66-WARRANTY-HUB-CORES.png` (`data-testid="warranties-tab-cores"`)
   - `Z66-WARRANTY-SPLIT-BILLING.png` (`data-testid="z66-warranty-split-card"`)
   - `Z66-SUBLET-WORK-ORDERS.png` (`data-testid="warranties-tab-sublets"`)
   - `Z66-RO-WARRANTY-SUMMARY.png` (`data-testid="z66-ro-warranty-sublet-summary"`)

### 6.4 `v0.21.0` Release Verification Checklist

- [ ] `pnpm typecheck`, `pnpm build`, and `pnpm test` pass `100%` across all packages and apps (including 10,000-run `fast-check` property test with `25_000` ms timeout).
- [ ] `seedTwoShops()` has `0` diff lines; `seedV121WarrantyCoreDemo()` runs idempotently.
- [ ] `tests/rls/rls-penetration.test.ts` and `tests/rls/explain-latency.test.ts` pass (`< 15 ms`, `0` `Seq Scan`, `ENABLE + FORCE RLS` `om_app`, `REVOKE ALL` `PUBLIC` & `om_portal`).
- [ ] `apps/api/tests/warranty-cores-sublets.test.ts` passes (`TECH` `403` RBAC, core sync, RMA variance, `WARRANTY_ESC` split-pay + `audit_logs` + QBO hook, sublet RO sync).
- [ ] `tests/e2e/stage23-v121.spec.ts` passes with `0px` overflow across `1440px`/`720px`/`344px`, `0` `axe-core` violations in `daylight` & `underlift`, and all `Z66-*.png` 1:1 close-ups inspected.
- [ ] `DEBRAND_CLEAN` check returns `0` banned brand matches; secret scan clean; `git status` free of `.env*`, `.apk`, `.keystore`, `.dmg`, or `.zip` artifacts.
