# OpenMechanic V1.21 Research: Extended Warranty Split Billing, Parts Core & RMA Returns, and Sublet Vendor Manager

**Owner:** `v121-researcher`  
**Target Artifact:** `docs/research/18-warranty-cores-rma-and-sublets.md`  
**Audience:** `@v121-architect`, `@critic-gate`, `@coordinator`, and V1.21 Engineering Swarm  
**Scope:** Verified codebase audit and technical design specification covering:
1. **Parts Core Returns & Vendor Credit Reconciliation:** Automatic core creation on both PO receipt and direct/stock RO invoicing (`core_cost_cents > 0` / `core_price_cents > 0`), return-window expiration alerts (`OVERDUE`, `EXPIRING_7D`, `OPEN`, `CREDITED`), RMA # & vendor credit memo # reconciliation, partial/forfeited credit tracking, and `tax_jurisdiction_profiles.refund_tax_on_core_return` math.
2. **Defective Parts RMAs & Labor Reimbursement Claims:** Claim lifecycle (`OPEN | SHIPPED | CREDIT_PENDING | CREDITED | DENIED`), claim categories (`DEFECTIVE_RETURN | WARRANTY_LABOR_CLAIM | WRONG_PART | DAMAGED_IN_TRANSIT`), `parts_claim_cents + labor_claim_cents` vs `credited_cents` variance reconciliation, and RO/PO linkage.
3. **Extended Warranty / Service Contract Split Billing:** Third-party service contract claim tracking (provider, contract #, claim #, adjuster, deductible, authorized labor rate / parts / labor / tax / total vs `customer_responsibility_cents`), strict `BigInt` split invariant (`warrantyPayableCents + customerPayableCents === grandTotalCents`), atomic multi-tender invoice settlement (`WARRANTY_ESC` + customer tender), and QBO Warranty Escrow / Receivable COA mapping.
4. **Sublet Work Orders:** External towing, alignment, glass, machine-shop, body, ADAS calibration, and specialty diagnostic POs; vendor cost vs customer retail price; `BigInt` GP% guardrails; and two-way synchronization with RO `SUBLET` line items.
5. **PostgreSQL 17 Security & Anti-Regression Invariants:** `ENABLE + FORCE ROW LEVEL SECURITY`, `om_app` least-privilege grants, `REVOKE ALL FROM PUBLIC, om_portal`, `BigInt` integer cents, `0` diff lines in `seedTwoShops()`, and `DEBRAND_CLEAN`.

---

## Executive Summary & Verified Codebase Baseline

| Subsystem | Verified Baseline in Repo | V1.21 Gaps & Design Targets |
| :--- | :--- | :--- |
| **1. Parts Core Returns** | `packages/db/migrations/0001_initial_schema.sql:146, 570–571, 603, 611–636` defines `tax_jurisdiction_profiles.refund_tax_on_core_return`, `line_items.core_cost_cents` / `core_price_cents`, `po_lines.core_cost_cents`, and `core_returns` (`unit_index`, `customer_core_cents`, `customer_core_tax_cents`, `vendor_core_cents`, `customer_status`, `vendor_status`, `vendor_credit_memo_no`, `credited_at`). `packages/finance/src/cores.ts:18–111` implements `expandCoreUnitsForLine()` and `calculateCoreReturnCredit()`. `packages/finance/src/state-machines.ts:112–164` enforces `CORE_CUSTOMER_TRANSITIONS` and `CORE_VENDOR_TRANSITIONS`. `apps/api/src/routes/parts.ts:1031–1084, 1211–1398` auto-creates `core_returns` on PO receipt and issues customer `credit_memos` in `PATCH /v1/core-returns/:id`. | **Gaps:** (1) `parts.ts:1032` only creates `core_returns` when receiving a PO linked to `po.ro_id && line.ro_line_item_id` — stocked/inventory parts (`ACD-48AGM`, `default_core_cents = 2200`) or non-PO RO `PART` lines with `core_cost_cents > 0` / `core_price_cents > 0` never create `core_returns` rows at invoice finalization (`invoices-exports.ts:215–221`). (2) `core_returns` lacks `return_due_at`, `rma_number`, `vendor_credited_cents`, and computed expiration buckets (`OVERDUE`, `EXPIRING_7D`, `OPEN`, `CREDITED`). (3) `GET /v1/core-returns` has no filter by alert state, vendor, or overdue window, and no vendor credit reconciliation summary. |
| **2. Defective Parts RMAs & Labor Claims** | `packages/db/migrations/0001_initial_schema.sql:640–658` defines `warranty_rma_claims` (`claim_type IN ('PART_WARRANTY', 'DEFECTIVE_RMA', 'UNUSED_RETURN')`, `part_credit_cents`, `labor_claim_cents`, `status IN ('OPEN', 'RMA_ISSUED', 'SHIPPED', 'CREDITED', 'DENIED')`). `packages/db/migrations/0002_rls_and_triggers.sql:148` enables `FORCE RLS` on `warranty_rma_claims`. `apps/api/src/routes/parts.ts:954–970` inserts a row only during `DAMAGED_RMA` PO receive. `packages/contracts/src/entities.ts:695–711` defines `WarrantyRmaClaimSchema`. | **Gaps:** (1) **Zero** API endpoints exist to list, create, update, ship, or reconcile `warranty_rma_claims`, and **zero** UI exists in `apps/web/src/app/(counter)/counter/parts/page.tsx`. (2) `claim_type` lacks `DEFECTIVE_RETURN`, `WARRANTY_LABOR_CLAIM`, `WRONG_PART`, `DAMAGED_IN_TRANSIT`. (3) `status` uses `'RMA_ISSUED'` instead of `'CREDIT_PENDING'` (`OPEN \| SHIPPED \| CREDIT_PENDING \| CREDITED \| DENIED`). (4) Missing `parts_claim_cents`, `credited_cents`, `vendor_credit_memo_no`, `part_sku`, `description`, `qty`, `ro_line_item_id`, `shipped_at`, `credited_at`, and `denied_reason`. |
| **3. Extended Warranty Split Billing** | `packages/db/migrations/0001_initial_schema.sql:713–736` defines `payments` with `tender_type IN ('CARD', 'CASH', 'CHECK', 'ACH', 'WARRANTY_ESC', 'FLEET_ON_ACCOUNT')` and `provider IN ('STRIPE', 'SQUARE', 'HELCIM', 'MANUAL_TERMINAL', 'CASH', 'CHECK', 'ACH', 'FLEET_AR')`. `packages/finance/src/ledger.ts:37+` implements `calculateInvoiceBalance()` summing multiple settled `payments` against `grand_total_cents`. `apps/api/src/routes/invoices-exports.ts:409–591` records single payments per request. `apps/web/src/app/(counter)/counter/customers/[id]/statement/page.tsx:99` maps `WARRANTY_ESC` to `'MANUAL_TERMINAL'`. | **Gaps:** (1) **Zero** schema or API support for extended warranty / service contract claims (`provider_name`, `contract_number`, `claim_number`, `adjuster_name`, `adjuster_phone`, `auth_code`, `deductible_cents`, `authorized_labor_rate_cents`, `authorized_parts_cents`, `authorized_labor_cents`, `authorized_tax_cents`, `authorized_total_cents`, `customer_responsibility_cents`, payout status). (2) No atomic split-payment checkout (`POST /v1/invoices/:id/split-payment` or warranty-aware settlement) enforcing `warrantyPayableCents + customerPayableCents === grandTotalCents` with `BigInt`. (3) No `'WARRANTY_ADMINISTRATOR'` / `'WARRANTY'` provider distinction on `payments` and no QBO Warranty Escrow COA mapping. |
| **4. Sublet Work Orders** | `packages/db/migrations/0001_initial_schema.sql:202, 550, 575, 673` supports `line_type = 'SUBLET'`, `tax_category = 'SUBLET'`, and `invoices.sublet_subtotal_cents`. `apps/api/src/financial-service.ts:445–446, 539–541, 581, 611` includes `SUBLET` lines in `sublet_subtotal_cents`, `totalCostCents`, and `totalGpBps`. `apps/api/src/qbo-service.ts:422–424, 1050` maps `SUBLET` lines to `subletSalesAccount`. `apps/web/src/components/counter/RoLineItemGrid.tsx:858` allows manual `SUBLET` line entry. | **Gaps:** (1) **Zero** `sublet_work_orders` table or sublet PO workflow for towing, alignment, glass, machine shop, body, or mobile ADAS/diagnostic sublets. (2) No tracking of `vendor_cost_cents` vs `customer_price_cents`, vendor invoice #, pickup/drop-off status, or GP% floor guardrails. (3) No automated RO sync linking a sublet work order directly to a `SUBLET` `line_item` (preserving `is_locked_by_auth` / BAR ceiling checks). (4) `buildQboBillPayload` (`qbo-service.ts:1168–1208`) does not sync sublet vendor bills to a dedicated Sublet COGS/Expense account. |
| **5. QBO Accounting & Exports** | `packages/db/migrations/0015_qbo_oauth_and_coa_mapping.sql` & `packages/contracts/src/v115.ts:112–123` define `QboCoaMappingSchema` (`partsSalesAccount`, `laborSalesAccount`, `subletSalesAccount`, `feesAccount`, `salesTaxPayableAccount`, `coreLiabilityAccount`, `discountsAccount`, `clearingBankAccount`). `invoices-exports.ts:627–822` exports `accounting.csv` and `accounting.iif`. | **Gaps:** (1) `buildQboPaymentPayload` (`qbo-service.ts:1133–1166`) sends `WARRANTY_ESC` payments to `clearingBankAccount` instead of a dedicated `warrantyEscrowAccount` (Asset / Warranty Receivable). (2) `QboCoaMappingSchema` lacks `warrantyEscrowAccount`, `subletCostAccount`, `partsCostAccount`, and `vendorCreditsClearingAccount`. (3) No QBO `JournalEntry` / `VendorCredit` generator for core credit reconciliation, warranty labor claims, or warranty escrow clearing. |
| **6. Seed Data (`seedTwoShops`)** | `packages/db/src/seed.ts:52–668` defines `seedTwoShops()`. Shop A (*Genuine Motors*, CA Novato) has `4` vendors (`ACDelco / Bay Area GM Parts`, `NAPA Auto Parts — Novato`, `O'Reilly First Call — Novato`, `Worldpac Bay Area`), `100` ROs (`#1001–#1100`), `Elena Vance` (`19 Honda Accord`), `novatoRoster` on `#1002–#1015`, `North Bay Fleet & Contracting` (`RO #1101`, `#1102`), and `ACD-48AGM` (`default_core_cents = 2200`). | **Gap & Rule:** Shop A currently has **0** `core_returns`, **0** `warranty_rma_claims`, **0** `SUBLET` lines, and **0** extended warranty split-billed ROs. All V1.21 demo fixtures MUST be added via an idempotent helper (e.g., `seedV121OperationsDemo()`) invoked after `seedTwoShops()`, leaving `seedTwoShops()` with **0 diff lines**. |

---

## 1. Auto Repair Shop Operational Workflows

### 1.1 Parts Core Returns & Vendor Credit Reconciliation

In an independent repair shop, core deposits flow along two independent tracks that do not move at the same speed:
- **Track A (Customer Core Ledger):** The customer is charged `customer_core_cents` (+ tax when `tax_jurisdiction_profiles.core_taxable = true`) at RO estimate/invoice time unless the customer brought an exchange core up front (`OLD_CORE_RETURNED` / `EXEMPT_WAIVED`). When the old unit comes off the lift or is returned later, the shop issues a `credit_memos` row (`uq_credit_memos_core_return` at `0001_initial_schema.sql:710`), refunding `customer_core_tax_cents` **if and only if** `tax_jurisdiction_profiles.refund_tax_on_core_return = true` (`packages/finance/src/cores.ts:98–101`).
- **Track B (Vendor Core Ledger):** The vendor billed `vendor_core_cents` (`po_lines.core_cost_cents`) on the supplier invoice. Parts managers bin dirty cores (`IN_CORE_BIN`), hand them to the hotshot/route driver (`AWAITING_PICKUP` -> `SHIPPED_TO_VENDOR`) with a signed pickup slip + RMA #, and reconcile the monthly vendor statement by matching **RMA #** and **Vendor Credit Memo #** before the vendor's return window expires (typically **30, 45, or 60 days**; after expiry, vendors reject cores and the shop absorbs a 100% margin loss).

**Required V1.21 Enhancements:**
1. **Dual-Trigger Automatic `core_returns` Creation:**
   - **Trigger 1 (Existing PO Receipt):** `apps/api/src/routes/parts.ts:1031–1084` already expands `1..qty` `core_returns` rows on `POST /v1/purchase-orders/:id/receive` when `po.ro_id && line.ro_line_item_id`. Extend it to also compute `return_due_at = received_at + vendor.core_return_window_days` (default `30` days if null).
   - **Trigger 2 (Missing — Stock/Direct RO Invoicing):** During `POST /v1/invoices/:id/finalize` (`invoices-exports.ts:215–221`) — and optionally when attaching a stocked `inventory_item` with `default_core_cents > 0` or adding a `PART` line with `core_cost_cents > 0` or `core_price_cents > 0` to an authorized RO — expand `1..qty` `core_returns` rows via `expandCoreUnitsForLine()` (`ON CONFLICT (ro_line_item_id, unit_index) DO NOTHING`) using `line.vendor_id ?? inventory_item.preferred_vendor_id`. This guarantees battery/alternator/caliper stock items like `ACD-48AGM` (`default_core_cents = 2200`) never bypass core tracking.
2. **Return Window Expiration Alerts (`OVERDUE`, `EXPIRING_7D`, `OPEN`, `CREDITED`):**
   - Store `return_due_at TIMESTAMPTZ` on `core_returns` (computed from `COALESCE(received_at, created_at) + (vendor_window_days || ' days')::interval`, default `30` days; configurable on `vendors.core_return_window_days INTEGER NOT NULL DEFAULT 30`).
   - Deterministic alert classification helper in `@openmechanic/finance` (computed against `now` in UTC):
     - **`CREDITED`**: `vendor_status = 'VENDOR_CREDITED'` (or `FORFEITED` shown separately as closed/written-off).
     - **`OVERDUE`**: `vendor_status NOT IN ('VENDOR_CREDITED', 'FORFEITED')` AND `return_due_at IS NOT NULL AND return_due_at < now`.
     - **`EXPIRING_7D`**: not `CREDITED`/`OVERDUE` AND `return_due_at IS NOT NULL AND return_due_at <= now + 7 days`.
     - **`OPEN`**: all other active uncredited cores.
3. **RMA # + Vendor Credit Memo # Matching & Partial Credit Variance:**
   - Add `rma_number TEXT`, `vendor_credited_cents BIGINT NOT NULL DEFAULT 0 CHECK (vendor_credited_cents >= 0)`, `credit_memo_date DATE`, and `reconciliation_notes TEXT` to `core_returns`.
   - When marking `VENDOR_CREDITED` (or posting a batch vendor credit reconciliation), require `vendor_credit_memo_no` (non-empty) and record `vendor_credited_cents` (defaulting to `vendor_core_cents`). Expose `variance_cents = vendor_core_cents - vendor_credited_cents` so bookkeepers immediately spot short-credits (e.g., cracked housing deduction).
4. **Core Tax Refund Awareness (`refund_tax_on_core_return`):**
   - Preserve `calculateCoreReturnCredit()` (`packages/finance/src/cores.ts:67–111`), which reads `pricingCtx.taxProfile.refundTaxOnCoreReturn`:
     - In states where core charges are taxed and refunded on return (e.g., Shop A `Novato CA`, `core_taxable = true`, `refund_tax_on_core_return = true`), customer credit memos refund `customer_core_cents + customer_core_tax_cents`.
     - In jurisdictions where `refund_tax_on_core_return = false`, `taxCents = 0n` and only `customer_core_cents` is credited.
   - Surface a read-only tax-policy banner in the Core Returns tab explaining whether core tax is refunded per the active `tax_jurisdiction_profiles` row.

---

### 1.2 Defective Parts RMAs & Labor Reimbursement Claims

When a newly delivered part is wrong or damaged, or a previously installed part fails within its supplier warranty period, the shop manages both **parts replacement credit** and **technician labor reimbursement** (e.g., NAPA / ACDelco / Worldpac labor claims at contracted claim rates):

1. **Canonical Claim Types (`warranty_rma_claims.claim_type`):**
   - Target V1.21 types:
     - `DEFECTIVE_RETURN` — Part failed prematurely or defective out of box (replacement + parts credit).
     - `WARRANTY_LABOR_CLAIM` — Supplier parts-and-labor warranty claim requesting labor reimbursement (`labor_claim_cents > 0`) alongside parts credit.
     - `WRONG_PART` — Vendor picked/shipped incorrect fitment SKU.
     - `DAMAGED_IN_TRANSIT` — Carrier/hotshot damage identified at PO receiving (`parts.ts:934–970`).
   - *Backward Compatibility:* Existing `0001_initial_schema.sql:647` allows `'PART_WARRANTY' | 'DEFECTIVE_RMA' | 'UNUSED_RETURN'`. The V1.21 migration should keep or gracefully normalize legacy values in `CHECK (claim_type IN ('DEFECTIVE_RETURN', 'WARRANTY_LABOR_CLAIM', 'WRONG_PART', 'DAMAGED_IN_TRANSIT', 'PART_WARRANTY', 'DEFECTIVE_RMA', 'UNUSED_RETURN'))` (or migrate existing rows cleanly) and update `parts.ts:958` to emit `'DAMAGED_IN_TRANSIT'` / `'DEFECTIVE_RETURN'` per `rma_reason`.
2. **Status Lifecycle (`OPEN | SHIPPED | CREDIT_PENDING | CREDITED | DENIED`):**
   - Enforce transitions in `@openmechanic/finance/src/state-machines.ts`:
     - `OPEN` -> `['SHIPPED', 'CREDIT_PENDING', 'DENIED']` (allow `OPEN -> CREDIT_PENDING` for labor-only claims or instant credit memos where no physical part ships back, and `OPEN -> SHIPPED` when defective part is picked up/shipped).
     - `SHIPPED` -> `['CREDIT_PENDING', 'CREDITED', 'DENIED']`
     - `CREDIT_PENDING` -> `['CREDITED', 'DENIED']`
     - `CREDITED` -> `[]` (terminal; `credited_at` + `vendor_credit_memo_no` required)
     - `DENIED` -> `['OPEN']` (re-open on appeal/resubmission with updated docs, or terminal if `denied_reason` stands)
   - *Migration Note:* Existing `0001_initial_schema.sql:654` has `'RMA_ISSUED'` instead of `'CREDIT_PENDING'`; migrate any `'RMA_ISSUED'` rows to `'CREDIT_PENDING'` before updating the `CHECK` constraint (or include `'CREDIT_PENDING'` in the new enum and update `parts.ts:958`).
3. **Claim Financial Tracking (`BigInt` Cents):**
   - Track `parts_claim_cents BIGINT` (keep `part_credit_cents` synced or migrated cleanly so `WarrantyRmaClaimSchema` consumers do not break), `labor_claim_cents BIGINT`, `total_claim_cents = parts_claim_cents + labor_claim_cents`, and `credited_cents BIGINT NOT NULL DEFAULT 0`.
   - Compute `variance_cents = (parts_claim_cents + labor_claim_cents) - credited_cents` for `CREDITED` / `CREDIT_PENDING` claims.
   - Link `original_ro_id` (required), `original_po_line_id` (optional), `ro_line_item_id` (optional), `replacement_ro_id` (optional comeback RO), `vendor_id` (required), `part_sku`, `description`, `qty NUMERIC(10,4)`, `install_date`, `install_odometer`, `failure_odometer`, `rma_number`, `vendor_credit_memo_no`, `tracking_number`, `shipped_at`, `credited_at`, and `denied_reason`.

---

### 1.3 Extended Warranty / Service Contract Split Billing

When a vehicle is covered by an aftermarket extended warranty or vehicle service contract (VSC — e.g., Fidelity Warranty Services, Endurance, CarShield, Assurant, Ally, SilverRock), the invoice total is **split between two payers**:
1. The **Warranty Administrator** pays the authorized portion (usually via virtual corporate credit card, ACH, or check after claim submission — recorded as `tender_type = 'WARRANTY_ESC'`).
2. The **Customer** pays their deductible, diagnostic/teardown differential, labor rate overage (e.g., shop rate `$185/hr` vs warranty cap `$145/hr`), non-covered shop supplies/fluids, and taxes on the customer portion.

**Tracked Service Contract Claim Model (`warranty_claims`):**
- Linked to `shop_id`, `ro_id` (and optionally `invoice_id`), `customer_id`, `vehicle_id`.
- Administrator & Contract Metadata:
  - `provider_name TEXT NOT NULL` (e.g., `'Fidelity Warranty Services'`)
  - `provider_phone TEXT`, `contract_number TEXT NOT NULL`, `claim_number TEXT NOT NULL`
  - `adjuster_name TEXT`, `adjuster_email TEXT`, `authorization_code TEXT`
  - `payout_method TEXT NOT NULL DEFAULT 'VIRTUAL_CARD' CHECK (payout_method IN ('VIRTUAL_CARD', 'ACH', 'CHECK', 'PORTAL_ESCROW'))`
  - `status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'AUTHORIZED', 'BILLED', 'SETTLED', 'DENIED'))`
- Authorized Coverage Breakdown (`BIGINT` cents):
  - `deductible_cents BIGINT NOT NULL DEFAULT 0 CHECK (deductible_cents >= 0)`
  - `authorized_labor_rate_cents BIGINT NOT NULL DEFAULT 0 CHECK (authorized_labor_rate_cents >= 0)`
  - `authorized_hours NUMERIC(8,2) NOT NULL DEFAULT 0.00`
  - `authorized_parts_cents BIGINT NOT NULL DEFAULT 0 CHECK (authorized_parts_cents >= 0)`
  - `authorized_labor_cents BIGINT NOT NULL DEFAULT 0 CHECK (authorized_labor_cents >= 0)`
  - `authorized_sublet_cents BIGINT NOT NULL DEFAULT 0 CHECK (authorized_sublet_cents >= 0)`
  - `authorized_tax_cents BIGINT NOT NULL DEFAULT 0 CHECK (authorized_tax_cents >= 0)`
  - `authorized_total_cents BIGINT NOT NULL DEFAULT 0 CHECK (authorized_total_cents >= 0)` (gross approved amount or net after deductible — explicitly define `warranty_payable_cents`!)
  - `warranty_payable_cents BIGINT NOT NULL DEFAULT 0 CHECK (warranty_payable_cents >= 0)`
  - `customer_responsibility_cents BIGINT NOT NULL DEFAULT 0 CHECK (customer_responsibility_cents >= 0)`

**Strict `BigInt` Split-Billing Invariant:**
In `@openmechanic/finance`, define `calculateWarrantySplitTotals(input)` using `BigInt` exclusively:
- Given `grandTotalCents` (from `computeRoFinancialSummary` / `invoices.grand_total_cents`), `authorizedGrossCents` (`authorized_parts_cents + authorized_labor_cents + authorized_sublet_cents + authorized_tax_cents`, or explicit `authorized_total_cents`), and `deductibleCents`:
  - `rawWarrantyPayableCents = authorizedGrossCents > deductibleCents ? authorizedGrossCents - deductibleCents : 0n` (when deductible is subtracted from authorized total; or support `deductible_mode IN ('DEDUCTED_FROM_AUTHORIZED', 'INCLUDED_IN_CUSTOMER_PORTION')` with explicit deterministic math).
  - Clamp/validate `warrantyPayableCents <= grandTotalCents` (reject `422 WARRANTY_EXCEEDS_INVOICE_TOTAL` if `warrantyPayableCents > grandTotalCents`).
  - `customerPayableCents = grandTotalCents - warrantyPayableCents`
  - **Hard Invariant Assertion:** `assert(warrantyPayableCents + customerPayableCents === grandTotalCents)` and `warrantyPayableCents >= 0n` and `customerPayableCents >= 0n`.

**Posting Split Payments cleanly onto Finalized Invoices:**
1. Extend `payments.provider` CHECK (`0001_initial_schema.sql:721`) to add `'WARRANTY_ADMIN'` (while preserving all 8 existing providers: `'STRIPE'`, `'SQUARE'`, `'HELCIM'`, `'MANUAL_TERMINAL'`, `'CASH'`, `'CHECK'`, `'ACH'`, `'FLEET_AR'`), and optionally add `warranty_claim_id UUID REFERENCES warranty_claims(id) ON DELETE SET NULL` to `payments`.
2. Add an atomic split-payment endpoint `POST /v1/invoices/:id/split-payment` (with `idempotency_keys.scope = 'PAYMENT'` or `'WARRANTY_SPLIT_PAY'`):
   - Locks `invoices FOR UPDATE`, verifies `inv.status !== 'VOIDED'`, loads `balance_due_cents`.
   - Accepts `warranty_claim_id` (optional or required when posting `WARRANTY_ESC`) and an array of `tenders` (e.g., `[{ tender_type: 'WARRANTY_ESC', provider: 'WARRANTY_ADMIN', amount_cents: warrantyPayableCents, auth_code: claim.authorization_code }, { tender_type: 'CARD' | 'CASH' | 'CHECK' | 'ACH', provider: ..., amount_cents: customerPayableCents }]`).
   - Validates `sum(tenders.amount_cents) <= currentBalanceDueCents` (and for full split checkout, `warrantyCents + customerCents === currentBalanceDueCents` with `BigInt`).
   - Inserts each tender into `payments` inside the **single `runTenantTx`**, recalculates `calculateInvoiceBalance()`, updates `invoices` (`amount_paid_cents`, `balance_due_cents`, `status`), and transitions `repair_orders.lane_status` `INVOICED -> CLOSED` only when `bal.derivedStatus === 'PAID'` (so if the warranty portion is still `PENDING` / unpaid escrow and customer only paid their deductible, invoice becomes `PARTIALLY_PAID`; if `WARRANTY_ESC` is recorded as settled receivable or virtual card at pickup, invoice becomes `PAID` and RO transitions to `CLOSED`).
   - *Note on `WARRANTY_ESC` settlement status:* Support recording `WARRANTY_ESC` either as `SETTLED` (when virtual card/check/authorized escrow is applied to close the RO counter ticket while QBO tracks it in Warranty Escrow Receivable until bank clearing) OR tracking payout reconciliation (`escrow_status: 'PENDING_PAYOUT' | 'SETTLED'`) on `warranty_claims` without leaving the customer counter RO stuck in `INVOICED`.

---

### 1.4 Sublet Work Orders

Independent shops routinely farm out specialized operations — **Towing / Roadside**, **4-Wheel Alignment**, **Windshield / Auto Glass**, **Machine Shop / Cylinder Head**, **Body / Paint**, and **Mobile ADAS Calibration / Dealer Programming** — to outside specialty vendors.

**Sublet Work Order Lifecycle & Data Model (`sublet_work_orders`):**
- **Categories:** `TOWING | ALIGNMENT | GLASS | MACHINE_SHOP | BODY_PAINT | DIAGNOSTIC_ADAS | OTHER`
- **Status Lifecycle:** `DRAFT -> DISPATCHED -> AT_VENDOR -> COMPLETED -> BILLED` (plus `-> CANCELLED` from `DRAFT | DISPATCHED | AT_VENDOR`).
- **Key Columns:**
  - `id`, `shop_id`, `sublet_number TEXT` (`UNIQUE (shop_id, sublet_number)`, e.g. `SUB-1001`)
  - `ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE RESTRICT`
  - `job_id UUID REFERENCES jobs(id) ON DELETE SET NULL`
  - `ro_line_item_id UUID REFERENCES line_items(id) ON DELETE SET NULL`
  - `vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT`
  - `category TEXT NOT NULL`
  - `description TEXT NOT NULL`
  - `vendor_po_number TEXT`, `vendor_invoice_no TEXT`
  - `vendor_cost_cents BIGINT NOT NULL DEFAULT 0 CHECK (vendor_cost_cents >= 0)`
  - `customer_price_cents BIGINT NOT NULL DEFAULT 0 CHECK (customer_price_cents >= 0)`
  - `gp_bps INTEGER` (persisted or derived via `BigInt`: `customer_price_cents > 0 ? Number(mulDivHalfUp(customer_price_cents - vendor_cost_cents, 10000n, customer_price_cents)) : 0`)
  - `min_gp_guardrail_bps INTEGER NOT NULL DEFAULT 2000` (20.00% default shop sublet margin guardrail; configurable per shop/override with manager reason)
  - `is_taxable BOOLEAN`, `dispatched_at`, `completed_at`, `billed_at`, `notes`, `version`, `created_by_user_id`, `created_at`, `updated_at`.

**GP% Guardrails & RO `SUBLET` Line Synchronization:**
1. **`BigInt` GP% Guardrail:**
   - Compute `gpBps = customerPriceCents > 0n ? mulDivHalfUp(customerPriceCents - vendorCostCents, 10_000n, customerPriceCents) : (vendorCostCents > 0n ? -10_000n : 0n)`.
   - If `customerPriceCents < vendorCostCents` (negative margin), block unless explicit `allow_below_cost_override: true` + `override_reason` (or `OWNER`/`MANAGER` role).
   - If `gpBps < minGpGuardrailBps` (e.g., `< 2000` bps = `20.0%`), return a structured `gp_warning` (`below_guardrail: true`, `gp_percent`, `suggested_min_price_cents = mulDivHalfUp(vendorCostCents, 10_000n, 10_000n - BigInt(minGpGuardrailBps))`) and require acknowledgment (`acknowledge_low_gp: true`) before syncing/billing.
2. **Clean RO `SUBLET` Line Sync (`POST /v1/sublets/:id/sync-ro-line` or automatic on upsert when `job_id` is set):**
   - Look up `line_items` by `ro_line_item_id` (or insert a new `line_type = 'SUBLET'`, `tax_category = 'SUBLET'` row into `jobs` / `line_items` using `pricingCtx.taxProfile.subletTaxable`).
   - Write `unit_cost_cents = vendor_cost_cents`, `unit_price_cents = customer_price_cents`, `line_subtotal_cents = customer_price_cents`, `vendor_id = sublet.vendor_id`, `qty = 1.0000`.
   - **Authorization & Ceiling Safety:** If the linked `line_item` has `is_locked_by_auth = true` (already authorized in an active `ro_revisions` snapshot), **do not silently mutate** the locked price if `customer_price_cents` increased — reject with `409 SUBLET_LINE_LOCKED_REQUIRES_SUPPLEMENT` unless the advisor updates the cost-only field (`unit_cost_cents`) or creates a supplement revision! This preserves BAR/NY/FL statutory authorization integrity.

---

### 1.5 QBO Accounting & COA Mapping Integration

Inspecting `apps/api/src/qbo-service.ts` and `packages/contracts/src/v115.ts:112–123`:
- **Existing COA Mapping (`QboCoaMappingSchema`):** Already maps `SUBLET` -> `subletSalesAccount` (`qbo-service.ts:1050`) and `CORE_DEPOSIT` -> `coreLiabilityAccount` (`qbo-service.ts:1052`).
- **Required V1.21 COA Mapping Extensions (`QboCoaMappingSchema` backward-compatible optional nullable keys):**
  - `warrantyEscrowAccount`: Other Current Asset / Accounts Receivable (e.g., `"Warranty Claims Receivable / Escrow"`). When `buildQboPaymentPayload` (`qbo-service.ts:1133–1166`) processes a payment with `tender_type === 'WARRANTY_ESC'`, route `DepositToAccountRef` to `warrantyEscrowAccount` instead of `clearingBankAccount` (`Undeposited Funds`).
  - `subletCostAccount`: Cost of Goods Sold / Expense (e.g., `"Sublet Expense / COGS"`). When syncing a `sublet_work_orders` vendor bill to QBO (`buildQboBillPayload`), debit `subletCostAccount` for `vendor_cost_cents` instead of `partsSalesAccount`.
  - `partsCostAccount`: Cost of Goods Sold / Inventory Asset (optional split from `partsSalesAccount` so PO Bills don't hit an Income account).
  - `vendorCreditsClearingAccount`: Expense / COGS offset or Vendor Credit clearing account for `core_returns` (`VENDOR_CREDITED`) and `warranty_rma_claims` (`CREDITED`), enabling clean QBO `VendorCredit` / `JournalEntry` export (`accounting.iif` / `accounting.csv` / QBO sync).

---

## 2. PostgreSQL 17 Security, `BigInt` Discipline & Anti-Regression Rules

### 2.1 Mandatory PostgreSQL 17 RLS & Role Grants

All new tables introduced in V1.21 (e.g., `warranty_claims`, `sublet_work_orders`, and any core/RMA audit tables) MUST replicate the exact security pattern verified in `packages/db/migrations/0015_qbo_oauth_and_coa_mapping.sql:51–68` and `0020_fleet_portal_and_pm.sql:199–259`:

```sql
ALTER TABLE public.<new_table> ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.<new_table> FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.<new_table>
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

REVOKE ALL ON public.<new_table> FROM PUBLIC;
REVOKE ALL ON public.<new_table> FROM om_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.<new_table> TO om_app;
```

- **Existing Tables Verified:** `core_returns` and `warranty_rma_claims` already have `ENABLE + FORCE ROW LEVEL SECURITY` (`0002_rls_and_triggers.sql:147–148`), `tenant_isolation` policy `FOR ALL TO om_app`, and zero `om_portal` table grants (`0002_rls_and_triggers.sql:51`).
- **Portal Isolation:** Neither `om_portal` nor `/approve/[token]` / `/fleet/[token]` may expose `core_cost_cents`, `vendor_cost_cents`, `vendor_id`, `gp_bps`, or internal RMA/sublet vendor details (`toPortalApprovalDTO` / `toFleetPortalDTO`).
- **Indexes:** Every new table and query path must have a composite index starting with `shop_id` (e.g., `(shop_id, vendor_status, return_due_at)`, `(shop_id, status, created_at DESC)`, `(shop_id, ro_id)`) to maintain `< 15 ms` query performance.
- **`idempotency_keys.scope` CHECK Preservation:** If V1.21 adds any new `idempotency_keys.scope` value (such as `'WARRANTY_SPLIT_PAY'` or `'SUBLET_PO'`), the migration MUST preserve **all 11 existing scopes** from `0020_fleet_portal_and_pm.sql:180–194`:
  `('PO_SUBMIT', 'MARKETPLACE_ORDER', 'PAYMENT', 'PORTAL_AUTH', 'BATCH_PAYMENT', 'CAMPAIGN_SEND', 'PROMO_REDEEM', 'WHOLESALER_CART_IMPORT', 'QBO_SYNC', 'TERMINAL_COLLECT', 'FLEET_PORTAL_AUTH')`.

### 2.2 `BigInt` Integer Cents Discipline

- All monetary columns in Postgres migrations MUST use `BIGINT`, mapped via `bigint('...', { mode: 'bigint' })` in `packages/db/src/schema.ts`.
- All arithmetic in `packages/finance` and `apps/api` — core return tax refunds (`calculateCoreReturnCredit`), RMA claim variances (`partsClaimCents + laborClaimCents - creditedCents`), warranty split billing (`warrantyPayableCents + customerPayableCents === grandTotalCents`), and sublet GP% (`mulDivHalfUp`) — MUST execute in `BigInt`.
- Convert to JSON-safe integer numbers via `toSafeNumber()` only at the Fastify response serialization boundary.

### 2.3 Zero `seedTwoShops()` Modifications & `DEBRAND_CLEAN`

1. **Zero `seedTwoShops()` Changes (`0` diff lines):**
   - `seedTwoShops()` (`packages/db/src/seed.ts:52–668`) MUST remain **100% untouched** (`git diff` across lines 52–668 = `0` lines). Existing RLS penetration tests (`tests/rls/rls-penetration.test.ts`) assert exact row counts immediately after `seedTwoShops()`.
   - Add V1.21 demo fixtures (Shop A overdue/expiring/credited core returns, defective & labor RMA claims, an extended warranty split-billed RO/invoice, and sublet work orders for alignment/towing/glass) inside a new idempotent helper `seedV121OperationsDemo(poolOrClient, seed)` invoked after `seedTwoShops()` (matching `seedV120FleetDemo` at `packages/db/src/seed.ts:3870–4251`), using existing Shop A entities:
     - **Shop A:** *Genuine Motors* (`CA_BAR`, `refund_tax_on_core_return = true`, `9.25%` tax)
     - **Shop A Vendors:** *ACDelco / Bay Area GM Parts*, *NAPA Auto Parts — Novato*, *O'Reilly First Call — Novato*, *Worldpac Bay Area* (plus optional Shop A sublet vendor(s) like *Marin Alignment & Frame* or *North Bay Towing* seeded idempotently outside `seedTwoShops()`).
     - **Shop A Customers/Vehicles/ROs:** `Elena Vance` (`2019 Honda Accord EX-L`), `novatoRoster` (`ROs #1002–#1015`), and *North Bay Fleet & Contracting* (`2022 Chevrolet Silverado 2500HD`, `2023 Ford Transit 350 HD`).
2. **`DEBRAND_CLEAN`:**
   - All V1.21 migrations, contracts, routes, UI components, seed helpers, tests, and documentation MUST contain **0 matches** for legacy competitor/demo brand strings.
