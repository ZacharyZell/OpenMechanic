# OpenMechanic V1.7 Architecture & Implementation Plan: Parts Marketplace, Monetization Attribution & Legal Job Intelligence

> **Owner:** Strategic Architect (`@strategic-architect`)  
> **Stage:** V1.7 Stage 1 Architectural Contract (Pre-Build Gate 1 Target)  
> **Research Inputs:**  
> - [docs/research/04-parts-marketplace-and-monetization.md](file:///Users/zacharyzell/OpenMechanic/docs/research/04-parts-marketplace-and-monetization.md)  
> - [docs/research/05-job-intel-and-dispatch-ux.md](file:///Users/zacharyzell/OpenMechanic/docs/research/05-job-intel-and-dispatch-ux.md)  
> **Baseline Codebase Inspected:** `0001_initial_schema.sql`–`0007_shop_branding_logo.sql`, `packages/db/src/{schema.ts,seed.ts}`, `packages/finance/src/{rounding.ts,state-machines.ts}`, `packages/contracts/src/{enums.ts,entities.ts,adapters.ts,nhtsa.ts}`, `apps/api/src/routes/{parts.ts,catalog.ts,repair-orders.ts,bay-timecard.ts,manuals.ts}`, `apps/web/src/styles/tokens.css`, `apps/web/src/components/ui/Badge.tsx`, `apps/web/src/app/(counter)/counter/{page.tsx,parts/page.tsx}`, `apps/web/src/components/counter/{ro-types.ts,RoRightSplitPane.tsx}`.

---

## 1. Executive Summary & V1.7 Scope Boundaries

OpenMechanic V1.7 transforms the existing parts procurement and dispatch baseline into a **local parts marketplace, supplier-accountability ledger, and zero-copyright-risk diagnostic bidding assistant** without sacrificing tenant isolation, `BigInt` financial determinism, or core SMS velocity:

1. **Local Parts Marketplace & Cross-Reference Engine:** Shops locate OEM and aftermarket parts across quality tiers (`OEM`, `OE_EQUIVALENT`, `PREMIUM`, `ECONOMY`) using normalized SKU/OEM `#` B-tree lookups + `pg_trgm` substring indexes and pure-SQL bounding-box + clamped Haversine branch ranking (`supplier_branches`, zero PostGIS dependency).
2. **B2B Marketplace Commission Attribution & Delivery SLA Ledger:** Preserves Net-15/Net-30 house-account workflows while snapshotting `marketplace_commission_bps` (`0..2500`, `1%–5%` typical) and pure-`BigInt` `estimated_marketplace_fee_cents` on `purchase_orders` (excluding cores and sales tax), tracking `promised_eta_at`, `dispatched_at`, `delivered_at`, `sla_status`, and PO-verified `supplier_part_reviews`.
3. **Legal Job Intelligence (`job_intel_playbooks` + `tech_time_entries` + NHTSA ODI + SAE J2012):** Surfaces likely causes, pre-bid gotchas (TTY stretch hardware, rust-belt seize risk, companion seals/fluids, ADAS calibration triggers), and shop-specific median/IQR labor hours right inside the Counter RO Split Pane and Bay DVI drawer—with **zero copyrighted OEM manual or Auto Care ACES/PIES redistribution**.
4. **1-Second Glanceable Dispatch Board (`WCAG 2.2 SC 1.4.1 / 1.4.3 / 1.4.11`):** Maps all RO lanes and live PO delivery SLAs onto four tri-modal macro-statuses (**To Start**, **Waiting on Parts** with **Parts Late** crimson escalation, **In Progress**, **Finished**) encoded simultaneously via 4px left rails, tinted cards, distinct Lucide icons, and uppercase text badges across both Daylight and Under-Lift themes.

### Explicit Non-Goals (YAGNI Guardrails for V1.7)
- **No live Stripe Connect payouts/transfers in V1.7:** Monthly invoice-backed attribution (`estimated_marketplace_fee_cents`) ships first; Stripe Connect Destination Charges / Separate Charges & Transfers remain a V1.8+ opt-in attachment via `purchase_orders.id`.
- **No PostGIS extension:** Pure-SQL bounding-box + clamped Haversine on `DOUBLE PRECISION` lat/lng keeps Docker, macOS, and Windows builds dependency-free.
- **No ACES/PIES/VCdb/PCdb bundling or OEM PDF mirroring:** Strictly prohibited per § 6.

---

## 2. Database Migration Contract (`0008_parts_marketplace_and_job_intel.sql`)

All new objects live in `packages/db/migrations/0008_parts_marketplace_and_job_intel.sql` (mirroring the exact Drizzle definitions in `packages/db/src/schema.ts`).

### 2.1 `shops` Geographic Anchor Columns
Add optional shop coordinates so `/v1/marketplace/search` can rank branches around the active shop without requiring manual coordinates on every search:
```sql
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
```

### 2.2 `supplier_branches`
Represents local/regional warehouse branches belonging to a tenant's `vendors` row, with geo-radius, cutoff/hotshot ETA, and contracted marketplace commission rate (`0..2500` bps = `0.00%..25.00%`):
```sql
CREATE TABLE public.supplier_branches (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  branch_code TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  address TEXT,
  city TEXT,
  state_code TEXT,
  postal_code TEXT,
  phone TEXT,
  latitude DOUBLE PRECISION CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude DOUBLE PRECISION CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  delivery_radius_miles INTEGER NOT NULL DEFAULT 25 CHECK (delivery_radius_miles >= 0 AND delivery_radius_miles <= 500),
  hotshot_eta_minutes INTEGER NOT NULL DEFAULT 45 CHECK (hotshot_eta_minutes >= 5 AND hotshot_eta_minutes <= 10080),
  cutoff_time_local TIME NOT NULL DEFAULT '16:30:00',
  timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles',
  supports_hotshot BOOLEAN NOT NULL DEFAULT true,
  supports_will_call BOOLEAN NOT NULL DEFAULT true,
  marketplace_commission_bps INTEGER NOT NULL DEFAULT 0
    CHECK (marketplace_commission_bps >= 0 AND marketplace_commission_bps <= 2500),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, vendor_id, branch_code)
);

CREATE INDEX idx_supplier_branches_shop_vendor
  ON public.supplier_branches (shop_id, vendor_id);

CREATE INDEX idx_supplier_branches_shop_geo
  ON public.supplier_branches (shop_id, latitude, longitude)
  WHERE is_active = true AND latitude IS NOT NULL AND longitude IS NOT NULL;
```

Also link `vendor_catalog_items` optionally to a specific local branch:
```sql
ALTER TABLE public.vendor_catalog_items
  ADD COLUMN IF NOT EXISTS supplier_branch_id UUID REFERENCES supplier_branches(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_vendor_catalog_items_shop_branch
  ON public.vendor_catalog_items (shop_id, supplier_branch_id)
  WHERE supplier_branch_id IS NOT NULL;
```

### 2.3 `part_interchange_codes`
Bi-directional tenant-isolated cross-reference mapping between canonical OEM `#` and aftermarket interchange SKUs across four quality tiers (`OEM`, `OE_EQUIVALENT`, `PREMIUM`, `ECONOMY`). Normalized generated columns (`*_norm`) strip punctuation/spaces so `12345-67890` and `1234567890` match identically, while `text_pattern_ops` B-tree indexes guarantee `< 1 ms` scans even for `< 3`-character codes (`O2`, `H7`, `5W`):
```sql
CREATE TABLE public.part_interchange_codes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  vendor_catalog_item_id UUID REFERENCES vendor_catalog_items(id) ON DELETE CASCADE,
  oem_part_number TEXT NOT NULL,
  oem_part_norm TEXT GENERATED ALWAYS AS (
    regexp_replace(upper(oem_part_number), '[^A-Z0-9]', '', 'g')
  ) STORED,
  interchange_sku TEXT NOT NULL,
  interchange_sku_norm TEXT GENERATED ALWAYS AS (
    regexp_replace(upper(interchange_sku), '[^A-Z0-9]', '', 'g')
  ) STORED,
  brand TEXT,
  brand_tier TEXT NOT NULL CHECK (brand_tier IN ('OEM', 'OE_EQUIVALENT', 'PREMIUM', 'ECONOMY')),
  year_from SMALLINT CHECK (year_from IS NULL OR (year_from >= 1950 AND year_from <= 2100)),
  year_to SMALLINT CHECK (year_to IS NULL OR (year_to >= 1950 AND year_to <= 2100)),
  make_norm TEXT,
  model_norm TEXT,
  engine_spec TEXT,
  source_type TEXT NOT NULL DEFAULT 'SHOP_UPLOAD'
    CHECK (source_type IN ('SHOP_UPLOAD', 'SUPPLIER_FEED', 'PO_HISTORY')),
  confidence_score SMALLINT NOT NULL DEFAULT 80 CHECK (confidence_score >= 0 AND confidence_score <= 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (year_from IS NULL OR year_to IS NULL OR year_from <= year_to)
);

CREATE UNIQUE INDEX uq_part_interchange_codes_dedup
  ON public.part_interchange_codes (
    shop_id,
    oem_part_norm,
    interchange_sku_norm,
    brand_tier,
    COALESCE(vendor_catalog_item_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE INDEX idx_part_interchange_shop_oem_norm
  ON public.part_interchange_codes (shop_id, oem_part_norm text_pattern_ops);

CREATE INDEX idx_part_interchange_shop_sku_norm
  ON public.part_interchange_codes (shop_id, interchange_sku_norm text_pattern_ops);

CREATE INDEX idx_part_interchange_shop_ymm
  ON public.part_interchange_codes (shop_id, make_norm, model_norm, year_from, year_to);

CREATE INDEX idx_part_interchange_oem_trgm
  ON public.part_interchange_codes USING GIN (oem_part_norm gin_trgm_ops);

CREATE INDEX idx_part_interchange_sku_trgm
  ON public.part_interchange_codes USING GIN (interchange_sku_norm gin_trgm_ops);
```

### 2.4 `purchase_orders` Delivery SLA & Commission Attribution Extensions
Preserves the existing `purchase_orders.status` FSM (`DRAFT -> SUBMITTED -> ACKNOWLEDGED -> PARTIALLY_RECEIVED -> RECEIVED -> BILLED | CANCELLED`) while adding immutable order-time commission attribution and delivery SLA tracking:
```sql
ALTER TABLE public.purchase_orders
  ADD COLUMN IF NOT EXISTS supplier_branch_id UUID REFERENCES supplier_branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_method TEXT NOT NULL DEFAULT 'HOTSHOT_VAN'
    CHECK (delivery_method IN ('HOTSHOT_VAN', 'COURIER', 'SCHEDULED_ROUTE', 'WILL_CALL', 'CARRIER')),
  ADD COLUMN IF NOT EXISTS tracking_number TEXT,
  ADD COLUMN IF NOT EXISTS promised_eta_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sla_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (sla_status IN ('PENDING', 'ON_TIME', 'AT_RISK', 'LATE', 'MISSED')),
  ADD COLUMN IF NOT EXISTS marketplace_commission_bps INTEGER NOT NULL DEFAULT 0
    CHECK (marketplace_commission_bps >= 0 AND marketplace_commission_bps <= 2500),
  ADD COLUMN IF NOT EXISTS estimated_marketplace_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (estimated_marketplace_fee_cents >= 0);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_shop_sla
  ON public.purchase_orders (shop_id, sla_status, promised_eta_at);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_shop_ro_status
  ON public.purchase_orders (shop_id, ro_id, status, promised_eta_at)
  WHERE ro_id IS NOT NULL;

-- Extend idempotency_keys.scope CHECK constraint to include 'MARKETPLACE_ORDER'
DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.idempotency_keys'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%PO_SUBMIT%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT %I', c_name);
  END IF;
END
$$;

ALTER TABLE public.idempotency_keys
  ADD CONSTRAINT idempotency_keys_scope_check
  CHECK (scope IN ('PO_SUBMIT', 'MARKETPLACE_ORDER', 'PAYMENT', 'PORTAL_AUTH'));
```

### 2.5 `supplier_part_reviews`
Verified shop-to-supplier accountability reviews gated strictly to fulfilled POs (`PARTIALLY_RECEIVED`, `RECEIVED`, `BILLED`) in the same `shop_id`:
```sql
CREATE TABLE public.supplier_part_reviews (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  supplier_branch_id UUID REFERENCES supplier_branches(id) ON DELETE SET NULL,
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  reviewer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  fitment_ok BOOLEAN NOT NULL DEFAULT true,
  delivery_on_time BOOLEAN NOT NULL DEFAULT true,
  comeback_flag BOOLEAN NOT NULL DEFAULT false,
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, purchase_order_id)
);

CREATE INDEX idx_supplier_part_reviews_shop_vendor
  ON public.supplier_part_reviews (shop_id, vendor_id, created_at DESC);

CREATE INDEX idx_supplier_part_reviews_shop_branch
  ON public.supplier_part_reviews (shop_id, supplier_branch_id)
  WHERE supplier_branch_id IS NOT NULL;
```

### 2.6 `job_intel_playbooks`
Structured diagnostic & bidding playbooks storing likely causes, pre-bid gotchas, companion parts, verification steps, and typical hours under strict provenance (`source_type`) and SAE J2012 make-scoping checks:
```sql
CREATE TABLE public.job_intel_playbooks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  make TEXT,
  model TEXT,
  year_from SMALLINT CHECK (year_from IS NULL OR (year_from >= 1950 AND year_from <= 2100)),
  year_to SMALLINT CHECK (year_to IS NULL OR (year_to >= 1950 AND year_to <= 2100)),
  engine_pattern TEXT,
  dtc_code TEXT CHECK (dtc_code IS NULL OR dtc_code ~ '^[PBCU][0-9A-FX]{4}$'),
  job_keyword TEXT NOT NULL,
  title TEXT NOT NULL,
  likely_causes_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  pre_bid_gotchas TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  companion_parts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  tech_steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  typical_hours NUMERIC(6,2) CHECK (typical_hours IS NULL OR typical_hours >= 0),
  source_type TEXT NOT NULL CHECK (
    source_type IN ('SHOP_AUTHORED', 'COMMUNITY_CC_BY_SA', 'NHTSA_DERIVED', 'HISTORICAL_LEARNED')
  ),
  attribution_text TEXT,
  verified_count INTEGER NOT NULL DEFAULT 0 CHECK (verified_count >= 0),
  last_verified_at TIMESTAMPTZ,
  last_verified_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (year_from IS NULL OR year_to IS NULL OR year_from <= year_to),
  CHECK (source_type <> 'COMMUNITY_CC_BY_SA' OR (attribution_text IS NOT NULL AND btrim(attribution_text) <> '')),
  CHECK (dtc_code IS NULL OR dtc_code !~ '^[PBCU][13]' OR (make IS NOT NULL AND btrim(make) <> ''))
);

CREATE INDEX idx_job_intel_playbooks_shop_dtc
  ON public.job_intel_playbooks (shop_id, dtc_code)
  WHERE dtc_code IS NOT NULL;

CREATE INDEX idx_job_intel_playbooks_shop_ymm
  ON public.job_intel_playbooks (shop_id, lower(make), lower(model), year_from, year_to);

CREATE INDEX idx_job_intel_playbooks_keyword_trgm
  ON public.job_intel_playbooks USING GIN (job_keyword gin_trgm_ops);

CREATE INDEX idx_job_intel_playbooks_title_trgm
  ON public.job_intel_playbooks USING GIN (title gin_trgm_ops);
```

### 2.7 Mandatory RLS & Portal Isolation Policy (All 4 New Tenant Tables)
Applied identically to `supplier_branches`, `part_interchange_codes`, `supplier_part_reviews`, and `job_intel_playbooks` inside `0008`:
```sql
DO $$
DECLARE
  tbl TEXT;
  v17_tables TEXT[] := ARRAY[
    'supplier_branches',
    'part_interchange_codes',
    'supplier_part_reviews',
    'job_intel_playbooks'
  ];
BEGIN
  FOREACH tbl IN ARRAY v17_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format(
      $pol$CREATE POLICY tenant_isolation ON public.%I FOR ALL TO om_app
        USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
        WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);$pol$,
      tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO om_app;', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM om_portal;', tbl);
  END LOOP;
END
$$;
```
**Security Invariant:** `om_portal` retains zero grants on all 4 new tables (`REVOKE ALL`). Neither internal vendor commissions/costs nor mechanic `job_intel_playbooks` / historical `tech_time_entries` medians can ever be exposed through the public customer portal.

---

## 3. Pure `BigInt` Financial & SLA Math Invariants (`@openmechanic/finance`)

All marketplace financial and SLA calculations live in `packages/finance/src/marketplace.ts` (re-exported via `packages/finance/src/index.ts`), using **zero IEEE-754 floating-point arithmetic** for money.

### 3.1 Commission Fee Calculation
```ts
export const MAX_MARKETPLACE_COMMISSION_BPS = 2500;

export function calculateMarketplaceFeeCents(
  partsSubtotalCents: bigint,
  commissionBps: number,
): bigint {
  if (partsSubtotalCents < 0n) {
    throw new FinanceMathError(`partsSubtotalCents must be >= 0n, got ${partsSubtotalCents}`);
  }
  if (
    !Number.isInteger(commissionBps) ||
    commissionBps < 0 ||
    commissionBps > MAX_MARKETPLACE_COMMISSION_BPS
  ) {
    throw new FinanceMathError(
      `commissionBps must be an integer between 0 and ${MAX_MARKETPLACE_COMMISSION_BPS}, got ${commissionBps}`,
    );
  }
  return mulDivHalfUp(partsSubtotalCents, BigInt(commissionBps), 10000n);
}
```

### 3.2 Net Attributable Parts Subtotal Invariant
- **Line Subtotal:** For each PO line, `qtyMicro = qtyToMicro(qty)` (`10^4` fixed scale) and `linePartsCents = mulDivHalfUp(qtyMicro, unitCostCents, 10000n)`.
- **Strict Exclusions:** `core_cost_cents`, freight/delivery charges, and sales tax are **never** included in `partsSubtotalCents` or `estimated_marketplace_fee_cents`.
- **Order-Time vs. Post-Receive Adjustment:**
  - At order creation (`POST /v1/marketplace/orders`): `netQty = qty_ordered`.
  - At receiving / RMA (`POST /v1/purchase-orders/:id/receive`): if `po.status` becomes `PARTIALLY_RECEIVED` or `RECEIVED`, recompute `netQty = max(0, qty_received - qty_returned)` for received/returned lines (and `0` for `CANCELLED` lines) so `estimated_marketplace_fee_cents` reflects actual kept parts minus defective/wrong-fit RMAs. If PO is `CANCELLED`, set `estimated_marketplace_fee_cents = 0n`.

### 3.3 Promised ETA & Delivery SLA State Rules
- **Cutoff & Promised ETA (`computePromisedEtaAt`):**
  - Given `orderedAt: Date`, `branch.cutoffTimeLocal` (`HH:MM:SS`), `branch.timezone` (IANA string via `Intl.DateTimeFormat`), and `branch.hotshotEtaMinutes`:
    - Convert `orderedAt` to wall-clock `(localDate, localTime)` in `branch.timezone`.
    - If `localTime <= branch.cutoffTimeLocal`, `promised_eta_at = orderedAt + hotshotEtaMinutes * 60_000ms`.
    - If `localTime > branch.cutoffTimeLocal`, roll `promised_eta_at` to the next business day (skipping Sunday if `cutoff` rolls into Sunday, or next calendar day `09:00` local + `hotshotEtaMinutes`—keep pure deterministic helper `computePromisedEtaAt` testable with explicit inputs!).
- **Deterministic SLA Status (`evaluatePoSlaStatus`):**
  - `stored` (`purchase_orders.sla_status`):
    - If `po.status === 'CANCELLED'` or any line is `'BACKORDERED'` past `promised_eta_at`: `'MISSED'`.
    - If `delivered_at !== null`: `delivered_at <= promised_eta_at ? 'ON_TIME' : 'LATE'` (or `'ON_TIME'` if `promised_eta_at === null`).
    - Otherwise `'PENDING'`.
  - `effective` (live read projection for `/v1/dispatch` & `/v1/purchase-orders/:id/delivery`, given `now = new Date()`):
    - If `delivered_at !== null` or `stored === 'MISSED'`: returns `stored`.
    - If `promised_eta_at === null`: `'PENDING'`.
    - If `now > promised_eta_at`: `'LATE'` (`late_minutes = Math.max(1, Math.floor((now - promised_eta_at) / 60_000))`).
    - If `now >= promised_eta_at - 15 * 60_000`: `'AT_RISK'`.
    - Otherwise `'ON_TIME'` (for PO `sla_status`) / `'ON_TRACK'` (in `/v1/dispatch` `parts_eta_summary.sla_status`).

---

## 4. Exact API Endpoint & DTO Contracts (`apps/api`)

All endpoints require `requireAuth` (tenant-isolated via `runTenantTx`, returning `404` across tenants under `FORCE RLS`) and emit Zod-validated JSON shapes defined in `packages/contracts/src/marketplace.ts` & `job-intel.ts`.

### 4.1 `GET /v1/marketplace/search`
- **Route File:** `apps/api/src/routes/marketplace.ts`
- **Query Params:**
  - `q?: string` (SKU, OEM `#`, description, brand, or keyword)
  - `oem_part_number?: string`
  - `vin?: string`, `year?: number`, `make?: string`, `model?: string`
  - `brand_tier?: 'OEM' | 'OE_EQUIVALENT' | 'PREMIUM' | 'ECONOMY'`
  - `vendor_id?: string (uuid)`
  - `max_radius_miles?: number` (default `50`, max `500`)
  - `shop_lat?: number`, `shop_lng?: number` (overrides `shops.latitude`/`shops.longitude` if provided)
  - `in_stock_only?: 'true' | 'false'`
  - `limit?: number` (default `40`, max `100`)
- **Query Execution Strategy (< 10 ms Budget):**
  1. Normalize `q_norm = q.toUpperCase().replace(/[^A-Z0-9]/g, '')` and `oem_norm`.
  2. Resolve anchor coordinates: `(lat0, lng0)` from query override or active `shops` row.
  3. If `(lat0, lng0)` present, execute **rectangular bounding-box B-tree pre-filter** on `supplier_branches` (`idx_supplier_branches_shop_geo`) + **clamped Haversine** (`3958.7613 * acos(LEAST(1.0, GREATEST(-1.0, ...)))`) filtering `distance_miles <= LEAST(max_radius_miles, delivery_radius_miles)` (also keeping branches with `NULL` coordinates if no coordinates filter is set, flagged `distance_miles: null`).
  4. Match `part_interchange_codes` using composite B-tree `text_pattern_ops` (`oem_part_norm = ANY(...)` / `LIKE 'Q%'` for exact/short-code/prefix) and `gin_trgm_ops` for substring `q.length >= 3`, joined with `vendor_catalog_items` and `vendors`, plus shop `inventory_items` (`source: 'INVENTORY'`).
  5. Hydrate vendor/branch rolling 90-day scorecard (`on_time_pct`, `fitment_accuracy_pct`, `avg_rating`, `review_count`) and compute retail `sell_price_cents` via `calculatePartSellPrice` + `promised_eta_at` + `cutoff_warning`.
- **Response (`200 OK`):**
  ```ts
  {
    query: string;
    normalized_code: string;
    shop_coordinates: { latitude: number | null; longitude: number | null };
    items: MarketplaceSearchOffer[];
  }
  ```
  Each `MarketplaceSearchOffer` includes: `id`, `source` (`'INVENTORY' | 'MARKETPLACE_CATALOG' | 'INTERCHANGE_MATCH'`), `vendor_id`, `vendor_name`, `supplier_branch_id`, `branch_name`, `branch_code`, `distance_miles`, `delivery_radius_miles`, `hotshot_eta_minutes`, `cutoff_time_local`, `promised_eta_at`, `cutoff_passed`, `delivery_method`, `sku`, `part_number`, `oem_part_number`, `brand`, `brand_tier` (`'OEM' | 'OE_EQUIVALENT' | 'PREMIUM' | 'ECONOMY' | null`), `description`, `unit_cost_cents`, `core_cents`, `list_price_cents`, `sell_price_cents`, `matrix_tier_label`, `in_stock_qty`, `pack_qty`, `marketplace_commission_bps`, `estimated_marketplace_fee_cents`, `source_type`, `scorecard: { avg_rating, review_count, on_time_pct, fitment_accuracy_pct }`.

### 4.2 `GET /v1/marketplace/branches`, `POST /v1/marketplace/branches`, & `POST /v1/marketplace/interchange`
- Supporting tenant-scoped endpoints so shops/tests/UI can register local `supplier_branches` (coordinates, cutoff, hotshot ETA, `marketplace_commission_bps` 0..2500) and upload/create `part_interchange_codes` mappings (`SHOP_UPLOAD` | `SUPPLIER_FEED` | `PO_HISTORY`) cleanly via API.
- `POST /v1/marketplace/branches` & `POST /v1/marketplace/interchange` require `OWNER | MANAGER | PARTS_MANAGER | SERVICE_ADVISOR`.

### 4.3 `POST /v1/marketplace/orders`
- **Idempotency (S-04 Mandatory & Race-Free):**
  - Requires `Idempotency-Key` header (or `idempotency_key` body fallback; `400 IDEMPOTENCY_KEY_REQUIRED` if missing).
  - Inside `runTenantTx`, serialize concurrent identical requests via `SELECT pg_advisory_xact_lock(hashtext('mkt:' || $1 || ':' || $2))` (`[session.shopId, idempotencyKey]`) before checking `idempotency_keys` (`scope = 'MARKETPLACE_ORDER'`, `request_hash = sha256Json(body)`):
    - If row exists and `request_hash !== expectedHash`, return `409 IDEMPOTENCY_KEY_REUSED`.
    - If row exists and hashes match, replay stored `{ status, response_jsonb }` with `idempotent_replay: true`.
  - Use `purchase_orders.idempotency_key = 'marketplace:' || idempotencyKey` and `po_number = 'MKT-' || ... || '-' || randomUUID().slice(0, 6).toUpperCase()` so concurrent distinct requests never collide on `purchase_orders` unique constraints.
- **Body Schema:**
  ```ts
  {
    vendor_id: string; // uuid
    supplier_branch_id?: string | null; // uuid, must belong to vendor_id in active shop
    ro_id?: string | null; // uuid
    delivery_method?: 'HOTSHOT_VAN' | 'COURIER' | 'SCHEDULED_ROUTE' | 'WILL_CALL' | 'CARRIER';
    auto_submit?: boolean; // default true
    expected_at?: string | null; // ISO datetime override
    lines: Array<{
      ro_line_item_id?: string | null;
      sku: string;
      brand?: string | null;
      description: string;
      qty_ordered: number; // > 0
      unit_cost_cents: number; // int >= 0
      core_cost_cents?: number; // int >= 0, default 0 (excluded from commission!)
      bin_location?: string | null;
    }>; // min(1)
  }
  ```
- **Transaction Behavior:**
  1. Validates `vendor_id`, optional `supplier_branch_id` (verifying `branch.vendor_id === body.vendor_id`), and optional `ro_id` inside `runTenantTx`.
  2. Snapshots `marketplace_commission_bps = branch?.marketplace_commission_bps ?? 0`.
  3. Computes `partsSubtotalCents` using `calculatePoPartsSubtotalCents` (`unit_cost_cents` only, **never** `core_cost_cents`) and `estimated_marketplace_fee_cents = calculateMarketplaceFeeCents(partsSubtotalCents, commissionBps)`.
  4. Computes `promised_eta_at` via `computePromisedEtaAt` when branch exists (unless `expected_at` provided).
  5. Inserts `purchase_orders` + `po_lines` (updates `line_items.po_line_id` if `ro_line_item_id` given). If `auto_submit`, sets `status = 'SUBMITTED'`, `ordered_at = now()`, `vendor_order_id = 'MKT-...'`.
  6. Writes `idempotency_keys` (`scope = 'MARKETPLACE_ORDER'`) + `audit_logs` (`CREATE_MARKETPLACE_ORDER`), publishes `po.submitted` SSE event, returns `201 Created` (`200` on replay) with `{ purchase_order, lines, commission_summary: { parts_subtotal_cents, marketplace_commission_bps, estimated_marketplace_fee_cents }, idempotent_replay }`.

### 4.4 `GET /v1/purchase-orders/:id/delivery` & `PATCH /v1/purchase-orders/:id/delivery`
- Added in `apps/api/src/routes/parts.ts` (alongside existing PO receive updates).
- **`GET /v1/purchase-orders/:id/delivery`:**
  - Returns PO + branch info + `delivery_method`, `tracking_number`, `ordered_at`, `dispatched_at`, `delivered_at`, `promised_eta_at`, `sla_status` (stored), `effective_sla_status` (live computed), `late_minutes`, `marketplace_commission_bps`, `estimated_marketplace_fee_cents`, and `lines`. Returns `404 PO_NOT_FOUND` across tenants.
- **`PATCH /v1/purchase-orders/:id/delivery`:**
  - Body: `{ expected_version?: number, delivery_method?, tracking_number?, promised_eta_at?, dispatched_at?, delivered_at?, sla_status? }`.
  - Enforces optimistic `expected_version` if supplied (`409 VERSION_CONFLICT`), validates monotonic timestamps (`dispatched_at >= ordered_at` if both set; `delivered_at >= dispatched_at` if both set, else `400 INVALID_DELIVERY_TIMELINE`), auto-computes `sla_status` when `delivered_at` is provided (`delivered_at <= promised_eta_at ? 'ON_TIME' : 'LATE'`), logs `UPDATE_PO_DELIVERY` to `audit_logs`, publishes `po.delivery_updated` SSE event, and returns updated delivery payload.
- **Sync with `POST /v1/purchase-orders/:id/receive`:**
  - Stamp `delivered_at = COALESCE(delivered_at, now())` when `nextPoStatus === 'RECEIVED'`.
  - Update `purchase_orders.sla_status`: `'MISSED'` if `EXISTS (SELECT 1 FROM po_lines WHERE po_id = $1 AND status = 'BACKORDERED')` past `promised_eta_at`, else if `nextPoStatus === 'RECEIVED'` compute `'ON_TIME'` vs `'LATE'` against `promised_eta_at`.
  - Recompute `estimated_marketplace_fee_cents` using `@openmechanic/finance` `qtyToMicro(Math.max(0, Number(l.qty_received) - Number(l.qty_returned)))`, `mulDivHalfUp(qtyMicro, toBigInt(l.unit_cost_cents), 10000n)` summed across non-cancelled `po_lines` (strictly excluding `core_cost_cents` and taxes), and `calculateMarketplaceFeeCents(netPartsSubtotalCents, Number(po.marketplace_commission_bps))` (explicitly `0n` if `po.status === 'CANCELLED'`).

### 4.5 `GET /v1/marketplace/suppliers/scorecards`
- **Query Params:** `window_days?: number` (default `90`, bounded `7..365`), `vendor_id?: string (uuid)`.
- **Aggregated Metrics per Vendor / Active Branch (`shop_id` scoped):**
  - `vendor_id`, `vendor_name`, `branches[]` (branch-level breakdown with `marketplace_commission_bps`, `hotshot_eta_minutes`, `delivery_radius_miles`)
  - `total_orders`, `delivered_orders`, `on_time_orders`, `late_orders`, `on_time_pct` (`number | null`, 1 decimal), `avg_delivery_variance_minutes` (`number | null`)
  - `review_count`, `avg_rating` (`number | null`, 2 decimals), `fitment_accuracy_pct` (`number | null`), `comeback_rate_pct` (`number | null`)
  - `total_parts_spend_cents`, `total_estimated_marketplace_fee_cents`.

### 4.6 `GET /v1/marketplace/reviews` & `POST /v1/marketplace/reviews`
- **`GET /v1/marketplace/reviews`:** Filters by `vendor_id?`, `supplier_branch_id?`, `purchase_order_id?`, returns reviews joined with `po_number`, `vendor_name`, `branch_name`, `reviewer_name`.
- **`POST /v1/marketplace/reviews`:**
  - Body: `{ purchase_order_id, supplier_branch_id?, rating (int 1..5), fitment_ok (boolean), delivery_on_time (boolean), comeback_flag (boolean), comment?: string | null }`.
  - **Guards:**
    1. Fetch PO in `runTenantTx` -> `404 PO_NOT_FOUND` if missing or cross-tenant.
    2. Verify `po.status IN ('PARTIALLY_RECEIVED', 'RECEIVED', 'BILLED')` -> else `422 PO_NOT_FULFILLED` (*"Only received or billed purchase orders can be reviewed"*).
    3. Verify no existing review for `(shop_id, purchase_order_id)` -> else `409 REVIEW_ALREADY_EXISTS`.
    4. Use `supplier_branch_id = body.supplier_branch_id ?? po.supplier_branch_id ?? null` (if `body.supplier_branch_id` supplied, verify it belongs to `po.vendor_id`).
  - Returns `201 Created` `{ review }`.

### 4.7 `GET /v1/job-intel/lookup`
- **Route File:** `apps/api/src/routes/job-intel.ts`
- **Query Params:** `year?: number`, `make?: string`, `model?: string`, `engine?: string`, `dtc?: string`, `q?: string`, `ro_id?: string (uuid)`.
- **Behavior:**
  1. If `ro_id` is supplied, load vehicle `(year, make, model, engine)` and active `inspection_dtcs` codes from that RO in `runTenantTx` (`404 RO_NOT_FOUND` if invalid/cross-tenant). Explicit query params override RO fields when both supplied.
  2. **SAE J2012 DTC Classification:** Parse `dtc` (`^[PBCU][0-9A-F]{4}$`): `{ code, system, is_generic (pos2 in '0'|'2'), subsystem_hint }`.
  3. **Playbooks Ranking (`job_intel_playbooks`):**
     - Score and sort matching playbooks deterministically:
       - `+100` exact `dtc_code` match (and `+80` prefix `P030X` wildcard match)
       - `+60` exact `make` + `model` + `year BETWEEN year_from AND year_to`
       - `+30` `make` match (never match `P1/P3/C1/B1/U1` across different makes)
       - `+40` `job_keyword` / `title` trigram/ILIKE match on `q`
       - `+min(20, verified_count * 2)` verification boost.
  4. **Historical Labor Time Learning (`tech_time_entries`):**
     - Query completed shop jobs (`ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')`) summing `tech_time_entries` (`entry_kind = 'JOB_WORK' AND ended_at IS NOT NULL AND clocked_minutes BETWEEN 5 AND 1440`) per `job_id` alongside labor `line_items.billed_hours`.
     - Match by normalized job title/keyword (`q`) scoped first to `(make, model)` (`scope: 'YMM'` if `sample_count >= 3`), falling back to shop-wide across all makes (`scope: 'SHOP_WIDE'`).
     - Compute PostgreSQL `percentile_cont(0.25 | 0.50 | 0.75)` (`actual_p25_hours`, `actual_median_hours`, `actual_p75_hours`, `billed_median_hours`).
     - Confidence gating:
       - `sample_count < 3` -> `confidence: 'NONE'` (do not emit override warning)
       - `3 <= sample_count < 5` -> `confidence: 'LOW'`
       - `sample_count >= 5` -> `confidence: 'VERIFIED'`
     - `underbilled_warning = sample_count >= 3 && billed_median_hours > 0 && actual_median_hours > billed_median_hours * 1.20`.
  5. **NHTSA ODI Signals (`NhtsaVehicleProvider` + Complaints):**
     - Fetch recalls + TSBs (existing `NhtsaVehicleProvider` with `2500ms` timeout) + `api.nhtsa.gov/complaints/complaintsByVehicle?make=&model=&modelYear=` (with `2500ms` `AbortController` timeout and injectable mock provider in tests), grouping complaints by `components` into `complaint_clusters` (`{ component, count, crash_count, fire_count, sample_summaries[] }`). Degrades cleanly (`degraded: true`, empty arrays) when offline.

### 4.8 `POST /v1/job-intel/playbooks` & `GET /v1/job-intel/playbooks`
- `GET`: lists shop's `job_intel_playbooks` filtered by `make?`, `dtc?`, `q?`, `source_type?`.
- `POST`: creates a playbook row.
  - Validates Zod schema (`title`, `job_keyword`, `source_type`, `likely_causes_jsonb`, `pre_bid_gotchas`, `companion_parts_jsonb`, `tech_steps_jsonb`, `typical_hours?`, `attribution_text?`).
  - Rejects `COMMUNITY_CC_BY_SA` without `attribution_text` (`400 ATTRIBUTION_REQUIRED`).
  - Rejects OEM-specific `dtc_code` (`^[PBCU][13]`) without `make` (`400 MAKE_REQUIRED_FOR_OEM_DTC`).
  - Logs `CREATE_JOB_INTEL_PLAYBOOK` to `audit_logs` and returns `201 Created`.

### 4.9 `POST /v1/job-intel/playbooks/:id/verify`
- Body: `{ confirmed_hours?: number | null, add_gotcha?: string | null }`.
- Atomically increments `verified_count = verified_count + 1`, sets `last_verified_at = now()`, `last_verified_by_user_id = session.userId`, optionally updates `typical_hours` and appends unique `add_gotcha` to `pre_bid_gotchas`. Returns `404 PLAYBOOK_NOT_FOUND` across tenants.

### 4.10 Enhanced `GET /v1/dispatch` (Parts ETA & 4-State Macro-Status)
- Preserves all existing `cards` / `repair_orders` fields in `apps/api/src/routes/repair-orders.ts`, adding a single grouped `purchase_orders` + `po_lines` aggregation query filtered by `po.ro_id = ANY($1::uuid[])` (using `idx_purchase_orders_shop_ro_status`, keeping `EXPLAIN ANALYZE < 15 ms`, zero Seq Scan):
  - Evaluates backordered lines directly from `po_lines.status`: `EXISTS (SELECT 1 FROM po_lines pl WHERE pl.po_id = po.id AND pl.status = 'BACKORDERED')` (stored `purchase_orders.sla_status` remains `'PENDING' | 'ON_TIME' | 'AT_RISK' | 'LATE' | 'MISSED'`, storing `'MISSED'` when backordered past `promised_eta_at` or cancelled).
- New fields on each dispatch card:
  - `dispatch_stage`: `'TO_START' | 'WAITING_PARTS' | 'IN_PROGRESS' | 'FINISHED'`
    - `READY_PICKUP | INVOICED | CLOSED` -> `'FINISHED'`
    - `WAITING_PARTS` OR (`lane_status IN ('INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'IN_BAY', 'QC_ROAD_TEST')` AND `open_po_count > 0` AND (`lane_status === 'WAITING_PARTS'` OR `parts_eta_summary.sla_status IN ('LATE', 'BACKORDERED')`)) -> `'WAITING_PARTS'`
    - `IN_BAY | QC_ROAD_TEST` (when no late/backordered PO blocks the bay) -> `'IN_PROGRESS'`
    - `INTAKE | INSPECTION | AWAITING_AUTH` (otherwise) -> `'TO_START'`
  - `parts_eta_summary`:
    ```ts
    {
      open_po_count: number;
      received_po_count: number;
      earliest_eta_at: string | null;
      sla_status: 'NONE' | 'ON_TRACK' | 'DUE_SOON' | 'LATE' | 'BACKORDERED' | 'DELIVERED';
      late_minutes: number;
      primary_vendor_name: string | null;
      primary_branch_name: string | null;
      delivery_method: string | null;
    }
    ```
  - Worst-case precedence across an RO's POs: `BACKORDERED (from po_lines.status = 'BACKORDERED') > LATE (now() > promised_eta_at or sla_status = 'LATE' or 'MISSED') > DUE_SOON (AT_RISK / within 15m) > ON_TRACK > DELIVERED > NONE`.
  - Also update `/v1/bay/queue` in `apps/api/src/routes/bay-timecard.ts` to populate `parts_eta` from `promised_eta_at` and `'BACKORDERED'` (via `po_lines.status = 'BACKORDERED'`) when applicable instead of hardcoded `null`.

---

## 5. WCAG 2.2 SC 1.4.1 / 1.4.3 / 1.4.11 Dispatch Status Tokens & UI Design

### 5.1 4-State Macro-Status Grammar (Plus Crimson Late Escalation)
Every dispatch card and table row encodes status via **4 redundant channels** (**4px left rail** + **tinted surface / 2px alert border** + **distinct Lucide icon** + **uppercase text label** at `100%` opacity):

| State Key | UI Label | `lucide-react` Icon | Daylight Light (`bg` / `fg` / `rail`) | Under-Lift Dark (`bg` / `fg` / `rail`) |
| :--- | :--- | :--- | :--- | :--- |
| `TO_START` | `TO START` | `CircleDashed` | `#F1F5F9` / `#334155` (**9.45:1**) / `#475569` (**7.58:1**) | `#1E293B` / `#E2E8F0` (**11.87:1**) / `#94A3B8` (**7.60:1**) |
| `WAIT_PARTS` | `WAIT PARTS · ETA` | `Hourglass` (or `Truck`) | `#FFFBEB` / `#92400E` (**6.84:1**) / `#B45309` (**5.02:1**) | `#3B2305` / `#FDE68A` (**11.80:1**) / `#FBBF24` (**11.67:1**) |
| `PARTS_LATE` | `PARTS LATE +Nm` | `OctagonAlert` | `#FEF2F2` / `#991B1B` (**7.60:1**) / `#B91C1C` (**6.47:1**) | `#3B0D12` / `#FECACA` (**11.59:1**) / `#F87171` (**7.04:1**) |
| `IN_PROGRESS` | `IN PROGRESS` | `Wrench` (or `Gauge` on QC) | `#EFF6FF` / `#1E40AF` (**8.01:1**) / `#1D4ED8` (**6.70:1**) | `#172554` / `#BFDBFE` (**10.34:1**) / `#60A5FA` (**7.66:1**) |
| `FINISHED` | `FINISHED` | `CheckCircle2` | `#F0FDF4` / `#166534` (**6.81:1**) / `#15803D` (**5.02:1**) | `#052E16` / `#BBF7D0` (**12.30:1**) / `#22C55E` (**8.55:1**) |

- **Critical Contrast Fix (`tokens.css`):** Daylight `--monitor-solid` (`#F59E0B`) has `2.15:1` contrast on white and MUST NOT be used for the 4px rail or solid badge. Define dedicated `--dispatch-*` CSS custom properties in `apps/web/src/styles/tokens.css` using **`#B45309`** (`5.02:1` on `#FFFFFF`, `4.80:1` on `#F8FAFC`) for Daylight `waitparts-rail` and `waitparts-solid`, and prohibit `opacity-80`/`opacity-85` on semantic foreground labels.
- **Preserved E2E Hooks:** Keep `data-testid="dispatch-card-${card.id}"` and `data-testid="ro-card-${card.ro_number}"`; add `data-testid="dispatch-summary-strip"`, `data-testid="dispatch-filter-${stage}"`, and `data-testid="dispatch-parts-eta-${card.id}"`.

### 5.2 Surface Integration
1. **Dispatch Board (`/counter`):**
   - Add 4-pill **Shop Floor Summary Strip** (`To Start`, `Waiting on Parts` with late count badge, `In Progress`, `Finished`) with `tabular-nums` counts acting as 1-click board filters.
   - Render `DispatchStatusBadge` + conditional ETA/Late strip on Kanban cards and Table rows.
2. **Parts Marketplace & Accountability (`/counter/parts` + RO Split Pane `MarketplacePartsTab`):**
   - `/counter/parts`: Upgrade tabs with **Marketplace Search** (OEM `#` / interchange / brand tier filter / branch distance & cutoff ETA / supplier scorecard rating pill + 1-click **Order via Marketplace PO** with `Idempotency-Key`), **Open POs & Delivery SLA Timeline** (tracking #, `ON_TIME`/`AT_RISK`/`LATE` badge, `[Update Delivery]` + `[Leave Verified Review]` on received POs), and **Supplier Scorecards** tab.
   - `RoRightSplitPane.tsx` (`Parts` tab): Embed `MarketplacePartsTab` so advisors compare local branches and add/order parts directly onto the selected job.
3. **Job Intelligence (`/counter/ro/[id]` Right Pane `Repair Info` + `/bay/dvi/[roId]` DTC Drawer):**
   - Render `JobIntelPanel` displaying: (a) **Historical Shop Labor Card** (`Median Actual X.Xh · IQR A–B · Billed Y.Yh` + amber `Under-Billed Historically` badge when `> 20%`), (b) **Pre-Bid Gotchas & Companion Parts** (1-click `+ Add Companion Part` or `+ Add Labor/Cal Line` to active RO job), (c) **Ranked Playbooks** (`[Verify Helped]` button calling `POST /v1/job-intel/playbooks/:id/verify` + `[+ Save Shop Playbook]` modal), and (d) **NHTSA ODI Complaint Clusters, Recalls & TSB Summaries**.

---

## 6. Legal, IP & Seed Guardrails

### 6.1 Copyright & Licensing Firewall
1. **Zero OEM Manual Redistribution:** Never ingest, bundle, scrape, or cache ALLDATA, Mitchell 1 ProDemand, Identifix, MOTOR, or `charm.li` prose/diagrams. NHTSA ODI integration (`api.nhtsa.gov` + `static.nhtsa.gov`) strictly ingests public-domain government metadata and ODI summaries (17 U.S.C. § 105)—never mirroring copyrighted full-text OEM PDF attachments.
2. **Zero Auto Care ACES/PIES Bundling:** Never commit `VCdb`, `PCdb`, `PAdb`, `Qdb`, or `Brand Table` dumps to Git or seed scripts. `part_interchange_codes` stores tenant-isolated (`shop_id` RLS) shop-authored, supplier-feed, or PO-history mappings only.
3. **Playbook Provenance UI Notice:** The playbook creation form displays an explicit notice: *"Enter original shop observations and factual checklists (`SHOP_AUTHORED`) or attributed `CC-BY-SA 4.0` content. Do not paste copyrighted OEM manual text or diagrams."*

### 6.2 Seed Constraint (`seedTwoShops` Customer Count UNCHANGED)
- **`seedTwoShops(pool)` MUST remain completely unchanged** with respect to `customers`, `vehicles`, `repair_orders`, `line_items`, and `canned_jobs` counts (Shop A = 1 customer `Elena Vance`, Shop B = 1 customer `Marcus Sterling`) so all existing V1.0–V1.6 integration and backup tests pass without modification.
- All V1.7 demo showcase fixtures MUST be added exclusively inside **`seedGenuineMotorsDemoExtras(pool, seed)`** (idempotent `ON CONFLICT DO NOTHING` / conditional check):
  - Update Shop A (`Genuine Motors`) coordinates: `latitude = 38.0757, longitude = -122.5326` (Novato, CA).
  - Seed 3 `supplier_branches` for Shop A's existing vendors (e.g., `NAPA Novato Hub` 1.8 mi / 30 min / `250 bps`, `O'Reilly Petaluma DC` 11.4 mi / 45 min / `200 bps`, `Worldpac San Rafael` 9.2 mi / 40 min / `350 bps`).
  - Seed `part_interchange_codes` linking Shop A's catalog SKUs across `OEM`, `OE_EQUIVALENT`, `PREMIUM`, and `ECONOMY` tiers (e.g. GM OEM brake rotor/pad `#13514783` <-> ACDelco Gold / Akebono / Raybestos / Economy, plus short code `H7` / `PF63`).
  - Seed 2 marketplace `purchase_orders` linked to existing `seedGenuineMotorsDemoExtras` ROs: 1 `SUBMITTED` on-track (`promised_eta_at = now() + 35 minutes`) and 1 `SUBMITTED` late (`promised_eta_at = now() - 25 minutes`) to light up `WAIT PARTS · ETA` and `PARTS LATE` on the Dispatch Board immediately, plus 1 historical `RECEIVED` PO with a verified `supplier_part_reviews` row.
  - Seed 3 `job_intel_playbooks` (`SHOP_AUTHORED` & `NHTSA_DERIVED` — e.g., `2018 GMC Yukon Denali` `P0300` AFM/lifter & ignition check, `2021 Toyota 4Runner` front brake & seized caliper bolt gotcha, generic `P0420` catalyst/exhaust-leak pre-check) + 4 completed historical `tech_time_entries` (`JOB_WORK`) rows on closed Shop A ROs so historical labor median/IQR displays immediately.

---

## 7. Disjoint Stage 2 Worker Assignments & Verification Matrix

No two Stage 2 workers may write to the same file. Every worker adheres strictly to this ownership map:

| Stage 2 Worker | Exclusive Write Scope | Must NOT Touch |
| :--- | :--- | :--- |
| **`db-rls-builder`** | `packages/db/migrations/0008_parts_marketplace_and_job_intel.sql`, `packages/db/src/schema.ts`, `packages/db/src/seed.ts`, `packages/db/src/client.test.ts` | `packages/contracts/**`, `packages/finance/**`, `apps/**` |
| **`contracts-finance-builder`** | `packages/contracts/src/{enums.ts,entities.ts,marketplace.ts,job-intel.ts,index.ts}`, `packages/contracts/tests/contracts.test.ts`, `packages/finance/src/{marketplace.ts,index.ts}`, `packages/finance/tests/{finance.test.ts,finance.property.test.ts}` | `packages/db/**`, `apps/**` |
| **`api-domain-builder`** | `apps/api/src/{server.ts,events.ts}`, `apps/api/src/routes/{marketplace.ts,job-intel.ts,parts.ts,repair-orders.ts,bay-timecard.ts}`, `apps/api/tests/v17.test.ts`, `apps/worker/src/**` | `packages/db/**`, `packages/contracts/**`, `packages/finance/**`, `apps/web/**` |
| **`design-system-owner`** | `apps/web/src/styles/tokens.css`, `apps/web/src/components/ui/{Badge.tsx,index.ts}` | `apps/api/**`, `apps/web/src/app/**`, `apps/web/src/components/{counter,bay}/**` |
| **`marketplace-ui-builder`** | `apps/web/src/lib/marketplace-api.ts`, `apps/web/src/app/(counter)/counter/parts/page.tsx`, `apps/web/src/components/counter/MarketplacePartsTab.tsx` | `apps/api/**`, `apps/web/src/styles/**`, `apps/web/src/app/(counter)/counter/page.tsx`, `RoRightSplitPane.tsx` |
| **`intel-dispatch-ui-builder`** | `apps/web/src/lib/job-intel-api.ts`, `apps/web/src/app/(counter)/counter/page.tsx`, `apps/web/src/components/counter/{ro-types.ts,JobIntelPanel.tsx,RoRightSplitPane.tsx}`, `apps/web/src/components/bay/DviBuilder.tsx` | `apps/api/**`, `apps/web/src/styles/**`, `apps/web/src/app/(counter)/counter/parts/page.tsx`, `MarketplacePartsTab.tsx` |
| **`qa-security-verifier`** | `tests/e2e/stage9-v17.spec.ts` (read-only on `packages/**`, `apps/api/**`, `apps/web/**`) | Production source files |

### Stage 2 Exit & Critic Gate 2 Verification Requirements
1. **RLS & Security (`apps/api/tests/v17.test.ts`):** Verify `om_app` cross-tenant isolation across all 4 new tables (`404` on foreign IDs, `42501` on cross-tenant `INSERT`), `om_portal` `REVOKE ALL` (`42501` on direct `SELECT`), `Idempotency-Key` replay/mismatch (`409`) on `POST /v1/marketplace/orders`, and verified-PO review gate (`422 PO_NOT_FULFILLED`, `409 REVIEW_ALREADY_EXISTS`).
2. **Pure `BigInt` Financial & SLA Property Tests (`packages/finance`):** 10,000-case property tests verifying zero float drift in `calculateMarketplaceFeeCents`, exclusion of `core_cost_cents`/tax, `0..2500` bps bounds, and `computePromisedEtaAt` / `evaluatePoSlaStatus` cutoff & late boundaries.
3. **Query Latency (`EXPLAIN ANALYZE`):** `/v1/marketplace/search` (bounding-box + `text_pattern_ops`) and enhanced `/v1/dispatch` (PO ETA hydration) both `< 15 ms` with zero Seq Scan on large RLS tables.
4. **Playwright E2E + `axe-core` Dual-Theme Visual QA (`tests/e2e/stage9-v17.spec.ts`):** Verify 0 `color-contrast` violations and 0 horizontal overflow across `1440px`, `720px`, and `344px` in both `daylight` and `underlift` themes across `/counter` (4-state summary strip + `PARTS LATE` card), `/counter/parts` (marketplace search, order, delivery update, verified review, scorecards), `/counter/ro/[id]` (split-pane Marketplace & Job Intel tabs), and `/bay/dvi/[roId]` (DTC intel drawer).
