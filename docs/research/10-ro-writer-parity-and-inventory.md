# OpenMechanic V1.13 Research: Full R.O. Writer Parity Suite (Inventory, Tires/DOT, QBO, Stripe Terminal, Mobile Scanner/Print/SMS & 1,000+ Specs)

**Owner:** `v113-researcher`  
**Target Artifact:** `docs/research/10-ro-writer-parity-and-inventory.md`  
**Audience:** `@v113-architect`, `@critic-gate`, `@coordinator`, and V1.13 (`v0.13.0`) Engineering Swarm  
**Scope:** Factual codebase baseline audit and architecture recommendations across four pillars:
1. **Parts Stockroom Inventory, Cycle Counts & Tire/DOT Module**
2. **QuickBooks Online (QBO) Two-Way Sync + Stripe Terminal Tap-to-Pay**
3. **Mobile VIN Barcode Scanner, Oil-Change Sticker / 80mm Thermal Receipt Print & Live 2-Way SMS Inbox**
4. **1,000+ Vehicle Quick-Specs, 150+ Maintenance Schedules & Scheduled NHTSA Background Sync**

---

## Executive Summary & Verified Codebase Gaps

| Pillar | Existing Verified Baseline | Critical V1.13 Gaps to Close |
| :--- | :--- | :--- |
| **1. Stockroom & Tires/DOT** | `inventory_items` (`0001`), `ENABLE+FORCE RLS` (`0002`), `po_source` & `supplier_branches` (`0008`), `BigInt` math (`packages/finance/src/{rounding,line-calc,matrices,cores,marketplace}.ts`), `DviBuilder.tsx` tire tread/PSI/DOT inputs | `POST /v1/inventory` and `POST /v1/purchase-orders/:id/receive` (`parts.ts`) overwrite `qty_on_hand` / `avg_cost_cents` without `FOR UPDATE` locking, weighted moving-average `BigInt` valuation, or an immutable `inventory_movements` ledger; `repair-orders.ts` accepts `inventory_item_id` without reserving/decrementing stock or guarding non-negative stock; `dot_code` (`portal.ts`) has no 49 CFR § 574.5 validation, road-hazard warranty tracking, or TPMS reset workflow. |
| **2. QBO Two-Way & Stripe Terminal** | `invoices-exports.ts` (`finalize-invoice`, `payments` w/ `PAYMENT` idempotency & `calculateInvoiceBalance`), `accounting.ts` (`JournalEntry` + `formatCentsToDecimal`), `payments.ts` (`StripePaymentProvider`, `assertSaqACompliance`), `integrations.ts` (`shop_integrations`), `webhooks.ts` | `shop_integrations.provider` (`0012`) lacks `'quickbooks'`; `idempotency_keys.scope` (`0012`) lacks `'QBO_SYNC'` and `'TERMINAL_COLLECT'`; no `accounting_sync_records` mapping table or QBO v3 `Invoice`/`Payment`/`Bill` two-way sync; no Stripe Terminal `connection_tokens` or `card_present` `PaymentIntent` endpoints. |
| **3. Mobile Scanner, Print & 2-Way SMS** | `VinBarcodeScannerModal.tsx` (`BarcodeDetector` + USB HID wedge + manual fallback on `/counter/intake`), `print.ts` (`/print-payload`, `/stickers`), `globals.css` (`@media print` `letter` + `.thermal-sticker-2x1`), `webhooks.ts` (`STOP`/`START` -> `customers.sms_opt_in`), `sms.ts` (`ByoTwilioSmsNotifier`) | `VinBarcodeScannerModal` is not yet wired into `/counter/data-hub` or `/bay` (`BayWorkbench.tsx`); `globals.css` lacks named `@page` rules for `2in x 2in` oil stickers and `80mm` thermal receipts; `POST /v1/messages` (`schedule-comms.ts`) only stores DB rows + returns `smsShareUri` without dispatching via Twilio REST API or enforcing `customers.sms_opt_in` opt-out checks; no dedicated `/counter/inbox` (`Z56`) UI. |
| **4. 1,000+ Specs, 150+ Schedules & NHTSA Cron** | `us-vehicle-specs.ts` (**121** entries), `maintenance-schedules.ts` (**45** entries), `nhtsa-tsb-sync.ts` (`assertAllowedNhtsaFeedUrl`, `redirect: 'manual'`, `parseNhtsaTsbStream`), `data-hub.ts` (`/v1/data-hub/specs`, `/v1/data-hub/nhtsa/sync`) | Catalogs need deterministic expansion from 121 -> **>= 1,000** specs and 45 -> **>= 150** schedules; `vehicle_service_specs` (`0009`) lacks `pg_trgm` / composite YMM pagination index for `/v1/data-hub/specs`; `apps/worker/src/index.ts` has no `nhtsa_sync_schedules` table or periodic background scheduler job. |

---

## Pillar 1: Parts Stockroom Inventory, Cycle Counts & Tire/DOT Module

