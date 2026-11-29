# OpenMechanic V1.13 Architecture & Implementation Plan: Full R.O. Writer Parity Suite (`v0.13.0`)

> **Owner:** V1.13 Architect (`@v113-architect`)  
> **Target Release:** OpenMechanic V1.13 (`v0.13.0` — Full R.O. Writer Parity Suite)  
> **Stage:** V1.13 Stage 1 Longview Strategic Plan (Pre-Build Gate 1 Target)  
> **Research Input:** [docs/research/10-ro-writer-parity-and-inventory.md](file:///Users/zacharyzell/OpenMechanic/docs/research/10-ro-writer-parity-and-inventory.md)  
> **Baseline Codebase Inspected:** `packages/db/migrations/{0001,0002,0003,0004,0008,0009,0011,0012}*.sql`, `packages/db/src/{schema,seed,index,client.test}.ts`, `packages/db/src/data/{us-vehicle-specs,maintenance-schedules}.ts`, `packages/contracts/src/{index,enums,adapters,portal,data-hub}.ts`, `packages/finance/src/{index,rounding,line-calc,matrices,marketplace,ledger}.ts`, `apps/adapters/src/{index,server,providers/{accounting,payments,sms}}.ts`, `apps/worker/src/{index,jobs/nhtsa-tsb-sync}.ts`, `apps/api/src/{events,server,routes/{parts,repair-orders,invoices-exports,print,schedule-comms,webhooks,integrations,data-hub,settings}}.ts`, `apps/web/src/app/globals.css`, `apps/web/src/components/counter/{CounterShell,RoModals}.tsx`, `apps/web/src/components/ui/VinBarcodeScannerModal.tsx`, `apps/web/src/app/(counter)/counter/{reports,settings,data-hub,intake,ro/[id]/page,ro/[id]/stickers/page,ro/[id]/print/page}.tsx`, `tests/rls/{rls-penetration,explain-latency}.test.ts`.

---

## 1. Executive Summary & V1.13 Scope Boundaries

OpenMechanic V1.13 (`v0.13.0`) closes the remaining operational and hardware parity gaps with legacy shop-management platforms across four cohesive pillars while maintaining zero seat taxes, strict multi-tenant RLS isolation, exact `BigInt` financial math, and clean IP/legal boundaries:

1. **Parts Stockroom Inventory, Cycle Counts & Tire/DOT Module (`Z54` `/counter/inventory`):**
   - Extends the existing `inventory_items` table (`0001`) with physical stockroom constraints (`qty_on_hand >= 0`, `qty_reserved >= 0`, `qty_on_hand >= qty_reserved`), tire/category metadata, and creates the immutable `inventory_movements` ledger (`REVOKE UPDATE, DELETE FROM om_app`).
   - Enforces deterministic `SELECT ... FOR UPDATE` row locking across manual adjustments, batch cycle counts, PO stock receipts (weighted moving-average `BigInt` cost), and RO line-item `qty_reserved` -> `RO_CONSUME` / `RO_RELEASE` transitions (`409 INSUFFICIENT_STOCK` on shortfall).
   - Adds `tire_dot_registrations` with strict 49 CFR § 574.5 DOT TIN validation (`8–13` alphanumeric characters ending in valid `WWYY`), 6-year tire age advisories, road-hazard warranty tracking, and bay TPMS relearn instructions.
2. **QuickBooks Online (QBO) Two-Way Sync + Stripe Terminal Tap-to-Pay (`Z55`):**
   - Extends `shop_integrations.provider` CHECK (preserving all 10 `0012` providers + `'quickbooks'`) and `idempotency_keys.scope` CHECK (preserving all 8 `0012` scopes + `'QBO_SYNC'`, `'TERMINAL_COLLECT'`).
   - Adds `accounting_sync_records` + `QuickBooksAdapter` supporting QBO v3 `Invoice`, `Payment`, and `Bill` push plus two-way `Payment`/`Invoice` pull reconciliation using exact `BigInt` decimal formatting (`formatCentsToDecimal`).
   - Adds `StripeTerminalAdapter` (`connection_tokens`, `card_present` `PaymentIntent`, and idempotent settlement + webhook reconciliation publishing `invoice.payment_recorded`).
   - Both QBO Sync and Stripe Terminal strictly enforce `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode without shop credentials and support an explicit opt-in `SANDBOX` mode displaying a clear `SANDBOX` badge.
3. **Mobile VIN Barcode Scanner, `2in x 2in` Oil Sticker / `80mm` Thermal Receipt & Live 2-Way SMS Inbox (`Z56`):**
   - Mounts the shared `VinBarcodeScannerModal` (`BarcodeDetector` + USB HID keyboard-wedge + manual paste fallback) into `/counter/data-hub` and `/bay` (`BayWorkbench.tsx`) alongside existing `/counter/intake`.
   - Adds scoped CSS Paged Media `@page` rules (`om-sticker-2x2`, `om-receipt-80mm`) in `globals.css` and dedicated routes `/counter/ro/[id]/sticker` and `/counter/ro/[id]/receipt` (preserving `/counter/ro/[id]/stickers` and `/counter/ro/[id]/print`).
   - Ships dedicated `/counter/inbox` (`Z56`) with customer-grouped threads, unread badges, live SSE updates (`comms.message_created`), live Twilio `ByoTwilioSmsNotifier` dispatch, and strict TCPA `STOP` enforcement (`422 SMS_OPTED_OUT` when `customers.sms_opt_in = false` / `sms_opt_out = true`).
4. **1,000+ Vehicle Quick-Specs, 150+ Maintenance Schedules & Scheduled NHTSA Background Sync:**
   - Expands `US_VEHICLE_SERVICE_SPECS` (`121 -> >= 1,000` North American trims across `2005–2026`) and `US_MAINTENANCE_SCHEDULES` (`45 -> >= 150` normal & severe-duty schedules) strictly under `17 U.S.C. § 102(b)` objective facts and `17 U.S.C. § 105` public-domain federal works.
   - Adds B-tree sort and `pg_trgm` GIN indexes on `vehicle_service_specs` for sub-15 ms `/v1/data-hub/specs` pagination (`total`, `limit`, `offset`, `has_more`).
   - Adds `nhtsa_sync_schedules` + `apps/worker/src/jobs/nhtsa-scheduler.ts` enforcing `assertAllowedNhtsaFeedUrl` (`https://static.nhtsa.gov/odi/ffdd/...`) and `redirect: 'manual'` on every scheduled execution.

### Explicit Invariants & Non-Goals
- **`seedTwoShops()` 100% Untouched:** Zero rows added to or removed from `seedTwoShops()`, preserving the exact `1` customer invariant on Shop A required by [tests/rls/rls-penetration.test.ts:80](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts#L80) and `100` ROs / `210` line items invariants. All V1.13 demo data (`1,000+` specs, `150+` schedules, extra stockroom items, initial `inventory_movements`, `tire_dot_registrations`, and `nhtsa_sync_schedules`) is seeded exclusively via `seedGenuineMotorsDemoExtras()` / `seedObjectiveCatalogs()`.
- **PCI-DSS SAQ A Boundary:** `StripeTerminalAdapter` only exchanges `connection_tokens`, `PaymentIntent` IDs, `client_secret`, `card_last4`, and `auth_code`. Raw PAN/CVV/track fields remain strictly rejected (`assertSaqACompliance`).
- **`DEBRAND_CLEAN`:** Zero banned competitor/demo strings anywhere in migrations, seeds, specs, UI copy, or tests.

---

## 2. Database Migration `0013_inventory_tires_qbo_terminal_inbox.sql`

Target file: `packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql`  
Corresponding Drizzle schema updates: `packages/db/src/schema.ts`

### 2.1 Existing Table Extensions (`inventory_items`, `customers`, `customer_messages`, `vehicle_service_specs`)

> **Important Baseline Fact:** `public.inventory_items` was already created in [0001_initial_schema.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0001_initial_schema.sql#L303-L320) and protected with `ENABLE + FORCE ROW LEVEL SECURITY` (`tenant_isolation` for `om_app`) and `REVOKE ALL FROM om_portal` in [0002_rls_and_triggers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0002_rls_and_triggers.sql#L51-L171). Migration `0013` **extends** `inventory_items` with `ALTER TABLE` — it must **not** run `CREATE TABLE inventory_items`.

1. **Extend `public.inventory_items`:**
   ```sql
   ALTER TABLE public.inventory_items
     ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'PART'
       CHECK (category IN ('PART', 'TIRE', 'FLUID', 'SUPPLY', 'BATTERY', 'CORE')),
     ADD COLUMN IF NOT EXISTS part_condition TEXT NOT NULL DEFAULT 'NEW_AFTERMARKET'
       CHECK (part_condition IN ('NEW_OEM', 'NEW_AFTERMARKET', 'REMAN', 'USED', 'CUSTOMER_SUPPLIED')),
     ADD COLUMN IF NOT EXISTS tire_size TEXT,
     ADD COLUMN IF NOT EXISTS is_tire BOOLEAN NOT NULL DEFAULT false,
     ADD COLUMN IF NOT EXISTS preferred_vendor_id UUID REFERENCES public.vendors(id) ON DELETE SET NULL,
     ADD COLUMN IF NOT EXISTS last_counted_at TIMESTAMPTZ;

   ALTER TABLE public.inventory_items
     ADD CONSTRAINT inventory_items_qty_on_hand_nonneg CHECK (qty_on_hand >= 0),
     ADD CONSTRAINT inventory_items_qty_reserved_nonneg CHECK (qty_reserved >= 0),
     ADD CONSTRAINT inventory_items_qty_available_nonneg CHECK (qty_on_hand >= qty_reserved);

   CREATE INDEX IF NOT EXISTS idx_inventory_items_shop_bin
     ON public.inventory_items (shop_id, bin_location, sku);

   CREATE INDEX IF NOT EXISTS idx_inventory_items_shop_low_stock
     ON public.inventory_items (shop_id, reorder_point)
     WHERE (qty_on_hand - qty_reserved) <= reorder_point;
   ```
2. **Extend `public.customers` & `public.customer_messages`:**
   - `customers` already uses `sms_opt_in BOOLEAN NOT NULL DEFAULT false` (`0001:227`) updated by `webhooks.ts` (`STOP`/`START`). Add an explicit `sms_opted_out_at TIMESTAMPTZ` column (set on `STOP`, cleared on `START`) plus a generated `sms_opt_out` column so callers checking either flag stay synchronized without breaking existing routes:
   ```sql
   ALTER TABLE public.customers
     ADD COLUMN IF NOT EXISTS sms_opted_out_at TIMESTAMPTZ,
     ADD COLUMN IF NOT EXISTS sms_opt_out BOOLEAN GENERATED ALWAYS AS (
       NOT sms_opt_in OR sms_opted_out_at IS NOT NULL
     ) STORED;

   ALTER TABLE public.customer_messages
     ADD COLUMN IF NOT EXISTS delivery_status TEXT NOT NULL DEFAULT 'LOCAL'
       CHECK (delivery_status IN ('LOCAL', 'QUEUED', 'SENT', 'DELIVERED', 'FAILED')),
     ADD COLUMN IF NOT EXISTS delivery_error TEXT;

   CREATE INDEX IF NOT EXISTS idx_customer_messages_shop_cust_created
     ON public.customer_messages (shop_id, customer_id, created_at DESC);

   CREATE INDEX IF NOT EXISTS idx_customer_messages_shop_unread
     ON public.customer_messages (shop_id, created_at DESC)
     WHERE direction = 'INBOUND' AND read_at IS NULL;
   ```
3. **Extend `public.vehicle_service_specs` Indices:**
   ```sql
   CREATE INDEX IF NOT EXISTS idx_vehicle_service_specs_sort
     ON public.vehicle_service_specs (lower(make), lower(model), year_to DESC NULLS LAST, lower(coalesce(engine, '')));

   CREATE INDEX IF NOT EXISTS idx_vehicle_service_specs_make_trgm
     ON public.vehicle_service_specs USING GIN (make gin_trgm_ops);

   CREATE INDEX IF NOT EXISTS idx_vehicle_service_specs_model_trgm
     ON public.vehicle_service_specs USING GIN (model gin_trgm_ops);

   CREATE INDEX IF NOT EXISTS idx_vehicle_service_specs_engine_trgm
     ON public.vehicle_service_specs USING GIN (coalesce(engine, '') gin_trgm_ops);
   ```

### 2.2 Preserve-and-Extend CHECK Constraints

1. **`shop_integrations.provider` CHECK (preserve all 10 `0012` providers + `'quickbooks'`):**
   ```sql
   DO $$
   DECLARE c_name TEXT;
   BEGIN
     SELECT conname INTO c_name
     FROM pg_constraint
     WHERE conrelid = 'public.shop_integrations'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%twilio%';
     IF c_name IS NOT NULL THEN
       EXECUTE format('ALTER TABLE public.shop_integrations DROP CONSTRAINT %I', c_name);
     END IF;
   END $$;

   ALTER TABLE public.shop_integrations
     ADD CONSTRAINT shop_integrations_provider_check
     CHECK (lower(provider) IN (
       'twilio',
       'stripe',
       'partstech',
       'worldpac',
       'nexpart',
       'carfax',
       'smtp',
       'motor_daas',
       'autodata',
       'haynespro',
       'quickbooks'
     ));
   ```
2. **`idempotency_keys.scope` CHECK (preserve all 8 `0012` scopes + `'QBO_SYNC'`, `'TERMINAL_COLLECT'`):**
   ```sql
   DO $$
   DECLARE c_name TEXT;
   BEGIN
     SELECT conname INTO c_name
     FROM pg_constraint
     WHERE conrelid = 'public.idempotency_keys'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%PO_SUBMIT%';
     IF c_name IS NOT NULL THEN
       EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT %I', c_name);
     END IF;
   END $$;

   ALTER TABLE public.idempotency_keys
     ADD CONSTRAINT idempotency_keys_scope_check
     CHECK (scope IN (
       'PO_SUBMIT',
       'MARKETPLACE_ORDER',
       'PAYMENT',
       'PORTAL_AUTH',
       'BATCH_PAYMENT',
       'CAMPAIGN_SEND',
       'PROMO_REDEEM',
       'WHOLESALER_CART_IMPORT',
       'QBO_SYNC',
       'TERMINAL_COLLECT'
     ));
   ```

### 2.3 Four New Tables (`0013`)

1. **`public.inventory_movements` (Immutable Stockroom Ledger):**
   - Columns:
     - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
     - `shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE`
     - `inventory_item_id UUID NOT NULL REFERENCES public.inventory_items(id) ON DELETE RESTRICT`
     - `ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL`
     - `ro_line_item_id UUID REFERENCES public.line_items(id) ON DELETE SET NULL`
     - `po_id UUID REFERENCES public.purchase_orders(id) ON DELETE SET NULL`
     - `movement_type TEXT NOT NULL CHECK (movement_type IN ('OPENING_BALANCE', 'RECEIVE_PO', 'RO_RESERVE', 'RO_RELEASE', 'RO_CONSUME', 'CYCLE_COUNT', 'ADJUSTMENT'))`
     - `qty_delta NUMERIC(10,4) NOT NULL`
     - `qty_after NUMERIC(10,4) NOT NULL CHECK (qty_after >= 0)`
     - `reserved_after NUMERIC(10,4) NOT NULL DEFAULT 0.0000 CHECK (reserved_after >= 0)`
     - `unit_cost_cents BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0)`
     - `value_delta_cents BIGINT NOT NULL DEFAULT 0`
     - `bin_location TEXT`
     - `reason TEXT`
     - `created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL`
     - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Indexes:
     - `idx_inventory_movements_shop_item_created ON public.inventory_movements (shop_id, inventory_item_id, created_at DESC)`
     - `idx_inventory_movements_shop_ro ON public.inventory_movements (shop_id, ro_id) WHERE ro_id IS NOT NULL`

2. **`public.tire_dot_registrations` (49 CFR § 574.5 DOT TIN, Road-Hazard & TPMS):**
   - Columns:
     - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
     - `shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE`
     - `vehicle_id UUID NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE`
     - `ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL`
     - `inventory_item_id UUID REFERENCES public.inventory_items(id) ON DELETE SET NULL`
     - `position TEXT NOT NULL CHECK (position IN ('FL', 'FR', 'RL', 'RR', 'SPARE'))`
     - `dot_tin TEXT NOT NULL CHECK (dot_tin ~ '^[A-Z0-9]{4,9}(0[1-9]|[1-4][0-9]|5[0-3])[0-9]{2}$')`
     - `plant_code TEXT NOT NULL`
     - `date_code_wwyy CHAR(4) NOT NULL`
     - `manufactured_week SMALLINT NOT NULL CHECK (manufactured_week BETWEEN 1 AND 53)`
     - `manufactured_year SMALLINT NOT NULL CHECK (manufactured_year BETWEEN 2000 AND 2099)`
     - `tire_brand TEXT`
     - `tire_model TEXT`
     - `tire_size TEXT`
     - `tread_depth_32nds NUMERIC(4,1) CHECK (tread_depth_32nds IS NULL OR (tread_depth_32nds >= 0 AND tread_depth_32nds <= 32))`
     - `mounted_odometer INTEGER CHECK (mounted_odometer IS NULL OR mounted_odometer >= 0)`
     - `road_hazard_enrolled BOOLEAN NOT NULL DEFAULT false`
     - `road_hazard_expires_at TIMESTAMPTZ`
     - `road_hazard_max_miles INTEGER CHECK (road_hazard_max_miles IS NULL OR road_hazard_max_miles > 0)`
     - `tpms_sensor_id TEXT`
     - `tpms_relearn_mode TEXT NOT NULL DEFAULT 'OBD_TOOL' CHECK (tpms_relearn_mode IN ('AUTO_DRIVE', 'OBD_TOOL', 'STATIONARY', 'INDIRECT_ABS'))`
     - `tpms_reset_notes TEXT`
     - `registration_status TEXT NOT NULL DEFAULT 'REGISTERED' CHECK (registration_status IN ('REGISTERED', 'SUBMITTED', 'RETIRED'))`
     - `created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL`
     - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
     - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Indexes:
     - `idx_tire_dot_registrations_shop_vehicle ON public.tire_dot_registrations (shop_id, vehicle_id, position, created_at DESC)`
     - `idx_tire_dot_registrations_shop_dot ON public.tire_dot_registrations (shop_id, dot_tin)`

3. **`public.accounting_sync_records` (QBO Two-Way Sync Mapping & Audit):**
   - Columns:
     - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
     - `shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE`
     - `provider TEXT NOT NULL DEFAULT 'quickbooks' CHECK (provider IN ('quickbooks'))`
     - `entity_type TEXT NOT NULL CHECK (entity_type IN ('INVOICE', 'PAYMENT', 'BILL'))`
     - `local_entity_id UUID NOT NULL`
     - `external_id TEXT`
     - `sync_token TEXT`
     - `mode TEXT NOT NULL DEFAULT 'LIVE' CHECK (mode IN ('LIVE', 'SANDBOX'))`
     - `status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SYNCED', 'FAILED'))`
     - `payload_sha256 TEXT NOT NULL`
     - `last_error TEXT`
     - `synced_at TIMESTAMPTZ`
     - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
     - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Constraints & Indexes:
     - `UNIQUE (shop_id, provider, entity_type, local_entity_id)`
     - `idx_accounting_sync_records_shop_status ON public.accounting_sync_records (shop_id, provider, status, updated_at DESC)`

4. **`public.nhtsa_sync_schedules` (SSRF-Gated Background NHTSA Schedule):**
   - Columns:
     - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
     - `shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE` (`NULL` = global worker schedule; non-null = shop-specific schedule)
     - `feed_url TEXT NOT NULL CHECK (feed_url LIKE 'https://static.nhtsa.gov/odi/ffdd/%')`
     - `interval_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (interval_minutes >= 60 AND interval_minutes <= 43200)`
     - `is_enabled BOOLEAN NOT NULL DEFAULT true`
     - `last_run_at TIMESTAMPTZ`
     - `next_run_at TIMESTAMPTZ NOT NULL DEFAULT now()`
     - `last_sync_run_id UUID REFERENCES public.nhtsa_sync_runs(id) ON DELETE SET NULL`
     - `last_status TEXT CHECK (last_status IS NULL OR last_status IN ('RUNNING', 'SUCCEEDED', 'FAILED'))`
     - `last_error TEXT`
     - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
     - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Indexes:
     - `uq_nhtsa_sync_schedules_scope ON public.nhtsa_sync_schedules (coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid), feed_url)`
     - `idx_nhtsa_sync_schedules_due ON public.nhtsa_sync_schedules (next_run_at ASC) WHERE is_enabled = true`

### 2.4 Mandatory `ENABLE + FORCE ROW LEVEL SECURITY` & `om_portal` Revocation

Every new table in `0013` **must** enforce:

1. **`tire_dot_registrations` & `accounting_sync_records` (strict shop-scoped `om_app` ALL):**
   ```sql
   ALTER TABLE public.<tbl> ENABLE ROW LEVEL SECURITY;
   ALTER TABLE public.<tbl> FORCE ROW LEVEL SECURITY;
   CREATE POLICY tenant_isolation ON public.<tbl>
     FOR ALL TO om_app
     USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
     WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
   GRANT SELECT, INSERT, UPDATE, DELETE ON public.<tbl> TO om_app;
   REVOKE ALL ON public.<tbl> FROM om_portal;
   ```
2. **`inventory_movements` (immutable shop-scoped ledger — `SELECT` + `INSERT` only for `om_app`):**
   ```sql
   ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
   ALTER TABLE public.inventory_movements FORCE ROW LEVEL SECURITY;
   CREATE POLICY tenant_isolation_select ON public.inventory_movements
     FOR SELECT TO om_app
     USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
   CREATE POLICY tenant_isolation_insert ON public.inventory_movements
     FOR INSERT TO om_app
     WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
   GRANT SELECT, INSERT ON public.inventory_movements TO om_app;
   REVOKE UPDATE, DELETE ON public.inventory_movements FROM om_app;
   REVOKE ALL ON public.inventory_movements FROM om_portal;
   ```
3. **`nhtsa_sync_schedules` (global `shop_id IS NULL` readable in active tenant tx; shop-custom rows strictly shop-scoped, matching `nhtsa_sync_runs` in `0012`):**
   ```sql
   ALTER TABLE public.nhtsa_sync_schedules ENABLE ROW LEVEL SECURITY;
   ALTER TABLE public.nhtsa_sync_schedules FORCE ROW LEVEL SECURITY;
   CREATE POLICY tenant_auth_select ON public.nhtsa_sync_schedules
     FOR SELECT TO om_app
     USING (
       NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL
       AND (shop_id IS NULL OR shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
     );
   CREATE POLICY tenant_isolation_insert ON public.nhtsa_sync_schedules
     FOR INSERT TO om_app
     WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
   CREATE POLICY tenant_isolation_update ON public.nhtsa_sync_schedules
     FOR UPDATE TO om_app
     USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
     WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
   CREATE POLICY tenant_isolation_delete ON public.nhtsa_sync_schedules
     FOR DELETE TO om_app
     USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
   GRANT SELECT, INSERT, UPDATE, DELETE ON public.nhtsa_sync_schedules TO om_app;
   REVOKE ALL ON public.nhtsa_sync_schedules FROM om_portal;
   ```

### 2.5 Seed Strategy (`packages/db/src/seed.ts`)

- **`seedTwoShops()`:** **ZERO changes.** Must remain byte-for-byte functionally identical so Shop A keeps exactly `1` customer, `100` ROs, and `210` line items.
- **`seedObjectiveCatalogs()` (called from `seedGenuineMotorsDemoExtras()`):** Upserts `>= 1,000` rows into `vehicle_service_specs` (`ON CONFLICT ... DO UPDATE`) and `>= 150` rows into `vehicle_maintenance_schedules` (`ON CONFLICT DO NOTHING`).
- **`seedV113DemoExtras(pool, seed)` (called from `seedGenuineMotorsDemoExtras()`):**
  - Idempotently updates seeded `inventory_items` categories (`BATTERY`, `FLUID`, `PART`), inserts 4 demo `TIRE` stock SKUs (e.g. `MICH-DEF2-2256517`, `GY-ASSUR-2355518`, `BFG-KO2-2657017`, `CONT-DWS06-2454018`) with positive `qty_on_hand` (`>= 4`) and bin locations (`TIRE-R1`, `TIRE-R2`), writes `OPENING_BALANCE` rows into `inventory_movements` if empty for Shop A, seeds 2 `tire_dot_registrations` on Shop A demo vehicles with valid 49 CFR § 574.5 DOT TINs (one recent, one 6+ years old to exercise age warning), and seeds 1 global/shop `nhtsa_sync_schedules` row targeting `DEFAULT_NHTSA_ODI_TSB_URL`.

---

## 3. Stage 2A Specifications (`db-v12-builder`)

### 3.1 Contracts (`packages/contracts/src/`)

1. **Extend `packages/contracts/src/enums.ts`:**
   - Append `'QBO_SYNC'`, `'TERMINAL_COLLECT'` to `IdempotencyScopeValues` (preserving all 8 `0012` scopes).
   - Append `'quickbooks'` to `ShopIntegrationProviderValues` (preserving all 10 `0012` providers).
   - Add:
     - `InventoryCategoryValues = ['PART', 'TIRE', 'FLUID', 'SUPPLY', 'BATTERY', 'CORE'] as const`
     - `InventoryMovementTypeValues = ['OPENING_BALANCE', 'RECEIVE_PO', 'RO_RESERVE', 'RO_RELEASE', 'RO_CONSUME', 'CYCLE_COUNT', 'ADJUSTMENT'] as const`
     - `TirePositionValues = ['FL', 'FR', 'RL', 'RR', 'SPARE'] as const`
     - `TpmsRelearnModeValues = ['AUTO_DRIVE', 'OBD_TOOL', 'STATIONARY', 'INDIRECT_ABS'] as const`
     - `TireRegistrationStatusValues = ['REGISTERED', 'SUBMITTED', 'RETIRED'] as const`
     - `AccountingSyncEntityTypeValues = ['INVOICE', 'PAYMENT', 'BILL'] as const`
     - `AccountingSyncStatusValues = ['PENDING', 'SYNCED', 'FAILED'] as const`
     - `AccountingSyncModeValues = ['LIVE', 'SANDBOX'] as const`
     - `SmsDeliveryStatusValues = ['LOCAL', 'QUEUED', 'SENT', 'DELIVERED', 'FAILED'] as const`
2. **Extend `packages/contracts/src/adapters.ts`:**
   - Preserve all 7 existing adapter interfaces unchanged.
   - Add `QuickBooksSyncAdapter` interface (`syncInvoice`, `syncPayment`, `syncBill`, `pullUpdates`) + `QboSyncCredentials` (`clientId?`, `clientSecret?`, `accessToken`, `refreshToken?`, `realmId`, `sandbox?`) + `QboSyncResult`.
   - Add `StripeTerminalConnectionTokenResult`, `StripeTerminalPaymentIntentInput`, `StripeTerminalPaymentIntentResult`, and `StripeTerminalAdapter` interface (`createConnectionToken`, `createTerminalPaymentIntent`, `retrievePaymentIntent`).
3. **Add `packages/contracts/src/v113.ts` (re-exported from `packages/contracts/src/index.ts`):**
   - **49 CFR § 574.5 DOT TIN Helpers & Schemas:**
     - `normalizeDotTin(raw: string): string` — trims, uppercases, strips spaces/hyphens and optional leading `DOT` prefix.
     - `DOT_TIN_REGEX = /^[A-Z0-9]{4,9}(0[1-9]|[1-4][0-9]|5[0-3])\d{2}$/` (8–13 alphanum ending in `WWYY` with `01 <= WW <= 53`).
     - `parseDotTin(raw: string, referenceDate?: Date): ParsedDotTin | null` — returns `{ normalizedTin, plantCode, dateCodeWwYy, manufacturedWeek, manufacturedYear, isAgedWarning }` (`isAgedWarning: true` when age >= 6 years).
     - `CreateTireDotRegistrationBodySchema`, `PatchTireDotRegistrationBodySchema`, `TireDotRegistrationDtoSchema`.
   - **Inventory & Cycle Count Schemas:**
     - `AdjustInventoryBodySchema` (`qty_delta: z.number().finite().refine((v) => v !== 0)`, `reason`, `bin_location?`, `unit_cost_cents?`).
     - `CycleCountLineSchema` (`inventory_item_id: z.string().uuid()`, `counted_qty: z.number().finite().nonnegative()`, `notes?`).
     - `CommitCycleCountBodySchema` (`counts: z.array(CycleCountLineSchema).min(1).max(200)`, `reason?`).
     - `InventoryMovementDtoSchema`.
   - **QBO Sync & Stripe Terminal Schemas:**
     - `QboSyncBodySchema` (`mode: z.enum(['LIVE', 'SANDBOX']).default('LIVE')`, `entity_types: z.array(AccountingSyncEntityTypeSchema).optional()`, `invoice_ids?: string[]`, `payment_ids?: string[]`, `po_ids?: string[]`, `limit?: number`).
     - `QboPullBodySchema` (`mode: z.enum(['LIVE', 'SANDBOX']).default('LIVE')`, `since_iso?: string`).
     - `TerminalConnectionTokenBodySchema` (`mode: z.enum(['LIVE', 'SANDBOX']).default('LIVE')`, `location_id?: string`).
     - `CreateTerminalPaymentIntentBodySchema` (`amount_cents: z.number().int().positive()`, `tip_cents?: z.number().int().nonnegative()`, `mode: z.enum(['LIVE', 'SANDBOX']).default('LIVE')`).
     - `CollectTerminalPaymentBodySchema` (`payment_intent_id: z.string().trim().min(1)`, `mode: z.enum(['LIVE', 'SANDBOX']).default('LIVE')`, `card_last4?: z.string().length(4)`, `auth_code?: z.string().trim().max(32)`).
   - **2-Way SMS Inbox & NHTSA Schedule Schemas:**
     - `InboxThreadDtoSchema`, `SendInboxMessageBodySchema` (`body`, `ro_id?`, `channel`, `mode: z.enum(['AUTO', 'LIVE', 'SANDBOX']).default('AUTO')`).
     - `UpsertNhtsaSyncScheduleBodySchema` (`feed_url`, `interval_minutes: z.number().int().min(60).max(43200)`, `is_enabled: z.boolean()`).

### 3.2 `BigInt` Inventory Valuation & Locking Math (`packages/finance/src/inventory.ts`)

Exported from `packages/finance/src/index.ts`. Zero floating-point math; operates strictly on `bigint` cents and `QTY_MICRO_SCALE = 10_000n` (`mulDivHalfUp` from `rounding.ts`):

- `calculateInventoryExtendedValueCents(qtyMicro: bigint, avgCostCents: bigint): bigint`
  - Returns `mulDivHalfUp(qtyMicro, avgCostCents, QTY_MICRO_SCALE)` (throws if negative).
- `calculateWeightedMovingAverageCostCents({ existingQtyMicro, existingAvgCostCents, receivedQtyMicro, receivedUnitCostCents }): bigint`
  - If `receivedQtyMicro <= 0n`, returns `existingAvgCostCents`.
  - If `existingQtyMicro <= 0n`, returns `receivedUnitCostCents`.
  - Otherwise computes `totalQtyMicro = existingQtyMicro + receivedQtyMicro`, `prevVal = mulDivHalfUp(existingQtyMicro, existingAvgCostCents, 10_000n)`, `addedVal = mulDivHalfUp(receivedQtyMicro, receivedUnitCostCents, 10_000n)`, returns `mulDivHalfUp(prevVal + addedVal, 10_000n, totalQtyMicro)`.
- `calculateCycleCountVariance({ systemQtyOnHandMicro, qtyReservedMicro, countedQtyMicro, avgCostCents })`
  - Returns `{ varianceMicro, varianceValueCents, shrinkageCents, isShrinkage, violatesReserved }`, where `violatesReserved = countedQtyMicro < qtyReservedMicro`, `varianceMicro = countedQtyMicro - systemQtyOnHandMicro`, `varianceValueCents = mulDivHalfUp(varianceMicro, avgCostCents, 10_000n)` (preserving sign via `abs`), and `shrinkageCents = varianceValueCents < 0n ? -varianceValueCents : 0n`.
- `assertStockAvailable({ qtyOnHandMicro, qtyReservedMicro, requestedDeltaMicro })`
  - Computes `availableMicro = qtyOnHandMicro - qtyReservedMicro`, `nextReservedMicro = qtyReservedMicro + requestedDeltaMicro`. Throws `InsufficientStockError` if `requestedDeltaMicro > availableMicro` or `nextReservedMicro < 0n`.
- `computeInventoryConsumeTransition({ qtyOnHandMicro, qtyReservedMicro, consumeMicro })`
  - Ensures `qtyOnHandMicro >= consumeMicro` (throws `InsufficientStockError` otherwise), returns `{ nextOnHandMicro: qtyOnHandMicro - consumeMicro, nextReservedMicro: maxBigInt(0n, qtyReservedMicro - consumeMicro) }`.

### 3.3 Catalog Expansion (`packages/db/src/data/`)

1. **`packages/db/src/data/us-vehicle-specs.ts` (`>= 1,000` trims):**
   - Extend `ObjectiveVehicleServiceSpec.fuelType` to include `'Electric'` alongside `'Gasoline' | 'Diesel' | 'Hybrid' | 'Plug-In Hybrid' | 'Flex Fuel'`.
   - Allow `drainPlugTorqueFtLb: number | null` and `oilViscosity: string` (`'N/A (Electric Drive)'` / `null` drain plug torque for BEVs; `0009` schema already permits `NULL` on `drain_plug_torque_ft_lb`).
   - Deterministically expand curated North American vehicle platform/engine specs across **28+ makes** (Acura, Audi, BMW, Buick, Cadillac, Chevrolet, Chrysler, Dodge, Ford, Genesis, GMC, Honda, Hyundai, Infiniti, Jeep, Kia, Lexus, Lincoln, Mazda, Mercedes-Benz, Mini, Mitsubishi, Nissan, Porsche, Ram, Subaru, Toyota, Volkswagen, Volvo) spanning **2005–2026** generation ranges and powertrains (naturally aspirated I4/V6/V8, Turbo GDI, HD Diesel, Hybrid, PHEV, BEV), guaranteeing **zero duplicate composite keys** `(lower(make), lower(model), yearFrom, yearTo, lower(engine))` and **`US_VEHICLE_SERVICE_SPECS.length >= 1000`**.
2. **`packages/db/src/data/maintenance-schedules.ts` (`>= 150` schedules):**
   - Expand `US_MAINTENANCE_SCHEDULES` with universal powertrain baselines + make/platform-specific normal and severe-duty intervals (oil/filter, air/cabin filters, diesel fuel filters, brake fluid 24-mo, CVT/DCT/ATF/transfer case/differential fluids, spark plugs, coolant, timing belt/chain inspection, BEV reduction-gear fluid & battery thermal coolant) guaranteeing unique composite keys matching `uq_vehicle_maintenance_schedules_key` and **`US_MAINTENANCE_SCHEDULES.length >= 150`**.

### 3.4 Adapters & Background Worker (`apps/adapters/src/`, `apps/worker/src/`)

1. **`QuickBooksAdapter` (`apps/adapters/src/providers/accounting.ts`, exported in `apps/adapters/src/index.ts`):**
   - Reuses `formatCentsToDecimal(BigInt)` and `AccountingAdapterError(..., 428)`.
   - `buildQboInvoicePayload(invoice, lines, customer)` -> QBO v3 `Invoice` (`DocNumber`, `TxnDate`, `DueDate`, `Line[]` using `SalesItemLineDetail` + `DiscountLineDetail`, `TxnTaxDetail`).
   - `buildQboPaymentPayload(payment, qboInvoiceId, customer)` -> QBO v3 `Payment` (`TotalAmt`, `LinkedTxn[{ TxnId, TxnType: 'Invoice' }]`).
   - `buildQboBillPayload(po, poLines, vendor)` -> QBO v3 `Bill` (`DocNumber`, `VendorRef`, `Line[]`).
   - `syncEntity(...)`, `pullRecentPayments(...)`: targets `https://sandbox-quickbooks.api.intuit.com/v3/company/${realmId}` when `creds.sandbox`, else `https://quickbooks.api.intuit.com/v3/company/${realmId}`, with `minorversion=73`, `AbortController` timeout, and `428 PARTNER_CREDENTIALS_REQUIRED` if `!creds?.accessToken || !creds?.realmId`.
2. **`StripeTerminalAdapter` (`apps/adapters/src/providers/payments.ts`, exported in `apps/adapters/src/index.ts`):**
   - Reuses `assertSaqACompliance` and `PaymentAdapterError`.
   - `createConnectionToken({ shopCreds, locationId?, fetchFn })` -> requires `secretKey` (`428 PARTNER_CREDENTIALS_REQUIRED`), calls `POST https://api.stripe.com/v1/terminal/connection_tokens`.
   - `createTerminalPaymentIntent({ shopId, invoiceId, roId, amountCents, tipCents?, idempotencyKey, shopCreds, fetchFn })` -> calls `POST https://api.stripe.com/v1/payment_intents` with `payment_method_types[]=card_present`, `capture_method=automatic`, `Idempotency-Key` header, `amount = amountCents + tipCents`, `metadata[shop_id]`, `metadata[invoice_id]`, `metadata[ro_id]`.
   - `retrievePaymentIntent({ paymentIntentId, shopCreds, fetchFn })` -> calls `GET https://api.stripe.com/v1/payment_intents/${id}` to verify settled status, `card_last4`, and `auth_code` before ledger posting.
3. **`apps/worker/src/jobs/nhtsa-scheduler.ts` (exported in `apps/worker/src/index.ts`):**
   - `runDueNhtsaSyncSchedules(pool, options?)`: queries `nhtsa_sync_schedules WHERE is_enabled = true AND next_run_at <= now() ORDER BY next_run_at ASC FOR UPDATE SKIP LOCKED`, validates every row's `feed_url` via `assertAllowedNhtsaFeedUrl`, invokes `syncNhtsaTsbsToDatabase` (`redirect: 'manual'`), and updates `last_run_at`, `next_run_at = now() + make_interval(mins => interval_minutes)`, `last_sync_run_id`, `last_status`, `last_error` in a `finally`/catch-safe update so failing feeds never tight-loop.
   - `startWorkerLoop(runtime)` / `tickWorkerOnce(runtime)` in `apps/worker/src/index.ts` running `runDueNhtsaSyncSchedules` on `pollIntervalMs`.

---

## 4. Stage 2B Specifications (`design-system-owner`, `api-builder`, `counter-ui-builder`)

### 4.1 Design System Gate (`design-system-owner`)

Before/alongside `counter-ui-builder` UI work, `@design-system-owner` owns and approves:
1. **`apps/web/src/app/globals.css` Named Print Pages:**
   - Preserve existing `@page { size: letter portrait; margin: 0.5in; }` and `.thermal-sticker-2x1` intact for `/counter/ro/[id]/print` and `/counter/ro/[id]/stickers`.
   - Add scoped named `@page` rules inside `@media print`:
     ```css
     @page om-sticker-2x2 {
       size: 2in 2in;
       margin: 0.05in;
     }
     .thermal-sticker-2x2 {
       page: om-sticker-2x2;
       width: 1.9in !important;
       height: 1.9in !important;
       min-height: 1.9in !important;
       max-height: 1.9in !important;
       padding: 0.08in !important;
       margin: 0 !important;
       background: #ffffff !important;
       color: #000000 !important;
       border: 1.5px solid #000000 !important;
       box-shadow: none !important;
       overflow: hidden !important;
       display: flex !important;
       flex-direction: column !important;
       justify-content: space-between !important;
       break-inside: avoid !important;
     }

     @page om-receipt-80mm {
       size: 80mm auto;
       margin: 2mm;
     }
     .thermal-receipt-80mm {
       page: om-receipt-80mm;
       width: 76mm !important;
       max-width: 76mm !important;
       padding: 2mm !important;
       margin: 0 !important;
       background: #ffffff !important;
       color: #000000 !important;
       font-family: ui-monospace, SFMono-Regular, Menlo, monospace !important;
       font-size: 9pt !important;
       line-height: 1.25 !important;
       box-shadow: none !important;
     }
     ```
2. **Token & Viewport Parity Rules for `Z54`, `Z55`, `Z56`:**
   - Use semantic CSS variables (`--bg-canvas`, `--bg-surface`, `--bg-surface-alt`, `--text-primary`, `--text-secondary`, `--border-subtle`, `--accent-solid`, `--urgent-solid`, `--pass-solid`, `--warn-solid`) for Light (`Daylight`) and Dark (`Under-Lift`) contrast >= 4.5:1 (`0` `axe-core` `color-contrast` violations).
   - Every interactive control >= `40px`/`44px` touch height; `0px` horizontal overflow at `1440px`, `720px`, and `344px`; explicit `SANDBOX` warning badges (`Badge variant="warn"`) whenever `SANDBOX` preview mode is active.

### 4.2 Exact REST Endpoints & Error Contracts (`api-builder`)

#### A. Inventory Stockroom & RO Stock Lifecycle (`apps/api/src/routes/{parts,repair-orders,invoices-exports}.ts`)
- **`GET /v1/inventory`:** Supports `?q=&bin=&low_stock=true&is_tire=true&limit=&offset=`. Computes `qty_available = qty_on_hand - qty_reserved`, `is_low_stock = qty_available <= reorder_point`, `extended_cost_cents` (`BigInt`), and returns `{ items, inventory_items, vendors, bins, summary: { total_skus, low_stock_count, total_inventory_value_cents } }`.
- **`POST /v1/inventory`:** Creates or updates SKU inside `runTenantTx` (`SELECT ... FOR UPDATE`), validates `qty_on_hand >= qty_reserved`, logs `OPENING_BALANCE` or `ADJUSTMENT` in `inventory_movements`.
- **`POST /v1/inventory/:id/adjust`:** Locks row `FOR UPDATE`, rejects negative `qty_on_hand` or `qty_on_hand + delta < qty_reserved` with **`409 INSUFFICIENT_STOCK`**, updates `qty_on_hand`, inserts `ADJUSTMENT` row in `inventory_movements`.
- **`POST /v1/inventory/cycle-counts`:** Locks all targeted `inventory_items` in deterministic `ORDER BY id ASC FOR UPDATE` order; for each item checks `counted_qty >= qty_reserved` (else **`409 INSUFFICIENT_STOCK`**), calculates `BigInt` variance & shrinkage via `calculateCycleCountVariance`, updates `qty_on_hand` and `last_counted_at = now()`, inserts `CYCLE_COUNT` movement rows, and returns `{ results, total_variance_value_cents, total_shrinkage_cents }`.
- **`GET /v1/inventory/movements`:** Returns paginated movement history (`?inventory_item_id=&ro_id=&movement_type=&limit=`).
- **`POST /v1/purchase-orders/:id/receive`:** Locks `inventory_items FOR UPDATE`, computes new `avg_cost_cents` via `calculateWeightedMovingAverageCostCents`, increments `qty_on_hand`, logs `RECEIVE_PO` movement row.
- **RO Line-Item, Job Approval & Invoice Stock Lifecycle (`repair-orders.ts`, `portal.ts`, `invoices-exports.ts`):**
  - Extract a shared transactional helper `reconcileRoPartStock({ client, shopId, userId, items })` that always locks distinct `inventory_items` IDs in deterministic **`ORDER BY id ASC FOR UPDATE`** order (preventing deadlocks when swapping items or bulk-releasing a job/RO).
  - `POST /v1/repair-orders/:id/line-items` (`line_type = 'PART'` with `inventory_item_id` set, and parent job `approval_status` not `'DECLINED'`/`'DEFERRED'`): lock `inventory_items FOR UPDATE`, enforce `assertStockAvailable` -> **`409 INSUFFICIENT_STOCK`** on shortfall, increment `qty_reserved`, log `RO_RESERVE`.
  - `PATCH /v1/repair-orders/:id/line-items/:lineItemId`: compute `oldTracked = (li.line_type === 'PART' && li.inventory_item_id && jobActive)` vs `newTracked = (nextLineType === 'PART' && nextInventoryItemId && jobActive)`. Lock distinct affected `inventory_items` (`ORDER BY id ASC FOR UPDATE`):
    - Same `inventory_item_id`: adjust `qty_reserved` by `deltaMicro` (`RO_RESERVE` on positive delta with `409 INSUFFICIENT_STOCK` guard; `RO_RELEASE` clamped to `min(qty_reserved, -deltaMicro)` on negative delta).
    - Different `inventory_item_id` or `line_type` / `inventory_item_id` cleared: release `min(old.qty_reserved, oldQtyMicro)` on `oldItemId` (`RO_RELEASE`) and reserve `newQtyMicro` on `newItemId` (`RO_RESERVE`, `409 INSUFFICIENT_STOCK` on shortfall).
  - `DELETE /v1/repair-orders/:id/line-items/:lineItemId`: if tracked (`line_type = 'PART'`, `inventory_item_id` set, parent job active), lock `inventory_items FOR UPDATE` and release `min(qty_reserved, line.qty)` (`RO_RELEASE`).
  - **Job Approval Transitions (`repair-orders.ts` `POST /v1/repair-orders/:id/authorize` & `PATCH /v1/repair-orders/:id/jobs/:jobId` when `approval_status` is updated, plus `portal.ts` `POST /v1/portal/:token/authorize`):**
    - When a job transitions from active (`PROPOSED` / `AUTHORIZED`) to `'DECLINED'` or `'DEFERRED'`, lock all tracked `PART` `inventory_items` on that job (`ORDER BY id ASC FOR UPDATE`) and release `min(qty_reserved, line.qty)` (`RO_RELEASE`).
    - When a previously `'DECLINED'` or `'DEFERRED'` job transitions back to `'AUTHORIZED'` or `'PROPOSED'`, lock all tracked `PART` `inventory_items` on that job (`ORDER BY id ASC FOR UPDATE`) and re-reserve `line.qty` (`RO_RESERVE`, **`409 INSUFFICIENT_STOCK`** if stock is no longer available).
  - `PATCH /v1/repair-orders/:id` (`lane_status = 'VOIDED'`): lock all tracked `PART` `inventory_items` across non-declined jobs on the RO (`ORDER BY id ASC FOR UPDATE`) and release `min(qty_reserved, line.qty)` (`RO_RELEASE`).
  - `POST /v1/repair-orders/:id/finalize-invoice`: lock all tracked `PART` `inventory_items` (`inventory_item_id IS NOT NULL`) across non-declined jobs (`ORDER BY id ASC FOR UPDATE`):
    - Normal reserved line (`qty_reserved >= qtyMicro`): deduct `qty_on_hand -= qtyMicro`, `qty_reserved -= qtyMicro`, log `RO_CONSUME`.
    - Unreserved/legacy `PART` line (`inventory_item_id IS NOT NULL` where `qty_reserved < qtyMicro`): verify unreserved stock (`availableMicro = qtyOnHandMicro - qtyReservedMicro`) covers the unreserved shortfall (`shortfall = qtyMicro - qtyReservedMicro`); if sufficient, deduct `qty_on_hand -= qtyMicro` and `qty_reserved -= qtyReservedMicro` (`RO_CONSUME`), else reject with **`409 INSUFFICIENT_STOCK`**. Lines with `inventory_item_id IS NULL` (non-stock/outside-purchase parts) do not touch `inventory_items`.

#### B. Tire & DOT Module (`apps/api/src/routes/tires.ts`, registered in `server.ts`)
- **`GET /v1/tires/dot-registrations`:** Query by `?vehicle_id=&ro_id=&q=`, returning rows + computed `tire_age_years` & `is_aged_warning`.
- **`POST /v1/tires/dot-registrations`:** Validates `dot_tin` using `parseDotTin` (49 CFR § 574.5). Invalid TIN returns **`422 INVALID_DOT_TIN`**. Inserts `tire_dot_registrations` row and returns `201`.
- **`PATCH /v1/tires/dot-registrations/:id`:** Updates road-hazard enrollment/expiration, TPMS sensor ID, `tpms_relearn_mode`, `tpms_reset_notes`, or `registration_status`.

#### C. QBO Two-Way Sync (`apps/api/src/routes/accounting-sync.ts`, registered in `server.ts`)
- **`GET /v1/accounting/qbo/status`:** Returns `{ connected, account_label, masked_preview, environment, counts: { synced, failed }, records }`.
- **`POST /v1/accounting/qbo/sync`:**
  - Requires `Idempotency-Key` header or body `idempotency_key` -> **`400 IDEMPOTENCY_KEY_REQUIRED`**.
  - Checks `idempotency_keys` (`scope = 'QBO_SYNC'`): replays on matching `request_hash`; returns **`409 IDEMPOTENCY_KEY_REUSED`** on mismatch.
  - When `mode === 'LIVE'` and `shop_integrations` (`provider = 'quickbooks'`) lacks `access_token` or `realm_id`: returns **`428 PARTNER_CREDENTIALS_REQUIRED`**.
  - When `mode === 'SANDBOX'`: generates deterministic `sandbox-qbo-{entityType}-{id}` external IDs, builds & validates exact QBO v3 `Invoice` / `Payment` / `Bill` payloads via `QuickBooksAdapter`, stores `accounting_sync_records` (`mode = 'SANDBOX'`), and returns `sandbox_warning: 'SANDBOX PREVIEW — NOT POSTED TO LIVE QUICKBOOKS ONLINE'`.
  - Records `idempotency_keys` (`scope = 'QBO_SYNC'`).
- **`POST /v1/accounting/qbo/pull`:** Pulls `Payment` / `Invoice` updates from QBO (or deterministic `SANDBOX` pull preview; **`428 PARTNER_CREDENTIALS_REQUIRED`** if `LIVE` without creds). Reconciles matching open invoices idempotently (`scope = 'PAYMENT'`, key `qbo-pull:${realmId}:${externalPaymentId}`), mapping QBO payment method to canonical `payments.provider` (`'ACH'` | `'CHECK'` | `'MANUAL_TERMINAL'` — strictly satisfying `0001` `payments_provider_check` without adding `'QUICKBOOKS'` to `payments.provider`) and setting `payments.created_by_user_id = session.userId`, updates `accounting_sync_records.sync_token`, and publishes `invoice.payment_recorded` when a new payment settles.

#### D. Stripe Terminal Tap-to-Pay (`apps/api/src/routes/stripe-terminal.ts`, registered in `server.ts` + `integrations.ts` + `webhooks.ts`)
- **`apps/api/src/routes/integrations.ts`:** Add `'quickbooks'` to `INTEGRATION_PROVIDERS`, `buildMaskedPreview`, and `PutIntegrationBodySchema` (`realm_id`, `refresh_token`, `access_token`, `environment`, `terminal_location_id`).
- **`POST /v1/payments/stripe-terminal/connection-token`:**
  - In `LIVE` mode without `stripe.secret_key`, returns **`428 PARTNER_CREDENTIALS_REQUIRED`**.
  - In `SANDBOX` mode, returns `{ secret: 'pst_sandbox_...', mode: 'SANDBOX', sandbox_warning: 'SANDBOX PREVIEW — NO LIVE READER CHARGED' }`.
  - In `LIVE` mode, calls `StripeTerminalAdapter.createConnectionToken`.
- **`POST /v1/invoices/:id/stripe-terminal/payment-intent`:**
  - Requires `Idempotency-Key` (`scope = 'TERMINAL_COLLECT'`): replays on match, **`409 IDEMPOTENCY_KEY_REUSED`** on mismatch.
  - `LIVE` without `stripe.secret_key` -> **`428 PARTNER_CREDENTIALS_REQUIRED`**.
  - Rejects `VOIDED` invoice (`422 INVOICE_VOIDED`) or `amount_cents > balance_due_cents` (`422 EXCEEDS_BALANCE_DUE`).
  - Attaches `metadata[shop_id]`, `metadata[invoice_id]`, `metadata[ro_id]`, and `metadata[created_by_user_id] = session.userId`.
  - Returns `{ payment_intent_id, client_secret, amount_cents, tip_cents, mode, sandbox_warning?, idempotent_replay }`.
- **Shared Idempotent Settlement (`POST /v1/invoices/:id/stripe-terminal/collect` & `webhooks.ts` `payment_intent.succeeded`):**
  - Define a shared helper `settleStripeTerminalPayment({ client, shopId, invoiceId, paymentIntentId, amountCents, tipCents, cardLast4, authCode, actorUserId })`:
    1. Locks `invoices WHERE id = $1 FOR UPDATE` and `repair_orders WHERE id = $1 FOR UPDATE`.
    2. Checks **both** `idempotency_keys` (`scope = 'PAYMENT'`, `idempotency_key = terminal:${paymentIntentId}`) **and** `payments` (`WHERE shop_id = $1 AND idempotency_key = $2`) — if already settled by the other path (client `/collect` or Stripe webhook), returns the existing settled payment + invoice with `idempotent_replay: true` so double-crediting is impossible.
    3. Resolves non-null `created_by_user_id` (`NOT NULL REFERENCES users(id)` in `0001:733`) deterministically: `actorUserId` (authenticated `session.userId` on `/collect`, or validated `metadata.created_by_user_id` on webhook) -> `invoice.finalized_by_user_id` -> `ro.advisor_user_id` -> active shop `OWNER`/`MANAGER` from `user_shop_roles` (`ORDER BY created_at ASC LIMIT 1`).
    4. Inserts `payments` (`provider = 'STRIPE'`, `tender_type = 'CARD'`, `provider_payment_id = paymentIntentId`, `idempotency_key = terminal:${paymentIntentId}`, `status = 'SETTLED'`), records `idempotency_keys` (`scope = 'PAYMENT'`), recomputes `calculateInvoiceBalance`, closes `INVOICED -> CLOSED` when `PAID`, and publishes **`invoice.payment_recorded`**.
  - `POST /v1/invoices/:id/stripe-terminal/collect`: enforces `Idempotency-Key` (`scope = 'TERMINAL_COLLECT'`), verifies `PaymentIntent.status === 'succeeded'` via `StripeTerminalAdapter.retrievePaymentIntent` in `LIVE` mode (or simulates `card_present` tap in `SANDBOX` mode), and invokes `settleStripeTerminalPayment(..., session.userId)`.
  - `apps/api/src/routes/webhooks.ts`: extends Stripe webhook handler for `payment_intent.succeeded` (`metadata.invoice_id` present) to invoke the exact same `settleStripeTerminalPayment` inside `runTenantTx`.

#### E. Live 2-Way SMS Inbox & TCPA Compliance (`apps/api/src/routes/schedule-comms.ts` & `webhooks.ts`)
- **`apps/api/src/routes/webhooks.ts` (Twilio `STOP` / `START` Opt-Out Timestamp):**
  - On `OPT_OUT` (`STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`): update `customers SET marketing_sms_opt_in = false, sms_opt_in = false, sms_opted_out_at = now(), marketing_opt_in_updated_at = now()`.
  - On `OPT_IN` (`START`, `UNSTOP`, `YES`): update `customers SET marketing_sms_opt_in = true, sms_opt_in = true, sms_opted_out_at = NULL, marketing_opt_in_updated_at = now()`.
- **`GET /v1/inbox/threads`:** Groups `customer_messages` by `customer_id`, returning `customer_id`, `customer_name`, `phone_e164`, `sms_opt_in`, `sms_opt_out`, `sms_opted_out_at`, `unread_count`, `last_message_body`, `last_message_direction`, `last_message_at`, `latest_ro_id`, `latest_ro_number`, ordered by `last_message_at DESC`. Supports `?q=&unread_only=true`.
- **`GET /v1/inbox/threads/:customerId`:** Returns customer metadata (`sms_opt_in`, `sms_opt_out`, `sms_opted_out_at`), active ROs, and chronological `customer_messages` rows.
- **`POST /v1/inbox/threads/:customerId/read`:** Marks all unread `INBOUND` messages for that customer as `read_at = now()`.
- **`POST /v1/messages` & `POST /v1/inbox/threads/:customerId/messages`:**
  - When `direction === 'OUTBOUND'` and `channel === 'SMS'`:
    - **TCPA Opt-Out Guard:** If `cust.sms_opted_out_at !== null` (explicit `STOP` received) OR (`mode === 'LIVE'` and `!cust.sms_opt_in`), reject immediately with **`422 SMS_OPTED_OUT`** (`{ code: 'SMS_OPTED_OUT', message: 'Customer opted out of SMS (STOP). Outbound SMS blocked.' }`) before hitting Twilio or inserting an outbound SMS row.
    - **Twilio Dispatch vs `AUTO` Fallback:** If `mode === 'LIVE'` and `twilio` creds are missing in `shop_integrations`, return **`428 PARTNER_CREDENTIALS_REQUIRED`**. When `twilio` creds are present (`account_sid`, `auth_token`, `from_number` / `from_phone`), dispatch via `ByoTwilioSmsNotifier` (`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`) and persist `provider_message_sid` + `delivery_status = 'SENT'`. When creds are absent and `mode === 'AUTO'`, store `delivery_status = 'LOCAL'` and return `smsShareUri` (`MANUAL_URI` fallback).
    - Publish `comms.message_created` SSE event.

#### F. NHTSA Sync Schedule & Specs Pagination (`apps/api/src/routes/data-hub.ts`)
- **`GET /v1/data-hub/specs`:** Returns `{ total, limit, offset, has_more, items }` (using `idx_vehicle_service_specs_sort` and `pg_trgm` GIN indexes).
- **`GET /v1/data-hub/nhtsa/schedule`:** Returns active global & shop `nhtsa_sync_schedules` rows.
- **`PUT /v1/data-hub/nhtsa/schedule`:** Requires `OWNER | MANAGER | SERVICE_ADVISOR`; validates `feed_url` with `assertAllowedNhtsaFeedUrl` (`400 INVALID_FEED_URL` on non-NHTSA URLs); upserts shop schedule and returns `{ schedule }`.

---

### 4.3 Counter & Bay UI Routes + `data-testid` Contract (`counter-ui-builder`)

#### 1. `CounterShell.tsx` Navigation (`apps/web/src/components/counter/CounterShell.tsx`)
Add two items to `dailyDeskLinks` (with `sectionLabel` mapping for `/counter/inventory` -> `'Inventory & Tires'` and `/counter/inbox` -> `'SMS Inbox'`):
- **`Inventory`:** `href: '/counter/inventory'`, `testId: 'nav-inventory'`, icon `PackageCheck` (or `Boxes`), placed directly after `Parts & Orders`.
- **`SMS Inbox`:** `href: '/counter/inbox'`, `testId: 'nav-inbox'`, icon `MessageSquare`, placed directly after `Follow-Up Calls`, displaying live unread badge (`data-testid="nav-inbox-unread-badge"`) fed by `GET /v1/inbox/threads` and updated on `comms.message_created` SSE events.

#### 2. `Z54` Stockroom Inventory, Cycle Counts & Tire/DOT (`/counter/inventory`)
- File: `apps/web/src/app/(counter)/counter/inventory/page.tsx` (`data-testid="z54-inventory"`)
- Tabs: `Stockroom` (`data-testid="inventory-tab-stockroom"`), `Cycle Count` (`data-testid="inventory-tab-cycle-count"`), `Movements` (`data-testid="inventory-tab-movements"`), `Tires & DOT` (`data-testid="inventory-tab-tires"`).
- Key Test IDs:
  - `inventory-summary-value`, `inventory-summary-low-stock`
  - `inventory-search-input`, `inventory-bin-filter`, `inventory-low-stock-toggle`
  - `inventory-add-item-btn`, `inventory-row-<sku>`, `inventory-adjust-btn-<sku>`, `inventory-adjust-modal`, `inventory-adjust-delta-input`, `inventory-adjust-reason-input`, `inventory-adjust-submit-btn`
  - `cycle-count-input-<sku>`, `cycle-count-variance-<sku>`, `cycle-count-commit-btn`, `cycle-count-shrinkage-total`
  - `dot-registration-form`, `dot-vehicle-select`, `dot-position-select`, `dot-tin-input`, `dot-tin-validation-badge`, `dot-road-hazard-toggle`, `dot-tpms-mode-select`, `dot-tpms-notes-input`, `dot-register-submit-btn`, `dot-registration-row-<id>`.

#### 3. `Z55` QuickBooks Online Sync & Stripe Terminal Tap-to-Pay
- **QBO Two-Way Sync Panel on `/counter/reports` (`apps/web/src/app/(counter)/counter/reports/page.tsx`):**
  - `data-testid="z55-qbo-sync-panel"`
  - `qbo-mode-select` (`LIVE` | `SANDBOX`), `qbo-sandbox-badge` (`SANDBOX PREVIEW — NOT LIVE QBO`), `qbo-sync-push-btn`, `qbo-sync-pull-btn`, `qbo-sync-status-banner`, `qbo-sync-record-row-<id>`.
- **Stripe Terminal Tap-to-Pay Drawer on `/counter/ro/[id]` (`apps/web/src/components/counter/RoModals.tsx` inside `FinalizeInvoiceModal`):**
  - `data-testid="z55-stripe-terminal-drawer"`
  - `terminal-mode-select` (`LIVE` | `SANDBOX`), `terminal-sandbox-badge`, `terminal-connect-btn`, `terminal-amount-input`, `terminal-collect-btn`, `terminal-status-badge`.
- **Settings Integration Cards (`apps/web/src/app/(counter)/counter/settings/page.tsx`):**
  - Add `quickbooks` entry to `BYO_PROVIDER_SPECS` (`data-testid="integration-card-quickbooks"`, `client_id`, `client_secret`, `realm_id`, `access_token`, `refresh_token`, `environment`).
  - Add `terminal_location_id` field to `stripe` entry (`integration-input-stripe-terminal_location_id`).

#### 4. `Z56` Live 2-Way SMS Inbox, Thermal Print & Mobile VIN Scanner
- **Live 2-Way SMS Inbox (`/counter/inbox`):**
  - File: `apps/web/src/app/(counter)/counter/inbox/page.tsx` (`data-testid="z56-sms-inbox"`)
  - Key Test IDs: `inbox-search-input`, `inbox-unread-filter`, `inbox-thread-item-<customerId>`, `inbox-thread-unread-<customerId>`, `inbox-optout-banner` (visible when `sms_opt_out === true`), `inbox-message-list`, `inbox-message-bubble-<id>`, `inbox-compose-input`, `inbox-send-mode-select`, `inbox-send-btn`, `inbox-sms-uri-fallback`.
- **`2in x 2in` Direct-Thermal Oil Sticker (`/counter/ro/[id]/sticker`):**
  - File: `apps/web/src/app/(counter)/counter/ro/[id]/sticker/page.tsx` (`data-testid="z56-oil-sticker-2x2"`)
  - Uses `.thermal-sticker-2x2` (`@page om-sticker-2x2`), interval presets (`3000`, `5000`, `7500`, `10000`), oil spec input, `sticker-print-btn`, `sticker-preview-card`. (Link also exposed on `/counter/ro/[id]` alongside `ro-stickers-link` as `ro-sticker-2x2-link`.)
- **`80mm` Thermal POS Receipt (`/counter/ro/[id]/receipt`):**
  - File: `apps/web/src/app/(counter)/counter/ro/[id]/receipt/page.tsx` (`data-testid="z56-thermal-receipt-80mm"`)
  - Uses `.thermal-receipt-80mm` (`@page om-receipt-80mm`), fetches `/v1/repair-orders/:id/print-payload` (displaying shop reg/EPA, itemized prices, payments with `card_last4`/`auth_code`, zero cost/GP% fields), `receipt-print-btn`, `receipt-preview-paper`. (Link exposed on `/counter/ro/[id]` as `ro-receipt-80mm-link`.)
- **Shared `VinBarcodeScannerModal` Integration:**
  - Mount `VinBarcodeScannerModal` in `apps/web/src/app/(counter)/counter/data-hub/page.tsx` (`data-testid="datahub-scan-vin-btn"`) calling `/v1/vehicles/decode-vin` -> populating `year`/`make`/`model`/`engine` and loading dossier.
  - Mount `VinBarcodeScannerModal` in `apps/web/src/components/bay/BayWorkbench.tsx` (`data-testid="bay-scan-vin-btn"`) to filter bay ROs by scanned VIN or jump to Data Hub quick-specs.

---

## 5. Stage 3 Acceptance Criteria & Gate 2 Verification Checklist

### 5.1 RLS, Index & Role Penetration (`tests/rls/rls-penetration.test.ts`, `explain-latency.test.ts`)
- **Table RLS Count & Role Audit:** Every `public` domain table including all 4 new `0013` tables (`inventory_movements`, `tire_dot_registrations`, `accounting_sync_records`, `nhtsa_sync_schedules`) enforces `relrowsecurity = true` and `relforcerowsecurity = true`.
- **`om_portal` `42501` Proof:** Direct `SELECT` by `om_portal` against `inventory_movements`, `tire_dot_registrations`, `accounting_sync_records`, and `nhtsa_sync_schedules` fails with SQLSTATE `42501`.
- **`inventory_movements` Immutability:** `UPDATE` and `DELETE` by `om_app` against `inventory_movements` fail with SQLSTATE `42501`.
- **Cross-Tenant `42501`:** Cross-tenant `INSERT`/`UPDATE` on `tire_dot_registrations` and `accounting_sync_records` fail with SQLSTATE `42501`.
- **Seed Invariant Preserved:** `seedTwoShops()` Shop A customer count === `1`, RO count === `100`, line items === `210`.
- **`EXPLAIN ANALYZE` Index Proofs (`< 15 ms`, zero `Seq Scan`):**
  - `inventory_items` bin/low-stock query via `idx_inventory_items_shop_bin` / `idx_inventory_items_shop_low_stock`.
  - `inventory_movements` item history via `idx_inventory_movements_shop_item_created`.
  - `vehicle_service_specs` paginated lookup across `1,000+` seeded rows via `idx_vehicle_service_specs_sort` and `idx_vehicle_service_specs_*_trgm`.
  - `customer_messages` thread & unread inbox lookup via `idx_customer_messages_shop_cust_created` / `idx_customer_messages_shop_unread`.

### 5.2 Unit & API Integration Tests
- **`@openmechanic/contracts`:** 49 CFR § 574.5 DOT TIN parser (8–13 alphanum, rejects invalid weeks `00`/`54`, derives `manufacturedYear` and 6-year age warning), `IdempotencyScopeValues` (`10` scopes), `ShopIntegrationProviderValues` (`11` providers).
- **`@openmechanic/finance`:** `inventory.test.ts` including **10,000-run property-based tests** verifying `calculateWeightedMovingAverageCostCents`, `calculateCycleCountVariance`, `assertStockAvailable`, and `computeInventoryConsumeTransition` never leak floating-point error or allow negative available stock.
- **`@openmechanic/db`:** `US_VEHICLE_SERVICE_SPECS.length >= 1000` (all unique natural keys), `US_MAINTENANCE_SCHEDULES.length >= 150` (all unique natural keys), `seedObjectiveCatalogs` idempotency, and `DEBRAND_CLEAN` assertions.
- **`@openmechanic/adapters` & `@openmechanic/worker`:** `QuickBooksAdapter` (`428` missing creds, balanced decimal `Invoice`/`Payment`/`Bill` JSON), `StripeTerminalAdapter` (`428` missing creds, `SAQ A` raw PAN rejection, `card_present` params), and `nhtsa-scheduler.ts` (`assertAllowedNhtsaFeedUrl` SSRF block on tampered URLs, `next_run_at` backoff).
- **`apps/api/tests/v113.test.ts`:**
  - Stockroom `FOR UPDATE` concurrency, `409 INSUFFICIENT_STOCK` on over-reserve / negative cycle count, RO `RO_RESERVE` -> `RO_CONSUME` / `RO_RELEASE` movement ledger, weighted moving-average cost on PO receive.
  - DOT TIN `422 INVALID_DOT_TIN` vs valid registration + TPMS update.
  - QBO Sync `428 PARTNER_CREDENTIALS_REQUIRED` (`LIVE`), `SANDBOX` badge response, `409 IDEMPOTENCY_KEY_REUSED` on payload mismatch, identical replay on repeat `Idempotency-Key`.
  - Stripe Terminal `connection-token` + `payment-intent` + `collect` `428` (`LIVE` unconfigured), `SANDBOX` settlement, replay + webhook deduplication (`terminal:<pi>` prevents double-credit, publishes `invoice.payment_recorded`).
  - Twilio inbound `STOP` webhook -> `customers.sms_opt_in = false` -> outbound `POST /v1/messages` & `/v1/inbox/threads/:customerId/messages` rejected with **`422 SMS_OPTED_OUT`**; `START` restores SMS.
  - `/v1/data-hub/specs` returning `total >= 1000` with `has_more` pagination; `/v1/data-hub/nhtsa/schedule` rejecting non-NHTSA SSRF URLs with `400 INVALID_FEED_URL`.

### 5.3 Full-Stack Playwright E2E & Visual QA (`tests/e2e/stage15-v113.spec.ts`)
- **`Z54` `/counter/inventory`:** Filter by bin & low-stock, perform stock adjustment & batch cycle count showing `BigInt` shrinkage, verify `409 INSUFFICIENT_STOCK` alert, register 49 CFR § 574.5 tire DOT TIN + TPMS relearn note.
- **`Z55` QBO & Stripe Terminal:** Verify `428` guard / `SANDBOX` badge on `/counter/reports` QBO sync + `SANDBOX` invoice/payment push & pull; verify Stripe Terminal drawer inside RO `FinalizeInvoiceModal`, `SANDBOX` tap-to-pay settlement closing RO & updating balance to `$0.00`; verify `quickbooks` integration card on `/counter/settings`.
- **`Z56` SMS Inbox, Thermal Print & Scanner:**
  - Open `/counter/inbox`, verify unread thread badge in `CounterShell`, read thread, simulate/verify Twilio `STOP` opt-out banner & blocked send, verify live message reply.
  - Open `/counter/ro/[id]/sticker` (`2in x 2in`) and `/counter/ro/[id]/receipt` (`80mm`), verify zero leaked `unit_cost_cents`/GP% and clean print preview layout.
  - Open `VinBarcodeScannerModal` from `/counter/data-hub` and `/bay`, decode VIN via keyboard-wedge/manual input, verify YMM populated.
- **Visual & Accessibility Matrix (Zero Exceptions):**
  - Captures at **`1440px`**, **`720px`**, and **`344px`** in both **Light (Daylight)** and **Dark (Under-Lift)** modes for `Z54` (`/counter/inventory`), `Z55` (`/counter/reports` QBO panel + RO Stripe Terminal drawer), and `Z56` (`/counter/inbox`, `/counter/ro/[id]/sticker`, `/counter/ro/[id]/receipt`), plus **1:1 cropped close-ups** of `Z54` DOT badge/cycle-count row, `Z55` `SANDBOX` badge/Terminal drawer, and `Z56` `2in x 2in` sticker / `80mm` receipt / `STOP` banner.
  - **`0px` horizontal overflow** (`scrollWidth <= clientWidth`) across all 3 viewports.
  - **`0` `axe-core` `color-contrast` violations** in Light & Dark modes.

### 5.4 Gate 2 Hygiene & Security Checks
- `pnpm typecheck` passes across all workspace packages.
- `pnpm build` succeeds across all apps (`next build` zero errors).
- `pnpm test` + `pnpm --filter @openmechanic/rls-tests test` + `pnpm --filter @openmechanic/e2e test:e2e` pass **after final edits** with zero skipped assertions.
- `DEBRAND_CLEAN`: `rg -rn -i "genuine" apps/web/src apps/api/src apps/worker/src apps/adapters/src packages/contracts/src packages/db/src/data` returns zero matches.
- Zero hardcoded secret literals, zero leaked `/tmp` directories, zero tracked APK/build artifacts.

---

## 6. Stage 2 File Ownership Matrix (Disjoint Execution Boundaries)

| Stage / Agent | Owned Files (Exclusive Write Scope) |
| :--- | :--- |
| **Stage 2A (`db-v12-builder`)** | `packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql`, `packages/db/src/{schema,seed}.ts`, `packages/db/src/data/{us-vehicle-specs,maintenance-schedules}.ts`, `packages/contracts/src/{enums,adapters,v113,index}.ts`, `packages/finance/src/{inventory,index}.ts`, `apps/adapters/src/{index,providers/{accounting,payments}}.ts`, `apps/worker/src/{index,jobs/nhtsa-scheduler}.ts`, plus unit tests in `packages/{contracts,finance,db}/` and `apps/{adapters,worker}/` |
| **Stage 2B (`design-system-owner`)** | `apps/web/src/app/globals.css` (named `@page om-sticker-2x2`, `@page om-receipt-80mm`), design/contrast/token review across `Z54`–`Z56` |
| **Stage 2B (`api-builder`)** | `apps/api/src/{server.ts,routes/{parts,repair-orders,portal,invoices-exports,tires,accounting-sync,stripe-terminal,webhooks,integrations,schedule-comms,data-hub}.ts}`, `apps/api/tests/v113.test.ts` |
| **Stage 2B (`counter-ui-builder`)** | `apps/web/src/lib/api-client.ts`, `apps/web/src/components/counter/{CounterShell,RoModals}.tsx`, `apps/web/src/components/bay/BayWorkbench.tsx`, `apps/web/src/app/(counter)/counter/{inventory/page,inbox/page,reports/page,settings/page,data-hub/page,ro/[id]/page,ro/[id]/sticker/page,ro/[id]/receipt/page}.tsx` |
| **Stage 3 (`qa-security-verifier`)** | `tests/rls/{rls-penetration,explain-latency}.test.ts`, `tests/e2e/stage15-v113.spec.ts` |
