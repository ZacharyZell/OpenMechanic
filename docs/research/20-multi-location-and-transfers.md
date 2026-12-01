# OpenMechanic V1.23 Research: Multi-Location Owner Rollup Dashboard & Inter-Shop Parts Transfers (Z68)

**Owner:** `v123-researcher`  
**Target Artifact:** `docs/research/20-multi-location-and-transfers.md`  
**Audience:** `@v123-architect`, `@critic-gate`, `@coordinator`, and V1.23 Engineering Swarm  
**Scope:** Verified codebase audit and technical specification for V1.23 (`Z68`):
1. **Multi-Location Security Architecture & Cross-Org Isolation:** Organization-scoped role verification (`OWNER | MANAGER | BOOKKEEPER | PARTS_MANAGER`), strict cross-organization isolation against Shop B (`orgBId`), tradeoffs and hardened implementation of `SECURITY DEFINER` PostgreSQL RPCs vs shop-level `om_app` `FORCE ROW LEVEL SECURITY`, and 100% stockroom conservation across inter-shop `SHIP`, `RECEIVE`, and `IN_TRANSIT` cancellation.
2. **Exact `BigInt` Multi-Location KPI Formulas:** ARO (`paid+invoiced revenue / closed+invoiced ROs`), consolidated GP%, Effective Labor Rate (`laborRevenueCents / billedHoursMicro`), technician efficiency (`flaggedHoursMicro / clockedHoursMicro`), open Net-30 + Fleet AR, and active bay count.
3. **Anti-Regression & Seed Invariants:** `0` diff lines in `seedTwoShops()`, standalone idempotent `seedV123MultiShopDemo()` creating Shop A2 strictly inside Shop A's `organization_id` after `seedV122KioskLoanerDemo()`, and `DEBRAND_CLEAN`.

---

## Executive Summary & Verified Codebase Baseline