### 1.1 Verified Codebase Baseline
- **Database Schema (`packages/db/migrations/0001_initial_schema.sql`, `0002_rls_and_triggers.sql`, `0008_parts_marketplace_and_job_intel.sql`, `0012_automotive_data_hub.sql`):**
  - `inventory_items` (`0001` lines 303–320) defines `id`, `shop_id`, `sku`, `brand`, `description`, `bin_location`, `qty_on_hand NUMERIC(10,4)`, `qty_reserved NUMERIC(10,4)`, `reorder_point NUMERIC(10,4)`, `avg_cost_cents BIGINT`, `default_retail_cents BIGINT`, `default_core_cents BIGINT`, `is_consumable_supply BOOLEAN`, and `UNIQUE (shop_id, sku)`. `0002` lines 135–169 applies `ENABLE + FORCE ROW LEVEL SECURITY` (`tenant_isolation` policy for `om_app`).
  - `line_items.inventory_item_id` (`0001` line 563) references `inventory_items(id) ON DELETE SET NULL`.
  - `purchase_orders` (`0008` lines 115–130) includes `po_source` (`'MANUAL' | 'MARKETPLACE' | 'PARTSTECH' | 'NEXPART' | 'WORLDPAC'`), `estimated_marketplace_fee_cents`, and `0012` line 14 adds `is_sandbox BOOLEAN NOT NULL DEFAULT false`.
- **API Routes (`apps/api/src/routes/parts.ts`, `apps/api/src/routes/repair-orders.ts`):**
  - `GET /v1/inventory` (`parts.ts:89–124`) lists `inventory_items` up to 200 rows; `POST /v1/inventory` (`parts.ts:137–185`) executes an `ON CONFLICT (shop_id, sku) DO UPDATE` that **blindly overwrites** `qty_on_hand` and `avg_cost_cents` without `FOR UPDATE` locking, movement history, or non-negative available checks (`qty_on_hand >= qty_reserved`).
  - `POST /v1/purchase-orders/:id/receive` (`parts.ts:574–593`) increments `inventory_items.qty_on_hand` only when `!line.ro_line_item_id && item.qty_received > 0`, and overwrites `avg_cost_cents = EXCLUDED.avg_cost_cents` rather than computing a weighted moving average across existing stock.
  - `repair-orders.ts` (`POST /v1/repair-orders/:id/line-items` lines 1050–1166, `PATCH .../line-items/:lineItemId` lines 1168–1297, `DELETE .../line-items/:lineItemId` lines 1299–1338) persists `inventory_item_id` onto `line_items`, **but never locks `inventory_items` (`FOR UPDATE`), reserves `qty_reserved`, decrements `qty_on_hand`, or restores stock when lines are reduced/deleted**.
- **Finance Primitives (`packages/finance/src/`):**
  - `rounding.ts`: `mulDivHalfUp(a, b, denom)`, `qtyToMicro(qty)` (`QTY_MICRO_SCALE = 10_000n` matching `NUMERIC(10,4)`), `minBigInt`, `maxBigInt`.
  - `line-calc.ts`: `calculateLineSubtotal` (`mulDivHalfUp(qtyMicro, unitPriceCents, QTY_MICRO_SCALE)`).
  - `matrices.ts`: `calculatePartSellPrice` and `calculatePartLinePricing` (strictly isolate `corePriceCents` from markup and GP%).
  - `marketplace.ts`: `calculatePoPartsSubtotalCents` and `calculateMarketplaceFeeCents` (strictly exclude core charges, freight, and tax).

### 1.2 Atomic Stockroom Locking, `BigInt` Valuation & Cycle Count Architecture
1. **Concurrency & Row-Locking (`SELECT ... FOR UPDATE`):**
   - Every stock mutation (manual adjustment, cycle-count commit, PO stock receive, RO line-item reserve/consume/release) must run inside `runTenantTx` and lock the target row(s) with `SELECT * FROM inventory_items WHERE id = $1 FOR UPDATE` (locking multiple items in deterministic `ORDER BY id ASC` order to prevent deadlocks).
   - Add DB-level `CHECK` constraints in migration `0013`:
     - `qty_on_hand >= 0`
     - `qty_reserved >= 0`
     - `qty_on_hand >= qty_reserved` (or enforce `qty_available = qty_on_hand - qty_reserved >= 0` at API commit and DB check so reserved stock cannot exceed physical on-hand).
   - Return **`409 INSUFFICIENT_STOCK`** when allocating an RO line item or applying a negative adjustment where `requestedMicro > (onHandMicro - reservedMicro)`.
2. **RO Lifecycle Stock Allocation & Consumption:**
   - **On `POST/PATCH/DELETE /v1/repair-orders/:id/line-items`** when `line_type = 'PART'` and `inventory_item_id IS NOT NULL`: lock the `inventory_items` row `FOR UPDATE`, compute the delta in micro-units (`10_000n`), verify available stock for positive deltas, update `qty_reserved`, and append an `inventory_movements` row (`RO_RESERVE` / `RO_RELEASE`).
   - **On `POST /v1/repair-orders/:id/finalize-invoice`** (`invoices-exports.ts`) or RO void/cancel: convert active `PART` line `qty_reserved` into `qty_on_hand` deduction (`RO_CONSUME`) on finalize, or release `qty_reserved` (`RO_RELEASE`) on void (`PATCH /v1/repair-orders/:id` -> `VOIDED`).
3. **Pure `BigInt` Inventory Valuation, Weighted Moving Average & Shrinkage Math (`packages/finance/src/inventory.ts`):**
   - All calculations operate on `qtyMicro: bigint` (`10_000n = 1.0000` unit) and `cents: bigint` with **zero floating-point arithmetic**:
     - **Extended Stock Value:** `mulDivHalfUp(qtyOnHandMicro, avgCostCents, 10_000n)` (core deposit excluded).
     - **Weighted Moving Average Cost on PO Receive:**
       ```ts
       // If existingQtyMicro <= 0n, newAvgCostCents = receivedUnitCostCents
       const prevValueCents = mulDivHalfUp(existingQtyMicro, existingAvgCostCents, 10_000n);
       const addedValueCents = mulDivHalfUp(receivedQtyMicro, receivedUnitCostCents, 10_000n);
       const totalQtyMicro = existingQtyMicro + receivedQtyMicro;
       const nextAvgCostCents = totalQtyMicro > 0n
         ? mulDivHalfUp(prevValueCents + addedValueCents, 10_000n, totalQtyMicro)
         : receivedUnitCostCents;
       ```
     - **Cycle Count Variance & Shrinkage:**
       - `varianceMicro = countedQtyMicro - systemQtyOnHandMicro`
       - `varianceValueCents = mulDivHalfUp(varianceMicro, avgCostCents, 10_000n)` (negative = shrinkage loss; positive = overage gain; `shrinkageCents = varianceValueCents < 0n ? -varianceValueCents : 0n`).
       - Guard: if `countedQtyMicro < qtyReservedMicro`, reject with `409 INSUFFICIENT_STOCK` unless open RO reservations are reconciled first.
4. **Immutable Stock Movement Ledger (`inventory_movements`), Bins & Reorder Alerts:**
   - Create `inventory_movements` (`id`, `shop_id`, `inventory_item_id`, `ro_id`, `ro_line_item_id`, `po_id`, `movement_type` `CHECK IN ('OPENING_BALANCE', 'RECEIVE_PO', 'RO_RESERVE', 'RO_RELEASE', 'RO_CONSUME', 'CYCLE_COUNT', 'ADJUSTMENT')`, `qty_delta NUMERIC(10,4)`, `qty_after NUMERIC(10,4)`, `unit_cost_cents BIGINT`, `value_delta_cents BIGINT`, `bin_location TEXT`, `reason TEXT`, `created_by_user_id UUID`, `created_at TIMESTAMPTZ`).
   - Enforce `ENABLE + FORCE ROW LEVEL SECURITY`, `om_app` policy (`SELECT`, `INSERT` only — `REVOKE UPDATE, DELETE ON public.inventory_movements FROM om_app`), and `REVOKE ALL FROM om_portal`.
   - Expose bin-level filtering (`bin_location`) and reorder threshold evaluation (`qty_on_hand - qty_reserved <= reorder_point`) on `GET /v1/inventory` and `/counter/inventory` (`Z54`).

### 1.3 Tire & DOT Module (49 CFR § 574.5, Road-Hazard & TPMS)
- **Existing Baseline:** `DviBuilder.tsx` (`apps/web/src/components/bay/DviBuilder.tsx:1183–1235`) and `VehicleHealthVisualCard.tsx` (`apps/web/src/components/ui/VehicleHealthVisualCard.tsx:134–168`) already capture per-corner (`fl`, `fr`, `rl`, `rr`) `tread_32nds`, `pressure_psi`, and unvalidated free-text `dot_code` (`z.string().trim().max(32)` in `packages/contracts/src/portal.ts:7`).
- **49 CFR § 574.5 NHTSA Tire Identification Number (DOT TIN) Validation:**
  - Normalize input: strip whitespace/hyphens, uppercase, strip optional leading `DOT` prefix.
  - Validate strict **8–13 alphanumeric** structure per **49 CFR § 574.5** (note: modern 13-character TINs use a 3-char plant code + 2-char tire size + up to 4-char optional type code + 4-digit `WWYY` week/year date code; legacy/2-char plant code TINs are 8–12 chars ending in 4-digit `WWYY`, or 7–11 chars with 3-digit `WWY` pre-2000 date codes; for V1.13 enforce **8–13 alphanumeric `[A-HJ-NPR-Z0-9]` / `[A-Z0-9]{8,13}`** ending in a valid 4-digit date code `WWYY` where `01 <= WW <= 53` and `YY` is numeric, e.g., `/^[A-Z0-9]{4,9}(0[1-9]|[1-4][0-9]|5[0-3])\d{2}$/`).
  - Derive structured metadata in contracts (`parseDotTin`): `plantCode`, `dateCodeWwYy`, `manufacturedWeek`, `manufacturedYear` (`2000 + YY`), and `tireAgeYears` (flagging tires >= 6 years old for safety advisories).
- **Road-Hazard Warranty & TPMS Reset Notes (`tire_dot_registrations`):**
  - Store mounted/inspected tires per vehicle/RO/corner (`position` `'FL' | 'FR' | 'RL' | 'RR' | 'SPARE'`, `dot_tin` 8–13 chars, `tire_brand`, `tire_model`, `tire_size`, `tread_depth_32nds`, `mounted_odometer`, `road_hazard_enrolled BOOLEAN`, `road_hazard_expires_at TIMESTAMPTZ`, `road_hazard_max_miles INTEGER`, `tpms_sensor_id TEXT`, `tpms_relearn_mode` `'AUTO_DRIVE' | 'OBD_TOOL' | 'STATIONARY' | 'INDIRECT_ABS'`, `tpms_reset_notes TEXT`, `registration_status`).
  - Surface DOT recall/age warnings + printable tire registration card / RO line-item attachment and TPMS reset instructions for the bay technician.

---

## Pillar 2: QuickBooks Online (QBO) Two-Way Sync + Stripe Terminal Tap-to-Pay