| Subsystem | Verified Baseline in Repo | V1.23 Gaps & Design Targets |
| :--- | :--- | :--- |
| **1. Multi-Tenant & Multi-Shop IAM** | `packages/db/migrations/0001_initial_schema.sql:58–130` defines `organizations`, `shops` (`organization_id`), `roles` (`OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `TECH`, `BOOKKEEPER`), `users` (`organization_id`, `shop_id`), and `user_shop_roles` (`shop_id`, `user_id`, `role_id`). `0002_rls_and_triggers.sql:59–172, 225–252` enforces `ENABLE + FORCE ROW LEVEL SECURITY` on all tenant tables for `om_app` (`NOBYPASSRLS`) and provides `public.list_user_shops(p_user_id)` (`SECURITY DEFINER`, `SET search_path = pg_catalog, public`). | **Critical Finding in `seedTwoShops()` (`packages/db/src/seed.ts:154–181`):** `multiShopOwner` (`owner@multishop.local`, `users.organization_id = orgA`) holds `OWNER` roles in **both** `shopA` (`orgA`) AND `shopB` (`orgB`)! Therefore, org-wide rollups and inter-shop transfers MUST filter strictly by `s.organization_id = session.organizationId` in addition to `user_shop_roles`, never assuming `user_shop_roles` implies same-organization membership. |
| **2. Single-Shop Tx & Existing `/v1/reports/org-rollup`** | `packages/db/src/client.ts:24–58` (`withTenantTx`) and `apps/api/src/db.ts:24–31` (`runTenantTx`) bind a single `app.current_shop_id` per PostgreSQL transaction. `apps/api/src/routes/auth.ts:60–185` switches active shop via `POST /v1/auth/switch-shop` and sets `session.organizationId` from the selected shop. `apps/api/src/routes/reports.ts:811–1004` implements a basic `GET /v1/reports/org-rollup`. | **Gaps in Existing `org-rollup`:** (1) Restricts to `OWNER` only (blocks `MANAGER`, `BOOKKEEPER`, `PARTS_MANAGER`); (2) executes N+1 sequential `runTenantTx` round-trips per shop; (3) omits consolidated GP%, Effective Labor Rate, Technician Efficiency, and Fleet/Net-30 AR breakdown; (4) uses JS float `.toFixed(1)` for `bay_utilization_pct` (`reports.ts:931, 984`); (5) lacks CSV export. |
| **3. Stockroom & Movement Ledger** | **Physical Schema Note:** Domain specs often refer to `stock_items` / `stock_movements` (`qty_on_hand_micro`, `qty_reserved_micro`, `avg_cost_cents`); in this repo, the canonical PostgreSQL tables are **`public.inventory_items`** (`0001:303–320`, `0013:8–29`: `qty_on_hand NUMERIC(10,4)`, `qty_reserved NUMERIC(10,4)`, `avg_cost_cents BIGINT`) and **`public.inventory_movements`** (`0013:126–160, 269–283`: append-only ledger with `REVOKE UPDATE, DELETE FROM om_app`). `apps/api/src/inventory-service.ts` + `packages/finance/src/inventory.ts` perform all math in `BigInt` micro-units (`QTY_MICRO_SCALE = 10_000n`) via `qtyToMicro()`, `microToNumeric4()`, `lockInventoryItemsSorted()`, and `calculateWeightedMovingAverageCostCents()`. | **Gaps:** (1) **Zero** `inter_shop_transfers` or `inter_shop_transfer_lines` tables exist; (2) `inventory_movements.movement_type` CHECK (`0013:133–143`) and `InventoryMovementTypeValues` (`packages/contracts/src/enums.ts:597–607`) only support single-shop types (`OPENING_BALANCE`, `RECEIVE_PO`, `RO_RESERVE`, `RO_RELEASE`, `RO_CONSUME`, `CYCLE_COUNT`, `ADJUSTMENT`) and must be extended cleanly with transfer types; (3) single-shop RLS on `inventory_items` blocks cross-shop reads unless routed via an authorized org-scoped source-stock lookup / `SECURITY DEFINER` helper. |
| **4. Seed Isolation (`seedTwoShops`)** | `packages/db/src/seed.ts:52–668` seeds `orgA` (`shopA`) and `orgB` (`shopB`). `tests/rls/rls-penetration.test.ts:71–147` asserts exact Shop A/Shop B counts (`1` customer, `100` ROs in Shop A; `1` customer, `1` RO in Shop B; exact user email lists). `packages/db/src/seed.ts:3117` calls `seedV122KioskLoanerDemo(pool, seed)` at the end of the Shop A demo-extras seeder (`packages/db/src/seed.ts:674–3118`). | **Invariant:** `seedTwoShops()` MUST have **0 diff lines**. Standalone idempotent `seedV123MultiShopDemo()` runs after `seedV122KioskLoanerDemo()`, creates **Shop A2** inside `orgAId` only, and seeds realistic metrics + an inter-shop transfer without touching `orgBId` or `shopBId`. |

---

## 1. Multi-Location Security Architecture & Inter-Shop Conservation

### 1.1 Organization-Scoped Multi-Shop Authorization Model

#### Why `user_shop_roles` Alone Is Insufficient (Verified `seed.ts` Finding)
In `packages/db/src/seed.ts:154–181`:
- `orgA` owns `shopA` (`CA_BAR`).
- `orgB` owns `shopB` (`NY_82`).
- `multiShopOwner` (`owner@multishop.local`, `users.organization_id = orgA`) is assigned `OWNER` on **both** `shopA` (`orgA`) and `shopB` (`orgB`) in `public.user_shop_roles`.

If an enterprise endpoint checked only `user_shop_roles` for `session.userId`, then `multiShopOwner` logged into Shop A (`session.organizationId = orgA`) would accidentally pull `shopB` (`orgB`) into Shop A's rollup or transfer parts from Shop A (`orgA`) to Shop B (`orgB`).

#### Non-Negotiable Multi-Location Access Invariants
1. **Session Org Binding:** Every V1.23 endpoint MUST derive `orgId` strictly from `session.organizationId` (signed HMAC session cookie/bearer verified by `requireAuth()` in `apps/api/src/auth.ts:153–162`). Any request attempting to pass a different `organization_id` or a `shop_id` belonging to another organization (`orgB`) MUST fail with `403 FORBIDDEN`.
2. **Authorized Enterprise Roles:**
   - **Rollup Dashboard & CSV (`GET /v1/enterprise/rollup`):** Permitted for `OWNER | MANAGER | BOOKKEEPER | PARTS_MANAGER` (blocked `403` for `TECH` and `SERVICE_ADVISOR`, or `SERVICE_ADVISOR` blocked on enterprise financial rollup unless explicitly scoped). Specifically, `TECH` MUST receive `403 FORBIDDEN`.
   - **Inter-Shop Parts Transfers (`GET/POST /v1/enterprise/transfers`, `source-stock`, `approve`, `ship`, `receive`, `cancel`):** Permitted for `OWNER | MANAGER | PARTS_MANAGER | BOOKKEEPER` (with `TECH` strictly blocked `403 FORBIDDEN`; optionally restrict `SHIP`/`RECEIVE` mutations to `OWNER | MANAGER | PARTS_MANAGER`).
3. **Dual Predicate (`organization_id` AND `user_shop_roles`):**
   A user `u` may include shop `s` in a rollup or participate in a transfer involving `s` **if and only if**:
   - `u.id = session.userId AND u.is_active = true`
   - `s.organization_id = session.organizationId`
   - `EXISTS (SELECT 1 FROM public.user_shop_roles usr JOIN public.roles r ON r.id = usr.role_id WHERE usr.user_id = u.id AND usr.shop_id = s.id AND r.code IN ('OWNER', 'MANAGER', 'BOOKKEEPER', 'PARTS_MANAGER'))`
4. **PostgreSQL Structural Same-Org Enforcement on `inter_shop_transfers`:**
   In addition to API/RPC checks, enforce same-organization integrity at the database constraint level in `0023_multi_location_and_transfers.sql`:
   - Add `ALTER TABLE public.shops ADD CONSTRAINT uq_shops_org_id_id UNIQUE (organization_id, id);`
   - Define `inter_shop_transfers` with:
     - `organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT`
     - `from_shop_id UUID NOT NULL`
     - `to_shop_id UUID NOT NULL`
     - `CONSTRAINT chk_inter_shop_transfers_distinct_shops CHECK (from_shop_id <> to_shop_id)`
     - `FOREIGN KEY (organization_id, from_shop_id) REFERENCES public.shops (organization_id, id) ON DELETE RESTRICT`
     - `FOREIGN KEY (organization_id, to_shop_id) REFERENCES public.shops (organization_id, id) ON DELETE RESTRICT`
   - This guarantees at the PostgreSQL catalog layer that **no row in `inter_shop_transfers` can ever bridge two different `organization_id`s** (such as `shopA` and `shopB`), regardless of caller or SQL path.

---

### 1.2 Tradeoffs: Hardened `SECURITY DEFINER` RPCs vs Shop-Level `om_app` RLS

#### How `om_app` RLS Works Today
- `om_app` is `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS` (`0002_rls_and_triggers.sql:11–17`).
- Every domain table has `ENABLE + FORCE ROW LEVEL SECURITY` scoped to a **single** shop UUID:
  `shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid`
- `om_portal` has **zero** direct table grants (`REVOKE ALL ... FROM om_portal`).

#### Comparison of Approaches

| Dimension | Approach A: `N` Sequential `runTenantTx` Loops (`reports.ts:856`) | Approach B: Hardened `SECURITY DEFINER` PostgreSQL RPCs (`om_app` Only) | Approach C: Relaxing Table RLS to `organization_id` GUC |
| :--- | :--- | :--- | :--- |
| **Security Blast Radius** | Lowest on existing tables, but causes `N` separate transactions (no snapshot consistency across shops). | Controlled if strictly hardened (`SET search_path = pg_catalog, public`, zero dynamic SQL, explicit `user_shop_roles` + `organization_id` checks, `REVOKE ALL FROM PUBLIC, om_portal`). | **High risk.** Adding `app.current_org_id` to `repair_orders` / `invoices` / `inventory_items` policies weakens single-shop isolation for every existing route if a bug sets the GUC. |
| **Performance (`< 15 ms` Target)** | Poor at scale (`5–10` shops = `25–60` queries/request across sequential transactions). | **Optimal.** Single round-trip set-based SQL aggregation across authorized shops using composite indexes. | Fast, but unacceptable blast-radius increase. |
| **Cross-Shop Inventory Transfers** | Works **only** when each step mutates one shop (`SHIP` in `from_shop_id`, `RECEIVE` in `to_shop_id`, `CANCEL` restock in `from_shop_id`), **except** `source-stock` lookup from another shop or viewing incoming/outgoing transfers. | Cleanly powers `get_user_org_authorized_shops()`, `get_org_shop_rollup_metrics()`, and `get_org_shop_stock_items()` without touching single-shop table RLS. | Unnecessary. |

#### Recommended Hybrid Architecture (Least-Privilege + Zero Regression)
1. **Keep Existing Single-Shop `FORCE ROW LEVEL SECURITY` 100% Untouched** on `organizations`, `shops`, `repair_orders`, `invoices`, `line_items`, `tech_time_entries`, `customers`, `inventory_items`, and `inventory_movements`. Zero changes to `0002_rls_and_triggers.sql` or existing policies.
2. **RLS on New Transfer Tables (`inter_shop_transfers`, `inter_shop_transfer_lines`):**
   - `ENABLE + FORCE ROW LEVEL SECURITY` for `om_app`.
   - `REVOKE ALL FROM PUBLIC, om_portal; GRANT SELECT, INSERT, UPDATE, DELETE ON ... TO om_app;` (zero `om_portal` access — `om_portal` fails with SQLSTATE `42501`).
   - `om_app` policy (`tenant_isolation`):
     - `USING`: active `app.current_shop_id` is in `(from_shop_id, to_shop_id)` **AND** `organization_id = (SELECT s.organization_id FROM public.shops s WHERE s.id = <active_shop_id>)`.
     - `WITH CHECK`: active `app.current_shop_id` is in `(from_shop_id, to_shop_id)` **AND** `organization_id = (SELECT s.organization_id FROM public.shops s WHERE s.id = <active_shop_id>)`.
   - Result: Shop A and Shop A2 (`orgA`) can both read and transition shared transfers under normal `runTenantTx`, while Shop B (`orgB`) sees **0 rows** (`SELECT`) and gets `42501` on any `INSERT`/`UPDATE`/`DELETE` attempt!
3. **Hardened `SECURITY DEFINER` RPCs (Strictly `om_app`, NEVER `om_portal`):**
   Every `SECURITY DEFINER` function added in `0023_multi_location_and_transfers.sql` MUST follow this hardening template:
   ```sql
   CREATE OR REPLACE FUNCTION public.<fn_name>(...)
   RETURNS TABLE (...)
   LANGUAGE sql -- or plpgsql
   STABLE
   SECURITY DEFINER
   SET search_path = pg_catalog, public
   AS $$ ... $$;

   REVOKE ALL ON FUNCTION public.<fn_name>(...) FROM PUBLIC;
   REVOKE ALL ON FUNCTION public.<fn_name>(...) FROM om_portal;
   GRANT EXECUTE ON FUNCTION public.<fn_name>(...) TO om_app;
   ```
   - **`get_user_org_authorized_shops(p_user_id uuid, p_org_id uuid)`:** Returns `(shop_id, shop_name, state_code, timezone, default_currency, bay_count, role_code)` strictly where `u.id = p_user_id AND u.is_active = true AND s.organization_id = p_org_id AND r.code IN ('OWNER', 'MANAGER', 'BOOKKEEPER', 'PARTS_MANAGER')`. (A user with `TECH` or `SERVICE_ADVISOR` only gets 0 rows; Shop B in `orgB` is excluded even if `u` holds `OWNER` there.)
   - **`get_org_shop_rollup_metrics(p_user_id uuid, p_org_id uuid, p_from timestamptz, p_to timestamptz)`:** Executes a single set-based aggregation strictly across the shops returned by `get_user_org_authorized_shops(p_user_id, p_org_id)`, returning exact `BIGINT` sums/counts per shop so TypeScript `@openmechanic/finance` performs all division/BPS rounding cleanly in `BigInt`.
   - **`list_org_transfer_source_stock(p_user_id uuid, p_org_id uuid, p_source_shop_id uuid, p_query text)`:** Verifies `p_user_id` holds an authorized role in `p_source_shop_id` AND `p_source_shop_id` belongs to `p_org_id`, then returns available stockroom SKUs (`qty_on_hand - qty_reserved > 0`) from `public.inventory_items` without relaxing `inventory_items` RLS.
   - **Why `SHIP`, `RECEIVE`, and `CANCEL` Can Use `runTenantTx` Safely:**
     - `POST /v1/enterprise/transfers` (`REQUESTED`) and `POST .../approve` (`APPROVED`): run in `runTenantTx(ctx, session.shopId, session.userId, ...)` after verifying `from_shop_id` & `to_shop_id` are both in `session.organizationId` and user holds an authorized role.
     - `POST .../ship` (`APPROVED -> IN_TRANSIT`): runs in `runTenantTx(ctx, transfer.from_shop_id, session.userId, ...)` — because all `inventory_items` & `inventory_movements` writes happen in `from_shop_id`! (Caller must have authorized role in `from_shop_id` within `session.organizationId`.)
     - `POST .../receive` (`IN_TRANSIT -> RECEIVED`): runs in `runTenantTx(ctx, transfer.to_shop_id, session.userId, ...)` — because all `inventory_items` & `inventory_movements` writes happen in `to_shop_id`! (Caller must have authorized role in `to_shop_id` within `session.organizationId`.)
     - `POST .../cancel`: if `IN_TRANSIT`, runs in `runTenantTx(ctx, transfer.from_shop_id, session.userId, ...)` to atomically restock `from_shop_id`; if `REQUESTED | APPROVED`, runs in `runTenantTx(ctx, session.shopId, session.userId, ...)`.
   - Notice how cleanly this separates concerns: `SECURITY DEFINER` is used ONLY for read-only multi-shop authorization/aggregation (`STABLE` functions, `GRANT EXECUTE TO om_app`, `REVOKE ALL FROM PUBLIC, om_portal`), while every inventory mutation runs inside `runTenantTx` under strict single-shop `FORCE ROW LEVEL SECURITY`!

---

### 1.3 Stockroom Inventory Conservation (`SHIP`, `RECEIVE`, `CANCEL`)

#### Table & Unit Mapping
- Existing single-shop stockroom (`0001:303–320`, `0013:8–29, 126–160`):
  - `inventory_items.qty_on_hand`: `NUMERIC(10,4)` -> mapped to/from `BigInt` micro-units (`QTY_MICRO_SCALE = 10_000n`) via `qtyToMicro()` and `microToNumeric4()` (`apps/api/src/inventory-service.ts:38–44`).
  - `inventory_items.qty_reserved`: `NUMERIC(10,4)` -> `qtyReservedMicro`.
  - `inventory_items.avg_cost_cents`: `BIGINT` -> unit moving-average cost in integer cents.
  - Database check constraints (`0013:18–21`): `qty_on_hand >= 0`, `qty_reserved >= 0`, `qty_on_hand >= qty_reserved`.
- New transfer tables (`0023_multi_location_and_transfers.sql`):
  - `inter_shop_transfers`: `id`, `organization_id`, `transfer_number`, `from_shop_id`, `to_shop_id`, `status` (`REQUESTED | APPROVED | IN_TRANSIT | RECEIVED | CANCELLED`), `total_cost_cents BIGINT`, `notes`, `requested_by_user_id`, `approved_by_user_id`, `shipped_by_user_id`, `received_by_user_id`, `cancelled_by_user_id`, `cancel_reason`, `approved_at`, `shipped_at`, `received_at`, `cancelled_at`, `version`, `created_at`, `updated_at`.
  - `inter_shop_transfer_lines`: `id`, `organization_id`, `transfer_id`, `source_stock_item_id` (FK -> `inventory_items.id`), `destination_stock_item_id` (nullable FK -> `inventory_items.id`), `sku`, `brand`, `description`, `category`, `part_condition`, `tire_size`, `is_tire`, `qty_requested_micro BIGINT`, `qty_shipped_micro BIGINT`, `qty_received_micro BIGINT`, `unit_cost_cents BIGINT`.
- Extend `inventory_movements.movement_type` CHECK (`0013:133–143`) and `InventoryMovementTypeValues` (`packages/contracts/src/enums.ts:597–607`) preserving all 7 existing values plus:
  - `'TRANSFER_SHIP'`
  - `'TRANSFER_RECEIVE'`
  - `'TRANSFER_CANCEL_RESTOCK'`
  - Add nullable `transfer_id UUID REFERENCES public.inter_shop_transfers(id) ON DELETE SET NULL` to `inventory_movements`.

#### Atomic Lifecycle Transitions & Conservation Math

1. **`SHIP` (`APPROVED -> IN_TRANSIT`) inside `runTenantTx(ctx, from_shop_id, ...)`:**
   - Lock `inter_shop_transfers` `FOR UPDATE`; verify `status === 'APPROVED'` (else `422 INVALID_TRANSFER_TRANSITION`).
   - Collect all `source_stock_item_id`s, sort deterministically, and lock via `lockInventoryItemsSorted(client, ids)` (`ORDER BY id ASC FOR UPDATE` — prevents deadlocks).
   - For each line:
     - Determine `qtyShippedMicro` (default `qty_requested_micro`, must satisfy `0n < qtyShippedMicro <= qty_requested_micro`).
     - Validate available unreserved stock using `assertStockAvailable()` (`packages/finance/src/inventory.ts:133–158`):
       `availableBeforeMicro = onHandMicro - reservedMicro`. If `qtyShippedMicro > availableBeforeMicro`, throw `409 INSUFFICIENT_STOCK` and roll back the entire transaction!
     - Freeze `unitCostCents = toBigInt(sourceItem.avg_cost_cents)` onto `inter_shop_transfer_lines.unit_cost_cents` and set `qty_shipped_micro = qtyShippedMicro`.
     - Decrement source stockroom:
       `nextOnHandMicro = onHandMicro - qtyShippedMicro` (`qty_reserved` stays unchanged, guaranteeing `nextOnHandMicro >= reservedMicro >= 0n`).
       `UPDATE inventory_items SET qty_on_hand = $1, updated_at = now() WHERE id = $2`.
     - Compute `lineValueCents = calculateInventoryExtendedValueCents(qtyShippedMicro, unitCostCents)`.
     - Insert append-only `inventory_movements` row (`shop_id = from_shop_id`, `transfer_id`, `movement_type = 'TRANSFER_SHIP'`, `qty_delta = -qtyShippedMicro`, `qty_after = nextOnHandMicro`, `reserved_after = reservedMicro`, `unit_cost_cents = unitCostCents`, `value_delta_cents = -lineValueCents`).
   - Sum `total_cost_cents` across all shipped lines on `inter_shop_transfers` and transition `status = 'IN_TRANSIT'`, `shipped_at = now()`.

2. **`RECEIVE` (`IN_TRANSIT -> RECEIVED`) inside `runTenantTx(ctx, to_shop_id, ...)`:**
   - Lock `inter_shop_transfers` `FOR UPDATE`; verify `status === 'IN_TRANSIT'`.
   - For each line, validate `qtyReceivedMicro` (`0n < qtyReceivedMicro <= line.qty_shipped_micro`; for full-receipt conservation, default `qtyReceivedMicro = line.qty_shipped_micro`, and if partial receipt is disallowed or variance-tracked, reject mismatch or enforce `qty_received_micro === qty_shipped_micro` unless an explicit shrinkage variance reason is recorded). **Recommended default:** require `qtyReceivedMicro === line.qty_shipped_micro` for standard `RECEIVE` (or record any transit loss explicitly so `shipped = received + transit_loss`), ensuring `sum(qty_delta)` is 100% conserved!
   - Lock destination `inventory_items` row in `to_shop_id` by `(shop_id = to_shop_id, sku)` `FOR UPDATE` (in sorted `sku` order to avoid deadlocks).
   - Compute exact `BigInt` weighted moving-average cost via `calculateWeightedMovingAverageCostCents()` (`packages/finance/src/inventory.ts:73–96`):
     $$\text{nextAvgCostCents} = \begin{cases} \text{line.unit\_cost\_cents}, & \text{if no existing row or } Q_{\text{dest}} = 0 \\ \text{round\_half\_up}\!\left(\dfrac{Q_{\text{dest}} \cdot C_{\text{dest}} + Q_{\text{recv}} \cdot C_{\text{ship}}}{Q_{\text{dest}} + Q_{\text{recv}}}\right), & \text{if } Q_{\text{dest}} > 0 \end{cases}$$
     where $Q_{\text{dest}}, Q_{\text{recv}}$ are `BigInt` micro-units (`10_000n` scale) and $C_{\text{dest}}, C_{\text{ship}}$ are `BigInt` integer cents.
   - Upsert `inventory_items` in `to_shop_id` (`ON CONFLICT (shop_id, sku) DO UPDATE SET qty_on_hand = inventory_items.qty_on_hand + EXCLUDED.qty_on_hand, avg_cost_cents = $nextAvgCostCents, updated_at = now()`), copying `brand`, `description`, `category`, `part_condition`, `tire_size`, `is_tire` on initial creation.
   - Update `inter_shop_transfer_lines.destination_stock_item_id = savedDest.id` and `qty_received_micro = qtyReceivedMicro`.
   - Insert append-only `inventory_movements` row (`shop_id = to_shop_id`, `transfer_id`, `movement_type = 'TRANSFER_RECEIVE'`, `qty_delta = +qtyReceivedMicro`, `qty_after = destOnHandAfter`, `reserved_after = destReserved`, `unit_cost_cents = line.unit_cost_cents`, `value_delta_cents = +calculateInventoryExtendedValueCents(qtyReceivedMicro, line.unit_cost_cents)`).
   - Transition `status = 'RECEIVED'`, `received_at = now()`.

3. **`CANCEL` (`REQUESTED | APPROVED | IN_TRANSIT -> CANCELLED`):**
   - If `status IN ('REQUESTED', 'APPROVED')`: zero stock has moved; transition directly to `CANCELLED` (`cancelled_at = now()`).
   - If `status === 'IN_TRANSIT'`: MUST run inside `runTenantTx(ctx, transfer.from_shop_id, session.userId, ...)`:
     - Lock `inter_shop_transfers` `FOR UPDATE` and lock source `inventory_items` (`ORDER BY id ASC FOR UPDATE`).
     - For each shipped line (`qty_shipped_micro > 0n`):
       - Recompute weighted moving-average cost at `from_shop_id` using `calculateWeightedMovingAverageCostCents({ existingQtyMicro: fromOnHandNow, existingAvgCostCents: fromAvgCostNow, receivedQtyMicro: line.qty_shipped_micro, receivedUnitCostCents: line.unit_cost_cents })` (preserves cost integrity even if `from_shop_id` received a PO at a different cost while the part was in transit!).
       - Increment `inventory_items.qty_on_hand` by `+qty_shipped_micro` and set `avg_cost_cents`.
       - Insert append-only `inventory_movements` row (`shop_id = from_shop_id`, `transfer_id`, `movement_type = 'TRANSFER_CANCEL_RESTOCK'`, `qty_delta = +qty_shipped_micro`, `qty_after = fromOnHandNow + qty_shipped_micro`, `reserved_after = fromReservedNow`, `unit_cost_cents = line.unit_cost_cents`, `value_delta_cents = +calculateInventoryExtendedValueCents(qty_shipped_micro, line.unit_cost_cents)`).
     - Transition `status = 'CANCELLED'`, `cancelled_at = now()`.
   - If `status IN ('RECEIVED', 'CANCELLED')`: reject with `422 INVALID_TRANSFER_TRANSITION`.

#### Net Conservation Proof
- **Completed Transfer (`SHIP -> RECEIVE`):** $\Delta Q_{\text{from}} + \Delta Q_{\text{to}} = (-Q_{\text{ship}}) + (+Q_{\text{ship}}) = 0$.
- **Cancelled-in-Transit Transfer (`SHIP -> CANCEL`):** $\Delta Q_{\text{from,ship}} + \Delta Q_{\text{from,restock}} + \Delta Q_{\text{to}} = (-Q_{\text{ship}}) + (+Q_{\text{ship}}) + 0 = 0$.
- **Concurrent Over-Ship Guard:** PostgreSQL `FOR UPDATE` row locking + `assertStockAvailable()` guarantees two concurrent transfers (or a transfer + RO part reservation) cannot double-spend the same unit.

---

## 2. Exact `BigInt` Multi-Location KPI Formulas

All monetary values use `BigInt` integer cents, all ratios/percentages use basis points (`BPS_SCALE = 10_000n`, where `10_000n = 100.00%`), and all divisions use `mulDivHalfUp(a, b, denom)` (`packages/finance/src/rounding.ts:17–34`). **Zero IEEE-754 floating-point math** is permitted in any intermediate calculation; `toSafeNumber()` is applied only at final DTO serialization.

### 2.1 Scale Constants & Consolidation Rule
- `BPS_SCALE = 10_000n` (`100.00%`)
- `QTY_MICRO_SCALE = 10_000n` (`1.0000` units; `qtyToMicro`)
- `HOURS_HUNDREDTHS_SCALE = 100n` (`1.00` hours in DB `NUMERIC(8,2)`)
- `HOURS_MICRO_SCALE = 1_000_000n` (`1.000000` hours in `BigInt` micro-hours, where `billedHoursMicro = hoursToHundredths(billed_hours) * 10_000n`)
- **Consolidated Rollup Rule:** Always aggregate **numerators** and **denominators** across all authorized same-org shops first, then apply `mulDivHalfUp()` once. Never average per-shop percentages, AROs, or labor rates.

### 2.2 Per-Shop & Consolidated Formulas

1. **ARO (`paid + invoiced revenue / closed + invoiced ROs`):**
   - **Data Source:** `invoices i JOIN repair_orders ro ON ro.id = i.ro_id`
   - **Scope Filter:** `i.status <> 'VOIDED' AND ro.lane_status IN ('INVOICED', 'CLOSED') AND i.finalized_at >= p_from AND i.finalized_at <= p_to`
   - **Numerator (`invoicedRevenueCents`):** `SUM(i.grand_total_cents)` (also expose `collectedRevenueCents = SUM(i.amount_paid_cents)` so paid cash vs billed AR is transparent).
   - **Denominator (`closedInvoicedRoCount`):** `COUNT(DISTINCT ro.id)` matching the filter above.
   - **Formula:**
     $$\text{aroCents} = \begin{cases} \text{mulDivHalfUp}(\text{invoicedRevenueCents}, 1\text{n}, \text{closedInvoicedRoCount}), & \text{if } \text{closedInvoicedRoCount} > 0\text{n} \\ 0\text{n}, & \text{otherwise} \end{cases}$$

2. **Consolidated GP% (Gross Profit Basis Points `gpBps`):**
   - **Data Source:** `line_items li JOIN jobs j ON j.id = li.job_id JOIN repair_orders ro ON ro.id = li.ro_id`
   - **Scope Filter:** `ro.lane_status <> 'VOIDED' AND j.approval_status <> 'DECLINED' AND ro.created_at >= p_from AND ro.created_at <= p_to` (matching `apps/api/src/routes/reports.ts:81–90`)
   - **Line Accumulation (Core Exclusion Invariant):**
     - `CORE_DEPOSIT`: excluded from both revenue and cost.
     - `DISCOUNT`: subtract `abs(line_subtotal_cents)` from `nonCoreRevenueCents` (`0n` cost).
     - `PART`, `REPAIR_LABOR`, `DIAGNOSTIC_LABOR`, `SUBLET`, `SHOP_SUPPLY`, `HAZMAT_FEE`, `TIRE_FEE`:
       - `nonCoreRevenueCents += toBigInt(li.line_subtotal_cents)`
       - `lineCostCents = mulDivHalfUp(qtyToMicro(li.qty), toBigInt(li.unit_cost_cents), 10_000n)`
       - `totalCostCents += lineCostCents`
   - **Formula (per shop and consolidated over $\sum \text{nonCoreRevenueCents}$ and $\sum \text{totalCostCents}$):**
     $$\text{gpBps} = \begin{cases} \text{mulDivHalfUp}(\text{nonCoreRevenueCents} - \text{totalCostCents}, 10\_000\text{n}, \text{nonCoreRevenueCents}), & \text{if } \text{nonCoreRevenueCents} > 0\text{n} \\ 0\text{n}, & \text{otherwise} \end{cases}$$
     (Note: `gpPercent = Number(gpBps) / 100` for display only.)

3. **Effective Labor Rate (`laborRevenueCents / billedHoursMicro`):**
   - **Data Source:** `line_items li` where `li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')` (same `ro.lane_status <> 'VOIDED'` and `j.approval_status <> 'DECLINED'` filter as GP%).
   - **Numerator (`laborRevenueCents`):** `SUM(li.line_subtotal_cents)`
   - **Denominator (`billedHoursMicro`):** `SUM(hoursToHundredths(li.billed_hours) * 10_000n)` (`1.00 hr = 1_000_000n` micro-hours).
   - **Formula:**
     $$\text{effectiveLaborRateCents} = \begin{cases} \text{mulDivHalfUp}(\text{laborRevenueCents}, 1\_000\_000\text{n}, \text{billedHoursMicro}), & \text{if } \text{billedHoursMicro} > 0\text{n} \\ 0\text{n}, & \text{otherwise} \end{cases}$$
     *(Mathematically identical to `mulDivHalfUp(laborRevenueCents, 100n, laborHoursHundredths)` in `apps/api/src/routes/reports.ts:128–131`.)*

4. **Technician Efficiency (`flaggedHoursMicro / clockedHoursMicro`):**
   - **Data Source:** `tech_time_entries` (`started_at BETWEEN p_from AND p_to`) + fallback `line_items.flagged_hours` when no punch flag entries exist (matching `apps/api/src/routes/reports.ts:291–307` and `packages/finance/src/payroll.ts:50–58`).
   - **Numerator (`flaggedHoursMicro`):**
     - Primary: `SUM(hoursToHundredths(tte.flagged_hours) * 10_000n)` where `tte.entry_kind IN ('FLAT_RATE_FLAG', 'FLAG_ADJUSTMENT')`.
     - Fallback per shop/tech when punch flags = `0n`: `SUM(hoursToHundredths(li.flagged_hours) * 10_000n)` on non-voided, non-declined labor lines.
   - **Denominator (`clockedHoursMicro`):**
     - `clockedMinutes = SUM(tte.clocked_minutes)` where `tte.entry_kind IN ('JOB_WORK', 'SHIFT_CLOCK')` (excluding `'NON_PRODUCTIVE_BREAK'`).
     - `clockedHoursMicro = mulDivHalfUp(BigInt(clockedMinutes), 1_000_000n, 60n)` (or equivalently compute directly from `clockedMinutes` without intermediate rounding!).
   - **Exact Unrounded Formula:**
     - Given `flaggedHoursMicro` (`1.00 hr = 1_000_000n`) and `clockedHoursMicro` (`1.00 hr = 1_000_000n`):
       $$\text{techEfficiencyBps} = \begin{cases} \text{mulDivHalfUp}(\text{flaggedHoursMicro}, 10\_000\text{n}, \text{clockedHoursMicro}), & \text{if } \text{clockedHoursMicro} > 0\text{n} \\ 0\text{n}, & \text{otherwise} \end{cases}$$
     - When starting from `clockedMinutes` (`BigInt`), prefer `mulDivHalfUp(flaggedHoursMicro * 60n, 10_000n, BigInt(clockedMinutes) * 1_000_000n)` (equivalent to `calculateEfficiencyBps(flaggedHoursHundredths, BigInt(clockedMinutes))` at `packages/finance/src/payroll.ts:50–58`) so minute-to-hour conversion does not introduce pre-division rounding drift!

5. **Open Net-30 + Fleet AR:**
   - **Data Source:** `invoices i JOIN repair_orders ro ON ro.id = i.ro_id JOIN customers c ON c.id = ro.customer_id`
   - **Scope Filter:** `i.status IN ('OPEN', 'PARTIALLY_PAID') AND i.balance_due_cents > 0`
   - **Open Net-30 + Fleet AR (`openFleetNet30ArCents`):**
     `SUM(i.balance_due_cents)` where `(c.is_fleet = true OR c.customer_type = 'FLEET' OR c.payment_terms_days > 0 OR c.net_terms_days > 0)` (note: checks both `0001` columns `customer_type` / `payment_terms_days` and `0009` columns `is_fleet` / `net_terms_days`!).
   - **Also Track:**
     - `totalOpenArCents`: `SUM(i.balance_due_cents)` across all open/partially-paid invoices.
     - `overdueArCents`: `SUM(i.balance_due_cents)` where `COALESCE(i.ar_due_date, i.finalized_at) < now()`.

6. **Active Bay Count & Utilization:**
   - **Configured Bays (`bayCount`):** `CASE WHEN pg_catalog.jsonb_typeof(s.bay_labels_jsonb) = 'array' AND pg_catalog.jsonb_array_length(s.bay_labels_jsonb) > 0 THEN pg_catalog.jsonb_array_length(s.bay_labels_jsonb) ELSE 4 END` (matching `0010:186–190` and `reports.ts:870–872`).
   - **Active Bays (`activeBayCount`):** `COUNT(*) FILTER (WHERE ro.lane_status IN ('IN_BAY', 'QC_ROAD_TEST'))` (matching `reports.ts:893–895`).
   - **Bay Utilization (`bayUtilizationBps`):**
     $$\text{bayUtilizationBps} = \begin{cases} \text{minBigInt}(10\_000\text{n}, \text{mulDivHalfUp}(\text{BigInt}(\text{activeBayCount}), 10\_000\text{n}, \text{BigInt}(\text{bayCount}))), & \text{if } \text{bayCount} > 0 \\ 0\text{n}, & \text{otherwise} \end{cases}$$
     (Replaces the floating-point `.toFixed(1)` at `reports.ts:931, 984`.)

---

## 3. Exact Anti-Regression Rules & Seed Isolation

1. **Zero Diff Lines in `seedTwoShops()` (`packages/db/src/seed.ts:52–668`):**
   - `git diff` on `seedTwoShops()` MUST be **0 lines**.
   - `tests/rls/rls-penetration.test.ts:71–147` depends on Shop A having `1` customer (`Elena Vance`), `100` ROs, `210` line items, and `3` users (`advisor@shopa.local`, `owner@multishop.local`, `tech@shopa.local`), and Shop B (`orgBId`) remaining strictly isolated with `1` customer, `1` RO, and `2` users.

2. **Standalone Idempotent `seedV123MultiShopDemo(poolOrClient, seed?)`:**
   - Exported from `packages/db/src/seed.ts` and called inside the Shop A demo-extras seeder (`packages/db/src/seed.ts:674, 3117–3118`) **strictly after** `await seedV122KioskLoanerDemo(pool, seed);`.
   - **Shop A2 Creation (Same `orgAId` ONLY):**
     - Idempotently creates **Shop A2** (e.g., `Petaluma Branch`, `public_slug = 'petaluma-branch'`, `state_code = 'CA'`, `compliance_profile = 'CA_BAR'`, `bay_labels_jsonb = '["Bay 1","Bay 2","Bay 3","Bay 4","Bay 5","Bay 6"]'`) with `organization_id = orgAId` (NEVER `orgBId`!).
     - Grants `user_shop_roles` on Shop A2 to `multiShopOwner` (`OWNER`) and `advisorA` (`MANAGER` or `PARTS_MANAGER`), plus a dedicated Shop A2 technician (`tech.a2@shopa2.local`, `organization_id = orgAId`, `shop_id = shopA2Id`, role `TECH`) — all strictly within `orgAId`.
     - Idempotently seeds Shop A2 tax profile, labor/parts matrices, stockroom `inventory_items` (so both Shop A and Shop A2 have overlapping and unique SKUs for transfer testing), sample closed/invoiced ROs + invoices + fleet Net-30 open AR + `tech_time_entries` (for distinct Shop A vs Shop A2 benchmarking metrics), and **1–2 seeded `inter_shop_transfers`** between `shopAId` and `shopA2Id` (e.g., 1 `IN_TRANSIT` ready to **Receive** in the UI and 1 `REQUESTED` ready to **Approve / Ship**).
   - **Shop B Isolation Check:** `seedV123MultiShopDemo()` MUST NEVER read, reference, or grant any role on `shopBId` / `orgBId`.

3. **Zero Regression on Existing Constraints & `DEBRAND_CLEAN`:**
   - **Check Constraint Preservation:** Recreating `inventory_movements_movement_type_check` in `0023_multi_location_and_transfers.sql` MUST preserve all 7 existing values (`OPENING_BALANCE`, `RECEIVE_PO`, `RO_RESERVE`, `RO_RELEASE`, `RO_CONSUME`, `CYCLE_COUNT`, `ADJUSTMENT`) alongside the new transfer types (`TRANSFER_SHIP`, `TRANSFER_RECEIVE`, `TRANSFER_CANCEL_RESTOCK`).
   - **`DEBRAND_CLEAN`:** Zero occurrences of banned legacy demo strings across all new/modified V1.23 files (`0023_multi_location_and_transfers.sql`, `packages/contracts/src/v123.ts`, `packages/finance/src/enterprise.ts`, `apps/api/src/routes/enterprise.ts`, `apps/web/src/app/(counter)/counter/enterprise/**`, `seedV123MultiShopDemo()`, `docs/research/20-multi-location-and-transfers.md`, `docs/plan/17-v123-multi-location-transfers-plan.md`, and tests).
   - **Performance & Accessibility Targets:** Composite indexes on `inter_shop_transfers` and `inter_shop_transfer_lines` (`< 15 ms` query plan), Light (`Daylight`) and Dark (`Under-Lift`) contrast compliance (`0` `axe-core` violations), and `0px` horizontal overflow across `1440px`, `720px`, and `344px` viewports.