### 2.1 Verified Codebase Baseline
- **Invoicing, Payments & Accounting Exports (`apps/api/src/routes/invoices-exports.ts`, `apps/adapters/src/providers/accounting.ts`, `apps/worker/src/jobs/accounting-batch.ts`):**
  - `POST /v1/repair-orders/:id/finalize-invoice` (`invoices-exports.ts:108–378`) creates immutable `invoices` snapshots, reconciles pre-payments, advances ROs to `INVOICED`, and publishes `invoice.finalized`.
  - `POST /v1/invoices/:id/payments` (`invoices-exports.ts:380–556`) enforces `idempotency_keys` (`scope = 'PAYMENT'`), locks `invoices` and `repair_orders` `FOR UPDATE`, records `SETTLED` rows in `payments`, recalculates invoice totals with `calculateInvoiceBalance`, closes `INVOICED -> CLOSED` when `PAID` or `FLEET_ON_ACCOUNT`, and publishes **`invoice.payment_recorded`** (`invoices-exports.ts:546`, also `crm.ts:1134`).
  - `accounting.ts` (`apps/adapters/src/providers/accounting.ts:46–65, 205–365`) already builds balanced `QboJournalEntryPayload` payloads using `formatCentsToDecimal(BigInt)` and calls `https://quickbooks.api.intuit.com/v3/company/${realmId}/journalentry` (or `https://sandbox-quickbooks.api.intuit.com`), throwing `AccountingAdapterError('OAUTH_CREDENTIALS_REQUIRED', ..., 428)` when `accessToken` or `realmId` is missing.
- **Integrations, Webhooks & Settings (`apps/api/src/routes/integrations.ts`, `webhooks.ts`, `settings.ts`, `wholesaler-punchout.ts`):**
  - `integrations.ts` encrypts per-shop credentials in `shop_integrations.encrypted_config_jsonb` via `encryptTenantSecret` / `decryptTenantSecret`. Currently `INTEGRATION_PROVIDERS` (`integrations.ts:11–22`) and `0012` lines 70–82 allow 10 providers (`twilio`, `stripe`, `partstech`, `worldpac`, `nexpart`, `carfax`, `smtp`, `motor_daas`, `autodata`, `haynespro`) — `'quickbooks'` is **not yet in the CHECK constraint**.
  - `idempotency_keys.scope` (`0012` lines 37–47) allows 8 scopes (`PO_SUBMIT`, `MARKETPLACE_ORDER`, `PAYMENT`, `PORTAL_AUTH`, `BATCH_PAYMENT`, `CAMPAIGN_SEND`, `PROMO_REDEEM`, `WHOLESALER_CART_IMPORT`).
  - `wholesaler-punchout.ts:304–383` establishes OpenMechanic's exact `428 PARTNER_CREDENTIALS_REQUIRED` (`LIVE` mode without credentials) vs. opt-in `SANDBOX` preview (`sandbox_warning` banner) convention.

### 2.2 QBO Two-Way Sync Architecture
1. **Schema & Credential Storage (`0013`):**
   - Extend `shop_integrations.provider` CHECK constraint to preserve all 10 existing providers + **`'quickbooks'`**. Store encrypted `{ client_id, client_secret, access_token, refresh_token, realm_id, environment ('production' | 'sandbox'), token_expires_at }` in `shop_integrations`.
   - Extend `idempotency_keys.scope` CHECK constraint to preserve all 8 existing scopes + **`'QBO_SYNC'`** + **`'TERMINAL_COLLECT'`**.
   - Create `accounting_sync_records` (`id`, `shop_id`, `provider` `'quickbooks'`, `entity_type` `'INVOICE' | 'PAYMENT' | 'BILL'`, `local_entity_id UUID`, `external_id TEXT`, `sync_token TEXT`, `mode` `'LIVE' | 'SANDBOX'`, `status` `'PENDING' | 'SYNCED' | 'FAILED'`, `payload_sha256 TEXT`, `last_error TEXT`, `synced_at TIMESTAMPTZ`, `UNIQUE (shop_id, provider, entity_type, local_entity_id)`) with `ENABLE + FORCE RLS` and `REVOKE ALL FROM om_portal`.
2. **QBO v3 REST Entity Mapping (Using `formatCentsToDecimal(BigInt)`):**
   - **Host Selection:** `https://sandbox-quickbooks.api.intuit.com/v3/company/{realmId}` vs `https://quickbooks.api.intuit.com/v3/company/{realmId}`, `minorversion=73`.
   - **`Invoice` (`POST /invoice`):** Maps `invoices.invoice_number` -> `DocNumber`, `finalized_at` -> `TxnDate`, `ar_due_date` -> `DueDate`, `CustomerRef`, and itemized `SalesItemLineDetail` lines (Parts, Labor, Sublet, Fees, Cores) + `TxnTaxDetail` (`tax_cents`), plus `DiscountLineDetail` (`discount_cents`). Uses `SyncToken` on updates.
   - **`Payment` (`POST /payment`):** Maps `payments` (`amount_cents`, `tender_type`) with `TotalAmt`, `CustomerRef`, `PaymentMethodRef`, and `Line[].LinkedTxn[{ TxnId: qboInvoiceId, TxnType: 'Invoice' }]`.
   - **`Bill` (`POST /bill`):** Maps received/billed `purchase_orders` (`po_number`, `vendor_invoice_no`, `vendors.name` -> `VendorRef`, `po_lines` unit costs + cores excluding tax or mapped to expense/inventory COA) -> `AccountBasedExpenseLineDetail` / `ItemBasedExpenseLineDetail`.
3. **Two-Way Pull & Reconciliation:**
   - Query `GET /v3/company/{realmId}/query?query=SELECT * FROM Payment WHERE MetaData.LastUpdatedTime >= '...'` and `Invoice` updates to detect payments or voids entered directly in QBO, recording reconciled `payments` rows idempotently using `idempotency_key = qbo-pull:${realmId}:${qboPaymentId}` and updating `accounting_sync_records.sync_token`.
4. **`LIVE` vs `SANDBOX` Gating & Idempotency:**
   - In `LIVE` mode, if `shop_integrations` (`provider = 'quickbooks'`) lacks `access_token` or `realm_id`, return **`428 PARTNER_CREDENTIALS_REQUIRED`** (matching `wholesaler-punchout.ts:305` and `accounting.ts:313`).
   - In explicit opt-in `SANDBOX` mode, build and validate the exact QBO v3 JSON payloads, persist deterministic `sandbox-qbo-...` external IDs in `accounting_sync_records` (`mode = 'SANDBOX'`), and return an explicit `sandbox_warning: 'SANDBOX PREVIEW — NOT POSTED TO LIVE QUICKBOOKS ONLINE'` badge.
   - All push/sync triggers enforce `Idempotency-Key` under `scope = 'QBO_SYNC'` with `sha256Json` request-hash verification (`409 IDEMPOTENCY_KEY_REUSED` on mismatch, replay on match).

### 2.3 Stripe Terminal Tap-to-Pay Architecture (`card_present`)
- **Existing Baseline:** `StripePaymentProvider` (`apps/adapters/src/providers/payments.ts:160–324`) already handles `https://api.stripe.com/v1/checkout/sessions`, `https://api.stripe.com/v1/refunds`, `assertSaqACompliance` (blocking raw PAN/CVV/track fields), and `verifyStripeWebhookSignature` (`webhooks.ts:28–58`).
- **Tap-to-Pay Collection Flow (`StripeTerminalAdapter` + API Routes):**
  1. **Reader Connection Token (`POST /v1/payments/stripe-terminal/connection-token`):**
     - Loads `stripe` credentials (`secret_key`, optional `terminal_location_id`) from `shop_integrations`.
     - In `LIVE` mode without `secret_key`, returns **`428 PARTNER_CREDENTIALS_REQUIRED`**. In opt-in `SANDBOX` mode, returns `{ secret: 'pst_sandbox_...', mode: 'SANDBOX', sandbox_warning: '...' }`.
     - In `LIVE` mode, calls `POST https://api.stripe.com/v1/terminal/connection_tokens` (`Authorization: Bearer ${secretKey}`) and returns `{ secret, mode: 'LIVE' }` to the counter browser/mobile Stripe Terminal JS SDK (`@stripe/terminal-js`) or tap-to-pay bridge.
  2. **Create `card_present` PaymentIntent (`POST /v1/invoices/:id/stripe-terminal/payment-intent`):**
     - Requires `Idempotency-Key` (`scope = 'TERMINAL_COLLECT'`). Replays prior response if `request_hash` matches; returns `409 IDEMPOTENCY_KEY_REUSED` on payload mismatch.
     - Locks `invoices` (`FOR UPDATE`), rejects `VOIDED` or `amount_cents > balance_due_cents` (`422`), and creates Stripe `PaymentIntent` (`POST https://api.stripe.com/v1/payment_intents`) with `amount`, `currency: 'usd'`, `payment_method_types[]=card_present`, `capture_method=automatic`, `metadata[shop_id]`, `metadata[invoice_id]`, `metadata[ro_id]`, and `Idempotency-Key` forwarded to Stripe.
     - Returns `{ payment_intent_id, client_secret, status, mode, idempotent_replay }`.
  3. **Collect / Settle & Replay Safety (`POST /v1/invoices/:id/stripe-terminal/collect` + Stripe Webhook `payment_intent.succeeded`):**
     - On reader tap confirmation (or `SANDBOX` simulated tap) or Stripe webhook `payment_intent.succeeded`, locks `invoices` + `repair_orders` `FOR UPDATE`, records a `SETTLED` row in `payments` (`provider = 'STRIPE'`, `tender_type = 'CARD'`, `provider_payment_id = paymentIntentId`, `card_last4`, `auth_code`) guarded by `idempotency_keys` (`scope = 'PAYMENT'`, `idempotency_key = terminal:${paymentIntentId}`) so neither client retries nor webhook redeliveries can double-credit the invoice.
     - Recomputes `calculateInvoiceBalance`, updates `invoices` (`amount_paid_cents`, `balance_due_cents`, `status`), transitions `INVOICED -> CLOSED` when settled, and publishes **`invoice.payment_recorded`** (note: existing SSE listeners in `invoices-exports.ts:546` and `crm.ts:1134` subscribe to `'invoice.payment_recorded'`; if any V1.13 consumer checks `'payment.recorded'`, emit/map consistently in `events.ts` or document `'invoice.payment_recorded'` as canonical).

---

## Pillar 3: Mobile VIN Barcode Scanner, Oil-Change Sticker / 80mm Thermal Receipt Print & Live 2-Way SMS Inbox

### 3.1 Mobile VIN Barcode Scanner (`BarcodeDetector` + Fallbacks)
- **Verified Baseline:**
  - `apps/web/src/components/ui/VinBarcodeScannerModal.tsx` already implements:
    - `BarcodeDetector` initialized with `formats: ['code_39', 'code_128', 'data_matrix', 'qr_code', 'pdf417']` (`line 153`), polling `videoRef` at `200ms` via `requestAnimationFrame`.
    - `normalizeScannedVin(raw)` (`lines 32–38`): strips non-alphanumeric chars, uppercases, and strips leading `'I'` on 18-character Code 39 windshield/door-jamb scans.
    - `isValidVin17(vin)` (`lines 40–42`): `/^[A-HJ-NPR-Z0-9]{17}$/`.
    - Auto-focused USB HID keyboard-wedge input (`wedgeInputRef`) + manual/paste input fallback when `'BarcodeDetector' in window` is false.
  - `apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt:506–524` handles `WebChromeClient.onPermissionRequest` for `PermissionRequest.RESOURCE_VIDEO_CAPTURE`, verifies `ServerUrlValidator.classifyNavigation(...) == NavigationDecision.IN_APP`, and requests `Manifest.permission.CAMERA` at runtime.
- **Platform Support & V1.13 Wiring Gaps:**
  - **Browser Matrix:** `BarcodeDetector` is supported natively on Chrome/Edge for Android & macOS (with Google Play Services / Shape Detection backend), **but is NOT exposed on iOS Safari, Firefox, or older/AOSP Android WebViews lacking Play Services ML Kit**. On those runtimes, `VinBarcodeScannerModal.tsx:93–98` sets `cameraSupported = false` and surfaces the auto-focused USB HID wedge / manual paste form cleanly without throwing.
  - **Missing Integration Surfaces:** Currently `VinBarcodeScannerModal` is mounted **only** on `apps/web/src/app/(counter)/counter/intake/page.tsx:763`. For R.O. Writer parity, mount the exact shared `VinBarcodeScannerModal` on:
    1. `apps/web/src/app/(counter)/counter/data-hub/page.tsx` (decode VIN -> populate `year`/`make`/`model`/`engine` and trigger `/v1/data-hub/dossier`), and
    2. `apps/web/src/components/bay/BayWorkbench.tsx` (on `/bay`, enabling techs under the lift to scan a VIN to locate/filter the RO or launch Data Hub quick-specs).

### 3.2 Oil-Change Sticker (`2in x 2in`) & `80mm` Thermal Receipt Print
- **Verified Baseline:**
  - `apps/api/src/routes/print.ts` exposes `GET /v1/repair-orders/:id/print-payload` (lines 15–286, redacting `unit_cost_cents`, `core_cost_cents`, `vendor_id`, `flagged_hours`, GP%) and `GET /v1/repair-orders/:id/stickers` (lines 301–409, computing `nextServiceMileage`, `nextServiceDate`, `oilSpec` from line items).
  - `apps/web/src/app/globals.css:122–173` defines `@media print` with a global `@page { size: letter portrait; margin: 0.5in; }` and `.thermal-sticker-2x1` (`2in x 1in`), used by `apps/web/src/app/(counter)/counter/ro/[id]/stickers/page.tsx`.
- **V1.13 Thermal Print Rules (`@media print` & Named `@page`):**
  - Because `globals.css:123` sets `@page { size: letter portrait; margin: 0.5in; }` globally, thermal printers configured for `2in x 2in` sticker rolls or `80mm` continuous receipt rolls can clip or add 0.5in margins unless scoped with **CSS Paged Media named `@page` rules** (or route-scoped `<style>` print blocks):
    - **2" x 2" Oil Sticker (`/counter/ro/[id]/sticker`):**
      ```css
      @page om-sticker-2x2 { size: 2in 2in; margin: 0.05in; }
      .thermal-sticker-2x2 { page: om-sticker-2x2; width: 1.9in; height: 1.9in; }
      ```
      Renders shop name/phone, next service mileage (`+3,000`/`+5,000`/`+7,500`/`+10,000`), next service date, oil viscosity grade, and vehicle/VIN last-6. Preserve existing `/counter/ro/[id]/stickers` (`z17-stickers`) for backward compatibility.
    - **80mm Thermal POS Receipt (`/counter/ro/[id]/receipt`):**
      ```css
      @page om-receipt-80mm { size: 80mm auto; margin: 2mm; }
      .thermal-receipt-80mm { page: om-receipt-80mm; width: 76mm; font-family: ui-monospace, monospace; font-size: 9pt; }
      ```
      Consumes `GET /v1/repair-orders/:id/print-payload` and renders compact 80mm shop header (with state reg # / EPA #), RO/Invoice #, masked customer/vehicle/odometer, itemized lines (cost/GP% redacted), tax/totals, tender breakdown (`card_last4`, `auth_code`), and statutory warranty/old-parts footer.

### 3.3 Live 2-Way SMS Inbox & TCPA `STOP` Opt-Out Compliance
- **Verified Codebase Baseline (Critical Column-Name Finding):**
  - `customers` (`0001` line 227) defines `sms_opt_in BOOLEAN NOT NULL DEFAULT false`; `0011` lines 10–12 adds `marketing_sms_opt_in BOOLEAN NOT NULL DEFAULT false`, `marketing_email_opt_in`, `marketing_opt_in_updated_at`. **There is currently NO `customers.sms_opt_out` column** — opt-out state is represented by `sms_opt_in = false` (and `marketing_sms_opt_in = false`).
  - `apps/api/src/routes/webhooks.ts:143–345` handles `POST /v1/webhooks/twilio/:shopId`: verifies `X-Twilio-Signature` HMAC-SHA1 (`computeTwilioSignature`), deduplicates via `webhook_events (provider, provider_event_id)`, matches customer phone by last-10 digits, evaluates `normalizeSmsComplianceKeyword(bodyText)`:
    - On `OPT_OUT` (`STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`): updates `customers SET marketing_sms_opt_in = false, sms_opt_in = false, marketing_opt_in_updated_at = now()` and appends `TWILIO_SMS_OPT_OUT` to `audit_logs`.
    - On `OPT_IN` (`START`, `UNSTOP`, `YES`): restores both flags to `true` and appends `TWILIO_SMS_OPT_IN`.
    - Always inserts `direction = 'INBOUND', channel = 'SMS'` into `customer_messages` and publishes `comms.message_created`.
  - `apps/adapters/src/providers/sms.ts:47–156` implements `ByoTwilioSmsNotifier` & `buildTwilioSmsRequest` calling `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json` with `Basic` auth (`accountSid:authToken`) and `application/x-www-form-urlencoded` (`To`, `Body`, `From` / `MessagingServiceSid`).
  - `apps/api/src/routes/schedule-comms.ts:570–666` (`POST /v1/messages`) currently inserts `customer_messages` and returns `smsShareUri` **without checking `customers.sms_opt_in` and without calling `ByoTwilioSmsNotifier`**.
- **V1.13 Live 2-Way SMS Inbox Design:**
  - **Opt-Out Guard:** In `0013`, either add a generated/synced `sms_opt_out BOOLEAN GENERATED ALWAYS AS (NOT sms_opt_in) STORED` column on `customers` (or check `cust.sms_opt_in === false` / `cust.sms_opt_out === true`) so both schema conventions work cleanly without breaking existing `webhooks.ts` / `intake.ts` / `campaigns.ts` queries. On outbound `channel = 'SMS'` in `POST /v1/messages` (and `/v1/inbox/threads/:customerId/messages`), if `!cust.sms_opt_in` (opted out / `STOP` received), reject with **`422 SMS_OPTED_OUT`** and never hit Twilio.
  - **Live Twilio Dispatch + Fallback:** Load `twilio` creds via `loadDecryptedIntegrationCredentials(client, ctx, session.shopId, 'twilio')` (normalized with env fallback if configured). If `mode === 'LIVE'` and Twilio creds are missing, return `428 PARTNER_CREDENTIALS_REQUIRED`; in `AUTO` / default counter mode without creds, preserve `smsShareUri` (`MANUAL_URI`) fallback; when Twilio creds are present, dispatch via `ByoTwilioSmsNotifier` to Twilio `Messages.json` and persist `provider_message_sid` + delivery status (`QUEUED`/`SENT`/`FAILED`) on `customer_messages`.
  - **Inbox Threading (`GET /v1/inbox/threads`, `/counter/inbox` `Z56`):** Group `customer_messages` by `customer_id` (plus latest `ro_id`/`ro_number`, `sms_opt_in`, unread count `WHERE direction = 'INBOUND' AND read_at IS NULL`), add composite index `(shop_id, customer_id, created_at DESC)` in `0013`, and wire real-time SSE `comms.message_created` updates into `CounterShell.tsx` (`SMS Inbox` nav item + unread badge).

---

## Pillar 4: 1,000+ Vehicle Quick-Specs, 150+ Maintenance Schedules & Scheduled NHTSA Background Sync

### 4.1 Legal & IP Firewall (`17 U.S.C. § 102(b)` & `§ 105`)
- **Objective Facts (`17 U.S.C. § 102(b)`):** All entries in `packages/db/src/data/us-vehicle-specs.ts` (`oilViscosity`, `oilCapacityQuarts`, `oilFilterPart`, `drainPlugTorqueFtLb`, `lugNutTorqueFtLb`, `tirePsiFront`, `tirePsiRear`, `coolantSpec`, `transmissionFluidSpec`, `brakeFluidSpec`, `sparkPlugGapIn`, `batteryBciGroup`, `fuelType`) and `packages/db/src/data/maintenance-schedules.ts` (`intervalMiles`, `intervalMonths`, `isSevereDuty`, `category`) are strictly factual constants and cadence intervals — zero copyrighted OEM repair narratives, wiring diagrams, or ACES/PIES taxonomy dumps.
- **Public-Domain Federal Data (`17 U.S.C. § 105`):** NHTSA vPIC, ODI TSB flat-file metadata/summaries, and recall records are U.S. federal government works in the domestic public domain; manufacturer-authored PDF attachments under 49 CFR § 579.5 are never mirrored.
- **`DEBRAND_CLEAN` & Seed Isolation:** All expanded spec/schedule data must pass `DEBRAND_CLEAN` (zero banned demo strings) and be seeded via idempotent `seedObjectiveCatalogs()` inside demo seeding (`packages/db/src/seed.ts`), leaving `seedTwoShops()` completely untouched (`1` customer invariant required by `tests/rls/rls-penetration.test.ts:80`).

### 4.2 Deterministic Spec & Schedule Expansion Strategy
- **Current Counts:** `packages/db/src/data/us-vehicle-specs.ts` has **121** `ObjectiveVehicleServiceSpec` entries; `packages/db/src/data/maintenance-schedules.ts` has **45** `ObjectiveMaintenanceScheduleEntry` entries.
- **Expansion to `>= 1,000` Specs (`us-vehicle-specs.ts`):**
  - Expand deterministically across **25+ major North American makes** (Honda, Acura, Toyota, Lexus, Ford, Lincoln, Chevrolet, GMC, Buick, Cadillac, Ram, Jeep, Dodge, Chrysler, Subaru, Nissan, Infiniti, Hyundai, Kia, Genesis, Mazda, Volkswagen, Audi, BMW, Mercedes-Benz, Volvo, Porsche, Mitsubishi, Mini) spanning **2005–2026** multi-generation trims & powertrains (`I4`, `Turbo I4`, `V6`, `EcoBoost/Twin-Turbo V6`, `V8`, `HD Diesel`, `Hybrid`, `PHEV`, `BEV` thermal/gearbox/lug/PSI specs).
  - Use a typed, deterministic catalog builder (combining hand-curated platform/engine families across model generations/trims without synthetic garbage) that guarantees **unique keys** matching `uq_vehicle_service_specs_ymm` (`lower(make), lower(model), year_from, year_to, coalesce(lower(engine), '')`) and verifies `US_VEHICLE_SERVICE_SPECS.length >= 1000` in unit tests.
  - Note: For `BEV` platforms, add `'Electric'` (or `'BEV'`) to `ObjectiveVehicleServiceSpec.fuelType` (`oilViscosity: 'N/A (Electric)'`, `oilCapacityQuarts: 'N/A'`, `drainPlugTorqueFtLb: 0` or `null` if schema permits — `0009` allows `NULL` on `drain_plug_torque_ft_lb` and `oil_viscosity`, and `specs` schema in `us-vehicle-specs.ts` can allow `string | null` and `number | null`).
- **Expansion to `>= 150` Maintenance Schedules (`maintenance-schedules.ts`):**
  - Combine universal fuel-type baselines (`Gasoline`, `Turbo GDI`, `Hybrid`, `PHEV`, `Diesel`, `Electric` normal + severe duty) with make/platform-specific normal & severe-duty schedules (`5k`/`7.5k`/`10k` oil, `15k`/`30k` cabin/engine air & diesel fuel filters, `24-mo`/`30k` DOT 3/4 brake fluid, `30k`/`60k` CVT/DCT/ATF/transfer case/differential fluids, `60k`/`100k` iridium spark plugs, `100k`/`120k` timing belt/coolant) yielding **`>= 150` unique rows** matching `uq_vehicle_maintenance_schedules_key` (`0012` lines 111–122).

### 4.3 Indexed Pagination on `/v1/data-hub/specs`
- **Current Query (`apps/api/src/routes/data-hub.ts:513–578`):**
  - Supports `make`, `model`, `year`, `fuel_type`, `q` (`ILIKE`), `limit` (capped at 150), and `offset`, returning `{ total, items }`.
  - **Index Gap:** `0009` lines 292–293 only created `idx_vehicle_service_specs_make_model ON vehicle_service_specs (lower(make), lower(model))`. At `1,000+` rows, `ORDER BY make ASC, model ASC, year_to DESC NULLS LAST, engine ASC NULLS LAST` and `q` `ILIKE '%...%'` queries trigger sort/sequential scans.
- **V1.13 Optimization (`0013` + `data-hub.ts`):**
  - Add composite B-tree index `idx_vehicle_service_specs_sort` on `(lower(make), lower(model), year_to DESC NULLS LAST, lower(coalesce(engine, '')))` + `pg_trgm` GIN indexes (`idx_vehicle_service_specs_make_trgm`, `idx_vehicle_service_specs_model_trgm`, `idx_vehicle_service_specs_engine_trgm` — `pg_trgm` is already enabled as used in `0008` line 106 and `0012` line 158).
  - Return `limit`, `offset`, `total`, and `has_more` in `GET /v1/data-hub/specs` (and optionally raise `limit` cap or keep `<= 150` with clean pagination).

### 4.4 SSRF-Hardened Scheduled NHTSA Background Sync
- **Verified Baseline:**
  - `apps/worker/src/jobs/nhtsa-tsb-sync.ts` already enforces `assertAllowedNhtsaFeedUrl` (`https://static.nhtsa.gov/odi/ffdd/...`, no credentials, no non-443 ports), `redirect: 'manual'` (max 2 hops, each re-validated), `AbortController` timeout, exponential backoff, and `syncNhtsaTsbsToDatabase` (`ON CONFLICT` batch upserts + `nhtsa_sync_runs` telemetry).
  - `apps/worker/src/index.ts` currently exports jobs and initializes `WorkerRuntime`, but has **no background loop or schedule table** executing periodic NHTSA syncs.
- **V1.13 Background Scheduler (`nhtsa_sync_schedules` + `apps/worker/src/jobs/nhtsa-scheduler.ts`):**
  - **Table `nhtsa_sync_schedules` (`0013`):** `id`, `shop_id UUID REFERENCES shops(id) ON DELETE CASCADE` (`NULL` for global worker schedule or tenant-scoped per shop), `feed_url TEXT NOT NULL CHECK (feed_url LIKE 'https://static.nhtsa.gov/odi/ffdd/%')`, `interval_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (interval_minutes >= 60 AND interval_minutes <= 43200)`, `is_enabled BOOLEAN NOT NULL DEFAULT true`, `last_run_at TIMESTAMPTZ`, `next_run_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `last_sync_run_id UUID REFERENCES nhtsa_sync_runs(id) ON DELETE SET NULL`, `last_status TEXT`, `created_at`, `updated_at`. Apply `ENABLE + FORCE RLS` + `REVOKE ALL FROM om_portal` matching `nhtsa_sync_runs` (`0012` lines 297–315).
  - **Scheduler Execution (`nhtsa-scheduler.ts`):**
    1. Poll due schedules (`WHERE is_enabled = true AND next_run_at <= now() FOR UPDATE SKIP LOCKED` or shop-scoped claim).
    2. Re-run `assertAllowedNhtsaFeedUrl(schedule.feed_url)` before every fetch (defense-in-depth against tampered DB rows) and pass `redirect: 'manual'` into `syncNhtsaTsbsToDatabase`.
    3. Update `last_run_at = now()`, `next_run_at = now() + make_interval(mins => interval_minutes)`, `last_sync_run_id`, and `last_status` even on bounded failures so failing feeds back off cleanly instead of tight-looping.
    4. Expose `GET/PUT /v1/data-hub/nhtsa/schedule` in `data-hub.ts` (validating `feed_url` with `assertAllowedNhtsaFeedUrl` on write) so shop admins can toggle and inspect scheduled NHTSA syncs from `/counter/data-hub`.
